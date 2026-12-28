'use client';

/**
 * /codex 统一 4-Tab 诊断与排查工作台（Panel ④ · 100% 复用 design-v2.css 仪器体系，卡片嵌套严格 ≤ 3 层）：
 * - 顶栏轻量下划线 4 标签：环境体检 | Codex 终端核对 | 报错归因 | 出口值守
 * - Tab 1（环境体检）：顶部「N 分扣在哪」（自带 ActionGuideTrigger 弹窗），底部 2 条细分割线默认折叠抽屉（9 维环境体检 + 7 日出口稳定性与硬件指纹）
 * - Tab 2（Codex 终端核对）：浅色仪器排版，3 步流程 + 单行外发披露 + 双模式（只读对比 curl | 复制给 Codex 指令，后者强带 -o /dev/null）+ 打码脱敏 ?t=**** + 3 条安全只读补充命令
 * - Tab 3（报错归因）：复用 error-matcher.ts 全部 5 类逻辑；5 枚紧凑症状按钮桌面单行排齐，选中态走中性强墨色（绝不用 --active-tone）；单层 .qc-hit 细线分区
 * - Tab 4（出口值守）：被动 /api/whoami 出口值守（默认关闭）
 * - 底部：非 Tab 3 时展示单行快捷排障条 + 极简分享导出收口（仅分享结果 & 复制 Markdown 卡，无重复终端按钮）
 */
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import {
  countryCodeToZhName,
  formatDisplayIp,
  isPrivateOrLoopbackIp,
} from '@/components/ui/theme-tokens';
import { jumpTo } from '@/lib/ai-page/jump';
import type { AiTone } from '@/lib/ai-page/view-model';
import {
  buildCodexLiveSignals,
  buildCodexTerminalCommands,
  CODEX_COMPACT_SYMPTOM_LABELS,
  CODEX_SUPPLEMENTAL_COMMANDS,
  CODEX_SYMPTOMS,
  matchCodexErrorText,
  type CodexLiveSignal,
  type CodexSymptomId,
} from '@/lib/codex/error-matcher';
import type {
  AiEnvironmentAssessment,
  CliLinkageFeedback,
  CliSession,
  IpReport,
  PlatformStabilitySummary,
  PlatformVerdict,
  WhoamiResponse,
} from '@/types/ipqc';
import type { WorkbenchTabId } from './ClaudeToolWorkbench';

interface WatchLogEntry {
  id: number;
  time: string;
  kind: 'start' | 'baseline' | 'changed' | 'unchanged' | 'local' | 'error' | 'stop';
  title: string;
  prevIp?: string | null;
  ip?: string | null;
  geo?: string | null;
  note?: string;
  tone: AiTone;
}

export interface CodexToolWorkbenchProps {
  maskIp: boolean;
  activeTab: WorkbenchTabId;
  onTabChange: (tab: WorkbenchTabId, source?: 'click' | 'jump') => void;
  deductionsContent: ReactNode;
  actionableDeductionCount: number;
  envSlot: ReactNode;
  stabilitySlot: ReactNode;
  exportSlot: ReactNode;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  stability: PlatformStabilitySummary | null | undefined;
  cliLinkage: CliLinkageFeedback | null;
  cliSession: CliSession | null;
  cliLoading: boolean;
  cliError: string | null;
  secondsLeft: number;
  siteOrigin: string;
  onRefreshSession: () => void;
  selectedSymptomId: CodexSymptomId;
  onSelectSymptom: (id: CodexSymptomId) => void;
  errorQuery: string;
  onErrorQueryChange: (val: string) => void;
  onQuickSymptomClick: (id: CodexSymptomId) => void;
}

function nowHms(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function formatCountdown(sec: number): string {
  if (sec <= 0) return '已过期';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function CodexToolWorkbench({
  maskIp,
  activeTab,
  onTabChange,
  deductionsContent,
  actionableDeductionCount,
  envSlot,
  stabilitySlot,
  exportSlot,
  assessment,
  verdict,
  report,
  stability,
  cliLinkage,
  cliSession,
  cliLoading,
  cliError,
  secondsLeft,
  siteOrigin,
  onRefreshSession,
  selectedSymptomId,
  onSelectSymptom,
  errorQuery,
  onErrorQueryChange,
  onQuickSymptomClick,
}: CodexToolWorkbenchProps) {
  const ui = useOptionalUi();
  const [cmdMode, setCmdMode] = useState<'curl' | 'codex'>('curl');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const envFoldRef = useRef<HTMLDetailsElement | null>(null);

  // Tab 4：被动出口值守（默认关闭，用户主动开启，只请求本站 /api/whoami）
  const [watchOn, setWatchOn] = useState(false);
  const [watchBeats, setWatchBeats] = useState(0);
  const [watchLog, setWatchLog] = useState<WatchLogEntry[]>([]);
  const [watchChecking, setWatchChecking] = useState(false);
  const watchLastIpRef = useRef<string | null>(null);
  const watchSeqRef = useRef(0);
  const watchOnRef = useRef(watchOn);
  watchOnRef.current = watchOn;
  const watchBeatsRef = useRef(watchBeats);
  watchBeatsRef.current = watchBeats;

  const showIp = useCallback(
    (ip: string | null | undefined) => (ip ? formatDisplayIp(ip, maskIp) : '—'),
    [maskIp],
  );

  const copyText = useCallback(
    async (key: string, text: string, toastText?: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopyFailed(false);
        setCopiedKey(key);
        if (toastText) {
          ui?.showToast(toastText);
        }
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
      } catch {
        setCopyFailed(true);
        setCopiedKey(null);
        ui?.showToast('无法访问剪贴板，请手动选中复制', 'info');
      }
    },
    [ui],
  );

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  // Tab 2：终端命令（预览自动根据 maskIp 脱敏 ?t=****，复制使用真实命令；Codex 指令强含 -o /dev/null）
  const sessionExpired = Boolean(cliSession && secondsLeft <= 0 && !cliSession.cliIp);
  const commands = useMemo(
    () =>
      cliSession?.token && !sessionExpired
        ? buildCodexTerminalCommands(siteOrigin, cliSession.token, maskIp)
        : null,
    [cliSession?.token, maskIp, sessionExpired, siteOrigin],
  );

  const browserExitIp =
    verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? cliSession?.browserIp ?? null;
  const cliReturnedIp = cliSession?.cliIp ?? cliLinkage?.cliIp ?? null;
  const cliRelation =
    cliSession?.egressRelation ??
    cliLinkage?.egressRelation ??
    (cliLinkage?.status === 'matched'
      ? 'exact'
      : cliLinkage?.status === 'mismatch'
        ? 'different'
        : 'unknown');
  const cliTone: AiTone = !cliReturnedIp
    ? 'neutral'
    : cliRelation === 'exact'
      ? 'ok'
      : cliRelation === 'different' || cliRelation === 'dual_stack_same_asn'
        ? 'warn'
        : 'neutral';
  const cliHeadline = !cliReturnedIp
    ? '等待回传'
    : cliRelation === 'exact'
      ? '双端出口一致'
      : cliRelation === 'dual_stack_same_asn'
        ? '同 ASN 双栈分流'
        : cliRelation === 'different'
          ? '双端出口不同'
          : '已收到回传';

  // Tab 3：报错归因（100% 本地匹配，绝不上传）
  const matchedSymptomIds = useMemo(() => matchCodexErrorText(errorQuery), [errorQuery]);
  const effectiveSymptomId: CodexSymptomId =
    matchedSymptomIds.length > 0 && !matchedSymptomIds.includes(selectedSymptomId)
      ? matchedSymptomIds[0]
      : selectedSymptomId;
  const activeSymptom =
    CODEX_SYMPTOMS.find((item) => item.id === effectiveSymptomId) ?? CODEX_SYMPTOMS[0];

  const liveSignals = useMemo(
    () =>
      buildCodexLiveSignals(activeSymptom.id, {
        assessment,
        verdict,
        cliLinkage,
        maskIp,
      }),
    [activeSymptom.id, assessment, cliLinkage, maskIp, verdict],
  );

  const handleSignalJump = useCallback(
    (signal: CodexLiveSignal) => {
      if (signal.target === 'cli') {
        onTabChange('paths', 'jump');
        jumpTo('qc-term-box', { waitMs: 80, block: 'center' });
        return;
      }
      if (signal.target === 'matrix') {
        jumpTo('qc-eps-chatgpt', { waitMs: 40, block: 'center' });
        return;
      }
      if (signal.target === 'check' && signal.checkKey) {
        onTabChange('check', 'jump');
        requestAnimationFrame(() => {
          if (envFoldRef.current) {
            envFoldRef.current.open = true;
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('ipqc:open-check', { detail: { key: signal.checkKey } }),
            );
          }
          jumpTo(`qc-chk-${signal.checkKey}`, { waitMs: 80, block: 'center' });
        });
      }
    },
    [onTabChange],
  );

  // Tab 4：被动出口值守
  const appendWatchLog = useCallback((entry: Omit<WatchLogEntry, 'id' | 'time'>) => {
    watchSeqRef.current += 1;
    setWatchLog((prev) =>
      [...prev, { ...entry, id: watchSeqRef.current, time: nowHms() }].slice(-40),
    );
  }, []);

  const formatWatchDetail = useCallback(
    (entry: WatchLogEntry, masked: boolean): string => {
      const fmt = (ip: string | null | undefined) => (ip ? formatDisplayIp(ip, masked) : '—');
      switch (entry.kind) {
        case 'baseline':
          return `本站出口基准 ${fmt(entry.ip)}${entry.geo ? ` · ${entry.geo}` : ''}`;
        case 'changed':
          return `${fmt(entry.prevIp)} → ${fmt(entry.ip)}${entry.geo ? ` · ${entry.geo}` : ''}`;
        case 'unchanged':
          return `本站出口仍为 ${fmt(entry.ip)}`;
        default:
          return entry.note ?? '';
      }
    },
    [],
  );

  const probeExitOnce = useCallback(
    async (triggerLabel: string) => {
      setWatchChecking(true);
      try {
        const res = await fetch('/api/whoami', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const who = (await res.json()) as WhoamiResponse;
        setWatchBeats((b) => b + 1);

        const nextIp =
          who.ip && !who.isPrivate && !isPrivateOrLoopbackIp(who.ip) ? who.ip : null;
        if (!nextIp) {
          if (triggerLabel !== '定时心跳') {
            appendWatchLog({
              kind: 'local',
              title: `${triggerLabel} · 本机内网环境`,
              note: '当前在本地开发回环地址下，无法通过 /api/whoami 观测公网切换',
              tone: 'neutral',
            });
          }
          return;
        }

        const prevIp = watchLastIpRef.current;
        if (!prevIp) {
          watchLastIpRef.current = nextIp;
          const geo = who.cfCountry ? countryCodeToZhName(who.cfCountry) || who.cfCountry : null;
          appendWatchLog({
            kind: 'baseline',
            title: '建立本站值守基准',
            ip: nextIp,
            geo,
            tone: 'ok',
          });
          return;
        }

        if (nextIp !== prevIp) {
          watchLastIpRef.current = nextIp;
          let newGeo = who.cfCountry ? countryCodeToZhName(who.cfCountry) || who.cfCountry : '未知地区';
          let newType = '';
          try {
            const repRes = await fetch(`/api/ip/${encodeURIComponent(nextIp)}?offline=1`, {
              cache: 'no-store',
            });
            if (repRes.ok) {
              const rep = (await repRes.json()) as IpReport;
              newGeo = rep.geo.primary.countryName || rep.geo.primary.countryCode || newGeo;
              newType = rep.ipTypeLabel || '';
            }
          } catch {
            // 保留基础地区信息
          }
          appendWatchLog({
            kind: 'changed',
            title: `出口变化 ⚠（${triggerLabel}）`,
            prevIp,
            ip: nextIp,
            geo: [newGeo, newType].filter(Boolean).join(' · '),
            tone: 'bad',
          });
        } else if (triggerLabel !== '定时心跳') {
          appendWatchLog({
            kind: 'unchanged',
            title: `${triggerLabel} · 出口无变化`,
            ip: nextIp,
            tone: 'ok',
          });
        }
      } catch {
        if (triggerLabel !== '定时心跳') {
          appendWatchLog({
            kind: 'error',
            title: `${triggerLabel} · 请求失败`,
            note: '未能连上本站 /api/whoami，请检查本机网络连通性',
            tone: 'warn',
          });
        }
      } finally {
        setWatchChecking(false);
      }
    },
    [appendWatchLog],
  );

  const toggleWatch = useCallback(() => {
    const next = !watchOnRef.current;
    watchOnRef.current = next;
    setWatchOn(next);
    if (next) {
      watchLastIpRef.current = null;
      setWatchBeats(0);
      watchSeqRef.current += 1;
      setWatchLog([
        {
          id: watchSeqRef.current,
          time: nowHms(),
          kind: 'start',
          title: '开启被动值守',
          note: '正在通过本站 /api/whoami 建立同口径基准出口…',
          tone: 'neutral',
        },
      ]);
      void probeExitOnce('建立本站值守基准');
    } else {
      appendWatchLog({
        kind: 'stop',
        title: '已停止值守',
        note: `本次共记录 ${watchBeatsRef.current} 次心跳`,
        tone: 'neutral',
      });
    }
  }, [appendWatchLog, probeExitOnce]);

  useEffect(() => {
    if (!watchOn || typeof window === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void probeExitOnce('页面切回前台');
      }
    };
    const onOnline = () => {
      void probeExitOnce('网络恢复 online');
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    const timer = window.setInterval(() => {
      void probeExitOnce('定时心跳');
    }, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.clearInterval(timer);
    };
  }, [watchOn, probeExitOnce]);

  const exportWatchLog = useCallback(() => {
    if (watchLog.length === 0) return;
    const serialized = watchLog.map((e) => ({
      time: e.time,
      kind: e.kind,
      title: e.title,
      detail: formatWatchDetail(e, maskIp),
      ip: e.ip ? formatDisplayIp(e.ip, maskIp) : null,
      prevIp: e.prevIp ? formatDisplayIp(e.prevIp, maskIp) : null,
      geo: e.geo ?? null,
    }));
    const blob = new Blob([JSON.stringify(serialized, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ipqc-codex-exit-watch.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [formatWatchDetail, maskIp, watchLog]);

  const firstWatchIpEntry = watchLog.find((e) => e.ip);
  const lastWatchIpEntry = [...watchLog].reverse().find((e) => e.ip);

  const tabs: Array<{
    id: WorkbenchTabId;
    label: string;
    meta?: string;
    tone?: 'ok' | 'warn' | 'bad' | 'mute';
  }> = [
    {
      id: 'check',
      label: '环境体检',
      meta: actionableDeductionCount > 0 ? `${actionableDeductionCount}` : undefined,
      tone: actionableDeductionCount > 0 ? 'warn' : 'mute',
    },
    {
      id: 'paths',
      label: 'Codex 终端核对',
      meta: cliReturnedIp ? (cliRelation === 'exact' ? '一致' : '分流') : undefined,
      tone: cliReturnedIp ? (cliRelation === 'exact' ? 'ok' : 'warn') : 'mute',
    },
    {
      id: 'err',
      label: '报错归因',
    },
    {
      id: 'watch',
      label: '出口值守',
      meta: watchOn ? '值守中' : undefined,
      tone: watchOn ? 'ok' : 'mute',
    },
  ];

  return (
    <section
      id="qc-workbench"
      className="qc-panel qc-wb qc-rise qc-jump"
      style={{ '--dl': '260ms' } as CSSProperties}
      aria-label="Codex 诊断与排查工作台"
      data-codex-workbench="true"
      data-nosnippet
      data-replay-block=""
    >
      {/* ---- 顶栏：轻量下划线 4 标签 ---- */}
      <div className="qc-wb-bar" role="tablist" aria-label="Codex 诊断与排查页签">
        {tabs.map((t) => {
          const isOn = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isOn}
              className={`qc-wb-utab${isOn ? ' is-on' : ''}`}
              onClick={() => onTabChange(t.id, 'click')}
            >
              <span>{t.label}</span>
              {t.meta ? (
                <span className={`qc-wb-cnt is-${t.tone ?? 'mute'}`}>{t.meta}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* ---- 页签内容区 ---- */}
      <div className="qc-wb-body" role="tabpanel">
        {/* ======================== Tab 1：环境体检（扣分 + 2 条细分割线抽屉） ======================== */}
        {activeTab === 'check' ? (
          <div>
            {deductionsContent}

            <div className="qc-folds">
              <details ref={envFoldRef} className="qc-fold">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">9 维环境体检与本机信号</span>
                  <span className="qc-fold-r">
                    <span>地区 · 信誉 · 线路 · DNS · WebRTC · 浏览器</span>
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>
                <div className="qc-fold-b qc-fold-env">{envSlot}</div>
              </details>

              <details id="qc-history-chatgpt" className="qc-fold qc-jump">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">7 日出口稳定性与浏览器硬件指纹</span>
                  <span className="qc-fold-r">
                    <span>
                      {stability && stability.records.length > 0
                        ? `近 7 日 ${stability.uniqueIps7d} 个出口`
                        : '本机历史与硬件自洽度'}
                    </span>
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>
                <div className="qc-fold-b qc-fold-env">{stabilitySlot}</div>
              </details>
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 2：Codex 终端核对（浅色仪器排版） ======================== */}
        {activeTab === 'paths' ? (
          <div id="codex-cli-linkage" data-codex-cli-workspace="true">
            <div className="qc-p-head">
              <div>
                <h3>Codex 终端出口核对</h3>
                <p>
                  对比当前浏览器与 Codex CLI 终端访问本站的出口 IP，回传后实时更新上方评分与「Codex 终端」列。
                </p>
              </div>
              <span className="qc-pill is-neutral">
                会话令牌{' '}
                {cliSession
                  ? cliSession.cliIp
                    ? '已回传'
                    : secondsLeft > 0
                      ? `${formatCountdown(secondsLeft)} 后失效`
                      : '已过期'
                  : '准备中…'}
              </span>
            </div>

            {cliError ? (
              <div className="qc-empty" style={{ marginBottom: 12 }}>
                {cliError}{' '}
                <button
                  type="button"
                  className="qc-mini"
                  onClick={onRefreshSession}
                  style={{ marginLeft: 8 }}
                >
                  重试生成令牌
                </button>
              </div>
            ) : null}

            {copyFailed ? (
              <p role="alert" className="qc-inline-warn" style={{ marginBottom: 10 }}>
                复制失败，请选中下方命令手动复制。
              </p>
            ) : null}

            <div id="qc-term-box" className="qc-tm-box qc-jump">
              <div className="qc-tm-top">
                <h4>网页 vs Codex CLI · 只读对比</h4>
                <div className="qc-seg" role="group" aria-label="终端核对模式">
                  <button
                    type="button"
                    className={cmdMode === 'curl' ? 'is-on' : ''}
                    onClick={() => setCmdMode('curl')}
                  >
                    只读对比 curl
                  </button>
                  <button
                    type="button"
                    className={cmdMode === 'codex' ? 'is-on' : ''}
                    onClick={() => setCmdMode('codex')}
                  >
                    复制给 Codex 指令
                  </button>
                </div>
              </div>

              <div className="qc-tm-steps-row">
                <div className="qc-tm-steps" aria-label="终端核对三步流程">
                  <span className="qc-tm-step">
                    <b>①</b> 复制命令
                  </span>
                  <span className="qc-tm-step-sep" aria-hidden="true">
                    →
                  </span>
                  <span className="qc-tm-step">
                    <b>②</b> 终端回车
                  </span>
                  <span className="qc-tm-step-sep" aria-hidden="true">
                    →
                  </span>
                  <span className="qc-tm-step">
                    <b>③</b> 回页看结果
                  </span>
                </div>
                <span className={`qc-pill is-${cliTone}`}>{cliHeadline}</span>
              </div>

              <p className="qc-tm-disclosure">
                {cmdMode === 'curl'
                  ? '只向本站发一次只读 GET 请求以关联终端出口 IP，不上传本机文件或环境变量，也不改动任何配置。'
                  : '复制给 Codex 的指令强制包含 -o /dev/null 静默参数，仅发一次只读 GET 请求回传至网页，绝不把明文 IP 回显进对话上下文，也不读取或上传本机环境变量。'}
              </p>

              <pre className="qc-cmd is-light">
                {cliLoading && !commands
                  ? '# 正在申请 2 分钟有效的一次性只读会话令牌…'
                  : sessionExpired
                    ? '# 当前 2 分钟会话令牌已过期，请点击下方「刷新令牌」重新生成只读命令。'
                    : commands
                      ? cmdMode === 'curl'
                        ? commands.simpleCurlPreview
                        : commands.codexPromptPreview
                      : '# 暂未获取令牌，请点击「刷新令牌」'}
              </pre>

              {maskIp && commands ? (
                <p className="qc-codex-mask-note">
                  已开启打码：上方预览中的一次性令牌已脱敏为 <code>?t=****</code>；点击复制按钮仍会复制真实 2 分钟命令。
                </p>
              ) : null}

              <div className="qc-acts" style={{ marginTop: 10, alignItems: 'center' }}>
                <button
                  type="button"
                  className="qc-btn is-primary"
                  disabled={!commands}
                  onClick={() => {
                    if (!commands) return;
                    const raw = cmdMode === 'curl' ? commands.simpleCurl : commands.codexPrompt;
                    const toast =
                      cmdMode === 'curl'
                        ? maskIp
                          ? '已复制真实 2 分钟只读对比命令（预览中已脱敏）'
                          : '已复制只读对比命令（2 分钟内有效）'
                        : '已复制给 Codex 的静默核对指令（含 -o /dev/null）';
                    void copyText(cmdMode === 'curl' ? 'cmd-curl' : 'cmd-codex', raw, toast);
                  }}
                >
                  {copiedKey === 'cmd-curl' || copiedKey === 'cmd-codex'
                    ? '已复制 ✓'
                    : cmdMode === 'curl'
                      ? '复制只读命令'
                      : '复制给 Codex 指令'}
                </button>
                <button
                  type="button"
                  className="qc-btn"
                  disabled={cliLoading}
                  onClick={onRefreshSession}
                >
                  {cliLoading ? '刷新中…' : '刷新令牌'}
                </button>
                <Link href="/cli" className="qc-lookup" style={{ marginLeft: 'auto' }}>
                  完整终端对比页 →
                </Link>
              </div>

              <details className="qc-tm-safe">
                <summary>
                  <span>安全与隐私说明 · 只读 GET 不改配置，静默回传不泄露明文 IP</span>
                  <span className="qc-tm-safe-chev" aria-hidden="true">
                    ⌄
                  </span>
                </summary>
                <div className="qc-tm-safe-body">
                  <p className="qc-tm-note">
                    命令全文透明展示，无 <code>curl | bash</code>；仅向本站发送一次只读 GET
                    请求，令牌 2 分钟后自动失效。若将指令粘贴给云端沙箱 Agent，其测得的是云端运行环境出口而非你的本机电脑。
                  </p>
                </div>
              </details>

              {/* 实时比对结果条 */}
              <div className="qc-res">
                <div className="qc-res-h">
                  <span>实时比对结果</span>
                  <span className={`qc-pill is-${cliTone}`}>{cliHeadline}</span>
                </div>
                <div className="qc-res-r">
                  <span>当前网页</span>
                  <span className="qc-mono">{showIp(browserExitIp)}</span>
                </div>
                <div className="qc-res-r">
                  <span>Codex 终端</span>
                  <span className="qc-mono">
                    {cliReturnedIp
                      ? `${showIp(cliReturnedIp)}${cliSession?.cliCountry ? ` · ${cliSession.cliCountry}` : ''}${cliSession?.cliIpType ? ` · ${cliSession.cliIpType}` : ''}`
                      : '等待终端运行上方命令后自动显示（每 1.8 秒检测）'}
                  </span>
                </div>
              </div>
            </div>

            {/* 下方细线分隔轻量「补充只读命令」3 条（全部统一为脱敏安全口径） */}
            <div className="qc-codex-cmds" aria-label="补充只读命令">
              <div className="qc-codex-cmds-h">
                <h4>补充只读命令（脱敏安全口径）</h4>
                <span>均在本机终端执行，不修改配置、不输出代理凭据原值</span>
              </div>
              {CODEX_SUPPLEMENTAL_COMMANDS.map((item) => {
                const isCopied = copiedKey === item.id;
                return (
                  <div key={item.id} className="qc-codex-cmd-row">
                    <div className="qc-codex-cmd-meta">
                      <b>{item.label}</b>
                      <span>{item.note}</span>
                    </div>
                    <div className="qc-codex-cmd-bar">
                      <code className="qc-codex-cmd-code">{item.command}</code>
                      <button
                        type="button"
                        className={`qc-mini${isCopied ? ' is-on' : ''}`}
                        onClick={() => void copyText(item.id, item.command, '已复制只读命令')}
                      >
                        {isCopied ? '已复制 ✓' : '复制'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 3：报错归因（.qc-er 紧凑仪器排版） ======================== */}
        {activeTab === 'err' ? (
          <div id="codex-error-matcher" data-codex-error-matcher="true" data-replay-block="" data-nosnippet>
            <div className="qc-p-head">
              <div>
                <h3>Codex 报错归因</h3>
                <p>
                  点选高频症状或粘贴报错关键词，纯本地正则匹配并联动上方实时检测信号，绝不上传任何文字。
                </p>
              </div>
              <span className="qc-pill is-ok">100% 本地只读 · 零上传</span>
            </div>

            {/* 5 枚紧凑症状按钮：桌面单行排齐，选中态走中性强墨色（绝不用 --active-tone） */}
            <div
              role="tablist"
              aria-label="Codex 5 类高频报错症状"
              className="qc-codex-sym-bar"
            >
              {CODEX_SYMPTOMS.map((item) => {
                const isSelected = activeSymptom.id === item.id;
                const isMatched = matchedSymptomIds.includes(item.id);
                return (
                  <button
                    key={item.id}
                    id={`codex-symptom-tab-${item.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    aria-controls={`codex-symptom-panel-${item.id}`}
                    onClick={() => onSelectSymptom(item.id)}
                    className={`qc-mini qc-codex-sym-btn${
                      isSelected ? ' is-on' : isMatched ? ' is-match' : ''
                    }`}
                  >
                    {CODEX_COMPACT_SYMPTOM_LABELS[item.id]}
                  </button>
                );
              })}
            </div>

            <div className="qc-er is-codex-stack" style={{ marginTop: 12 }}>
              {/* 顶部紧凑本地报错粘贴框 */}
              <div data-replay-block="" data-nosnippet>
                <textarea
                  id="codex-error-local-input"
                  rows={2}
                  className="qc-er-ta is-compact"
                  data-replay-block=""
                  data-nosnippet
                  value={errorQuery}
                  onChange={(e) => onErrorQueryChange(e.target.value)}
                  placeholder="可选：粘贴 Codex CLI / App 报错片段（如 localhost:1455、403、ETIMEDOUT、429、Turnstile），仅在本机匹配…"
                  aria-label="粘贴 Codex 报错片段（纯本地匹配不上传）"
                  autoComplete="off"
                  spellCheck={false}
                />
                <div className="qc-codex-input-foot">
                  {maskIp ? (
                    <span className="qc-codex-mask-note" style={{ margin: 0 }}>
                      已开启打码：输入框纯本地匹配不上传；截图前请清空，避免手动粘贴的文本暴露 IP 或密钥。
                    </span>
                  ) : errorQuery.trim() ? null : (
                    <span className="qc-codex-match-hint">
                      点击上方 5 类症状或粘贴关键词，即可联动实时信号并查看只读排查步骤。
                    </span>
                  )}
                  {errorQuery.trim() ? (
                    <span className="qc-codex-input-status">
                      <span className="qc-codex-match-hint">
                        {matchedSymptomIds.length > 0
                          ? `本地匹配 ${matchedSymptomIds.length} 类：${matchedSymptomIds
                              .map((id) => CODEX_COMPACT_SYMPTOM_LABELS[id])
                              .join('、')}`
                          : '未命中特定关键词，可直接切换上方 5 类症状'}
                      </span>
                      <button
                        type="button"
                        className="qc-mini"
                        onClick={() => onErrorQueryChange('')}
                      >
                        清空
                      </button>
                    </span>
                  ) : null}
                </div>
              </div>

              {/* 全宽单层 .qc-hit 仪器面板（细分割线分区，零套娃卡片） */}
              <div
                role="tabpanel"
                id={`codex-symptom-panel-${activeSymptom.id}`}
                aria-labelledby={`codex-symptom-tab-${activeSymptom.id}`}
                className="qc-hit"
                style={{ marginBottom: 0 }}
              >
                <div className="qc-hit-h">
                  <span>{activeSymptom.title}</span>
                  <span className="qc-pill is-neutral qc-mono">{activeSymptom.tag}</span>
                </div>

                <p className="qc-codex-hit-sum">{activeSymptom.summary}</p>

                {/* 细分割线分区 1：实时检测信号联动（1 行紧凑胶囊） */}
                {liveSignals.length > 0 ? (
                  <div className="qc-codex-sig-strip" data-nosnippet data-replay-block="">
                    <span className="qc-codex-sig-label">实时检测信号</span>
                    <div className="qc-codex-sig-pills">
                      {liveSignals.map((sig) => (
                        <button
                          key={sig.id}
                          type="button"
                          className={`qc-codex-sig-pill is-${sig.tone}`}
                          onClick={() => handleSignalJump(sig)}
                          title={`${sig.label}：${sig.value}`}
                        >
                          <i aria-hidden="true" />
                          <b>{sig.label}</b>
                          <span>{sig.value}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* 细分割线分区 2：常见客观成因 | 只读排查步骤 */}
                <div className="qc-hit-g is-two">
                  <div className="qc-hit-c">
                    <h6>常见客观成因</h6>
                    <ul>
                      {activeSymptom.causes.map((cause) => (
                        <li key={cause.title} className="qc-codex-item">
                          <span className="qc-ev-dot is-neutral" aria-hidden="true" />
                          <div className="qc-codex-item-body">
                            <div className="qc-codex-item-hd">
                              <b>{cause.title}</b>
                              <span>{cause.layer}</span>
                            </div>
                            <p>{cause.detail}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="qc-hit-c">
                    <h6>只读排查步骤（不改动本机配置）</h6>
                    <ol className="qc-codex-steps">
                      {activeSymptom.readOnlySteps.map((step, idx) => {
                        const cmdKey = `step-${activeSymptom.id}-${idx}`;
                        const isCopied = copiedKey === cmdKey;
                        return (
                          <li key={step.title} className="qc-codex-step">
                            <span className="qc-codex-step-n qc-mono">{idx + 1}</span>
                            <div className="qc-codex-item-body">
                              <b>{step.title}</b>
                              <p>{step.detail}</p>
                              {step.command ? (
                                <div className="qc-codex-step-cmd">
                                  <code>{step.command}</code>
                                  <button
                                    type="button"
                                    className={`qc-mini${isCopied ? ' is-on' : ''}`}
                                    onClick={() =>
                                      void copyText(cmdKey, step.command!, '已复制只读排查命令')
                                    }
                                  >
                                    {isCopied ? '已复制 ✓' : '复制'}
                                  </button>
                                </div>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                </div>

                <div className="qc-hit-note">
                  诊断边界：{activeSymptom.boundaryNote} 仅做网络与浏览器环境层客观诊断，不做降智检测。
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 4：出口值守 ======================== */}
        {activeTab === 'watch' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>出口值守 · 开着页面就记录出口变化</h3>
                <p>
                  用于发现休眠唤醒后换了出口、自动切节点跨国等波动；检测到切换后自动补查新出口归属。
                </p>
              </div>
              <span className="qc-pill is-neutral">被动监测 · 仅请求本站</span>
            </div>

            <div className="qc-wt">
              <div>
                <button
                  type="button"
                  className={`qc-sw${watchOn ? ' is-on' : ''}`}
                  aria-pressed={watchOn}
                  onClick={toggleWatch}
                >
                  <span className="qc-sw-knob" aria-hidden="true" />
                  <span>
                    <b>{watchOn ? '被动值守中' : '开启被动出口值守'}</b>
                    <small>
                      {watchOn
                        ? `已心跳 ${watchBeats} 次 · 记录 ${watchLog.length} 条`
                        : '默认关闭，仅在你开着本页时运行'}
                    </small>
                  </span>
                </button>

                <div className="qc-honest">
                  <b>诚实边界</b>
                  <ul>
                    <li>
                      心跳只请求本站 <code>/api/whoami</code>，绝不碰任何 OpenAI 域名。
                    </li>
                    <li>
                      同时监听页面切回前台（<code>visibilitychange</code>）和网络恢复（
                      <code>online</code>）。
                    </li>
                    <li>
                      浏览器会把后台标签页定时器限频到约 1 分钟一次，<b>抓不到秒级的短暂闪断</b>。
                    </li>
                  </ul>
                </div>

                <div className="qc-acts" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="qc-btn is-primary"
                    disabled={!watchOn || watchChecking}
                    onClick={() => void probeExitOnce('手动立即核对')}
                  >
                    {watchChecking ? '核对中…' : '立即核对一次'}
                  </button>
                  <button
                    type="button"
                    className="qc-btn"
                    disabled={watchLog.length === 0}
                    onClick={exportWatchLog}
                  >
                    导出记录 (JSON)
                  </button>
                </div>

                {stability && stability.records.length > 0 ? (
                  <div className="qc-honest" style={{ marginTop: 10 }}>
                    <b>本机 7 日 OpenAI / Codex 出口摘要</b>
                    <p style={{ margin: '4px 0 0' }}>
                      近 7 天记录 {stability.uniqueIps7d} 个出口 IP、{stability.uniqueCountries7d}{' '}
                      个国家/地区 · {stability.summary}
                    </p>
                  </div>
                ) : null}
              </div>

              <div>
                <div className="qc-tl">
                  {watchLog.length === 0 ? (
                    <div className="qc-empty">
                      打开左侧开关后，这里会按时间线记录每次唤醒、重连或定时心跳测到的出口变化。
                    </div>
                  ) : (
                    watchLog.map((e) => (
                      <div key={e.id} className={`qc-tl-i is-${e.tone}`}>
                        <time>{e.time}</time>
                        <div>
                          <b>{e.title}</b>
                          <p>{formatWatchDetail(e, maskIp)}</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {firstWatchIpEntry ? (
                  <div className="qc-wdiff">
                    <div>
                      <small>值守基准</small>
                      <span className="qc-mono">
                        {showIp(firstWatchIpEntry.ip)}
                        {firstWatchIpEntry.geo ? ` · ${firstWatchIpEntry.geo}` : ''}
                      </span>
                    </div>
                    <div>
                      <small>最新一次</small>
                      <span
                        className={`qc-mono ${
                          lastWatchIpEntry && lastWatchIpEntry.ip !== firstWatchIpEntry.ip
                            ? 'qc-ck-vl is-bad'
                            : 'qc-ck-vl is-ok'
                        }`}
                      >
                        {showIp(lastWatchIpEntry?.ip ?? firstWatchIpEntry.ip)}
                        {lastWatchIpEntry?.geo ? ` · ${lastWatchIpEntry.geo}` : ''}
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* ---- 非 Tab 3 时的单行快捷排障条 ---- */}
      {activeTab !== 'err' ? (
        <div className="qc-wb-quick">
          <span className="qc-tri-h">遇到问题了？</span>
          <div className="qc-tri-track">
            {CODEX_SYMPTOMS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="qc-chip"
                onClick={() => onQuickSymptomClick(item.id)}
              >
                {CODEX_COMPACT_SYMPTOM_LABELS[item.id]}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* ---- 底部收口：仅保留「分享结果」「复制 Markdown 卡」（无重复终端对比按钮） ---- */}
      <div className="qc-adv-foot">
        <div className="qc-foot" style={{ marginTop: 12 }}>
          {exportSlot}
        </div>
      </div>
    </section>
  );
}
