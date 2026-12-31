'use client';

import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { detectClientDevice } from '@/components/ui/ActionGuideCard';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { observeSelfScanExitForRound, trackEvent } from '@/lib/analytics/client';
import { isAddressToolEligibleForPromo } from '@/lib/experiments/promo-gate';
import { assessMuse } from '@/lib/muse/assessment';
import { probeMuseFavicon, type MuseFaviconProbeResult } from '@/lib/muse/probe';
import {
  FEATURED_MUSE_REGIONS,
  MUSE_OPEN_REGIONS_SNAPSHOT_DATE,
  normalizeCountryCode,
  OTHER_OPEN_MUSE_REGION_CODES,
} from '@/lib/muse/regions';
import type {
  MuseAction,
  MuseAnchor,
  MuseLookupInput,
  MuseSelfInput,
  MuseSymptomKey,
} from '@/lib/muse/rules';
import {
  collectLocalFingerprintSnapshot,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import { queryBrowserRdap } from '@/lib/probes/rdap';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { countryCodeToZh } from '@/lib/probes/utils';
import { buildPurityView } from '@/lib/purity/view-model';
import {
  addressReport,
  checkResidential,
  publicAddress,
  summarizeLists,
} from '@/lib/tools/address';
import type { IpReport, RegistryLookupResult } from '@/types/ipqc';
import {
  buildLookupScanState,
  buildMuseRedactedMarkdownReceipt,
  countPblNotices,
  formatCompactOrg,
  formatMuseVerdictAndPrimaryAction,
  maskFreeText,
  sanitizeErrorMessage,
} from './muse-copy';
import { MuseEvidence } from './MuseEvidence';
import { MuseIdentity, type MuseIdentityPhase } from './MuseIdentity';
import { MuseNextSteps } from './MuseNextSteps';
import ms from './muse-workbench.module.css';
import { TikTokPhoneCheck } from './TikTokPhoneCheck';
import { isDesktopNonTouchPointer } from './TikTokWorkbench';
import s from './tiktok-workbench.module.css';

const FP_SOFT_TIMEOUT_MS = 6000;
const TOOL_ID = 'muse';
const CANONICAL_URL = 'https://ipqc.cc/muse';

export function MuseWorkbench({ initial }: { initial: string | null }) {
  const ui = useOptionalUi();
  const [mounted, setMounted] = useState(false);
  const [input, setInput] = useState('');
  const [target, setTarget] = useState<string | null>(initial ? publicAddress(initial) : null);
  const [invalid, setInvalid] = useState(Boolean(initial && !publicAddress(initial)));
  const [round, setRound] = useState(0);

  // Separate region selections per mode (no cross-contamination, zero network requests on change).
  const [selfRegionValue, setSelfRegionValue] = useState<string>('auto');
  const [lookupRegionValue, setLookupRegionValue] = useState<string>('open_only');
  const [regionAnnouncement, setRegionAnnouncement] = useState('');

  const [hidden, setHidden] = useState(true);
  const [copyState, setCopyState] = useState<'none' | 'md' | 'link' | 'error'>('none');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [symptom, setSymptom] = useState<MuseSymptomKey | null>(null);
  const [isDesktopPointer, setIsDesktopPointer] = useState(false);
  const [localOpen, setLocalOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);

  const [lookupEntry, setLookupEntry] = useState<{
    data: Awaited<ReturnType<typeof addressReport>>;
    forTarget: string | null;
    forRound: number;
  }>();
  const [lookupError, setLookupError] = useState('');

  const [rdapOverlay, setRdapOverlay] = useState<{
    ip: string;
    registry?: RegistryLookupResult;
    checking: boolean;
    failed?: boolean;
    checkedAt?: string;
  } | null>(null);
  const rdapAbortRef = useRef<AbortController | null>(null);

  const [fpSnapshot, setFpSnapshot] = useState<LocalFingerprintSnapshot | null>(null);
  const [fpState, setFpState] = useState<'pending' | 'done' | 'failed'>('pending');
  const [museProbe, setMuseProbe] = useState<MuseFaviconProbeResult | null>(null);
  const [observedSelfRoundKey, setObservedSelfRoundKey] = useState<string | null>(null);

  const targetRef = useRef<string | null>(target);
  targetRef.current = target;
  const copyRoundRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const regionSelectRef = useRef<HTMLSelectElement | null>(null);
  const shouldFocusInputRef = useRef(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const fineMq = window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)');
    const coarseMq = window.matchMedia('(any-pointer: coarse)');
    const update = () => {
      setIsDesktopPointer(
        isDesktopNonTouchPointer({
          isMobile: detectClientDevice().isMobile,
          maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
          fineHoverMatch: fineMq.matches,
          anyCoarseMatch: coarseMq.matches,
        }),
      );
    };
    update();
    const bind = (mq: MediaQueryList) => {
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
      }
      mq.addListener(update);
      return () => mq.removeListener(update);
    };
    const u1 = bind(fineMq);
    const u2 = bind(coarseMq);
    return () => {
      u1();
      u2();
    };
  }, []);

  useEffect(() => {
    if (ui?.maskIpReady) {
      setHidden(ui.maskIp);
    }
  }, [ui?.maskIpReady, ui?.maskIp]);

  useEffect(() => {
    if (drawerOpen && shouldFocusInputRef.current) {
      shouldFocusInputRef.current = false;
      inputRef.current?.focus();
    }
  }, [drawerOpen]);

  const scan = useIpqcScan({
    autoStart: target === null,
    scanOptions: { skipAi: true, egressProfile: 'home' },
    onLiveScanEvent: (event, nextState) => {
      if (targetRef.current !== null || event !== 'completed') return;
      const r = nextState.ipReport;
      if (r && !r.isPrivate && !r.dataFreshness.degraded) {
        const rk = `${nextState.completedAt ?? nextState.startedAt ?? r.queriedAt}|${r.ip}`;
        observeSelfScanExitForRound(rk, r.ip);
        setObservedSelfRoundKey(rk);
      }
      trackEvent('tool_result', {
        tool: TOOL_ID,
        mode: 'self',
        state: r?.dataFreshness.degraded ? 'partial' : 'ready',
      });
    },
  });

  useEffect(() => {
    if (target !== null) return;
    if (scan.state.phase !== 'complete') return;
    const r = scan.state.ipReport;
    if (!r || r.isPrivate || r.dataFreshness.degraded) return;
    const rk = `${scan.state.completedAt ?? scan.state.startedAt ?? r.queriedAt}|${r.ip}`;
    if (observedSelfRoundKey === rk) return;
    observeSelfScanExitForRound(rk, r.ip);
    setObservedSelfRoundKey(rk);
  }, [
    target,
    scan.state.phase,
    scan.state.ipReport,
    scan.state.completedAt,
    scan.state.startedAt,
    observedSelfRoundKey,
  ]);

  useEffect(() => {
    if (target === null) return;
    const controller = new AbortController();
    const currentTarget = target;
    const currentRound = round;
    setLookupError('');
    void addressReport(currentTarget, currentRound > 0, controller.signal, false)
      .then((data) => {
        if (controller.signal.aborted) return;
        setLookupEntry({
          data,
          forTarget: currentTarget,
          forRound: currentRound,
        });
        trackEvent('tool_result', {
          tool: TOOL_ID,
          mode: 'lookup',
          state: data.report.dataFreshness.degraded ? 'partial' : 'ready',
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLookupError(sanitizeErrorMessage(err, false));
        trackEvent('tool_result', { tool: TOOL_ID, mode: 'lookup', state: 'error' });
      });
    return () => controller.abort();
  }, [target, round]);

  // Self-mode local fingerprint collection with 6s soft deadline so IP evidence never stalls.
  useEffect(() => {
    if (!mounted || target !== null) return;
    let settled = false;
    setFpSnapshot(null);
    setFpState('pending');
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      setFpSnapshot(null);
      setFpState('failed');
    }, FP_SOFT_TIMEOUT_MS);

    void collectLocalFingerprintSnapshot()
      .then((snapshot) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        setFpSnapshot(snapshot);
        setFpState('done');
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        setFpSnapshot(null);
        setFpState('failed');
      });
    return () => {
      settled = true;
      window.clearTimeout(timer);
    };
  }, [mounted, target, round]);

  // Self-mode asynchronous muse.ai/favicon.ico cold/warm latency probe (never runs in lookup mode).
  useEffect(() => {
    if (!mounted || target !== null) {
      setMuseProbe(null);
      return;
    }
    const controller = new AbortController();
    setMuseProbe({ status: 'probing', firstMs: null, warmMs: null, httpStatus: null });
    void probeMuseFavicon({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setMuseProbe(result);
    });
    return () => controller.abort();
  }, [mounted, target, round]);

  useEffect(() => () => rdapAbortRef.current?.abort(), []);

  function clearUrlIpParam() {
    if (typeof window !== 'undefined' && window.location.search.includes('ip=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('ip');
      window.history.replaceState(window.history.state, '', url);
    }
  }

  function inspect(raw: string | null, refresh = false) {
    const ip = raw === null ? null : publicAddress(raw);
    if (raw !== null && !ip) {
      setInvalid(true);
      setDrawerOpen(true);
      shouldFocusInputRef.current = true;
      inputRef.current?.focus();
      return;
    }
    copyRoundRef.current += 1;
    rdapAbortRef.current?.abort();
    setRdapOverlay(null);
    setInvalid(false);
    setCopyState('none');
    setLookupError('');
    setInput('');
    setDrawerOpen(false);
    setStepsExpanded(false);
    setSymptom(null);
    clearUrlIpParam();

    if (ip === null) {
      setLookupEntry(undefined);
      setTarget(null);
      setRound((n) => n + 1);
      if (refresh || target === null) {
        void scan.rescan({ skipAi: true, egressProfile: 'home', refresh: true });
      } else {
        void scan.startSelfScan({ skipAi: true, egressProfile: 'home' });
      }
      trackEvent('tool_action', { tool: TOOL_ID, action: refresh ? 'retest' : 'self' });
      return;
    }

    setLookupEntry(undefined);
    setTarget(ip);
    setRound((n) => (refresh || ip === target ? n + 1 : 0));
    trackEvent('tool_action', { tool: TOOL_ID, action: refresh ? 'retest' : 'lookup' });
  }

  const isLookup = target !== null;
  const showPhoneCheck = mounted && !isLookup && isDesktopPointer;
  const activeLookup =
    isLookup &&
    lookupEntry &&
    lookupEntry.forTarget === target &&
    lookupEntry.forRound === round
      ? lookupEntry.data
      : undefined;

  const rawReport: IpReport | null = isLookup ? (activeLookup?.report ?? null) : scan.state.ipReport;
  const report = rawReport;
  const rawError = isLookup
    ? lookupError
    : scan.state.phase === 'error'
      ? '本机自检未能完成，可点击重测或手动粘贴公网 IP 查询。'
      : '';
  const error = rawError ? maskFreeText(rawError, hidden) : '';

  const busy = isLookup
    ? !error && !activeLookup
    : scan.state.phase === 'initializing' || (scan.state.phase === 'probing' && !report);
  const probesRunning =
    !isLookup && (scan.state.phase === 'initializing' || scan.state.phase === 'probing');

  const phase: MuseIdentityPhase = report ? 'ready' : error ? 'error' : 'loading';
  const scanComplete = isLookup ? Boolean(report) : scan.state.phase === 'complete';

  const matchedRdap = report && rdapOverlay?.ip === report.ip ? rdapOverlay : null;
  const checkingRdap = Boolean(matchedRdap?.checking);
  const needsRdap = Boolean(report && (matchedRdap?.registry ?? report.registry)?.status !== 'ok');
  const rdapStatus: 'idle' | 'pending' | 'done' | 'failed' = checkingRdap
    ? 'pending'
    : matchedRdap?.failed
      ? 'failed'
      : matchedRdap?.registry?.status === 'ok'
        ? 'done'
        : 'idle';
  const rdapSupported = Boolean(
    report &&
      (matchedRdap?.registry ?? report.registry)?.status !== 'unsupported' &&
      !report.isPrivate,
  );

  async function verifyRdap() {
    if (!report || checkingRdap || !rdapSupported) return;
    rdapAbortRef.current?.abort();
    const controller = new AbortController();
    rdapAbortRef.current = controller;
    const prevReg = matchedRdap?.registry;
    setRdapOverlay({ ip: report.ip, registry: prevReg, checking: true });
    let nextReg = prevReg;
    let failed = false;
    try {
      const data = await queryBrowserRdap(report.ip, {
        signal: controller.signal,
        fetchImpl: (inputUrl, init) =>
          fetch(inputUrl, {
            ...init,
            redirect: 'error',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          }),
      });
      if (!controller.signal.aborted) {
        nextReg = data;
        failed = data.status !== 'ok';
      }
    } catch {
      failed = true;
    } finally {
      if (!controller.signal.aborted) {
        setRdapOverlay({
          ip: report.ip,
          registry: nextReg,
          checking: false,
          failed,
          checkedAt: !failed && nextReg?.status === 'ok' ? new Date().toISOString() : undefined,
        });
      }
    }
  }

  const residentialResult = useMemo(
    () => (rawReport ? checkResidential(rawReport, matchedRdap?.registry) : null),
    [rawReport, matchedRdap?.registry],
  );
  const dualIsp = useMemo(() => classifyDualIsp(rawReport), [rawReport]);
  const lists = useMemo(() => (report ? summarizeLists(report, false) : null), [report]);
  const pblCount = useMemo(
    () => (report && lists ? countPblNotices(report, lists) : 0),
    [report, lists],
  );
  const zhView = useMemo(() => {
    const stateForZh = isLookup && rawReport ? buildLookupScanState(rawReport) : scan.state;
    return buildPurityView(stateForZh, rawReport, { maskIp: hidden });
  }, [isLookup, rawReport, scan.state, hidden]);

  const atMs = useMemo(() => {
    const rawTs = !isLookup ? (scan.state.startedAt ?? rawReport?.queriedAt) : rawReport?.queriedAt;
    const parsed = rawTs ? Date.parse(rawTs) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  }, [isLookup, scan.state.startedAt, rawReport?.queriedAt]);

  const webrtcData = !isLookup ? (scan.state.webrtc?.data ?? null) : null;
  const dnsData = !isLookup ? (scan.state.dns?.data ?? null) : null;
  const egressData = !isLookup ? (scan.state.egress?.data ?? null) : null;
  const envData = !isLookup ? (scan.state.environment?.data ?? null) : null;

  const split = useMemo(() => {
    if (isLookup || !rawReport) return null;
    return assessSplitRouting({
      mainIp: rawReport.ip,
      mainCountry: rawReport.geo.primary.countryCode ?? null,
      webrtc: webrtcData,
      egress: egressData,
    });
  }, [isLookup, rawReport, webrtcData, egressData]);

  const activeRegionValue = isLookup ? lookupRegionValue : selfRegionValue;

  const assessment = useMemo(() => {
    if (!rawReport || !residentialResult || !lists) return null;
    if (isLookup) {
      const selection: MuseLookupInput['selection'] =
        lookupRegionValue === 'open_only'
          ? { kind: 'open_only' }
          : { kind: 'manual', country: lookupRegionValue };
      const inputObj: MuseLookupInput = {
        mode: 'lookup',
        report: rawReport,
        residential: residentialResult,
        dual: dualIsp,
        lists,
        pblCount,
        atMs,
        rdap: rdapStatus,
        selection,
      };
      return assessMuse(inputObj);
    }
    const selection: MuseSelfInput['selection'] =
      selfRegionValue === 'auto'
        ? { kind: 'auto' }
        : { kind: 'manual', country: selfRegionValue };
    const inputObj: MuseSelfInput = {
      mode: 'self',
      report: rawReport,
      residential: residentialResult,
      dual: dualIsp,
      lists,
      pblCount,
      atMs,
      rdap: rdapStatus,
      selection,
      local: {
        egress: egressData,
        webrtc: webrtcData,
        dns: dnsData,
        environment: envData,
        split,
        fp: fpSnapshot
          ? {
              locale: fpSnapshot.locale,
              browserSignals: fpSnapshot.browserSignals,
              integrity: fpSnapshot.integrity,
            }
          : null,
        fpState,
        scanDone: scan.state.phase === 'complete',
        museProbe,
      },
    };
    return assessMuse(inputObj);
  }, [
    isLookup,
    rawReport,
    residentialResult,
    dualIsp,
    lists,
    pblCount,
    atMs,
    rdapStatus,
    lookupRegionValue,
    selfRegionValue,
    egressData,
    webrtcData,
    dnsData,
    envData,
    split,
    fpSnapshot,
    fpState,
    scan.state.phase,
    museProbe,
  ]);

  const selfScanRoundKey =
    !isLookup && rawReport
      ? `${scan.state.completedAt ?? scan.state.startedAt ?? rawReport.queriedAt}|${rawReport.ip}`
      : '';
  const lookupScanRoundKey = isLookup && rawReport ? `${round}|${rawReport.queriedAt}` : '';
  const scanRoundKey = isLookup ? lookupScanRoundKey : selfScanRoundKey;

  const promoEligible =
    mounted &&
    assessment?.status === 'complete' &&
    isAddressToolEligibleForPromo({
      mounted,
      toolId: TOOL_ID,
      target,
      round,
      resultForTarget: isLookup ? lookupEntry?.forTarget : target,
      resultForRound: isLookup ? lookupEntry?.forRound : round,
      busy: isLookup ? busy : scan.state.phase !== 'complete',
      error,
      report: rawReport,
      checkingRdap,
    }) &&
    (isLookup || (Boolean(selfScanRoundKey) && observedSelfRoundKey === selfScanRoundKey));

  const runKey = report
    ? isLookup
      ? `ms:lookup:${round}:${report.queriedAt}:${report.ip}`
      : `ms:self:${scan.state.startedAt ?? report.queriedAt}:${report.ip}`
    : null;

  const browserTz = !isLookup
    ? (fpSnapshot?.locale.timezone ?? envData?.timezoneAlignment?.browserTimezone ?? null)
    : null;
  const browserLang = !isLookup
    ? (fpSnapshot?.locale.languages[0] ?? envData?.languageAlignment?.primaryLanguage ?? null)
    : null;
  const browserSignals = !isLookup && fpSnapshot ? fpSnapshot.browserSignals : null;
  const tamperDetected = Boolean(!isLookup && fpSnapshot?.integrity.iframeTamperDetected);
  const tamperNotes = useMemo(() => {
    if (isLookup || !fpSnapshot) return [];
    return fpSnapshot.integrity.tamperNotes;
  }, [isLookup, fpSnapshot]);

  const clockItem = envData?.items.find((item) => item.id === 'utc_offset');
  const fpDateOff = fpSnapshot?.locale.dateOffsetMinutes ?? null;
  const fpIntlOff = fpSnapshot?.locale.intlOffsetMinutes ?? null;
  const clockDeltaMinutes =
    !isLookup && fpDateOff !== null && fpIntlOff !== null
      ? Math.abs(fpDateOff - fpIntlOff)
      : null;
  const clockSevere =
    !isLookup &&
    (clockItem?.status === 'severe' || (clockDeltaMinutes !== null && clockDeltaMinutes > 15));

  const displayIp = report ? formatDisplayIp(report.ip, hidden) : null;
  const locCompact = useMemo(() => {
    if (!report) return null;
    const cc = normalizeCountryCode(report.geo.primary.countryCode);
    const asnText = report.asn.asn ? `AS${report.asn.asn}` : null;
    const line = [cc, asnText].filter(Boolean).join(' · ');
    return line ? maskFreeText(line, hidden) : null;
  }, [report, hidden]);
  const locTitle = useMemo(() => {
    if (!report) return null;
    const cc = normalizeCountryCode(report.geo.primary.countryCode);
    const country = cc ? countryCodeToZh(cc) : null;
    const asnText = report.asn.asn ? `AS${report.asn.asn}` : null;
    const orgShort = formatCompactOrg(report.asn.org, false, hidden, 26);
    const full = [country, [asnText, orgShort].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    return full ? maskFreeText(full, hidden) : null;
  }, [report, hidden]);

  function handleRegionChange(nextVal: string) {
    if (isLookup) setLookupRegionValue(nextVal);
    else setSelfRegionValue(nextVal);
    setRegionAnnouncement(
      nextVal === 'auto'
        ? '已切回自动核对开放快照'
        : nextVal === 'open_only'
          ? '已切回仅核对开放地区快照'
          : `已切为对照地区 ${nextVal}`,
    );
  }

  function scrollToElement(el: HTMLElement | null) {
    if (!el) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    if (
      el.tabIndex === -1 ||
      el instanceof HTMLButtonElement ||
      el instanceof HTMLSelectElement
    ) {
      el.focus({ preventScroll: true });
    }
  }

  function jumpToAnchor(anchor: MuseAnchor) {
    if (anchor === 'ms-region' && isLookup) {
      regionSelectRef.current?.focus();
      setEvidenceOpen(true);
      window.requestAnimationFrame(() => scrollToElement(document.getElementById('ms-region')));
      return;
    }
    if (
      anchor === 'ms-region' ||
      anchor === 'ms-route' ||
      anchor === 'ms-locale-panel' ||
      anchor === 'ms-reach'
    ) {
      setLocalOpen(true);
      window.requestAnimationFrame(() => scrollToElement(document.getElementById(anchor)));
      return;
    }
    if (anchor === 'ms-bill') {
      setBillOpen(true);
      window.requestAnimationFrame(() => scrollToElement(document.getElementById('ms-bill')));
      return;
    }
    setEvidenceOpen(true);
    window.requestAnimationFrame(() => scrollToElement(document.getElementById(anchor)));
  }

  async function handleCopyMarkdown() {
    if (!report || !residentialResult || checkingRdap) return;
    const activeCopyRound = copyRoundRef.current;
    const targetRegionLabel =
      activeRegionValue === 'auto' || activeRegionValue === 'open_only'
        ? ''
        : activeRegionValue;

    const md = buildMuseRedactedMarkdownReceipt({
      report,
      isLookup,
      targetRegion: targetRegionLabel,
      residentialResult,
      dualIsp,
      assessment,
      museProbe: isLookup ? null : museProbe,
      exportedAt: new Date().toISOString(),
      rdapSource: (() => {
        const reg = matchedRdap?.registry?.registry ?? report.registry?.registry;
        return reg && reg !== 'unknown' ? reg.toUpperCase() : null;
      })(),
      rdapCheckedAt: matchedRdap?.checkedAt ?? null,
    });
    try {
      await navigator.clipboard.writeText(md);
      if (copyRoundRef.current !== activeCopyRound) return;
      setCopyState('md');
      trackEvent('tool_action', { tool: TOOL_ID, action: 'copy_markdown' });
      window.setTimeout(() => {
        if (copyRoundRef.current === activeCopyRound) {
          setCopyState((prev) => (prev === 'md' ? 'none' : prev));
        }
      }, 2400);
    } catch {
      if (copyRoundRef.current === activeCopyRound) setCopyState('error');
    }
  }

  function handleAction(action: MuseAction, anchor: MuseAnchor | null) {
    if (action === 'copy') {
      void handleCopyMarkdown();
      return;
    }
    if (action === 'rdap') {
      if (rdapSupported && needsRdap) void verifyRdap();
      else jumpToAnchor('ms-access');
      return;
    }
    if (action === 'retest') {
      inspect(isLookup ? target : null, true);
      return;
    }
    if (action === 'selectRegion') {
      regionSelectRef.current?.focus();
      return;
    }
    if (action === 'other') {
      const container = document.getElementById('ms-symptom-triage');
      scrollToElement(container);
      const focusTarget =
        (container?.querySelector('button[aria-expanded="true"]') as HTMLElement | null) ??
        (container?.querySelector('button[aria-controls="ms-stop-list"]') as HTMLElement | null);
      focusTarget?.focus({ preventScroll: true });
      return;
    }
    if (anchor) jumpToAnchor(anchor);
  }

  async function handleCopyLink() {
    const activeCopyRound = copyRoundRef.current;
    const url =
      isLookup && report && !hidden
        ? `${CANONICAL_URL}?ip=${encodeURIComponent(report.ip)}`
        : CANONICAL_URL;
    try {
      await navigator.clipboard.writeText(url);
      if (copyRoundRef.current !== activeCopyRound) return;
      setCopyState('link');
      trackEvent('tool_action', { tool: TOOL_ID, action: 'copy_link' });
      window.setTimeout(() => {
        if (copyRoundRef.current === activeCopyRound) {
          setCopyState((prev) => (prev === 'link' ? 'none' : prev));
        }
      }, 2400);
    } catch {
      if (copyRoundRef.current === activeCopyRound) setCopyState('error');
    }
  }

  function handleToggleHidden() {
    const next = !hidden;
    setHidden(next);
    if (ui) ui.setMaskIp(next);
  }

  const exitCc = normalizeCountryCode(report?.geo.primary.countryCode);
  const autoOptionLabel =
    !mounted || !exitCc ? '自动 · 对照开放快照' : `自动 · ${countryCodeToZh(exitCc)}`;
  const copyLinkLabel =
    isLookup && report && !hidden ? '复制含 IP 链接' : '复制页面链接';
  const statusLineNeeded = invalid || copyState === 'error' || Boolean(regionAnnouncement);
  const searchVisible = drawerOpen || isLookup || invalid;

  const statusTone: 'ok' | 'warn' | 'bad' | 'neutral' = !assessment
    ? 'neutral'
    : assessment.hard.length > 0
      ? 'bad'
      : assessment.reviews.length > 0 || assessment.status !== 'complete'
        ? 'warn'
        : 'ok';
  const statusText = !mounted
    ? '正在准备检测…'
    : error
      ? '本机检测未完成'
      : probesRunning
        ? '正在检测本机网络与浏览器…'
        : '本机检测完成';

  const regionControl = (
    <span className={ms.regionSlotWrap}>
      <span className={ms.snapshotBadge}>快照 {MUSE_OPEN_REGIONS_SNAPSHOT_DATE}</span>
      <label className={s.marketInline}>
        <span className={s.marketLabel}>对照</span>
        <select
          id="ms-region-select"
          ref={regionSelectRef}
          className={s.marketSelect}
          aria-label="Muse 开放地区快照对照"
          value={activeRegionValue}
          onChange={(e) => handleRegionChange(e.target.value)}
        >
          {isLookup ? (
            <option value="open_only">核对开放快照</option>
          ) : (
            <option value="auto">{autoOptionLabel}</option>
          )}
          <optgroup label="常用开放地区">
            {FEATURED_MUSE_REGIONS.map((m) => (
              <option key={m.code} value={m.code}>
                {m.zh}
              </option>
            ))}
          </optgroup>
          {mounted && (
            <optgroup label="其他开放地区">
              {OTHER_OPEN_MUSE_REGION_CODES.map((code) => (
                <option key={code} value={code}>
                  {countryCodeToZh(code)} ({code})
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
    </span>
  );

  const primaryForDedupe = useMemo(() => {
    if (!assessment || !report || assessment.status === 'pending') return null;
    const v = formatMuseVerdictAndPrimaryAction(
      assessment,
      report,
      rdapSupported,
      hidden,
      needsRdap,
    );
    if (!v.primaryLabel) return null;
    const keys: { action: MuseAction; anchor: MuseAnchor | null }[] = [
      { action: v.primaryAction, anchor: v.primaryAnchor },
    ];
    if (v.secondaryAction) {
      keys.push({ action: v.secondaryAction, anchor: v.secondaryAnchor ?? null });
    }
    return keys;
  }, [assessment, report, rdapSupported, hidden, needsRdap]);

  return (
    <div className={`qc-scope ${s.root}`} data-nosnippet="" data-replay-block="">
      <div className={`qc-toolbar ${s.tkToolbar}`}>
        <div className={`qc-toolbar-status ${s.tkStatusLine}`}>
          {isLookup ? (
            <span className="qc-status">
              <button type="button" className="qc-back" onClick={() => inspect(null)}>
                ← 回到检测本机
              </button>
              <span role="status" className={s.lookupText}>
                当前为指定地址验货模式，不含本机环境探针
              </span>
            </span>
          ) : (
            <span className="qc-status" role="status">
              <span
                className={`qc-status-dot${
                  !mounted || probesRunning ? ' is-live' : ` ${TONE_CLASS[statusTone]}`
                }`}
                aria-hidden="true"
              />
              <span>{statusText}</span>
            </span>
          )}
          <button
            type="button"
            className={s.retestIcon}
            aria-label="重新检测"
            title="重新检测"
            disabled={busy}
            onClick={() => inspect(isLookup ? target : null, true)}
          >
            <RefreshCw size={15} className={busy || probesRunning ? s.spin : undefined} aria-hidden />
          </button>
        </div>

        <div className={`qc-search ${s.searchWrap}`}>
          {!searchVisible ? (
            <button
              ref={drawerTriggerRef}
              type="button"
              className={s.searchPill}
              aria-expanded={false}
              aria-controls="ms-ip-form"
              onClick={() => {
                setDrawerOpen(true);
                shouldFocusInputRef.current = true;
              }}
            >
              <Search size={14} aria-hidden className={s.searchIcon} />
              <span>查其他 IP（验货）</span>
            </button>
          ) : (
            <form
              id="ms-ip-form"
              className={s.searchForm}
              data-error={invalid ? 'true' : 'false'}
              onSubmit={(e) => {
                e.preventDefault();
                inspect(input);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && drawerOpen && !isLookup) {
                  setDrawerOpen(false);
                  window.requestAnimationFrame(() => drawerTriggerRef.current?.focus());
                }
              }}
            >
              <Search size={14} aria-hidden className={s.searchIcon} />
              <input
                ref={inputRef}
                className={s.ipInput}
                aria-label="要核验的公网 IP"
                aria-invalid={invalid}
                aria-describedby={invalid ? 'ms-ip-error' : undefined}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setInvalid(false);
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="粘贴要验货的公网 IP"
                maxLength={96}
              />
              <button type="submit" className={`qc-btn ${s.queryBtn}`}>
                查询
              </button>
            </form>
          )}
        </div>
      </div>

      <p className={ms.boundaryBanner}>
        仅评估当前网络出口与浏览器环境客观信号，浏览器无法读取 muse.ai 服务端看到的真实 IP；开放地区资格、账号历史、年龄与银行卡验证另算，不构成通过 Waitlist 或不封号保证。
      </p>

      {statusLineNeeded && (
        <div className={s.statusRow}>
          {regionAnnouncement && (
            <span role="status" aria-live="polite" className={s.srOnly}>
              {regionAnnouncement}
            </span>
          )}
          {invalid && (
            <span id="ms-ip-error" role="alert" className="qc-bad">
              请仅输入公网 IP，不接受链接、用户名或内网地址。
            </span>
          )}
          {copyState === 'error' && (
            <span role="alert" className="qc-bad">
              复制失败，请检查浏览器剪贴板权限。
            </span>
          )}
        </div>
      )}

      <MuseIdentity
        mounted={mounted}
        phase={phase}
        scanComplete={scanComplete}
        isLookup={isLookup}
        report={report}
        residentialResult={residentialResult}
        dualIsp={dualIsp}
        lists={lists}
        pblCount={pblCount}
        assessment={assessment}
        rdapSupported={rdapSupported}
        registryNeedsRdap={needsRdap}
        checkingRdap={checkingRdap}
        atMs={atMs}
        runKey={runKey}
        displayIp={displayIp}
        locCompact={locCompact}
        locTitle={locTitle}
        maskIp={hidden}
        errorText={error}
        copiedMd={copyState === 'md'}
        museProbe={isLookup ? null : museProbe}
        notice={
          report?.dataFreshness.degraded ? (
            <p className="qc-inline-warn">
              部分在线来源暂不可用，缺失项不视为通过。{' '}
              <button
                type="button"
                className="qc-mini"
                onClick={() => inspect(isLookup ? target : null, true)}
              >
                重试
              </button>
            </p>
          ) : null
        }
        regionSlot={mounted ? regionControl : null}
        phoneSlot={
          showPhoneCheck ? (
            <TikTokPhoneCheck
              en={false}
              url={CANONICAL_URL}
              heading="在手机上复测 Meta Muse 出口"
              intro="上面的结果只代表这台电脑。网页注册后切手机 App 若走别的线路、Wi-Fi 或 SIM 卡，出口可能不同并触发二次核验。"
              onOpen={() => trackEvent('tool_action', { tool: TOOL_ID, action: 'phone_qr_open' })}
            />
          ) : null
        }
        onToggleMask={handleToggleHidden}
        onCopyReport={() => void handleCopyMarkdown()}
        onCompareScores={() => jumpToAnchor('ms-bill')}
        onRetry={() => inspect(isLookup ? target : null, true)}
        onPrimaryAction={handleAction}
        onJumpAnchor={jumpToAnchor}
      />

      {assessment && (
        <MuseNextSteps
          mounted={mounted}
          assessment={assessment}
          rdapSupported={rdapSupported}
          registryNeedsRdap={needsRdap}
          checkingRdap={checkingRdap}
          expanded={stepsExpanded}
          symptom={symptom}
          onSelectSymptom={setSymptom}
          skipPrimary={primaryForDedupe}
          onToggleExpand={() => setStepsExpanded((v) => !v)}
          onAction={handleAction}
        />
      )}

      <IpsteadyPromo
        page="muse"
        ready={promoEligible}
        scanRoundKey={scanRoundKey}
        mode={isLookup ? 'lookup' : 'self'}
        score={rawReport?.score.value ?? null}
        report={rawReport}
        residentialResult={residentialResult}
        museAssessment={assessment}
        egress={isLookup ? null : egressData}
        restoredFromCache={!isLookup && scan.restoredFromCache}
        placement="after_result"
      />

      <MuseEvidence
        mounted={mounted}
        isLookup={isLookup}
        probesRunning={probesRunning}
        report={report}
        zhView={zhView}
        lists={lists}
        pblCount={pblCount}
        assessment={assessment}
        maskIp={hidden}
        residentialResult={residentialResult}
        dualIsp={dualIsp}
        needsRdap={needsRdap}
        rdapSupported={rdapSupported}
        checkingRdap={checkingRdap}
        onVerifyRdap={() => void verifyRdap()}
        onLookupIp={(ip) => inspect(ip)}
        webrtcData={webrtcData}
        dnsData={dnsData}
        museProbe={isLookup ? null : museProbe}
        browserTz={browserTz}
        browserLang={browserLang}
        clockSevere={clockSevere}
        clockDeltaMinutes={clockDeltaMinutes}
        browserSignals={browserSignals}
        tamperDetected={tamperDetected}
        tamperNotes={tamperNotes}
        fpSnapshot={fpSnapshot}
        fpFailed={fpState === 'failed'}
        localOpen={localOpen}
        onToggleLocal={() => setLocalOpen((v) => !v)}
        evidenceOpen={evidenceOpen}
        onToggleEvidence={() => setEvidenceOpen((v) => !v)}
        billOpen={billOpen}
        onToggleBill={() => setBillOpen((v) => !v)}
      />

      {mounted && report && (
        <div className={s.footerRow}>
          <span>
            {new Date(report.queriedAt).toLocaleString('zh-CN')} ·{' '}
            {report.cacheStatus === 'hit' ? '含缓存' : '实时查询'}
          </span>
          {!showPhoneCheck && (
            <span className={s.footerActs}>
              <button
                type="button"
                className={s.footerLink}
                onClick={() => void handleCopyLink()}
              >
                {copyState === 'link' ? '链接已复制 ✓' : copyLinkLabel}
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
