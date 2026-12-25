import type {
  DossierEvidenceItem,
  FingerprintDossier,
  FingerprintProtectionKind,
  LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import type { LiveTelemetrySnapshot } from '@/lib/probes/live-telemetry';
import { maskIpAddress } from '@/lib/probes/utils';
import { getDirectBlacklistHitCount, isExternalAbuseOnly } from '@/lib/purity/blacklist-fact';
import { tierIndexOfGrade } from '@/lib/purity/gauge';
import type { DnsLeakReport, EgressReport, IpReport, ProbeResult, WebRtcReport } from '@/types/ipqc';
import type {
  PosterLineSegment,
  RedactedPosterData,
  VsComparePayload,
} from '@/components/fingerprint/poster-renderer';
import { countReadableSignals } from '@/components/fingerprint/poster-renderer';
import { countryCodeToEnName, formatIpTypeEn, formatPurityGradeEn } from './formatters';

export interface EnScanSnapshot {
  ipReport: IpReport | null;
  webrtc: ProbeResult<WebRtcReport> | null;
  dns: ProbeResult<DnsLeakReport> | null;
  egress: ProbeResult<EgressReport> | null;
}

export function getLiveDnsblCoverage(ipReport: IpReport | null | undefined): {
  answered: number;
  failed: number;
} {
  if (!ipReport) return { answered: 0, failed: 0 };
  const stats = ipReport.dnsblStats;
  if (
    stats &&
    typeof stats.succeeded === 'number' &&
    typeof stats.failed === 'number' &&
    stats.succeeded + stats.failed > 0
  ) {
    return { answered: stats.succeeded, failed: stats.failed };
  }
  const list = ipReport.dnsblResults ?? [];
  const answered = list.filter((r) => r.status === 'clean' || r.status === 'listed').length;
  const failed = list.filter((r) => r.status === 'error' || r.status === 'refused').length;
  return { answered, failed };
}

const BUILTIN_MONO_FONTS = new Set(['Menlo', 'Monaco', 'Consolas', 'Courier New', 'SF Mono']);

let languageDisplayNames: Intl.DisplayNames | null | undefined;

function getLanguageDisplayNames(): Intl.DisplayNames | null {
  if (languageDisplayNames !== undefined) return languageDisplayNames;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      languageDisplayNames = new Intl.DisplayNames(['en'], { type: 'language' });
      return languageDisplayNames;
    }
  } catch {
    // Ignore environments without Intl.DisplayNames
  }
  languageDisplayNames = null;
  return null;
}

export function extractThirdPartyDevFontsEn(local: LocalFingerprintSnapshot): string[] {
  return local.fonts.developerFonts.filter((f) => !BUILTIN_MONO_FONTS.has(f));
}

export function formatPrimaryLangEn(local: LocalFingerprintSnapshot): string {
  const raw = local.locale.languages[0] || local.locale.intlLocale || '';
  if (!raw) return 'Unspecified';
  const lower = raw.toLowerCase();
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh-hans-cn' || lower === 'zh') {
    return 'Simplified Chinese';
  }
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') {
    return 'Traditional Chinese';
  }
  const display = getLanguageDisplayNames();
  if (display) {
    try {
      const label = display.of(raw);
      if (label && label.toLowerCase() !== lower) {
        return label;
      }
    } catch {
      // Fallback to raw tag
    }
  }
  return raw;
}

export function formatIanaCityEn(tz: string | null | undefined, fallback = 'Local'): string {
  if (!tz) return fallback;
  const parts = tz.split('/').filter(Boolean);
  if (parts.length === 0) return fallback;
  const leaf = parts[parts.length - 1] ?? fallback;
  return leaf.replace(/_/g, ' ');
}

export function formatClockDateEn(dateLabel: string): string {
  const m = dateLabel.match(/(\d{1,2})\D+(\d{1,2})/);
  if (m) {
    return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}`;
  }
  return dateLabel.replace(/[^\x20-\x7E]/g, '').trim() || '--/--';
}

export function formatOsShortEn(local: LocalFingerprintSnapshot | null): string {
  if (!local) return 'Desktop';
  switch (local.osFamily) {
    case 'macos':
      return 'Mac';
    case 'ios':
      return 'iOS';
    case 'android':
      return 'Android';
    case 'windows':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return 'Desktop';
  }
}

export function formatDeviceModelEn(local: LocalFingerprintSnapshot): string {
  const raw = local.deviceModel.label;
  if (local.osFamily === 'macos') {
    const chipMatch = local.gpu.cleanName?.match(/Apple\s+M\d(?:\s+(?:Pro|Max|Ultra))?/i);
    if (chipMatch) return `Mac · ${chipMatch[0]}`;
    if (local.gpu.cleanName && /Apple\s+GPU/i.test(local.gpu.cleanName)) return 'Apple Silicon Mac';
    return 'Mac';
  }
  if (local.osFamily === 'ios') {
    return local.deviceModel.category === 'tablet' ? 'iPad' : 'iPhone';
  }
  if (local.osFamily === 'android') {
    return local.deviceModel.category === 'tablet' ? 'Android Tablet' : 'Android Phone';
  }
  if (local.osFamily === 'windows') {
    if (local.gpu.usageTier === 'gaming' || local.gpu.usageTier === 'workstation') {
      return 'High-Performance Windows PC';
    }
    return local.deviceModel.category === 'laptop' ? 'Windows Laptop' : 'Windows Desktop';
  }
  if (local.osFamily === 'linux') {
    return 'Linux Workstation';
  }
  if (/^[\x20-\x7E]+$/.test(raw)) return raw;
  return 'Desktop Device';
}

export function formatPanelLabelEn(local: LocalFingerprintSnapshot): string | null {
  const w = local.screen.physicalWidth;
  const h = local.screen.physicalHeight;
  const longest = Math.max(w, h);
  const dpr = local.screen.dpr;

  if (longest >= 6000) return dpr >= 2 ? '6K Retina Display' : '6K Display';
  if (longest >= 5000) return dpr >= 2 ? '5K Retina Display' : '5K Display';
  if (longest >= 3800) return dpr >= 2 ? '4K HiDPI Display' : '4K Display';
  if (longest >= 2500) return dpr >= 2 ? 'Retina / QHD+ Display' : 'QHD Display';
  if (longest >= 1900) return dpr >= 2 ? 'FHD HiDPI Display' : '1080p Display';
  if (w > 0 && h > 0) return `${w}×${h} Display`;
  return null;
}

export function formatGpuTierEn(local: LocalFingerprintSnapshot): string {
  switch (local.gpu.usageTier) {
    case 'workstation':
      return 'Workstation-class GPU';
    case 'gaming':
      return 'Discrete Gaming GPU';
    case 'integrated':
      return 'Integrated GPU';
    case 'mobile':
      return 'Mobile SoC GPU';
    case 'virtual':
      return 'Virtual / Software Renderer';
    default:
      return 'Standard Graphics Renderer';
  }
}

export function formatBatterySummaryEn(local: LocalFingerprintSnapshot): string {
  if (local.battery.status !== 'supported') {
    return 'Battery API blocked (privacy plus)';
  }
  const raw = local.battery.level;
  const pct =
    raw !== null && Number.isFinite(raw)
      ? `${raw <= 1 ? Math.round(raw * 100) : Math.round(raw)}%`
      : null;
  if (local.battery.charging === true) {
    return pct === '100%' ? 'plugged in (100%)' : pct ? `charging (${pct})` : 'charging';
  }
  if (local.battery.charging === false) {
    return pct ? `on battery (${pct})` : 'on battery';
  }
  return pct ? `battery at ${pct}` : 'readable';
}

export function formatProtectionLabelEn(kind: FingerprintProtectionKind): string {
  switch (kind) {
    case 'brave':
      return 'Brave Fingerprint Shield';
    case 'firefox-rfp':
      return 'Firefox Resist Fingerprinting';
    case 'firefox-fpp':
      return 'Firefox Fingerprint Protection';
    case 'safari-advanced':
      return 'Safari Advanced Privacy';
    case 'extension-noise':
      return 'Render Noise Protection';
    default:
      return 'no randomization detected';
  }
}

export function formatEntropyContributorEn(id: string): string {
  switch (id) {
    case 'gpu':
      return 'GPU renderer & CPU cores';
    case 'screen':
      return 'display metrics & multi-monitor';
    case 'fonts':
      return 'installed fonts';
    case 'render':
      return 'Canvas & Audio rendering';
    case 'locale':
      return 'timezone & language';
    case 'platform':
      return 'OS & browser engine';
    case 'prefs':
      return 'display & accessibility prefs';
    default:
      return 'hardware & render signals';
  }
}

export function formatVerdictEn(dossier: FingerprintDossier): string {
  switch (dossier.verdictCode) {
    case 'loading':
      return 'Scanning';
    case 'cross_border_leak':
      return 'Channel Check Needed';
    case 'dual_clock':
      return 'Dual Timezone';
    case 'privacy_shield':
      return 'Privacy Shield';
    case 'high_refresh_multi':
      return 'Multi-Monitor Setup';
    case 'dev_workstation':
      return 'Developer Setup';
    case 'mobile_touch':
      return 'Mobile Visitor';
    case 'zero_delta':
      return 'Synced Connection';
    default:
      return 'Desktop Visitor';
  }
}

export function formatExitPlaceEn(
  dossier: FingerprintDossier,
  ipReport: IpReport | null,
): string | null {
  if (!ipReport) return null;
  const countryEn = countryCodeToEnName(ipReport.geo.primary.countryCode);
  const rawCity = ipReport.geo.primary.city?.trim() || '';
  const safeAsciiCity =
    rawCity && !ipReport.geo.hasDiscrepancy && /^[\x20-\x7E]+$/.test(rawCity) ? rawCity : '';
  if (safeAsciiCity && countryEn && countryEn !== 'Unknown') {
    return `${safeAsciiCity}, ${countryEn}`;
  }
  if (countryEn && countryEn !== 'Unknown') return countryEn;
  if (dossier.dualClock.exitClock?.timeZone) {
    return formatIanaCityEn(dossier.dualClock.exitClock.timeZone, 'Exit Region');
  }
  return null;
}

export function formatExitClockPlaceEn(
  dossier: FingerprintDossier,
  ipReport: IpReport | null,
): string {
  const rawCity = ipReport?.geo.primary.city?.trim() || '';
  if (rawCity && !ipReport?.geo.hasDiscrepancy && /^[\x20-\x7E]+$/.test(rawCity)) {
    return rawCity;
  }
  if (dossier.dualClock.exitClock?.timeZone) {
    return formatIanaCityEn(dossier.dualClock.exitClock.timeZone, 'Exit');
  }
  if (ipReport?.geo.primary.countryCode) {
    return countryCodeToEnName(ipReport.geo.primary.countryCode);
  }
  return 'Exit';
}

export function formatLiveTelemetryEn(live: LiveTelemetrySnapshot): {
  viewportLabel: string;
  schemeLabel: string;
  batteryLabel: string;
  visibilityLabel: string;
  lastEventNote: string;
} {
  const schemeLabel =
    live.systemColorScheme === 'dark'
      ? 'Dark'
      : live.systemColorScheme === 'light'
        ? 'Light'
        : '—';

  let batteryLabel = 'Reading…';
  if (live.batteryStatus === 'blocked' || live.batteryStatus === 'unsupported') {
    batteryLabel = 'Blocked · Privacy+';
  } else if (live.batteryLevel !== null && live.batteryCharging !== null) {
    batteryLabel = live.batteryCharging
      ? live.batteryLevel >= 100
        ? 'Plugged in · 100%'
        : `Charging · ${live.batteryLevel}%`
      : `Battery · ${live.batteryLevel}%`;
  }

  const visibilityLabel =
    live.tabSwitchCount > 0 ? `${live.tabSwitchCount} switch${live.tabSwitchCount > 1 ? 'es' : ''}` : 'Active tab';

  let lastEventNote =
    'Try resizing this window, toggling your OS dark mode, or switching to another tab and back.';
  if (live.lastChangedField === 'viewport') {
    lastEventNote = `Detected window resize to ${live.viewportLabel} CSS px.`;
  } else if (live.lastChangedField === 'scheme') {
    lastEventNote = `Detected OS appearance change to ${schemeLabel} mode.`;
  } else if (live.lastChangedField === 'battery') {
    lastEventNote = `Detected power state change: ${batteryLabel}.`;
  } else if (live.lastChangedField === 'visibility') {
    lastEventNote =
      live.lastAwaySeconds !== null
        ? `Noticed you returned to this tab (away for ~${live.lastAwaySeconds}s).`
        : 'Noticed you switched away and returned to this tab.';
  }

  return {
    viewportLabel: live.viewportLabel,
    schemeLabel,
    batteryLabel,
    visibilityLabel,
    lastEventNote,
  };
}

export function formatNativeStatusEn(ipReport: IpReport): string {
  switch (ipReport.nativeCheck.status) {
    case 'native':
      return 'Native IP (RIR registration matches geolocation)';
    case 'broadcast':
      return 'Broadcast / Announced IP (RIR country differs from geolocation)';
    case 'unknown':
    default:
      return 'RIR registration match inconclusive';
  }
}

export function formatGradeLabelEn(ipReport: IpReport | null, networkLoading: boolean): string {
  if (!ipReport) return networkLoading ? 'Checking' : 'Pending';
  return formatPurityGradeEn(ipReport.score.grade).label;
}

export function buildEnglishEvidenceList(
  dossier: FingerprintDossier,
  local: LocalFingerprintSnapshot | null,
  scan: EnScanSnapshot,
): DossierEvidenceItem[] {
  const ipReport = scan.ipReport;
  const dc = dossier.dualClock;
  const networkLoading = dossier.networkLoading;
  const items: DossierEvidenceItem[] = [];

  const exitClockPlace = formatExitClockPlaceEn(dossier, ipReport);
  const browserClockPlace = formatIanaCityEn(dc.browserClock?.timeZone ?? local?.locale.timezone, 'Local');

  // 1. Dual clock
  items.push({
    id: 'offset',
    group: 'clock',
    groupLabel: 'Time & Region',
    label: 'Dual-Clock Comparison',
    value:
      dc.status === 'pending'
        ? 'Checking…'
        : dc.status === 'unavailable'
          ? 'Exit timezone unavailable'
          : dc.status === 'same-zone'
            ? 'Synced (0 h difference)'
            : `Browser differs from exit by ${dc.bridgeLabel}`,
    source: `IP Geo × Intl · ${dc.utcInstantIso.slice(0, 16).replace('T', ' ')} UTC`,
    detail:
      dc.status === 'same-zone'
        ? `At the same UTC instant, both your exit region (${exitClockPlace}) and your browser (${browserClockPlace}) read the exact same minute.`
        : dc.status === 'cross-day-ahead' || dc.status === 'cross-day-behind'
          ? `At the same UTC instant, your exit (${exitClockPlace}) and browser (${browserClockPlace}) sit on different calendar dates (${dc.bridgeLabel}).`
          : dc.status === 'same-day-diff'
            ? `Your exit (${exitClockPlace}) and browser (${browserClockPlace}) differ by ${dc.bridgeLabel} on the same calendar date.`
            : 'Waiting for exit timezone metadata to compare against your browser clock.',
    boundaryNote:
      'A timezone gap only reflects configuration differences across regions; it is not an address leak and does not establish nationality.',
    state: dc.needsAttention ? 'warn' : dc.status === 'same-zone' ? 'ok' : 'neu',
    stateLabel: dc.needsAttention
      ? 'Attention'
      : dc.status === 'same-zone'
        ? 'Synced'
        : dc.status === 'pending'
          ? 'Checking'
          : 'Observed',
    needsAttention: dc.needsAttention,
    isMissing: false,
    countsTowardMeter: false,
  });

  // 2. Browser timezone
  items.push({
    id: 'zone',
    group: 'clock',
    groupLabel: 'Time & Region',
    label: 'Browser Timezone',
    value: local?.locale.timezone
      ? `${local.locale.timezone}${dc.browserClock?.utcOffsetLabel ? ` · ${dc.browserClock.utcOffsetLabel}` : ''}`
      : '—',
    source: 'Intl.DateTimeFormat · Date.getTimezoneOffset',
    detail: local
      ? local.locale.clockInternalConsistent
        ? `Browser clock runs on ${local.locale.timezone ?? 'default'} timezone, and Date.getTimezoneOffset matches Intl.DateTimeFormat cleanly.`
        : 'Mismatch detected between Date.getTimezoneOffset and Intl.DateTimeFormat — often caused by timezone-spoofing extensions.'
      : 'Reading local browser timezone.',
    boundaryNote: 'One IANA timezone covers many cities and can be changed freely in OS settings.',
    state: local && !local.locale.clockInternalConsistent ? 'warn' : 'neu',
    stateLabel: local && !local.locale.clockInternalConsistent ? 'Mismatch' : 'Readable',
    needsAttention: Boolean(local && !local.locale.clockInternalConsistent),
    isMissing: false,
    countsTowardMeter: true,
  });

  // 3. Time & calendar habits
  const rawWeekStart = local?.locale.weekStartDay;
  const weekDayEn =
    rawWeekStart === '\u5468\u4e00'
      ? 'Monday'
      : rawWeekStart === '\u5468\u65e5'
        ? 'Sunday'
        : rawWeekStart === '\u5468\u516d'
          ? 'Saturday'
          : 'Default';
  items.push({
    id: 'time_habits',
    group: 'clock',
    groupLabel: 'Time & Region',
    label: 'Clock & Calendar Conventions',
    value: local
      ? `${local.locale.localTimeShort} · ${local.locale.hourCycle === '12h' ? '12-hour' : local.locale.hourCycle === '24h' ? '24-hour' : 'Default'} · Week starts ${weekDayEn}`
      : '—',
    source: 'Intl.DateTimeFormat · Intl.Locale.getWeekInfo',
    detail: local
      ? `Local browser time was ${local.locale.localTimeShort} when this page loaded, using a ${local.locale.hourCycle === '12h' ? '12-hour' : '24-hour'} clock and ${weekDayEn} as first day of week.`
      : 'Reading calendar formatting conventions.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
  });

  // 4. OS & device
  items.push({
    id: 'os',
    group: 'device',
    groupLabel: 'Device & Hardware',
    label: 'OS & Device Profile',
    value: local ? `${local.browserSignals.osLabel} · ${formatDeviceModelEn(local)}` : '—',
    source: 'NavigatorUAData · screen · WebGL',
    detail: local
      ? `Inferred from public OS platform tokens, screen aspect/DPR, and GPU renderer (${local.gpu.cleanName ?? 'generic'}). Websites cannot read hardware serial numbers or purchase specs from standard Web APIs.`
      : 'Reading operating system and device class.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // 5. Screen
  const panelEn = local ? formatPanelLabelEn(local) : null;
  items.push({
    id: 'screen',
    group: 'device',
    groupLabel: 'Device & Hardware',
    label: 'Display, Scaling & Refresh Rate',
    value: local
      ? [
          `${local.screen.physicalWidth} × ${local.screen.physicalHeight}`,
          panelEn,
          `${local.screen.dpr}×`,
          local.refreshRateHz ? `${local.refreshRateHz} Hz` : null,
          local.screen.isExtended === true
            ? 'Multi-monitor'
            : local.screen.isExtended === false
              ? 'Single display'
              : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'screen.width/height · devicePixelRatio · rAF · screen.isExtended',
    detail: local
      ? `Logical CSS screen is ${local.screen.cssWidth} × ${local.screen.cssHeight} (Dock/taskbar chrome ~${local.screen.taskbarHeight}px), ${local.screen.colorDepth}-bit color depth. ${
          local.refreshRateSource === 'skipped-reduced-motion'
            ? 'Skipped rAF refresh sampling because Reduced Motion is enabled.'
            : local.refreshRateHz
              ? `rAF frame cadence snapped to ~${local.refreshRateHz} Hz.`
              : 'Refresh rate sampling was not completed.'
        }`
      : 'Reading physical screen and scaling parameters.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // 6. GPU
  items.push({
    id: 'gpu',
    group: 'device',
    groupLabel: 'Device & Hardware',
    label: 'GPU Renderer & CPU',
    value: local
      ? [
          local.gpu.cleanName ?? 'Generic GPU',
          local.browserSignals.hardwareConcurrency
            ? `${local.browserSignals.hardwareConcurrency} threads`
            : null,
          local.browserSignals.deviceMemory ? `${local.browserSignals.deviceMemory} GB RAM tier` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'WebGL · WebGPU · hardwareConcurrency · deviceMemory',
    detail: local
      ? `${formatGpuTierEn(local)}${local.gpu.secondaryCleanName ? ` (high-performance context: ${local.gpu.secondaryCleanName})` : ''}. ${
          local.gpu.isVirtualOrSoftware
            ? 'Software or virtualized WebGL renderer detected — common in cloud VMs, remote desktops, or software-fallback browsers.'
            : 'GPU and thread counts are intrinsic hardware traits; spoofing them via third-party add-ons often introduces detectable JS engine inconsistencies.'
        }`
      : 'Reading WebGL renderer and hardware concurrency.',
    state: local?.gpu.isVirtualOrSoftware ? 'warn' : 'neu',
    stateLabel: local?.gpu.isVirtualOrSoftware ? 'Attention' : 'Readable',
    needsAttention: Boolean(local?.gpu.isVirtualOrSoftware),
    isMissing: false,
    countsTowardMeter: true,
  });

  // 7. Battery
  items.push({
    id: 'battery',
    group: 'device',
    groupLabel: 'Device & Hardware',
    label: 'Battery & Power Status',
    value: local ? formatBatterySummaryEn(local) : '—',
    source: 'navigator.getBattery()',
    detail: local
      ? local.battery.status === 'supported'
        ? 'Your browser exposes live charging status and charge level to websites, updating automatically whenever you plug or unplug power.'
        : 'Browsers like Safari and Firefox intentionally disable the Battery Status API to prevent short-term charge-level tracking — a clear privacy plus.'
      : 'Checking Battery Status API availability.',
    state: local && local.battery.status !== 'supported' ? 'ok' : 'neu',
    stateLabel: local && local.battery.status !== 'supported' ? 'Privacy+' : 'Live',
    needsAttention: false,
    isMissing: false,
    isLive: local?.battery.status === 'supported',
  });

  // 8. Input & media capabilities
  items.push({
    id: 'input_hw',
    group: 'device',
    groupLabel: 'Device & Hardware',
    label: 'Input, Codecs & Peripherals',
    value: local
      ? [
          local.input.primaryPointer === 'coarse' ? 'Touch-primary' : 'Pointer / Mouse',
          local.input.maxTouchPoints > 0 ? `${local.input.maxTouchPoints} touch points` : '0 touch points',
          local.capabilities.av1HwDecode === true ? 'AV1 HW decode' : null,
          local.capabilities.hevcHwDecode === true ? 'HEVC HW decode' : null,
          local.capabilities.passkeyAvailable === true ? 'Passkey ready' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'matchMedia(pointer) · mediaCapabilities · enumerateDevices · WebAuthn',
    detail: local
      ? `Measured scrollbar width: ${local.input.scrollbarWidthPx ?? 'unknown'}px; enumerated media slots (without permission prompt): cameras ${local.capabilities.cameras ?? 'n/a'}, microphones ${local.capabilities.microphones ?? 'n/a'}, speakers ${local.capabilities.speakers ?? 'n/a'}${
          local.capabilities.storageQuotaGb !== null
            ? `; estimated storage quota ~${local.capabilities.storageQuotaGb} GB.`
            : '.'
        }`
      : 'Reading media capabilities and input hardware.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
  });

  // 9. Browser engine
  items.push({
    id: 'browser',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'Browser Engine & Modern Features',
    value: local
      ? `${local.browserSignals.browserLabel} · ${local.integrity.jsEngine} (ES ${local.integrity.jsFeatureScore}/${local.integrity.jsFeatureTotal} · CSS ${local.integrity.cssFeatureScore}/${local.integrity.cssFeatureTotal})`
      : '—',
    source: 'NavigatorUAData · JS/CSS Feature Detection',
    detail: local
      ? `Assessed via live engine behavior and modern JS/CSS capability probes rather than brittle static version tables. Cookies: ${local.browserSignals.cookieEnabled ? 'enabled' : 'disabled'}.`
      : 'Reading browser engine traits.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // 10. Languages
  const langAligned = dossier.languageAlignment?.status === 'aligned';
  const langMismatch = dossier.languageAlignment?.status === 'mismatch';
  items.push({
    id: 'lang',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'Preferred Languages',
    value: local
      ? local.locale.languages.length > 0
        ? local.locale.languages.slice(0, 3).join(' · ')
        : local.locale.intlLocale || 'Unspecified'
      : '—',
    source: 'navigator.languages · Intl.DateTimeFormat',
    detail: langAligned
      ? 'Primary browser language aligns with typical languages observed in your exit region.'
      : langMismatch
        ? 'Primary browser language differs from the dominant language of your exit region — common for travelers, expats, and multilingual setups.'
        : 'Browser interface language preference. Keeping your native UI language across regions is completely normal.',
    boundaryNote: 'UI language is a personal preference and does not identify nationality or location.',
    state: langAligned ? 'ok' : 'neu',
    stateLabel: langAligned ? 'Aligned' : 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // 11. Viewport
  items.push({
    id: 'window',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'Viewport Size',
    value: local ? `${local.screen.innerWidth} × ${local.screen.innerHeight}` : '—',
    source: 'window.innerWidth × innerHeight',
    detail: 'Current visible CSS viewport dimensions. Websites receive resize events continuously as you drag the browser window.',
    state: 'live',
    stateLabel: 'Live',
    needsAttention: false,
    isMissing: false,
    isLive: true,
    countsTowardMeter: true,
  });

  // 12. Color scheme & gamut
  items.push({
    id: 'scheme',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'OS Appearance & Color Gamut',
    value: local
      ? [
          local.display.colorScheme === 'dark'
            ? 'Dark'
            : local.display.colorScheme === 'light'
              ? 'Light'
              : 'No preference',
          local.display.colorGamut !== 'unknown' ? local.display.colorGamut.toUpperCase() : null,
          local.display.hdr ? 'HDR' : null,
          local.display.reducedMotion ? 'Reduced motion' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'prefers-color-scheme · color-gamut · dynamic-range',
    detail: local
      ? `Websites read your OS-level dark/light preference independently from any site theme switch. Measured default font size: ${local.display.defaultFontSizePx ?? 16}px.`
      : 'Reading display and accessibility preferences.',
    state: 'live',
    stateLabel: 'Live',
    needsAttention: false,
    isMissing: false,
    isLive: true,
    countsTowardMeter: true,
  });

  // 13. Ad blocker & visible extensions
  items.push({
    id: 'adblock_ext',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'Ad Blocker & Visible Extensions',
    value: local
      ? [
          local.adblockDetected === true
            ? 'Ad blocker detected (local DOM bait)'
            : local.adblockDetected === false
              ? 'No DOM ad blocker detected'
              : 'Not checked',
          local.extensions.detectedNames.length > 0
            ? `Visible hooks: ${local.extensions.detectedNames.join(' / ')}`
            : 'No global extension hooks detected',
        ].join(' · ')
      : '—',
    source: 'Local DOM bait (0 external requests) · Public window/DOM markers',
    detail:
      'Checks a hidden local DOM element and public objects injected into this page. Zero requests are sent to ad domains or chrome-extension:// URLs.',
    state: local?.adblockDetected === true ? 'ok' : 'neu',
    stateLabel: local?.adblockDetected === true ? 'Active' : 'Readable',
    needsAttention: false,
    isMissing: false,
  });

  // 14. Consistency & anti-tamper
  const integrityNeedsAttention = Boolean(
    local &&
      (local.integrity.iframeTamperDetected ||
        local.browserSignals.platformConsistency === 'mismatch' ||
        local.browserSignals.webdriver ||
        local.browserSignals.headlessHints.length > 0),
  );
  items.push({
    id: 'integrity',
    group: 'browser',
    groupLabel: 'Browser & Runtime',
    label: 'Browser Consistency & Tamper Check',
    value: !local
      ? '—'
      : integrityNeedsAttention
        ? [
            local.integrity.iframeTamperDetected ? 'Prototype override detected' : null,
            local.browserSignals.platformConsistency === 'mismatch' ? 'UA/Platform mismatch' : null,
            local.browserSignals.webdriver ? 'webdriver=true' : null,
            local.browserSignals.headlessHints.length > 0
              ? `Automation hints (${local.browserSignals.headlessHints.join('/')})`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : '0 internal overrides or automation flags',
    source: 'Clean iframe prototype comparison · UA/Platform check · webdriver',
    detail: !local
      ? 'Checking internal browser consistency.'
      : integrityNeedsAttention
        ? 'Detected an inconsistency across native prototypes, UA/platform tokens, or automation flags — typically caused by spoofing add-ons or browser automation.'
        : 'Main-thread methods match a clean iframe prototype, UA aligns with platform tokens, and no automation markers were observed.',
    state: integrityNeedsAttention ? 'warn' : 'ok',
    stateLabel: integrityNeedsAttention ? 'Attention' : 'Consistent',
    needsAttention: integrityNeedsAttention,
    isMissing: false,
  });

  // 15. Entropy & protection shield
  items.push({
    id: 'entropy',
    group: 'fingerprint',
    groupLabel: 'Fingerprint & Entropy',
    label: 'Local Estimated Entropy & Shield',
    value: local
      ? `~${local.entropy.entropyBits.toFixed(1)} bits · ${formatProtectionLabelEn(local.entropy.protectionKind)}`
      : '—',
    source: 'Local public-prior model (0 fingerprint bytes uploaded)',
    detail: local
      ? `Estimated uniqueness ~1 in ${local.entropy.cohortDenominator.toLocaleString('en-US')}. Top contributors: ${
          local.entropy.topContributors
            .map((c) => `${formatEntropyContributorEn(c.id)} (+${c.bits} bits)`)
            .join(', ') || 'none'
        }. Computed locally from public browser distribution priors with no visitor database.`
      : 'Estimating local fingerprint entropy.',
    boundaryNote:
      'Higher entropy means a more distinctive software/hardware combination — not a security flaw or account risk. Randomized render shields are weighted at 0 bits.',
    state: local?.entropy.isProtected ? 'ok' : 'neu',
    stateLabel: local?.entropy.isProtected ? 'Protected' : 'Local est.',
    needsAttention: false,
    isMissing: false,
  });

  // 16. FPID & HWID
  items.push({
    id: 'fpid_hwid',
    group: 'fingerprint',
    groupLabel: 'Fingerprint & Entropy',
    label: 'Local Fingerprint & Hardware Short Codes',
    value: local ? `${local.fpid} · Hardware ${local.hwid}` : '—',
    source: 'Local SHA-256 (Canvas · WebGL · Audio · Hardware traits)',
    detail: local
      ? `Two Canvas renders were ${
          local.browserSignals.canvasConsistent === false
            ? 'randomized (protection active)'
            : local.browserSignals.canvasConsistent === true
              ? 'byte-identical'
              : 'not read'
        }; offline AudioContext renders were ${
          local.browserSignals.audioConsistent === false
            ? 'randomized (protection active)'
            : local.browserSignals.audioConsistent === true
              ? 'identical'
              : 'not read'
        }. Both codes stay strictly in local memory and are excluded from redacted share cards.`
      : 'Computing local short hashes.',
    state: local?.entropy.isProtected ? 'ok' : 'neu',
    stateLabel: 'Local only',
    needsAttention: false,
    isMissing: false,
  });

  // 17. Fonts
  const devFonts = local ? extractThirdPartyDevFontsEn(local) : [];
  items.push({
    id: 'fonts',
    group: 'fingerprint',
    groupLabel: 'Fingerprint & Entropy',
    label: 'Installed Font Probing',
    value: local
      ? local.fonts.supported
        ? `${local.fonts.detected.length} / ${local.fonts.probedCount} fonts matched${
            devFonts.length > 0 ? ` · ${devFonts.length} coding font${devFonts.length > 1 ? 's' : ''}` : ''
          }`
        : 'Canvas font width probing restricted'
      : '—',
    source: 'Canvas measureText baseline (no Local Font Access prompt)',
    detail: local
      ? local.fonts.detected.length > 0
        ? `Sample matched fonts: ${local.fonts.detected.slice(0, 10).join(', ')}${local.fonts.detected.length > 10 ? ', ...' : ''}. No system font permission prompt was requested.`
        : 'No distinct font width deltas were observed from the curated set.'
      : 'Comparing common font width baselines.',
    state: 'neu',
    stateLabel: 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
    cta: devFonts.length > 0 ? { label: 'Run Claude & CLI exit check →', href: '/en/claude' } : null,
  });

  // 18. Storage traces
  items.push({
    id: 'storage_traces',
    group: 'fingerprint',
    groupLabel: 'Fingerprint & Entropy',
    label: '4 Local Storage Persistence Channels',
    value: local
      ? local.storageTraces.presentCount > 0
        ? `Demo marker active in ${local.storageTraces.presentCount} / ${local.storageTraces.supportedCount} channels`
        : `${local.storageTraces.supportedCount} channels writable · 0 markers stored`
      : '—',
    source: 'localStorage · IndexedDB · CacheStorage · window.name',
    detail:
      'Modern browsers expose multiple independent client storage layers. Clearing only Cookies or localStorage can let a marker repopulate from the remaining channels. Test or wipe all 4 locally below.',
    state: 'neu',
    stateLabel:
      local && local.storageTraces.presentCount > 0
        ? `${local.storageTraces.presentCount} active`
        : 'Controllable',
    needsAttention: false,
    isMissing: false,
  });

  // 19. Exit IP geolocation
  const exitPlaceEn = formatExitPlaceEn(dossier, ipReport);
  const hanOrCjkRe = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
  const safeAsnOrgEn =
    ipReport?.asn.org && !hanOrCjkRe.test(ipReport.asn.org)
      ? ipReport.asn.org
      : ipReport?.asn.asn
        ? `AS${ipReport.asn.asn}`
        : 'Unknown ASN';
  const geoSourceCount = ipReport?.geo.sourceCount ?? ipReport?.geo.sources.length ?? 0;
  const geoConsistent = Boolean(ipReport && geoSourceCount >= 2 && !ipReport.geo.hasDiscrepancy);
  items.push({
    id: 'ip',
    group: 'network',
    groupLabel: 'Network & IP Risk',
    label: 'Exit Geolocation',
    value: !ipReport
      ? networkLoading
        ? 'Checking…'
        : 'Unavailable'
      : exitPlaceEn || 'Unknown Region',
    source: ipReport
      ? `IP Geo · ${geoSourceCount || 1} source${(geoSourceCount || 1) > 1 ? 's' : ''}${
          ipReport.geo.discrepancyLevel === 'country' ? ' (country split)' : ''
        }`
      : 'IP Geo',
    detail: ipReport
      ? ipReport.geo.discrepancyLevel === 'country'
        ? 'Geolocation databases disagree on the exit country, so city precision is omitted. IP geolocation reflects the network exit node, not your physical address.'
        : `Public exit IP (${maskIpAddress(ipReport.ip)}) resolves to ${exitPlaceEn || 'Unknown Region'}, announced by ${safeAsnOrgEn}.`
      : networkLoading
        ? 'Checking public exit geolocation via IPQC read-only API…'
        : 'Exit geolocation data was not returned; click Re-scan to retry.',
    state: geoConsistent ? 'ok' : ipReport?.geo.discrepancyLevel === 'country' ? 'warn' : 'neu',
    stateLabel: !ipReport
      ? networkLoading
        ? 'Checking'
        : 'Pending'
      : geoConsistent
        ? 'Agreed'
        : ipReport.geo.discrepancyLevel === 'country'
          ? 'Split'
          : 'Readable',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
    cta: { label: 'Open full 15+ source IP Purity Audit →', href: '/en' },
  });

  // 20. IP Purity & network role
  const isNonResidential = Boolean(
    ipReport && (ipReport.ipType === 'datacenter' || ipReport.ipType === 'isp_unverified'),
  );
  const ipLowPurity = Boolean(ipReport && ipReport.score.value !== null && ipReport.score.value < 50);
  const gradeLabelEn = formatGradeLabelEn(ipReport, networkLoading);
  const directBlHits = getDirectBlacklistHitCount(ipReport);
  const extAbuseOnly = isExternalAbuseOnly(ipReport);
  const { answered: dnsblAnswered, failed: dnsblFailed } = getLiveDnsblCoverage(ipReport);
  const blDetailPart =
    directBlHits > 0
      ? `blacklist hits: ${directBlHits}`
      : extAbuseOnly
        ? dnsblAnswered === 0
          ? 'external abuse flag (live blacklist checks unanswered)'
          : dnsblFailed > 0
            ? `external abuse flag (0 listed across ${dnsblAnswered} replied, ${dnsblFailed} failed)`
            : `external abuse flag (0 listed across ${dnsblAnswered} replied)`
        : dnsblAnswered === 0
          ? 'live blacklist checks unanswered'
          : dnsblFailed > 0
            ? `blacklists: 0 listed across ${dnsblAnswered} replied (${dnsblFailed} failed)`
            : `blacklists: 0 listed across ${dnsblAnswered} replied`;
  items.push({
    id: 'ip_purity',
    group: 'network',
    groupLabel: 'Network & IP Risk',
    label: 'IP Purity & Network Type',
    value: !ipReport
      ? networkLoading
        ? 'Checking…'
        : 'Unavailable'
      : `${ipReport.score.value !== null ? `${ipReport.score.value} / 100 (${gradeLabelEn})` : gradeLabelEn} · ${formatIpTypeEn(ipReport.ipType, ipReport.ipTypeLabel)}`,
    source: 'IPQC 15+ Source Transparent Purity Engine',
    detail: ipReport
      ? `${formatNativeStatusEn(ipReport)}; ${blDetailPart}; /24 neighbor abuse ratio: ${Math.round((ipReport.neighbor.ratio ?? 0) * 100)}%.`
      : networkLoading
        ? 'Evaluating blacklists, /24 subnet neighbors, and RIR ownership in parallel…'
        : 'IP purity report unavailable.',
    state: !ipReport
      ? 'neu'
      : ipLowPurity
        ? 'bad'
        : ipReport.score.value !== null && ipReport.score.value >= 80
          ? 'ok'
          : 'neu',
    stateLabel: !ipReport ? (networkLoading ? 'Checking' : 'Pending') : ipLowPurity ? 'Attention' : gradeLabelEn,
    needsAttention: ipLowPurity,
    isMissing: false,
    cta: isNonResidential
      ? { label: 'Verify residential ISP status →', href: '/en/residential-ip-check' }
      : { label: 'View itemized purity breakdown →', href: '/en' },
  });

  // 21. WebRTC
  const rtcData = scan.webrtc?.data;
  const rtcNoticeReason = rtcData?.noticeReason as string | null | undefined;
  const rtcIsFamilyMismatch = rtcNoticeReason === 'protocol_family_mismatch';
  const rtcHasDomestic = Boolean(rtcData?.hasDomesticLeak);
  const rtcGlobalIps = rtcData?.globalStunIps ?? [];
  const webrtcNeedsAttention = !rtcIsFamilyMismatch && scan.webrtc?.status === 'critical';
  const rtcSummaryEn = !scan.webrtc
    ? networkLoading
      ? 'Checking…'
      : 'Unavailable'
    : rtcIsFamilyMismatch
      ? 'Different IP families (HTTP IPv4 vs WebRTC IPv6); direct comparison is inconclusive.'
      : scan.webrtc.status === 'critical'
        ? 'Additional same-family public IP exposed via WebRTC'
        : scan.webrtc.status === 'ok'
          ? 'No cross-exit WebRTC leak detected'
          : rtcNoticeReason === 'domestic_stun_with_global_match'
            ? 'Regional STUN returned another public IP; global STUN matched the HTTP exit.'
            : rtcNoticeReason === 'domestic_stun_no_global_response' ||
                rtcNoticeReason === 'domestic_stun_without_global_echo'
              ? 'Regional STUN returned another public IP; global STUN did not reply.'
              : rtcNoticeReason === 'empty_http_exit_list'
                ? 'STUN returned a public candidate, but no HTTP exit IP was available for comparison.'
                : rtcHasDomestic
                  ? rtcGlobalIps.length > 0
                    ? 'Regional STUN returned another public IP; global STUN matched the HTTP exit.'
                    : 'Regional STUN returned another public IP; global STUN did not reply.'
                  : 'No public WebRTC candidate exposed (mDNS or blocked).';
  const rtcDetailEn = !scan.webrtc
    ? 'Compares WebRTC STUN ICE candidates against your HTTP public exit address.'
    : rtcIsFamilyMismatch
      ? 'Different IP families (HTTP IPv4 vs WebRTC IPv6); direct comparison is inconclusive.'
      : scan.webrtc.status === 'critical'
        ? 'STUN ICE candidates returned a different public IP in the same IP family compared with your HTTP exit.'
        : rtcNoticeReason === 'domestic_stun_with_global_match' ||
            (rtcHasDomestic && rtcGlobalIps.length > 0)
          ? 'Global STUN matched your HTTP exit while a regional STUN server observed another public IP (common under regional split routing).'
          : rtcNoticeReason === 'domestic_stun_no_global_response' ||
              rtcNoticeReason === 'domestic_stun_without_global_echo' ||
              rtcHasDomestic
            ? 'A regional STUN server observed another public IP, while global STUN probes did not reply for cross-comparison.'
            : 'Checked multiple STUN responders for same-family public IP leaks. Local mDNS obfuscated hostnames are treated as safe.';
  items.push({
    id: 'webrtc',
    group: 'network',
    groupLabel: 'Network & IP Risk',
    label: 'WebRTC Address Comparison',
    value: rtcSummaryEn,
    source: 'Multi-region WebRTC STUN probes',
    detail: rtcDetailEn,
    boundaryNote: webrtcNeedsAttention
      ? 'Review your browser WebRTC IP handling policy (e.g. disable non-proxied UDP or keep default mDNS concealment).'
      : 'Normal mDNS hostnames and blocked STUN probes are never flagged as leaks.',
    state: !scan.webrtc
      ? 'neu'
      : webrtcNeedsAttention
        ? 'bad'
        : !rtcIsFamilyMismatch && scan.webrtc.status === 'ok'
          ? 'ok'
          : 'neu',
    stateLabel: !scan.webrtc
      ? networkLoading
        ? 'Checking'
        : 'Pending'
      : webrtcNeedsAttention
        ? 'Leak'
        : !rtcIsFamilyMismatch && scan.webrtc.status === 'ok'
          ? 'Clean'
          : 'Info',
    needsAttention: webrtcNeedsAttention,
    isMissing: false,
    cta: { label: 'Open dedicated WebRTC & DNS Leak Test →', href: '/en/ip-leak-test' },
  });

  // 22. DNS
  const dnsNeedsAttention = Boolean(scan.dns?.data?.hasLeak === true);
  const dnsSummaryEn = !scan.dns
    ? networkLoading
      ? 'Checking…'
      : 'Unavailable'
    : dnsNeedsAttention
      ? 'Recursive DNS resolver region differs from exit IP'
      : scan.dns.status === 'ok'
        ? 'Resolver aligned or global Anycast DNS'
        : 'Resolver echo unavailable in this session';
  items.push({
    id: 'dns',
    group: 'network',
    groupLabel: 'Network & IP Risk',
    label: 'DNS Resolver Region',
    value: dnsSummaryEn,
    source: 'IPQC Authoritative DNS Observer',
    detail: scan.dns
      ? dnsNeedsAttention
        ? 'The authoritative DNS observer recorded recursive resolver IPs in a different region from your HTTP exit IP.'
        : 'Authoritative DNS lookup verified recursive resolver alignment while exempting standard global Anycast resolvers (Cloudflare, Google, Quad9).'
      : 'Tests recursive DNS egress via unique subdomain queries against IPQC authoritative nameservers.',
    boundaryNote: dnsNeedsAttention
      ? 'Consider enabling encrypted DNS (DoH) or aligning your OS/browser DNS resolver with your active network path.'
      : undefined,
    state: !scan.dns ? 'neu' : dnsNeedsAttention ? 'warn' : scan.dns.status === 'ok' ? 'ok' : 'neu',
    stateLabel: !scan.dns
      ? networkLoading
        ? 'Checking'
        : 'Pending'
      : dnsNeedsAttention
        ? 'Mismatch'
        : scan.dns.status === 'ok'
          ? 'Clean'
          : 'Info',
    needsAttention: dnsNeedsAttention,
    isMissing: false,
    cta: { label: 'Run full IP Leak Test →', href: '/en/ip-leak-test' },
  });

  // 23. Split routing & IPv6 EUI-64
  const splitDetected = Boolean(scan.egress?.data?.splitRoutingDetected);
  items.push({
    id: 'egress_v6',
    group: 'network',
    groupLabel: 'Network & IP Risk',
    label: 'Multi-Endpoint Routing & IPv6',
    value: !scan.egress?.data
      ? dossier.ipv6Eui64.checked
        ? dossier.ipv6Eui64.hasEui64Mac
          ? 'IPv6 contains EUI-64 MAC interface bits'
          : 'IPv6 uses privacy/random interface ID'
        : networkLoading
          ? 'Checking…'
          : 'Standard'
      : [
          splitDetected ? 'Split routing observed (neutral)' : 'Single consistent exit',
          dossier.ipv6Eui64.checked
            ? dossier.ipv6Eui64.hasEui64Mac
              ? 'IPv6 EUI-64 bit detected'
              : 'IPv6 privacy address OK'
            : 'No public IPv6 detected',
        ].join(' · '),
    source: 'Multi-site egress probe · RFC 4291 EUI-64 inspection',
    detail: dossier.ipv6Eui64.hasEui64Mac
      ? 'Public IPv6 address embeds the ff:fe EUI-64 pattern derived from a hardware MAC address. Enabling RFC 4941/8981 temporary privacy addresses is recommended.'
      : 'Standard split routing across regions is recorded neutrally. No hardware MAC exposure was detected in IPv6 interface identifiers.',
    boundaryNote: 'Normal regional split routing is informational only and is not penalized.',
    state: dossier.ipv6Eui64.hasEui64Mac ? 'warn' : 'neu',
    stateLabel: dossier.ipv6Eui64.hasEui64Mac ? 'Attention' : 'Readable',
    needsAttention: dossier.ipv6Eui64.hasEui64Mac,
    isMissing: false,
    cta: { label: 'Inspect IPv6 Dual-Stack Test →', href: '/en/ipv6-test' },
  });

  // 24. Missing: Geolocation
  items.push({
    id: 'missing_geo',
    group: 'missing',
    groupLabel: 'Not Read (Protected)',
    label: 'Precise GPS / Coordinates',
    value: 'Permission not requested',
    source: 'Geolocation API',
    detail: `This page never triggers a location permission prompt (current state: ${
      local?.browserSignals.geolocationPermission ?? 'unsupported'
    }). The exit region shown above comes strictly from your public IP.`,
    boundaryNote: 'Other websites can still ask for permission — always review browser prompts carefully.',
    state: 'missing',
    stateLabel: 'Not read',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: true,
  });

  // 25. Missing: Camera & Mic
  items.push({
    id: 'missing_av',
    group: 'missing',
    groupLabel: 'Not Read (Protected)',
    label: 'Camera & Microphone Streams',
    value: 'Permission not requested',
    source: 'MediaDevices.getUserMedia()',
    detail:
      'This page never asks for camera video, microphone audio, or exact peripheral model labels.',
    boundaryNote: 'Modern browsers block media capture unless you explicitly grant permission.',
    state: 'missing',
    stateLabel: 'Not read',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: true,
  });

  // 26. Missing: Identity
  items.push({
    id: 'missing_identity',
    group: 'missing',
    groupLabel: 'Not Read (Protected)',
    label: 'Real Name, Age & Account Identity',
    value: 'Not exposed by browsers',
    source: 'Web Platform Privacy Boundary',
    detail:
      'Standard browser APIs cannot read your legal name, age, phone number, or signed-in accounts. Cross-site trackers link sessions indirectly via cookies, logins, or high-entropy hardware traits.',
    state: 'missing',
    stateLabel: 'Not read',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: false,
  });

  return items;
}

export function buildEnglishPosterData(
  dossier: FingerprintDossier,
  options?: { hideDeviceDetails?: boolean },
): RedactedPosterData {
  const local = dossier.meta.localSnapshot;
  const hideDevice = Boolean(options?.hideDeviceDetails);
  const crossDay =
    dossier.dualClock.status === 'cross-day-ahead' ||
    dossier.dualClock.status === 'cross-day-behind';
  const hasClockDiff = crossDay || dossier.dualClock.status === 'same-day-diff';
  const hasLeak = dossier.verdictCode === 'cross_border_leak';
  const isProtected = Boolean(local?.entropy.isProtected);

  let badge = 'Local Profile';
  let accentKind: RedactedPosterData['accentKind'] = 'neutral';
  if (hasLeak) {
    badge = 'Check Needed';
    accentKind = 'bad';
  } else if (hasClockDiff) {
    badge = 'Dual Timezone';
    accentKind = 'warn';
  } else if (isProtected) {
    badge = 'Privacy Shield';
    accentKind = 'ok';
  } else if (dossier.dualClock.status === 'same-zone') {
    badge = 'Direct Sync';
    accentKind = 'ok';
  } else if (dossier.meta.ipScore !== null) {
    badge = 'IP Audited';
    accentKind = 'neutral';
  }

  const osShort = formatOsShortEn(local);
  const isMulti = Boolean(local?.screen.isExtended);
  const isHighRes = Boolean(
    local && Math.max(local.screen.physicalWidth, local.screen.physicalHeight) >= 2500,
  );
  const hasDevFonts = Boolean(local && extractThirdPartyDevFontsEn(local).length > 0);

  let titleLead = formatVerdictEn(dossier);
  let titleRest = hideDevice ? 'Redacted Visitor' : `${osShort} Visitor`;
  if (hasLeak) {
    titleLead = 'Check Needed';
    titleRest = hideDevice ? 'Privacy Dossier' : `${osShort} Dossier`;
  } else if (hasClockDiff) {
    titleLead = 'Dual Timezone';
    titleRest = hideDevice
      ? 'Cross-Region Visitor'
      : `${isMulti ? 'Multi-Screen ' : isHighRes ? 'HiDPI ' : ''}${osShort} Visitor`;
  } else if (isProtected) {
    titleLead = 'Shield Active';
    titleRest = hideDevice ? 'Protected Visitor' : `${osShort} Visitor`;
  } else if (!hideDevice && isMulti) {
    titleLead = 'Multi-Screen';
    titleRest = hasDevFonts ? `Coding ${osShort} Setup` : `${osShort} Desktop`;
  } else if (!hideDevice && hasDevFonts) {
    titleLead = 'Coding Fonts';
    titleRest = `${osShort} Developer`;
  }

  // Line 1
  const line1: PosterLineSegment[] = [];
  if (hideDevice) {
    line1.push(
      { text: 'Read my ', kind: 'plain' },
      { text: 'display scale & UI prefs', kind: 'fact' },
      { text: ' with ', kind: 'plain' },
      { text: local?.display.colorScheme === 'dark' ? 'dark mode' : 'light mode', kind: 'fact' },
      { text: ' active.', kind: 'plain' },
    );
  } else {
    const screenNoun = isMulti
      ? 'multiple monitors'
      : isHighRes
        ? 'a HiDPI display'
        : local?.deviceModel.category === 'mobile'
          ? 'a mobile touch screen'
          : 'a desktop display';
    line1.push(
      { text: `Spotted my ${osShort} on `, kind: 'plain' },
      { text: screenNoun, kind: 'fact' },
    );
    if (local?.battery.status === 'supported' && local.battery.charging !== null) {
      line1.push(
        { text: ', currently ', kind: 'plain' },
        { text: local.battery.charging ? 'charging' : 'on battery', kind: 'fact' },
        { text: '.', kind: 'plain' },
      );
    } else if (local?.battery.status !== 'supported') {
      line1.push(
        { text: ', with ', kind: 'plain' },
        { text: 'Battery API blocked', kind: 'fact' },
        { text: '.', kind: 'plain' },
      );
    } else {
      line1.push(
        { text: ', in ', kind: 'plain' },
        { text: local?.display.colorScheme === 'dark' ? 'dark mode' : 'light mode', kind: 'fact' },
        { text: '.', kind: 'plain' },
      );
    }
  }

  // Line 2
  const line2: PosterLineSegment[] = [];
  if (isProtected) {
    line2.push(
      { text: 'Browser enabled ', kind: 'plain' },
      { text: 'fingerprint randomization', kind: 'fact' },
      { text: ', neutralizing ', kind: 'plain' },
      { text: 'render tracking', kind: 'fact' },
      { text: '.', kind: 'plain' },
    );
  } else if (local?.adblockDetected && hasDevFonts && !hideDevice) {
    line2.push(
      { text: 'Running an ', kind: 'plain' },
      { text: 'ad blocker', kind: 'fact' },
      { text: ', yet recognized by local ', kind: 'plain' },
      { text: 'coding fonts', kind: 'fact' },
      { text: '.', kind: 'plain' },
    );
  } else if (local?.adblockDetected) {
    line2.push(
      { text: 'Running an ', kind: 'plain' },
      { text: 'ad blocker', kind: 'fact' },
      { text: ', with ', kind: 'plain' },
      { text: 'no render shield', kind: 'fact' },
      { text: ' observed.', kind: 'plain' },
    );
  } else if (hasDevFonts && !hideDevice) {
    line2.push(
      { text: 'Even without cookies, ', kind: 'plain' },
      { text: 'GPU render & coding fonts', kind: 'fact' },
      { text: ' stay stable.', kind: 'plain' },
    );
  } else {
    line2.push(
      { text: 'Even in private windows, ', kind: 'plain' },
      { text: 'render & font traits', kind: 'fact' },
      { text: ' remain consistent.', kind: 'plain' },
    );
  }

  // Line 3
  const line3: PosterLineSegment[] = [];
  const ipGradeEn =
    dossier.meta.ipGrade && dossier.meta.ipGrade !== 'none'
      ? formatPurityGradeEn(dossier.meta.ipGrade).label
      : dossier.networkLoading
        ? 'Checking'
        : 'Pending';

  if (hasLeak) {
    line3.push(
      { text: 'Network checks flagged a ', kind: 'plain' },
      { text: 'channel or tamper issue', kind: 'accent' },
      { text: ' to review.', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'cross-day-ahead') {
    line3.push(
      { text: 'My exit IP is still in ', kind: 'plain' },
      { text: 'yesterday', kind: 'accent' },
      { text: ', while my browser is in ', kind: 'plain' },
      { text: 'today', kind: 'accent' },
      { text: '.', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'cross-day-behind') {
    line3.push(
      { text: 'My exit IP is already in ', kind: 'plain' },
      { text: 'tomorrow', kind: 'accent' },
      { text: ', while my browser is in ', kind: 'plain' },
      { text: 'today', kind: 'accent' },
      { text: '.', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'same-day-diff') {
    line3.push(
      { text: 'Exit and browser differ by ', kind: 'plain' },
      { text: dossier.dualClock.bridgeLabel, kind: 'accent' },
      { text: ', with no channel leak.', kind: 'plain' },
    );
  } else if (dossier.dualClock.status === 'same-zone' && dossier.meta.ipScore !== null) {
    line3.push(
      { text: 'Clocks ', kind: 'plain' },
      { text: 'in sync', kind: 'accent' },
      { text: ', exit IP scored ', kind: 'plain' },
      { text: `${dossier.meta.ipScore}/100 · ${ipGradeEn}`, kind: 'accent' },
      { text: '.', kind: 'plain' },
    );
  } else if (dossier.meta.ipScore !== null) {
    line3.push(
      { text: 'Exit IP scored ', kind: 'plain' },
      { text: `${dossier.meta.ipScore}/100 (${ipGradeEn})`, kind: 'accent' },
      { text: ', ', kind: 'plain' },
      { text: '0 bytes uploaded', kind: 'accent' },
      { text: '.', kind: 'plain' },
    );
  } else {
    line3.push(
      { text: 'Every browser signal computed ', kind: 'plain' },
      { text: '100% locally', kind: 'accent' },
      { text: ' · ', kind: 'plain' },
      { text: '0 uploaded', kind: 'accent' },
      { text: '.', kind: 'plain' },
    );
  }

  const tags: string[] = [];
  if (!hideDevice && isMulti) tags.push('Multi-Monitor');
  else if (!hideDevice && isHighRes) tags.push('HiDPI Display');
  else tags.push(hideDevice ? 'Redacted' : `${osShort} Device`);

  if (isProtected) tags.push('Shield Active');
  else if (!hideDevice && hasDevFonts) tags.push('Coding Fonts');
  else if (local?.adblockDetected) tags.push('Ad Blocker');
  else tags.push('Local Entropy');

  if (hasLeak) tags.push('Check Needed');
  else if (hasClockDiff) tags.push(crossDay ? 'Cross-Day Diff' : 'Timezone Diff');
  else if (dossier.dualClock.status === 'same-zone') tags.push('Clocks Synced');
  else tags.push('Zero Upload');

  const readableSignals = countReadableSignals(dossier);
  const ipTierIndex =
    dossier.meta.ipGrade && dossier.meta.ipGrade !== 'none'
      ? tierIndexOfGrade(dossier.meta.ipGrade)
      : null;

  return {
    badge,
    accentKind,
    titleLead,
    titleRest,
    lines: [line1, line2, line3],
    tags: tags.slice(0, 3),
    readableSignals,
    alertTicks: Math.min(6, dossier.alertCount),
    entropyLabel: dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)}` : '—',
    ipScore: dossier.meta.ipScore,
    ipGradeLabel: ipGradeEn,
    ipTierIndex,
    mrzCode: dossier.mrzCompactLine,
  };
}

export function buildEnglishMarkdown(
  dossier: FingerprintDossier,
  options?: { hideDeviceDetails?: boolean },
): string {
  const poster = buildEnglishPosterData(dossier, options);
  const lines = poster.lines.map(
    (segs, idx) => `0${idx + 1} · ${segs.map((s) => s.text).join('')}`,
  );
  const scoreLine =
    poster.ipScore !== null
      ? `${poster.ipScore}/100 (${poster.ipGradeLabel})`
      : poster.ipGradeLabel;

  return [
    `### What Websites See About Me · ${poster.titleLead} · ${poster.titleRest}`,
    '',
    ...lines,
    '',
    `Readable signals: **${poster.readableSignals}** · Local entropy: **${poster.entropyLabel} bits** · IP Purity: **${scoreLine}**`,
    '',
    '_Generated 100% locally by [IPQC Browser Fingerprint Test](https://ipqc.cc/en/browser-fingerprint-test) (0 fingerprint bytes uploaded)_',
  ].join('\n');
}

export function buildEnglishVsPayload(dossier: FingerprintDossier): VsComparePayload {
  const local = dossier.meta.localSnapshot;
  const gradeEn =
    dossier.meta.ipGrade && dossier.meta.ipGrade !== 'none'
      ? formatPurityGradeEn(dossier.meta.ipGrade).label
      : '';
  return {
    v: 1,
    verdict: formatVerdictEn(dossier),
    clock:
      dossier.dualClock.status === 'same-zone'
        ? 'Synced'
        : dossier.dualClock.bridgeLabel || 'Not compared',
    entropy: dossier.entropy ? `~${dossier.entropy.entropyBits.toFixed(1)} bits` : '—',
    shield: local?.entropy.isProtected ? 'Randomized' : 'None detected',
    purity:
      dossier.meta.ipScore !== null
        ? `${dossier.meta.ipScore} / 100 · ${gradeEn}`.trim()
        : 'Pending',
    alerts: dossier.alertCount,
    readable: countReadableSignals(dossier),
  };
}
