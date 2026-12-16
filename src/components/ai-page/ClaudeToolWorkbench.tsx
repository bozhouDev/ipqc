'use client';

/**
 * 方向 B · Claude 四标签仪器工作台（仅客户端挂载后渲染，包裹 data-nosnippet，绝不污染 SSR/SEO）：
 * - 顶部一行快捷排障条（「遇到问题了？」点一下直达 Tab 3 报错对照器）
 * - Tab 1：体检清单 (X/21) — 14 项系统自动实测 + 3 项终端/手机 + 4 项人工自查（localStorage 持久化）
 * - Tab 2：三端核对（终端 & 手机）— 透明只读命令（macOS/Linux + PowerShell）+ 零外部依赖本地 SVG 二维码扫码同步
 * - Tab 3：报错对照器 — 100% 本地正则匹配，绝不上传原文，输出「官方状态 × 本页相关实测 × 归因层与官方去处」
 * - Tab 4：出口值守 — 主动开启的被动监测（只请求本站 /api/whoami，监听 visibilitychange / online / 心跳）
 */
import Link from 'next/link';
import { trackEvent } from '@/lib/analytics/client';
import {
  buildErrorMatcherPayload,
  buildExitWatchPayload,
  resolvePathsShell,
} from '@/lib/analytics/workbench-events';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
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
  type ManualCheckId,
  type ManualCheckState,
  type TerminalOs,
} from '@/lib/ai-page/checkup-model';
import { jumpTo } from '@/lib/ai-page/jump';
import { generateQrCode } from '@/lib/ai-page/qr-svg';
import { STABILITY_GUIDE_PATH } from '@/lib/ai-page/triage';
import type { AiPageView, AiTone } from '@/lib/ai-page/view-model';
import type {
  AiEnvironmentAssessment,
  CliSession,
  IpReport,
  PlatformStabilitySummary,
  PlatformVerdict,
  WhoamiResponse,
} from '@/types/ipqc';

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
}: ClaudeToolWorkbenchProps) {
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [os, setOs] = useState<TerminalOs>('unix');
  const [cmdMode, setCmdMode] = useState<'deep' | 'simple'>('deep');
  const [copyFailed, setCopyFailed] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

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

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      setCopiedKey(key);
      if (key === 'cmd' || key === 'cc') {
        trackEvent('cli_cmd_copy', { page: 'claude', source: 'workbench', kind: key === 'cc' ? 'claude_code' : cmdMode });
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
  }, [cmdMode, os]);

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
      // 严格以本站 /api/whoami 实测建立值守基准，绝不拿分流的 Claude 出口混作基准避免误报跳变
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
    [errorText, phase, isScanning, view, assessment, verdict, report, statusView, statusLoading, cliSession?.cliDeep, maskIp],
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
      trackEvent('error_matcher_run', payload);
    };

    if (matchedPreset) {
      emit();
      return;
    }
    const timer = window.setTimeout(emit, 500);
    return () => window.clearTimeout(timer);
  }, [errorText, matchedErrors]);

  // Tab 角标计算
  const leftChecks = Math.max(0, checkup.coverageTotal - checkup.coverageDone);
  const pathsLeft = (checkup.paths.terminal.checked ? 0 : 1) + (checkup.paths.mobile.checked ? 0 : 1);
  const hasPathConflict =
    (checkup.paths.terminal.checked && checkup.paths.terminal.tone === 'bad') ||
    (checkup.paths.mobile.checked && checkup.paths.mobile.tone === 'bad');

  const tabs: Array<{
    id: WorkbenchTabId;
    title: string;
    sub: string;
    badgeText: string;
    badgeTone: 'ok' | 'warn' | 'bad' | 'mute';
  }> = [
    {
      id: 'check',
      title: `体检清单 (${checkup.coverageDone}/${checkup.coverageTotal})`,
      sub: '自动实测 + 人工确认',
      badgeText: leftChecks === 0 ? '✓' : String(leftChecks),
      badgeTone: leftChecks === 0 ? 'ok' : 'warn',
    },
    {
      id: 'paths',
      title: '三端核对（终端 & 手机）',
      sub: '只读命令 · 本地扫码',
      badgeText: hasPathConflict ? '冲突' : pathsLeft === 0 ? '✓' : String(pathsLeft),
      badgeTone: hasPathConflict ? 'bad' : pathsLeft === 0 ? 'ok' : 'warn',
    },
    {
      id: 'err',
      title: '报错对照器',
      sub: '100% 本地匹配',
      badgeText: '本地',
      badgeTone: 'mute',
    },
    {
      id: 'watch',
      title: '出口值守',
      sub: '被动 · 只打本站',
      badgeText: watchOn ? '值守中' : '未开',
      badgeTone: watchOn ? 'ok' : 'mute',
    },
  ];

  const handleRowJump = (jumpId?: string) => {
    if (!jumpId) return;
    if (jumpId.startsWith('qc-chk-') && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ipqc:open-check', { detail: { key: jumpId.slice('qc-chk-'.length) } }),
      );
    }
    jumpTo(jumpId, { block: 'center' });
  };

  const firstWatchIpEntry = watchLog.find((e) => e.ip);
  const lastWatchIpEntry = [...watchLog].reverse().find((e) => e.ip);

  return (
    <section
      id="qc-workbench"
      className="qc-wb qc-rise qc-jump"
      aria-label="Claude 工具工作台"
      data-nosnippet
      data-replay-block=""
    >
      {/* ---- 顶部一行快捷症状入口：保留「遇到问题了？」和 #triage-* 锚点，点选直达报错对照器 ---- */}
      <div className="qc-wb-quick">
        <span className="qc-tri-h">遇到问题了？</span>
        <div className="qc-tri-track">
          {ERROR_PRESETS.slice(0, 4).map((preset) => (
            <button
              key={preset.id}
              id={preset.domId}
              type="button"
              className="qc-chip"
              aria-expanded={activeTab === 'err' && errorText === preset.sampleText}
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

      {/* ---- 4 个文件夹式工作台页签 ---- */}
      <div className="qc-wb-tabs" role="tablist" aria-label="体检工具页签">
        {tabs.map((t) => {
          const isOn = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isOn}
              className={`qc-wb-tab${isOn ? ' is-on' : ''}`}
              onClick={() => onTabChange(t.id, 'click')}
            >
              <span className="qc-wb-tt">{t.title}</span>
              <span className="qc-wb-ts">{t.sub}</span>
              <span className={`qc-wb-bd is-${t.badgeTone}`}>{t.badgeText}</span>
            </button>
          );
        })}
      </div>

      {/* ---- 页签面板 ---- */}
      <div className="qc-wb-panel" role="tabpanel">
        {/* ======================== Tab 1：体检清单 ======================== */}
        {activeTab === 'check' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>
                  体检清单 · 已核对 {checkup.coverageDone}/{checkup.coverageTotal} 项
                </h3>
                <p>只出覆盖度，不出分。自动项已替你测完，剩下的交给你核对确认。</p>
              </div>
              <label className="qc-toggle">
                <input
                  type="checkbox"
                  checked={onlyIssues}
                  onChange={(e) => setOnlyIssues(e.target.checked)}
                />
                <span>仅看异常（{checkup.issueCount}）</span>
              </label>
            </div>

            <div className="qc-ck">
              {/* 左栏：系统自动实测 14 项 + 终端/手机 3 项 */}
              <div className="qc-ck-col">
                <h4>
                  <span>系统自动实测 · {checkup.autoRows.length} 项</span>
                  <small>已测 {checkup.autoMeasuredCount} 项 · 点条目可跳明细</small>
                </h4>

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
                  <h5>终端 / 手机层 · 跑一次就自动填（3 项）</h5>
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

              {/* 右栏：需你人工确认 4 项 */}
              <div className="qc-ck-col">
                <h4>
                  <span>需你人工确认 · {checkup.manualDoneCount}/4</span>
                  <small>勾选实时计入覆盖度</small>
                </h4>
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
            </div>
          </div>
        ) : null}

        {/* ======================== Tab 2：三端核对 ======================== */}
        {activeTab === 'paths' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>三端核对 · 浏览器之外的两条路</h3>
                <p>当前浏览器自动检测。要比对终端，请在运行 Claude Code 的设备上执行只读命令。要比对另一台设备，请在那台设备打开同步链接。</p>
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
              {/* 左卡：Claude Code 终端只读诊断 */}
              <div id="qc-term-box" className="qc-tm-box qc-jump">
                <div className="qc-tm-top">
                  <h4>② Claude Code 终端 · 只读诊断</h4>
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

                {cmdMode === 'deep' ? (
                  <div className="qc-tm-subrow">
                    <p className="qc-tm-note">
                      命令全文透明展示，无 <code>curl | bash</code>；本地仅读取指定变量计算布尔状态，不上传变量原值；② 直连探测会将绕过应用代理后访问本站的出口 IP 回传至当前会话。
                    </p>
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
                  </div>
                ) : (
                  <p className="qc-tm-note">
                    只发一次只读 GET 请求，比对终端与浏览器访问本站的出口 IP 是否一致。
                  </p>
                )}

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

                {cmdMode === 'deep' ? (
                  <div className="qc-fields">
                    <span className="qc-pill is-neutral">只回传 5 个字段：</span>
                    <span className="qc-pill is-neutral">① api.anthropic.com 出口</span>
                    <span className="qc-pill is-neutral">② 直连本站观测出口</span>
                    <span className="qc-pill is-neutral">③ 终端 IPv6</span>
                    <span className="qc-pill is-neutral">④ 白名单代理变量名（不含值）</span>
                    <span className="qc-pill is-neutral">⑤ NO_PROXY / 接口地址是否官方</span>
                  </div>
                ) : null}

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
                    onClick={() => commands && void copyText('cc', commands.claudeCodePrompt)}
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

              {/* 右卡：手机 App 扫码同步（纯本地 SVG 二维码） */}
              <div id="qc-phone-box" className="qc-tm-box qc-jump">
                <div className="qc-tm-top">
                  <h4>③ 另一台设备 · 浏览器对比</h4>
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
                        {maskIp ? `${siteOrigin.replace(/^https?:\/\//, '')}/cli?m=****` : mobileSyncUrl.replace(/^https?:\/\//, '')}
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
                      <span>手机回传结果</span>
                      <span className={`qc-pill is-${checkup.paths.mobile.tone}`}>
                        {checkup.paths.mobile.headline}
                      </span>
                    </div>
                    <div className="qc-res-r">
                      <span>手机本站出口</span>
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

        {/* ======================== Tab 3：报错对照器 ======================== */}
        {activeTab === 'err' ? (
          <div>
            <div className="qc-p-head">
              <div>
                <h3>报错对照器</h3>
                <p>报错原文里可能带组织 ID 或邮箱，所以只在你本机浏览器里用正则匹配，绝不上传任何文字。</p>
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

                {/* 嵌入 7 日历史简要统计 */}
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
    </section>
  );
}
