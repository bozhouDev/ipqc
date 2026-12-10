/**
 * 浏览器时区与语言对齐检测（DST 感知 IANA 偏移比较 + 61 国多语种映射）
 *
 * 合规与中性原则：
 * - 仅做客观对齐分析，绝不羞辱或恐吓正常中文用户；
 * - 绝不出现「能用」「露馅」「真实出口」及任何代理客户端名称或绕过教程。
 */

import { countryCodeToZh, normalizeCountryCode } from './utils';

/**
 * 61 个国家/地区的官方或主要通用语言映射（小写 BCP47 基础语言码）
 */
export const MULTILINGUAL_COUNTRY_MAP: Record<string, string[]> = {
  US: ['en', 'es'],
  GB: ['en', 'cy', 'gd'],
  CA: ['en', 'fr'],
  AU: ['en'],
  NZ: ['en', 'mi'],
  SG: ['en', 'zh', 'ms', 'ta'],
  JP: ['ja'],
  KR: ['ko'],
  TW: ['zh'],
  HK: ['zh', 'en'],
  MO: ['zh', 'pt', 'en'],
  CN: ['zh'],
  DE: ['de'],
  FR: ['fr'],
  CH: ['de', 'fr', 'it', 'rm'],
  NL: ['nl', 'fy'],
  SE: ['sv'],
  NO: ['no', 'nb', 'nn'],
  FI: ['fi', 'sv'],
  DK: ['da'],
  IE: ['en', 'ga'],
  IT: ['it'],
  ES: ['es', 'ca', 'gl', 'eu'],
  PT: ['pt'],
  BR: ['pt'],
  MX: ['es'],
  IN: ['en', 'hi', 'bn', 'te', 'mr', 'ta', 'ur', 'gu', 'kn', 'ml', 'pa'],
  ID: ['id'],
  MY: ['ms', 'en', 'zh', 'ta'],
  TH: ['th'],
  VN: ['vi'],
  PH: ['en', 'fil', 'tl'],
  PL: ['pl'],
  CZ: ['cs'],
  AT: ['de'],
  BE: ['nl', 'fr', 'de'],
  LU: ['lb', 'fr', 'de'],
  IL: ['he', 'ar', 'en'],
  AE: ['ar', 'en'],
  SA: ['ar'],
  TR: ['tr'],
  RU: ['ru'],
  UA: ['uk', 'ru'],
  ZA: ['en', 'zu', 'xh', 'af', 'st', 'tn'],
  AR: ['es'],
  CL: ['es'],
  CO: ['es'],
  PE: ['es', 'qu'],
  RO: ['ro'],
  HU: ['hu'],
  GR: ['el'],
  BG: ['bg'],
  HR: ['hr'],
  SK: ['sk'],
  SI: ['sl'],
  EE: ['et'],
  LV: ['lv'],
  LT: ['lt'],
  IS: ['is'],
  CY: ['el', 'tr', 'en'],
  MT: ['mt', 'en'],
};

export interface TimezoneAlignmentResult {
  status: 'aligned' | 'offset-match' | 'mismatch' | 'unknown';
  browserTimezone: string | null;
  exitTimezone: string | null;
  browserOffsetMinutes: number | null;
  exitOffsetMinutes: number | null;
  offsetDiffMinutes: number | null;
  isChinaMainlandTimezone: boolean;
  summary: string;
  recommendation: string | null;
}

export interface LanguageAlignmentResult {
  status: 'aligned' | 'mismatch' | 'unknown';
  primaryLanguage: string | null;
  expectedLanguages: string[];
  exitCountry: string | null;
  isChinesePrimary: boolean;
  summary: string;
  recommendation: string | null;
}

const CHINA_MAINLAND_TIMEZONES = new Set([
  'asia/shanghai',
  'asia/chongqing',
  'asia/chungking',
  'asia/harbin',
  'asia/urumqi',
  'asia/kashgar',
  'prc',
]);

/**
 * 常见 IANA 历史别名到规范时区名的映射（小写键 -> 规范值）
 */
const TIMEZONE_CANONICAL_ALIASES: Record<string, string> = {
  'asia/chongqing': 'Asia/Shanghai',
  'asia/chungking': 'Asia/Shanghai',
  'asia/harbin': 'Asia/Shanghai',
  prc: 'Asia/Shanghai',
  'asia/kashgar': 'Asia/Urumqi',
  'asia/saigon': 'Asia/Ho_Chi_Minh',
  'asia/calcutta': 'Asia/Kolkata',
  'asia/katmandu': 'Asia/Kathmandu',
  'asia/rangoon': 'Asia/Yangon',
  'asia/macao': 'Asia/Macau',
  hongkong: 'Asia/Hong_Kong',
  roc: 'Asia/Taipei',
  japan: 'Asia/Tokyo',
  rok: 'Asia/Seoul',
  singapore: 'Asia/Singapore',
  'europe/kiev': 'Europe/Kyiv',
  'us/eastern': 'America/New_York',
  'us/central': 'America/Chicago',
  'us/mountain': 'America/Denver',
  'us/pacific': 'America/Los_Angeles',
  'us/alaska': 'America/Anchorage',
  'us/hawaii': 'Pacific/Honolulu',
  'canada/eastern': 'America/Toronto',
  'canada/pacific': 'America/Vancouver',
  gb: 'Europe/London',
  'gb-eire': 'Europe/London',
  gmt: 'UTC',
  'etc/utc': 'UTC',
  'etc/gmt': 'UTC',
  universal: 'UTC',
  zulu: 'UTC',
  'australia/act': 'Australia/Sydney',
  'australia/nsw': 'Australia/Sydney',
  'australia/victoria': 'Australia/Melbourne',
};

const LEGACY_LANG_ALIASES: Record<string, string> = {
  in: 'id',
  iw: 'he',
  ji: 'yi',
};

function extractUtcPartsMs(date: Date, timeZone: string): number | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(date);
    let year = NaN;
    let month = NaN;
    let day = NaN;
    let hour = NaN;
    let minute = NaN;
    let second = NaN;

    for (const part of parts) {
      if (part.type === 'year') year = Number(part.value);
      else if (part.type === 'month') month = Number(part.value);
      else if (part.type === 'day') day = Number(part.value);
      else if (part.type === 'hour') hour = Number(part.value);
      else if (part.type === 'minute') minute = Number(part.value);
      else if (part.type === 'second') second = Number(part.value);
    }

    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day) ||
      !Number.isFinite(hour) ||
      !Number.isFinite(minute) ||
      !Number.isFinite(second)
    ) {
      return null;
    }

    const normalizedHour = hour === 24 ? 0 : hour;
    return Date.UTC(year, month - 1, day, normalizedHour, minute, second);
  } catch {
    return null;
  }
}

/**
 * 计算指定 IANA 时区在给定时间点的 UTC 偏移（单位：分钟，东区为正、西区为负）。
 *
 * 例如：
 * - `Asia/Shanghai` -> `+480`
 * - `Asia/Kolkata` -> `+330`
 * - `Asia/Kathmandu` -> `+345`
 * - `America/New_York` -> `-300`（冬令时）或 `-240`（夏令时）
 *
 * 非法时区或异常时间安全返回 `null`，绝不抛错。
 */
export function getTimezoneOffsetMinutes(
  timeZone: string,
  date: Date = new Date(),
): number | null {
  if (!timeZone || typeof timeZone !== 'string') return null;
  const trimmed = timeZone.trim();
  if (!trimmed) return null;
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;

  const targetMs = extractUtcPartsMs(date, trimmed);
  if (targetMs === null) return null;
  const utcMs = extractUtcPartsMs(date, 'UTC');
  if (utcMs === null) return null;

  const diffMinutes = Math.round((targetMs - utcMs) / 60_000);
  return diffMinutes === 0 ? 0 : diffMinutes;
}

function canonicalizeTimezone(tz: string): string {
  const trimmed = tz.trim();
  const alias = TIMEZONE_CANONICAL_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;

  try {
    const resolved = new Intl.DateTimeFormat('en-US', {
      timeZone: trimmed,
    }).resolvedOptions().timeZone;
    if (resolved) {
      const resolvedAlias = TIMEZONE_CANONICAL_ALIASES[resolved.toLowerCase()];
      return resolvedAlias ?? resolved;
    }
  } catch {
    // 保持原始值
  }

  return trimmed;
}

function isChinaMainlandTz(tz: string | null): boolean {
  if (!tz) return false;
  return CHINA_MAINLAND_TIMEZONES.has(tz.trim().toLowerCase());
}

function formatOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, '0');
  const minutes = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hours}:${minutes}`;
}

function formatDiffDuration(absMinutes: number): string {
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} 小时 ${minutes} 分钟`;
  if (hours > 0) return `${hours} 小时`;
  return `${minutes} 分钟`;
}

/**
 * 比较浏览器时区与出口 IP 时区的对齐状态（DST 感知）。
 */
export function compareTimezoneAlignment(
  browserTz: string | null,
  exitTz: string | null,
  exitCountry: string | null,
  now: Date = new Date(),
): TimezoneAlignmentResult {
  const cleanBrowserTz = browserTz?.trim() || null;
  const cleanExitTz = exitTz?.trim() || null;
  const normalizedCountry = normalizeCountryCode(exitCountry);
  const isChinaMainlandTimezone = isChinaMainlandTz(cleanBrowserTz);

  const browserOffsetMinutes = cleanBrowserTz
    ? getTimezoneOffsetMinutes(cleanBrowserTz, now)
    : null;
  const exitOffsetMinutes = cleanExitTz
    ? getTimezoneOffsetMinutes(cleanExitTz, now)
    : null;

  if (
    !cleanBrowserTz ||
    !cleanExitTz ||
    browserOffsetMinutes === null ||
    exitOffsetMinutes === null
  ) {
    return {
      status: 'unknown',
      browserTimezone: cleanBrowserTz,
      exitTimezone: cleanExitTz,
      browserOffsetMinutes,
      exitOffsetMinutes,
      offsetDiffMinutes: null,
      isChinaMainlandTimezone,
      summary: !cleanBrowserTz
        ? '未读取到浏览器时区，暂无法与出口时区比对。'
        : !cleanExitTz
          ? '未获取到出口 IP 对应时区，暂无法完成时区对齐比对。'
          : '时区标识无法解析，暂无法计算与出口时区的偏移差。',
      recommendation: null,
    };
  }

  const rawDiff = browserOffsetMinutes - exitOffsetMinutes;
  const offsetDiffMinutes = rawDiff === 0 ? 0 : rawDiff;
  const absDiff = Math.abs(offsetDiffMinutes);

  const canonicalBrowser = canonicalizeTimezone(cleanBrowserTz);
  const canonicalExit = canonicalizeTimezone(cleanExitTz);

  if (canonicalBrowser.toLowerCase() === canonicalExit.toLowerCase()) {
    return {
      status: 'aligned',
      browserTimezone: cleanBrowserTz,
      exitTimezone: cleanExitTz,
      browserOffsetMinutes,
      exitOffsetMinutes,
      offsetDiffMinutes,
      isChinaMainlandTimezone,
      summary: `浏览器时区 ${cleanBrowserTz}（${formatOffsetLabel(browserOffsetMinutes)}）与出口时区 ${cleanExitTz} 完全一致。`,
      recommendation: null,
    };
  }

  if (absDiff <= 60) {
    const detail =
      absDiff === 0
        ? `当前 UTC 偏移完全一致（${formatOffsetLabel(browserOffsetMinutes)}）`
        : `当前 UTC 偏移相差 ${formatDiffDuration(absDiff)}（在 1 小时容差范围内）`;
    return {
      status: 'offset-match',
      browserTimezone: cleanBrowserTz,
      exitTimezone: cleanExitTz,
      browserOffsetMinutes,
      exitOffsetMinutes,
      offsetDiffMinutes,
      isChinaMainlandTimezone,
      summary: `浏览器时区 ${cleanBrowserTz} 与出口时区 ${cleanExitTz} 名称不同，但${detail}。`,
      recommendation: null,
    };
  }

  const countryLabel = normalizedCountry ? `（${countryCodeToZh(normalizedCountry)}）` : '';
  return {
    status: 'mismatch',
    browserTimezone: cleanBrowserTz,
    exitTimezone: cleanExitTz,
    browserOffsetMinutes,
    exitOffsetMinutes,
    offsetDiffMinutes,
    isChinaMainlandTimezone,
    summary: `浏览器时区 ${cleanBrowserTz}（${formatOffsetLabel(browserOffsetMinutes)}）与出口时区 ${cleanExitTz}${countryLabel}（${formatOffsetLabel(exitOffsetMinutes)}）相差 ${formatDiffDuration(absDiff)}。`,
    recommendation: `当前比对依据为出口所在时区 ${cleanExitTz}（仅用于比对，无需修改）；旅居、出差或日常跨区办公存在时差属正常现象。`,
  };
}

function parseLocaleTag(tag: string): { base: string; region: string | null } {
  const parts = tag.trim().replace(/_/g, '-').split('-').filter(Boolean);
  const rawBase = (parts[0] ?? '').toLowerCase();
  const base = LEGACY_LANG_ALIASES[rawBase] ?? rawBase;
  const regionPart = parts
    .slice(1)
    .find((segment) => /^[a-zA-Z]{2}$/.test(segment));
  return {
    base,
    region: regionPart ? regionPart.toUpperCase() : null,
  };
}

/**
 * 比较浏览器首选语言与出口国家/地区常见语言的对齐状态。
 */
export function compareLanguageAlignment(
  browserLanguages: string[],
  exitCountry: string | null,
): LanguageAlignmentResult {
  const normalizedCountry = normalizeCountryCode(exitCountry);
  const cleanedLanguages = Array.isArray(browserLanguages)
    ? browserLanguages
        .filter((lang): lang is string => typeof lang === 'string')
        .map((lang) => lang.trim())
        .filter(Boolean)
    : [];

  const primaryLanguage = cleanedLanguages[0] ?? null;
  const parsedPrimary = primaryLanguage ? parseLocaleTag(primaryLanguage) : null;
  const isChinesePrimary = parsedPrimary?.base === 'zh';
  const expectedLanguages = normalizedCountry
    ? [...(MULTILINGUAL_COUNTRY_MAP[normalizedCountry] ?? [])]
    : [];

  if (!primaryLanguage || !normalizedCountry || expectedLanguages.length === 0) {
    return {
      status: 'unknown',
      primaryLanguage,
      expectedLanguages,
      exitCountry: normalizedCountry,
      isChinesePrimary,
      summary: !primaryLanguage
        ? '未读取到浏览器首选语言，暂无法与出口地区语言对照。'
        : !normalizedCountry
          ? '未获取到出口国家/地区信息，暂无法进行语言对齐判断。'
          : `暂未收录 ${countryCodeToZh(normalizedCountry)}（${normalizedCountry}）的语言对照表，无法判定语言对齐状态。`,
      recommendation: null,
    };
  }

  const baseMatches = Boolean(
    parsedPrimary?.base && expectedLanguages.includes(parsedPrimary.base),
  );
  const regionMatches = Boolean(
    parsedPrimary?.region && parsedPrimary.region === normalizedCountry,
  );
  const countryLabel = countryCodeToZh(normalizedCountry);

  if (baseMatches || regionMatches) {
    return {
      status: 'aligned',
      primaryLanguage,
      expectedLanguages,
      exitCountry: normalizedCountry,
      isChinesePrimary,
      summary: `浏览器首选语言 ${primaryLanguage} 与出口地区${countryLabel}（${normalizedCountry}）常见语言一致。`,
      recommendation: null,
    };
  }

  return {
    status: 'mismatch',
    primaryLanguage,
    expectedLanguages,
    exitCountry: normalizedCountry,
    isChinesePrimary,
    summary: `浏览器首选语言为 ${primaryLanguage}，与出口地区${countryLabel}（${normalizedCountry}）常见语言（${expectedLanguages.join(' / ')}）不同。`,
    recommendation: `当前比对依据为出口地区${countryLabel}常见语言（${expectedLanguages.join(' / ')}），仅用于比对；跨区办公或多语用户保留当前界面语言属正常现象，无需修改日常使用习惯。`,
  };
}

export interface PlatformLocaleAlignmentInput {
  isLookup: boolean;
  usesDifferentEgress: boolean;
  siteExitCountry: string | null;
  platformExitCountry: string | null;
  platformExitTimezone: string | null;
  existingTimezoneAlignment: TimezoneAlignmentResult | null;
  existingLanguageAlignment: LanguageAlignmentResult | null;
  browserTimezone: string | null;
  browserLanguages: string[];
  hasPlatformReport: boolean;
  now?: Date;
}

/**
 * 为 AI 专页组件解析时区与语言对齐结果：
 * 当平台出口与本站出口不同时，优先按平台出口（country / timezone）重新计算，
 * 避免回退路径错误沿用本站出口的对齐结果。
 */
export function resolvePlatformLocaleAlignment(
  input: PlatformLocaleAlignmentInput,
): {
  timezoneAlignment: TimezoneAlignmentResult | null;
  languageAlignment: LanguageAlignmentResult | null;
} {
  if (input.isLookup) {
    return {
      timezoneAlignment: input.existingTimezoneAlignment,
      languageAlignment: input.existingLanguageAlignment,
    };
  }

  const normalizedSiteCountry = normalizeCountryCode(input.siteExitCountry);
  const normalizedPlatformCountry = normalizeCountryCode(input.platformExitCountry);
  const cleanPlatformTz = input.platformExitTimezone?.trim() || null;

  const needsPlatformRecompute =
    input.usesDifferentEgress &&
    (Boolean(cleanPlatformTz) ||
      normalizedPlatformCountry !== normalizedSiteCountry ||
      !input.hasPlatformReport);

  const effectiveBrowserTz =
    input.browserTimezone?.trim() ||
    input.existingTimezoneAlignment?.browserTimezone?.trim() ||
    null;

  const effectiveBrowserLangs =
    input.browserLanguages.length > 0
      ? input.browserLanguages
      : input.existingLanguageAlignment?.primaryLanguage
        ? [input.existingLanguageAlignment.primaryLanguage]
        : [];

  if (needsPlatformRecompute) {
    return {
      timezoneAlignment:
        effectiveBrowserTz || cleanPlatformTz
          ? compareTimezoneAlignment(
              effectiveBrowserTz,
              cleanPlatformTz,
              normalizedPlatformCountry,
              input.now,
            )
          : null,
      languageAlignment:
        effectiveBrowserLangs.length > 0
          ? compareLanguageAlignment(effectiveBrowserLangs, normalizedPlatformCountry)
          : null,
    };
  }

  const timezoneAlignment =
    input.existingTimezoneAlignment ??
    (effectiveBrowserTz
      ? compareTimezoneAlignment(
          effectiveBrowserTz,
          cleanPlatformTz,
          normalizedPlatformCountry,
          input.now,
        )
      : null);

  const languageAlignment =
    input.existingLanguageAlignment ??
    (effectiveBrowserLangs.length > 0
      ? compareLanguageAlignment(effectiveBrowserLangs, normalizedPlatformCountry)
      : null);

  return { timezoneAlignment, languageAlignment };
}
