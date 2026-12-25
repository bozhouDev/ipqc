'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Info,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  EN_CHECKLIST_LAYERS,
  EN_CLAUDE_MANUAL_CHECKS,
  EN_ERROR_PRESETS,
  buildEnClaudeCodePrompt,
  buildEnTerminalDeepCommands,
  loadManualChecks,
  matchClaudeErrorsLocallyEn,
  type EnAutoCheckRow,
  type EnChecklistLayer,
  type EnClaudeCheckupModel,
  type EnInteractivePathCheckRow,
  type MatchedErrorCard,
} from '@/lib/en/claude-checkup-en';
import {
  ANTHROPIC_SUPPORTED_REGIONS_URL,
  CLAUDE_STATUS_URL,
  type EnClaudeStatusView,
  type EnClaudeViewModel,
} from '@/lib/en/claude-en-view';
import { trackEvent } from '@/lib/analytics/client';
import {
  buildErrorMatcherPayload,
  buildExitWatchPayload,
  resolvePathsShell,
} from '@/lib/analytics/workbench-events';
import { countryCodeToEnName, formatIpTypeEn } from '@/lib/en/formatters';
import { generateQrCode } from '@/lib/ai-page/qr-svg';
import { jumpTo } from '@/lib/ai-page/jump';
import { countryCodeToFlag, formatDisplayIp } from '@/components/ui/theme-tokens';
import type {
  AiEnvironmentAssessment,
  IpReport,
  PlatformStabilitySummary,
  PlatformVerdict,
} from '@/types/ipqc';

export type EnWorkbenchTab = 'checklist' | 'sync' | 'errors' | 'watch';
export type TriageSymptomId = '403' | 'captcha' | 'cli';
export type EnManualChecksMap = ReturnType<typeof loadManualChecks>;
export type EnManualCheckKey = keyof EnManualChecksMap;
export type EnCheckupCliDeep = Parameters<
  typeof import('@/lib/en/claude-checkup-en').buildEnClaudeCheckupModel
>[0]['cliDeep'];
export type EnCheckupMobileSync = Parameters<
  typeof import('@/lib/en/claude-checkup-en').buildEnClaudeCheckupModel
>[0]['mobileSync'];

type TerminalCommandMode = 'ipqc-cli' | 'deep' | 'simple';
type TerminalOsKind = 'unix' | 'powershell';

interface WatchLogEntry {
  id: string;
  atIso: string;
  kind: 'baseline' | 'steady' | 'drift' | 'error';
  ip: string | null;
  countryCode: string | null;
  summary: string;
}

export interface EnClaudeToolWorkbenchProps {
  activeTab: EnWorkbenchTab;
  onTabChange: (tab: EnWorkbenchTab, source?: 'click' | 'jump') => void;
  onTriageOpen?: (symptom: TriageSymptomId, source: 'chip' | 'hash') => void;
  model: EnClaudeCheckupModel;
  manualChecks: EnManualChecksMap;
  onToggleManualCheck: (id: EnManualCheckKey) => void;
  maskIp: boolean;
  siteOrigin: string;
  phase: 'loading' | 'ready' | 'error';
  isScanning: boolean;
  report: IpReport | null;
  view: EnClaudeViewModel | null;
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  statusView: EnClaudeStatusView;
  statusLoading: boolean;
  cliSession: {
    token: string;
    expiresInSec: number;
    status: 'idle' | 'creating' | 'waiting' | 'linked' | 'expired' | 'error';
    error?: string;
  } | null;
  cliDeep: EnCheckupCliDeep;
  mobileSync: EnCheckupMobileSync;
  onCreateOrRefreshSession: () => void;
  platformStability: PlatformStabilitySummary | null;
  selectedTriagePreset?: { symptom: TriageSymptomId; nonce: number } | null;
}

const TONE_DOT_CLASS: Record<string, string> = {
  ok: 'bg-emerald-500',
  pass: 'bg-emerald-500',
  warn: 'bg-amber-500',
  bad: 'bg-rose-500',
  fail: 'bg-rose-500',
  neutral: 'bg-slate-400',
  muted: 'bg-slate-400',
  info: 'bg-sky-500',
  pending: 'bg-slate-400',
};

const TONE_BADGE_CLASS: Record<string, string> = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  pass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warn: 'border-amber-200 bg-amber-50 text-amber-800',
  bad: 'border-rose-200 bg-rose-50 text-rose-800',
  fail: 'border-rose-200 bg-rose-50 text-rose-800',
  neutral: 'border-slate-200 bg-slate-50 text-slate-600',
  muted: 'border-slate-200 bg-slate-50 text-slate-600',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
  pending: 'border-slate-200 bg-slate-50 text-slate-600',
};

function getDotClass(tone: string | undefined): string {
  return (tone && TONE_DOT_CLASS[tone]) || 'bg-slate-400';
}

function getBadgeClass(tone: string | undefined): string {
  return (tone && TONE_BADGE_CLASS[tone]) || 'border-slate-200 bg-slate-50 text-slate-600';
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatClockEn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRiskLabelEn(risk: PlatformStabilitySummary['hoppingRisk'] | undefined): string {
  switch (risk) {
    case 'none':
      return 'Stable (consistent exit)';
    case 'moderate':
      return 'Moderate exit drift';
    case 'high':
      return 'Frequent exit switching';
    default:
      return 'Gathering baseline';
  }
}

export function EnClaudeToolWorkbench({
  activeTab,
  onTabChange,
  onTriageOpen,
  model,
  manualChecks,
  onToggleManualCheck,
  maskIp,
  siteOrigin,
  phase,
  isScanning,
  report,
  view,
  assessment,
  verdict,
  statusView,
  statusLoading,
  cliSession,
  cliDeep,
  mobileSync,
  onCreateOrRefreshSession,
  platformStability,
  selectedTriagePreset,
}: EnClaudeToolWorkbenchProps) {
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [cmdMode, setCmdMode] = useState<TerminalCommandMode>('ipqc-cli');
  const [osKind, setOsKind] = useState<TerminalOsKind>('unix');
  const [copiedKey, setCopiedKey] = useState<'cmd' | 'prompt' | 'qrlink' | null>(null);
  const initialPreset = selectedTriagePreset
    ? EN_ERROR_PRESETS.find(
        (p) => p.triageSymptom === selectedTriagePreset.symptom || p.id.includes(selectedTriagePreset.symptom)
      )
    : null;
  const [errorInput, setErrorInput] = useState(() => initialPreset?.sampleText ?? '');
  const [activePresetId, setActivePresetId] = useState<string | null>(() => initialPreset?.id ?? null);
  const errorTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Passive Exit Watch state
  const [watching, setWatching] = useState(false);
  const [checkingWatch, setCheckingWatch] = useState(false);
  const [watchNextSec, setWatchNextSec] = useState(60);
  const [watchBaseline, setWatchBaseline] = useState<{
    ip: string | null;
    countryCode: string | null;
    atIso: string;
  } | null>(null);
  const [watchLatest, setWatchLatest] = useState<{
    ip: string | null;
    countryCode: string | null;
    atIso: string;
  } | null>(null);
  const [watchEvents, setWatchEvents] = useState<WatchLogEntry[]>([]);
  const watchInFlightRef = useRef(false);
  const lastWatchNonceRef = useRef(0);
  const lastErrorMatchSigRef = useRef<string | null>(null);
  const watchingRef = useRef(watching);
  watchingRef.current = watching;
  const watchEventsRef = useRef(watchEvents);
  watchEventsRef.current = watchEvents;

  // Respect hash-driven or quick-symptom triage requests
  useEffect(() => {
    if (!selectedTriagePreset) return;
    const match = EN_ERROR_PRESETS.find(
      (p) => p.triageSymptom === selectedTriagePreset.symptom || p.id.includes(selectedTriagePreset.symptom)
    );
    if (match) {
      setErrorInput(match.sampleText);
      setActivePresetId(match.id);
      if (activeTab !== 'errors') {
        onTabChange('errors', 'jump');
      }
      window.setTimeout(() => {
        errorTextareaRef.current?.focus();
      }, 90);
    }
  }, [selectedTriagePreset, activeTab, onTabChange]);

  const copyText = useCallback(
    async (text: string, key: 'cmd' | 'prompt' | 'qrlink') => {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        if (key === 'cmd') {
          trackEvent('cli_cmd_copy', {
            page: 'en_claude',
            lang: 'en',
            source: 'workbench',
            kind: cmdMode === 'ipqc-cli' ? 'ipqc_cli' : cmdMode,
          });
          trackEvent('paths_cmd_copy', {
            page: 'en_claude',
            lang: 'en',
            shell: resolvePathsShell(cmdMode, osKind),
          });
        } else if (key === 'prompt') {
          trackEvent('cli_cmd_copy', {
            page: 'en_claude',
            lang: 'en',
            source: 'workbench',
            kind: 'claude_code',
          });
        }
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
      } catch {
        // Clipboard blocked in restricted browser contexts
      }
    },
    [cmdMode, osKind]
  );

  const handleSelectQuickSymptom = useCallback(
    (presetId: string) => {
      const preset = EN_ERROR_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      setActivePresetId(preset.id);
      setErrorInput(preset.sampleText);
      onTabChange('errors', 'jump');
      if (
        preset.triageSymptom === '403' ||
        preset.triageSymptom === 'captcha' ||
        preset.triageSymptom === 'cli'
      ) {
        onTriageOpen?.(preset.triageSymptom, 'chip');
      }
      window.setTimeout(() => {
        errorTextareaRef.current?.focus();
      }, 80);
    },
    [onTabChange, onTriageOpen]
  );

  const handleOpenPasteError = useCallback(() => {
    onTabChange('errors', 'jump');
    window.setTimeout(() => {
      errorTextareaRef.current?.focus();
    }, 80);
  }, [onTabChange]);

  const commands = useMemo(() => {
    const token = cliSession?.token || 'YOUR_SESSION_TOKEN';
    return buildEnTerminalDeepCommands(siteOrigin, token);
  }, [siteOrigin, cliSession?.token]);

  const activeCommandString = useMemo(() => {
    if (cmdMode === 'ipqc-cli') return commands.ipqcCli;
    if (cmdMode === 'simple') return commands.simpleCurl;
    return osKind === 'powershell' ? commands.powershell : commands.unix;
  }, [cmdMode, osKind, commands]);

  const activePromptString = useMemo(
    () => buildEnClaudeCodePrompt(commands, cmdMode, osKind),
    [commands, cmdMode, osKind],
  );

  const activeDisclosure =
    cmdMode === 'simple'
      ? 'Minimal check sends one read-only GET request to this site and links your terminal exit IP to this session; it does not read environment variables or contact Anthropic. Copy Prompt for Claude Code uses -o /dev/null so raw IPs and tokens are not printed into model context.'
      : cmdMode === 'deep'
        ? 'Deep check contacts Anthropic and this site, sending back your API exit IP, direct IP, IPv6, proxy variable names, and check results to this session. Raw variable values and credentials are never uploaded.'
        : 'ipqc-cli runs the read-only exit check against Anthropic and this site, linking your exit IPs, proxy variable names, and check results to this session without reading raw credentials.';

  const mobileSyncUrl = useMemo(() => {
    if (!cliSession?.token) return '';
    const base = siteOrigin.replace(/\/$/, '');
    return `${base}/en/claude?m=${encodeURIComponent(cliSession.token)}`;
  }, [siteOrigin, cliSession?.token]);

  const qrMatrix = useMemo(() => {
    if (!mobileSyncUrl) return null;
    return generateQrCode(mobileSyncUrl, 4);
  }, [mobileSyncUrl]);

  const matchedErrorCards = useMemo(() => {
    const trimmed = errorInput.trim();
    if (!trimmed) return [] as MatchedErrorCard[];
    return matchClaudeErrorsLocallyEn(trimmed, {
      phase,
      isScanning,
      view,
      assessment,
      verdict,
      report,
      statusView,
      statusLoading,
      cliDeep,
      maskIp,
    });
  }, [
    errorInput,
    phase,
    isScanning,
    view,
    assessment,
    verdict,
    report,
    statusView,
    statusLoading,
    cliDeep,
    maskIp,
  ]);

  // Privacy-safe error matcher telemetry: enum rule_id / preset / has_match ONLY (zero pasted raw text)
  useEffect(() => {
    const trimmed = errorInput.trim();
    if (!trimmed) {
      lastErrorMatchSigRef.current = null;
      return;
    }
    const matchedPreset =
      activePresetId ??
      EN_ERROR_PRESETS.find((p) => p.sampleText === errorInput)?.id ??
      null;
    const payload = buildErrorMatcherPayload({
      page: 'en_claude',
      lang: 'en',
      matchedRuleIds: matchedErrorCards.map((c) => c.id),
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
  }, [errorInput, activePresetId, matchedErrorCards]);

  // Passive Exit Watch probe — hits /api/whoami ONLY (never touches Anthropic endpoints)
  const runPassiveExitProbe = useCallback(
    async (reason: 'start' | 'manual' | 'interval' | 'visibility' | 'online') => {
      if (watchInFlightRef.current) return;
      watchInFlightRef.current = true;
      const runId = ++lastWatchNonceRef.current;
      setCheckingWatch(true);
      const nowIso = new Date().toISOString();

      try {
        const res = await fetch('/api/whoami', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          ip?: string | null;
          countryCode?: string | null;
        };
        if (runId !== lastWatchNonceRef.current) return;

        const ip = data.ip?.trim() || null;
        const cc = data.countryCode?.trim().toUpperCase() || null;
        setWatchLatest({ ip, countryCode: cc, atIso: nowIso });

        setWatchBaseline((prevBase) => {
          const baseIp = prevBase?.ip ?? report?.ip ?? ip;
          const baseCc = prevBase?.countryCode ?? report?.geo?.primary?.countryCode ?? cc;
          const nextBase = prevBase ?? { ip: baseIp, countryCode: baseCc, atIso: nowIso };

          setWatchEvents((prevLog) => {
            const previousEntry = prevLog[0];
            const compareIp = previousEntry?.ip ?? baseIp;
            const changed = Boolean(ip && compareIp && ip !== compareIp);

            let kind: WatchLogEntry['kind'] = 'steady';
            let summary = 'Exit IP unchanged';
            if (!prevBase && reason === 'start') {
              kind = 'baseline';
              summary = 'Baseline captured on watch start';
            } else if (changed) {
              kind = 'drift';
              const fromLabel = formatDisplayIp(compareIp, maskIp);
              const toLabel = formatDisplayIp(ip, maskIp);
              summary = `Exit IP drifted (${fromLabel} -> ${toLabel})`;
            } else if (reason === 'visibility') {
              summary = 'Refreshed on tab focus — unchanged';
            } else if (reason === 'online') {
              summary = 'Refreshed on network reconnect — unchanged';
            } else if (reason === 'manual') {
              summary = 'Manual check — unchanged';
            }

            const entry: WatchLogEntry = {
              id: `${nowIso}-${prevLog.length + 1}`,
              atIso: nowIso,
              kind,
              ip,
              countryCode: cc,
              summary,
            };
            return [entry, ...prevLog].slice(0, 60);
          });

          return nextBase;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Probe error';
        const errEntry: WatchLogEntry = {
          id: `${nowIso}-err-${lastWatchNonceRef.current}`,
          atIso: nowIso,
          kind: 'error',
          ip: null,
          countryCode: null,
          summary: `Whoami check failed (${msg})`,
        };
        setWatchEvents((prevLog) => [errEntry, ...prevLog].slice(0, 60));
      } finally {
        watchInFlightRef.current = false;
        setCheckingWatch(false);
        setWatchNextSec(60);
      }
    },
    [maskIp, report?.ip, report?.geo?.primary?.countryCode]
  );

  const toggleWatch = useCallback(() => {
    const next = !watchingRef.current;
    watchingRef.current = next;
    setWatching(next);
    if (next) {
      trackEvent(
        'exit_watch_action',
        buildExitWatchPayload({
          page: 'en_claude',
          lang: 'en',
          action: 'start',
          driftDetected: false,
          beats: 0,
        })
      );
      window.setTimeout(() => {
        void runPassiveExitProbe('start');
      }, 0);
    } else {
      const currentEvents = watchEventsRef.current;
      trackEvent(
        'exit_watch_action',
        buildExitWatchPayload({
          page: 'en_claude',
          lang: 'en',
          action: 'stop',
          driftDetected: currentEvents.some((e) => e.kind === 'drift'),
          beats: currentEvents.filter((e) => e.kind !== 'error').length,
        })
      );
    }
  }, [runPassiveExitProbe]);

  useEffect(() => {
    if (!watching) return;
    const tickTimer = window.setInterval(() => {
      setWatchNextSec((s) => (s <= 1 ? 60 : s - 1));
    }, 1000);
    const pollTimer = window.setInterval(() => {
      void runPassiveExitProbe('interval');
    }, 60_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runPassiveExitProbe('visibility');
      }
    };
    const onOnline = () => {
      void runPassiveExitProbe('online');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [watching, runPassiveExitProbe]);

  const handleExportWatchJson = useCallback(() => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'ipqc.cc/en/claude (passive /api/whoami exit watch)',
      maskedIps: maskIp,
      baseline: watchBaseline
        ? {
            ip: formatDisplayIp(watchBaseline.ip, maskIp),
            countryCode: watchBaseline.countryCode,
            atIso: watchBaseline.atIso,
          }
        : null,
      latest: watchLatest
        ? {
            ip: formatDisplayIp(watchLatest.ip, maskIp),
            countryCode: watchLatest.countryCode,
            atIso: watchLatest.atIso,
          }
        : null,
      sevenDayLocalSummary: platformStability
        ? {
            recordsCount: platformStability.records.length,
            uniqueIps7d: platformStability.uniqueIps7d,
            uniqueCountries7d: platformStability.uniqueCountries7d,
            hoppingRisk: platformStability.hoppingRisk,
          }
        : null,
      events: watchEvents.map((e) => ({
        atIso: e.atIso,
        kind: e.kind,
        ip: formatDisplayIp(e.ip, maskIp),
        countryCode: e.countryCode,
        summary: e.summary,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ipqc-claude-en-exit-watch.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    trackEvent(
      'exit_watch_action',
      buildExitWatchPayload({
        page: 'en_claude',
        lang: 'en',
        action: 'export_json',
        driftDetected: watchEvents.some((e) => e.kind === 'drift'),
        beats: watchEvents.filter((e) => e.kind !== 'error').length,
      })
    );
  }, [maskIp, watchBaseline, watchLatest, platformStability, watchEvents]);

  const jumpToDimension = useCallback((jumpId: string) => {
    window.dispatchEvent(new CustomEvent('ipqc:open-check', { detail: { id: jumpId } }));
    jumpTo(jumpId, { waitMs: 80, block: 'center', flash: true });
  }, []);

  const quickChips = useMemo(() => {
    const c403 = EN_ERROR_PRESETS.find((p) => p.triageSymptom === '403' || p.id.includes('403'));
    const cCap = EN_ERROR_PRESETS.find((p) => p.triageSymptom === 'captcha' || p.id.includes('captcha'));
    const cCli = EN_ERROR_PRESETS.find((p) => p.triageSymptom === 'cli' || p.id.includes('cli'));
    const c429 = EN_ERROR_PRESETS.find((p) => p.id.includes('429'));
    return { c403, cCap, cCli, c429 };
  }, []);

  const syncDoneCount = 1 + (cliDeep ? 1 : 0) + (mobileSync ? 1 : 0);
  const browserSiteIp = view?.exits.find((e) => e.key === 'site')?.ip ?? report?.ip ?? null;
  const browserClaudeIp = view?.exits.find((e) => e.key === 'platform')?.ip ?? browserSiteIp;
  const officialHasIncident = statusView.incidents.length > 0;

  return (
    <section
      className="qc-wb"
      id="qc-workbench"
      aria-label="Claude troubleshooting workbench"
      data-replay-block=""
    >
      {/* Quick symptom bar */}
      <div className="qc-wb-quick">
        <span className="qc-wb-quick-k">Seeing an error?</span>
        <div className="qc-wb-quick-chips">
          {quickChips.c403 && (
            <button
              type="button"
              id="triage-403"
              className={`qc-wb-chip ${activeTab === 'errors' && activePresetId === quickChips.c403.id ? 'is-active' : ''}`}
              onClick={() => handleSelectQuickSymptom(quickChips.c403!.id)}
            >
              403 Forbidden
            </button>
          )}
          {quickChips.cCap && (
            <button
              type="button"
              id="triage-captcha"
              className={`qc-wb-chip ${activeTab === 'errors' && activePresetId === quickChips.cCap.id ? 'is-active' : ''}`}
              onClick={() => handleSelectQuickSymptom(quickChips.cCap!.id)}
            >
              Turnstile / Captcha Loop
            </button>
          )}
          {quickChips.cCli && (
            <button
              type="button"
              id="triage-cli"
              className={`qc-wb-chip ${activeTab === 'errors' && activePresetId === quickChips.cCli.id ? 'is-active' : ''}`}
              onClick={() => handleSelectQuickSymptom(quickChips.cCli!.id)}
            >
              CLI Auth / 401
            </button>
          )}
          {quickChips.c429 && (
            <button
              type="button"
              className={`qc-wb-chip ${activeTab === 'errors' && activePresetId === quickChips.c429.id ? 'is-active' : ''}`}
              onClick={() => handleSelectQuickSymptom(quickChips.c429!.id)}
            >
              429 Rate Limit
            </button>
          )}
          <button
            type="button"
            className="qc-wb-chip font-semibold"
            onClick={handleOpenPasteError}
          >
            Paste exact error text &rarr;
          </button>
        </div>
      </div>

      {/* Tabs bar */}
      <div className="qc-wb-tabs" role="tablist" aria-label="Workbench tools">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'checklist'}
          className={`qc-wb-tab ${activeTab === 'checklist' ? 'is-active' : ''}`}
          onClick={() => onTabChange('checklist', 'click')}
        >
          Checkup List
          <span className="qc-wb-tab-n">
            ({model.coverageDone}/{model.coverageTotal})
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sync'}
          className={`qc-wb-tab ${activeTab === 'sync' ? 'is-active' : ''}`}
          onClick={() => onTabChange('sync', 'click')}
        >
          3-Path Sync (CLI &amp; Phone)
          <span className="qc-wb-tab-n">({syncDoneCount}/3)</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'errors'}
          className={`qc-wb-tab ${activeTab === 'errors' ? 'is-active' : ''}`}
          onClick={() => onTabChange('errors', 'click')}
        >
          Error Matcher
          {matchedErrorCards.length > 0 && (
            <span className="qc-wb-tab-n">({matchedErrorCards.length})</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'watch'}
          className={`qc-wb-tab ${activeTab === 'watch' ? 'is-active' : ''}`}
          onClick={() => onTabChange('watch', 'click')}
        >
          <span className="inline-flex items-center gap-1.5">
            {watching && (
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
            )}
            Exit Watch
          </span>
        </button>
      </div>

      {/* Tab 1: 21-Point Checkup List */}
      {activeTab === 'checklist' && (
        <div className="qc-wb-panel" role="tabpanel" aria-label="Checkup List">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3 mb-4">
            <div className="text-xs text-[var(--ink-secondary)]">
              <strong className="font-semibold text-[var(--ink-primary)]">
                {model.coverageDone}/{model.coverageTotal} verified
              </strong>{' '}
              ({model.autoMeasuredCount}/14 auto &middot; {model.interactiveDoneCount}/3 CLI &amp; mobile &middot;{' '}
              {model.manualDoneCount}/4 manual)
            </div>
            <button
              type="button"
              onClick={() => setIssuesOnly((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                issuesOnly
                  ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Issues only ({model.issueCount})
            </button>
          </div>

          {/* Part A: 14 Automated Checks by Layer */}
          <div className="space-y-5">
            {EN_CHECKLIST_LAYERS.map((layer: EnChecklistLayer) => {
              const rows = model.autoRows.filter((row: EnAutoCheckRow) => {
                if (row.layer !== layer) return false;
                if (!issuesOnly) return true;
                return row.tone === 'warn' || row.tone === 'bad';
              });
              if (rows.length === 0) return null;

              return (
                <div key={layer}>
                  <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    {layer}
                  </h4>
                  <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)]">
                    {rows.map((row: EnAutoCheckRow) => {
                      const title = row.name;
                      return (
                        <div
                          key={row.id}
                          className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5 text-sm"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <span
                              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${getDotClass(row.tone)}`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-[var(--ink-primary)]">{title}</span>
                                {!row.measured && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                                    Pending
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5">
                            <span
                              className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${getBadgeClass(row.tone)}`}
                            >
                              {row.value}
                            </span>
                            {row.jumpId && (
                              <button
                                type="button"
                                onClick={() => jumpToDimension(row.jumpId!)}
                                className="inline-flex items-center gap-0.5 text-xs font-medium text-sky-700 hover:text-sky-900"
                              >
                                Inspect
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {issuesOnly &&
              model.autoRows.every((r) => r.tone !== 'warn' && r.tone !== 'bad') && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900">
                  All automated checks currently look clean — toggle off &ldquo;Issues only&rdquo; to see every item.
                </div>
              )}

            {/* Part B: 3 Interactive CLI / Mobile Checks */}
            <div>
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Cross-Path Interactive Checks (3)
              </h4>
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)]">
                {model.interactiveRows
                  .filter((r: EnInteractivePathCheckRow) => !issuesOnly || r.tone === 'warn' || r.tone === 'bad')
                  .map((row: EnInteractivePathCheckRow) => {
                    const isMobile = row.actionTarget === 'phone';
                    return (
                      <div
                        key={row.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span
                            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${getDotClass(row.tone)}`}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-[var(--ink-primary)]">{row.name}</span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                {isMobile ? 'Phone QR' : 'CLI Sync'}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                          {row.value && (
                            <span
                              className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${getBadgeClass(row.tone)}`}
                            >
                              {row.value}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              onTabChange('sync', 'jump');
                              jumpTo(isMobile ? 'qc-phone-box' : 'qc-term-box', {
                                waitMs: 80,
                                block: 'center',
                                flash: true,
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] hover:border-slate-400"
                          >
                            {row.actionLabel} &rarr;
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Part C: 4 Manual Self-Checks */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Manual Self-Checks (4)
                </h4>
                <span className="text-[11px] text-[var(--ink-muted)]">
                  Saved in localStorage on this browser only
                </span>
              </div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)]">
                {EN_CLAUDE_MANUAL_CHECKS.map((item) => {
                  const key = item.id as EnManualCheckKey;
                  const checked = Boolean(manualChecks[key]);
                  return (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-sm"
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => onToggleManualCheck(key)}
                        className="flex flex-1 items-start gap-2.5 text-left"
                      >
                        {checked ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                        )}
                        <div>
                          <div className="font-medium text-[var(--ink-primary)]">{item.title}</div>
                          <p className="mt-0.5 text-xs leading-relaxed text-[var(--ink-muted)]">
                            {item.howLead}
                            {item.howRest ? ` ${item.howRest}` : ''}
                          </p>
                          {item.caution && (
                            <p className="mt-1 text-[11px] leading-relaxed text-amber-800">
                              {item.caution}
                            </p>
                          )}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleManualCheck(key)}
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                          checked
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                        }`}
                      >
                        {checked ? 'Verified' : 'Mark done'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: 3-Path Sync (CLI & Phone) */}
      {activeTab === 'sync' && (
        <div className="qc-wb-panel" role="tabpanel" aria-label="3-Path Sync">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Left: Terminal / Claude Code CLI Sync */}
            <div
              id="qc-term-box"
              className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-[var(--ink-secondary)]" />
                  <h4 className="text-sm font-semibold text-[var(--ink-primary)]">
                    Path 2 &middot; Claude Code CLI
                  </h4>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-medium ${
                      cliDeep
                        ? TONE_BADGE_CLASS.ok
                        : cliSession?.status === 'expired'
                          ? TONE_BADGE_CLASS.bad
                          : TONE_BADGE_CLASS.muted
                    }`}
                  >
                    {cliDeep
                      ? 'Synced'
                      : cliSession?.status === 'creating'
                        ? 'Creating session...'
                        : cliSession?.status === 'expired'
                          ? 'Session expired'
                          : 'Waiting for command'}
                  </span>
                  {cliSession && cliSession.expiresInSec > 0 && cliSession.status !== 'expired' && (
                    <span className="font-mono text-[var(--ink-muted)]">
                      {formatCountdown(cliSession.expiresInSec)}
                    </span>
                  )}
                </div>
              </div>

              {/* 3 Command Mode Toggle */}
              <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Terminal command mode">
                <button
                  type="button"
                  onClick={() => setCmdMode('ipqc-cli')}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    cmdMode === 'ipqc-cli'
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                  }`}
                >
                  ipqc-cli (1-Line)
                </button>
                <button
                  type="button"
                  onClick={() => setCmdMode('deep')}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    cmdMode === 'deep'
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Deep 5-Field
                </button>
                <button
                  type="button"
                  onClick={() => setCmdMode('simple')}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    cmdMode === 'simple'
                      ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                  }`}
                >
                  Minimal curl
                </button>
              </div>

              {cmdMode === 'deep' && (
                <div className="mt-2.5 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="text-[var(--ink-muted)]">Shell:</span>
                    <button
                      type="button"
                      onClick={() => setOsKind('unix')}
                      className={`rounded border px-2 py-0.5 font-medium ${
                        osKind === 'unix'
                          ? 'border-sky-600 bg-sky-50 text-sky-900'
                          : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      macOS / Linux
                    </button>
                    <button
                      type="button"
                      onClick={() => setOsKind('powershell')}
                      className={`rounded border px-2 py-0.5 font-medium ${
                        osKind === 'powershell'
                          ? 'border-sky-600 bg-sky-50 text-sky-900'
                          : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      PowerShell
                    </button>
                  </div>

                  {/* 5-field zero-secret telemetry badges */}
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      '1. API Exit IP',
                      '2. Direct Bypass Check',
                      '3. Terminal IPv6',
                      '4. Proxy Env Keys Only',
                      '5. NO_PROXY & BASE_URL',
                    ].map((badge) => (
                      <span
                        key={badge}
                        className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]"
                      >
                        {badge}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <pre className="mt-3 max-h-44 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100 whitespace-pre-wrap break-all">
                {activeCommandString}
              </pre>

              <p className="mt-2.5 text-[11px] leading-relaxed text-[var(--ink-muted)]">
                {activeDisclosure}
              </p>

              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void copyText(activeCommandString, 'cmd')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                >
                  {copiedKey === 'cmd' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedKey === 'cmd' ? 'Copied' : 'Copy Command'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(activePromptString, 'prompt')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-slate-400"
                >
                  {copiedKey === 'prompt' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedKey === 'prompt' ? 'Prompt Copied' : 'Copy Prompt for Claude Code'}
                </button>
                <button
                  type="button"
                  onClick={onCreateOrRefreshSession}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Token
                </button>
              </div>

              {/* Synced CLI Deep Results */}
              {cliDeep ? (
                <div className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs">
                  <div className="mb-2 font-semibold text-[var(--ink-primary)]">Synced Terminal Snapshot</div>
                  <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">API Exit</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {formatDisplayIp(cliDeep.anthropicIp ?? null, maskIp)}
                        {cliDeep.anthropicLoc ? ` · ${countryCodeToEnName(cliDeep.anthropicLoc)}` : ''}
                        {cliDeep.anthropicColo ? ` (${cliDeep.anthropicColo})` : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Browser Parity</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {cliDeep.anthropicIp && browserSiteIp
                          ? cliDeep.anthropicIp === browserSiteIp
                            ? 'Matches browser exit'
                            : 'Differs from browser exit'
                          : 'Recorded'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Direct Bypass Check</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {cliDeep.noproxyIp ? formatDisplayIp(cliDeep.noproxyIp, maskIp) : 'Same / none'}
                        {cliDeep.noproxyCountryCode
                          ? ` · ${countryCodeToEnName(cliDeep.noproxyCountryCode)}`
                          : ''}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Terminal IPv6</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {cliDeep.cliIpv6 ? formatDisplayIp(cliDeep.cliIpv6, maskIp) : 'IPv4-only / unavailable'}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-[11px] text-[var(--ink-muted)]">Proxy Env Var Names (keys only)</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {cliDeep.proxyEnvNames && cliDeep.proxyEnvNames.length > 0
                          ? cliDeep.proxyEnvNames.join(', ')
                          : 'None detected'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">NO_PROXY localhost</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {cliDeep.noProxyHasLocalhost ? 'Covered' : 'Not set'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">ANTHROPIC_BASE_URL Check</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {cliDeep.baseUrlIsOfficial ? 'Official endpoint / unset' : 'Custom endpoint set'}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <div className="mt-3 rounded-lg border border-dashed border-[var(--border-hairline)] p-3 text-xs text-[var(--ink-muted)]">
                  Run any command above in the same shell where you launch Claude Code; results auto-appear here within ~2 seconds.
                </div>
              )}
            </div>

            {/* Right: Mobile App / Phone QR Sync */}
            <div
              id="qc-phone-box"
              className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-[var(--ink-secondary)]" />
                  <h4 className="text-sm font-semibold text-[var(--ink-primary)]">
                    Path 3 &middot; Mobile App Exit
                  </h4>
                </div>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    mobileSync
                      ? TONE_BADGE_CLASS.ok
                      : cliSession?.status === 'expired'
                        ? TONE_BADGE_CLASS.bad
                        : TONE_BADGE_CLASS.muted
                  }`}
                >
                  {mobileSync
                    ? 'Synced'
                    : cliSession?.status === 'expired'
                      ? 'QR expired'
                      : 'Waiting for phone'}
                </span>
              </div>

              <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                <div className="shrink-0 rounded-xl border border-[var(--border-hairline)] bg-white p-2.5 shadow-xs">
                  {qrMatrix ? (
                    <svg
                      width={132}
                      height={132}
                      viewBox={`0 0 ${qrMatrix.viewBoxSize} ${qrMatrix.viewBoxSize}`}
                      shapeRendering="crispEdges"
                      role="img"
                      aria-label="QR code to sync mobile phone Claude exit"
                    >
                      <rect
                        x={0}
                        y={0}
                        width={qrMatrix.viewBoxSize}
                        height={qrMatrix.viewBoxSize}
                        fill="#ffffff"
                      />
                      <path d={qrMatrix.pathD} fill="#0f172a" />
                    </svg>
                  ) : (
                    <div className="flex h-[132px] w-[132px] items-center justify-center text-center text-[11px] text-slate-400">
                      Preparing QR...
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-2.5 text-xs">
                  <p className="leading-relaxed text-[var(--ink-secondary)]">
                    Scan with your phone camera or open the sync link on mobile Safari/Chrome to compare your phone&apos;s IP and <code className="font-mono">claude.ai</code> edge against desktop.
                  </p>
                  {mobileSyncUrl && (
                    <div className="truncate rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                      {mobileSyncUrl}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void copyText(mobileSyncUrl, 'qrlink')}
                      disabled={!mobileSyncUrl}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {copiedKey === 'qrlink' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedKey === 'qrlink' ? 'Link Copied' : 'Copy Sync Link'}
                    </button>
                    <button
                      type="button"
                      onClick={onCreateOrRefreshSession}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Refresh Token &amp; QR
                    </button>
                  </div>
                </div>
              </div>

              <p className="mt-3 text-[11px] leading-relaxed text-[var(--ink-muted)]">
                Honest boundary: mobile browser probes observe your phone&apos;s system tunnel / Wi-Fi / cellular exit, whereas native apps can still differ if split-tunnel rules or separate cellular fallback are active.
              </p>

              {/* Synced Mobile Results */}
              {mobileSync ? (
                <div className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs">
                  <div className="mb-2 font-semibold text-[var(--ink-primary)]">Synced Phone Snapshot</div>
                  <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Mobile Public IP</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {formatDisplayIp(mobileSync.mobileIp ?? null, maskIp)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Mobile Claude Exit</dt>
                      <dd className="font-mono font-medium text-[var(--ink-primary)]">
                        {mobileSync.mobileClaudeIp ? formatDisplayIp(mobileSync.mobileClaudeIp, maskIp) : 'Trace unavailable'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Country / Region</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {(() => {
                          const cc = (mobileSync.mobileClaudeCountry || mobileSync.mobileCountryCode || '').trim().toUpperCase();
                          if (!cc) return 'Unknown';
                          return `${countryCodeToFlag(cc)} ${countryCodeToEnName(cc)} (${cc})`;
                        })()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ink-muted)]">Network Type &amp; Colo</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {mobileSync.mobileIpType
                          ? formatIpTypeEn('unknown', mobileSync.mobileIpType)
                          : 'Unclassified'}
                        {mobileSync.mobileClaudeColo ? ` · ${mobileSync.mobileClaudeColo}` : ''}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-[11px] text-[var(--ink-muted)]">Parity vs Desktop Browser</dt>
                      <dd className="font-medium text-[var(--ink-primary)]">
                        {(() => {
                          const mobileExit = mobileSync.mobileClaudeIp || mobileSync.mobileIp;
                          if (!mobileExit || !browserClaudeIp) return 'Recorded';
                          return mobileExit === browserClaudeIp
                            ? 'Same egress IP as desktop browser'
                            : 'Different egress IP from desktop browser';
                        })()}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <div className="mt-3 rounded-lg border border-dashed border-[var(--border-hairline)] p-3 text-xs text-[var(--ink-muted)]">
                  Scan the QR code with your phone to verify whether mobile Wi-Fi or cellular routes through the same exit.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Local Error Matcher */}
      {activeTab === 'errors' && (
        <div className="qc-wb-panel" role="tabpanel" aria-label="Error Matcher">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
              <Search className="h-4 w-4 text-[var(--ink-muted)]" />
              <span>
                Rule matching runs 100% locally in your browser &mdash; pasted error text is never uploaded.
              </span>
            </div>
            {errorInput.trim().length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setErrorInput('');
                  setActivePresetId(null);
                }}
                className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                Clear text
              </button>
            )}
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            {EN_ERROR_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setActivePresetId(preset.id);
                  setErrorInput(preset.sampleText);
                }}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  activePresetId === preset.id
                    ? 'border-[var(--ink-primary)] bg-[var(--ink-primary)] text-white'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <textarea
            ref={errorTextareaRef}
            id="en-error-matcher-input"
            value={errorInput}
            onChange={(e) => {
              setErrorInput(e.target.value);
              setActivePresetId(null);
            }}
            rows={4}
            placeholder="Paste an exact Claude.ai, Anthropic API, Cloudflare Turnstile, or Claude Code CLI error message here..."
            className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-3 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-slate-500 focus:outline-none"
          />

          {errorInput.trim().length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-[var(--border-hairline)] p-4 text-xs text-[var(--ink-muted)]">
              Pick one of the common symptom chips above or paste raw logs/HTTP status lines to cross-check against official Claude service status and your live 3-path measurements.
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {matchedErrorCards.map((card: MatchedErrorCard) => (
                <article
                  key={card.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${getDotClass(card.officialTone)}`}
                        aria-hidden="true"
                      />
                      <h4 className="text-sm font-semibold text-[var(--ink-primary)]">{card.title}</h4>
                    </div>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${getBadgeClass(card.officialTone)}`}
                    >
                      {card.layer}
                    </span>
                  </div>

                  {/* 3-Column Evidence + Attribution */}
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
                    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
                      <div className="mb-1.5 font-semibold text-[var(--ink-primary)]">
                        1. Official Status
                      </div>
                      <div
                        className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-medium ${
                          officialHasIncident ? TONE_BADGE_CLASS.warn : TONE_BADGE_CLASS.ok
                        }`}
                      >
                        {statusLoading ? 'Checking...' : statusView.headline}
                      </div>
                      <p className="mt-2 leading-relaxed text-[var(--ink-secondary)]">
                        {card.officialText}
                      </p>
                    </div>

                    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
                      <div className="mb-1.5 font-semibold text-[var(--ink-primary)]">
                        2. Your Live Signals
                      </div>
                      {card.signals.length > 0 ? (
                        <ul className="space-y-1.5 text-[var(--ink-secondary)]">
                          {card.signals.map((sig, i) => (
                            <li key={i} className="flex items-start justify-between gap-2 leading-relaxed">
                              <div className="flex items-start gap-1.5">
                                <span
                                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${getDotClass(sig.tone)}`}
                                />
                                <span>
                                  <strong className="text-[var(--ink-primary)]">{sig.label}:</strong>{' '}
                                  {sig.value}
                                </span>
                              </div>
                              {sig.jumpId ? (
                                <button
                                  type="button"
                                  onClick={() => jumpToDimension(sig.jumpId!)}
                                  className="shrink-0 text-[11px] font-medium text-sky-700 hover:text-sky-900"
                                >
                                  Inspect
                                </button>
                              ) : sig.actionTab === 'paths' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onTabChange('sync', 'jump');
                                    jumpTo('qc-term-box', {
                                      waitMs: 80,
                                      block: 'center',
                                      flash: true,
                                    });
                                  }}
                                  className="shrink-0 text-[11px] font-medium text-sky-700 hover:text-sky-900"
                                >
                                  Verify CLI &rarr;
                                </button>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[var(--ink-muted)]">
                          {card.emptySignalNote ||
                            'Live network and browser signals populate automatically once the page scan completes.'}
                        </p>
                      )}
                    </div>

                    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
                      <div className="mb-1.5 font-semibold text-[var(--ink-primary)]">
                        3. Attribution &amp; Official Links
                      </div>
                      <p className="leading-relaxed text-[var(--ink-secondary)]">{card.boundaryNote}</p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {card.links.length > 0 ? (
                          card.links.map((lnk) =>
                            lnk.external ? (
                              <a
                                key={lnk.href}
                                href={lnk.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-white px-2 py-1 text-[11px] font-medium text-sky-800 hover:border-sky-400"
                              >
                                {lnk.label}
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <a
                                key={lnk.href}
                                href={lnk.href}
                                className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-white px-2 py-1 text-[11px] font-medium text-sky-800 hover:border-sky-400"
                              >
                                {lnk.label}
                              </a>
                            )
                          )
                        ) : (
                          <>
                            <a
                              href={CLAUDE_STATUS_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-white px-2 py-1 text-[11px] font-medium text-sky-800"
                            >
                              Claude Status
                              <ExternalLink className="h-3 w-3" />
                            </a>
                            <a
                              href={ANTHROPIC_SUPPORTED_REGIONS_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-white px-2 py-1 text-[11px] font-medium text-sky-800"
                            >
                              Supported Regions
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Passive Exit Watch */}
      {activeTab === 'watch' && (
        <div className="qc-wb-panel" role="tabpanel" aria-label="Exit Watch">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3 mb-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleWatch}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  watching
                    ? 'bg-rose-600 text-white hover:bg-rose-700'
                    : 'bg-[var(--ink-primary)] text-white hover:opacity-90'
                }`}
              >
                {watching ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {watching ? 'Pause Watch' : 'Start Passive Watch'}
              </button>

              <button
                type="button"
                onClick={() => void runPassiveExitProbe('manual')}
                disabled={checkingWatch}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-slate-400 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingWatch ? 'animate-spin' : ''}`} />
                Check Now
              </button>

              <button
                type="button"
                onClick={handleExportWatchJson}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-slate-400"
              >
                <Download className="h-3.5 w-3.5" />
                Export Log (JSON)
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
              <Clock className="h-3.5 w-3.5" />
              {watching ? (
                <span>Next passive poll in {watchNextSec}s</span>
              ) : (
                <span>Monitor paused</span>
              )}
            </div>
          </div>

          {/* Honest boundary notices */}
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-950 space-y-1">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
              <span>
                <strong>Passive endpoint only:</strong> polls <code className="font-mono">/api/whoami</code> on IPQC and never probes Anthropic domains or forces reconnects.
              </span>
            </div>
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
              <span>
                <strong>Browser timer throttling:</strong> browsers throttle <code className="font-mono">setInterval</code> in hidden tabs, so checks automatically fire again on <code className="font-mono">visibilitychange</code> and <code className="font-mono">online</code> events.
              </span>
            </div>
          </div>

          {/* 7-Day Local Summary + Baseline vs Latest */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 mb-4 text-xs">
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-3.5">
              <div className="mb-2 flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                <Activity className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                7-Day Local Exit History
              </div>
              {platformStability && platformStability.records.length > 0 ? (
                <dl className="grid grid-cols-2 gap-2">
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Saved Entries</dt>
                    <dd className="font-mono font-semibold text-[var(--ink-primary)]">
                      {platformStability.records.length}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Unique Exit IPs (7d)</dt>
                    <dd className="font-mono font-semibold text-[var(--ink-primary)]">
                      {platformStability.uniqueIps7d}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Countries (7d)</dt>
                    <dd className="font-mono text-[var(--ink-primary)]">
                      {platformStability.uniqueCountries7d}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--ink-muted)]">Stability</dt>
                    <dd className="font-medium text-[var(--ink-primary)]">
                      {formatRiskLabelEn(platformStability.hoppingRisk)}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-[var(--ink-muted)]">
                  No multi-run 7-day samples saved in localStorage yet. Each page scan records your local baseline automatically.
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-3.5">
              <div className="mb-2 flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                Baseline vs Latest Snapshot
              </div>
              <dl className="grid grid-cols-2 gap-2">
                <div>
                  <dt className="text-[11px] text-[var(--ink-muted)]">Baseline IP</dt>
                  <dd className="font-mono text-[var(--ink-primary)]">
                    {formatDisplayIp(watchBaseline?.ip ?? report?.ip ?? null, maskIp)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ink-muted)]">Latest Poll IP</dt>
                  <dd className="font-mono text-[var(--ink-primary)]">
                    {watchLatest ? formatDisplayIp(watchLatest.ip, maskIp) : 'Not polled yet'}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-[11px] text-[var(--ink-muted)]">Session Drift Status</dt>
                  <dd className="font-medium text-[var(--ink-primary)]">
                    {(() => {
                      const base = watchBaseline?.ip ?? report?.ip;
                      if (!watchLatest?.ip || !base) return 'Click "Start Passive Watch" or "Check Now" to monitor drift.';
                      return watchLatest.ip === base
                        ? 'Consistent — latest exit matches baseline.'
                        : 'Drift detected — exit IP shifted during this session.';
                    })()}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Watch Timeline */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)]">
            <div className="border-b border-[var(--border-hairline)] px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Session Watch Timeline ({watchEvents.length})
            </div>
            {watchEvents.length === 0 ? (
              <div className="px-3.5 py-4 text-xs text-[var(--ink-muted)]">
                No passive checks recorded in this session yet.
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)] max-h-60 overflow-y-auto">
                {watchEvents.map((ev) => {
                  const icon =
                    ev.kind === 'drift' ? (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                    ) : ev.kind === 'error' ? (
                      <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    );
                  return (
                    <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs">
                      <div className="flex items-center gap-2">
                        {icon}
                        <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                          {formatClockEn(ev.atIso)}
                        </span>
                        <span className="text-[var(--ink-primary)]">{ev.summary}</span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                        {ev.ip ? formatDisplayIp(ev.ip, maskIp) : '—'}
                        {ev.countryCode ? ` · ${countryCodeToEnName(ev.countryCode)}` : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
