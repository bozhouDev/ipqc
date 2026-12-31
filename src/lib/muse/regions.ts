/**
 * Pure Meta Muse open-region snapshot and timezone alignment helpers.
 * No React, DOM, network requests, or Date.now() calls.
 */
import {
  getTimezoneOffsetMinutes,
  MULTILINGUAL_COUNTRY_MAP,
} from '@/lib/probes/locale-alignment';
import {
  extractPrimaryLangBase,
  formatDiffHours,
  formatOffsetLabel,
  getCountryTimeZones,
  isReliableExitCountry,
  isValidIanaZone,
  normalizeCountryCode,
} from '@/lib/tiktok/market';
import type { IpReport } from '@/types/ipqc';

export {
  extractPrimaryLangBase,
  formatDiffHours,
  formatOffsetLabel,
  isReliableExitCountry,
  isValidIanaZone,
  normalizeCountryCode,
};

export const MUSE_OPEN_REGIONS_SNAPSHOT_DATE = '2026-12';
export const MUSE_OPEN_REGIONS_SOURCE_NOTE =
  '截至 2026-12 公开资料快照（约 50 个已开放国家/地区），实际开放资格以 Meta 官方为准';

export interface MuseRegionMeta {
  code: string;
  zh: string;
  timeZones: readonly string[];
}

/** 52 ISO-3166 alpha-2 codes from the 2026-12 public availability snapshot. */
export const MUSE_OPEN_REGION_CODES: ReadonlySet<string> = new Set([
  // Americas (4)
  'US', 'CA', 'MX', 'BR',
  // EU 27 (27)
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  // Europe non-EU (5)
  'GB', 'CH', 'NO', 'IS', 'LI',
  // APAC & Oceania (9)
  'JP', 'SG', 'KR', 'TW', 'HK', 'MO', 'AU', 'NZ', 'IN',
  // Middle East & GCC (7)
  'IL', 'AE', 'SA', 'QA', 'KW', 'BH', 'OM',
]);

/** Featured regions rendered in SSR selector (US first as default target). */
export const FEATURED_MUSE_REGIONS: readonly MuseRegionMeta[] = [
  { code: 'US', zh: '美国 (US)', timeZones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'] },
  { code: 'JP', zh: '日本 (JP)', timeZones: ['Asia/Tokyo'] },
  { code: 'SG', zh: '新加坡 (SG)', timeZones: ['Asia/Singapore'] },
  { code: 'GB', zh: '英国 (GB)', timeZones: ['Europe/London'] },
  { code: 'DE', zh: '德国 (DE)', timeZones: ['Europe/Berlin'] },
  { code: 'CA', zh: '加拿大 (CA)', timeZones: ['America/St_Johns', 'America/Halifax', 'America/Toronto', 'America/Winnipeg', 'America/Edmonton', 'America/Vancouver'] },
  { code: 'AU', zh: '澳大利亚 (AU)', timeZones: ['Australia/Perth', 'Australia/Darwin', 'Australia/Adelaide', 'Australia/Sydney'] },
  { code: 'KR', zh: '韩国 (KR)', timeZones: ['Asia/Seoul'] },
  { code: 'TW', zh: '中国台湾 (TW)', timeZones: ['Asia/Taipei'] },
  { code: 'HK', zh: '中国香港 (HK)', timeZones: ['Asia/Hong_Kong'] },
  { code: 'FR', zh: '法国 (FR)', timeZones: ['Europe/Paris'] },
  { code: 'NL', zh: '荷兰 (NL)', timeZones: ['Europe/Amsterdam'] },
  { code: 'BR', zh: '巴西 (BR)', timeZones: ['America/Sao_Paulo', 'America/Manaus', 'America/Noronha'] },
  { code: 'AE', zh: '阿联酋 (AE)', timeZones: ['Asia/Dubai'] },
];

const FEATURED_CODE_SET = new Set(FEATURED_MUSE_REGIONS.map((m) => m.code));

/** Remaining open regions rendered only after mount to keep SSR lean. */
export const OTHER_OPEN_MUSE_REGION_CODES: readonly string[] = [...MUSE_OPEN_REGION_CODES]
  .filter((code) => !FEATURED_CODE_SET.has(code))
  .sort();

/** Supplements missing timezones for smaller economies inside the 52-region snapshot. */
const EXTRA_MUSE_TIMEZONES: Record<string, readonly string[]> = {
  BG: ['Europe/Sofia'],
  HR: ['Europe/Zagreb'],
  CY: ['Asia/Nicosia'],
  EE: ['Europe/Tallinn'],
  GR: ['Europe/Athens'],
  HU: ['Europe/Budapest'],
  LV: ['Europe/Riga'],
  LT: ['Europe/Vilnius'],
  LU: ['Europe/Luxembourg'],
  MT: ['Europe/Malta'],
  SK: ['Europe/Bratislava'],
  SI: ['Europe/Ljubljana'],
  IS: ['Atlantic/Reykjavik'],
  LI: ['Europe/Vaduz'],
  MO: ['Asia/Macau'],
  IL: ['Asia/Jerusalem'],
  QA: ['Asia/Qatar'],
  KW: ['Asia/Kuwait'],
  BH: ['Asia/Bahrain'],
  OM: ['Asia/Muscat'],
};

export function isMuseOpenRegion(code: string | null | undefined): boolean {
  const normalized = normalizeCountryCode(code);
  if (!normalized) return false;
  return MUSE_OPEN_REGION_CODES.has(normalized);
}

export function getMuseCountryTimeZones(code: string): readonly string[] {
  const normalized = normalizeCountryCode(code);
  if (!normalized) return [];
  const featured = FEATURED_MUSE_REGIONS.find((m) => m.code === normalized);
  if (featured) return featured.timeZones;
  const fromExtra = EXTRA_MUSE_TIMEZONES[normalized];
  if (fromExtra) return fromExtra;
  return getCountryTimeZones(normalized);
}

export type MuseSelfRegionSelection = { kind: 'auto' } | { kind: 'manual'; country: string };
export type MuseLookupRegionSelection = { kind: 'open_only' } | { kind: 'manual'; country: string };

export interface MuseCountryCheck {
  exit: string | null;
  target: string | null;
  exitInOpenSnapshot: boolean | null;
  reliable: boolean;
  comparison: 'open_baseline' | 'not_open' | 'target_same' | 'target_diff' | 'uncertain';
}

export interface MuseZoneCheck {
  basis: 'exitZone' | 'countrySet' | 'unknown';
  referenceZone: string | null;
  deltaMinutes: number | null;
  browserOffset: number | null;
  referenceOffset: number | null;
  language: 'typical' | 'other' | 'unknown';
}

function isZoneCompatibleWithCountry(zone: string, country: string, atMs: number): boolean {
  const refZones = getMuseCountryTimeZones(country);
  if (refZones.length === 0) return true;
  if (refZones.includes(zone)) return true;
  const zOff = getTimezoneOffsetMinutes(zone, new Date(atMs));
  if (zOff === null) return false;
  return refZones.some((rz) => {
    const rOff = getTimezoneOffsetMinutes(rz, new Date(atMs));
    return rOff !== null && Math.abs(zOff - rOff) <= 60;
  });
}

export function evaluateMuseCountryCheck(
  mode: 'self' | 'lookup',
  selection: MuseSelfRegionSelection | MuseLookupRegionSelection,
  report: Readonly<IpReport>,
): MuseCountryCheck {
  const exit = normalizeCountryCode(report.geo.primary.countryCode);
  const target =
    selection.kind === 'manual' ? normalizeCountryCode(selection.country) : null;
  const reliable = isReliableExitCountry(report);

  // Country-level DB disagreement or missing exit country / infrastructure must stay uncertain.
  if (
    !exit ||
    report.geo.discrepancyLevel === 'country' ||
    Boolean(report.flags.infrastructureKind)
  ) {
    return {
      exit,
      target,
      exitInOpenSnapshot: null,
      reliable: false,
      comparison: 'uncertain',
    };
  }

  const exitInOpenSnapshot = isMuseOpenRegion(exit);

  if (selection.kind === 'manual' && target) {
    return {
      exit,
      target,
      exitInOpenSnapshot,
      reliable,
      comparison: exit === target ? 'target_same' : 'target_diff',
    };
  }

  // mode 'self' auto or mode 'lookup' open_only
  void mode;
  return {
    exit,
    target: exit,
    exitInOpenSnapshot,
    reliable,
    comparison: exitInOpenSnapshot ? 'open_baseline' : 'not_open',
  };
}

export function evaluateMuseZoneCheck({
  selection,
  countryCheck,
  report,
  browserTz,
  browserLang,
  atMs,
}: {
  selection: MuseSelfRegionSelection;
  countryCheck: MuseCountryCheck;
  report: Readonly<IpReport>;
  browserTz: string | null;
  browserLang: string | null;
  atMs: number;
}): MuseZoneCheck {
  const refCountry =
    selection.kind === 'manual'
      ? normalizeCountryCode(selection.country)
      : countryCheck.exit;
  const now = new Date(atMs);
  const browserOffset =
    browserTz && isValidIanaZone(browserTz, atMs)
      ? getTimezoneOffsetMinutes(browserTz.trim(), now)
      : null;

  let language: MuseZoneCheck['language'] = 'unknown';
  if (refCountry) {
    const expected = MULTILINGUAL_COUNTRY_MAP[refCountry] ?? [];
    const baseLang = extractPrimaryLangBase(browserLang);
    if (baseLang && expected.length > 0) {
      language = expected.includes(baseLang) ? 'typical' : 'other';
    }
  }

  if (selection.kind === 'auto' && report.geo.discrepancyLevel === 'country') {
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

  const exitTz = report.geo.primary.timezone?.trim() || null;
  if (
    selection.kind === 'auto' &&
    exitTz &&
    report.geo.discrepancyLevel !== 'country' &&
    isValidIanaZone(exitTz, atMs) &&
    isZoneCompatibleWithCountry(exitTz, refCountry, atMs)
  ) {
    const refOffset = getTimezoneOffsetMinutes(exitTz, now);
    const deltaMinutes =
      browserOffset !== null && refOffset !== null
        ? Math.abs(browserOffset - refOffset)
        : null;
    return {
      basis: 'exitZone',
      referenceZone: exitTz,
      deltaMinutes,
      browserOffset,
      referenceOffset: refOffset,
      language,
    };
  }

  const refZones = getMuseCountryTimeZones(refCountry);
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
