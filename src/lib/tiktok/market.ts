/**
 * Pure TikTok market, exit-country, timezone offset, and language alignment helpers.
 * No React, DOM, network requests, or Date.now() calls.
 */
import {
  getTimezoneOffsetMinutes,
  MULTILINGUAL_COUNTRY_MAP,
} from '@/lib/probes/locale-alignment';
import type { IpReport } from '@/types/ipqc';
import type { CountryCheck, LookupInput, SelfInput, ZoneCheck } from './rules';

export interface MarketMeta {
  code: string;
  zh: string;
  en: string;
  timeZones: readonly string[];
}

export const TARGET_MARKETS: readonly MarketMeta[] = [
  { code: 'US', zh: '美国 (US)', en: 'United States (US)', timeZones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'] },
  { code: 'GB', zh: '英国 (GB)', en: 'United Kingdom (GB)', timeZones: ['Europe/London'] },
  { code: 'JP', zh: '日本 (JP)', en: 'Japan (JP)', timeZones: ['Asia/Tokyo'] },
  { code: 'SG', zh: '新加坡 (SG)', en: 'Singapore (SG)', timeZones: ['Asia/Singapore'] },
  { code: 'MY', zh: '马来西亚 (MY)', en: 'Malaysia (MY)', timeZones: ['Asia/Kuala_Lumpur'] },
  { code: 'TH', zh: '泰国 (TH)', en: 'Thailand (TH)', timeZones: ['Asia/Bangkok'] },
  { code: 'VN', zh: '越南 (VN)', en: 'Vietnam (VN)', timeZones: ['Asia/Ho_Chi_Minh'] },
  { code: 'ID', zh: '印度尼西亚 (ID)', en: 'Indonesia (ID)', timeZones: ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'] },
  { code: 'PH', zh: '菲律宾 (PH)', en: 'Philippines (PH)', timeZones: ['Asia/Manila'] },
  { code: 'DE', zh: '德国 (DE)', en: 'Germany (DE)', timeZones: ['Europe/Berlin'] },
  { code: 'FR', zh: '法国 (FR)', en: 'France (FR)', timeZones: ['Europe/Paris'] },
  { code: 'BR', zh: '巴西 (BR)', en: 'Brazil (BR)', timeZones: ['America/Sao_Paulo', 'America/Manaus', 'America/Noronha'] },
  { code: 'CA', zh: '加拿大 (CA)', en: 'Canada (CA)', timeZones: ['America/St_Johns', 'America/Halifax', 'America/Toronto', 'America/Winnipeg', 'America/Edmonton', 'America/Vancouver'] },
  { code: 'AU', zh: '澳大利亚 (AU)', en: 'Australia (AU)', timeZones: ['Australia/Perth', 'Australia/Darwin', 'Australia/Adelaide', 'Australia/Sydney'] },
];

export const FEATURED_MARKET_CODES = new Set(TARGET_MARKETS.map((m) => m.code));

/** Additional country/region codes rendered only after mount to keep SSR word count lean. */
export const EXTENDED_MARKET_CODES: readonly string[] = [
  'AE', 'AR', 'AT', 'BD', 'BE', 'BG', 'BH', 'CH', 'CL', 'CN', 'CO', 'CZ', 'DK', 'EG',
  'ES', 'FI', 'GR', 'HK', 'HR', 'HU', 'IE', 'IL', 'IN', 'IT', 'JO', 'KE', 'KH',
  'KR', 'KW', 'KZ', 'LA', 'LK', 'LT', 'LU', 'LV', 'MA', 'MM', 'MX', 'NG', 'NL',
  'NO', 'NZ', 'OM', 'PE', 'PK', 'PL', 'PT', 'QA', 'RO', 'RS', 'RU', 'SA', 'SE',
  'SI', 'SK', 'TR', 'TW', 'UA', 'UZ', 'ZA',
];

const EXTRA_COUNTRY_TIMEZONES: Record<string, readonly string[]> = {
  AE: ['Asia/Dubai'],
  AR: ['America/Argentina/Buenos_Aires'],
  AT: ['Europe/Vienna'],
  BE: ['Europe/Brussels'],
  CH: ['Europe/Zurich'],
  CL: ['America/Santiago'],
  CN: ['Asia/Shanghai'],
  CO: ['America/Bogota'],
  CZ: ['Europe/Prague'],
  DK: ['Europe/Copenhagen'],
  ES: ['Europe/Madrid'],
  FI: ['Europe/Helsinki'],
  HK: ['Asia/Hong_Kong'],
  IE: ['Europe/Dublin'],
  IN: ['Asia/Kolkata'],
  IT: ['Europe/Rome'],
  KR: ['Asia/Seoul'],
  MX: ['America/Mexico_City', 'America/Monterrey', 'America/Tijuana'],
  NL: ['Europe/Amsterdam'],
  NO: ['Europe/Oslo'],
  NZ: ['Pacific/Auckland'],
  PL: ['Europe/Warsaw'],
  PT: ['Europe/Lisbon'],
  RO: ['Europe/Bucharest'],
  RU: ['Europe/Moscow'],
  SA: ['Asia/Riyadh'],
  SE: ['Europe/Stockholm'],
  TR: ['Europe/Istanbul'],
  TW: ['Asia/Taipei'],
  UA: ['Europe/Kyiv'],
  ZA: ['Africa/Johannesburg'],
};

const NON_SINGLE_COUNTRY_CODES = new Set(['', 'XX', 'ZZ', 'T1', 'EU', 'AP', 'A1', 'A2', 'O1']);

export function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || NON_SINGLE_COUNTRY_CODES.has(code)) return null;
  return code;
}

export function isReliableExitCountry(report: Readonly<IpReport>): boolean {
  const cc = normalizeCountryCode(report.geo.primary.countryCode);
  return Boolean(
    cc &&
      (report.geo.sourceCount ?? 0) >= 2 &&
      report.geo.discrepancyLevel !== 'country' &&
      !report.flags.infrastructureKind,
  );
}

export function getCountryTimeZones(code: string): readonly string[] {
  const featured = TARGET_MARKETS.find((m) => m.code === code);
  if (featured) return featured.timeZones;
  return EXTRA_COUNTRY_TIMEZONES[code] ?? [];
}

export function formatOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

export function formatDiffHours(absMinutes: number, en: boolean): string {
  const h = Math.floor(absMinutes / 60);
  const m = absMinutes % 60;
  if (en) {
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }
  if (h > 0 && m > 0) return `${h} 小时 ${m} 分钟`;
  if (h > 0) return `${h} 小时`;
  return `${m} 分钟`;
}

export function extractPrimaryLangBase(lang: string | null | undefined): string | null {
  if (!lang) return null;
  const base = lang.trim().replace(/_/g, '-').split('-')[0]?.toLowerCase();
  return base || null;
}

export function isValidIanaZone(zone: string | null | undefined, atMs: number): zone is string {
  if (!zone || !zone.trim()) return false;
  return getTimezoneOffsetMinutes(zone.trim(), new Date(atMs)) !== null;
}

/** Check whether an IANA timezone is plausibly compatible with the country (when known). */
function isZoneCompatibleWithCountry(zone: string, country: string, atMs: number): boolean {
  const refZones = getCountryTimeZones(country);
  if (refZones.length === 0) return true;
  if (refZones.includes(zone)) return true;
  const zOff = getTimezoneOffsetMinutes(zone, new Date(atMs));
  if (zOff === null) return false;
  return refZones.some((rz) => {
    const rOff = getTimezoneOffsetMinutes(rz, new Date(atMs));
    return rOff !== null && Math.abs(zOff - rOff) <= 60;
  });
}

export function evaluateCountryCheck(
  mode: 'self' | 'lookup',
  market: SelfInput['market'] | LookupInput['market'],
  report: Readonly<IpReport>,
): CountryCheck {
  const exit = normalizeCountryCode(report.geo.primary.countryCode);
  const reliable = isReliableExitCountry(report);

  if (mode === 'self' && market.kind === 'seller') {
    return { exit, target: null, comparison: 'off' };
  }
  if (mode === 'lookup' && market.kind === 'none') {
    return { exit, target: null, comparison: 'off' };
  }
  if (market.kind === 'auto') {
    return { exit, target: exit, comparison: exit ? 'baseline' : 'uncertain' };
  }
  if (market.kind !== 'manual') {
    return { exit, target: null, comparison: 'off' };
  }
  const target = normalizeCountryCode(market.country);
  if (!target) {
    return { exit, target: null, comparison: 'off' };
  }
  if (!exit || !reliable) {
    return { exit, target, comparison: 'uncertain' };
  }
  return {
    exit,
    target,
    comparison: exit === target ? 'same' : 'different',
  };
}

export function evaluateZoneCheck({
  market,
  countryCheck,
  report,
  browserTz,
  browserLang,
  atMs,
}: {
  market: SelfInput['market'];
  countryCheck: CountryCheck;
  report: Readonly<IpReport>;
  browserTz: string | null;
  browserLang: string | null;
  atMs: number;
}): ZoneCheck {
  if (market.kind === 'seller') {
    return {
      basis: 'off',
      referenceZone: null,
      deltaMinutes: null,
      browserOffset: null,
      referenceOffset: null,
      language: 'off',
    };
  }

  const refCountry =
    market.kind === 'manual' ? normalizeCountryCode(market.country) : countryCheck.exit;
  const now = new Date(atMs);
  const browserOffset =
    browserTz && isValidIanaZone(browserTz, atMs)
      ? getTimezoneOffsetMinutes(browserTz.trim(), now)
      : null;

  // Language comparison (reference only, never penalizes alone).
  let language: ZoneCheck['language'] = 'unknown';
  if (refCountry) {
    const expected = MULTILINGUAL_COUNTRY_MAP[refCountry] ?? [];
    const baseLang = extractPrimaryLangBase(browserLang);
    if (baseLang && expected.length > 0) {
      language = expected.includes(baseLang) ? 'typical' : 'other';
    }
  }

  // Country discrepancy pauses automatic timezone comparison to avoid false alarms.
  if (market.kind === 'auto' && report.geo.discrepancyLevel === 'country') {
    return {
      basis: 'unknown',
      referenceZone: null,
      deltaMinutes: null,
      browserOffset,
      referenceOffset: null,
      language,
    };
  }

  if (!refCountry) {
    return {
      basis: 'unknown',
      referenceZone: null,
      deltaMinutes: null,
      browserOffset,
      referenceOffset: null,
      language,
    };
  }

  // Auto mode prefers valid exit timezone when compatible with exit country and no country split.
  const exitTz = report.geo.primary.timezone?.trim() || null;
  if (
    market.kind === 'auto' &&
    exitTz &&
    report.geo.discrepancyLevel !== 'country' &&
    isValidIanaZone(exitTz, atMs) &&
    isZoneCompatibleWithCountry(exitTz, refCountry, atMs)
  ) {
    const refOffset = getTimezoneOffsetMinutes(exitTz, now);
    const deltaMinutes =
      browserOffset !== null && refOffset !== null ? Math.abs(browserOffset - refOffset) : null;
    return {
      basis: 'exitZone',
      referenceZone: exitTz,
      deltaMinutes,
      browserOffset,
      referenceOffset: refOffset,
      language,
    };
  }

  // Representative country timezone set: pick minimum absolute delta (tie-break by config order).
  const refZones = getCountryTimeZones(refCountry);
  if (refZones.length === 0) {
    return {
      basis: 'unknown',
      referenceZone: null,
      deltaMinutes: null,
      browserOffset,
      referenceOffset: null,
      language,
    };
  }

  if (browserOffset === null) {
    const firstZone = refZones[0];
    const refOffset = getTimezoneOffsetMinutes(firstZone, now);
    return {
      basis: 'countrySet',
      referenceZone: firstZone,
      deltaMinutes: null,
      browserOffset: null,
      referenceOffset: refOffset,
      language,
    };
  }

  let bestZone = refZones[0];
  let bestRefOffset: number | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const rz of refZones) {
    const rOff = getTimezoneOffsetMinutes(rz, now);
    if (rOff === null) continue;
    const d = Math.abs(browserOffset - rOff);
    if (d < bestDelta) {
      bestDelta = d;
      bestZone = rz;
      bestRefOffset = rOff;
    }
  }

  return {
    basis: Number.isFinite(bestDelta) ? 'countrySet' : 'unknown',
    referenceZone: bestZone,
    deltaMinutes: Number.isFinite(bestDelta) ? bestDelta : null,
    browserOffset,
    referenceOffset: bestRefOffset,
    language,
  };
}
