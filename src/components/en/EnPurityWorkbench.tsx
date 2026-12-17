'use client';

import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Info,
  Network,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import {
  countryCodeToFlag,
  extractIpFromUserInput,
  formatDisplayIp,
  isPrivateOrLoopbackIp,
  isValidIpInput,
  maskIpsInText,
  maskPtrTemplate,
  parseUserTargetInput,
} from '@/components/ui/theme-tokens';
import {
  bucketFirstPaintMs,
  bucketRevisitDays,
  bucketScanLatencyMs,
  trackEvent,
} from '@/lib/analytics/client';
import {
  countryCodeToEnName,
  syncSessionExitDiff,
  type PreviousExitDiff,
} from '@/lib/en/formatters';
import {
  EN_FACT_LABELS,
  buildEnMarkdownReport,
  buildEnPurityView,
  compactIpv6En,
  type EnPurityView,
  type EnTone,
} from '@/lib/en/purity-en-view';
import { formatCompletedAgeEn } from '@/lib/probes/cache-freshness';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import {
  GAUGE,
  PURITY_GAUGE_SCALE,
  angleOfScore,
  easeOutBack,
  easeOutCubic,
  pointAt,
  tierIndexOfGrade,
} from '@/lib/purity/gauge';
import type { NeighborPtrSummary } from '@/types/ipqc';

const EN_GAUGE_COLORS = [
  '#EF4444', // 0: Critical Risk
  '#EA580C', // 1: High Risk
  '#F59E0B', // 2: Elevated Noise
  '#64748B', // 3: Moderate
  '#14B8A6', // 4: Clean
  '#10B981', // 5: Extremely Clean
] as const;

function toneColorHex(tone: EnTone | 'pending'): string {
  switch (tone) {
    case 'ok':
      return '#10B981';
    case 'warn':
      return '#D97706';
    case 'bad':
      return '#DC2626';
    case 'pending':
      return '#64748B';
    case 'neutral':
    default:
      return '#64748B';
  }
}

function toneBadgeClass(tone: EnTone | 'pending'): string {
  switch (tone) {
    case 'ok':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300';
    case 'warn':
      return 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300';
    case 'bad':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300';
    case 'pending':
    case 'neutral':
    default:
      return 'border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]';
  }
}

function EnScoreGauge({
  value,
  tierIndex,
  runKey,
  tierName,
  loading,
}: {
  value: number | null;
  tierIndex: number | null;
  runKey: string | null;
  tierName: string;
  loading: boolean;
}) {
  const [animProgress, setAnimProgress] = useState(value !== null ? 1 : 0);
  const settledRunRef = useRef<string | null>(null);

  useEffect(() => {
    if (value === null) {
      setAnimProgress(0);
      return;
    }
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || (runKey && settledRunRef.current === runKey)) {
      setAnimProgress(1);
      if (runKey) settledRunRef.current = runKey;
      return;
    }
    if (runKey) settledRunRef.current = runKey;

    let raf = 0;
    const start = performance.now();
    const duration = 560;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setAnimProgress(t);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, runKey]);

  const isInsufficient = value === null && !loading;
  const activeColor =
    tierIndex !== null ? EN_GAUGE_COLORS[tierIndex] ?? '#64748B' : '#64748B';

  const targetAngle =
    value !== null ? angleOfScore(value, tierIndex) : GAUGE.start;
  const needleProgress = value !== null ? easeOutBack(animProgress) : 0;
  const currentAngle = GAUGE.start + (targetAngle - GAUGE.start) * needleProgress;
  const displayScore =
    value !== null
      ? Math.round(value * easeOutCubic(animProgress))
      : null;

  const [nx, ny] = pointAt(currentAngle, GAUGE.radius - 15);
  const [tailX, tailY] = pointAt(currentAngle + 180, 12);
  const [tipDotX, tipDotY] = pointAt(currentAngle, GAUGE.radius);

  const ariaText =
    value !== null
      ? `IP purity ${value} out of 100, ${tierName}`
      : isInsufficient
        ? 'Insufficient public signal evidence to compute an IP purity score'
        : 'IP purity check in progress';

  return (
    <div className="relative flex flex-col items-center justify-center">
      <svg
        viewBox={GAUGE.viewBox}
        className="w-full max-w-[240px] select-none"
        role="img"
        aria-label={ariaText}
      >
        <g fill="none" strokeLinecap="round">
          {PURITY_GAUGE_SCALE.segmentPaths.map((d, idx) => {
            const isActive = tierIndex !== null && idx === tierIndex;
            const segColor = EN_GAUGE_COLORS[idx] ?? '#64748B';
            return (
              <path
                key={idx}
                d={d}
                stroke={segColor}
                strokeWidth={isActive ? 12 : 9}
                opacity={tierIndex === null ? 0.25 : isActive ? 0.96 : 0.22}
                style={{
                  transition: 'opacity 280ms ease, stroke-width 280ms ease',
                }}
              />
            );
          })}
        </g>

        {value !== null && (
          <g>
            <line
              x1={tailX}
              y1={tailY}
              x2={nx}
              y2={ny}
              stroke="var(--ink-primary)"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
            <circle cx={GAUGE.cx} cy={GAUGE.cy} r="5.5" fill="var(--ink-primary)" />
            <circle cx={GAUGE.cx} cy={GAUGE.cy} r="2.2" fill="var(--bg-paper)" />
            <circle
              cx={tipDotX}
              cy={tipDotY}
              r="4.5"
              fill={activeColor}
              stroke="var(--bg-paper)"
              strokeWidth="1.5"
            />
          </g>
        )}

        <text
          x={GAUGE.cx}
          y={GAUGE.cy + 34}
          textAnchor="middle"
          className="font-mono-qc font-bold"
          style={{
            fontSize: displayScore !== null ? '34px' : '26px',
            fill: 'var(--ink-primary)',
            letterSpacing: '-0.03em',
          }}
        >
          {displayScore !== null ? displayScore : isInsufficient ? '--' : '···'}
        </text>
        <text
          x={GAUGE.cx}
          y={GAUGE.cy + 52}
          textAnchor="middle"
          style={{
            fontSize: '11px',
            fontWeight: 600,
            fill: activeColor,
          }}
        >
          {tierName}
        </text>

        <text
          x="22"
          y="162"
          textAnchor="start"
          style={{ fontSize: '9.5px', fontWeight: 600, fill: '#94A3B8' }}
        >
          Risk
        </text>
        <text
          x="178"
          y="162"
          textAnchor="end"
          style={{ fontSize: '9.5px', fontWeight: 600, fill: '#10B981' }}
        >
          Pure
        </text>
      </svg>
      <span className="sr-only">{ariaText}</span>
    </div>
  );
}

function SkeletonWorkbench() {
  return (
    <div
      aria-hidden="true"
      className="space-y-4"
    >
      <div
        className="rounded-2xl border p-5 sm:p-6"
        style={{
          borderColor: 'var(--border-hairline)',
          background: 'var(--bg-paper)',
        }}
      >
        <div className="grid gap-6 md:grid-cols-[240px_1fr]">
          <div className="flex flex-col items-center justify-center gap-3">
            <div
              className="h-36 w-48 animate-pulse rounded-xl"
              style={{ background: 'var(--bg-subtle)' }}
            />
            <div
              className="h-6 w-28 animate-pulse rounded-full"
              style={{ background: 'var(--bg-subtle)' }}
            />
          </div>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                className="h-9 w-56 animate-pulse rounded-lg"
                style={{ background: 'var(--bg-subtle)' }}
              />
              <div className="flex gap-2">
                <div
                  className="h-8 w-20 animate-pulse rounded-lg"
                  style={{ background: 'var(--bg-subtle)' }}
                />
                <div
                  className="h-8 w-20 animate-pulse rounded-lg"
                  style={{ background: 'var(--bg-subtle)' }}
                />
              </div>
            </div>
            <div
              className="h-4 w-3/4 animate-pulse rounded"
              style={{ background: 'var(--bg-subtle)' }}
            />
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {EN_FACT_LABELS.map((item) => (
                <div
                  key={item.key}
                  className="h-16 animate-pulse rounded-xl"
                  style={{ background: 'var(--bg-subtle)' }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div
          className="h-56 animate-pulse rounded-2xl border"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-paper)',
          }}
        />
        <div
          className="h-56 animate-pulse rounded-2xl border"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-paper)',
          }}
        />
      </div>
    </div>
  );
}

export function EnPurityWorkbench({
  initialIp = null,
}: {
  initialIp?: string | null;
}) {
  const router = useRouter();
  const { showToast, maskIp, maskIpReady, setMaskIp } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;

  const [mounted, setMounted] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [resolvingTarget, setResolvingTarget] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [resolvedCandidates, setResolvedCandidates] = useState<{
    hostname: string;
    ips: string[];
  } | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [prevDiff, setPrevDiff] = useState<PreviousExitDiff | null>(null);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [neighborOverride, setNeighborOverride] = useState<{
    ip: string;
    data: NeighborPtrSummary;
  } | null>(null);
  const [loadingNeighbors, setLoadingNeighbors] = useState(false);

  const {
    state,
    restoredFromCache,
    completedAtMs,
    startSelfScan,
    lookupIp,
    rescan,
  } = useIpqcScan({
    initialLookupIp: initialIp,
    autoStart: true,
    scanOptions: { skipAi: false, egressProfile: 'home' },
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
          page: 'en_home',
          lang: 'en',
          mode: liveState.mode,
          first_paint_bucket: bucketFirstPaintMs(Date.now() - startedMs),
        });
        return;
      }

      const completedMs = liveState.completedAt
        ? Date.parse(liveState.completedAt)
        : Date.now();
      trackEvent(
        'scan_completed',
        {
          page: 'en_home',
          lang: 'en',
          mode: liveState.mode,
          score_grade: scanReport.score.grade,
          ip_type: scanReport.ipType,
          ip_type_reason: scanReport.ipTypeReasonCode ?? 'unknown',
          ptr_status: scanReport.ptr?.status ?? 'not_queried',
          has_split_egress: Boolean(liveState.egress?.data?.splitRoutingDetected),
          latency_bucket: bucketScanLatencyMs(completedMs - startedMs),
          ...(liveState.mode === 'self'
            ? { revisit_bucket: bucketRevisitDays(liveState.selfRevisitDays ?? null) }
            : {}),
        },
        { includeFirstTouch: true },
      );
    },
  });

  const errorTrackedRef = useRef<string | null>(null);
  const urlLookupTrackedRef = useRef<string | null>(null);

  useEffect(() => {
    setMounted(true);
    const prevLang = document.documentElement.lang;
    document.documentElement.lang = 'en';
    return () => {
      if (prevLang && prevLang !== 'en') {
        document.documentElement.lang = prevLang;
      }
    };
  }, []);

  useEffect(() => {
    if (state.phase !== 'complete' || completedAtMs === null) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [state.phase, completedAtMs]);

  const prevInitialIpRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!maskIpReady) return;
    if (maskIp) {
      setSearchInput('');
    } else if (prevInitialIpRef.current !== initialIp) {
      setSearchInput(initialIp ?? '');
    }
    const prev = prevInitialIpRef.current;
    prevInitialIpRef.current = initialIp;
    if (prev === undefined || prev === initialIp) return;
    setSearchError(null);
    setResolvedCandidates(null);
    setNeighborOverride(null);
    if (initialIp) {
      lookupIp(initialIp);
    } else {
      startSelfScan();
    }
  }, [initialIp, maskIpReady, maskIp, lookupIp, startSelfScan]);

  const isLookup = Boolean(initialIp) || state.mode === 'lookup';
  const liveReport = mounted ? state.ipReport : null;

  useEffect(() => {
    if (!initialIp || urlLookupTrackedRef.current === initialIp) return;
    urlLookupTrackedRef.current = initialIp;
    trackEvent('ip_lookup_submit', {
      page: 'en_home',
      lang: 'en',
      source: 'url_param',
    });
  }, [initialIp]);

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
      page: 'en_home',
      lang: 'en',
      mode: state.mode,
      stage: !liveReport ? 'ip_report' : 'probes',
    });
  }, [state.phase, state.startedAt, state.mode, liveReport]);

  const view: EnPurityView = useMemo(
    () => buildEnPurityView(state, liveReport, { maskIp: effectiveMaskIp }),
    [state, liveReport, effectiveMaskIp],
  );

  // Feature 2: Track Previous-vs-Current Exit Comparison in sessionStorage (self-check only)
  useEffect(() => {
    if (!mounted || isLookup || !liveReport) {
      if (isLookup) setPrevDiff(null);
      return;
    }
    if (liveReport.score.value === null) return;
    const country = countryCodeToEnName(liveReport.geo.primary.countryCode);
    const summary = `${view.ipTypeLabel}${country && country !== 'Unknown Region' ? ` · ${country}` : ''}`;
    const diff = syncSessionExitDiff(
      'ipqc-en-prev-home',
      liveReport.ip,
      liveReport.score.value,
      summary,
    );
    setPrevDiff(diff);
  }, [mounted, isLookup, liveReport, view.ipTypeLabel]);

  const copyWithFeedback = useCallback(
    async (text: string, key: string, toastMessage: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        if (key === 'markdown' || key === 'markdown-card') {
          trackEvent('share_export', {
            page: 'en_home',
            lang: 'en',
            format: 'markdown_copy',
            mask_ip: true,
          });
        }
        showToast(toastMessage, 'success');
        setTimeout(() => {
          setCopiedKey((curr) => (curr === key ? null : curr));
        }, 1800);
      } catch {
        showToast('Copy failed — check browser clipboard permission or use HTTPS', 'warn');
      }
    },
    [showToast],
  );

  const handleBackToSelf = useCallback(() => {
    setSearchInput('');
    setSearchError(null);
    setResolvedCandidates(null);
    setNeighborOverride(null);
    trackEvent('retest_click', {
      page: 'en_home',
      lang: 'en',
      mode: 'back_to_self',
    });
    if (initialIp) {
      router.push('/en');
    } else {
      void startSelfScan();
    }
  }, [initialIp, router, startSelfScan]);

  const handleLookupSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setSearchError(null);
      setResolvedCandidates(null);
      const raw = searchInput.trim();
      if (!raw) {
        if (isLookup) {
          handleBackToSelf();
        }
        return;
      }

      const extracted = extractIpFromUserInput(raw);
      const directIp = extracted?.ip ?? null;
      if (directIp && isValidIpInput(directIp)) {
        if (isPrivateOrLoopbackIp(directIp)) {
          setSearchError(
            'Private, loopback, or reserved LAN addresses do not have public routing intelligence.',
          );
          return;
        }
        urlLookupTrackedRef.current = directIp;
        trackEvent('ip_lookup_submit', {
          page: 'en_home',
          lang: 'en',
          source: 'search_bar',
        });
        if (effectiveMaskIp) {
          setSearchInput('');
          setNeighborOverride(null);
          void lookupIp(directIp);
        } else {
          router.push(`/en?ip=${encodeURIComponent(directIp)}`);
        }
        return;
      }

      const parsed = parseUserTargetInput(raw);
      const host = parsed.kind === 'domain' ? parsed.hostname : null;
      if (!host) {
        setSearchError(
          'Enter a valid public IPv4/IPv6 address or domain name (for example, 1.1.1.1 or example.com).',
        );
        return;
      }

      setResolvingTarget(true);
      try {
        const res = await fetch(
          `/api/resolve-target?host=${encodeURIComponent(host)}`,
          { cache: 'no-store' },
        );
        const data = (await res.json()) as {
          ok?: boolean;
          primaryIp?: string;
          ips?: string[];
          error?: string;
        };
        if (!res.ok || !data.ok || !data.primaryIp) {
          setSearchError(
            data.error || `Unable to resolve a public IP address for ${host}.`,
          );
          return;
        }
        const candidates = (data.ips ?? [data.primaryIp]).filter(
          (ip) => isValidIpInput(ip) && !isPrivateOrLoopbackIp(ip),
        );
        if (candidates.length === 0) {
          setSearchError(`${host} resolved only to non-public addresses.`);
          return;
        }
        if (candidates.length > 1) {
          setResolvedCandidates({ hostname: host, ips: candidates });
        }
        urlLookupTrackedRef.current = candidates[0];
        trackEvent('ip_lookup_submit', {
          page: 'en_home',
          lang: 'en',
          source: 'search_bar',
        });
        if (effectiveMaskIp) {
          setSearchInput('');
          setNeighborOverride(null);
          void lookupIp(candidates[0]);
        } else {
          router.push(`/en?ip=${encodeURIComponent(candidates[0])}`);
        }
      } catch {
        setSearchError('Domain resolution request failed. Check your network and try again.');
      } finally {
        setResolvingTarget(false);
      }
    },
    [effectiveMaskIp, handleBackToSelf, isLookup, lookupIp, router, searchInput],
  );

  const handleSampleNeighbors = useCallback(async () => {
    if (!liveReport || !liveReport.ip.includes('.')) return;
    setLoadingNeighbors(true);
    try {
      const res = await fetch(
        `/api/ip/neighbors?ip=${encodeURIComponent(liveReport.ip)}`,
        { cache: 'no-store' },
      );
      if (!res.ok) {
        showToast('Could not sample /24 PTR neighbors right now', 'warn');
        return;
      }
      const data = (await res.json()) as
        | { neighborPtr?: NeighborPtrSummary }
        | NeighborPtrSummary;
      const summary =
        'neighborPtr' in data
          ? data.neighborPtr
          : 'sampled' in data
            ? data
            : undefined;
      if (summary && typeof summary.sampled === 'number') {
        setNeighborOverride({ ip: liveReport.ip, data: summary });
      } else {
        showToast('No neighbor PTR data returned for this /24 prefix', 'info');
      }
    } catch {
      showToast('Failed to query /24 neighbor PTR records', 'warn');
    } finally {
      setLoadingNeighbors(false);
    }
  }, [liveReport, showToast]);

  const markdownReport = useMemo(() => {
    if (!liveReport) return '';
    return buildEnMarkdownReport(view, state, liveReport);
  }, [liveReport, state, view]);

  const effectiveNeighborPtr: NeighborPtrSummary | undefined =
    neighborOverride && liveReport && neighborOverride.ip === liveReport.ip
      ? neighborOverride.data
      : liveReport?.neighborPtr;

  const scanLoading = state.phase !== 'complete' && state.phase !== 'error';
  const isLoading = !mounted || (scanLoading && !liveReport);
  const tierIndex = liveReport ? tierIndexOfGrade(liveReport.score.grade) : null;
  const isInsufficient = liveReport?.score.grade === 'insufficient';
  const displayIp = liveReport
    ? effectiveMaskIp
      ? formatDisplayIp(liveReport.ip, true)
      : compactIpv6En(liveReport.ip)
    : '';
  const freshnessLabel =
    mounted && state.phase === 'complete' && completedAtMs !== null
      ? state.error && liveReport
        ? 'Offline fallback · previous result'
        : (() => {
            const baseAge = formatCompletedAgeEn(completedAtMs, nowMs, restoredFromCache);
            if (liveReport?.dataFreshness.degraded) return `${baseAge} · Offline mode`;
            if (liveReport?.anonymousNetwork?.overallState === 'partial_unavailable') {
              return `${baseAge} · Partial sources`;
            }
            return baseAge;
          })()
      : null;
  const countryFlag = liveReport?.geo.primary.countryCode
    ? countryCodeToFlag(liveReport.geo.primary.countryCode)
    : '🌐';
  const countryName = countryCodeToEnName(liveReport?.geo.primary.countryCode);
  const cityParts = [
    liveReport?.geo.primary.region,
    liveReport?.geo.primary.city,
  ].filter(Boolean);
  const asnLabel = liveReport?.asn.asn
    ? `AS${liveReport.asn.asn}${liveReport.asn.org ? ` · ${liveReport.asn.org}` : ''}`
    : liveReport?.asn.org || 'ASN Unknown';

  const runKey = liveReport
    ? `${state.mode}:${liveReport.ip}:${liveReport.score.value ?? 'na'}`
    : null;

  const claudeEp = view.endpointRows.find((r) => r.id === 'claude');
  const isDatacenterOrTransit =
    liveReport?.ipType === 'datacenter' ||
    liveReport?.ipType === 'isp_unverified' ||
    liveReport?.ipTypeReasonCode === 'backbone_transit';

  return (
    <section
      aria-label="Interactive IP Purity Workbench"
      className="space-y-5 pt-4 sm:pt-6"
    >
      {/* Top Lookup Bar */}
      <div
        data-replay-block=""
        className="rounded-2xl border p-3.5 sm:p-4"
        style={{
          borderColor: 'var(--border-hairline)',
          background: 'var(--bg-paper)',
        }}
      >
        <form
          onSubmit={handleLookupSubmit}
          className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <div className="relative flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2"
              style={{ color: 'var(--ink-muted)' }}
            />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (searchError) setSearchError(null);
              }}
              placeholder="Check any public IPv4, IPv6, or domain (e.g. 1.1.1.1)"
              aria-label="Lookup any public IPv4, IPv6 address, or domain"
              aria-invalid={Boolean(searchError)}
              aria-describedby={searchError ? 'ipqc-en-search-error' : undefined}
              className="h-10 w-full rounded-xl border pr-3 pl-10 text-[13.5px] outline-none transition-colors focus:border-[var(--border-strong)]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-subtle)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={resolvingTarget}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-4 text-[13px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-60"
              style={{
                background: 'var(--bg-inverse)',
                color: 'var(--ink-inverse)',
              }}
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              {resolvingTarget ? 'Resolving...' : 'Check IP'}
            </button>

            {isLookup && (
              <button
                type="button"
                onClick={handleBackToSelf}
                className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 text-[13px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--ink-primary)',
                  background: 'var(--bg-paper)',
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Back to My Exit IP
              </button>
            )}
          </div>
        </form>

        {searchError && (
          <p
            id="ipqc-en-search-error"
            role="alert"
            className="mt-2 flex items-center gap-1.5 text-[12.5px] text-rose-600 dark:text-rose-400"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{searchError}</span>
          </p>
        )}

        {resolvedCandidates && resolvedCandidates.ips.length > 1 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[12px]">
            <span style={{ color: 'var(--ink-muted)' }}>
              Resolved {resolvedCandidates.hostname}:
            </span>
            {resolvedCandidates.ips.map((cand) => (
              <button
                key={cand}
                type="button"
                onClick={() => {
                  urlLookupTrackedRef.current = cand;
                  trackEvent('ip_lookup_submit', {
                    page: 'en_home',
                    lang: 'en',
                    source: 'search_bar',
                  });
                  if (effectiveMaskIp) {
                    setSearchInput('');
                    setNeighborOverride(null);
                    void lookupIp(cand);
                  } else {
                    router.push(`/en?ip=${encodeURIComponent(cand)}`);
                  }
                }}
                className="font-mono-qc cursor-pointer rounded-md border px-2 py-0.5 transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--ink-primary)',
                }}
              >
                {effectiveMaskIp ? formatDisplayIp(cand, true) : cand}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* SSR-safe skeleton before client mount */}
      {!mounted ? (
        <SkeletonWorkbench />
      ) : (
        <div data-nosnippet data-replay-block="" className="space-y-5">
          {/* Previous vs Current Exit Comparison Banner (Self-Check only) */}
          {prevDiff && !isLookup && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-[13px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-paper)',
              }}
            >
              <div className="flex items-center gap-2.5">
                <ArrowLeftRight
                  className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400"
                  aria-hidden="true"
                />
                <div>
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    Exit changed vs. previous check in this tab:
                  </span>{' '}
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    <code className="font-mono-qc">{prevDiff.prevIpMasked}</code> scored{' '}
                    <strong className="font-mono-qc">{prevDiff.prevScore}</strong> ({prevDiff.prevSummary})
                  </span>
                </div>
              </div>
              <span
                className={`font-mono-qc inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-semibold ${
                  prevDiff.delta > 0
                    ? toneBadgeClass('ok')
                    : prevDiff.delta < 0
                      ? toneBadgeClass('bad')
                      : toneBadgeClass('neutral')
                }`}
              >
                {prevDiff.delta > 0
                  ? `+${prevDiff.delta} pts`
                  : prevDiff.delta < 0
                    ? `${prevDiff.delta} pts`
                    : '0 pts change'}
              </span>
            </div>
          )}

          {/* Hero Identity & Score Card */}
          {!liveReport ? (
            state.phase === 'error' ? (
              <div
                className="rounded-2xl border p-6 text-center"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                }}
              >
                <AlertTriangle
                  className="mx-auto mb-2 h-6 w-6 text-amber-500"
                  aria-hidden="true"
                />
                <p className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  Unable to complete this IP check
                </p>
                <p className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                  {state.error || 'Network probe request failed.'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const retryIp = state.targetIp ?? initialIp;
                    trackEvent('retest_click', {
                      page: 'en_home',
                      lang: 'en',
                      mode: retryIp ? 'lookup' : state.mode,
                    });
                    if (retryIp) {
                      lookupIp(retryIp);
                    } else {
                      rescan();
                    }
                  }}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold"
                  style={{
                    background: 'var(--bg-inverse)',
                    color: 'var(--ink-inverse)',
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Retry Check
                </button>
              </div>
            ) : (
              <SkeletonWorkbench />
            )
          ) : (
            <div
              className="rounded-2xl border p-4 sm:p-6"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <div className="grid gap-6 md:grid-cols-[248px_1fr] md:items-center">
                {/* Left Column: Gauge + Risk Index + Tier */}
                <div
                  className="flex flex-col items-center rounded-2xl border p-4"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <EnScoreGauge
                    value={view.scoreValue}
                    tierIndex={tierIndex}
                    runKey={runKey}
                    tierName={view.gradeLabel}
                    loading={isLoading}
                  />

                  <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${toneBadgeClass(
                        tierIndex === null
                          ? 'neutral'
                          : tierIndex >= 4
                            ? 'ok'
                            : tierIndex >= 2
                              ? 'warn'
                              : 'bad',
                      )}`}
                    >
                      {view.riskLabel}
                    </span>
                    {view.riskIndex !== null && (
                      <span
                        className="font-mono-qc inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-paper)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        Risk Index {view.riskIndex}
                      </span>
                    )}
                  </div>

                  <p
                    className="mt-2.5 text-center text-[12px] leading-relaxed"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {view.gradeSummary}
                  </p>
                </div>

                {/* Right Column: IP Identity + Actions + 6-Fact Strip */}
                <div className="min-w-0 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
                          style={{
                            background: 'var(--bg-subtle)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          {isLookup ? 'Target Lookup' : 'Current Exit IP'}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${toneBadgeClass(
                            view.ipTypeTone,
                          )}`}
                        >
                          {view.ipTypeLabel}
                        </span>
                        {view.subleaseLabel && (
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${toneBadgeClass(
                              view.subleaseTone,
                            )}`}
                          >
                            {view.subleaseLabel}
                          </span>
                        )}
                        {freshnessLabel && (
                          <span
                            className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-subtle)',
                              color: state.error ? 'var(--tone-warn)' : 'var(--ink-muted)',
                            }}
                          >
                            {freshnessLabel}
                          </span>
                        )}
                      </div>

                      <div className="mt-2 flex flex-wrap items-baseline gap-2.5">
                        <span
                          className="font-mono-qc break-all text-[22px] font-bold tracking-tight sm:text-[28px]"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {displayIp}
                        </span>
                        <span className="text-[14px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          {countryFlag} {countryName}
                          {cityParts.length > 0 ? ` · ${cityParts.join(', ')}` : ''}
                        </span>
                      </div>

                      <p
                        className="mt-1 text-[13px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <span className="font-mono-qc font-medium">{asnLabel}</span>
                        {liveReport.ptr?.status === 'found' && (
                          <>
                            {' · '}PTR: <code className="font-mono-qc">{view.ptrDisplay}</code>
                          </>
                        )}
                      </p>
                    </div>

                    {/* Action Toolbar */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-pressed={effectiveMaskIp}
                        onClick={() => {
                          const next = !effectiveMaskIp;
                          setMaskIp(next);
                          if (next) {
                            setSearchInput('');
                          }
                          showToast(
                            next ? 'Masked IPs across pages' : 'Restored full IP display',
                            'info',
                          );
                          trackEvent('hide_ip_toggle', {
                            page: 'en_home',
                            lang: 'en',
                            enabled: next,
                          });
                        }}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {effectiveMaskIp ? (
                          <>
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            Show IP
                          </>
                        ) : (
                          <>
                            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                            Mask IP
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        title={effectiveMaskIp ? 'Copy full IP' : 'Copy IP address'}
                        aria-label={effectiveMaskIp ? 'Copy full IP' : 'Copy IP address'}
                        onClick={() =>
                          copyWithFeedback(
                            liveReport.ip,
                            'ip',
                            effectiveMaskIp ? 'Full IP copied' : 'IP address copied',
                          )
                        }
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {copiedKey === 'ip' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Copy IP
                      </button>

                      <button
                        type="button"
                        title={
                          restoredFromCache
                            ? 'Switched network or proxy? Re-check current exit'
                            : undefined
                        }
                        onClick={() => {
                          trackEvent('retest_click', {
                            page: 'en_home',
                            lang: 'en',
                            mode: isLookup ? 'lookup' : state.mode,
                          });
                          if (state.mode === 'lookup' && state.targetIp) {
                            rescan();
                          } else if (isLookup && initialIp) {
                            lookupIp(initialIp, { refresh: true });
                          } else {
                            rescan();
                          }
                        }}
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${scanLoading ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        Re-test
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          copyWithFeedback(
                            markdownReport,
                            'markdown',
                            'Masked Markdown report copied to clipboard',
                          )
                        }
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-opacity hover:opacity-90"
                        style={{
                          background: 'var(--bg-inverse)',
                          color: 'var(--ink-inverse)',
                        }}
                      >
                        {copiedKey === 'markdown' ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Copy Masked Report
                      </button>
                    </div>
                  </div>

                  {/* Verdict Callout */}
                  {view.verdict && (
                    <div
                      className="rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      {maskIpsInText(view.verdict, effectiveMaskIp)}
                      {isInsufficient && (
                        <span className="ml-1.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                          ({view.evidenceCount} / 2 independent sources returned evidence.)
                        </span>
                      )}
                    </div>
                  )}

                  {/* 6-Fact Matrix */}
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {view.facts.map((fact) => (
                      <div
                        key={fact.key}
                        className="rounded-xl border px-3 py-2.5"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="text-[11px] font-medium"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {fact.label}
                          </span>
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ background: toneColorHex(fact.tone) }}
                          />
                        </div>
                        <p
                          className="mt-1 truncate text-[12.5px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                          title={fact.value}
                        >
                          {fact.value}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* Evidence Summary + MRZ */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11.5px]"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <span>
                      Evidence sources verified: <strong style={{ color: 'var(--ink-primary)' }}>{view.evidenceCount}</strong> · Checks run: {view.checkedCount}
                    </span>
                    {view.mrz && (
                      <code className="font-mono-qc truncate text-[10.5px] opacity-80">
                        {view.mrz}
                      </code>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Main Audit Grid when liveReport is ready */}
          {liveReport && (
            <>
              {/* Prominent Claude IP Check Bridge CTA */}
              <div
                className="flex flex-col justify-between gap-4 rounded-2xl border p-4 sm:flex-row sm:items-center sm:p-5"
                style={{
                  borderColor: 'var(--border-default)',
                  background:
                    'linear-gradient(135deg, color-mix(in srgb, #10B981 9%, var(--bg-paper)), color-mix(in srgb, #0D9488 6%, var(--bg-paper)))',
                }}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldCheck
                      className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                    <span
                      className="text-[14px] font-bold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      Using this IP for Claude, ChatGPT, or Gemini?
                    </span>
                    {claudeEp && (
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                          claudeEp.relationTone,
                        )}`}
                      >
                        Anthropic Route: {claudeEp.countryName ?? claudeEp.displayIpOrStatus} ({claudeEp.latencyMs}ms)
                      </span>
                    )}
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {isDatacenterOrTransit
                      ? 'Your current exit shows datacenter, unverified ISP, or backbone transit traits. Run our dedicated 5-dimension Claude IP Risk Audit to check Cloudflare Bot Score, unsupported regions, dual-stack drift, and WebRTC/DNS consistency.'
                      : 'Verify Anthropic region eligibility, Cloudflare HTTP Bot Score signals, IPv4/IPv6 dual-stack parity, and split-routing exposure with an independent 0–100 AI Compatibility Score.'}
                  </p>
                </div>

                <Link
                  href="/en/claude"
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold transition-opacity hover:opacity-90"
                  style={{
                    background: 'var(--bg-inverse)',
                    color: 'var(--ink-inverse)',
                  }}
                >
                  <span>Claude IP Check</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>

              {/* Section 3: Network Type, RIR Registration, /24 Neighbors & Multi-DB Geo */}
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Network Type, Sublease & FCrDNS PTR */}
                <div
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      className="flex items-center gap-2 text-[15px] font-bold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Network className="h-4 w-4" aria-hidden="true" />
                      Network Ownership &amp; FCrDNS PTR
                    </h3>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                        view.ipTypeTone,
                      )}`}
                    >
                      {view.ipTypeLabel}
                    </span>
                  </div>

                  <div className="mt-3.5 space-y-3 text-[13px]">
                    <div
                      className="rounded-xl border p-3"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="text-[11.5px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                        Classification Basis
                      </div>
                      <p className="mt-1 leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
                        {view.ipTypeRationale}
                      </p>
                      <p className="mt-1.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                        Distinguishes Verified Residential ISP ranges (FCrDNS + broadband ASN) from Unverified ISPs, Subleased Hosting blocks, Tier-1 Backbone Transit ASNs, and Commercial Datacenters.
                      </p>
                    </div>

                    {view.subleaseLabel && view.subleaseDetail && (
                      <div
                        className="rounded-xl border p-3"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            Subnet Delegation Audit
                          </span>
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                              view.subleaseTone,
                            )}`}
                          >
                            {view.subleaseLabel}
                          </span>
                        </div>
                        <p className="mt-1 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          {view.subleaseDetail}
                        </p>
                      </div>
                    )}

                    <div
                      className="rounded-xl border p-3"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          Reverse DNS (PTR &amp; FCrDNS)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {view.ptrBadges.map((badge) => (
                            <span
                              key={badge.label}
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${toneBadgeClass(
                                badge.tone,
                              )}`}
                            >
                              {badge.label}
                            </span>
                          ))}
                        </div>
                      </div>
                      <p
                        className="font-mono-qc mt-1.5 break-all text-[12.5px]"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {view.ptrDisplay}
                      </p>
                      {view.ptrTemplate && (
                        <p className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          Pattern template: <code className="font-mono-qc">{view.ptrTemplate}</code>
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* RIR Native vs Broadcast + /24 Neighbors + Multi-DB Geo */}
                <div
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      className="flex items-center gap-2 text-[15px] font-bold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Globe className="h-4 w-4" aria-hidden="true" />
                      RIR Registration &amp; /24 Subnet Audit
                    </h3>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                        view.nativeTone,
                      )}`}
                    >
                      {view.nativeLabel}
                    </span>
                  </div>

                  <div className="mt-3.5 space-y-3 text-[13px]">
                    <div
                      className="rounded-xl border p-3"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="grid grid-cols-2 gap-2 text-[12px]">
                        <div>
                          <span style={{ color: 'var(--ink-muted)' }}>RIR Registered Country</span>
                          <p className="mt-0.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {liveReport.nativeCheck.registeredCountry
                              ? `${countryCodeToFlag(liveReport.nativeCheck.registeredCountry)} ${countryCodeToEnName(liveReport.nativeCheck.registeredCountry)} (${liveReport.nativeCheck.registeredCountry})`
                              : 'Unavailable'}
                          </p>
                        </div>
                        <div>
                          <span style={{ color: 'var(--ink-muted)' }}>GeoIP Announced Country</span>
                          <p className="mt-0.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {liveReport.geo.primary.countryCode
                              ? `${countryFlag} ${countryName} (${liveReport.geo.primary.countryCode})`
                              : 'Unavailable'}
                          </p>
                        </div>
                      </div>
                      <p className="mt-2 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                        {view.nativeNote}
                        {liveReport.subleaseInfo?.registrantOrg
                          ? ` · Direct RDAP registrant: ${liveReport.subleaseInfo.registrantOrg}`
                          : ''}
                      </p>
                    </div>

                    {/* /24 Neighbor Abuse Density & PTR Sampling */}
                    <div
                      className="rounded-xl border p-3"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          /24 Neighbor Abuse &amp; Sibling PTRs
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                            view.neighborTone,
                          )}`}
                        >
                          {view.neighborLabel}
                        </span>
                      </div>
                      <p className="mt-1 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {view.neighborSummary}
                      </p>

                      {effectiveNeighborPtr && effectiveNeighborPtr.applicable ? (
                        <div className="mt-2 space-y-1 border-t pt-2 text-[12px]" style={{ borderColor: 'var(--border-hairline)' }}>
                          <p style={{ color: 'var(--ink-primary)' }}>
                            Sampled <strong>{effectiveNeighborPtr.sampled}</strong> IPs in same /24:{' '}
                            <strong>{effectiveNeighborPtr.found}</strong> with PTR ·{' '}
                            <strong>{effectiveNeighborPtr.sameTemplate}</strong> matching pattern
                          </p>
                          {effectiveNeighborPtr.template && (
                            <p style={{ color: 'var(--ink-muted)' }}>
                              Dominant PTR pattern:{' '}
                              <code className="font-mono-qc">
                                {maskPtrTemplate(effectiveNeighborPtr.template, effectiveMaskIp)}
                              </code>
                            </p>
                          )}
                        </div>
                      ) : (
                        liveReport.ip.includes('.') && (
                          <button
                            type="button"
                            onClick={handleSampleNeighbors}
                            disabled={loadingNeighbors}
                            className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-paper)] disabled:opacity-60"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            <Server className="h-3 w-3" aria-hidden="true" />
                            {loadingNeighbors ? 'Sampling /24 PTRs...' : 'Sample /24 PTR Neighbors'}
                          </button>
                        )
                      )}
                    </div>

                    {/* Multi-DB Geo Consensus */}
                    <div
                      className="rounded-xl border p-3"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          Multi-Database Geolocation Consensus
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                            view.geoBadge.tone,
                          )}`}
                        >
                          {view.geoBadge.label}
                        </span>
                      </div>
                      {view.geoSources.length > 0 && (
                        <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11.5px] sm:grid-cols-3">
                          {view.geoSources.map((src) => (
                            <div
                              key={src.source}
                              className="rounded-lg border px-2 py-1"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                background: 'var(--bg-paper)',
                              }}
                            >
                              <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                                {src.source}
                              </div>
                              <div className="truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {src.countryCode ? `${countryCodeToFlag(src.countryCode)} ` : ''}
                                {src.countryName}
                                {src.city ? ` · ${src.city}` : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {view.geoNote && (
                        <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          {view.geoNote}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 4: Score Deduction Ledger + 9 Real-Time DNSBLs */}
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Score Deduction Ledger */}
                <div
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3
                      className="flex items-center gap-2 text-[15px] font-bold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Activity className="h-4 w-4" aria-hidden="true" />
                      Score Deduction Ledger
                    </h3>
                    <span
                      className="font-mono-qc text-[12px] font-semibold"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      Base 100 → {view.scoreValue ?? '--'}
                    </span>
                  </div>

                  {view.appliedCap && (
                    <div
                      className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[12.5px] text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div>
                        <p className="font-semibold">
                          Score ceiling enforced at {view.appliedCap.cap} pts
                        </p>
                        <p className="mt-0.5 text-[12px] opacity-90">
                          {view.appliedCap.reason} ({view.appliedCap.source})
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="mt-3 space-y-2">
                    <div
                      className="flex items-center justify-between rounded-xl border px-3 py-2 text-[12.5px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <div>
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          Baseline Score
                        </span>
                        <p className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                          Every audit begins at 100 and deducts only when verifiable public signals trigger.
                        </p>
                      </div>
                      <span
                        className="font-mono-qc shrink-0 font-bold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        100
                      </span>
                    </div>

                    {view.ledgerRows.length === 0 ? (
                      <div
                        className="rounded-xl border px-3 py-3 text-[12.5px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        No negative deductions or policy caps were triggered across checked public feeds.
                      </div>
                    ) : (
                      view.ledgerRows.map((row) => (
                        <div
                          key={row.id}
                          className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5 text-[12.5px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            background: 'var(--bg-subtle)',
                          }}
                        >
                          <div className="min-w-0">
                            <p className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {row.label}
                            </p>
                            <p className="mt-0.5 text-[12px] leading-snug" style={{ color: 'var(--ink-secondary)' }}>
                              {row.reason}
                            </p>
                            <p className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              Source: {row.source}
                              {row.cap !== undefined ? ` · Cap <= ${row.cap}` : ''}
                            </p>
                          </div>
                          <span
                            className={`font-mono-qc shrink-0 rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${toneBadgeClass(
                              row.tone,
                            )}`}
                          >
                            {row.delta > 0 ? `+${row.delta}` : row.delta === 0 ? '0' : row.delta}
                          </span>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Anonymizer & Relay Summary */}
                  <div
                    className="mt-4 rounded-xl border p-3"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        Anonymizer, VPN &amp; Tor Feed Checks
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                          view.anonTone,
                        )}`}
                      >
                        {view.anonHeadline}
                      </span>
                    </div>
                    <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                      {view.anonRows.map((ar) => (
                        <div
                          key={`${ar.groupLabel}-${ar.sourceLabel}`}
                          className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            background: 'var(--bg-paper)',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                              {ar.groupLabel}
                            </div>
                            <div className="truncate text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                              {ar.summary}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${toneBadgeClass(
                              ar.tone,
                            )}`}
                          >
                            {ar.badgeLabel}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* 9 Real-Time DNSBL Matrix */}
                <div
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3
                      className="flex items-center gap-2 text-[15px] font-bold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      9 Real-Time DNSBL Checks
                    </h3>
                    <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                      {view.dnsblSummary}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[12px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    Queried live via Unbound recursive DNSBL resolution. Informational dial-up policy codes (such as Spamhaus PBL 10/11) carry zero penalty.
                  </p>

                  <div className="mt-3 space-y-2">
                    {view.dnsblRows.length === 0 ? (
                      <div
                        className="rounded-xl border px-3 py-3 text-[12.5px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-subtle)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        DNSBL zone details are unavailable for this address type (e.g. IPv6-only or skipped query).
                      </div>
                    ) : (
                      view.dnsblRows.map((row) => (
                        <div
                          key={row.zoneId}
                          className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2 text-[12.5px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            background: 'var(--bg-subtle)',
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                                {row.name}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[10.5px]"
                                style={{
                                  background: 'var(--bg-paper)',
                                  color: 'var(--ink-muted)',
                                }}
                              >
                                {row.category}
                              </span>
                            </div>
                            {row.meaning && (
                              <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                                {row.meaning}
                                {row.codes ? ` (${row.codes})` : ''}
                              </p>
                            )}
                          </div>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                              row.tone,
                            )}`}
                          >
                            {row.statusLabel}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Section 5: Outbound Multi-Site Routing & WebRTC/DNS/IPv6 Leak Checks */}
              <div
                className="rounded-2xl border p-4 sm:p-5"
                style={{
                  borderColor: 'var(--border-hairline)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    className="flex items-center gap-2 text-[15px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Globe className="h-4 w-4" aria-hidden="true" />
                    Outbound Multi-Site Routing &amp; Browser Leak Matrix
                  </h3>
                  {!isLookup && (
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(
                        view.leakSummary.tone,
                      )}`}
                    >
                      {view.leakSummary.text}
                    </span>
                  )}
                </div>

                {isLookup ? (
                  <div
                    className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 text-[13px]"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    <p style={{ color: 'var(--ink-secondary)' }}>
                      Multi-site HTTP exit routing, WebRTC STUN leaks, recursive DNS location, and IPv6 checks measure your active browser connection and only run in self-check mode.
                    </p>
                    <button
                      type="button"
                      onClick={handleBackToSelf}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12.5px] font-semibold transition-colors hover:bg-[var(--bg-paper)]"
                      style={{
                        borderColor: 'var(--border-default)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      Test My Own Connection
                    </button>
                  </div>
                ) : (
                  <div className="mt-3.5 space-y-4">
                    {/* 4-Leak Matrix Cards */}
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                      {view.leakCards.map((card) => (
                        <div
                          key={card.key}
                          className="rounded-xl border p-3"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            background: 'var(--bg-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="text-[11.5px] font-semibold"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {card.label}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${toneBadgeClass(
                                card.tone,
                              )}`}
                            >
                              {card.statusLabel}
                            </span>
                          </div>
                          <p
                            className="mt-1.5 text-[12.5px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {card.value}
                          </p>
                          <p
                            className="mt-1 text-[11.5px] leading-snug"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {card.detail}
                          </p>
                        </div>
                      ))}
                    </div>

                    {/* Explicit explanation of why domestic split STUN gets 0 penalty */}
                    <div
                      className="flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400"
                        aria-hidden="true"
                      />
                      <p style={{ color: 'var(--ink-secondary)' }}>
                        <strong style={{ color: 'var(--ink-primary)' }}>
                          Why domestic split STUN carries 0 deduction:
                        </strong>{' '}
                        Under normal split-tunneling policies, domestic STUN probes take your direct regional ISP path while global STUN probes follow your overseas exit. As long as global STUN matches your primary international HTTP exit (no cross-border UDP leak), overseas websites cannot see your direct local IP, so IPQC deducts 0 points.
                      </p>
                    </div>

                    {/* Multi-exit summary strip & Multi-site endpoints */}
                    <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                      {view.exits.map((exit) => (
                        <div
                          key={exit.key}
                          className="rounded-xl border px-3 py-2.5"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            background: 'var(--bg-subtle)',
                          }}
                        >
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {exit.label}
                          </div>
                          <div
                            className="font-mono-qc mt-0.5 truncate text-[12.5px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            {exit.display ?? 'Unavailable'}
                          </div>
                          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                            {exit.note}
                          </div>
                        </div>
                      ))}
                    </div>

                    {view.endpointRows.length > 0 && (
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {view.endpointRows.map((ep) => (
                          <div
                            key={ep.id}
                            className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              background: 'var(--bg-subtle)',
                            }}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="font-semibold"
                                  style={{ color: 'var(--ink-primary)' }}
                                >
                                  {ep.label}
                                </span>
                                <span
                                  className="text-[10.5px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  {ep.groupLabel}
                                </span>
                              </div>
                              <div className="font-mono-qc truncate text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                                {ep.countryCode ? `${countryCodeToFlag(ep.countryCode)} ` : ''}
                                {ep.displayIpOrStatus}
                                {ep.colo ? ` · ${ep.colo}` : ''}
                                {ep.latencyMs > 0 ? ` · ${ep.latencyMs}ms` : ''}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${toneBadgeClass(
                                ep.relationTone,
                              )}`}
                            >
                              {ep.relationLabel}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Section 6: Shareable Masked Report Card */}
              <div
                className="rounded-2xl border p-4 sm:p-5"
                style={{
                  borderColor: 'var(--border-hairline)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    className="flex items-center gap-2 text-[15px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <FileText className="h-4 w-4" aria-hidden="true" />
                    Shareable Masked Report Card
                  </h3>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowMarkdownPreview((v) => !v)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{
                        borderColor: 'var(--border-default)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {showMarkdownPreview ? (
                        <>
                          Hide Preview <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </>
                      ) : (
                        <>
                          Preview Markdown <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        copyWithFeedback(
                          markdownReport,
                          'markdown-card',
                          'Masked Markdown report copied',
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1 text-[11.5px] font-semibold"
                      style={{
                        background: 'var(--bg-inverse)',
                        color: 'var(--ink-inverse)',
                      }}
                    >
                      {copiedKey === 'markdown-card' ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Copy Markdown
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  Automatically masks the last two octets (or lower IPv6 hextets) and formats score, ASN, RIR status, DNSBLs, and /24 neighbors into a shareable Markdown table linked to{' '}
                  <code className="font-mono-qc">https://ipqc.cc/en</code>.
                </p>
                {showMarkdownPreview && (
                  <pre
                    className="font-mono-qc mt-3 max-h-60 overflow-auto rounded-xl border p-3 text-[11.5px] leading-relaxed"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    {markdownReport}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Always-available Terminal & CLI Quick Audit Block */}
      <div
        className="rounded-2xl border p-4 sm:p-5"
        style={{
          borderColor: 'var(--border-hairline)',
          background: 'var(--bg-paper)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            className="flex items-center gap-2 text-[15px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Terminal className="h-4 w-4" aria-hidden="true" />
            Terminal &amp; CLI Audit
          </h3>
          <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            Verify VPS egress nodes or CI/CD runners without a browser
          </span>
        </div>

        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          {[
            { key: 'curl', cmd: 'curl -s https://ipqc.cc/en', note: 'Lightweight HTTP fetch' },
            {
              key: 'npx',
              cmd: 'npx -y github:bozhouDev/ipqc-cli --mask',
              note: 'Full masked CLI audit',
            },
          ].map((item) => (
            <div
              key={item.key}
              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-subtle)',
              }}
            >
              <div className="min-w-0">
                <code
                  className="font-mono-qc block truncate text-[12px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {item.cmd}
                </code>
                <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {item.note}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  copyWithFeedback(item.cmd, item.key, `Copied: ${item.cmd}`)
                }
                aria-label={`Copy command ${item.cmd}`}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-paper)]"
                style={{
                  borderColor: 'var(--border-default)',
                  color: 'var(--ink-primary)',
                }}
              >
                {copiedKey === item.key ? (
                  <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                )}
                Copy
              </button>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
