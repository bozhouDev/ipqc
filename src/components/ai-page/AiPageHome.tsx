'use client';

/**
 * AI 专页（目前只有 /claude）的「环境身份页」整块，按设计规范 v2 排版：
 * 工具条 → 官方状态 → 身份页主卡（五档环境分）→ 出口线路 → 扣分在哪 → 环境体检 9 项 + 本机信号
 * → 域名实测（含进阶工具、分享与终端对比）。
 *
 * 只负责排版和展示；评估、实测、导出、终端联动等都由 AiPlatformDedicatedBody 算好后
 * 以数据或 slot 传进来，ChatGPT / Gemini 仍走旧布局，不受影响。
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText } from '@/components/purity/motion';
import { countryCodeToFlag, formatDisplayIp } from '@/components/ui/theme-tokens';
import { buildAiPageView, type AiExitRow } from '@/lib/ai-page/view-model';
import { AI_RISK_DISCLAIMER } from '@/lib/scoring/ai-risk-rules';
import type {
  AiEnvironmentAssessment,
  FullScanState,
  IpReport,
  PlatformId,
  PlatformVerdict,
} from '@/types/ipqc';
import { AiIdentityCard, type AiIdentityPhase } from './AiIdentityCard';

/** 体检总项数（9 维） */
const CHECK_TOTAL = 9;

export interface AiPageHomeProps {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini';
  state: FullScanState;
  mounted: boolean;
  isScanning: boolean;
  isErrorNoReport: boolean;
  /** AI 环境评估（检测完成后才有） */
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  /** 平台出口对应的 IP 报告 */
  report: IpReport | null;
  maskIp: boolean;
  statusLine?: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
  onToggleMask: () => void;
  onRetest: () => void;
  /** 官方服务状态卡（只有 Claude 有） */
  statusSlot?: ReactNode;
  /** 环境体检 9 项 + 本机信号 */
  envSlot: ReactNode;
  /** 分享 / 复制 Markdown / 网页 vs 终端 */
  exportSlot: ReactNode;
  /** 进阶工具：域名排障矩阵、网页 vs 终端、7 日出口记录 */
  advancedSlot: ReactNode;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
}

export function AiPageHome(props: AiPageHomeProps) {
  const { platform, platformName, state, mounted, isScanning, isErrorNoReport, assessment, verdict, report, maskIp } =
    props;

  // 视图模型只在客户端挂载后计算，服务端输出骨架，避免水合不一致
  const view = useMemo(
    () =>
      buildAiPageView({
        platformName,
        assessment: mounted ? assessment : null,
        verdict: mounted ? verdict : null,
        report: mounted ? report : null,
        egress: mounted ? (state.egress?.data ?? null) : null,
        webrtc: mounted ? (state.webrtc?.data ?? null) : null,
        maskIp,
        completedAt: state.completedAt ?? state.startedAt ?? null,
      }),
    [platformName, mounted, assessment, verdict, report, state.egress, state.webrtc, maskIp, state.completedAt, state.startedAt],
  );

  const phase: AiIdentityPhase =
    !mounted || (!report && !isErrorNoReport) ? 'loading' : report ? 'ready' : 'error';
  // 一次检测的标识：带上平台前缀，和首页纯净度仪表的"已揭晓"记录互不影响
  const runKey = mounted && report ? `${platform}|${state.startedAt ?? 'run'}|${report.ip}` : null;

  // 主地址（平台出口）与归属地一行
  const displayIp = mounted && report ? formatDisplayIp(report.ip, maskIp) : null;
  const locLine = useMemo(() => {
    if (!mounted || !report) return null;
    const g = report.geo.primary;
    const place = [g.countryName, g.city || g.region].filter(Boolean).join(' · ');
    const asn = [report.asn.asn ? `AS${report.asn.asn}` : null, report.asn.org].filter(Boolean).join(' ');
    return [`${countryCodeToFlag(g.countryCode)} ${place}`.trim(), asn].filter(Boolean).join(' · ');
  }, [mounted, report]);

  // 已出结果的体检项数
  const checked = useMemo(() => {
    if (!mounted || !assessment) return null;
    return { done: assessment.checks.filter((c) => c.status !== 'unknown').length, total: CHECK_TOTAL };
  }, [mounted, assessment]);

  // 复制平台出口地址
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const handleCopy = useCallback(async () => {
    if (!report?.ip) return;
    try {
      await navigator.clipboard.writeText(report.ip);
      setCopied(true);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  }, [report?.ip]);
  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  // "为什么是 N 分"：滚到扣分表
  const whyId = `qc-why-${platform}`;
  const handleWhy = useCallback(() => {
    document.getElementById(whyId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [whyId]);

  const status = props.statusLine;

  return (
    <div className="qc-home" data-seo-protect="ai-platform-workbench">
      {/* ---- 工具条：左边检测状态，右边说明本页只测本机出口 ---- */}
      <div className="qc-toolbar">
        <span className="qc-status" data-nosnippet>
          <span
            className={`qc-status-dot ${mounted && status && !isScanning ? TONE_CLASS[status.tone] : ''}${
              mounted && isScanning ? ' is-live' : ''
            }`}
            aria-hidden="true"
          />
          <span>{mounted && status ? status.text : '正在准备检测…'}</span>
        </span>
        <span className="qc-status">
          <span>本页只测本机出口</span>
          <Link href="/" className="qc-lookup">
            查指定 IP 去首页 →
          </Link>
        </span>
      </div>

      {props.statusSlot}

      <AiIdentityCard
        phase={phase}
        platformName={platformName}
        view={view}
        runKey={runKey}
        displayIp={displayIp}
        locLine={locLine}
        maskIp={maskIp}
        copied={copied}
        checked={checked}
        onCopy={handleCopy}
        onToggleMask={props.onToggleMask}
        onWhy={handleWhy}
        onRetry={props.onRetest}
      />

      {/* ---- 出口线路 ---- */}
      {phase !== 'error' ? <ExitRoute exits={view.exits} route={view.route} loading={phase === 'loading'} platformName={platformName} /> : null}

      {/* ---- 扣分在哪 ---- */}
      <section
        id={whyId}
        className="qc-panel qc-rise"
        style={{ '--dl': '260ms', scrollMarginTop: 80 } as CSSProperties}
        aria-label="分数扣在哪"
      >
        <div className="qc-panel-h" style={{ marginBottom: 4 }}>
          <h2>
            {view.score !== null
              ? `${view.score} 分扣在哪${
                  view.deductions.length > 0
                    ? `（${view.deductions.length} 项${
                        view.deductions.filter((d) => d.tone !== 'neutral').length > 0
                          ? `，${view.deductions.filter((d) => d.tone !== 'neutral').length} 项值得处理`
                          : ''
                      }）`
                    : ''
                }`
              : '分数扣在哪'}
          </h2>
          <span>{view.score !== null ? '每一项都能展开' : isScanning ? '等全部探测完成后汇总' : ''}</span>
        </div>
        {view.score === null ? (
          <div aria-hidden="true">
            <span className="qc-sk" style={{ width: '70%', margin: '10px 0' }} />
            <span className="qc-sk" style={{ width: '85%', margin: '10px 0' }} />
            <span className="qc-sk" style={{ width: '55%', margin: '10px 0 4px' }} />
          </div>
        ) : (
          <div data-nosnippet>
            {view.deductions.length === 0 ? (
              <p className="qc-sum qc-ok" style={{ margin: '8px 0 4px' }}>
                已测网络与环境信号里没有扣分项。
              </p>
            ) : (
              view.deductions.map((d, i) => (
                <details key={d.id} className={`qc-ded is-${d.tone}`} open={i === 0 && d.tone !== 'neutral'}>
                  <summary>
                    <span className="qc-ded-d">{d.delta !== null ? d.delta : '—'}</span>
                    <span className="qc-ded-tt">
                      {d.title}
                      <span className={`qc-tag is-${d.tone}`}>{d.tag}</span>
                    </span>
                    <span className="qc-ded-chev" aria-hidden="true">
                      ›
                    </span>
                  </summary>
                  <div className="qc-ded-bx">
                    {d.action ? <p className="is-act">{d.action}</p> : null}
                    {d.observed ? (
                      <p>
                        <em>测到了什么</em>
                        {d.observed}
                      </p>
                    ) : null}
                    {d.whenToCare ? (
                      <p>
                        <em>什么时候要管</em>
                        {d.whenToCare}
                      </p>
                    ) : null}
                    {d.howToVerify ? (
                      <p>
                        <em>怎么复测</em>
                        {d.howToVerify}
                      </p>
                    ) : null}
                  </div>
                </details>
              ))
            )}
            {view.sum ? (
              <div className="qc-sumline">
                <span>起始 100 分，按公开扣分常数计算</span>
                <b>{view.sum}</b>
              </div>
            ) : null}
            <p className="qc-fine">
              {AI_RISK_DISCLAIMER}
              <Link href="/methodology" className="qc-lookup" style={{ marginLeft: 6 }}>
                看评分方法
              </Link>
            </p>
          </div>
        )}
      </section>

      {/* ---- 环境体检 9 项 + 网页能读到的本机信号 ---- */}
      <div className="qc-rise" style={{ '--dl': '340ms' } as CSSProperties}>
        {props.envSlot}
      </div>

      {/* ---- 域名实测 + 进阶工具 + 分享 ---- */}
      <section className="qc-panel qc-rise" style={{ '--dl': '420ms' } as CSSProperties} aria-label="域名实测">
        <div className="qc-panel-h">
          <h2>{view.endpoints.length > 0 ? `${view.endpoints.length} 个域名实测` : '域名实测'}</h2>
          <span>浏览器直连，各发一次请求</span>
        </div>
        <div className="qc-eps" data-nosnippet>
          {view.endpoints.length > 0 ? (
            view.endpoints.map((e, i) => (
              <div key={e.id} className={`qc-ep is-${e.tone}`} style={{ '--i': i } as CSSProperties}>
                <span className="qc-ep-host" title={`${e.role} · ${e.host}`}>
                  {e.host}
                </span>
                <span className="qc-ep-bar" aria-hidden="true">
                  <i style={{ width: `${e.width}%` }} />
                </span>
                <span className="qc-ep-ms">{e.text}</span>
              </div>
            ))
          ) : (
            <div aria-hidden="true">
              <span className="qc-sk" style={{ width: '80%', margin: '9px 0' }} />
              <span className="qc-sk" style={{ width: '65%', margin: '9px 0' }} />
            </div>
          )}
        </div>
        <button
          type="button"
          className="qc-acc-btn"
          aria-expanded={props.advancedOpen}
          aria-controls={`qc-adv-${platform}`}
          onClick={props.onToggleAdvanced}
        >
          <span>
            <b>排障明细与进阶工具</b>
            <span style={{ color: 'var(--ink-muted)', marginLeft: 8, fontSize: 12.5 }}>
              各域名出口与节点 · 网页 vs 终端 · 7 日出口记录
            </span>
          </span>
          <span>
            {props.advancedOpen ? '收起' : '展开'} <span className="qc-chev">›</span>
          </span>
        </button>
        <div
          id={`qc-adv-${platform}`}
          className="accordion-grid"
          data-open={props.advancedOpen ? 'true' : 'false'}
          inert={!props.advancedOpen}
        >
          <div className="accordion-inner">
            {/* 只在展开时挂载：里面的"网页 vs 终端"会自动开始联动检测，收起时不该在后台跑 */}
            {props.advancedOpen ? (
              <div style={{ display: 'grid', gap: 16, paddingTop: 12 }}>{props.advancedSlot}</div>
            ) : null}
          </div>
        </div>
        <div className="qc-foot">{props.exportSlot}</div>
      </section>
    </div>
  );
}

/** 出口线路还没开始时的占位行 */
function pendingExits(platformName: string): AiExitRow[] {
  return [
    { key: 'domestic', label: '国内出口', ip: null, display: null, note: '', tone: 'pending' },
    { key: 'site', label: '本站出口', ip: null, display: null, note: '', tone: 'pending' },
    { key: 'platform', label: `${platformName} 出口`, ip: null, display: null, note: '', tone: 'pending' },
  ];
}

/** 出口线路：国内 / 本站 / 平台出口，外加确有跨界扣分时的泄露行 */
function ExitRoute({
  exits,
  route,
  loading,
  platformName,
}: {
  exits: AiExitRow[];
  route: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' } | null;
  loading: boolean;
  platformName: string;
}) {
  const rows = exits.length > 0 && !loading ? exits : pendingExits(platformName);
  return (
    <section
      className="qc-exits is-ai qc-rise"
      style={{ '--dl': '180ms', '--n': rows.length } as CSSProperties}
      aria-label="出口线路"
      data-nosnippet
    >
      <div className="qc-exits-h">
        <span>出口线路</span>
        <span className={`qc-route ${route ? TONE_CLASS[route.tone] : ''}`}>{route ? route.text : loading ? '比对中…' : ''}</span>
      </div>
      {rows.map((e) => (
        <div key={e.key} className={`qc-exit${e.tone === 'bad' ? ' is-bad' : e.tone === 'pending' ? ' is-pending' : ''}`}>
          <span className="k">{e.label}</span>
          <b title={e.display ?? undefined}>{e.display ? <ScrambleText text={e.display} /> : '探测中…'}</b>
          <span className="n">{e.note ? <i>{e.note}</i> : null}</span>
        </div>
      ))}
    </section>
  );
}
