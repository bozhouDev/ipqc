'use client';

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import s from '@/components/fingerprint/fingerprint.module.css';
import {
  countReadableSignals,
  decodeVsHash,
  encodeVsHash,
  renderPosterToCanvas,
  type VsComparePayload,
} from '@/components/fingerprint/poster-renderer';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import { getDirectBlacklistHitCount, isExternalAbuseOnly } from '@/lib/purity/blacklist-fact';
import {
  buildEnglishEvidenceList,
  buildEnglishMarkdown,
  buildEnglishPosterData,
  buildEnglishVsPayload,
  extractThirdPartyDevFontsEn,
  formatBatterySummaryEn,
  formatClockDateEn,
  formatDeviceModelEn,
  formatEntropyContributorEn,
  formatExitClockPlaceEn,
  formatExitPlaceEn,
  formatGpuTierEn,
  formatGradeLabelEn,
  formatIanaCityEn,
  formatLiveTelemetryEn,
  formatPanelLabelEn,
  formatPrimaryLangEn,
  formatProtectionLabelEn,
  formatVerdictEn,
  getLiveDnsblCoverage,
} from '@/lib/en/fingerprint-en';
import { countryCodeToEnName, formatIpTypeEn } from '@/lib/en/formatters';
import {
  buildFingerprintDossier,
  clearStorageTraces,
  collectLocalFingerprintSnapshot,
  inspectStorageTraces,
  type DossierEvidenceItem,
  type FingerprintDossier,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import {
  subscribeLiveTelemetry,
  type LiveTelemetrySnapshot,
} from '@/lib/probes/live-telemetry';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { tierIndexOfGrade } from '@/lib/purity/gauge';

type AnchorKind = 'fact' | 'warn' | 'bad' | 'ok' | 'tier';

interface InlineSegment {
  text: string;
  proofId?: string;
  kind?: AnchorKind;
  keep?: boolean;
  code?: boolean;
  num?: boolean;
}

interface ChapterBlock {
  index: string;
  title: string;
  indexTone?: 'warn' | 'bad';
  segments: InlineSegment[];
  showClockTray?: boolean;
}

interface RailCheckRow {
  id: string;
  proofId: string;
  label: string;
  note: string;
  tone: 'ok' | 'warn' | 'bad' | 'neu';
  isAlert: boolean;
}

const TICK_HEIGHTS = [
  7, 11, 6, 9, 13, 7, 8, 12, 6, 9, 13, 8, 10, 6, 12, 8, 7, 11, 8, 13, 8, 10, 7, 12, 9, 6, 11, 8,
  13, 7, 9, 8, 14, 14, 9, 7, 12, 8, 11, 8, 9, 12,
] as const;

const TIER_STYLES_LIGHT: ReadonlyArray<{ ink: string; bg: string }> = [
  { ink: '#B83232', bg: 'rgba(184, 50, 50, 0.085)' },
  { ink: '#B04A1A', bg: 'rgba(176, 74, 26, 0.085)' },
  { ink: '#9A5218', bg: 'rgba(154, 82, 24, 0.085)' },
  { ink: '#1F5F7A', bg: 'rgba(31, 95, 122, 0.085)' },
  { ink: '#18646B', bg: 'rgba(24, 100, 107, 0.085)' },
  { ink: '#1B6B50', bg: 'rgba(27, 107, 80, 0.085)' },
];

const TIER_STYLES_DARK: ReadonlyArray<{ ink: string; bg: string }> = [
  { ink: '#E87979', bg: 'rgba(232, 121, 121, 0.13)' },
  { ink: '#E39562', bg: 'rgba(227, 149, 98, 0.13)' },
  { ink: '#DEA05A', bg: 'rgba(222, 160, 90, 0.13)' },
  { ink: '#76B6D1', bg: 'rgba(118, 182, 209, 0.13)' },
  { ink: '#68B0B5', bg: 'rgba(104, 176, 181, 0.13)' },
  { ink: '#5EB58F', bg: 'rgba(94, 181, 143, 0.13)' },
];

const SSR_LIVE_TELEMETRY_SNAPSHOT: LiveTelemetrySnapshot = {
  viewportWidth: 0,
  viewportHeight: 0,
  viewportLabel: '—',
  aspectRatio: 16 / 9,
  systemColorScheme: 'unknown',
  systemColorSchemeLabel: '—',
  batteryStatus: 'blocked',
  batteryCharging: null,
  batteryLevel: null,
  batteryLabel: 'Reading…',
  isVisible: true,
  tabSwitchCount: 0,
  lastAwaySeconds: null,
  visibilityLabel: 'Active tab',
  lastChangedField: null,
  lastEventNote: null,
  eventCount: 0,
  updatedAt: 0,
};

function readDocTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ||
    document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';
}

export function buildEnglishChapters(
  dossier: FingerprintDossier,
  local: LocalFingerprintSnapshot | null,
  scan: ReturnType<typeof useIpqcScan>['state'],
): ChapterBlock[] {
  if (!local) {
    return [
      {
        index: '01',
        title: 'You & Your Machine Right Now',
        segments: [
          {
            text: 'Reading device traits, physical display metrics, and OS preferences strictly in local memory — zero bytes uploaded…',
          },
        ],
      },
      {
        index: '02',
        title: 'Browser Habits & Persistent Clues',
        segments: [
          {
            text: 'Checking installed fonts, rendering stability, and estimating local fingerprint entropy…',
          },
        ],
      },
      {
        index: '03',
        title: 'Where Websites Place You',
        segments: [
          {
            text: 'Comparing your browser timezone and language preferences against your public exit clock…',
          },
        ],
      },
      {
        index: '04',
        title: 'What Risk Systems See About Your Exit IP',
        segments: [
          {
            text: 'Summarizing 15+ public IP purity sources, blacklists, WebRTC, and authoritative DNS checks…',
          },
        ],
      },
    ];
  }

  // ---- 01 You & Your Machine Right Now ----
  const c1: InlineSegment[] = [];
  const isHandheld =
    local.deviceModel.category === 'mobile' || local.deviceModel.category === 'tablet';
  const modelEn = formatDeviceModelEn(local);

  if (local.locale.localTimeShort && local.locale.localTimeShort !== '—') {
    c1.push(
      { text: 'You opened this page at ' },
      { text: local.locale.localTimeShort, num: true },
      { text: ' local time. ' },
    );
  }
  c1.push(
    { text: isHandheld ? 'You are most likely holding a ' : 'You appear to be on a ' },
    { text: modelEn, proofId: 'os', kind: 'fact', code: /\d/.test(modelEn) },
  );

  if (local.refreshRateHz) {
    c1.push({ text: ' running near ' }, { text: `${local.refreshRateHz} Hz`, num: true });
  }

  const panelEn = formatPanelLabelEn(local);
  if (local.screen.isExtended === true) {
    const extLabel = panelEn ? `${panelEn} · multi-monitor` : 'multiple monitors';
    c1.push({ text: ' with ' }, { text: extLabel, proofId: 'screen', kind: 'fact' });
  } else if (panelEn) {
    c1.push({ text: ' on a ' }, { text: panelEn, proofId: 'screen', kind: 'fact' });
  } else if (local.screen.physicalWidth > 0 && local.screen.physicalHeight > 0) {
    c1.push(
      { text: ' at ' },
      {
        text: `${local.screen.physicalWidth}×${local.screen.physicalHeight}`,
        proofId: 'screen',
        kind: 'fact',
        keep: true,
        code: true,
      },
    );
  }

  if (local.gpu.isVirtualOrSoftware) {
    c1.push(
      { text: ', backed by a ' },
      { text: formatGpuTierEn(local), proofId: 'gpu', kind: 'warn' },
    );
  }

  if (local.battery.status === 'supported') {
    c1.push(
      { text: ' — currently ' },
      { text: formatBatterySummaryEn(local), proofId: 'battery', kind: 'fact', keep: true },
    );
  } else {
    c1.push(
      { text: ' — with the ' },
      { text: 'Battery API blocked', proofId: 'battery', kind: 'ok', keep: true },
    );
  }

  if (local.display.colorScheme === 'dark' || local.display.colorScheme === 'light') {
    c1.push(
      { text: ' and ' },
      {
        text: local.display.colorScheme === 'dark' ? 'dark mode' : 'light mode',
        proofId: 'scheme',
        kind: 'fact',
        keep: true,
      },
      { text: ' active' },
    );
  }
  c1.push({ text: '.' });

  // ---- 02 Browser Habits & Persistent Clues ----
  const c2: InlineSegment[] = [];
  const devFonts = extractThirdPartyDevFontsEn(local);
  const designFonts = local.fonts.designFonts;
  let startedHabits = false;

  if (local.adblockDetected === true) {
    c2.push(
      { text: 'You are running an ' },
      { text: 'ad blocker', proofId: 'adblock_ext', kind: 'fact', keep: true },
    );
    startedHabits = true;
  }

  if (devFonts.length > 0) {
    c2.push({
      text: startedHabits
        ? ', and your system has coding fonts like '
        : 'Your system has coding fonts like ',
    });
    c2.push({ text: devFonts[0], proofId: 'fonts', kind: 'fact', code: true });
    if (devFonts.length >= 2) {
      c2.push({ text: ' and ' }, { text: devFonts[1], proofId: 'fonts', kind: 'fact', code: true });
    }
    startedHabits = true;
  } else if (designFonts.length > 0) {
    c2.push({
      text: startedHabits
        ? ', alongside design fonts like '
        : 'Your installed font list includes ',
    });
    c2.push({ text: designFonts[0], proofId: 'fonts', kind: 'fact' });
    if (designFonts.length >= 2) {
      c2.push({ text: ' and ' }, { text: designFonts[1], proofId: 'fonts', kind: 'fact' });
    }
    startedHabits = true;
  }

  if (local.extensions.detectedNames.length > 0) {
    c2.push({
      text: startedHabits
        ? ', while this page can also see '
        : 'This page can directly see ',
    });
    c2.push({
      text: local.extensions.detectedNames[0],
      proofId: 'adblock_ext',
      kind: 'fact',
    });
    if (local.extensions.detectedNames.length >= 2) {
      c2.push(
        { text: ' and ' },
        { text: local.extensions.detectedNames[1], proofId: 'adblock_ext', kind: 'fact' },
      );
    }
    startedHabits = true;
  }

  if (startedHabits) c2.push({ text: '. ' });

  if (local.entropy.isProtected) {
    c2.push(
      { text: 'Your browser enables ' },
      {
        text: formatProtectionLabelEn(local.entropy.protectionKind),
        proofId: 'entropy',
        kind: 'ok',
      },
      { text: ', zeroing out render entropy and leaving an estimated ' },
      {
        text: `${local.entropy.entropyBits.toFixed(1)} bits`,
        proofId: 'entropy',
        kind: 'fact',
        keep: true,
        code: true,
      },
      { text: ' locally.' },
    );
  } else {
    const topIds = local.entropy.topContributors.slice(0, 2);
    c2.push(
      { text: 'Repeated renders came back byte-identical with ' },
      { text: 'no randomization detected', proofId: 'entropy', kind: 'warn' },
      { text: ' — even after clearing cookies or opening a private window, ' },
    );
    if (topIds.length >= 2) {
      c2.push(
        { text: formatEntropyContributorEn(topIds[0].id), proofId: 'fpid_hwid', kind: 'fact' },
        { text: ' and ' },
        { text: formatEntropyContributorEn(topIds[1].id), proofId: 'fpid_hwid', kind: 'fact' },
      );
    } else {
      c2.push({
        text: topIds[0] ? formatEntropyContributorEn(topIds[0].id) : 'GPU rendering and fonts',
        proofId: 'fpid_hwid',
        kind: 'fact',
      });
    }
    c2.push(
      { text: ' can still link this machine (local hardware code ' },
      { text: local.hwid, proofId: 'fpid_hwid', kind: 'fact', keep: true, code: true },
      { text: ').' },
    );
  }

  // ---- 03 Where Websites Place You ----
  const c3: InlineSegment[] = [];
  const dc = dossier.dualClock;
  const langLabel = formatPrimaryLangEn(local);
  const browserCity = formatIanaCityEn(dc.browserClock?.timeZone ?? local.locale.timezone, 'Local');
  const exitPlace = formatExitPlaceEn(dossier, scan.ipReport);
  const hasClockDiff =
    dc.status === 'cross-day-ahead' ||
    dc.status === 'cross-day-behind' ||
    dc.status === 'same-day-diff';

  if (dc.status === 'pending' && dossier.networkLoading) {
    c3.push(
      { text: 'Your browser clock runs on ' },
      { text: `${browserCity} time`, proofId: 'zone', kind: 'fact', keep: true },
      { text: ' with primary language set to ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '; checking your exit region clock…' },
    );
  } else if (hasClockDiff && exitPlace) {
    const dayPhrase =
      dc.status === 'cross-day-ahead'
        ? ' where it is still yesterday, yet your browser runs on '
        : dc.status === 'cross-day-behind'
          ? ' where it is already tomorrow, while your browser stays on '
          : ', whereas your browser runs on ';
    c3.push(
      { text: 'Your public exit lands in ' },
      { text: exitPlace, proofId: 'ip', kind: 'warn' },
      { text: dayPhrase },
      { text: `${browserCity} time`, proofId: 'zone', kind: 'warn', keep: true },
      { text: '; your preferred language is ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '.' },
    );
  } else if (dc.status === 'same-zone' && exitPlace) {
    c3.push(
      { text: 'Your public exit lands in ' },
      { text: exitPlace, proofId: 'ip', kind: 'fact' },
      { text: '. Comparing exit and browser clocks at the same UTC instant shows ' },
      { text: 'the exact same minute', proofId: 'offset', kind: 'ok', keep: true },
      { text: ', with language set to ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '.' },
    );
  } else {
    c3.push(
      { text: 'Your browser runs on ' },
      { text: `${browserCity} time`, proofId: 'zone', kind: 'fact', keep: true },
      { text: ' with primary language set to ' },
      { text: langLabel, proofId: 'lang', kind: 'fact', keep: true },
      { text: '.' },
    );
  }

  // ---- 04 What Risk Systems See About Your Exit IP ----
  const c4: InlineSegment[] = [];
  const ipReport = scan.ipReport;
  if (!ipReport && dossier.networkLoading) {
    c4.push(
      { text: 'Cross-checking ' },
      { text: '15+', num: true },
      { text: ' public data sources for IP purity, blacklists, WebRTC, and authoritative DNS…' },
    );
  } else if (!ipReport) {
    c4.push({
      text: 'Network IP purity report was not returned yet — everything above is computed locally in your browser. Click Re-scan to retry network checks.',
    });
  } else {
    const countryEn = countryCodeToEnName(ipReport.geo.primary.countryCode);
    const typeEn = formatIpTypeEn(ipReport.ipType, ipReport.ipTypeLabel);
    const roleLabel =
      countryEn && countryEn !== 'Unknown' ? `${countryEn} · ${typeEn}` : typeEn;
    const gradeEn = formatGradeLabelEn(ipReport, false);
    const scorePart =
      ipReport.score.value !== null ? `${ipReport.score.value}/100 · ${gradeEn}` : gradeEn;

    c4.push(
      { text: 'Across ' },
      { text: '15+', num: true },
      { text: ' public data sources, your exit classifies as ' },
      { text: roleLabel, proofId: 'ip_purity', kind: 'fact' },
      { text: ' (IP purity ' },
      { text: scorePart, proofId: 'ip_purity', kind: 'tier', keep: true },
      { text: '). ' },
    );

    const nativeOk = ipReport.nativeCheck.status === 'native';
    c4.push(
      {
        text: nativeOk
          ? 'RIR registration matches geolocation'
          : ipReport.nativeCheck.status === 'broadcast'
            ? 'Broadcast / cross-region announced IP'
            : 'RIR match inconclusive',
        proofId: 'ip_purity',
        kind: nativeOk ? 'ok' : 'fact',
      },
      { text: ', ' },
    );

    const blHits = getDirectBlacklistHitCount(ipReport);
    const extAbuseOnly = isExternalAbuseOnly(ipReport);
    const { answered: dnsblAnswered, failed: dnsblFailed } = getLiveDnsblCoverage(ipReport);
    if (blHits > 0) {
      c4.push(
        {
          text: `${blHits} blacklist categor${blHits > 1 ? 'ies' : 'y'} hit`,
          proofId: 'ip_purity',
          kind: 'bad',
          keep: true,
        },
        { text: ', and ' },
      );
    } else if (extAbuseOnly) {
      const extText =
        dnsblAnswered === 0
          ? 'external abuse flag (live blacklist checks unanswered)'
          : dnsblFailed > 0
            ? `external abuse flag (0 listed across ${dnsblAnswered} replied, ${dnsblFailed} failed)`
            : `external abuse flag (0 listed across ${dnsblAnswered} replied)`;
      c4.push(
        {
          text: extText,
          proofId: 'ip_purity',
          kind: 'warn',
          keep: true,
        },
        { text: ', while ' },
      );
    } else if (dnsblAnswered === 0) {
      c4.push(
        {
          text: 'live blacklist checks unanswered',
          proofId: 'ip_purity',
          kind: 'fact',
          keep: true,
        },
        { text: ', while ' },
      );
    } else if (dnsblFailed > 0) {
      c4.push(
        { text: 'blacklists show ' },
        {
          text: `0 listed across ${dnsblAnswered} replied (${dnsblFailed} failed)`,
          proofId: 'ip_purity',
          kind: 'fact',
          keep: true,
        },
        { text: ', while ' },
      );
    } else {
      c4.push(
        {
          text: `0 of ${dnsblAnswered} blacklists`,
          proofId: 'ip_purity',
          kind: 'ok',
          keep: true,
        },
        { text: ' listed, while ' },
      );
    }

    const rtcCrit = scan.webrtc?.status === 'critical';
    const dnsLeak = Boolean(scan.dns?.data?.hasLeak === true);
    const rtcClean = scan.webrtc?.status === 'ok';
    const dnsClean = scan.dns?.status === 'ok' && !dnsLeak;
    if (rtcCrit) {
      c4.push(
        { text: 'WebRTC STUN', proofId: 'webrtc', kind: 'bad', keep: true },
        { text: ' exposed an extra same-family public IP.' },
      );
    } else if (dnsLeak) {
      c4.push(
        { text: 'DNS resolver', proofId: 'dns', kind: 'warn', keep: true },
        { text: ' appeared in a different region from your exit IP.' },
      );
    } else if (rtcClean && dnsClean) {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'ok', keep: true, code: true },
        { text: ' and ' },
        { text: 'authoritative DNS', proofId: 'dns', kind: 'ok', keep: true },
        { text: ' show no cross-border leaks.' },
      );
    } else if (dossier.networkLoading) {
      c4.push({ text: 'WebRTC and authoritative DNS probes are finishing up.' });
    } else if (rtcClean) {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'ok', keep: true, code: true },
        { text: ' shows no leak, and ' },
        { text: 'DNS resolver', proofId: 'dns', kind: 'fact', keep: true },
        { text: ' evidence is available below.' },
      );
    } else {
      c4.push(
        { text: 'WebRTC', proofId: 'webrtc', kind: 'fact', keep: true, code: true },
        { text: ' and ' },
        { text: 'DNS', proofId: 'dns', kind: 'fact', keep: true, code: true },
        { text: ' show no confirmed leak (some probes returned no public echo; inspect below).' },
      );
    }
  }

  return [
    { index: '01', title: 'You & Your Machine Right Now', segments: c1 },
    { index: '02', title: 'Browser Habits & Persistent Clues', segments: c2 },
    {
      index: '03',
      title: 'Where Websites Place You',
      indexTone: hasClockDiff ? 'warn' : undefined,
      segments: c3,
      showClockTray: true,
    },
    {
      index: '04',
      title: 'What Risk Systems See About Your Exit IP',
      indexTone: dossier.verdictCode === 'cross_border_leak' ? 'bad' : undefined,
      segments: c4,
    },
  ];
}

function buildEnglishRailChecks(
  dossier: FingerprintDossier,
  local: LocalFingerprintSnapshot | null,
  scan: ReturnType<typeof useIpqcScan>['state'],
): RailCheckRow[] {
  const dc = dossier.dualClock;
  const clockDiff =
    dc.status === 'cross-day-ahead' ||
    dc.status === 'cross-day-behind' ||
    dc.status === 'same-day-diff';

  const langAligned = dossier.languageAlignment?.status === 'aligned';
  const langMismatch = dossier.languageAlignment?.status === 'mismatch';
  const primaryLangShort = local
    ? (local.locale.languages[0] || local.locale.intlLocale || 'n/a').slice(0, 7)
    : 'Reading…';

  const rtcStatus = scan.webrtc?.status;
  const dnsLeak = Boolean(scan.dns?.data?.hasLeak === true);
  const splitDetected = Boolean(scan.egress?.data?.splitRoutingDetected);
  const hasTamper = Boolean(
    local &&
      (local.integrity.iframeTamperDetected ||
        local.browserSignals.platformConsistency === 'mismatch' ||
        !local.locale.clockInternalConsistent ||
        local.browserSignals.webdriver ||
        local.browserSignals.headlessHints.length > 0),
  );

  return [
    {
      id: 'clock',
      proofId: 'offset',
      label: 'Timezone vs. Exit',
      note:
        dc.status === 'pending'
          ? 'Checking…'
          : clockDiff
            ? `${dc.bridgeLabel.replace(/^[+-]/, '')} diff`
            : dc.status === 'same-zone'
              ? 'Synced'
              : 'Local only',
      tone: clockDiff ? 'warn' : dc.status === 'same-zone' ? 'ok' : 'neu',
      isAlert: clockDiff,
    },
    {
      id: 'lang',
      proofId: 'lang',
      label: 'Language Pref',
      note: !local
        ? 'Reading…'
        : langMismatch
          ? `${primaryLangShort} · Diff`
          : langAligned
            ? `${primaryLangShort} · Match`
            : primaryLangShort,
      tone: langAligned ? 'ok' : 'neu',
      isAlert: langMismatch,
    },
    {
      id: 'rtc',
      proofId: 'webrtc',
      label: 'WebRTC Leak',
      note: !scan.webrtc
        ? dossier.networkLoading
          ? 'Checking…'
          : 'Unavailable'
        : rtcStatus === 'critical'
          ? 'Leak found'
          : rtcStatus === 'ok'
            ? 'No leak'
            : 'Info',
      tone: rtcStatus === 'critical' ? 'bad' : rtcStatus === 'ok' ? 'ok' : 'neu',
      isAlert: rtcStatus === 'critical',
    },
    {
      id: 'dns',
      proofId: 'dns',
      label: 'DNS Resolver',
      note: !scan.dns
        ? dossier.networkLoading
          ? 'Checking…'
          : 'Unavailable'
        : dnsLeak
          ? 'Region diff'
          : scan.dns.status === 'ok'
            ? 'Clean'
            : 'Info',
      tone: dnsLeak ? 'warn' : scan.dns?.status === 'ok' ? 'ok' : 'neu',
      isAlert: dnsLeak,
    },
    {
      id: 'route',
      proofId: 'egress_v6',
      label: 'Routing & IPv6',
      note: dossier.ipv6Eui64.hasEui64Mac
        ? 'EUI-64 MAC'
        : !scan.egress?.data
          ? dossier.networkLoading
            ? 'Checking…'
            : 'Standard'
          : splitDetected
            ? 'Split route'
            : 'Single exit',
      tone: dossier.ipv6Eui64.hasEui64Mac ? 'warn' : 'neu',
      isAlert: dossier.ipv6Eui64.hasEui64Mac,
    },
    {
      id: 'consistency',
      proofId: 'integrity',
      label: 'Tamper Consistency',
      note: !local ? 'Reading…' : hasTamper ? 'Mismatch' : 'Clean',
      tone: !local ? 'neu' : hasTamper ? 'warn' : 'ok',
      isAlert: hasTamper,
    },
    {
      id: 'shield',
      proofId: 'entropy',
      label: 'Fingerprint Shield',
      note: !local
        ? 'Reading…'
        : local.entropy.isProtected
          ? 'Randomized'
          : 'Not detected',
      tone: local?.entropy.isProtected ? 'ok' : 'neu',
      isAlert: false,
    },
  ];
}

export function EnFingerprintWorkbench() {
  const { showToast } = useUi();
  const scan = useIpqcScan({
    scanOptions: { skipAi: true, egressProfile: 'home' },
  });

  const [local, setLocal] = useState<LocalFingerprintSnapshot | null>(null);
  const [live, setLive] = useState<LiveTelemetrySnapshot>(SSR_LIVE_TELEMETRY_SNAPSHOT);
  const [docTheme, setDocTheme] = useState<'light' | 'dark'>('light');
  const [viewMode, setViewMode] = useState<'report' | 'share'>('report');
  const [railTab, setRailTab] = useState<'all' | 'diff'>('all');
  const [evidenceFilter, setEvidenceFilter] = useState<'all' | 'diff' | 'missing'>('all');
  const [openProofId, setOpenProofId] = useState<string | null>(null);
  const [flashProofId, setFlashProofId] = useState<string | null>(null);
  const [hideDeviceDetails, setHideDeviceDetails] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);

  const [incomingVs, setIncomingVs] = useState<VsComparePayload | null>(null);
  const [vsModalOpen, setVsModalOpen] = useState(false);
  const [vsInput, setVsInput] = useState('');
  const [vsParsed, setVsParsed] = useState<VsComparePayload | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastOriginRef = useRef<HTMLElement | null>(null);
  const loggedCompleteRef = useRef(false);

  const runLocalProbe = useCallback(async () => {
    const snap = await collectLocalFingerprintSnapshot();
    setLocal(snap);
    if (!loggedCompleteRef.current) {
      loggedCompleteRef.current = true;
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'scan_complete' });
    }
  }, []);

  useEffect(() => {
    void runLocalProbe();
    const unsub = subscribeLiveTelemetry((next) => setLive(next));
    setDocTheme(readDocTheme());

    const observer = new MutationObserver(() => {
      setDocTheme(readDocTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    const checkHash = () => {
      const parsed = decodeVsHash(window.location.hash);
      if (parsed) setIncomingVs(parsed);
    };
    checkHash();
    window.addEventListener('hashchange', checkHash);

    return () => {
      unsub();
      observer.disconnect();
      window.removeEventListener('hashchange', checkHash);
    };
  }, [runLocalProbe]);

  const dossier = useMemo(
    () =>
      buildFingerprintDossier(local, {
        ipReport: scan.state.ipReport,
        webrtc: scan.state.webrtc,
        dns: scan.state.dns,
        egress: scan.state.egress,
        networkLoading:
          scan.state.phase === 'initializing' || scan.state.phase === 'probing',
      }),
    [local, scan.state],
  );

  const evidenceList = useMemo(
    () => buildEnglishEvidenceList(dossier, local, scan.state),
    [dossier, local, scan.state],
  );

  const evidenceMap = useMemo(() => {
    const map = new Map<string, DossierEvidenceItem>();
    for (const item of evidenceList) map.set(item.id, item);
    return map;
  }, [evidenceList]);

  const chapters = useMemo(
    () => buildEnglishChapters(dossier, local, scan.state),
    [dossier, local, scan.state],
  );

  const railChecks = useMemo(
    () => buildEnglishRailChecks(dossier, local, scan.state),
    [dossier, local, scan.state],
  );

  const visibleChecks = useMemo(
    () => (railTab === 'diff' ? railChecks.filter((r) => r.isAlert) : railChecks),
    [railChecks, railTab],
  );

  const visibleEvidence = useMemo(() => {
    if (evidenceFilter === 'diff') return evidenceList.filter((e) => e.needsAttention);
    if (evidenceFilter === 'missing') return evidenceList.filter((e) => e.isMissing);
    return evidenceList;
  }, [evidenceList, evidenceFilter]);

  const readableCount = useMemo(() => countReadableSignals(dossier), [dossier]);

  const activeTierIndex = useMemo(() => {
    const g = dossier.meta.ipGrade;
    return g && g !== 'none' ? tierIndexOfGrade(g) : null;
  }, [dossier.meta.ipGrade]);

  const sheetTierVars = useMemo((): CSSProperties => {
    const palette = docTheme === 'dark' ? TIER_STYLES_DARK : TIER_STYLES_LIGHT;
    if (activeTierIndex !== null && palette[activeTierIndex]) {
      return {
        ['--fp-tier-ink' as string]: palette[activeTierIndex].ink,
        ['--fp-tier-bg' as string]: palette[activeTierIndex].bg,
      };
    }
    return {};
  }, [activeTierIndex, docTheme]);

  const posterData = useMemo(
    () => buildEnglishPosterData(dossier, { hideDeviceDetails }),
    [dossier, hideDeviceDetails],
  );

  useEffect(() => {
    if (viewMode !== 'share' || !canvasRef.current) return;
    renderPosterToCanvas(canvasRef.current, posterData, {
      theme: docTheme,
      hideDeviceDetails,
      locale: 'en',
    });
  }, [viewMode, posterData, docTheme, hideDeviceDetails]);

  const handleProofJump = useCallback(
    (proofId: string, origin?: HTMLElement | null) => {
      if (origin) lastOriginRef.current = origin;
      const target = evidenceMap.get(proofId);
      if (!target) return;

      if (evidenceFilter === 'diff' && !target.needsAttention) setEvidenceFilter('all');
      if (evidenceFilter === 'missing' && !target.isMissing) setEvidenceFilter('all');

      setOpenProofId(proofId);
      setFlashProofId(null);
      requestAnimationFrame(() => {
        setFlashProofId(proofId);
        const el = document.getElementById(`proof-${proofId}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'proof_click' });
    },
    [evidenceFilter, evidenceMap],
  );

  const handleReturnToStory = useCallback(() => {
    if (lastOriginRef.current && lastOriginRef.current.isConnected) {
      lastOriginRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      lastOriginRef.current.focus({ preventScroll: true });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleRescan = useCallback(async () => {
    setRescanning(true);
    trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'rescan' });
    try {
      await Promise.all([runLocalProbe(), scan.rescan({ refresh: true })]);
      showToast('Completed fresh local & network scan', 'success');
    } finally {
      setRescanning(false);
    }
  }, [runLocalProbe, scan, showToast]);

  const handleWriteStorageDemo = useCallback(async () => {
    setStorageBusy(true);
    try {
      const updated = await inspectStorageTraces({ seedIfMissing: true });
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('Wrote random demo token across 4 local channels (0 uploaded)', 'info');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleSimulatePartialClear = useCallback(async () => {
    setStorageBusy(true);
    try {
      try {
        window.localStorage.removeItem('ipqc_fp_trace_v1');
      } catch {
        // ignore
      }
      const updated = await inspectStorageTraces({ seedIfMissing: true });
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('Cleared only localStorage — token repopulated from remaining channels', 'info');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleClearAllStorage = useCallback(async () => {
    setStorageBusy(true);
    try {
      const updated = await clearStorageTraces();
      setLocal((prev) => (prev ? { ...prev, storageTraces: updated } : prev));
      showToast('Wiped all 4 local demo storage channels', 'success');
    } finally {
      setStorageBusy(false);
    }
  }, [showToast]);

  const handleCopyMarkdown = useCallback(async () => {
    const md = buildEnglishMarkdown(dossier, { hideDeviceDetails });
    try {
      await navigator.clipboard.writeText(md);
      showToast('Copied redacted Markdown summary', 'success');
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'copy_md' });
    } catch {
      showToast('Clipboard access blocked — please copy manually', 'info');
    }
  }, [dossier, hideDeviceDetails, showToast]);

  const getVsUrl = useCallback(() => {
    const hash = encodeVsHash(buildEnglishVsPayload(dossier));
    if (typeof window === 'undefined') {
      return `https://ipqc.cc/en/browser-fingerprint-test${hash}`;
    }
    return `${window.location.origin}${window.location.pathname}${hash}`;
  }, [dossier]);

  const handleOpenVsModal = useCallback(() => {
    const url = getVsUrl();
    setVsInput(url);
    setVsParsed(incomingVs);
    setVsModalOpen(true);
    trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'vs_open' });
  }, [getVsUrl, incomingVs]);

  const handleCopyVsLink = useCallback(async () => {
    const url = getVsUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast('Copied zero-backend #vs= link (URL fragment never hits any server)', 'success');
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'vs_copy' });
    } catch {
      setVsInput(url);
      setVsModalOpen(true);
    }
  }, [getVsUrl, showToast]);

  const handleSavePosterPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ipqc-fingerprint-en-${docTheme}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 25000);
      showToast('Saved 1200×900 redacted PNG card', 'success');
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'poster_save' });
    }, 'image/png');
  }, [docTheme, showToast]);

  const handleCopyPosterPng = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('no-blob');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('Copied redacted PNG to clipboard', 'success');
      trackEvent('tool_action', { tool: 'en-browser-fingerprint-test', action: 'poster_copy' });
    } catch {
      showToast('Image clipboard unsupported here — use Save PNG instead', 'info');
    }
  }, [showToast]);

  const myVs = useMemo(() => buildEnglishVsPayload(dossier), [dossier]);
  const liveEn = useMemo(() => formatLiveTelemetryEn(live), [live]);

  const rectStyle = useMemo((): CSSProperties => {
    const w = live.viewportWidth || 1280;
    const h = live.viewportHeight || 720;
    const k = Math.min(32 / w, 22 / h);
    return {
      width: `${Math.max(10, Math.round(w * k))}px`,
      height: `${Math.max(8, Math.round(h * k))}px`,
    };
  }, [live.viewportWidth, live.viewportHeight]);

  const topStatusPill = useMemo(() => {
    if (!local) return { text: 'Scanning locally…', tone: 'neu' as const };
    if (dossier.verdictCode === 'cross_border_leak') {
      return { text: 'Channel Check Needed', tone: 'bad' as const };
    }
    if (
      dossier.dualClock.status === 'cross-day-ahead' ||
      dossier.dualClock.status === 'cross-day-behind' ||
      dossier.dualClock.status === 'same-day-diff'
    ) {
      return { text: 'Dual Timezone', tone: 'warn' as const };
    }
    if (dossier.dualClock.status === 'same-zone') {
      return { text: 'Clocks Synced', tone: 'ok' as const };
    }
    if (dossier.networkLoading) {
      return { text: 'Checking network…', tone: 'neu' as const };
    }
    return { text: formatVerdictEn(dossier), tone: 'neu' as const };
  }, [dossier, local]);

  const anchorClassFor = (seg: InlineSegment) => {
    const base =
      seg.kind === 'warn'
        ? s.anchorWarn
        : seg.kind === 'bad'
          ? s.anchorBad
          : seg.kind === 'ok'
            ? s.anchorOk
            : seg.kind === 'tier'
              ? s.anchorTier
              : s.anchorFact;
    return [s.anchor, base, seg.keep ? s.anchorKeep : '', seg.code ? s.anchorCode : '']
      .filter(Boolean)
      .join(' ');
  };

  const diffCount = railChecks.filter((r) => r.isAlert).length;
  const leakOrTamperCount = railChecks.filter(
    (r) => r.isAlert && (r.id === 'rtc' || r.id === 'dns' || r.id === 'consistency'),
  ).length;
  const crossRegionDiffCount = Math.max(0, diffCount - leakOrTamperCount);
  const ipGradeEn = formatGradeLabelEn(scan.state.ipReport, dossier.networkLoading);
  const exitClockPlaceEn = formatExitClockPlaceEn(dossier, scan.state.ipReport);
  const browserClockPlaceEn = formatIanaCityEn(
    dossier.dualClock.browserClock?.timeZone ?? local?.locale.timezone,
    'Local',
  );
  const evidenceAttentionCount = evidenceList.filter((e) => e.needsAttention).length;
  const evidenceMissingCount = evidenceList.filter((e) => e.isMissing).length;

  return (
    <div className={s.root}>
      {/* Incoming #vs= comparison banner */}
      {incomingVs && viewMode === 'report' ? (
        <section className={s.vsBanner} aria-label="Cross-browser comparison snapshot">
          <div className={s.panelHeading}>
            <h2 className={s.h2}>Loaded zero-backend #vs= comparison (Link snapshot vs. This browser)</h2>
            <button
              type="button"
              className={s.microBtn}
              onClick={() => {
                setIncomingVs(null);
                if (window.location.hash.startsWith('#vs=')) {
                  window.history.replaceState(
                    null,
                    '',
                    window.location.pathname + window.location.search,
                  );
                }
              }}
            >
              Close
            </button>
          </div>
          <div className={s.vsTable}>
            <div className={`${s.vsRow} ${s.vsRowHead}`}>
              <span>Metric</span>
              <span>Link Snapshot</span>
              <span>Current Browser</span>
            </div>
            {(
              [
                ['Profile', incomingVs.verdict, myVs.verdict],
                ['Dual Clock', incomingVs.clock, myVs.clock],
                ['Estimated Entropy', incomingVs.entropy, myVs.entropy],
                ['Fingerprint Shield', incomingVs.shield, myVs.shield],
                ['IP Purity', incomingVs.purity, myVs.purity],
                ['Attention Items', `${incomingVs.alerts}`, `${myVs.alerts}`],
              ] as const
            ).map(([label, a, b]) => (
              <div key={label} className={s.vsRow}>
                <span>{label}</span>
                <span>{a}</span>
                <strong style={{ color: 'var(--ink-primary)' }}>{b}</strong>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {viewMode === 'share' ? (
        <section aria-label="Redacted share card preview">
          <div className={s.shareBackRow}>
            <button type="button" className={s.rescanBtn} onClick={() => setViewMode('report')}>
              ← Back to Dossier
            </button>
            <span className={s.hint}>Rendered locally on Canvas · Syncs with light/dark theme</span>
          </div>

          <div className={s.shareView}>
            <canvas
              ref={canvasRef}
              width={1200}
              height={900}
              className={s.posterCanvas}
              role="img"
              aria-label={`Redacted browser fingerprint share card: ${posterData.titleLead} · ${posterData.titleRest}`}
            />
            <div>
              <h2 className={s.shareTitle}>Redacted Share Card</h2>
              <p className={s.caption}>
                Generated 100% locally in your browser memory — safe to share on X, Reddit, or Discord without manual blurring.
              </p>

              <div className={s.shareRows}>
                <div className={s.shareRow}>
                  <b>Included</b>
                  <span>Broad device class, habits, timezone gap summary, readable count, local entropy &amp; IP purity</span>
                </div>
                <div className={s.shareRow}>
                  <b>Auto-redacted</b>
                  <span>Public IP, exact city &amp; clock time, browser version, GPU model &amp; fingerprint hashes</span>
                </div>
              </div>

              <label className={s.shareOption}>
                <input
                  type="checkbox"
                  checked={hideDeviceDetails}
                  onChange={(e) => setHideDeviceDetails(e.target.checked)}
                />
                <span>Extra redaction: hide OS family, multi-monitor &amp; coding font clues</span>
              </label>

              <div className={s.shareActs}>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnPrimary} ${s.shareActsFull}`}
                  onClick={handleSavePosterPng}
                >
                  Save 1200×900 PNG
                </button>
                <button type="button" className={s.btn} onClick={handleCopyPosterPng}>
                  Copy Image
                </button>
                <button type="button" className={s.btn} onClick={handleCopyMarkdown}>
                  Copy Markdown
                </button>
                <button
                  type="button"
                  className={`${s.btn} ${s.shareActsFull}`}
                  onClick={handleCopyVsLink}
                >
                  Copy #vs= Zero-Backend Compare Link
                </button>
              </div>
              <p className={s.shareMeta}>1200 × 900 px · 4:3 · Ready for X, Reddit, Hacker News &amp; Discord</p>
            </div>
          </div>
        </section>
      ) : (
        <>
          <div className={s.sheet} style={sheetTierVars}>
            <article className={s.essay}>
              <div className={s.essayBody}>
                <div className={s.eyebrowRow}>
                  <div className={s.eyebrow}>
                    <i className={s.eyebrowDot} aria-hidden="true" />
                    <span>100% LOCAL · 0 FINGERPRINT UPLOADED</span>
                  </div>
                  <div className={s.eyebrowActions}>
                    <span className={s.statusPill}>
                      <i
                        className={s.statusPillDot}
                        data-tone={topStatusPill.tone}
                        aria-hidden="true"
                      />
                      {topStatusPill.text}
                    </span>
                    <button
                      type="button"
                      className={s.rescanBtn}
                      onClick={handleRescan}
                      disabled={rescanning}
                    >
                      <RefreshCw size={12.5} className={rescanning ? 'animate-spin' : ''} />
                      <span>{rescanning ? 'Scanning…' : 'Re-scan'}</span>
                    </button>
                  </div>
                </div>

                <div className={s.heading}>
                  <h1 className={s.headline}>
                    What Websites See
                    <span className={s.headlineSub}>Browser Fingerprint &amp; Privacy Dossier</span>
                  </h1>
                  <span className={s.hint}>Click underlined clues to inspect raw API evidence</span>
                </div>

                <div>
                  {chapters.map((chapter) => (
                    <section key={chapter.index} className={s.chapter}>
                      <h2 className={s.chapterTitle}>
                        <span className={s.chapterIndex} data-tone={chapter.indexTone}>
                          {chapter.index}
                        </span>
                        {chapter.title}
                      </h2>
                      <p className={s.prose}>
                        {chapter.segments.map((seg, i) => {
                          if (seg.proofId) {
                            const proofItem = evidenceMap.get(seg.proofId);
                            return (
                              <button
                                key={`${chapter.index}-${i}`}
                                type="button"
                                className={anchorClassFor(seg)}
                                title={proofItem ? `Inspect evidence: ${proofItem.label}` : undefined}
                                onClick={(e) => handleProofJump(seg.proofId!, e.currentTarget)}
                              >
                                {seg.text}
                              </button>
                            );
                          }
                          if (seg.num) {
                            return (
                              <span key={`${chapter.index}-${i}`} className={s.numToken}>
                                {seg.text}
                              </span>
                            );
                          }
                          return <span key={`${chapter.index}-${i}`}>{seg.text}</span>;
                        })}
                      </p>

                      {chapter.showClockTray && dossier.dualClock.browserClock ? (
                        <button
                          type="button"
                          className={s.timepair}
                          data-status={
                            dossier.dualClock.needsAttention
                              ? 'warn'
                              : dossier.dualClock.status === 'same-zone'
                                ? 'ok'
                                : 'neu'
                          }
                          title="Inspect dual-clock API evidence"
                          onClick={(e) => handleProofJump('offset', e.currentTarget)}
                          aria-label="Dual timezone clock comparison between exit IP and local browser"
                        >
                          <span className={s.clockFace}>
                            <span className={s.clockDay}>
                              <i className={s.clockSky} aria-hidden="true">
                                {dossier.dualClock.exitClock ? '☾' : '·'}
                              </i>
                              {dossier.dualClock.exitClock
                                ? `${exitClockPlaceEn} ${formatClockDateEn(dossier.dualClock.exitClock.dateLabel)}`
                                : dossier.networkLoading
                                  ? 'Checking exit…'
                                  : 'Exit clock n/a'}
                            </span>
                            <span className={s.clockTime}>
                              {dossier.dualClock.exitClock?.timeLabel ?? '—:—'}
                              <span className={s.clockZone}>
                                {dossier.dualClock.exitClock?.utcOffsetLabel ?? ''}
                              </span>
                            </span>
                          </span>

                          <span className={s.clockBridge}>
                            <i className={s.clockWire} aria-hidden="true" />
                            <span className={s.clockDelta}>
                              {dossier.dualClock.status === 'same-zone'
                                ? '0 h · Synced'
                                : dossier.dualClock.status === 'cross-day-ahead' ||
                                    dossier.dualClock.status === 'cross-day-behind'
                                  ? `${dossier.dualClock.bridgeLabel} · Cross-day`
                                  : dossier.dualClock.status === 'pending'
                                    ? 'Checking…'
                                    : dossier.dualClock.status === 'unavailable'
                                      ? 'N/A'
                                      : dossier.dualClock.bridgeLabel}
                            </span>
                            <i className={`${s.clockWire} ${s.clockWireRight}`} aria-hidden="true" />
                          </span>

                          <span className={`${s.clockFace} ${s.clockFaceRight}`}>
                            <span className={s.clockDay}>
                              <i className={s.clockSky} aria-hidden="true">
                                ☀
                              </i>
                              {browserClockPlaceEn}{' '}
                              {formatClockDateEn(dossier.dualClock.browserClock.dateLabel)}
                            </span>
                            <span className={s.clockTime}>
                              {dossier.dualClock.browserClock.timeLabel}
                              <span className={s.clockZone}>
                                {dossier.dualClock.browserClock.utcOffsetLabel}
                              </span>
                            </span>
                          </span>
                        </button>
                      ) : null}
                    </section>
                  ))}
                </div>

                <p className={s.honest}>
                  Websites cannot read your real name, age, or account identity directly from browser APIs — yet high-entropy hardware and render traits combined with a stable exit IP can link repeat visits even after clearing cookies.
                </p>
              </div>

              <div className={s.stub} aria-hidden="true">
                <span className={s.mrz}>{dossier.mrzLine}</span>
              </div>
            </article>

            {/* Right Precision Instrument Rail */}
            <aside className={s.rail} aria-label="Objective audit checks and actions">
              <div className={s.metrics}>
                <div>
                  <button
                    type="button"
                    className={s.metricBtn}
                    onClick={(e) => handleProofJump('entropy', e.currentTarget)}
                  >
                    <span>Readable Signals</span>
                    <span className={s.metricStat}>
                      <b className={s.metricBig}>{local ? readableCount : '—'}</b>
                      <span className={s.metricSm}>signals</span>
                    </span>
                  </button>

                  <div className={s.strip} aria-hidden="true">
                    {TICK_HEIGHTS.map((h, idx) => {
                      const isBadTick =
                        dossier.verdictCode === 'cross_border_leak' && (idx === 32 || idx === 33);
                      const isWarnTick =
                        !isBadTick &&
                        dossier.alertCount > 0 &&
                        idx >= 32 &&
                        idx < 32 + Math.min(4, dossier.alertCount);
                      const cls = isBadTick
                        ? `${s.mark} ${s.markBad}`
                        : isWarnTick
                          ? `${s.mark} ${s.markWarn}`
                          : idx % 7 === 0
                            ? `${s.mark} ${s.markMajor}`
                            : s.mark;
                      return <i key={idx} className={cls} style={{ height: `${h}px` }} />;
                    })}
                  </div>

                  <div className={s.byline}>
                    <span>Verify 0 upload in DevTools</span>
                    <button
                      type="button"
                      className={s.bylineBtn}
                      onClick={(e) => handleProofJump('entropy', e.currentTarget)}
                    >
                      Entropy{' '}
                      <b className={s.entropyVal}>
                        {dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)} bits` : '—'}
                      </b>
                    </button>
                  </div>
                </div>

                <div className={s.scoreBlock}>
                  <button
                    type="button"
                    className={s.metricBtn}
                    onClick={(e) => handleProofJump('ip_purity', e.currentTarget)}
                  >
                    <span>IP Purity</span>
                    <span className={s.metricStat}>
                      {dossier.meta.ipScore !== null ? (
                        <>
                          <b className={`${s.metricBig} ${s.metricBigTier}`}>
                            {dossier.meta.ipScore}
                          </b>
                          <span className={s.metricSm}>/ 100</span>
                          <span className={s.gradePill}>{ipGradeEn}</span>
                        </>
                      ) : dossier.networkLoading ? (
                        <span className={s.skeleton} />
                      ) : (
                        <span className={s.metricSm}>{ipGradeEn}</span>
                      )}
                    </span>
                  </button>

                  <div className={s.tierBar} aria-hidden="true">
                    {Array.from({ length: 6 }, (_, idx) => (
                      <i
                        key={idx}
                        className={`${s.tierSeg} ${activeTierIndex === idx ? s.tierSegActive : ''}`}
                      />
                    ))}
                  </div>

                  <div className={s.totals}>
                    {leakOrTamperCount > 0 ? (
                      <>
                        <b className={s.totalsBad}>
                          {leakOrTamperCount} leak or tamper flag{leakOrTamperCount > 1 ? 's' : ''}
                        </b>
                        {crossRegionDiffCount > 0 ? ` · ${crossRegionDiffCount} region diff` : ''}
                      </>
                    ) : crossRegionDiffCount > 0 ? (
                      <>
                        <b className={s.totalsAlert}>
                          {crossRegionDiffCount} cross-region diff{crossRegionDiffCount > 1 ? 's' : ''}
                        </b>{' '}
                        · 0 leaks or tamper
                      </>
                    ) : dossier.networkLoading ? (
                      <span>Running multi-channel checks…</span>
                    ) : (
                      <>
                        <b className={s.totalsOk}>0 diffs or leaks</b> · Fully consistent
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className={`${s.tabs} ${s.railTabs}`} role="group" aria-label="Check filter">
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={railTab === 'all'}
                  onClick={() => setRailTab('all')}
                >
                  All Checks
                </button>
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={railTab === 'diff'}
                  onClick={() => setRailTab('diff')}
                >
                  Diffs &amp; Leaks
                  {diffCount > 0 ? <span className={s.tabCount}>{diffCount}</span> : null}
                </button>
              </div>

              <div>
                {visibleChecks.length === 0 ? (
                  <p className={s.emptyMsg}>No diffs or leaks found across all 7 checks.</p>
                ) : (
                  visibleChecks.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      className={s.checkRow}
                      onClick={(e) => handleProofJump(row.proofId, e.currentTarget)}
                    >
                      <i className={s.dot} data-tone={row.tone} aria-hidden="true" />
                      <span>{row.label}</span>
                      <span className={s.checkNote} data-tone={row.tone}>
                        {row.note}
                      </span>
                      <i className={s.caret} aria-hidden="true" />
                    </button>
                  ))
                )}
              </div>

              <div className={s.toolsDock}>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnPrimary}`}
                  onClick={() => {
                    setViewMode('share');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    trackEvent('tool_action', {
                      tool: 'en-browser-fingerprint-test',
                      action: 'share_open',
                    });
                  }}
                >
                  Generate Redacted Share Card
                </button>
                <div className={s.auxRow}>
                  <button type="button" className={s.microBtn} onClick={handleCopyMarkdown}>
                    Copy Markdown
                  </button>
                  <span aria-hidden="true">·</span>
                  <button type="button" className={s.microBtn} onClick={handleOpenVsModal}>
                    #vs= Compare Browsers
                  </button>
                </div>
                <Link href="/en" className={s.deepLink}>
                  View full 15+ source IP purity audit →
                </Link>
              </div>
            </aside>
          </div>

          {/* Live Telemetry Strip */}
          <section className={`${s.panel} ${s.livePanel}`} aria-label="Live observation">
            <div>
              <h2 className={s.h2}>
                Move Anything — The Page Notices
                <span className={s.liveBadge}>
                  <i className={s.livePulse} aria-hidden="true" />
                  LIVE
                </span>
              </h2>
              <p className={s.caption}>{liveEn.lastEventNote}</p>
            </div>
            <div className={s.liveGrid}>
              <div className={s.liveStream}>
                <span className={s.viewbox} aria-hidden="true">
                  <i className={s.viewRect} style={rectStyle} />
                </span>
                <div>
                  <div className={s.liveKey}>Viewport (px)</div>
                  <div
                    key={`vp-${liveEn.viewportLabel}`}
                    className={`${s.liveReading} ${s.liveReadingMono} ${
                      live.lastChangedField === 'viewport' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {liveEn.viewportLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>OS Theme</div>
                  <div
                    key={`sc-${liveEn.schemeLabel}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'scheme' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {liveEn.schemeLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>Power</div>
                  <div
                    key={`bt-${liveEn.batteryLabel}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'battery' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {liveEn.batteryLabel}
                  </div>
                </div>
              </div>
              <div className={s.liveStream}>
                <div>
                  <div className={s.liveKey}>Tab Focus</div>
                  <div
                    key={`vs-${live.tabSwitchCount}`}
                    className={`${s.liveReading} ${
                      live.lastChangedField === 'visibility' ? s.liveReadingFlash : ''
                    }`}
                  >
                    {liveEn.visibilityLabel}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Evidence Accordion Panel */}
          <section className={s.panel} id="evidence" aria-label="Probe evidence ledger">
            <div className={s.panelHeading}>
              <h2 className={s.h2}>Probe Evidence</h2>
              <div className={s.tabs} role="group" aria-label="Evidence filter">
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={evidenceFilter === 'all'}
                  onClick={() => setEvidenceFilter('all')}
                >
                  All
                  <span className={s.tabCount}>{evidenceList.length}</span>
                </button>
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={evidenceFilter === 'diff'}
                  onClick={() => setEvidenceFilter('diff')}
                >
                  Attention
                  <span className={s.tabCount}>{evidenceAttentionCount}</span>
                </button>
                <button
                  type="button"
                  className={s.tabBtn}
                  aria-pressed={evidenceFilter === 'missing'}
                  onClick={() => setEvidenceFilter('missing')}
                >
                  Not Read
                  <span className={s.tabCount}>{evidenceMissingCount}</span>
                </button>
              </div>
            </div>

            <div className={s.evidenceList}>
              {visibleEvidence.length === 0 ? (
                <p className={s.emptyMsg}>No diffs or leaks require attention in this scan.</p>
              ) : (
                visibleEvidence.map((item) => (
                  <details
                    key={item.id}
                    id={`proof-${item.id}`}
                    open={openProofId === item.id}
                    className={`${s.fold} ${flashProofId === item.id ? s.foldFlash : ''}`}
                    onToggle={(e) => {
                      const isOpen = (e.currentTarget as HTMLDetailsElement).open;
                      if (isOpen) setOpenProofId(item.id);
                      else if (openProofId === item.id) setOpenProofId(null);
                    }}
                  >
                    <summary className={s.foldSummary}>
                      <span className={s.foldName}>{item.label}</span>
                      <span className={s.foldVal}>{item.value}</span>
                      <span className={s.foldState} data-tone={item.state}>
                        {item.stateLabel}
                      </span>
                      <i className={s.caret} aria-hidden="true" />
                    </summary>
                    <div className={s.foldProof}>
                      <code className={s.proofSrc}>{item.source}</code>
                      <div className={s.proofDetail}>
                        <p className="m-0">{item.detail}</p>
                        {item.boundaryNote ? (
                          <p className={s.proofBoundary}>{item.boundaryNote}</p>
                        ) : null}

                        {item.id === 'storage_traces' && local ? (
                          <div className={s.storageLab}>
                            <div className={s.storageChannels}>
                              {local.storageTraces.channels.map((ch) => (
                                <span
                                  key={ch.id}
                                  className={`${s.storageTag} ${ch.present ? s.storageTagOn : ''}`}
                                >
                                  {ch.label}:{' '}
                                  {ch.present ? 'Active' : ch.supported ? 'Empty' : 'Unsupported'}
                                </span>
                              ))}
                            </div>
                            <div className={s.storageBtns}>
                              <button
                                type="button"
                                className={s.storageMiniBtn}
                                disabled={storageBusy}
                                onClick={handleWriteStorageDemo}
                              >
                                Seed 4-Channel Demo Token
                              </button>
                              <button
                                type="button"
                                className={s.storageMiniBtn}
                                disabled={storageBusy}
                                onClick={handleSimulatePartialClear}
                              >
                                Clear Only localStorage
                              </button>
                              <button
                                type="button"
                                className={s.storageMiniBtn}
                                disabled={storageBusy}
                                onClick={handleClearAllStorage}
                              >
                                Wipe All 4 Channels
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <div className={s.proofLinks}>
                          {item.cta ? (
                            <Link href={item.cta.href} className={s.proofAction}>
                              {item.cta.label}
                            </Link>
                          ) : null}
                          <button
                            type="button"
                            className={s.proofAction}
                            onClick={handleReturnToStory}
                          >
                            Back to profile ↑
                          </button>
                        </div>
                      </div>
                    </div>
                  </details>
                ))
              )}
            </div>

            <div className={s.subline}>
              <span>
                0 bytes of browser fingerprint data leave your device; network checks reuse IPQC public read-only APIs (inspect every call in DevTools Network).
              </span>
              <button type="button" className={s.proofAction} onClick={handleReturnToStory}>
                Back to top ↑
              </button>
            </div>
          </section>
        </>
      )}

      {/* #vs= Comparison Modal */}
      {vsModalOpen ? (
        <div
          className={s.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="vs-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setVsModalOpen(false);
          }}
        >
          <div className={s.modalBox}>
            <h2 id="vs-modal-title" className={s.modalTitle}>
              #vs= Zero-Backend Browser Compare
            </h2>
            <p className={s.caption}>
              Your redacted summary is encoded strictly in the URL <code>#vs=</code> fragment, which browsers never send in HTTP requests. Open this link in Firefox, Brave, Safari, or a private window to compare side by side.
            </p>
            <textarea
              className={s.modalField}
              rows={3}
              value={vsInput}
              onChange={(e) => setVsInput(e.target.value)}
              aria-label="Comparison link"
              spellCheck={false}
            />
            {vsParsed ? (
              <div className={s.vsTable}>
                <div className={`${s.vsRow} ${s.vsRowHead}`}>
                  <span>Metric</span>
                  <span>Pasted Snapshot</span>
                  <span>This Browser</span>
                </div>
                <div className={s.vsRow}>
                  <span>Dual Clock</span>
                  <span>{vsParsed.clock}</span>
                  <span>{myVs.clock}</span>
                </div>
                <div className={s.vsRow}>
                  <span>Estimated Entropy</span>
                  <span>{vsParsed.entropy}</span>
                  <span>{myVs.entropy}</span>
                </div>
                <div className={s.vsRow}>
                  <span>Fingerprint Shield</span>
                  <span>{vsParsed.shield}</span>
                  <span>{myVs.shield}</span>
                </div>
                <div className={s.vsRow}>
                  <span>IP Purity</span>
                  <span>{vsParsed.purity}</span>
                  <span>{myVs.purity}</span>
                </div>
              </div>
            ) : null}
            <div className={s.modalActions}>
              <button
                type="button"
                className={`${s.btn} ${s.btnPrimary}`}
                style={{ width: 'auto', minHeight: 38 }}
                onClick={handleCopyVsLink}
              >
                Copy My Compare Link
              </button>
              <button
                type="button"
                className={s.proofAction}
                onClick={() => {
                  const decoded = decodeVsHash(vsInput);
                  if (!decoded) {
                    showToast('No valid #vs= fragment found in that link', 'info');
                  } else {
                    setVsParsed(decoded);
                  }
                }}
              >
                Load Pasted Link
              </button>
              <button type="button" className={s.microBtn} onClick={() => setVsModalOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
