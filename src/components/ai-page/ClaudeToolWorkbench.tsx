'use client';

/**
 * /claude 统一诊断与排查工作台（Panel ④ · 仅客户端挂载后渲染，包裹 data-nosnippet，绝不污染 SSR/SEO）：
 * - 顶栏轻量下划线 4 标签：环境体检 | 多端核对 | 报错排查 | 出口值守
 * - Tab 1（环境体检）：顶部直接展示扣分明细，下方 3 条克制的折叠抽屉（21 项自检与 4 项溯源 / 9 维环境体检 / 4 项人工确认）
 * - Tab 2（多端核对）：终端透明只读命令（macOS/Linux + PowerShell）+ 零外部依赖本地 SVG 二维码扫码同步
 * - Tab 3（报错排查）：100% 本地正则匹配 + 脱敏网络求助单（绝不上传报错原文）
 * - Tab 4（出口值守）：主动开启的被动监测（只请求本站 /api/whoami，监听 visibilitychange / online / 心跳）
 * - 底部：轻量化单行快捷排障入口（「遇到问题了？」保留 #triage-* 锚点）+ 排障明细与分享导出收口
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
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { PrivateSummary } from '@/components/tools/Controls';
import { formatDisplayIp, isPrivateOrLoopbackIp } from '@/components/ui/theme-tokens';
import {
  buildTerminalDeepCommands,
  CLAUDE_MANUAL_CHECKS,
  ERROR_PRESETS,
  formatCountryShort,
  matchClaudeErrorsLocally,
  type ChecklistLayer,
  type ClaudeCheckupModel,
  type ErrorPresetChip,
  type EvidenceCardItem,
  type ManualCheckId,
  type ManualCheckState,
  type TerminalOs,
} from '@/lib/ai-page/checkup-model';
import { jumpTo } from '@/lib/ai-page/jump';
import { generateQrCode } from '@/lib/ai-page/qr-svg';
import { STABILITY_GUIDE_PATH } from '@/lib/ai-page/triage';
import type { AiPageView, AiTone } from '@/lib/ai-page/view-model';
import { usePanelVisibility } from '@/lib/analytics/panel-visibility';
import { trackEvent } from '@/lib/analytics/client';
import {
  buildErrorMatcherPayload,
  buildExitWatchPayload,
  resolvePathsShell,
} from '@/lib/analytics/workbench-events';
import type {
  AiEnvironmentAssessment,
  CliSession,
  IpReport,
  PlatformStabilitySummary,
  PlatformVerdict,
  WhoamiResponse,
} from '@/types/ipqc';
import { helpText } from './ClaudeTasks';

export type WorkbenchTabId = 'check' | 'paths' | 'err' | 'watch';

interface WatchLogEntry {
  id: number;
  time: string;
  kind: 'start' | 'baseline' | 'changed' | 'unchanged' | 'local' | 'error' | 'stop';
  title: string;
  triggerLabel?: string;
  prevIp?: string | null;
  ip?: string | null;
  geo?: string | null;
  note?: string;
  tone: AiTone;
}

interface ClaudeToolWorkbenchProps {
  phase: 'loading' | 'ready' | 'error';
  isScanning: boolean;
  maskIp: boolean;
  activeTab: WorkbenchTabId;
  onTabChange: (tab: WorkbenchTabId, source?: 'click' | 'jump') => void;
  checkup: ClaudeCheckupModel;
  manualChecks: ManualCheckState;
  onToggleManual: (id: ManualCheckId) => void;
  view: AiPageView;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  statusView: DerivedClaudeStatusView | null | undefined;
  statusLoading: boolean;
  stability: PlatformStabilitySummary | null | undefined;
  cliSession: CliSession | null;
  cliLoading: boolean;
  cliError: string | null;
  secondsLeft: number;
  siteOrigin: string;
  onRefreshSession: () => void;
  errorText: string;
  onErrorTextChange: (val: string) => void;
  onPresetClick: (preset: ErrorPresetChip) => void;
  onGotoPath: (target: 'term' | 'phone') => void;
  /** 扣分明细内容块（收进 Tab 1 顶部） */
  deductionsContent: ReactNode;
  /** 4 项深层证据（Radar / RDAP / /24 / Canvas·Audio，收进 Tab 1 抽屉） */
  evidenceCards?: EvidenceCardItem[];
  /** 9 维环境体检与本机信号（收进 Tab 1 抽屉） */
  envSlot: ReactNode;
  /** 底部排障明细与分享导出收口 */
  advancedFooter: ReactNode;
}

const LAYERS: readonly ChecklistLayer[] = ['网络层', '浏览器层', '服务层'];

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

export function ClaudeToolWorkbench({
  phase,
  isScanning,
  maskIp,
  activeTab,
  onTabChange,
  checkup,
  manualChecks,
  onToggleManual,
  view,
  assessment,
  verdict,
  report,
  statusView,
  statusLoading,
  stability,
  cliSession,
  cliLoading,
  cliError,
  secondsLeft,
  siteOrigin,
  onRefreshSession,
  errorText,
  onErrorTextChange,
  onPresetClick,
  onGotoPath,
  deductionsContent,
  evidenceCards,
  envSlot,
  advancedFooter,
}: ClaudeToolWorkbenchProps) {
  const header = usePanelVisibility('workbench', true);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [openEvidenceId, setOpenEvidenceId] = useState<string | null>(null);
  const [os, setOs] = useState<TerminalOs>('unix');
  const [cmdMode, setCmdMode] = useState<'deep' | 'simple'>('deep');
  const [copyFailed, setCopyFailed] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const envFoldRef = useRef<HTMLDetailsElement | null>(null);

  // Tab 4：被动出口值守（默认关闭，用户主动开启）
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
  const watchLogRef = useRef(watchLog);
  watchLogRef.current = watchLog;
  const lastErrorMatchSigRef = useRef<string | null>(null);

  const showIp = useCallback(
    (ip: string | null | undefined) => (ip ? formatDisplayIp(ip, maskIp) : '—'),
    [maskIp],
  );

  const copyText = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopyFailed(false);
        setCopiedKey(key);
        if (key === 'cmd' || key === 'cc') {
          trackEvent('cli_cmd_copy', {
            page: 'claude',
            source: 'workbench',
            kind: key === 'cc' ? 'claude_code' : cmdMode,
          });
        }
        if (key === 'cmd') {
          trackEvent('paths_cmd_copy', {
            page: 'claude',
            lang: 'zh',
            shell: resolvePathsShell(cmdMode, os),
          });
        }
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
      } catch {
        setCopyFailed(true);
        setCopiedKey(null);
      }
    },
    [cmdMode, os],
  );

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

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
          const geo = who.cfCountry ? formatCountryShort(who.cfCountry) : null;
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
          let newGeo = who.cfCountry ? formatCountryShort(who.cfCountry) : '未知地区';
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
            triggerLabel,
            prevIp,
            ip: nextIp,
            geo: [newGeo, newType].filter(Boolean).join(' · '),
            tone: 'bad',
          });
        } else if (triggerLabel !== '定时心跳') {
          appendWatchLog({
            kind: 'unchanged',
            title: `${triggerLabel} · 出口无变化`,
            triggerLabel,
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
      trackEvent(
        'exit_watch_action',
        buildExitWatchPayload({
          page: 'claude',
          lang: 'zh',
          action: 'start',
          driftDetected: false,
          beats: 0,
        }),
      );
      void probeExitOnce('建立本站值守基准');
    } else {
      const beats = watchBeatsRef.current;
      const driftDetected = watchLogRef.current.some((e) => e.kind === 'changed');
      appendWatchLog({
        kind: 'stop',
        title: '已停止值守',
        note: `本次共记录 ${beats} 次心跳`,
        tone: 'neutral',
      });
      trackEvent(
        'exit_watch_action',
        buildExitWatchPayload({
          page: 'claude',
          lang: 'zh',
          action: 'stop',
          driftDetected,
          beats,
        }),
      );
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
    a.download = 'ipqc-claude-exit-watch.json';
    a.click();
    URL.revokeObjectURL(url);
    trackEvent(
      'exit_watch_action',
      buildExitWatchPayload({
        page: 'claude',
        lang: 'zh',
        action: 'export_json',
        driftDetected: watchLog.some((e) => e.kind === 'changed'),
        beats: watchBeats,
      }),
    );
  }, [formatWatchDetail, maskIp, watchBeats, watchLog]);

  // 终端命令与本地 QR（ISO 标准 4 模块静区；令牌过期时停用命令与二维码）
  const sessionExpired = Boolean(cliSession && secondsLeft <= 0);
  const commands = useMemo(
    () =>
      cliSession?.token && !sessionExpired
        ? buildTerminalDeepCommands(siteOrigin, cliSession.token)
        : null,
    [cliSession?.token, sessionExpired, siteOrigin],
  );
  const mobileSyncUrl =
    cliSession?.token && !sessionExpired
      ? `${siteOrigin.replace(/\/+$/, '')}/cli?m=${cliSession.token}`
      : null;
  const qr = useMemo(() => (mobileSyncUrl ? generateQrCode(mobileSyncUrl, 4) : null), [mobileSyncUrl]);

  // 本地报错匹配结果
  const matchedErrors = useMemo(
    () =>
      matchClaudeErrorsLocally(errorText, {
        phase,
        isScanning,
        view,
        assessment,
        verdict,
        report,
        statusView,
        statusLoading,
        cliDeep: cliSession?.cliDeep ?? null,
        maskIp,
      }),
    [
      errorText,
      phase,
      isScanning,
      view,
      assessment,
      verdict,
      report,
      statusView,
      statusLoading,
      cliSession?.cliDeep,
      maskIp,
    ],
  );

  // 报错对照器零隐私埋点：仅上报命中的规则/预设枚举与 has_match，严禁上传任何粘贴原文
  useEffect(() => {
    const trimmed = errorText.trim();
    if (!trimmed) {
      lastErrorMatchSigRef.current = null;
      return;
    }
    const matchedPreset = ERROR_PRESETS.find((p) => p.sampleText === errorText)?.id ?? null;
    const payload = buildErrorMatcherPayload({
      page: 'claude',
      lang: 'zh',
      matchedRuleIds: matchedErrors.map((c) => c.id),
      preset: matchedPreset,
    });
    const sig = `${payload.preset ?? 'custom'}|${payload.rule_id}|${payload.has_match}`;
    if (lastErrorMatchSigRef.current === sig) return;

    const emit = () => {
      if (lastErrorMatchSigRef.current === sig) return;
      lastErrorMatchSigRef.current = sig;
      trackEvent('error_matcher_run', { ...payload, input_kind: matchedPreset ? 'preset' : 'manual' });
    };

    if (matchedPreset) {
      emit();
      return;
    }
    const timer = window.setTimeout(emit, 500);
    return () => window.clearTimeout(timer);
  }, [errorText, matchedErrors]);

  // Tab 轻量计数/状态
  const dedCount = view.deductions.filter((d) => d.tone !== 'neutral').length;
  const pathsLeft = (checkup.paths.terminal.checked ? 0 : 1) + (checkup.paths.mobile.checked ? 0 : 1);
  const hasPathConflict =
    (checkup.paths.terminal.checked && checkup.paths.terminal.tone === 'bad') ||
    (checkup.paths.mobile.checked && checkup.paths.mobile.tone === 'bad');

  const tabs: Array<{
    id: WorkbenchTabId;
    label: string;
    meta?: string;
    tone?: 'ok' | 'warn' | 'bad' | 'mute';
  }> = [
    {
      id: 'check',
      label: '环境体检',
      meta: dedCount > 0 ? `${dedCount}` : `${checkup.coverageDone}/${checkup.coverageTotal}`,
      tone: dedCount > 0 ? 'warn' : 'mute',
    },
    {
      id: 'paths',
      label: '多端核对',
      meta: hasPathConflict ? '冲突' : pathsLeft === 0 ? '✓' : undefined,
      tone: hasPathConflict ? 'bad' : pathsLeft === 0 ? 'ok' : 'mute',
    },
    {
      id: 'err',
      label: '报错排查',
    },
    {
      id: 'watch',
      label: '出口值守',
      meta: watchOn ? '值守中' : undefined,
      tone: watchOn ? 'ok' : 'mute',
    },
  ];

  const handleRowJump = (jumpId?: string) => {
    if (!jumpId) return;
    if (jumpId.startsWith('qc-chk-')) {
      if (activeTab !== 'check') {
        onTabChange('check', 'jump');
      }
      if (envFoldRef.current) {
        envFoldRef.current.open = true;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('ipqc:open-check', { detail: { key: jumpId.slice('qc-chk-'.length) } }),
        );
      }
    }
    jumpTo(jumpId, { waitMs: 60, block: 'center' });
  };

  const openEvidence = evidenceCards?.find((e) => e.id === openEvidenceId) ?? null;
  const firstWatchIpEntry = watchLog.find((e) => e.ip);
  const lastWatchIpEntry = [...watchLog].reverse().find((e) => e.ip);

  return (
    <section
      id="qc-workbench"
      className="qc-panel qc-wb qc-rise qc-jump"
      style={{ '--dl': '260ms' } as CSSProperties}
      aria-label="Claude 诊断与排查工作台"
      data-nosnippet
      data-replay-block=""
    >
      {/* ---- 顶栏：轻量下划线 4 标签 ---- */}
      <div ref={header} className="qc-wb-bar" role="tablist" aria-label="诊断与排查页签">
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
        {/* ======================== Tab 1：环境体检（扣分 + 3 条细分割线抽屉） ======================== */}
        {activeTab === 'check' ? (
          <div>
            {deductionsContent}

            <div className="qc-folds">
              {/* 抽屉 1：完整自检清单与 4 项深层溯源 */}
              <details className="qc-fold">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">完整体检清单与深层证据</span>
                  <span className="qc-fold-r">
                    <span>
                      已核对 {checkup.coverageDone}/{checkup.coverageTotal} 项
                      {checkup.issueCount > 0 ? ` · ${checkup.issueCount} 项关注` : ''}
                    </span>
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>

                <div className="qc-fold-b">
                  {/* 4 项同分不同命深层证据（点击可看数据来源、时间窗与边界） */}
                  {evidenceCards && evidenceCards.length > 0 ? (
                    <div className="qc-ev-inline">
                      <div className="qc-ev-strip">
                        {evidenceCards.map((ev) => {
                          const active = openEvidenceId === ev.id;
                          return (
                            <button
                              key={ev.id}
                              type="button"
                              className={`qc-ev-b${active ? ' is-on' : ''}`}
                              aria-expanded={active}
                              onClick={() => setOpenEvidenceId(active ? null : ev.id)}
                            >
                              <span className="qc-ev-k">
                                <span className={`qc-ev-dot is-${ev.tone}`} aria-hidden="true" />
                                <span>{ev.headline}</span>
                              </span>
                              <span className="qc-ev-s">{ev.subtitle}</span>
                            </button>
                          );
                        })}
                      </div>
                      {openEvidence ? (
                        <div className="qc-ev-pop" role="region" aria-label={openEvidence.headline}>
                          <div>
                            <b>数据来源</b>
                            {openEvidence.source}
                          </div>
                          <div>
                            <b>时间窗口</b>
                            {openEvidence.windowLabel}
                          </div>
                          <div className="is-cant">
                            <b>不能说明什么</b>
                            {openEvidence.cannotTell}
                          </div>
                          {openEvidence.href ? (
                            <div>
                              <a href={openEvidence.href} className="qc-lookup">
                                查看对应解释 ↓
                              </a>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="qc-fold-subh">
                    <span>系统自动实测 {checkup.autoMeasuredCount}/{checkup.autoRows.length} 项 · 多端 3 项</span>
                    <label className="qc-toggle">
                      <input
                        type="checkbox"
                        checked={onlyIssues}
                        onChange={(e) => setOnlyIssues(e.target.checked)}
                      />
                      <span>仅看异常（{checkup.issueCount}）</span>
                    </label>
                  </div>

                  {(() => {
                    const renderedGroups = LAYERS.map((layer) => {
                      const rows = checkup.autoRows.filter(
                        (r) =>
                          r.layer === layer &&
                          (!onlyIssues || r.tone === 'warn' || r.tone === 'bad'),
                      );
                      if (rows.length === 0) return null;
                      return (
                        <div key={layer} className="qc-ck-grp">
                          <h5>{layer}</h5>
                          {rows.map((r) => (
                            <div key={r.id} className="qc-ck-row">
                              <span className={`qc-ev-dot is-${r.tone} qc-ck-ic`} aria-hidden="true" />
                              <div className="qc-ck-nm">
                                {r.jumpId ? (
                                  <button
                                    type="button"
                                    className="qc-ck-link"
                                    onClick={() => handleRowJump(r.jumpId)}
                                  >
                                    {r.name}
                                  </button>
                                ) : (
                                  <span>{r.name}</span>
                                )}
                                <span className={`qc-ck-vl is-${r.tone}`}>{r.value}</span>
                              </div>
                              {r.note ? <div className="qc-ck-note">{r.note}</div> : null}
                            </div>
                          ))}
                        </div>
                      );
                    }).filter(Boolean);

                    return renderedGroups.length > 0 ? (
                      renderedGroups
                    ) : (
                      <div className="qc-empty">自动实测里没有异常项</div>
                    );
                  })()}

                  <div className="qc-ck-grp">
                    <h5>终端 / 其他设备（3 项）</h5>
                    {checkup.interactiveRows
                      .filter((r) => !onlyIssues || !r.done || r.tone === 'warn' || r.tone === 'bad')
                      .map((r) => (
                        <div key={r.id} className={`qc-ck-row${r.done ? '' : ' is-pend'}`}>
                          <span className={`qc-ev-dot is-${r.tone} qc-ck-ic`} aria-hidden="true" />
                          <div className="qc-ck-nm">
                            <span>{r.name}</span>
                            {r.done ? (
                              <span className={`qc-ck-vl is-${r.tone}`}>{r.value}</span>
                            ) : (
                              <button
                                type="button"
                                className="qc-mini"
                                onClick={() => onGotoPath(r.actionTarget)}
                              >
                                {r.actionLabel} →
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              </details>

              {/* 抽屉 2：9 维环境体检与本机信号（原生 <details> 保留 DOM 锚点，视觉折叠消除重复堆叠） */}
              <details ref={envFoldRef} className="qc-fold">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">9 维环境体检与本机信号</span>
                  <span className="qc-fold-r">
                    <span>时区 · 语言 · DNS · WebRTC · 指纹</span>
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>
                <div className="qc-fold-b qc-fold-env">{envSlot}</div>
              </details>

              {/* 抽屉 3：需你人工确认（4 项，localStorage 本机保存） */}
              <details className="qc-fold">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">需你人工确认</span>
                  <span className="qc-fold-r">
                    <span>已勾选 {checkup.manualDoneCount} / 4（仅本机保存）</span>
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>
                <div className="qc-fold-b">
                  {CLAUDE_MANUAL_CHECKS.map((item) => {
                    const checked = manualChecks[item.id];
                    return (
                      <label key={item.id} className={`qc-mchk${checked ? ' is-done' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleManual(item.id)}
                        />
                        <span className="qc-mchk-nm">{item.title}</span>
                        <span className="qc-mchk-how">
                          {item.howLead}{' '}
                          {item.howCode ? <code>{item.howCode}</code> : null}{' '}
                          {item.howRest}
                          {item.caution ? <span className="qc-mchk-warn"> {item.caution}</span> : null}
                        </span>
                      </label>
                    );
                  })}
                  <p className="qc-ck-foot">
                    勾选只保存在本机浏览器里，不上传服务器。账号、KYC、支付类问题不在网页检测范围内，可前往{' '}
                    <a
                      href="https://support.claude.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="qc-lookup"
                    >
                      Anthropic 帮助中心 ↗
                    </a>
                    。
                  </p>
                </div>
              </details>
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 2：多端核对（终端 & 手机） ======================== */}
        {activeTab === 'paths' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>多端出口核对 · 终端与手机</h3>
                <p>当前浏览器已自动检测。核对 Claude Code 终端请执行只读命令；核对其他设备请扫描二维码打开同步页。</p>
              </div>
              <span className="qc-pill is-neutral">
                会话令牌 {cliSession ? (secondsLeft > 0 ? `${formatCountdown(secondsLeft)} 后失效` : '已过期') : '准备中…'}
              </span>
            </div>

            {cliError ? (
              <div className="qc-empty" style={{ marginBottom: 12 }}>
                {cliError}{' '}
                <button type="button" className="qc-mini" onClick={onRefreshSession} style={{ marginLeft: 8 }}>
                  重试生成令牌
                </button>
              </div>
            ) : null}

            {copyFailed && <p role="alert" className="qc-inline-warn">复制失败，请选中需要的命令或链接手动复制。</p>}
            <div className="qc-tm">
              {/* 左栏：Claude Code 终端只读诊断 */}
              <div id="qc-term-box" className="qc-tm-box qc-jump">
                <div className="qc-tm-top">
                  <h4>Claude Code 终端 · 只读诊断</h4>
                  <div className="qc-seg">
                    <button
                      type="button"
                      className={cmdMode === 'deep' ? 'is-on' : ''}
                      onClick={() => setCmdMode('deep')}
                    >
                      深度 5 项核对
                    </button>
                    <button
                      type="button"
                      className={cmdMode === 'simple' ? 'is-on' : ''}
                      onClick={() => setCmdMode('simple')}
                    >
                      极简一行 curl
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
                      <b>②</b> 终端粘贴回车
                    </span>
                    <span className="qc-tm-step-sep" aria-hidden="true">
                      →
                    </span>
                    <span className="qc-tm-step">
                      <b>③</b> 回到本页看结果
                    </span>
                  </div>
                  {cmdMode === 'deep' ? (
                    <div className="qc-seg">
                      <button
                        type="button"
                        className={os === 'unix' ? 'is-on' : ''}
                        onClick={() => setOs('unix')}
                      >
                        macOS / Linux
                      </button>
                      <button
                        type="button"
                        className={os === 'powershell' ? 'is-on' : ''}
                        onClick={() => setOs('powershell')}
                      >
                        PowerShell
                      </button>
                    </div>
                  ) : null}
                </div>

                <p className="qc-tm-disclosure">
                  {cmdMode === 'simple'
                    ? '极简核对会把访问本站的终端出口 IP 关联到本次会话，不读取环境变量也不访问 Anthropic；复制给 Claude Code 时会自动使用 -o /dev/null，不在对话中打印明文 IP 与会话信息。'
                    : '深度核对会访问 Anthropic 和本站，回传出口 IP、直连 IP、IPv6、变量名和检查结果，不上传变量原值。'}
                </p>

                <pre className="qc-cmd">
                  {cliLoading && !commands
                    ? '# 正在申请 2 分钟有效的一次性会话令牌…'
                    : sessionExpired
                      ? '# 当前 2 分钟会话令牌已过期，请点击下方「刷新令牌」重新生成只读命令。'
                      : commands
                        ? cmdMode === 'simple'
                          ? commands.simpleCurl
                          : os === 'unix'
                            ? commands.unix
                            : commands.powershell
                        : '# 暂未获取令牌，请点击「刷新令牌」'}
                </pre>

                <div className="qc-acts" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="qc-btn is-primary"
                    disabled={!commands}
                    onClick={() => {
                      if (!commands) return;
                      const txt =
                        cmdMode === 'simple'
                          ? commands.simpleCurl
                          : os === 'unix'
                            ? commands.unix
                            : commands.powershell;
                      void copyText('cmd', txt);
                    }}
                  >
                    {copiedKey === 'cmd' ? '已复制命令 ✓' : '复制命令'}
                  </button>
                  <button
                    type="button"
                    className="qc-btn"
                    disabled={!commands}
                    onClick={() => {
                      if (!commands) return;
                      const promptTxt =
                        cmdMode === 'simple'
                          ? commands.claudeCodePrompts.simple
                          : os === 'unix'
                            ? commands.claudeCodePrompts.unix
                            : commands.claudeCodePrompts.powershell;
                      void copyText('cc', promptTxt);
                    }}
                  >
                    {copiedKey === 'cc' ? '已复制提示词 ✓' : '复制给 Claude Code'}
                  </button>
                  <button
                    type="button"
                    className="qc-btn"
                    disabled={cliLoading}
                    onClick={onRefreshSession}
                  >
                    {cliLoading ? '刷新中…' : '刷新令牌'}
                  </button>
                </div>

                <details className="qc-tm-safe">
                  <summary>
                    <span>
                      {cmdMode === 'deep'
                        ? '安全与隐私说明 · 只读不改配置，仅回传 5 类检查结果'
                        : '安全与隐私说明 · 单次只读 GET 请求，不改本机配置'}
                    </span>
                    <span className="qc-tm-safe-chev" aria-hidden="true">
                      ⌄
                    </span>
                  </summary>
                  <div className="qc-tm-safe-body">
                    {cmdMode === 'deep' ? (
                      <>
                        <p className="qc-tm-note">
                          命令全文透明展示，无 <code>curl | bash</code>；本地仅读取指定变量计算布尔状态，不上传变量原值；② 直连探测会将不经应用代理访问本站的出口 IP 回传至当前会话。
                        </p>
                        <div className="qc-fields">
                          <span className="qc-pill is-neutral">只回传 5 类检查结果：</span>
                          <span className="qc-pill is-neutral">① api.anthropic.com 出口</span>
                          <span className="qc-pill is-neutral">② 直连本站观测出口</span>
                          <span className="qc-pill is-neutral">③ 终端 IPv6</span>
                          <span className="qc-pill is-neutral">④ 白名单代理变量名（不含值）</span>
                          <span className="qc-pill is-neutral">⑤ NO_PROXY / 接口地址是否官方</span>
                        </div>
                      </>
                    ) : (
                      <p className="qc-tm-note">
                        只发一次只读 GET 请求，把访问本站的终端出口 IP 关联到本次会话并与浏览器比对，不读取环境变量、不访问 Anthropic，也不修改任何配置；复制给 Claude Code 时会自动使用 <code>-o /dev/null</code> 静默提交，不在模型上下文打印明文 IP 与会话信息。
                      </p>
                    )}
                  </div>
                </details>

                {/* 终端回传结果表 */}
                {cliSession?.cliIp || cliSession?.cliDeep ? (
                  <div className="qc-res">
                    <div className="qc-res-h">
                      <span>终端回传结果</span>
                      <span className={`qc-pill is-${checkup.paths.terminal.tone}`}>
                        {checkup.paths.terminal.headline}
                      </span>
                    </div>
                    <div className="qc-res-r">
                      <span>{cliSession.cliDeep?.anthropicIp ? 'API 出口' : '本站出口'}</span>
                      <span className="mono">
                        {showIp(cliSession.cliDeep?.anthropicIp ?? cliSession.cliIp)}
                        {cliSession.cliDeep?.anthropicLoc ? ` · ${cliSession.cliDeep.anthropicLoc}` : ''}
                        {cliSession.cliDeep?.anthropicColo ? ` · ${cliSession.cliDeep.anthropicColo}` : ''}
                      </span>
                    </div>
                    <div className="qc-res-r">
                      <span>与浏览器对比</span>
                      <span className={`qc-ck-vl is-${checkup.paths.terminal.tone}`}>
                        {checkup.interactiveRows[0]?.value || '已回传'}
                      </span>
                    </div>
                    {cliSession.cliDeep ? (
                      <>
                        <div className="qc-res-r">
                          <span>直连本站观测</span>
                          <span>
                            {cliSession.cliDeep.noproxyIp
                              ? `${showIp(cliSession.cliDeep.noproxyIp)}${cliSession.cliDeep.noproxyCountryName ? ` (${cliSession.cliDeep.noproxyCountryName})` : ''}`
                              : '未回传'}
                          </span>
                        </div>
                        <div className="qc-res-r">
                          <span>终端 IPv6</span>
                          <span className="mono">
                            {cliSession.cliDeep.cliIpv6 ? showIp(cliSession.cliDeep.cliIpv6) : '无 IPv6 出口'}
                          </span>
                        </div>
                        <div className="qc-res-r">
                          <span>代理变量名</span>
                          <span className="mono">
                            {cliSession.cliDeep.proxyEnvNames && cliSession.cliDeep.proxyEnvNames.length > 0
                              ? cliSession.cliDeep.proxyEnvNames.join(', ')
                              : '无'}
                          </span>
                        </div>
                        <div className="qc-res-r">
                          <span>两个布尔项</span>
                          <span>
                            NO_PROXY 含 localhost：
                            {cliSession.cliDeep.noProxyHasLocalhost === true
                              ? '是 ✓'
                              : cliSession.cliDeep.noProxyHasLocalhost === false
                                ? '否 ⚠'
                                : '未测'}
                            {' · '}
                            接口地址官方：
                            {cliSession.cliDeep.baseUrlIsOfficial === true
                              ? '是 ✓'
                              : cliSession.cliDeep.baseUrlIsOfficial === false
                                ? '否 ⚠'
                                : '未测'}
                          </span>
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : (
                  <p className="qc-ck-foot">等待终端执行命令回传（每 1.8 秒自动轮询会话状态）…</p>
                )}
              </div>

              {/* 右栏：手机 App 扫码同步（纯本地 SVG 二维码） */}
              <div id="qc-phone-box" className="qc-tm-box qc-jump">
                <div className="qc-tm-top">
                  <h4>其他设备 · 扫码对比</h4>
                  <span className="qc-pill is-neutral">本地生成 · 零外链</span>
                </div>

                <div className="qc-qr">
                  {qr ? (
                    <svg
                      viewBox={`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`}
                      shapeRendering="crispEdges"
                      aria-label="手机出口同步二维码"
                    >
                      <rect width={qr.viewBoxSize} height={qr.viewBoxSize} fill="#ffffff" />
                      <path d={qr.pathD} fill="#0b0c0e" />
                    </svg>
                  ) : (
                    <div className="qc-qr-sk" aria-hidden="true">
                      {sessionExpired ? '令牌已过期' : '生成中…'}
                    </div>
                  )}
                  <div className="qc-qr-t">
                    <p style={{ margin: '0 0 6px' }}>
                      {sessionExpired
                        ? '当前 2 分钟令牌已失效，请点击刷新获取新二维码：'
                        : '让另一台设备扫描二维码或打开同步链接，测得的浏览器出口会显示在这里。'}
                    </p>
                    {mobileSyncUrl ? (
                      <code className="qc-qr-url">
                        {maskIp
                          ? `${siteOrigin.replace(/^https?:\/\//, '')}/cli?m=****`
                          : mobileSyncUrl.replace(/^https?:\/\//, '')}
                      </code>
                    ) : null}
                    {mobileSyncUrl ? (
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className="qc-mini"
                          onClick={() => void copyText('mobile-url', mobileSyncUrl)}
                        >
                          {copiedKey === 'mobile-url' ? '已复制链接 ✓' : '复制同步链接'}
                        </button>
                      </div>
                    ) : (
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className="qc-mini"
                          disabled={cliLoading}
                          onClick={onRefreshSession}
                        >
                          刷新令牌与二维码
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <p className="qc-tm-note">
                  只测浏览器。按应用分流时，手机 App 可能使用不同出口。请勿公开分享同步链接。
                </p>

                {cliSession?.mobileSync ? (
                  <div className="qc-res">
                    <div className="qc-res-h">
                      <span>其他设备回传结果</span>
                      <span className={`qc-pill is-${checkup.paths.mobile.tone}`}>
                        {checkup.paths.mobile.headline}
                      </span>
                    </div>
                    <div className="qc-res-r">
                      <span>本站出口</span>
                      <span className="mono">
                        {showIp(cliSession.mobileSync.mobileIp)}
                        {cliSession.mobileSync.mobileCountry ? ` · ${cliSession.mobileSync.mobileCountry}` : ''}
                        {cliSession.mobileSync.mobileIpType ? ` · ${cliSession.mobileSync.mobileIpType}` : ''}
                      </span>
                    </div>
                    {cliSession.mobileSync.mobileClaudeIp ? (
                      <div className="qc-res-r">
                        <span>claude.ai 出口</span>
                        <span className="mono">
                          {showIp(cliSession.mobileSync.mobileClaudeIp)}
                          {cliSession.mobileSync.mobileClaudeCountry
                            ? ` · ${cliSession.mobileSync.mobileClaudeCountry}`
                            : ''}
                          {cliSession.mobileSync.mobileClaudeColo
                            ? ` · ${cliSession.mobileSync.mobileClaudeColo}`
                            : ''}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="qc-ck-foot">等待另一台设备打开同步页。</p>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 3：报错排查（本地匹配 + 脱敏求助单） ======================== */}
        {activeTab === 'err' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>报错对照器</h3>
                <p>报错原文里可能带组织 ID 或邮箱，只在你本机浏览器里用正则匹配，绝不上传任何文字。</p>
              </div>
              <span className="qc-pill is-ok">100% 本地匹配 · 不上传</span>
            </div>

            <div className="qc-er">
              <div>
                <textarea
                  className="qc-er-ta"
                  onPaste={() => trackEvent('claude_task_open', { task: 'local_paste' })}
                  value={errorText}
                  onChange={(e) => onErrorTextChange(e.target.value)}
                  placeholder="把 Claude 网页、App 或 Claude Code 的报错原文粘贴到这里，或点下方常见样例…"
                  aria-label="粘贴 Claude 报错原文（仅本地匹配不上传）"
                />
                <div className="qc-er-ex">
                  {ERROR_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      id={p.domId}
                      type="button"
                      className={`qc-mini${errorText === p.sampleText ? ' is-on' : ''}`}
                      onClick={() => onPresetClick(p)}
                    >
                      {p.label}
                    </button>
                  ))}
                  {errorText ? (
                    <button
                      type="button"
                      className="qc-mini"
                      onClick={() => onErrorTextChange('')}
                    >
                      清空
                    </button>
                  ) : null}
                </div>
              </div>

              <div>
                {!errorText.trim() ? (
                  <div className="qc-empty">
                    粘贴报错或点击左侧常见样例后，这里会按「官方状态 × 本页相关实测 × 归因层与官方去处」三栏给出对照。
                  </div>
                ) : matchedErrors.length === 0 ? (
                  <div className="qc-empty">
                    未匹配到已知报错类型。建议先看{' '}
                    <a
                      href="https://status.claude.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="qc-lookup"
                    >
                      Claude 官方状态页 ↗
                    </a>
                    ，或仅粘贴状态码（如 403 / 429）与英文关键句再试一次。
                  </div>
                ) : (
                  matchedErrors.map((card) => (
                    <div key={card.id} className="qc-hit">
                      <div className="qc-hit-h">
                        <span>{card.title}</span>
                        <span className="qc-pill is-neutral">{card.layer}</span>
                      </div>
                      <div className="qc-hit-g">
                        <div className="qc-hit-c">
                          <h6>官方状态</h6>
                          <ul>
                            <li>
                              <span className={`qc-ev-dot is-${card.officialTone}`} aria-hidden="true" />
                              <span>{card.officialText}</span>
                            </li>
                          </ul>
                        </div>
                        <div className="qc-hit-c">
                          <h6>本页相关实测</h6>
                          <ul>
                            {card.signals.length > 0 ? (
                              card.signals.map((sig, idx) => (
                                <li key={idx}>
                                  <span className={`qc-ev-dot is-${sig.tone}`} aria-hidden="true" />
                                  <span>
                                    {sig.jumpId ? (
                                      <button
                                        type="button"
                                        className="qc-ck-link"
                                        onClick={() => handleRowJump(sig.jumpId)}
                                      >
                                        {sig.label}：{sig.value}
                                      </button>
                                    ) : sig.actionTab === 'paths' ? (
                                      <button
                                        type="button"
                                        className="qc-ck-link"
                                        onClick={() => onGotoPath('term')}
                                      >
                                        {sig.label}：{sig.value} →
                                      </button>
                                    ) : (
                                      `${sig.label}：${sig.value}`
                                    )}
                                  </span>
                                </li>
                              ))
                            ) : (
                              <li>
                                <span className="qc-ev-dot is-neutral" aria-hidden="true" />
                                <span>{card.emptySignalNote ?? '该层问题不依赖本页网络实测。'}</span>
                              </li>
                            )}
                          </ul>
                        </div>
                        <div className="qc-hit-c">
                          <h6>归因层与官方去处</h6>
                          <ul>
                            {card.links.map((lk) => (
                              <li key={lk.href}>
                                <span className="qc-ev-dot is-neutral" aria-hidden="true" />
                                {lk.external ? (
                                  <a
                                    href={lk.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="qc-lookup"
                                  >
                                    {lk.label} ↗
                                  </a>
                                ) : (
                                  <Link href={lk.href} className="qc-lookup">
                                    {lk.label} →
                                  </Link>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                      {card.boundaryNote ? <div className="qc-hit-note">{card.boundaryNote}</div> : null}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 脱敏求助单（原在主卡，现收归排查 Tab） */}
            <div className="qc-wb-help">
              <div className="qc-wb-help-h">
                <b>需要发给他人协助排查？</b>
                <span>求助单只保留脱敏后的可达数与一致性，绝不含 IP、账号或报错原文。</span>
              </div>
              <PrivateSummary
                tool="claude"
                text={helpText(verdict, Boolean(checkup.paths.terminal.checked))}
              />
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 4：出口值守 ======================== */}
        {activeTab === 'watch' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>出口值守 · 开着页面就记录出口变化</h3>
                <p>用于发现休眠唤醒后换了出口、自动切节点跨国等波动；检测到切换后自动补查新出口归属。</p>
              </div>
              <Link href={`${STABILITY_GUIDE_PATH}#layers`} className="qc-lookup">
                为什么出口稳定重要 →
              </Link>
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
                      心跳只请求本站 <code>/api/whoami</code>，绝不碰任何 Claude 域名。
                    </li>
                    <li>
                      同时监听页面切回前台（<code>visibilitychange</code>）和网络恢复（<code>online</code>）。
                    </li>
                    <li>
                      浏览器会把后台标签页定时器限频到约 1 分钟一次，<b>抓不到秒级的短暂闪断</b>。
                    </li>
                    <li>不做“请你关掉代理试试”的演练：那样会让开着的 Claude 页面与终端直连本地网络。</li>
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
                    <b>本机 7 日 Claude 出口摘要</b>
                    <p style={{ margin: '4px 0 0' }}>
                      近 7 天记录 {stability.uniqueIps7d} 个出口 IP、{stability.uniqueCountries7d} 个国家/地区 ·{' '}
                      {stability.summary}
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
                      <span className="mono">
                        {showIp(firstWatchIpEntry.ip)}
                        {firstWatchIpEntry.geo ? ` · ${firstWatchIpEntry.geo}` : ''}
                      </span>
                    </div>
                    <div>
                      <small>最新一次</small>
                      <span
                        className={`mono ${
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

      {/* ---- 快捷排障条（仅在默认 Tab 1 展示，切到多端核对/出口值守时隐藏避免重复干扰） ---- */}
      {activeTab === 'check' ? (
        <div className="qc-wb-quick">
          <span className="qc-tri-h">遇到问题了？</span>
          <div className="qc-tri-track">
            {ERROR_PRESETS.slice(0, 4).map((preset) => (
              <button
                key={preset.id}
                id={preset.domId}
                type="button"
                className="qc-chip"
                aria-expanded={false}
                onClick={() => onPresetClick(preset)}
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              className="qc-lookup qc-tri-more"
              onClick={() => onTabChange('err', 'jump')}
            >
              粘贴报错原文对照 →
            </button>
          </div>
        </div>
      ) : null}

      {/* ---- 底部统一收口：排障明细与进阶工具 + 分享导出 ---- */}
      {advancedFooter}
    </section>
  );
}
