'use client';

/**
 * /claude 专页前置「可用性与 4 域名实测」轻量面板：
 * - 去卡中卡与误导性绿色进度条，采用 2×2 细分割线仪器行呈现 4 个核心域名、毫秒延迟与连通状态
 * - 顶栏右侧聚合「官方服务状态」呼吸指示 + 独立「刷新」按钮（只重测 4 域名与官方状态，不重跑整页打分）
 * - 边缘节点（CF colo）、HTTP 回显详情与官方组件明细默认收进底栏抽屉；官方发生故障时自动展开
 * - 严守站内红线：不出现「能用」，SSR 阶段不渲染客户端动态官方状态
 */

import { ChevronDown, ExternalLink, RefreshCw } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { countryCodeToFlag, maskIpsInText } from '@/components/ui/theme-tokens';
import { usePanelVisibility } from '@/lib/analytics/panel-visibility';
import { trackEvent } from '@/lib/analytics/client';
import { buildEndpointRows, type AiEndpointRow } from '@/lib/ai-page/view-model';
import {
  evaluateChatGptVerdict,
  evaluateClaudeVerdict,
  probeChatGptRaw,
  probeClaudeRaw,
} from '@/lib/probes/ai-platforms';
import type { PlatformId, PlatformVerdict } from '@/types/ipqc';

export interface ClaudeAvailabilityPanelProps {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  mounted: boolean;
  isScanning: boolean;
  endpoints: AiEndpointRow[];
  /** 主扫描标识变化时清空局部刷新覆盖，与全页重测保持同步 */
  runKey: string | null;
  statusView?: DerivedClaudeStatusView | null;
  statusLoading?: boolean;
  onRefreshStatus?: () => void;
  /** 可选：用于 Codex 折叠抽屉展示 Cloudflare/Azure 分流说明与网络层判定依据 */
  verdict?: PlatformVerdict | null;
  maskIp?: boolean;
}

const CLAUDE_SKELETON_HOSTS = [
  { id: 'claude-web', role: '网页端', host: 'claude.ai' },
  { id: 'claude-api', role: 'API 接口', host: 'api.anthropic.com' },
  { id: 'claude-platform', role: '开发者控制台', host: 'platform.claude.com' },
  { id: 'claude-console', role: 'Console 控制台', host: 'console.anthropic.com' },
];

const OPENAI_SKELETON_HOSTS = [
  { id: 'chatgpt-web', role: '网页端', host: 'chatgpt.com' },
  { id: 'chatgpt-api', role: 'API 接口', host: 'api.openai.com' },
  { id: 'chatgpt-platform', role: '开发者控制台', host: 'platform.openai.com' },
];

// Poll timestamps and response ordering must not undo an explicit choice.
export function availabilityKey(view: DerivedClaudeStatusView | null | undefined): string {
  if (!view?.autoExpand) return 'normal';
  return JSON.stringify([
    view.badgeLabel,
    view.displayComponents.filter(c => c.status !== 'operational').map(c => [c.id, c.status]).sort(),
    view.incidents.map(i => [i.id, i.impact]).sort(),
    view.maintenances.map(m => m.id).sort(),
  ]);
}

export function ClaudeAvailabilityPanel({
  platform,
  platformName,
  mounted,
  isScanning,
  endpoints,
  runKey,
  statusView,
  statusLoading = false,
  onRefreshStatus,
  verdict = null,
  maskIp = false,
}: ClaudeAvailabilityPanelProps) {
  const isCodex = platformName === 'Codex';
  const skeletonHosts = isCodex ? OPENAI_SKELETON_HOSTS : CLAUDE_SKELETON_HOSTS;
  const header = usePanelVisibility('availability', mounted);
  const [liveRows, setLiveRows] = useState<AiEndpointRow[] | null>(null);
  const [liveVerdict, setLiveVerdict] = useState<PlatformVerdict | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [choice, setChoice] = useState<{ key: string; open: boolean } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // 主扫描重跑时自动复位局部刷新覆盖
  useEffect(() => {
    setLiveRows(null);
    setLiveVerdict(null);
  }, [runKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const rows = liveRows ?? endpoints;
  const effectiveVerdict = liveVerdict ?? verdict;

  const handleRefresh = useCallback(async () => {
    if (platform !== 'claude' && !isCodex) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRefreshing(true);
    if (platform === 'claude') {
      onRefreshStatus?.();
      trackEvent('claude_availability_refresh', { page: 'claude' });
    }
    try {
      if (isCodex) {
        const raw = await probeChatGptRaw({ timeoutMs: 4500, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        const nextVerdict = evaluateChatGptVerdict(raw);
        setLiveVerdict(nextVerdict);
        if (nextVerdict.endpoints && nextVerdict.endpoints.length > 0) {
          setLiveRows(buildEndpointRows(nextVerdict.endpoints));
        }
      } else {
        const raw = await probeClaudeRaw({ timeoutMs: 4500, signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        const nextVerdict = evaluateClaudeVerdict(raw);
        if (nextVerdict.endpoints && nextVerdict.endpoints.length > 0) {
          setLiveRows(buildEndpointRows(nextVerdict.endpoints));
          trackEvent('availability_result', { state: 'measured' });
        } else {
          trackEvent('availability_result', { state: 'empty' });
        }
      }
    } catch {
      if (!ctrl.signal.aborted && platform === 'claude') {
        trackEvent('availability_result', { state: 'error' });
      }
    } finally {
      if (abortRef.current === ctrl) {
        setRefreshing(false);
      }
    }
  }, [platform, isCodex, onRefreshStatus]);

  const summary = useMemo(() => {
    if (rows.length === 0) return null;
    const okCount = rows.filter((r) => r.tone === 'ok' || r.tone === 'warn').length;
    const badCount = rows.filter((r) => r.tone === 'bad').length;
    const msList = rows
      .map((r) => r.latencyMs)
      .filter((n): n is number => typeof n === 'number' && n >= 0);
    let medianMs: number | null = null;
    if (msList.length > 0) {
      msList.sort((a, b) => a - b);
      const mid = Math.floor(msList.length / 2);
      medianMs =
        msList.length % 2 === 1
          ? msList[mid]
          : Math.round((msList[mid - 1] + msList[mid]) / 2);
    }
    return { okCount, badCount, total: rows.length, medianMs };
  }, [rows]);

  const statusTone =
    statusView?.tone === 'ok'
      ? 'ok'
      : statusView?.tone === 'bad'
        ? 'bad'
        : statusView?.tone === 'warn' || statusView?.tone === 'info'
          ? 'warn'
          : 'neutral';

  const statusShortLabel =
    statusLoading && !statusView
      ? '官方状态获取中…'
      : statusView?.tone === 'ok'
        ? '官方服务正常'
        : statusView?.badgeLabel
          ? `官方${statusView.badgeLabel}`
          : '官方状态暂缺';

  const hasNodeDetails = rows.some((r) => r.colo || r.detail);
  const statusHasComponents = Boolean(
    statusView &&
      (statusView.displayComponents.length > 0 ||
        statusView.incidents.length > 0 ||
        statusView.maintenances.length > 0),
  );
  const autoExpand = Boolean(statusView?.autoExpand);
  const statusKey = availabilityKey(statusView);
  const isExpanded = choice?.key === statusKey ? choice.open : autoExpand;
  const lastAutoOpen = useRef<string | null>(null);
  useEffect(() => {
    if (!mounted || statusLoading || !statusView || statusView.isUnavailable) return;
    if (choice && choice.key !== statusKey) setChoice(null);
    if (autoExpand && lastAutoOpen.current !== statusKey && isExpanded) {
      trackEvent('availability_details', { page: platform, action: 'auto_open' });
    }
    lastAutoOpen.current = statusKey;
  }, [autoExpand, choice, isExpanded, mounted, platform, statusKey, statusLoading, statusView]);

  function toggleDetails(source: 'status' | 'footer') {
    setChoice({ key: statusKey, open: !isExpanded });
    trackEvent('availability_details', {
      page: platform, source, action: isExpanded ? 'close' : 'open',
    });
  }
  const showOfficialInHeader =
    mounted && platform === 'claude' && !isCodex && Boolean(statusView || statusLoading);
  const canRefresh = mounted && (platform === 'claude' || isCodex);
  const panelTitle = isCodex ? 'OpenAI / Codex 服务可用性' : `${platformName} 服务可用性`;
  const countLabel =
    rows.length > 0
      ? `${rows.length} 个域名实测`
      : isCodex
        ? '3 个核心域名实测'
        : '4 个核心域名实测';

  return (
    <section
      id={`qc-eps-${platform}`}
      className="qc-panel qc-rise qc-jump qc-avail"
      style={{ '--dl': '210ms' } as CSSProperties}
      aria-label={`${isCodex ? 'OpenAI / Codex' : platformName} 可用性与域名实测`}
    >
      <div ref={header} className="qc-panel-h qc-avail-h">
        <div className="qc-avail-hl">
          <h2>{panelTitle}</h2>
          <span className="qc-avail-cnt">{countLabel}</span>
          {mounted && summary ? (
            <span className="qc-avail-sum qc-mono" data-nosnippet>
              <i
                className={`qc-conn-sdot${
                  summary.badCount > 0
                    ? ' is-bad'
                    : summary.okCount === summary.total
                      ? ' is-ok'
                      : ' is-warn'
                }`}
                aria-hidden="true"
              />
              {summary.okCount}/{summary.total} 可达
              {summary.medianMs !== null ? ` · 中位 ${summary.medianMs}ms` : ''}
            </span>
          ) : null}
        </div>

        <div className="qc-avail-hr">
          {showOfficialInHeader ? (
            <button
              type="button"
              id="qc-status-anchor"
              className={`qc-avail-st-pill qc-jump is-${statusTone}`}
              aria-expanded={isExpanded}
              onClick={() => toggleDetails('status')}
              title="查看 Claude 官方服务组件与各域名连接详情"
              data-nosnippet
              data-replay-block=""
            >
              <span className={`qc-dot-live is-${statusTone}`} aria-hidden="true" />
              <span>{statusShortLabel}</span>
            </button>
          ) : null}

          {canRefresh ? (
            <button
              type="button"
              className="qc-mini qc-conn-act"
              onClick={() => void handleRefresh()}
              disabled={refreshing || isScanning}
              aria-label={isCodex ? '刷新 OpenAI 3 域名连通性' : '刷新 Claude 域名连通性与官方状态'}
              data-nosnippet
            >
              <RefreshCw
                className={`h-3 w-3${refreshing || isScanning ? ' animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{refreshing ? '刷新中' : '刷新'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* 细分割线仪器行（保留 .qc-eps + data-replay-block 隐私回放遮罩边界） */}
      <div className="qc-eps" data-nosnippet data-replay-block="">
        <div className={`qc-avail-rows${isCodex ? ' is-three' : ''}`}>
          {rows.length > 0
            ? rows.map((ep) => {
                const statusText =
                  ep.statusLabel ??
                  (ep.tone === 'ok'
                    ? '可达'
                    : ep.tone === 'warn'
                      ? '偏慢'
                      : ep.tone === 'bad'
                        ? '受限'
                        : '未连通');
                return (
                  <div key={ep.id} className={`qc-avail-row is-${ep.tone}`}>
                    <div className="qc-avail-id">
                      <span className="qc-avail-host qc-mono" title={ep.host}>
                        {ep.host}
                      </span>
                      <span className="qc-avail-role">{ep.role}</span>
                    </div>
                    <div className="qc-avail-right">
                      <span className="qc-avail-ms qc-mono">{ep.text}</span>
                      <span className={`qc-avail-st is-${ep.tone}`}>
                        <i aria-hidden="true" />
                        {statusText}
                      </span>
                    </div>
                  </div>
                );
              })
            : skeletonHosts.map((ph) => (
                <div key={ph.id} className="qc-avail-row is-neutral">
                  <div className="qc-avail-id">
                    <span className="qc-avail-host qc-mono">{ph.host}</span>
                    <span className="qc-avail-role">{ph.role}</span>
                  </div>
                  <div className="qc-avail-right">
                    <span className="qc-sk" style={{ width: 44, height: 12 }} aria-hidden="true" />
                  </div>
                </div>
              ))}
        </div>
      </div>

      {/* 底部轻量抽屉入口：边缘节点、分流说明 / 官方组件明细 */}
      {mounted && (hasNodeDetails || statusHasComponents || platform === 'claude' || isCodex) ? (
        <div className="qc-avail-foot" data-nosnippet data-replay-block="">
          {autoExpand && !isExpanded && statusView && (
            <span className="qc-avail-summary">{statusView.headline}</span>
          )}
          <button
            type="button"
            className="qc-avail-toggle"
            aria-expanded={isExpanded}
            onClick={() => toggleDetails('footer')}
          >
            <span>
              {isCodex
                ? isExpanded
                  ? '收起分流说明与边缘节点'
                  : '查看 Cloudflare / Azure 分流说明、边缘节点与判定依据'
                : isExpanded
                  ? '收起连接详情与官方组件'
                  : autoExpand
                    ? '展开连接详情与官方组件'
                    : '查看边缘节点与官方组件明细'}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-150${
                isExpanded ? ' rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </button>

          {platform === 'claude' && !isCodex ? (
            <a
              href={statusView?.sourceUrl || 'https://status.claude.com'}
              target="_blank"
              rel="noopener noreferrer"
              className="qc-avail-ext"
            >
              <span>status.claude.com</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}

      {mounted && isExpanded ? (
        <div className="qc-avail-drawer" data-nosnippet data-replay-block="">
          {rows.length > 0 ? (
            <div className="qc-avail-meta-list">
              {rows.map((ep) => {
                const flag = ep.countryCode ? countryCodeToFlag(ep.countryCode) : '';
                const rawCleanDetail =
                  ep.detail && ep.colo
                    ? ep.detail.replace(new RegExp(`\\s*·\\s*CF\\s+${ep.colo}$`), '').trim()
                    : ep.detail;
                const cleanDetail = rawCleanDetail ? maskIpsInText(rawCleanDetail, maskIp) : null;
                return (
                  <div key={ep.id} className="qc-avail-meta-row">
                    <span className="qc-avail-meta-h qc-mono">{ep.host}</span>
                    <span className="qc-avail-meta-v">
                      {flag || ep.colo ? (
                        <span className="qc-avail-node qc-mono">
                          {flag}
                          {ep.colo ? ` CF ${ep.colo}` : ''}
                        </span>
                      ) : null}
                      <span>{cleanDetail || (ep.tone === 'ok' ? '直连响应正常' : '未读到详细回显')}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}

          {isCodex ? (
            <>
              <div className="qc-avail-note">
                <b>Web（Cloudflare）与 API / Codex（Azure）分流及 Turnstile 说明</b>
                <p>
                  <code>chatgpt.com</code> 位于 Cloudflare 边缘（对机房 ASN、商业 VPN 与同{' '}
                  <code>/24</code> 邻居污染较敏感，易触发 Turnstile 人机验证），而{' '}
                  <code>api.openai.com</code> 与 Codex CLI 流量常走 Azure 基础设施；跨域名出口不一致或终端环境变量未对齐时，容易出现网页与 CLI 表现背离。
                </p>
              </div>
              {effectiveVerdict && effectiveVerdict.reasons.length > 0 ? (
                <div className="qc-avail-note">
                  <b>网络层判定依据</b>
                  <ul>
                    {effectiveVerdict.reasons.slice(0, 3).map((reason) => (
                      <li key={reason}>{maskIpsInText(reason, maskIp)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : null}

          {platform === 'claude' && !isCodex && statusView && statusView.displayComponents.length > 0 ? (
            <div className="qc-avail-comp-wrap">
              <div className="qc-avail-comp-h">
                <span>Claude 官方组件状态</span>
                {statusView.tone !== 'ok' && !statusView.isUnavailable ? (
                  <span className={`qc-avail-st is-${statusTone}`}>{statusView.headline}</span>
                ) : null}
              </div>
              <div className="qc-avail-comps">
                {statusView.displayComponents.map((comp) => {
                  const cTone =
                    comp.tone === 'ok'
                      ? 'ok'
                      : comp.tone === 'bad'
                        ? 'bad'
                        : comp.tone === 'warn' || comp.tone === 'info'
                          ? 'warn'
                          : 'neutral';
                  return (
                    <div key={comp.id} className="qc-avail-comp">
                      <span className="qc-avail-comp-n" title={comp.name}>
                        {comp.name}
                      </span>
                      <span className={`qc-avail-st is-${cTone}`}>
                        <i aria-hidden="true" />
                        {comp.statusLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
