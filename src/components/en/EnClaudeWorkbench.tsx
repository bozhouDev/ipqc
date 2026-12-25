'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { EnClaudeIdentityCard, type EnAiIdentityPhase } from '@/components/en/EnClaudeIdentityCard';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { useUi } from '@/components/layout/ToastProvider';
import { formatCompletedAgeEn } from '@/lib/probes/cache-freshness';
import {
  EnClaudeToolWorkbench,
  type EnCheckupCliDeep,
  type EnCheckupMobileSync,
  type EnManualCheckKey,
  type EnManualChecksMap,
  type EnWorkbenchTab,
  type TriageSymptomId,
} from '@/components/en/EnClaudeToolWorkbench';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import {
  collectBrowserEnvironmentSnapshot,
  type BrowserEnvironmentSnapshot,
} from '@/lib/probes/environment';
import { useClaudeStatus } from '@/components/inspector/use-claude-status';
import {
  EMPTY_MANUAL_CHECKS,
  buildEnClaudeCheckupModel,
  buildEnEvidenceCards,
  deriveEnOfficialStatus,
  loadManualChecks,
  saveManualChecks,
} from '@/lib/en/claude-checkup-en';
import {
  CLAUDE_STATUS_URL,
  EN_CLAUDE_DISCLAIMER,
  buildClaudeEnMarkdownCard,
  buildEnClaudeViewModel,
  buildEnExitDrift,
  deriveEnClaudeStatus,
  formatStatusTimestampEn,
  safeEnString,
  type EnClaudeViewModel,
} from '@/lib/en/claude-en-view';
import {
  bucketFirstPaintMs,
  bucketRevisitDays,
  bucketScanLatencyMs,
  bucketScanTotalMs,
  trackEvent,
} from '@/lib/analytics/client';
import {
  normalizeWorkbenchTab,
  shouldEmitScanTiming,
} from '@/lib/analytics/workbench-events';
import { countryCodeToEnName, syncSessionExitDiff } from '@/lib/en/formatters';
import { jumpTo } from '@/lib/ai-page/jump';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { resolvePlatformLocaleAlignment } from '@/lib/probes/locale-alignment';
import {
  clearPlatformHistory,
  peekLatestPlatformExit,
  readPlatformStability,
  recordPlatformExit,
  type PlatformExitRecord,
  type PlatformStabilitySummary,
} from '@/lib/probes/platform-history';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import {
  countryCodeToFlag,
  formatDisplayIp,
  isPrivateOrLoopbackIp,
} from '@/components/ui/theme-tokens';
import type {
  AiEnvironmentAssessment,
  CliLinkageFeedback,
  PlatformPrevExit,
} from '@/types/ipqc';

export interface EnClaudeWorkbenchProps {
  rejectedLookup?: boolean;
  rejectedLookupIp?: string | null;
}

type EnAssessmentCtx = Parameters<typeof buildEnClaudeViewModel>[0];
type LocalToneKey = keyof typeof TONE_CLASS;

const SESSION_DIFF_STORAGE_KEY = 'ipqc:en-claude:last-exit';

function asStringField(obj: unknown, keys: string[]): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    const val = rec[k];
    if (typeof val === 'string' && val.trim().length > 0) return val;
  }
  return null;
}

function toViewTone(tone: string | undefined): LocalToneKey {
  switch (tone) {
    case 'ok':
    case 'pass':
      return 'ok';
    case 'warn':
      return 'warn';
    case 'bad':
    case 'fail':
      return 'bad';
    default:
      return 'neutral';
  }
}

export function RejectedLookupNotice() {
  return (
    <div
      role="status"
      data-replay-block=""
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-950"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
        <div>
          <p className="font-semibold">
            This page checks your current connection only.
          </p>
          <p className="mt-0.5 leading-relaxed text-amber-900/90">
            Arbitrary IP lookup is not supported on the Claude Environment Workbench because measuring a remote address alone cannot observe your live browser, Claude edge, CLI, or mobile exit paths.
          </p>
        </div>
      </div>
      <Link
        href="/en"
        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-medium text-amber-950 hover:border-amber-500"
      >
        Open IP Purity Lookup →
      </Link>
    </div>
  );
}

function buildCliLinkageFeedback(
  cliDeep: EnCheckupCliDeep,
  browserIp: string | null,
  claudeIp: string | null
): CliLinkageFeedback | null {
  if (!cliDeep?.anthropicIp) return null;
  const cliIp = cliDeep.anthropicIp.trim();
  const refIp = (claudeIp || browserIp || '').trim();
  if (!refIp) return null;
  const matched = cliIp === refIp;
  return {
    status: matched ? 'matched' : 'mismatch',
    browserIp: refIp,
    cliIp,
    egressRelation: matched ? 'exact' : 'different',
    checkedAt: Date.now(),
  };
}

/** Format the English identity-card location and ASN line while stripping all Unicode Han characters. */
export function formatEnClaudeLocLine(
  verdictCountry: string | null | undefined,
  report: {
    geo?: { primary?: { countryCode?: string | null; city?: string | null } | null } | null;
    asn?: { asn?: number | string | null; org?: string | null } | null;
  } | null | undefined,
): string {
  const cc = (verdictCountry || report?.geo?.primary?.countryCode || '').toUpperCase();
  const countryName = cc ? countryCodeToEnName(cc) : 'Unknown region';
  const city = safeEnString(report?.geo?.primary?.city);
  const asn = report?.asn?.asn;
  const org = safeEnString(report?.asn?.org);
  const parts = [
    cc ? `${countryCodeToFlag(cc)} ${countryName}` : countryName,
    city || null,
    asn ? `AS${String(asn).replace(/^AS/i, '')}` : null,
    org || null,
  ].filter(Boolean);
  return parts.join(' · ');
}

export function EnClaudeWorkbench({
  rejectedLookup = false,
  rejectedLookupIp = null,
}: EnClaudeWorkbenchProps) {
  const { showToast, maskIp, maskIpReady, setMaskIp } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;
  const [mounted, setMounted] = useState(false);
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');
  const [copiedIp, setCopiedIp] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Workbench UI state
  const [workbenchTab, setWorkbenchTab] = useState<EnWorkbenchTab>('checklist');
  const [manualChecks, setManualChecks] = useState<EnManualChecksMap>(EMPTY_MANUAL_CHECKS);
  const [triagePreset, setTriagePreset] = useState<{ symptom: TriageSymptomId; nonce: number } | null>(null);
  const [statusExpanded, setStatusExpanded] = useState(false);
  const [dedOpen, setDedOpen] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [openChecks, setOpenChecks] = useState<Record<string, boolean>>({});
  const [completedAtIso, setCompletedAtIso] = useState<string | null>(null);
  const [scanRunKey, setScanRunKey] = useState(1);

  // CLI & Mobile 3-Path Sync session state
  const [cliSession, setCliSession] = useState<{
    token: string;
    expiresInSec: number;
    status: 'idle' | 'creating' | 'waiting' | 'linked' | 'expired' | 'error';
    error?: string;
  } | null>(null);
  const [cliDeep, setCliDeep] = useState<EnCheckupCliDeep>(null);
  const [mobileSync, setMobileSync] = useState<EnCheckupMobileSync>(null);
  const creatingSessionRef = useRef(false);
  const desktopBaselineIpRef = useRef<string | null>(null);
  const lastReportedCliKeyRef = useRef<string | null>(null);
  const sawLiveScanRef = useRef<string | null>(null);
  const timingTrackedRef = useRef<string | null>(null);
  const errorTrackedRef = useRef<string | null>(null);
  const hashHandledRef = useRef<string | null>(null);
  const manualChecksRef = useRef<EnManualChecksMap>(manualChecks);
  manualChecksRef.current = manualChecks;

  // Local 7-day history + previous run snapshot (peeked BEFORE writing current run)
  const [prevHistoryRecord, setPrevHistoryRecord] = useState<PlatformExitRecord | null>(null);
  const [platformStability, setPlatformStability] = useState<PlatformStabilitySummary | null>(null);
  const [browserSnapshot, setBrowserSnapshot] = useState<BrowserEnvironmentSnapshot | null>(null);
  const recordedRunRef = useRef<string | null>(null);

  // Primary IPQC scan with AI egress profile
  const { state, rescan, restoredFromCache, completedAtMs } = useIpqcScan({
    initialLookupIp: null,
    autoStart: true,
    scanOptions: {
      skipAi: false,
      egressProfile: 'ai',
      enrichSplitPlatformExit: true,
    },
    onLiveScanEvent(event, liveState) {
      const scanReport = liveState.ipReport;
      if (
        !scanReport ||
        !liveState.startedAt ||
        (liveState.mode === 'self' && isPrivateOrLoopbackIp(scanReport.ip))
      ) {
        return;
      }

      const startedMs = Date.parse(liveState.startedAt);
      if (event === 'first_report') {
        trackEvent('scan_first_paint', {
          page: 'en_claude',
          lang: 'en',
          mode: liveState.mode,
          first_paint_bucket: bucketFirstPaintMs(Date.now() - startedMs),
        });
        return;
      }

      const completedMs = liveState.completedAt
        ? Date.parse(liveState.completedAt)
        : Date.now();
      const hasUnavailable = (['claude', 'chatgpt', 'gemini'] as const).some(
        (id) => liveState.platforms[id]?.status === 'unavailable',
      );
      trackEvent(
        'scan_completed',
        {
          page: 'en_claude',
          lang: 'en',
          mode: liveState.mode,
          score_grade: scanReport.score.grade,
          ip_type: scanReport.ipType,
          ip_type_reason: scanReport.ipTypeReasonCode ?? 'unknown',
          ptr_status: scanReport.ptr?.status ?? 'not_queried',
          has_split_egress: Boolean(liveState.egress?.data?.splitRoutingDetected),
          has_unavailable: hasUnavailable,
          latency_bucket: bucketScanLatencyMs(completedMs - startedMs),
          ...(liveState.mode === 'self'
            ? { revisit_bucket: bucketRevisitDays(liveState.selfRevisitDays ?? null) }
            : {}),
        },
        { includeFirstTouch: true },
      );
    },
  });

  // Official Claude status feed (mounted client-side only)
  const statusHook = useClaudeStatus(mounted);

  const phase = state.phase;
  const isScanning =
    phase !== 'complete' && phase !== 'error' && phase !== 'idle';
  const report = mounted ? state.ipReport : null;
  const verdict = mounted ? state.platforms.claude : null;
  const egress = mounted ? state.egress : null;
  const webrtc = mounted ? state.webrtc : null;
  const dns = mounted ? state.dns : null;
  const environment = mounted ? state.environment : null;
  const browserSignals = mounted ? (state.browserSignals ?? null) : null;

  // Mount hydration + localStorage state
  useEffect(() => {
    setMounted(true);
    setSiteOrigin(window.location.origin);
    setManualChecks(loadManualChecks());
    setPrevHistoryRecord(peekLatestPlatformExit('claude'));
    setPlatformStability(readPlatformStability('claude', false));
    let cancelled = false;
    void Promise.resolve(collectBrowserEnvironmentSnapshot())
      .then((snap) => {
        if (!cancelled) setBrowserSnapshot(snap);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Capture completion timestamp once scan finishes
  useEffect(() => {
    if (phase === 'complete' || (!isScanning && report?.ip)) {
      setCompletedAtIso((prev) => prev ?? state.completedAt ?? new Date().toISOString());
    }
  }, [phase, isScanning, report?.ip, state.completedAt]);

  useEffect(() => {
    if (phase !== 'complete' || completedAtMs === null) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [phase, completedAtMs]);

  // Track live scan start & emit scan_timing once per real live self-scan (never on 10-min cache restore)
  useEffect(() => {
    if (state.startedAt && (state.phase === 'initializing' || state.phase === 'probing')) {
      sawLiveScanRef.current = state.startedAt;
    }
  }, [state.phase, state.startedAt]);

  useEffect(() => {
    if (
      !shouldEmitScanTiming({
        isSelfMode: state.mode === 'self',
        isComplete: state.phase === 'complete',
        hasReport: Boolean(report),
        startedAt: state.startedAt,
        hasScanTiming: Boolean(state.scanTiming),
        sawLiveScanStartedAt: sawLiveScanRef.current,
        lastTrackedStartedAt: timingTrackedRef.current,
      }) ||
      !report ||
      !state.startedAt ||
      !state.scanTiming
    ) {
      return;
    }
    timingTrackedRef.current = state.startedAt;
    trackEvent('scan_timing', {
      page: 'en_claude',
      lang: 'en',
      probe_set: 'all_ai',
      total_bucket: bucketScanTotalMs(state.scanTiming.totalMs),
      report_bucket:
        state.scanTiming.reportMs !== null
          ? bucketFirstPaintMs(state.scanTiming.reportMs)
          : 'unknown',
      last_unit: state.scanTiming.lastUnit,
      outcome: report.dataFreshness?.degraded ? 'offline_fallback' : 'full',
    });
  }, [state.mode, state.phase, state.startedAt, state.scanTiming, report]);

  useEffect(() => {
    if (
      state.phase !== 'error' ||
      !state.startedAt ||
      errorTrackedRef.current === state.startedAt
    ) {
      return;
    }
    errorTrackedRef.current = state.startedAt;
    trackEvent('scan_error', {
      page: 'en_claude',
      lang: 'en',
      mode: state.mode,
      stage: !report ? 'ip_report' : 'probes',
    });
  }, [state.phase, state.startedAt, state.mode, report]);

  // Reset completion clock on fresh scan
  const handleRetryScan = useCallback(() => {
    trackEvent('retest_click', {
      page: 'en_claude',
      lang: 'en',
      mode: 'self',
    });
    setCompletedAtIso(null);
    recordedRunRef.current = null;
    setScanRunKey((k) => k + 1);
    rescan({
      skipAi: false,
      egressProfile: 'ai',
      enrichSplitPlatformExit: true,
    });
  }, [rescan]);

  const handleToggleMaskIp = useCallback(() => {
    const next = !effectiveMaskIp;
    setMaskIp(next);
    showToast(
      next ? 'Masked IPs across pages' : 'Restored full IP display',
      'info',
    );
    trackEvent('hide_ip_toggle', {
      page: 'en_claude',
      lang: 'en',
      enabled: next,
    });
  }, [effectiveMaskIp, setMaskIp, showToast]);

  const handleWorkbenchTabChange = useCallback(
    (nextTab: EnWorkbenchTab, source: 'click' | 'jump' = 'click') => {
      setWorkbenchTab(nextTab);
      trackEvent('workbench_tab_switch', {
        page: 'en_claude',
        lang: 'en',
        tab: normalizeWorkbenchTab(nextTab),
        source,
      });
    },
    []
  );

  const cliLinkage = useMemo(
    () =>
      buildCliLinkageFeedback(
        cliDeep,
        report?.ip ?? null,
        verdict?.seenIp ?? null
      ),
    [cliDeep, report?.ip, verdict?.seenIp]
  );

  const localeAlignment = useMemo(() => {
    const envData = environment?.data ?? null;
    return resolvePlatformLocaleAlignment({
      isLookup: false,
      usesDifferentEgress: Boolean(verdict?.usesDifferentEgress),
      siteExitCountry: report?.geo?.primary?.countryCode ?? null,
      platformExitCountry: verdict?.seenCountry ?? report?.geo?.primary?.countryCode ?? null,
      platformExitTimezone: report?.geo?.primary?.timezone ?? null,
      existingTimezoneAlignment: envData?.timezoneAlignment ?? null,
      existingLanguageAlignment: envData?.languageAlignment ?? null,
      browserTimezone: browserSnapshot?.timezone ?? null,
      browserLanguages: browserSnapshot?.languages ?? [],
      hasPlatformReport: Boolean(verdict),
    });
  }, [environment?.data, browserSnapshot, verdict, report?.geo?.primary?.countryCode, report?.geo?.primary?.timezone]);

  // Compute English-ready environment assessment whenever live report/verdict arrive
  const assessment: AiEnvironmentAssessment | null = useMemo(() => {
    if (!mounted || !report || report.isPrivate) return null;
    return evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: report,
      verdict,
      egress,
      webrtc,
      dns,
      environment,
      timezoneAlignment: localeAlignment.timezoneAlignment,
      languageAlignment: localeAlignment.languageAlignment,
      browserSignals,
      cliLinkage,
      platformStability,
    });
  }, [
    mounted,
    report,
    verdict,
    egress,
    webrtc,
    dns,
    environment,
    localeAlignment.timezoneAlignment,
    localeAlignment.languageAlignment,
    browserSignals,
    cliLinkage,
    platformStability,
  ]);

  // Record 7-day local platform exit history ONLY after peeking previous exit
  useEffect(() => {
    if (!mounted || isScanning || phase !== 'complete') return;
    const effectiveIp = verdict?.seenIp || report?.ip;
    if (!effectiveIp) return;
    const runSignature = `${scanRunKey}-${effectiveIp}`;
    if (recordedRunRef.current === runSignature) return;
    recordedRunRef.current = runSignature;

    const latestBefore = peekLatestPlatformExit('claude');
    setPrevHistoryRecord(latestBefore);

    const cc = verdict?.seenCountry || report?.geo?.primary?.countryCode || null;
    recordPlatformExit('claude', {
      ip: effectiveIp,
      countryCode: cc,
      countryName: cc ? countryCodeToEnName(cc) : null,
      ipType: report?.ipType ?? 'unknown',
      asn: report?.asn?.asn ?? null,
    });

    setPlatformStability(readPlatformStability('claude', effectiveMaskIp));
  }, [mounted, isScanning, phase, scanRunKey, report, verdict, effectiveMaskIp]);

  // Refresh masked records when maskIp toggles
  useEffect(() => {
    if (!mounted) return;
    setPlatformStability(readPlatformStability('claude', effectiveMaskIp));
  }, [mounted, effectiveMaskIp]);

  // Create or refresh CLI / Phone sync session
  const createOrRefreshSession = useCallback(async () => {
    if (creatingSessionRef.current) return;
    creatingSessionRef.current = true;
    setCliSession((prev) => ({
      token: prev?.token ?? '',
      expiresInSec: 600,
      status: 'creating',
    }));

    try {
      const res = await fetch('/api/cli-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'claude' }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        token: string;
        expiresInSec?: number;
      };
      desktopBaselineIpRef.current = verdict?.seenIp || report?.ip || null;
      lastReportedCliKeyRef.current = null;
      setCliDeep(null);
      setMobileSync(null);
      setCliSession({
        token: data.token,
        expiresInSec: data.expiresInSec ?? 600,
        status: 'waiting',
      });
    } catch {
      setCliSession({
        token: '',
        expiresInSec: 0,
        status: 'error',
        error: 'Could not initialize temporary sync session. Click Refresh Token to try again.',
      });
    } finally {
      creatingSessionRef.current = false;
    }
  }, [verdict?.seenIp, report?.ip]);

  // Ensure a session exists once user enters Sync tab
  useEffect(() => {
    if (!mounted) return;
    if (workbenchTab === 'sync' && !cliSession && !creatingSessionRef.current) {
      void createOrRefreshSession();
    }
  }, [mounted, workbenchTab, cliSession, createOrRefreshSession]);

  // Poll /api/cli-session?t=... every 1.8s while active
  useEffect(() => {
    if (!mounted || !cliSession?.token) return;
    if (cliSession.status !== 'waiting' && cliSession.status !== 'linked') return;

    const poll = async () => {
      try {
        const res = await fetch(`/api/cli-session?t=${encodeURIComponent(cliSession.token)}`, {
          cache: 'no-store',
        });
        if (res.status === 404 || res.status === 410) {
          setCliSession((prev) => (prev ? { ...prev, status: 'expired', expiresInSec: 0 } : prev));
          return;
        }
        if (!res.ok) return;
        const payload = (await res.json()) as {
          expiresInSec?: number;
          cliIp?: string | null;
          isSameEgress?: boolean | null;
          cliDeep?: EnCheckupCliDeep;
          mobileSync?: EnCheckupMobileSync;
        };
        if (payload.cliDeep) {
          setCliDeep(payload.cliDeep);
        }
        if (payload.cliDeep || payload.cliIp) {
          const sig = `${cliSession.token}|${payload.cliDeep?.anthropicIp ?? payload.cliIp ?? ''}|${payload.cliDeep?.reportedAt ?? ''}`;
          if (lastReportedCliKeyRef.current !== sig) {
            lastReportedCliKeyRef.current = sig;
            const refExit = desktopBaselineIpRef.current;
            const cliExit = payload.cliDeep?.anthropicIp ?? payload.cliIp ?? null;
            const sameEgress =
              typeof payload.isSameEgress === 'boolean'
                ? payload.isSameEgress
                : cliExit && refExit
                  ? cliExit === refExit
                  : undefined;
            trackEvent('cli_linkage_result', {
              page: 'en_claude',
              lang: 'en',
              source: 'workbench',
              kind: payload.cliDeep ? 'deep' : 'simple',
              ...(typeof sameEgress === 'boolean' ? { same_egress: sameEgress } : {}),
            });
          }
        }
        if (payload.mobileSync) {
          setMobileSync(payload.mobileSync);
        }
        if (payload.cliDeep || payload.mobileSync) {
          setCliSession((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'linked',
                  expiresInSec: payload.expiresInSec ?? prev.expiresInSec,
                }
              : prev
          );
        }
      } catch {
        // Silent retry on next poll tick
      }
    };

    const interval = window.setInterval(() => {
      void poll();
    }, 1800);

    return () => window.clearInterval(interval);
  }, [mounted, cliSession?.token, cliSession?.status]);

  // Countdown session TTL
  useEffect(() => {
    if (!cliSession || cliSession.expiresInSec <= 0) return;
    if (cliSession.status !== 'waiting' && cliSession.status !== 'linked') return;

    const timer = window.setInterval(() => {
      setCliSession((prev) => {
        if (!prev || prev.expiresInSec <= 1) {
          return prev ? { ...prev, expiresInSec: 0, status: 'expired' } : prev;
        }
        return { ...prev, expiresInSec: prev.expiresInSec - 1 };
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [cliSession?.status, cliSession?.token]);

  useEffect(() => {
    const currentExit = verdict?.seenIp || report?.ip || null;
    if (
      desktopBaselineIpRef.current &&
      currentExit &&
      currentExit !== desktopBaselineIpRef.current &&
      cliDeep
    ) {
      desktopBaselineIpRef.current = currentExit;
    }
  }, [verdict?.seenIp, report?.ip, cliDeep]);

  const triageContextRef = useRef<{
    scanState: 'loading' | 'probing' | 'ready' | 'error';
    official: 'loading' | 'ok' | 'incident' | 'unknown';
    signalWarn: number;
  }>({
    scanState: 'loading',
    official: 'loading',
    signalWarn: 0,
  });

  const handleTriageOpen = useCallback(
    (symptom: TriageSymptomId, source: 'chip' | 'hash') => {
      const ctx = triageContextRef.current;
      trackEvent('triage_open', {
        page: 'en_claude',
        lang: 'en',
        symptom,
        source,
        scan_state: ctx.scanState,
        official: ctx.official,
        signal_warn: ctx.signalWarn,
      });
    },
    []
  );

  // Handle #terminal & #triage-* hash deep linking
  const applyHashRoute = useCallback(
    (rawHash: string, fromChange = false) => {
      const h = rawHash.replace(/^#/, '').toLowerCase();
      if (!h) return;
      if (!fromChange && hashHandledRef.current === h) return;
      if (h === 'terminal' || h === 'qc-term-box') {
        hashHandledRef.current = h;
        handleWorkbenchTabChange('sync', 'jump');
        if (!cliSession && !creatingSessionRef.current) {
          void createOrRefreshSession();
        }
        jumpTo('qc-term-box', { waitMs: 120, block: 'center', flash: true });
      } else if (h === 'phone' || h === 'qc-phone-box') {
        hashHandledRef.current = h;
        handleWorkbenchTabChange('sync', 'jump');
        if (!cliSession && !creatingSessionRef.current) {
          void createOrRefreshSession();
        }
        jumpTo('qc-phone-box', { waitMs: 120, block: 'center', flash: true });
      } else if (h === 'triage-403') {
        hashHandledRef.current = h;
        setTriagePreset({ symptom: '403', nonce: Date.now() });
        handleWorkbenchTabChange('errors', 'jump');
        handleTriageOpen('403', 'hash');
        jumpTo('qc-workbench', { waitMs: 100, block: 'start' });
      } else if (h === 'triage-captcha') {
        hashHandledRef.current = h;
        setTriagePreset({ symptom: 'captcha', nonce: Date.now() });
        handleWorkbenchTabChange('errors', 'jump');
        handleTriageOpen('captcha', 'hash');
        jumpTo('qc-workbench', { waitMs: 100, block: 'start' });
      } else if (h === 'triage-cli') {
        hashHandledRef.current = h;
        setTriagePreset({ symptom: 'cli', nonce: Date.now() });
        handleWorkbenchTabChange('errors', 'jump');
        handleTriageOpen('cli', 'hash');
        jumpTo('qc-workbench', { waitMs: 100, block: 'start' });
      }
    },
    [cliSession, createOrRefreshSession, handleTriageOpen, handleWorkbenchTabChange]
  );

  useEffect(() => {
    if (!mounted) return;
    if (window.location.hash) {
      applyHashRoute(window.location.hash, false);
    }
    const onHash = () => applyHashRoute(window.location.hash, true);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [mounted, applyHashRoute]);

  // Listen to ipqc:open-check events from Checklist rows
  useEffect(() => {
    const onOpenCheck = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: string }>).detail;
      const targetId = detail?.id;
      if (!targetId) return;

      if (targetId === 'qc-why-claude') {
        setDedOpen(true);
        return;
      }
      if (targetId === 'qc-adv-claude' || targetId === 'qc-history-claude') {
        setAdvOpen(true);
        return;
      }
      if (targetId.startsWith('qc-chk-')) {
        const key = targetId.slice('qc-chk-'.length);
        setOpenChecks((prev) => ({ ...prev, [key]: true }));
      }
    };

    window.addEventListener('ipqc:open-check', onOpenCheck);
    return () => window.removeEventListener('ipqc:open-check', onOpenCheck);
  }, []);

  const handleToggleManualCheck = useCallback((id: EnManualCheckKey) => {
    const prev = manualChecksRef.current;
    const checked = !prev[id];
    const next: EnManualChecksMap = { ...prev, [id]: checked };
    manualChecksRef.current = next;
    saveManualChecks(next);
    setManualChecks(next);
    const doneCount = Object.values(next).filter(Boolean).length;
    trackEvent('manual_check_toggle', {
      page: 'en_claude',
      lang: 'en',
      item_id: id,
      checked,
      done_count: doneCount,
    });
  }, []);

  const assessmentCtx: EnAssessmentCtx | null = useMemo(() => {
    if (!assessment) return null;
    return {
      assessment,
      verdict,
      report,
      maskIp: effectiveMaskIp,
    };
  }, [assessment, verdict, report, effectiveMaskIp]);

  const egressData = egress?.data ?? null;
  const webrtcData = webrtc?.data ?? null;
  const dnsData = dns?.data ?? null;
  const environmentData = environment?.data ?? null;

  const view: EnClaudeViewModel = useMemo(
    () =>
      buildEnClaudeViewModel(
        assessmentCtx as EnAssessmentCtx,
        verdict,
        report,
        egressData,
        webrtcData,
        cliLinkage,
        effectiveMaskIp,
        completedAtIso
      ),
    [assessmentCtx, verdict, report, egressData, webrtcData, cliLinkage, effectiveMaskIp, completedAtIso]
  );

  const statusView = useMemo(
    () => deriveEnClaudeStatus(statusHook.payload ?? null, statusHook.isLoading),
    [statusHook.payload, statusHook.isLoading]
  );

  const officialSummary = useMemo(
    () => deriveEnOfficialStatus(statusHook.payload ?? null, statusHook.isLoading),
    [statusHook.payload, statusHook.isLoading]
  );

  const sessionDiff = useMemo(() => {
    const currentIp = verdict?.seenIp || report?.ip || null;
    if (!mounted || !currentIp || isScanning) return null;
    return syncSessionExitDiff(
      SESSION_DIFF_STORAGE_KEY,
      currentIp,
      view.score,
      view.verdictSummary ?? 'Checked'
    );
  }, [mounted, verdict?.seenIp, report?.ip, isScanning, view.score, view.verdictSummary]);

  const exitDrift = useMemo(() => {
    if (!mounted) return null;
    if (isScanning) return 'pending' as const;
    const currentIp = verdict?.seenIp || report?.ip || null;
    if (!currentIp) return null;
    const cc = verdict?.seenCountry || report?.geo?.primary?.countryCode || null;

    const prevExit: PlatformPrevExit | null = prevHistoryRecord
      ? {
          ip: prevHistoryRecord.ip,
          countryCode: prevHistoryRecord.countryCode,
          countryName: prevHistoryRecord.countryName,
          ipType: prevHistoryRecord.ipType,
          asn: prevHistoryRecord.asn,
          seenAt: prevHistoryRecord.lastSeenAt,
        }
      : null;

    const stabilityCheck =
      assessment?.checks?.find((c) => c.key === 'ip_stability') ?? undefined;

    const historyDrift = buildEnExitDrift(
      prevExit,
      {
        ip: currentIp,
        countryCode: cc,
        ipType: report?.ipType,
      },
      stabilityCheck,
      platformStability?.uniqueIps7d ?? 1
    );
    if (historyDrift) return historyDrift;

    if (sessionDiff) {
      return {
        kind: 'ip_only' as const,
        soft: true,
        agoBucket: '1-24h' as const,
        interactive: true,
        tone: 'warn' as const,
        text: `Shifted vs last check (${sessionDiff.prevIpMasked})`,
        title: `Previous exit: ${sessionDiff.prevIpMasked} (${sessionDiff.prevSummary})`,
        ariaLabel: 'Exit IP shifted compared with previous session check',
      };
    }
    return null;
  }, [
    mounted,
    isScanning,
    verdict?.seenIp,
    verdict?.seenCountry,
    report?.ip,
    report?.ipType,
    report?.geo?.primary?.countryCode,
    prevHistoryRecord,
    assessment?.checks,
    platformStability?.uniqueIps7d,
    sessionDiff,
  ]);

  const evidenceCards = useMemo(
    () =>
      buildEnEvidenceCards({
        report,
        browserSignals,
        isScanning,
        maskIp: effectiveMaskIp,
      }),
    [report, browserSignals, isScanning, effectiveMaskIp]
  );

  const checkupModel = useMemo(() => {
    if (!mounted) return null;
    return buildEnClaudeCheckupModel({
      report,
      siteIp: report?.ip ?? null,
      assessment,
      verdict,
      egress: egressData,
      environment: environmentData,
      browserSignals,
      drift: exitDrift && exitDrift !== 'pending' ? exitDrift : null,
      statusView,
      statusLoading: statusHook.isLoading,
      cliLinkage,
      cliDeep,
      mobileSync,
      manualChecks,
      maskIp: effectiveMaskIp,
      isScanning,
      dns: dnsData,
      webrtc: webrtcData,
    });
  }, [
    mounted,
    report,
    assessment,
    verdict,
    egressData,
    environmentData,
    browserSignals,
    exitDrift,
    statusView,
    statusHook.isLoading,
    cliLinkage,
    cliDeep,
    mobileSync,
    manualChecks,
    effectiveMaskIp,
    isScanning,
    dnsData,
    webrtcData,
  ]);

  const heroPhase: EnAiIdentityPhase = useMemo(() => {
    if (!mounted) return 'loading';
    if (phase === 'error' && !report?.ip) return 'error';
    if (!report?.ip && isScanning) return 'loading';
    return 'ready';
  }, [mounted, phase, report?.ip, isScanning]);

  const rawHeroIp = verdict?.seenIp || report?.ip || null;
  const displayIp = rawHeroIp ? formatDisplayIp(rawHeroIp, effectiveMaskIp) : null;

  const locLine = useMemo(() => {
    if (!mounted || heroPhase !== 'ready') return null;
    return formatEnClaudeLocLine(verdict?.seenCountry, report);
  }, [mounted, heroPhase, verdict?.seenCountry, report]);

  const handleCopyIp = useCallback(async () => {
    if (!rawHeroIp) return;
    try {
      await navigator.clipboard.writeText(rawHeroIp);
      setCopiedIp(true);
      showToast(effectiveMaskIp ? 'Full IP copied' : 'IP address copied');
      window.setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      showToast('Copy failed — check browser clipboard permission or use HTTPS', 'warn');
    }
  }, [rawHeroIp, effectiveMaskIp, showToast]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!report) return;
    const md = buildClaudeEnMarkdownCard({
      report,
      view,
      checkedAtIso: completedAtIso ?? new Date().toISOString(),
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      showToast('Masked Markdown report copied to clipboard');
      trackEvent('share_export', {
        page: 'en_claude',
        lang: 'en',
        format: 'markdown_copy',
        mask_ip: true,
      });
      window.setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      showToast('Copy failed — check browser clipboard permission or use HTTPS', 'warn');
    }
  }, [report, view, completedAtIso, showToast]);

  const handleGotoPath = useCallback(
    (target: 'term' | 'phone') => {
      handleWorkbenchTabChange('sync', 'jump');
      if (!cliSession && !creatingSessionRef.current) {
        void createOrRefreshSession();
      }
      jumpTo(target === 'term' ? 'qc-term-box' : 'qc-phone-box', {
        waitMs: 100,
        block: 'center',
        flash: true,
      });
    },
    [cliSession, createOrRefreshSession, handleWorkbenchTabChange]
  );

  const handleClearHistory = useCallback(() => {
    clearPlatformHistory('claude');
    setPrevHistoryRecord(null);
    setPlatformStability(readPlatformStability('claude', effectiveMaskIp));
  }, [effectiveMaskIp]);

  const coverageMeta = checkupModel
    ? {
        done: checkupModel.coverageDone,
        total: checkupModel.coverageTotal,
        autoDone: checkupModel.autoMeasuredCount,
        interactiveLeft: Math.max(0, 3 - checkupModel.interactiveDoneCount),
        manualLeft: Math.max(0, 4 - checkupModel.manualDoneCount),
      }
    : null;

  const statusToneNormalized: 'ok' | 'warn' | 'bad' | 'neutral' =
    officialSummary.tone === 'ok' ||
    officialSummary.tone === 'warn' ||
    officialSummary.tone === 'bad'
      ? officialSummary.tone
      : 'neutral';

  triageContextRef.current = {
    scanState:
      heroPhase === 'loading'
        ? 'loading'
        : isScanning
          ? 'probing'
          : heroPhase === 'error'
            ? 'error'
            : 'ready',
    official: statusHook.isLoading
      ? 'loading'
      : statusView.incidents.length > 0
        ? 'incident'
        : statusToneNormalized === 'ok'
          ? 'ok'
          : 'unknown',
    signalWarn: checkupModel?.issueCount ?? 0,
  };

  const statusUpdatedIso = asStringField(statusView, [
    'officialUpdatedAt',
    'updatedAt',
    'fetchedAt',
  ]);
  const splitAlertTitle = asStringField(view.splitAlert, ['title', 'headline', 'label']);
  const splitAlertDetail = asStringField(view.splitAlert, ['detail', 'message', 'body', 'summary']);
  const historyRecords = platformStability?.records ?? [];

  return (
    <div className="qc-shell">
      {(rejectedLookup || Boolean(rejectedLookupIp)) && <RejectedLookupNotice />}

      {/* Top Instrument Toolbar */}
      <div className="qc-toolbar" data-nosnippet>
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
          {!mounted ? (
            <span className="qc-sk inline-block h-4 w-40" aria-hidden="true" />
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isScanning
                      ? 'bg-sky-500 animate-pulse'
                      : heroPhase === 'error'
                        ? 'bg-rose-500'
                        : 'bg-emerald-500'
                  }`}
                  aria-hidden="true"
                />
                {isScanning
                  ? 'Running live telemetry'
                  : heroPhase === 'error'
                    ? 'Unable to detect public exit IP'
                    : state.error && report
                      ? 'Offline fallback · previous telemetry'
                      : phase === 'complete' && completedAtMs !== null
                        ? (() => {
                            const ageText = formatCompletedAgeEn(
                              completedAtMs,
                              nowMs,
                              restoredFromCache,
                            );
                            if (report?.dataFreshness.degraded) return `${ageText} · Offline mode`;
                            if (report?.anonymousNetwork?.overallState === 'partial_unavailable') {
                              return `${ageText} · Partial sources`;
                            }
                            return ageText;
                          })()
                        : 'Instrument live · browser-verified'}
              </span>
              <span className="text-[var(--ink-muted)]">&middot;</span>
              <button
                type="button"
                onClick={() =>
                  jumpTo('qc-status-anchor', { waitMs: 40, block: 'center', flash: true })
                }
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium hover:border-slate-400"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    statusToneNormalized === 'ok'
                      ? 'bg-emerald-500'
                      : statusToneNormalized === 'warn'
                        ? 'bg-amber-500'
                        : statusToneNormalized === 'bad'
                          ? 'bg-rose-500'
                          : 'bg-slate-400'
                  }`}
                  aria-hidden="true"
                />
                {officialSummary.badgeLabel}
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 max-[380px]:gap-1 max-[380px]:[&>button]:px-2 max-[380px]:[&>button>svg]:hidden max-sm:[&>button]:min-h-8">
          <button
            type="button"
            aria-pressed={effectiveMaskIp}
            onClick={handleToggleMaskIp}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            {effectiveMaskIp ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {effectiveMaskIp ? 'Unmask IP' : 'Mask IP'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            disabled={!mounted || heroPhase !== 'ready'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50"
          >
            {copiedMd ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedMd ? 'Markdown Copied' : 'Copy Markdown'}
          </button>
          <button
            type="button"
            onClick={handleRetryScan}
            disabled={!mounted || isScanning}
            title={
              mounted && restoredFromCache
                ? 'Switched network or proxy? Re-check current exit'
                : undefined
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--bg-inverse)] px-3 py-1 text-xs font-medium text-[var(--ink-inverse)] hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            Re-test
          </button>
        </div>
      </div>

      {/* Expandable Official Anthropic Status Strip */}
      <div
        id="qc-status-anchor"
        className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] px-4 py-2.5 text-xs"
        data-nosnippet
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setStatusExpanded((o) => !o)}
            aria-expanded={statusExpanded}
            className="flex min-w-0 flex-1 items-center gap-2 text-left max-sm:basis-full"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                statusToneNormalized === 'ok'
                  ? 'bg-emerald-500'
                  : statusToneNormalized === 'warn'
                    ? 'bg-amber-500'
                    : statusToneNormalized === 'bad'
                      ? 'bg-rose-500'
                      : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            <span className="shrink-0 font-semibold text-[var(--ink-primary)]">Anthropic Official Status:</span>
            {!mounted ? (
              <span className="qc-sk inline-block h-3.5 w-32" aria-hidden="true" />
            ) : (
              <span className="min-w-0 flex-1 text-pretty text-[var(--ink-secondary)]">
                <span className="sm:hidden">{officialSummary.badgeLabel}</span>
                <span className="hidden sm:inline">{statusView.headline}</span>
              </span>
            )}
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition-transform ${
                statusExpanded ? 'rotate-180' : ''
              }`}
            />
          </button>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-muted)] max-sm:w-full max-sm:justify-between">
            {mounted && statusUpdatedIso && (
              <span>Updated {formatStatusTimestampEn(statusUpdatedIso)}</span>
            )}
            <button
              type="button"
              onClick={() => void statusHook.onRefresh()}
              className="rounded border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              Refresh
            </button>
            <a
              href={CLAUDE_STATUS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-sky-700 hover:text-sky-900"
            >
              status.claude.com
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        {statusExpanded && mounted && (
          <div className="mt-3 border-t border-[var(--border-hairline)] pt-3 space-y-2.5">
            {statusView.components.length > 0 && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {statusView.components.map((comp) => (
                  <div
                    key={comp.id}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5"
                  >
                    <span className="font-medium text-[var(--ink-primary)]">{comp.name}</span>
                    <span className={TONE_CLASS[toViewTone(comp.tone)]}>
                      {comp.statusLabel}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {statusView.incidents.length > 0 && (
              <div className="space-y-1.5">
                {statusView.incidents.map((inc) => {
                  const detail = asStringField(inc, ['latestMessage', 'body', 'status']);
                  return (
                    <div
                      key={inc.id}
                      className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-950"
                    >
                      <div className="font-semibold">{inc.name}</div>
                      {detail && (
                        <p className="mt-0.5 text-[11px] leading-relaxed">{detail}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hero Identity Card */}
      <EnClaudeIdentityCard
        mounted={mounted}
        scanComplete={mounted && state.phase === 'complete'}
        phase={heroPhase}
        platformName="Claude"
        view={view}
        runKey={mounted ? String(scanRunKey) : null}
        displayIp={displayIp}
        locLine={locLine}
        maskIp={effectiveMaskIp}
        copied={copiedIp}
        checked={
          checkupModel
            ? { done: checkupModel.autoMeasuredCount, total: 14 }
            : null
        }
        onCopy={() => void handleCopyIp()}
        onToggleMask={handleToggleMaskIp}
        onWhy={() => {
          setDedOpen(true);
          jumpTo('qc-why-claude', { waitMs: 60, block: 'center', flash: true });
        }}
        onRetry={handleRetryScan}
        drift={exitDrift}
        onDriftClick={() => {
          setAdvOpen(true);
          jumpTo('qc-history-claude', { waitMs: 80, block: 'center', flash: true });
        }}
        coverage={coverageMeta}
        onCoverageClick={() => {
          handleWorkbenchTabChange('checklist', 'jump');
          jumpTo('qc-workbench', { waitMs: 60, block: 'start' });
        }}
        officialStatus={
          mounted
            ? {
                tone: statusToneNormalized,
                label: officialSummary.badgeLabel,
              }
            : null
        }
        onOfficialStatusClick={() => {
          setStatusExpanded(true);
          jumpTo('qc-status-anchor', { waitMs: 60, block: 'center', flash: true });
        }}
        evidenceCards={mounted ? evidenceCards : undefined}
        paths={checkupModel?.paths ?? null}
        onGotoPath={handleGotoPath}
      />

      {/* Multi-Path Exit Strip */}
      <section
        className="qc-exits is-ai"
        aria-label="Multi-path Claude egress comparison"
        data-nosnippet
        data-replay-block=""
      >
        {view.exits.map((exit) => {
          const isCliTile = exit.key === 'terminal';
          return (
            <div key={exit.key} className="qc-exit">
              <div className="flex items-center justify-between gap-2">
                <span className="qc-exit-k">{exit.label}</span>
                {isCliTile && mounted && (
                  <button
                    type="button"
                    onClick={() => handleGotoPath('term')}
                    className="text-[11px] font-medium text-sky-700 hover:text-sky-900"
                  >
                    Verify &rarr;
                  </button>
                )}
              </div>
              <div className="qc-exit-v">
                {!mounted ? (
                  <span className="qc-sk inline-block h-4 w-28" aria-hidden="true" />
                ) : (
                  <span className="font-mono">{exit.display}</span>
                )}
              </div>
              <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                <span>{mounted ? exit.note : ''}</span>
              </div>
            </div>
          );
        })}
      </section>

      {/* Client-only 4-Tab Interactive Tool Workbench */}
      {mounted && checkupModel && (
        <div data-nosnippet>
          <EnClaudeToolWorkbench
            activeTab={workbenchTab}
            onTabChange={handleWorkbenchTabChange}
            onTriageOpen={handleTriageOpen}
            model={checkupModel}
            manualChecks={manualChecks}
            onToggleManualCheck={handleToggleManualCheck}
            maskIp={effectiveMaskIp}
            siteOrigin={siteOrigin}
            phase={heroPhase}
            isScanning={isScanning}
            report={report}
            view={view}
            assessment={assessment}
            verdict={verdict}
            statusView={statusView}
            statusLoading={statusHook.isLoading}
            cliSession={cliSession}
            cliDeep={cliDeep}
            mobileSync={mobileSync}
            onCreateOrRefreshSession={() => void createOrRefreshSession()}
            platformStability={platformStability}
            selectedTriagePreset={triagePreset}
          />
        </div>
      )}

      {/* Expandable Score Deduction Ledger (#qc-why-claude) */}
      <section id="qc-why-claude" className="qc-ded" data-nosnippet data-replay-block="">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
          aria-expanded={dedOpen}
          onClick={() => setDedOpen((o) => !o)}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
              <span>Score Deduction Ledger</span>
              {mounted && view.deductions.length > 0 && (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  {view.deductions.length} {view.deductions.length === 1 ? 'deduction' : 'deductions'}
                </span>
              )}
            </div>
            <p className="mt-0.5 font-mono text-xs text-[var(--ink-muted)]">
              {!mounted ? (
                <span className="qc-sk inline-block h-3.5 w-48" aria-hidden="true" />
              ) : (
                view.sum || 'Scoring ledger updates once telemetry stabilizes'
              )}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--ink-secondary)]">
            {dedOpen ? 'Collapse' : 'Expand full ledger'}
            <ChevronDown className={`h-4 w-4 transition-transform ${dedOpen ? 'rotate-180' : ''}`} />
          </span>
        </button>

        {dedOpen && mounted && (
          <div className="border-t border-[var(--border-hairline)] px-4 py-3 space-y-3">
            {view.deductions.length === 0 ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900">
                No deductions triggered in the current signals — score reflects baseline environmental trust without caps or penalties.
              </div>
            ) : (
              view.deductions.map((ded) => (
                <div
                  key={ded.id}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-rose-700">
                        {ded.hardCap !== undefined
                          ? `Cap <= ${ded.hardCap}`
                          : ded.delta !== null
                            ? `-${Math.abs(ded.delta)} pts`
                            : ded.tag}
                      </span>
                      <span className="font-semibold text-[var(--ink-primary)]">{ded.title}</span>
                    </div>
                    <span className="rounded border border-[var(--border-hairline)] bg-white px-2 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                      {ded.policyLayer}
                    </span>
                  </div>
                  <p className="text-[var(--ink-secondary)]">
                    <strong>Observed:</strong> {ded.observed}
                  </p>
                  {ded.action && (
                    <p className="text-[var(--ink-secondary)]">
                      <strong>Next step:</strong> {ded.action}
                    </p>
                  )}
                  {ded.guide ? (
                    <ActionGuideTrigger
                      title={ded.title}
                      guide={ded.guide}
                      delta={ded.delta}
                      tone={ded.tone}
                      locale="en"
                      onRetest={handleRetryScan}
                    />
                  ) : (
                    <>
                      {ded.whenToCare && (
                        <p className="text-[var(--ink-secondary)]">
                          <strong>When to care:</strong> {ded.whenToCare}
                        </p>
                      )}
                      {ded.howToVerify && (
                        <p className="text-[var(--ink-secondary)]">
                          <strong>How to verify:</strong> {ded.howToVerify}
                        </p>
                      )}
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* 9-Dimension Environment Breakdown (#qc-chk-<key>) */}
      <section
        className="mt-5"
        aria-label="Environment dimensions"
        data-nosnippet
        data-replay-block=""
      >
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
            9-Dimension Claude Environment Audit
          </h2>
          <span className="text-[11px] text-[var(--ink-muted)]">
            Click any card to inspect evidence
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {view.checks.map((chk) => {
            const cardId = `qc-chk-${chk.key}`;
            const isOpen = Boolean(openChecks[chk.key]);
            return (
              <div
                key={chk.key}
                id={cardId}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] text-xs transition"
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpenChecks((prev) => ({ ...prev, [chk.key]: !prev[chk.key] }))
                  }
                  className="flex w-full items-start justify-between gap-2 p-3 text-left"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--ink-primary)]">{chk.title}</div>
                    <div className="mt-1 font-semibold text-[var(--ink-secondary)]">
                      {!mounted ? (
                        <span className="qc-sk inline-block h-3.5 w-24" aria-hidden="true" />
                      ) : (
                        <span className={TONE_CLASS[toViewTone(chk.status)]}>
                          {chk.currentValue}
                        </span>
                      )}
                    </div>
                  </div>
                  <ChevronDown
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isOpen && mounted && (
                  <div className="border-t border-[var(--border-hairline)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--ink-secondary)] space-y-1">
                    {chk.detail && <p>{chk.detail}</p>}
                    {chk.recommendedValue && (
                      <p className="text-[var(--ink-muted)]">{chk.recommendedValue}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 4-Domain Anthropic Reachability Bars (#qc-eps-claude) */}
      <section
        id="qc-eps-claude"
        className="qc-eps mt-5"
        aria-label="Anthropic 4-domain reachability"
        data-nosnippet
        data-replay-block=""
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
            Anthropic 4-Endpoint Reachability
          </h2>
          <span className="text-[11px] text-[var(--ink-muted)]">
            Browser vs edge trace consistency
          </span>
        </div>

        {view.splitAlert && mounted && (splitAlertTitle || splitAlertDetail) && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
            <div>
              {splitAlertTitle && <span className="font-semibold">{splitAlertTitle}: </span>}
              <span>{splitAlertDetail}</span>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          {view.endpoints.map((ep) => (
            <div key={ep.id} className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <code className="font-mono font-semibold text-[var(--ink-primary)]">{ep.host}</code>
                  <span className="text-[11px] text-[var(--ink-muted)]">{ep.role}</span>
                </div>
                <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                  {mounted ? ep.text : '—'}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full transition-all ${
                    ep.tone === 'ok'
                      ? 'bg-emerald-500'
                      : ep.tone === 'warn'
                        ? 'bg-amber-500'
                        : ep.tone === 'bad'
                          ? 'bg-rose-500'
                          : 'bg-slate-300'
                  }`}
                  style={{ width: mounted ? `${Math.max(6, Math.min(100, ep.width))}%` : '0%' }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Advanced Diagnostics Accordion (#qc-adv-claude) */}
      <section className="mt-5" data-nosnippet data-replay-block="">
        <button
          type="button"
          id="qc-adv-claude"
          aria-expanded={advOpen}
          onClick={() => setAdvOpen((o) => !o)}
          className="qc-acc-btn"
        >
          <span>Advanced Diagnostics &amp; 7-Day Local History</span>
          <ChevronDown className={`h-4 w-4 transition-transform ${advOpen ? 'rotate-180' : ''}`} />
        </button>

        {advOpen && mounted && (
          <div className="mt-3 space-y-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-card)] p-4 text-xs">
            {/* Full 4-Domain Matrix + HTTP 401 vs 403 technical note */}
            <div>
              <h3 className="mb-2 font-semibold text-[var(--ink-primary)]">
                Detailed 4-Domain Matrix
              </h3>
              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[11px] text-[var(--ink-muted)]">
                    <tr>
                      <th className="px-3 py-2 font-medium">Endpoint</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium">Exit IP</th>
                      <th className="px-3 py-2 font-medium">Colo / Country</th>
                      <th className="px-3 py-2 font-medium">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {view.domainRows.map((row) => (
                      <tr key={row.host}>
                        <td className="px-3 py-2 font-mono font-medium text-[var(--ink-primary)]">
                          {row.host}
                        </td>
                        <td className="px-3 py-2">{row.statusBadge}</td>
                        <td className="px-3 py-2 font-mono">{row.ipDisplay}</td>
                        <td className="px-3 py-2">
                          {row.flag ? `${row.flag} ` : ''}
                          {row.countryName}
                          {row.colo ? ` · ${row.colo}` : ''}
                        </td>
                        <td className="px-3 py-2 font-mono">{row.latencyText}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--ink-muted)]">
                <strong>Technical note on HTTP 401 vs 403:</strong> probing <code className="font-mono">api.anthropic.com</code> without an API key normally returns HTTP 401 (&ldquo;missing x-api-key&rdquo;), which proves TLS and Anthropic&apos;s API gateway accepted the connection. HTTP 403 before reaching the API indicates an edge block or regional restriction.
              </p>
            </div>

            {/* 7-Day Local Exit History (#qc-history-claude) */}
            <div id="qc-history-claude" className="border-t border-[var(--border-hairline)] pt-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                  <h3 className="font-semibold text-[var(--ink-primary)]">
                    7-Day Local Claude Exit History ({historyRecords.length})
                  </h3>
                </div>
                {historyRecords.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] hover:text-rose-700"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear local history
                  </button>
                )}
              </div>

              {historyRecords.length === 0 ? (
                <p className="text-[var(--ink-muted)]">
                  No historical Claude exit records in localStorage yet.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)]">
                  {historyRecords.slice(0, 12).map((rec, idx) => {
                    const cc = rec.countryCode?.toUpperCase() ?? '';
                    return (
                      <li
                        key={`${rec.lastSeenAt}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
                      >
                        <span className="font-mono text-[var(--ink-muted)]">
                          {new Date(rec.lastSeenAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span className="font-mono text-[var(--ink-primary)]">
                          {formatDisplayIp(rec.ip, effectiveMaskIp)}
                        </span>
                        <span className="text-[var(--ink-secondary)]">
                          {cc ? `${countryCodeToFlag(cc)} ${countryCodeToEnName(cc)}` : 'Unknown'}
                          {rec.hits > 1 ? ` · ${rec.hits} checks` : ''}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Browser Runtime & Locale Snapshot */}
            <div className="border-t border-[var(--border-hairline)] pt-3">
              <h3 className="mb-2 font-semibold text-[var(--ink-primary)]">
                Browser Runtime &amp; Locale Signals
              </h3>
              <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2">
                  <dt className="text-[11px] text-[var(--ink-muted)]">Timezone / Locale</dt>
                  <dd className="mt-0.5 font-mono text-[var(--ink-primary)]">
                    {browserSnapshot?.timezone || 'Unknown'} ·{' '}
                    {browserSnapshot?.intlLocale || '—'}
                  </dd>
                </div>
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2">
                  <dt className="text-[11px] text-[var(--ink-muted)]">Automation Flag</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ink-primary)]">
                    {browserSignals?.webdriver
                      ? 'navigator.webdriver = true'
                      : 'Normal interactive browser'}
                  </dd>
                </div>
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2">
                  <dt className="text-[11px] text-[var(--ink-muted)]">OS / Canvas &amp; Audio</dt>
                  <dd className="mt-0.5 font-mono text-[var(--ink-primary)]">
                    {browserSignals?.osLabel || browserSnapshot?.osFamily || 'Unknown'}
                    {browserSignals
                      ? ` · ${browserSignals.canvasConsistent && browserSignals.audioConsistent ? 'Consistent' : 'Randomized'}`
                      : ''}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </section>

      {/* Footer Bar (.qc-foot) */}
      <footer className="qc-foot" data-nosnippet>
        <p className="text-xs leading-relaxed text-[var(--ink-muted)]">{EN_CLAUDE_DISCLAIMER}</p>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            disabled={!mounted || heroPhase !== 'ready'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-slate-400 disabled:opacity-50"
          >
            {copiedMd ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedMd ? 'Markdown Copied' : 'Copy Markdown Report'}
          </button>
          <button
            type="button"
            onClick={handleRetryScan}
            disabled={!mounted || isScanning}
            title={
              mounted && restoredFromCache
                ? 'Switched network or proxy? Re-check current exit'
                : undefined
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ink-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            Re-test
          </button>
        </div>
      </footer>
    </div>
  );
}
