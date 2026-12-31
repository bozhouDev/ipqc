'use client';

import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { detectClientDevice } from '@/components/ui/ActionGuideCard';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import {
  observeSelfScanExitForRound,
  trackEvent,
} from '@/lib/analytics/client';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { countryCodeToEnName } from '@/lib/en/formatters';
import { buildEnPurityView } from '@/lib/en/purity-en-view';
import { isAddressToolEligibleForPromo } from '@/lib/experiments/promo-gate';
import {
  collectLocalFingerprintSnapshot,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import { queryBrowserRdap } from '@/lib/probes/rdap';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { countryCodeToZh } from '@/lib/probes/utils';
import { buildPurityView } from '@/lib/purity/view-model';
import { assessTikTok } from '@/lib/tiktok/assessment';
import {
  EXTENDED_MARKET_CODES,
  normalizeCountryCode,
  TARGET_MARKETS,
} from '@/lib/tiktok/market';
import type { Action, Anchor, LookupInput, SelfInput } from '@/lib/tiktok/rules';
import {
  addressReport,
  checkResidential,
  publicAddress,
  summarizeLists,
} from '@/lib/tools/address';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import type { IpReport, RegistryLookupResult } from '@/types/ipqc';
import { sanitizeReportForEn } from './AddressTool';
import { TikTokEvidence } from './TikTokEvidence';
import { TikTokIdentity, type IdentityPhase } from './TikTokIdentity';
import { TikTokNextSteps, type SymptomKey } from './TikTokNextSteps';
import {
  buildLookupScanState,
  buildRedactedMarkdownReceipt,
  countPblNotices,
  formatCompactOrg,
  maskFreeText,
  sanitizeErrorMessage,
  sanitizeTamperNoteEn,
  type TikTokToolId,
} from './tiktok-view';
import { formatVerdictAndPrimaryAction } from './tiktok-copy';
import { TikTokPhoneCheck } from './TikTokPhoneCheck';
import s from './tiktok-workbench.module.css';

const FP_SOFT_TIMEOUT_MS = 6000;

export function isDesktopNonTouchPointer({
  isMobile,
  maxTouchPoints,
  fineHoverMatch,
  anyCoarseMatch,
}: {
  isMobile: boolean;
  maxTouchPoints?: number;
  fineHoverMatch: boolean;
  anyCoarseMatch: boolean;
}): boolean {
  const hasTouch = (maxTouchPoints ?? 0) > 0 || anyCoarseMatch;
  return !isMobile && !hasTouch && fineHoverMatch;
}

export function TikTokWorkbench({
  id,
  initial,
}: {
  id: TikTokToolId;
  initial: string | null;
}) {
  const en = id.startsWith('en/');
  const ui = useOptionalUi();
  const [mounted, setMounted] = useState(false);
  const [input, setInput] = useState('');
  const [target, setTarget] = useState<string | null>(initial ? publicAddress(initial) : null);
  const [invalid, setInvalid] = useState(Boolean(initial && !publicAddress(initial)));
  const [round, setRound] = useState(0);

  // Separate market selections per mode (no cross-contamination, zero requests on change).
  const [selfMarketValue, setSelfMarketValue] = useState<string>('auto');
  const [lookupMarketValue, setLookupMarketValue] = useState<string>('none');
  const [marketAnnouncement, setMarketAnnouncement] = useState<string>('');

  const [hidden, setHidden] = useState(true);
  const [copyState, setCopyState] = useState<'none' | 'md' | 'link' | 'error'>('none');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [symptom, setSymptom] = useState<SymptomKey | null>(null);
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
  const [observedSelfRoundKey, setObservedSelfRoundKey] = useState<string | null>(null);

  const targetRef = useRef<string | null>(target);
  targetRef.current = target;
  const copyRoundRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const marketSelectRef = useRef<HTMLSelectElement | null>(null);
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
      if (r && !en && !r.isPrivate && !r.dataFreshness.degraded) {
        const rk = `${nextState.completedAt ?? nextState.startedAt ?? r.queriedAt}|${r.ip}`;
        observeSelfScanExitForRound(rk, r.ip);
        setObservedSelfRoundKey(rk);
      }
      trackEvent('tool_result', {
        tool: id,
        mode: 'self',
        state: r?.dataFreshness.degraded ? 'partial' : 'ready',
      });
    },
  });

  useEffect(() => {
    if (target !== null || en) return;
    if (scan.state.phase !== 'complete') return;
    const r = scan.state.ipReport;
    if (!r || r.isPrivate || r.dataFreshness.degraded) return;
    const rk = `${scan.state.completedAt ?? scan.state.startedAt ?? r.queriedAt}|${r.ip}`;
    if (observedSelfRoundKey === rk) return;
    observeSelfScanExitForRound(rk, r.ip);
    setObservedSelfRoundKey(rk);
  }, [
    target,
    en,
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
    void addressReport(currentTarget, currentRound > 0, controller.signal, en)
      .then((data) => {
        if (controller.signal.aborted) return;
        setLookupEntry({
          data,
          forTarget: currentTarget,
          forRound: currentRound,
        });
        trackEvent('tool_result', {
          tool: id,
          mode: 'lookup',
          state: data.report.dataFreshness.degraded ? 'partial' : 'ready',
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLookupError(sanitizeErrorMessage(err, en));
        trackEvent('tool_result', { tool: id, mode: 'lookup', state: 'error' });
      });
    return () => controller.abort();
  }, [id, target, round, en]);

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
      trackEvent('tool_action', { tool: id, action: refresh ? 'retest' : 'self' });
      return;
    }

    setLookupEntry(undefined);
    setTarget(ip);
    setRound((n) => (refresh || ip === target ? n + 1 : 0));
    trackEvent('tool_action', { tool: id, action: refresh ? 'retest' : 'lookup' });
  }

  const isLookup = target !== null;
  // 桌面本机排查：结果是电脑的出口，出结果后在主动作旁提供「在手机上测」
  const showPhoneCheck = mounted && !isLookup && isDesktopPointer;
  const canonicalUrl = en
    ? 'https://ipqc.cc/en/tiktok-ip-check'
    : 'https://ipqc.cc/tiktok-ip-check';
  const activeLookup =
    isLookup &&
    lookupEntry &&
    lookupEntry.forTarget === target &&
    lookupEntry.forRound === round
      ? lookupEntry.data
      : undefined;

  const rawReport: IpReport | null = isLookup ? activeLookup?.report ?? null : scan.state.ipReport;
  const report = useMemo(
    () => (rawReport && en ? sanitizeReportForEn(rawReport) : rawReport),
    [rawReport, en],
  );
  const rawError = isLookup
    ? lookupError
    : scan.state.phase === 'error'
      ? en
        ? 'Could not complete self-check. Try again or paste a public IP.'
        : '本机自检未能完成，可点击重测或手动粘贴公网 IP 查询。'
      : '';
  const error = rawError ? maskFreeText(rawError, hidden) : '';

  const busy = isLookup
    ? !error && !activeLookup
    : scan.state.phase === 'initializing' || (scan.state.phase === 'probing' && !report);
  const probesRunning =
    !isLookup && (scan.state.phase === 'initializing' || scan.state.phase === 'probing');

  const phase: IdentityPhase = report ? 'ready' : error ? 'error' : 'loading';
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
  const lists = useMemo(() => (report ? summarizeLists(report, en) : null), [report, en]);
  const pblCount = useMemo(
    () => (report && lists ? countPblNotices(report, lists) : 0),
    [report, lists],
  );

  const zhView = useMemo(() => {
    if (en) return null;
    const stateForZh = isLookup && rawReport ? buildLookupScanState(rawReport) : scan.state;
    return buildPurityView(stateForZh, rawReport, { maskIp: hidden });
  }, [en, isLookup, rawReport, scan.state, hidden]);

  const enView = useMemo(() => {
    if (!en || !rawReport) return null;
    const stateForEn = isLookup ? buildLookupScanState(rawReport) : scan.state;
    return buildEnPurityView(stateForEn, rawReport, { maskIp: hidden });
  }, [en, isLookup, rawReport, scan.state, hidden]);

  // Fixed sampling timestamp per round so market changes never read Date.now().
  const atMs = useMemo(() => {
    const rawTs = !isLookup ? scan.state.startedAt ?? rawReport?.queriedAt : rawReport?.queriedAt;
    const parsed = rawTs ? Date.parse(rawTs) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  }, [isLookup, scan.state.startedAt, rawReport?.queriedAt]);

  const webrtcData = !isLookup ? scan.state.webrtc?.data ?? null : null;
  const dnsData = !isLookup ? scan.state.dns?.data ?? null : null;
  const egressData = !isLookup ? scan.state.egress?.data ?? null : null;
  const envData = !isLookup ? scan.state.environment?.data ?? null : null;
  const tiktokEp = egressData?.endpoints.find((ep) => ep.id === 'tiktok');

  const split = useMemo(() => {
    if (isLookup || !rawReport) return null;
    return assessSplitRouting({
      mainIp: rawReport.ip,
      mainCountry: rawReport.geo.primary.countryCode ?? null,
      webrtc: webrtcData,
      egress: egressData,
    });
  }, [isLookup, rawReport, webrtcData, egressData]);

  const activeMarketValue = isLookup ? lookupMarketValue : selfMarketValue;

  const assessment = useMemo(() => {
    if (!rawReport || !residentialResult || !lists) return null;
    if (isLookup) {
      const market: LookupInput['market'] =
        lookupMarketValue === 'none'
          ? { kind: 'none' }
          : { kind: 'manual', country: lookupMarketValue };
      const inputObj: LookupInput = {
        mode: 'lookup',
        report: rawReport,
        residential: residentialResult,
        dual: dualIsp,
        lists,
        pblCount,
        atMs,
        rdap: rdapStatus,
        market,
      };
      return assessTikTok(inputObj);
    }
    const market: SelfInput['market'] =
      selfMarketValue === 'auto'
        ? { kind: 'auto' }
        : selfMarketValue === 'seller'
          ? { kind: 'seller' }
          : { kind: 'manual', country: selfMarketValue };
    const inputObj: SelfInput = {
      mode: 'self',
      report: rawReport,
      residential: residentialResult,
      dual: dualIsp,
      lists,
      pblCount,
      atMs,
      rdap: rdapStatus,
      market,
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
      },
    };
    return assessTikTok(inputObj);
  }, [
    isLookup,
    rawReport,
    residentialResult,
    dualIsp,
    lists,
    pblCount,
    atMs,
    rdapStatus,
    lookupMarketValue,
    selfMarketValue,
    egressData,
    webrtcData,
    dnsData,
    envData,
    split,
    fpSnapshot,
    fpState,
    scan.state.phase,
  ]);

  const selfScanRoundKey =
    !isLookup && rawReport
      ? `${scan.state.completedAt ?? scan.state.startedAt ?? rawReport.queriedAt}|${rawReport.ip}`
      : '';
  const lookupScanRoundKey = isLookup && rawReport ? `${round}|${rawReport.queriedAt}` : '';
  const scanRoundKey = isLookup ? lookupScanRoundKey : selfScanRoundKey;

  const promoEligible =
    !en &&
    mounted &&
    isAddressToolEligibleForPromo({
      mounted,
      toolId: id,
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
      ? `tk:lookup:${round}:${report.queriedAt}:${report.ip}`
      : `tk:self:${scan.state.startedAt ?? report.queriedAt}:${report.ip}`
    : null;

  const browserTz = !isLookup
    ? fpSnapshot?.locale.timezone ??
      envData?.timezoneAlignment?.browserTimezone ??
      null
    : null;
  const browserLang = !isLookup
    ? fpSnapshot?.locale.languages[0] ??
      envData?.languageAlignment?.primaryLanguage ??
      null
    : null;
  const browserSignals = !isLookup && fpSnapshot ? fpSnapshot.browserSignals : null;
  const tamperDetected = Boolean(!isLookup && fpSnapshot?.integrity.iframeTamperDetected);
  const tamperNotes = useMemo(() => {
    if (isLookup || !fpSnapshot) return [];
    return en
      ? fpSnapshot.integrity.tamperNotes.map(sanitizeTamperNoteEn)
      : fpSnapshot.integrity.tamperNotes;
  }, [isLookup, fpSnapshot, en]);

  const clockItem = envData?.items.find((item) => item.id === 'utc_offset');
  const fpDateOff = fpSnapshot?.locale.dateOffsetMinutes ?? null;
  const fpIntlOff = fpSnapshot?.locale.intlOffsetMinutes ?? null;
  const clockDeltaMinutes =
    !isLookup && fpDateOff !== null && fpIntlOff !== null
      ? Math.abs(fpDateOff - fpIntlOff)
      : null;
  const clockSevere =
    !isLookup && (clockItem?.status === 'severe' || (clockDeltaMinutes !== null && clockDeltaMinutes > 15));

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
    const country = cc ? (en ? countryCodeToEnName(cc) : countryCodeToZh(cc)) : null;
    const asnText = report.asn.asn ? `AS${report.asn.asn}` : null;
    const orgShort = formatCompactOrg(report.asn.org, en, hidden, 26);
    const full = [country, [asnText, orgShort].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    return full ? maskFreeText(full, hidden) : null;
  }, [report, en, hidden]);

  function handleMarketChange(nextVal: string) {
    if (isLookup) setLookupMarketValue(nextVal);
    else setSelfMarketValue(nextVal);
    const label =
      nextVal === 'auto'
        ? en ? 'Auto baseline updated' : '已切回自动跟随出口'
        : nextVal === 'seller'
          ? en ? 'Seller Center mode enabled' : '已切为跨境店后台对照'
          : nextVal === 'none'
            ? en ? 'Target market cleared' : '已清除目标市场'
            : en ? `Target set to ${nextVal}` : `已切为目标市场 ${nextVal}`;
    setMarketAnnouncement(label);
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

  function jumpToAnchor(anchor: Anchor) {
    if (anchor === 'tk-market' && isLookup) {
      marketSelectRef.current?.focus();
      return;
    }
    if (anchor === 'tk-market' || anchor === 'tk-route' || anchor === 'tk-locale-panel' || anchor === 'tk-reach') {
      setLocalOpen(true);
      window.requestAnimationFrame(() => scrollToElement(document.getElementById(anchor)));
      return;
    }
    if (anchor === 'tk-bill') {
      setBillOpen(true);
      window.requestAnimationFrame(() => scrollToElement(document.getElementById('tk-bill')));
      return;
    }
    setEvidenceOpen(true);
    window.requestAnimationFrame(() => scrollToElement(document.getElementById(anchor)));
  }

  async function handleCopyMarkdown() {
    if (!report || !residentialResult || checkingRdap) return;
    const activeCopyRound = copyRoundRef.current;
    const targetMarketLabel =
      activeMarketValue === 'auto'
        ? en ? `Auto (${assessment?.country.exit ?? 'Unknown'})` : `自动 (${assessment?.country.exit ?? '未知'})`
        : activeMarketValue === 'seller'
          ? en ? 'Seller Center' : '跨境后台'
          : activeMarketValue === 'none'
            ? ''
            : activeMarketValue;

    const md = buildRedactedMarkdownReceipt({
      report,
      en,
      isLookup,
      targetMarket: targetMarketLabel,
      residentialResult,
      dualIsp,
      enView,
      assessment,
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
      trackEvent('tool_action', { tool: id, action: 'copy_markdown' });
      window.setTimeout(() => {
        if (copyRoundRef.current === activeCopyRound) {
          setCopyState((prev) => (prev === 'md' ? 'none' : prev));
        }
      }, 2400);
    } catch {
      if (copyRoundRef.current === activeCopyRound) setCopyState('error');
    }
  }

  function handleAction(action: Action, anchor: Anchor | null) {
    if (action === 'copy') {
      void handleCopyMarkdown();
      return;
    }
    if (action === 'rdap') {
      if (rdapSupported && needsRdap) {
        void verifyRdap();
      } else {
        jumpToAnchor('tk-access');
      }
      return;
    }
    if (action === 'retest') {
      inspect(isLookup ? target : null, true);
      return;
    }
    if (action === 'selectMarket') {
      marketSelectRef.current?.focus();
      return;
    }
    if (action === 'other') {
      const container = document.getElementById('tk-symptom-triage');
      scrollToElement(container);
      const focusTarget =
        (container?.querySelector('button[aria-expanded="true"]') as HTMLElement | null) ??
        (container?.querySelector('button[aria-controls="tk-stop-list"]') as HTMLElement | null);
      focusTarget?.focus({ preventScroll: true });
      return;
    }
    if (anchor) jumpToAnchor(anchor);
  }

  async function handleCopyLink() {
    const activeCopyRound = copyRoundRef.current;
    const base = `https://ipqc.cc/${id}`;
    const url = isLookup && report && !hidden ? `${base}?ip=${encodeURIComponent(report.ip)}` : base;
    try {
      await navigator.clipboard.writeText(url);
      if (copyRoundRef.current !== activeCopyRound) return;
      setCopyState('link');
      trackEvent('tool_action', { tool: id, action: 'copy_link' });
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
  const autoOptionLabel = !mounted || !exitCc
    ? en ? 'Auto · Exit' : '自动 · 待定位'
    : en
      ? `Auto · ${exitCc}`
      : `自动 · ${countryCodeToZh(exitCc)}`;

  const copyLinkLabel =
    isLookup && report && !hidden
      ? en ? 'Copy link (includes IP)' : '复制含 IP 链接'
      : en ? 'Copy page link' : '复制页面链接';

  const statusLineNeeded =
    invalid ||
    copyState === 'error' ||
    Boolean(marketAnnouncement);

  const searchVisible = drawerOpen || isLookup || invalid;

  const statusTone: 'ok' | 'warn' | 'bad' | 'neutral' = !assessment
    ? 'neutral'
    : assessment.hard.length > 0
      ? 'bad'
      : assessment.reviews.length > 0 || assessment.status !== 'complete'
        ? 'warn'
        : 'ok';
  const statusText = !mounted
    ? en ? 'Preparing check…' : '正在准备检测…'
    : error
      ? en ? 'Self-check incomplete' : '本机检测未完成'
      : probesRunning
        ? en ? 'Checking your network and browser…' : '正在检测本机网络与浏览器…'
        : en ? 'Self-check complete' : '本机检测完成';

  const marketControl = (
    <label className={s.marketInline}>
      <span className={s.marketLabel}>{en ? 'Market' : '对照'}</span>
      <select
        id="tk-market-select"
        ref={marketSelectRef}
        className={s.marketSelect}
        aria-label={en ? 'Target market' : '目标市场'}
        value={activeMarketValue}
        onChange={(e) => handleMarketChange(e.target.value)}
      >
        {isLookup ? (
          <option value="none">{en ? 'No target' : '未指定市场'}</option>
        ) : (
          <>
            <option value="auto">{autoOptionLabel}</option>
            <option value="seller">{en ? 'Seller Center' : '跨境店后台'}</option>
          </>
        )}
        <optgroup label={en ? 'Featured' : '常用市场'}>
          {TARGET_MARKETS.map((m) => (
            <option key={m.code} value={m.code}>
              {en ? m.en : m.zh}
            </option>
          ))}
        </optgroup>
        {mounted && (
          <optgroup label={en ? 'Other regions' : '其他国家/地区'}>
            {EXTENDED_MARKET_CODES.map((code) => (
              <option key={code} value={code}>
                {en ? `${countryCodeToEnName(code)} (${code})` : `${countryCodeToZh(code)} (${code})`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );

  const primaryForDedupe = useMemo(() => {
    if (!assessment || !report || assessment.status === 'pending') return null;
    const v = formatVerdictAndPrimaryAction(assessment, report, en, rdapSupported, hidden, needsRdap);
    if (!v.primaryLabel) return null;
    const keys: { action: Action; anchor: Anchor | null }[] = [
      { action: v.primaryAction, anchor: v.primaryAnchor },
    ];
    if (v.secondaryAction) keys.push({ action: v.secondaryAction, anchor: v.secondaryAnchor ?? null });
    return keys;
  }, [assessment, report, en, rdapSupported, hidden, needsRdap]);

  return (
    <div
      className={`qc-scope ${s.root}`}
      data-nosnippet=""
      data-replay-block=""
    >
      {/* Block A: homepage-style toolbar — status + retest icon, collapsible search */}
      <div className={`qc-toolbar ${s.tkToolbar}`}>
        <div className={`qc-toolbar-status ${s.tkStatusLine}`}>
          {isLookup ? (
            <span className="qc-status">
              <button type="button" className="qc-back" onClick={() => inspect(null)}>
                {en ? '← Check my IP' : '← 回到检测本机'}
              </button>
              <span role="status" className={s.lookupText}>
                {en ? 'Lookup mode: local probes off' : '指定 IP 验货 · 不含本机探针'}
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
            aria-label={en ? 'Retest' : '重新检测'}
            title={en ? 'Retest' : '重新检测'}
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
              aria-controls="tk-ip-form"
              onClick={() => {
                setDrawerOpen(true);
                shouldFocusInputRef.current = true;
              }}
            >
              <Search size={14} aria-hidden className={s.searchIcon} />
              <span>{en ? 'Check another IP (order audit)' : '查其他 IP（验货）'}</span>
            </button>
          ) : (
            <form
              id="tk-ip-form"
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
                aria-label={en ? 'Public IPv4 or IPv6 address' : '要核验的公网 IP'}
                aria-invalid={invalid}
                aria-describedby={invalid ? 'tk-ip-error' : undefined}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setInvalid(false);
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder={en ? 'Paste a public IPv4 or IPv6' : '粘贴要验货的公网 IP'}
                maxLength={96}
              />
              <button type="submit" className={`qc-btn ${s.queryBtn}`}>
                {en ? 'Check' : '查询'}
              </button>
            </form>
          )}
        </div>
      </div>

      {statusLineNeeded && (
        <div className={s.statusRow}>
          {marketAnnouncement && (
            <span role="status" aria-live="polite" className={s.srOnly}>
              {marketAnnouncement}
            </span>
          )}
          {invalid && (
            <span id="tk-ip-error" role="alert" className="qc-bad">
              {en
                ? 'Enter a public IP only. URLs, usernames, and private ranges are rejected.'
                : '请仅输入公网 IP，不接受链接、用户名或内网地址。'}
            </span>
          )}
          {copyState === 'error' && (
            <span role="alert" className="qc-bad">
              {en ? 'Clipboard copy failed.' : '复制失败，请检查浏览器剪贴板权限。'}
            </span>
          )}
        </div>
      )}

      {/* Block B: TikTok Scenario Identity Card */}
      <TikTokIdentity
        en={en}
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
        tiktokEp={tiktokEp}
        probesRunning={probesRunning}
        notice={
          report?.dataFreshness.degraded ? (
            <p className="qc-inline-warn">
              {en
                ? 'Some online sources were unavailable; missing checks are not treated as clean.'
                : '部分在线来源暂不可用，缺失项不视为通过。'}{' '}
              <button
                type="button"
                className="qc-mini"
                onClick={() => inspect(isLookup ? target : null, true)}
              >
                {en ? 'Retry' : '重试'}
              </button>
            </p>
          ) : null
        }
        marketSlot={mounted ? marketControl : null}
        phoneSlot={
          showPhoneCheck ? (
            <TikTokPhoneCheck
              en={en}
              url={canonicalUrl}
              onOpen={() => trackEvent('tool_action', { tool: id, action: 'phone_qr_open' })}
            />
          ) : null
        }
        onToggleMask={handleToggleHidden}
        onCopyReport={() => void handleCopyMarkdown()}
        onCompareScores={() => jumpToAnchor('tk-bill')}
        onRetry={() => inspect(isLookup ? target : null, true)}
        onPrimaryAction={handleAction}
        onJumpAnchor={jumpToAnchor}
      />

      {/* Block N: Actionable Next Checks / Pause IP Changes */}
      {assessment && (
        <TikTokNextSteps
          en={en}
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
          onSelectSeller={() => handleMarketChange('seller')}
        />
      )}

      {/* Chinese-only contextual Red-Nose promo (strictly raw report & purity score + tiktokAssessment) */}
      {!en && (
        <IpsteadyPromo
          page="tiktok_ip_check"
          ready={promoEligible}
          scanRoundKey={scanRoundKey}
          mode={isLookup ? 'lookup' : 'self'}
          score={rawReport?.score.value ?? null}
          report={rawReport}
          residentialResult={residentialResult}
          tiktokAssessment={assessment}
          restoredFromCache={!isLookup && scan.restoredFromCache}
          placement="after_result"
        />
      )}

      {/* Block CD (Self only, merged collapsible) & Block E (Residential evidence + Dual Ledger) */}
      <TikTokEvidence
        en={en}
        mounted={mounted}
        isLookup={isLookup}
        probesRunning={probesRunning}
        report={report}
        zhView={zhView}
        enView={enView}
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
        tiktokEp={tiktokEp}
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

      {/* Compact report footer line */}
      {mounted && report && (
        <div className={s.footerRow}>
          <span>
            {new Date(report.queriedAt).toLocaleString(en ? 'en-US' : 'zh-CN')} ·{' '}
            {report.cacheStatus === 'hit'
              ? en ? 'cached' : '含缓存'
              : en ? 'live lookup' : '实时查询'}
          </span>
          {!showPhoneCheck && (
            <span className={s.footerActs}>
              <button
                type="button"
                className={s.footerLink}
                onClick={() => void handleCopyLink()}
              >
                {copyState === 'link'
                  ? en ? 'Link copied ✓' : '链接已复制 ✓'
                  : copyLinkLabel}
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
