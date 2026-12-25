/**
 * 本机浏览器设置与网络环境核对引擎 + 最多 3 条「优先核对」生成器
 *
 * 开源声明：
 * 部分时区↔国家映射思路、语言与地区自洽判定规则参考自 yt1988/who-are-you（MIT License, Copyright (c) 2026 yt1988）。
 *
 * P0/P1 严谨分级与合规原则：
 * - 停止恐吓中文用户：简体/繁体中文偏好与跨区地理时差均降级为温和提示（notice），绝不打成「严重」，
 *   绝不据此把三家 AI 平台点亮橙色「IP 有风险」，彻底删除「把英语移到第一位」这类默认处方；
 * - 仅将真正的「设备内部自相矛盾」（Date 与 Intl 时区/偏移打架）或「国外 STUN 泄露非预期出口」保留为高优先级核对项；
 * - 优先核对建议（buildPrioritySuggestions）上限 3 条，允许 0 条、只有 1 条值得查就只给 1 条；
 *   去掉浏览器改不了的机房整改命令；每条提供结构化三段式（observed / whenToCare / howToVerify），
 *   并按当前浏览器/OS 提供真实存在的纯环境设置指引（严守不教代理配置红线）。
 */

import { assessSplitRouting } from './split-routing';
import { hasDirectBlacklistHit } from '@/lib/purity/blacklist-fact';
import {
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildExitReputationActionGuide,
  buildIpv6ActionGuide,
  buildRegionUnsupportedActionGuide,
  buildWebRtcActionGuide,
} from './action-guides';
import type {
  ActionGuide,
  ChineseBrowserSignalItem,
  DnsLeakReport,
  EgressReport,
  EnvironmentCheckItem,
  EnvironmentReport,
  FixSuggestion,
  IpReport,
  PlatformId,
  PlatformVerdict,
  ProbeResult,
  ProbeStatus,
  WebRtcReport,
} from '@/types/ipqc';
import { getObservedIpv6Detail } from './egress';
import {
  compareLanguageAlignment,
  compareTimezoneAlignment,
} from './locale-alignment';
import { formatStunServerLabel } from './webrtc';
import {
  countryCodeToZh,
  detectBrowserFamily,
  normalizeCountryCode,
  nowIso,
  perfNow,
  type BrowserFamily,
} from './utils';

// ============================================================================
// 地区 / 时区 / 语言静态对照表
// ============================================================================

const CN_MAINLAND_TIMEZONES = new Set([
  'Asia/Shanghai',
  'Asia/Urumqi',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Kashgar',
  'PRC',
  'Etc/GMT-8',
]);

const GREATER_CHINA_TIMEZONES = new Set([
  'Asia/Hong_Kong',
  'Hongkong',
  'Asia/Macau',
  'Asia/Macao',
  'Asia/Taipei',
  'ROC',
]);

export const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'Asia/Shanghai': 'CN',
  'Asia/Urumqi': 'CN',
  'Asia/Chongqing': 'CN',
  'Asia/Chungking': 'CN',
  'Asia/Harbin': 'CN',
  'Asia/Kashgar': 'CN',
  PRC: 'CN',
  'Asia/Hong_Kong': 'HK',
  Hongkong: 'HK',
  'Asia/Macau': 'MO',
  'Asia/Macao': 'MO',
  'Asia/Taipei': 'TW',
  ROC: 'TW',
  'Asia/Tokyo': 'JP',
  Japan: 'JP',
  'Asia/Seoul': 'KR',
  ROK: 'KR',
  'Asia/Singapore': 'SG',
  Singapore: 'SG',
  'Asia/Kuala_Lumpur': 'MY',
  'Asia/Kuching': 'MY',
  'Asia/Bangkok': 'TH',
  'Asia/Ho_Chi_Minh': 'VN',
  'Asia/Saigon': 'VN',
  'Asia/Manila': 'PH',
  'Asia/Jakarta': 'ID',
  'Asia/Kolkata': 'IN',
  'Asia/Dubai': 'AE',
  'Asia/Jerusalem': 'IL',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'America/Anchorage': 'US',
  'Pacific/Honolulu': 'US',
  'America/Detroit': 'US',
  'America/Indiana/Indianapolis': 'US',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/Montreal': 'CA',
  'Europe/London': 'GB',
  'Europe/Dublin': 'IE',
  'Europe/Paris': 'FR',
  'Europe/Berlin': 'DE',
  'Europe/Amsterdam': 'NL',
  'Europe/Brussels': 'BE',
  'Europe/Zurich': 'CH',
  'Europe/Vienna': 'AT',
  'Europe/Rome': 'IT',
  'Europe/Madrid': 'ES',
  'Europe/Lisbon': 'PT',
  'Europe/Stockholm': 'SE',
  'Europe/Oslo': 'NO',
  'Europe/Helsinki': 'FI',
  'Europe/Copenhagen': 'DK',
  'Europe/Warsaw': 'PL',
  'Europe/Prague': 'CZ',
  'Europe/Moscow': 'RU',
  'Europe/Istanbul': 'TR',
  'Europe/Kyiv': 'UA',
  'Australia/Sydney': 'AU',
  'Australia/Melbourne': 'AU',
  'Australia/Brisbane': 'AU',
  'Australia/Perth': 'AU',
  'Australia/Adelaide': 'AU',
  'Pacific/Auckland': 'NZ',
  'America/Sao_Paulo': 'BR',
  'America/Mexico_City': 'MX',
  'America/Argentina/Buenos_Aires': 'AR',
};

const COUNTRY_EXPECTED_LANGS: Record<string, string[]> = {
  CN: ['zh'],
  HK: ['zh', 'en'],
  MO: ['zh', 'pt', 'en'],
  TW: ['zh'],
  SG: ['en', 'zh', 'ms', 'ta'],
  MY: ['ms', 'en', 'zh', 'ta'],
  US: ['en', 'es'],
  GB: ['en'],
  CA: ['en', 'fr'],
  AU: ['en'],
  NZ: ['en'],
  IE: ['en', 'ga'],
  JP: ['ja', 'en'],
  KR: ['ko', 'en'],
  DE: ['de', 'en'],
  FR: ['fr', 'en'],
  NL: ['nl', 'en'],
  CH: ['de', 'fr', 'it', 'en'],
  IT: ['it', 'en'],
  ES: ['es', 'en'],
  PT: ['pt', 'en'],
  SE: ['sv', 'en'],
  NO: ['nb', 'no', 'nn', 'en'],
  FI: ['fi', 'sv', 'en'],
  PL: ['pl', 'en'],
  RU: ['ru'],
  TR: ['tr', 'en'],
  BR: ['pt', 'en'],
  MX: ['es', 'en'],
  IN: ['en', 'hi'],
  TH: ['th', 'en'],
  VN: ['vi', 'en'],
  ID: ['id', 'en'],
  PH: ['en', 'fil', 'tl'],
  AE: ['ar', 'en'],
};

const COUNTRY_FALLBACK_TIMEZONE: Record<string, string> = {
  CN: 'Asia/Shanghai',
  HK: 'Asia/Hong_Kong',
  MO: 'Asia/Macau',
  TW: 'Asia/Taipei',
  JP: 'Asia/Tokyo',
  KR: 'Asia/Seoul',
  SG: 'Asia/Singapore',
  MY: 'Asia/Kuala_Lumpur',
  US: 'America/Los_Angeles',
  GB: 'Europe/London',
  DE: 'Europe/Berlin',
  FR: 'Europe/Paris',
  NL: 'Europe/Amsterdam',
  CA: 'America/Toronto',
  AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland',
  RU: 'Europe/Moscow',
  IN: 'Asia/Kolkata',
  BR: 'America/Sao_Paulo',
  TH: 'Asia/Bangkok',
  VN: 'Asia/Ho_Chi_Minh',
  IE: 'Europe/Dublin',
  CH: 'Europe/Zurich',
  IT: 'Europe/Rome',
  ES: 'Europe/Madrid',
  SE: 'Europe/Stockholm',
  PL: 'Europe/Warsaw',
  TR: 'Europe/Istanbul',
  AE: 'Asia/Dubai',
};

export const SIMPLIFIED_CHINESE_FONTS = [
  'PingFang SC',
  'Microsoft YaHei',
  'SimSun',
  'SimHei',
  'DengXian',
  'KaiTi',
  'FangSong',
  'Hiragino Sans GB',
  'Source Han Sans SC',
  'Noto Sans CJK SC',
  'WenQuanYi Micro Hei',
  'STHeiti',
  'STKaiti',
  'STSong',
];

export const TRADITIONAL_CHINESE_FONTS = [
  'PingFang TC',
  'Microsoft JhengHei',
  'PMingLiU',
  'MingLiU',
  'Noto Sans CJK TC',
];

// ============================================================================
// 采集快照类型（纯数据，便于 Node 单元测试注入）
// ============================================================================

export interface BrowserEnvironmentSnapshot {
  timezone: string | null;
  dateOffsetMinutes: number | null;
  intlOffsetMinutes: number | null;
  languages: string[];
  intlLocale: string | null;
  simplifiedChineseFonts: string[];
  traditionalChineseFonts: string[];
  fontProbeSupported: boolean;
  speechVoiceLangs: string[];
  speechVoicesSupported: boolean;
  currencySample: {
    cny: string | null;
    usd: string | null;
  };
  flagEmoji: {
    supported: boolean;
    rendersAsFlagGlyph: boolean | null;
    note: string;
  };
  osFamily: 'macos' | 'ios' | 'windows' | 'linux' | 'android' | 'unknown';
  /** 浏览器大类（用于给出真实存在的纯浏览器设置指引） */
  browserFamily?: BrowserFamily;
}

export interface EnvironmentEvaluationContext {
  ipCountry?: string | null;
  ipTimezone?: string | null;
  ipReport?: IpReport | null;
  webrtc?: WebRtcReport | null;
  dns?: DnsLeakReport | null;
  egress?: EgressReport | null;
  latencyMs?: number;
}

// ============================================================================
// 时区与浏览器辅助计算
// ============================================================================

export function getOffsetMinutesForTimeZone(
  timeZone: string,
  date: Date = new Date(),
): number | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
    });
    const parts = formatter.formatToParts(date);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (!tzPart) return null;
    if (tzPart === 'GMT' || tzPart === 'UTC') return 0;
    const match = tzPart.match(/(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?/);
    if (!match) return null;
    const sign = match[1] === '+' ? 1 : -1;
    const hours = Number(match[2]);
    const minutes = match[3] ? Number(match[3]) : 0;
    return -(sign * (hours * 60 + minutes));
  } catch {
    return null;
  }
}

export function formatUtcOffsetFromJsOffset(jsOffsetMinutes: number): string {
  const eastMinutes = -jsOffsetMinutes;
  const sign = eastMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(eastMinutes);
  const h = String(Math.floor(abs / 60)).padStart(2, '0');
  const m = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${h}:${m}`;
}

export function detectOsFamily(ua: string): BrowserEnvironmentSnapshot['osFamily'] {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macos';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Android/i.test(ua)) return 'android';
  if (/Linux|CrOS/i.test(ua)) return 'linux';
  return 'unknown';
}

function isSimplifiedChineseLang(tag: string): boolean {
  const lower = tag.toLowerCase().replace(/_/g, '-');
  return (
    lower === 'zh-cn' ||
    lower === 'zh-sg' ||
    lower.startsWith('zh-hans') ||
    lower === 'zh'
  );
}

function isTraditionalChineseLang(tag: string): boolean {
  const lower = tag.toLowerCase().replace(/_/g, '-');
  return (
    lower === 'zh-tw' ||
    lower === 'zh-hk' ||
    lower === 'zh-mo' ||
    lower.startsWith('zh-hant')
  );
}

function isAnyChineseLang(tag: string): boolean {
  return tag.toLowerCase().replace(/_/g, '-').startsWith('zh');
}

/**
 * 按当前浏览器生成真实存在的 WebRTC 纯隐私设置与复测指引（绝不编造不存在的原生开关，严守不教代理配置红线）
 */
export function buildWebRtcBrowserGuide(
  browserFamily: BrowserFamily = 'unknown',
  osFamily: BrowserEnvironmentSnapshot['osFamily'] = 'unknown',
): string {
  if (osFamily === 'android' || osFamily === 'ios') {
    return '手机浏览器无法安装桌面扩展，请先切换网络或排查系统连接设置后在本机重新检测，查看同一 STUN 测试是否不再返回第二个公网地址。';
  }
  switch (browserFamily) {
    case 'chrome':
    case 'edge':
      return 'Chrome / Edge 原生设置里没有 WebRTC 独立开关；可在应用商店安装 Google 官方扩展「WebRTC Network Limiter」并选「Use only my default public IP address」（公司/受管理设备可能受策略限制）。调整后回到本页点击「重新检测」，查看同一 STUN 测试是否不再返回第二个地址。';
    case 'firefox':
      return '在 Firefox 地址栏打开 about:config，搜索 media.peerconnection.ice.default_address_only 设为 true；调整后刷新本页点击「重新检测」，观察同一 STUN 是否不再返回额外公网地址。';
    case 'safari':
      return 'Safari 可在「Safari 设置 → 网站 → 摄像头 / 麦克风」收回不必要的音视频权限后点击「重新检测」，结果仍以 STUN 实测为准。';
    default:
      return '查看当前浏览器的隐私设置或官方 WebRTC 策略扩展（注意 Chrome/Edge 需借助官方扩展，Firefox 可在 about:config 调整），设置完成后点击「重新检测」观察同一 STUN 是否仍返回额外地址。';
  }
}

export function buildDnsBrowserGuide(
  browserFamily: BrowserFamily = 'unknown',
  osFamily: BrowserEnvironmentSnapshot['osFamily'] = 'unknown',
): string {
  if (browserFamily === 'chrome' || browserFamily === 'edge') {
    return '在浏览器「设置 → 隐私和安全 → 安全 → 使用安全 DNS」中二选一：① 保持开启并把默认的「使用当前服务提供商」改选下方「自定义」（如 Cloudflare 1.1.1.1 或 Google Public DNS）；② 若系统网络已统一接管 DNS 或改完打不开网页，则将此开关设为关闭交由系统统一管理。调整后点击「重新检测」，确认列表不再出现国内运营商 DNS。';
  }
  if (browserFamily === 'firefox') {
    return '在 Firefox「设置 → 隐私与安全 → 基于 HTTPS 的 DNS」中选择自定义海外公共提供商（如 Cloudflare）；若系统已统一管理 DNS 或网页无法打开，则设为关闭交由系统处理，调整后点击「重新检测」复核。';
  }
  const osHint =
    osFamily === 'macos'
      ? '「系统设置 → 网络 → 详细信息 → DNS」'
      : osFamily === 'windows'
        ? '「设置 → 网络和 Internet → DNS 服务器分配」'
        : '系统网络或浏览器安全 DNS 设置';
  return `在浏览器安全 DNS 中开启并改选自定义公共解析（不要停留在默认运营商），或关闭浏览器安全 DNS 并检查${osHint}，调整后回到本页点击「重新检测」，确认 DNS 解析服务商不再出现国内运营商。`;
}

// ============================================================================
// 浏览器端采集器（安全兼容 SSR / 隐私拦截）
// ============================================================================

function detectChineseFontsInBrowser(): {
  supported: boolean;
  simplified: string[];
  traditional: string[];
} {
  if (typeof document === 'undefined') {
    return { supported: false, simplified: [], traditional: [] };
  }
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.measureText !== 'function') {
      return { supported: false, simplified: [], traditional: [] };
    }
    const sample = 'mmmmmmmmmmlli测试中文漢字0123';
    const baselines = ['monospace', 'sans-serif', 'serif'] as const;
    const measure = (font: string): number => {
      ctx.font = `72px ${font}`;
      return ctx.measureText(sample).width;
    };
    const baseWidths = baselines.map((b) => measure(b));

    const isInstalled = (fontName: string): boolean =>
      baselines.some((base, idx) => {
        const w = measure(`"${fontName}", ${base}`);
        return Math.abs(w - baseWidths[idx]) > 0.5;
      });

    const simplified = SIMPLIFIED_CHINESE_FONTS.filter(isInstalled);
    const traditional = TRADITIONAL_CHINESE_FONTS.filter(isInstalled);
    return { supported: true, simplified, traditional };
  } catch {
    return { supported: false, simplified: [], traditional: [] };
  }
}

async function detectSpeechVoicesInBrowser(timeoutMs = 1200): Promise<{
  supported: boolean;
  langs: string[];
}> {
  if (
    typeof window === 'undefined' ||
    !window.speechSynthesis ||
    typeof window.speechSynthesis.getVoices !== 'function'
  ) {
    return { supported: false, langs: [] };
  }

  try {
    let voices = window.speechSynthesis.getVoices();
    if (!voices.length) {
      voices = await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        const timer = setTimeout(() => {
          resolve(window.speechSynthesis.getVoices() || []);
        }, timeoutMs);
        const handler = () => {
          clearTimeout(timer);
          resolve(window.speechSynthesis.getVoices() || []);
        };
        if (typeof window.speechSynthesis.addEventListener === 'function') {
          window.speechSynthesis.addEventListener('voiceschanged', handler, { once: true });
        } else {
          clearTimeout(timer);
          resolve([]);
        }
      });
    }
    if (!voices.length) {
      return { supported: false, langs: [] };
    }
    const localVoices = voices.filter((v) => v.localService);
    const sourceVoices = localVoices.length > 0 ? localVoices : voices;
    const langs = [...new Set(sourceVoices.map((v) => v.lang).filter(Boolean))];
    return { supported: true, langs };
  } catch {
    return { supported: false, langs: [] };
  }
}

function detectCurrencyFormatInBrowser(): { cny: string | null; usd: string | null } {
  try {
    const cny = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: 'CNY',
    }).format(100);
    const usd = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: 'USD',
    }).format(100);
    return { cny, usd };
  } catch {
    return { cny: null, usd: null };
  }
}

function detectFlagEmojiInBrowser(): BrowserEnvironmentSnapshot['flagEmoji'] {
  if (typeof document === 'undefined') {
    return {
      supported: false,
      rendersAsFlagGlyph: null,
      note: '非浏览器环境，跳过国旗 Emoji 辅助参考',
    };
  }
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.measureText !== 'function') {
      return { supported: false, rendersAsFlagGlyph: null, note: '无法读取 Canvas 文本宽度' };
    }
    ctx.font = '32px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    const smileyWidth = ctx.measureText('😀').width;
    const flagWidth = ctx.measureText('🇺🇸').width;

    if (!smileyWidth || !flagWidth) {
      return { supported: false, rendersAsFlagGlyph: null, note: '未能测量 Emoji 渲染宽度' };
    }

    const rendersAsFlagGlyph = Math.abs(flagWidth - smileyWidth) <= smileyWidth * 0.35;
    const note = rendersAsFlagGlyph
      ? '按 Canvas 字形宽度推测，可显示为彩色国旗字形（低权重参考）'
      : '按 Canvas 字形宽度推测，可能以两位地区字母呈现（常见于 Windows，低权重参考）';

    return {
      supported: true,
      rendersAsFlagGlyph,
      note,
    };
  } catch {
    return { supported: false, rendersAsFlagGlyph: null, note: '国旗 Emoji 参考不可用' };
  }
}

export async function collectBrowserEnvironmentSnapshot(): Promise<BrowserEnvironmentSnapshot> {
  let timezone: string | null = null;
  let intlLocale: string | null = null;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    timezone = resolved.timeZone || null;
    intlLocale = resolved.locale || null;
  } catch {
    // 忽略异常
  }

  const now = new Date();
  const dateOffsetMinutes = Number.isFinite(now.getTimezoneOffset())
    ? now.getTimezoneOffset()
    : null;
  const intlOffsetMinutes = timezone ? getOffsetMinutesForTimeZone(timezone, now) : null;

  const languages =
    typeof navigator !== 'undefined'
      ? Array.from(
          navigator.languages && navigator.languages.length > 0
            ? navigator.languages
            : navigator.language
              ? [navigator.language]
              : [],
        )
      : [];

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const fontRes = detectChineseFontsInBrowser();
  const voiceRes = await detectSpeechVoicesInBrowser();
  const currencySample = detectCurrencyFormatInBrowser();
  const flagEmoji = detectFlagEmojiInBrowser();

  return {
    timezone,
    dateOffsetMinutes,
    intlOffsetMinutes,
    languages,
    intlLocale,
    simplifiedChineseFonts: fontRes.simplified,
    traditionalChineseFonts: fontRes.traditional,
    fontProbeSupported: fontRes.supported,
    speechVoiceLangs: voiceRes.langs,
    speechVoicesSupported: voiceRes.supported,
    currencySample,
    flagEmoji,
    osFamily: detectOsFamily(ua),
    browserFamily: detectBrowserFamily(ua),
  };
}

/**
 * 构造「网页能读到的本机信号」（4 项浏览器接口探测推断，严格区分三态、不计分、不给修改建议、不点名平台）
 */
export function buildChineseBrowserSignals(
  snapshot: BrowserEnvironmentSnapshot,
): ChineseBrowserSignalItem[] {
  const candidateFontTotal =
    SIMPLIFIED_CHINESE_FONTS.length + TRADITIONAL_CHINESE_FONTS.length;
  const matchedFonts = [
    ...new Set([
      ...snapshot.simplifiedChineseFonts,
      ...snapshot.traditionalChineseFonts,
    ]),
  ];

  // 1. 候选中文字体（Canvas measureText 宽度差 > 0.5px）
  let fontItem: ChineseBrowserSignalItem;
  if (!snapshot.fontProbeSupported) {
    fontItem = {
      id: 'chinese_fonts',
      label: '候选中文字体',
      state: 'unavailable',
      summary: '接口未读到（Canvas 测宽不可用或受限）',
      detail:
        '当前运行环境未能读取 Canvas measureText 文本宽度，无法对候选中文字体清单做基线比对。',
      method: 'Canvas measureText 宽度基线比对（差值 > 0.5px）',
    };
  } else if (matchedFonts.length > 0) {
    const preview = matchedFonts.slice(0, 5).join('、');
    fontItem = {
      id: 'chinese_fonts',
      label: '候选中文字体',
      state: 'matched',
      summary: `候选中文字体匹配 ${matchedFonts.length} 项（${preview}${matchedFonts.length > 5 ? ' 等' : ''}）`,
      detail: `在 ${candidateFontTotal} 个候选中文字体中，Canvas 宽度与默认基线相差大于 0.5px 的匹配项：${matchedFonts.join('、')}。此结果仅反映浏览器字体测宽推测（macOS/iOS 等系统全球预装多语字体），不证明用户身份或系统语言。`,
      method: 'Canvas measureText 宽度基线比对（差值 > 0.5px）',
    };
  } else {
    fontItem = {
      id: 'chinese_fonts',
      label: '候选中文字体',
      state: 'not_matched',
      summary: '已读取，候选清单里未发现匹配项',
      detail: `Canvas 测宽已执行，但在 ${candidateFontTotal} 个候选中文字体中未发现宽度差大于 0.5px 的字体。`,
      method: 'Canvas measureText 宽度基线比对（差值 > 0.5px）',
    };
  }

  // 2. 浏览器语音列表（window.speechSynthesis.getVoices）
  let voiceItem: ChineseBrowserSignalItem;
  if (!snapshot.speechVoicesSupported) {
    voiceItem = {
      id: 'speech_voices',
      label: '浏览器语音列表',
      state: 'unavailable',
      summary: '接口未读到（浏览器未暴露语音列表）',
      detail:
        '当前浏览器不支持 speechSynthesis.getVoices() 或返回空列表，未能读取语音语言标签。',
      method: 'window.speechSynthesis.getVoices()（优先 localService）',
    };
  } else {
    const cnVoices = snapshot.speechVoiceLangs.filter(isAnyChineseLang);
    const totalLangs = snapshot.speechVoiceLangs.length;
    if (cnVoices.length > 0) {
      const preview = cnVoices.slice(0, 3).join('、');
      voiceItem = {
        id: 'speech_voices',
        label: '浏览器语音列表',
        state: 'matched',
        summary: `浏览器返回的语音列表里包含中文（${preview}${cnVoices.length > 3 ? ' 等' : ''}，共 ${totalLangs} 种语言）`,
        detail: `已从浏览器语音接口读取到 ${totalLangs} 种语言标签，其中包含中文标签：${cnVoices.join('、')}。多语操作系统与浏览器通常会预置多国语音列表，仅作接口读数展示。`,
        method: 'window.speechSynthesis.getVoices()（优先 localService）',
      };
    } else {
      voiceItem = {
        id: 'speech_voices',
        label: '浏览器语音列表',
        state: 'not_matched',
        summary: `已读取（共 ${totalLangs} 种语言），列表中未发现中文语音`,
        detail: `已从浏览器语音接口读取到 ${totalLangs} 种语言标签，其中未发现中文（zh）语言条目。`,
        method: 'window.speechSynthesis.getVoices()（优先 localService）',
      };
    }
  }

  // 3. 本机货币格式样例（Intl.NumberFormat 主动格式化 100 CNY / 100 USD）
  let currencyItem: ChineseBrowserSignalItem;
  const { cny, usd } = snapshot.currencySample;
  if (!cny && !usd) {
    currencyItem = {
      id: 'currency_format',
      label: '本机货币格式样例',
      state: 'unavailable',
      summary: '接口未读到（未能生成货币格式样例）',
      detail: '无法通过 Intl.NumberFormat 生成 CNY 或 USD 的数字格式样例。',
      method: 'Intl.NumberFormat 默认区域格式化 100 CNY 与 100 USD',
    };
  } else {
    const sampleParts = [
      cny ? `100 CNY 显示为「${cny}」` : null,
      usd ? `100 USD 显示为「${usd}」` : null,
    ].filter((part): part is string => Boolean(part));
    const sampleText = sampleParts.join('，');
    const looksChineseCurrency =
      Boolean(cny && /^¥\s*100/.test(cny)) && Boolean(usd && /US\$|美元/.test(usd));

    if (looksChineseCurrency) {
      currencyItem = {
        id: 'currency_format',
        label: '本机货币格式样例',
        state: 'matched',
        summary: `本机格式样例：${sampleText}`,
        detail: `由浏览器默认区域格式化固定数值 100 得到的探测样例（${sampleText}），符合中文区域常见币种符号样式。此格式仅反映浏览器区域格式，不代表系统默认币种或真实所在地。`,
        method: 'Intl.NumberFormat 默认区域格式化 100 CNY 与 100 USD',
      };
    } else {
      currencyItem = {
        id: 'currency_format',
        label: '本机货币格式样例',
        state: 'not_matched',
        summary: `本机格式样例：${sampleText}（未发现中文区域常见币种格式）`,
        detail: `由浏览器默认区域格式化固定数值 100 得到的探测样例（${sampleText}），未匹配中文区域常见的「¥100 / US$100」格式。此结果仅作浏览器接口读数展示。`,
        method: 'Intl.NumberFormat 默认区域格式化 100 CNY 与 100 USD',
      };
    }
  }

  // 4. 国旗 Emoji 字形宽度推测（Canvas 比较 🇺🇸 与 😀 宽度，容差 35%）
  let flagItem: ChineseBrowserSignalItem;
  if (!snapshot.flagEmoji.supported || snapshot.flagEmoji.rendersAsFlagGlyph === null) {
    flagItem = {
      id: 'flag_emoji',
      label: '国旗 Emoji 字形宽度推测',
      state: 'unavailable',
      summary: '接口未读到（未能测量国旗 Emoji 字形宽度）',
      detail: 'Canvas 测宽不可用或返回空值，未能比较 🇺🇸 与 😀 的渲染字宽。',
      method: 'Canvas 比较 🇺🇸 与 😀 字形宽度（容差 35%）',
    };
  } else if (snapshot.flagEmoji.rendersAsFlagGlyph === false) {
    flagItem = {
      id: 'flag_emoji',
      label: '国旗 Emoji 字形宽度推测',
      state: 'matched',
      summary: '按字形宽度推测，可能显示为两位地区字母',
      detail:
        '通过 Canvas 比较 🇺🇸 与 😀 的渲染宽度（容差 35%），两者宽度差异超过容差，推测当前字体可能以两位地区字母呈现（常见于 Windows 或部分地区系统配置）。此为宽度推测，不能证明肉眼实际看到的字形。',
      method: 'Canvas 比较 🇺🇸 与 😀 字形宽度（容差 35%）',
    };
  } else {
    flagItem = {
      id: 'flag_emoji',
      label: '国旗 Emoji 字形宽度推测',
      state: 'not_matched',
      summary: '按字形宽度推测，可显示为彩色国旗字形',
      detail:
        '通过 Canvas 比较 🇺🇸 与 😀 的渲染宽度（容差 35%），两者宽度接近，推测可显示为彩色国旗字形（未发现拆分为字母的宽度差异）。此为宽度推测，不能证明肉眼实际看到的字形。',
      method: 'Canvas 比较 🇺🇸 与 😀 字形宽度（容差 35%）',
    };
  }

  return [fontItem, voiceItem, currencyItem, flagItem];
}

// ============================================================================
// 纯函数评估器：去重温和扣分 + 严格区分“设备内部矛盾”与“正常中文/跨区设置”
// ============================================================================

export function evaluateEnvironment(
  snapshot: BrowserEnvironmentSnapshot,
  context: EnvironmentEvaluationContext = {},
): EnvironmentReport {
  const ipCountry = normalizeCountryCode(
    context.ipCountry ?? context.ipReport?.geo.primary.countryCode,
  );
  const explicitExitTz =
    context.ipTimezone ?? context.ipReport?.geo.primary.timezone ?? null;
  const expectedTz =
    explicitExitTz || (ipCountry ? COUNTRY_FALLBACK_TIMEZONE[ipCountry] ?? null : null);
  const expectedOffset = expectedTz ? getOffsetMinutesForTimeZone(expectedTz) : null;
  const tzForAlignment =
    explicitExitTz ??
    (snapshot.timezone && ipCountry && TIMEZONE_TO_COUNTRY[snapshot.timezone] === ipCountry
      ? snapshot.timezone
      : expectedTz);
  const timezoneAlignment = compareTimezoneAlignment(
    snapshot.timezone,
    tzForAlignment,
    ipCountry,
  );
  const languageAlignment = compareLanguageAlignment(snapshot.languages, ipCountry);
  const isGreaterChinaIp =
    ipCountry === 'CN' || ipCountry === 'HK' || ipCountry === 'MO' || ipCountry === 'TW';
  const isChineseSpokenIp = isGreaterChinaIp || ipCountry === 'SG' || ipCountry === 'MY';

  const items: EnvironmentCheckItem[] = [];
  let chineseTracePoints = 0; // 0..100（仅作中文特征强度参考，不直接触发严重告警）
  let consistencyPenalty = 0; // 温和、不重复扣分，正常中文设备绝不再被打成 0/100

  // 1. 系统时区（地理时差仅作温和 notice，绝不打成 severe）
  {
    const tz = snapshot.timezone;
    const tzCountry = tz ? TIMEZONE_TO_COUNTRY[tz] ?? null : null;
    const isCnTz = tz ? CN_MAINLAND_TIMEZONES.has(tz) : false;
    const isHkTwTz = tz ? GREATER_CHINA_TIMEZONES.has(tz) : false;

    if (!tz) {
      items.push({
        id: 'timezone',
        name: '系统时区',
        status: 'unknown',
        weight: 30,
        detectedValue: '未获取到',
        expectedValue: expectedTz,
        evidence: '浏览器未返回 Intl 时区标识，暂无法与出口地区对照。',
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    } else if (isCnTz && ipCountry && ipCountry !== 'CN') {
      chineseTracePoints += 30;
      consistencyPenalty += 8;
      items.push({
        id: 'timezone',
        name: '系统时区',
        status: 'notice',
        weight: 30,
        detectedValue: tz,
        expectedValue: expectedTz ?? `${countryCodeToZh(ipCountry)}对应时区`,
        evidence: `本机时区为 ${tz}，与当前出口所在地${countryCodeToZh(ipCountry)}存在跨区时差。旅居、出差或日常办公均会出现该情况，属于温和提示，不必为此强行修改日常电脑时间。`,
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    } else if (isHkTwTz && ipCountry && !isGreaterChinaIp) {
      chineseTracePoints += 16;
      consistencyPenalty += 6;
      items.push({
        id: 'timezone',
        name: '系统时区',
        status: 'notice',
        weight: 30,
        detectedValue: tz,
        expectedValue: expectedTz ?? `${countryCodeToZh(ipCountry)}对应时区`,
        evidence: `本机时区为 ${tz}，与出口所在地${countryCodeToZh(ipCountry)}存在地理时差，属于常见跨区设置提示。`,
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    } else if (ipCountry && tzCountry && tzCountry !== ipCountry) {
      consistencyPenalty += 5;
      items.push({
        id: 'timezone',
        name: '系统时区',
        status: 'notice',
        weight: 30,
        detectedValue: tz,
        expectedValue: expectedTz ?? `${countryCodeToZh(ipCountry)}对应时区`,
        evidence: `本机时区 ${tz}（${countryCodeToZh(tzCountry)}）与出口所在地${countryCodeToZh(ipCountry)}不同，属于常规地理时差参考。`,
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    } else {
      if (isCnTz) chineseTracePoints += 30;
      items.push({
        id: 'timezone',
        name: '系统时区',
        status: 'normal',
        weight: 30,
        detectedValue: tz,
        expectedValue: expectedTz,
        evidence: ipCountry
          ? `本机时区 ${tz} 与出口国家${countryCodeToZh(ipCountry)}一致。`
          : `已读取本机时区 ${tz}。`,
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    }
  }

  // 2. UTC 偏移与 Date/Intl 设备内部自洽（仅在设备内部自相矛盾时标 severe，不再与 timezone 重复扣分）
  {
    const dateOff = snapshot.dateOffsetMinutes;
    const intlOff = snapshot.intlOffsetMinutes;
    if (dateOff === null) {
      items.push({
        id: 'utc_offset',
        name: '本机时钟自洽',
        status: 'unknown',
        weight: 10,
        detectedValue: '未获取到',
        expectedValue: expectedOffset !== null ? formatUtcOffsetFromJsOffset(expectedOffset) : null,
        evidence: '无法读取 Date.getTimezoneOffset()。',
        suggestion: null,
        source: 'Date / Intl 自洽校验',
      });
    } else if (intlOff !== null && Math.abs(dateOff - intlOff) > 15) {
      consistencyPenalty += 30;
      items.push({
        id: 'utc_offset',
        name: '本机时钟自洽',
        status: 'severe',
        weight: 10,
        detectedValue: `${formatUtcOffsetFromJsOffset(dateOff)}（Intl 为 ${formatUtcOffsetFromJsOffset(intlOff)}）`,
        expectedValue: 'Date 与 Intl 时区偏移应当完全一致',
        evidence: `同一设备内 Date 偏移（${formatUtcOffsetFromJsOffset(dateOff)}）与 Intl 时区偏移（${formatUtcOffsetFromJsOffset(intlOff)}）互相矛盾，通常是浏览器扩展只改写了其中一项时间接口。`,
        suggestion: '关闭或统一只修改局部时区参数的浏览器扩展，让系统时间与浏览器 Intl 时区保持自洽。',
        source: 'Date / Intl 交叉校验',
      });
    } else {
      if (
        dateOff === -480 &&
        ipCountry &&
        !isGreaterChinaIp &&
        ipCountry !== 'SG' &&
        ipCountry !== 'MY' &&
        ipCountry !== 'AU'
      ) {
        chineseTracePoints += 8;
      }
      items.push({
        id: 'utc_offset',
        name: '本机时钟自洽',
        status: 'normal',
        weight: 10,
        detectedValue: formatUtcOffsetFromJsOffset(dateOff),
        expectedValue: expectedOffset !== null ? formatUtcOffsetFromJsOffset(expectedOffset) : null,
        evidence: `本地 Date 偏移（${formatUtcOffsetFromJsOffset(dateOff)}）与 Intl 时区内部自洽。`,
        suggestion: null,
        source: 'Date / Intl 自洽校验',
      });
    }
  }

  // 3. 浏览器语言（温和提示 notice，绝不标 severe，绝不默认劝中文用户把英文移到第一位）
  {
    const langs = snapshot.languages;
    const primary = langs[0] ?? '';
    const hasSimplifiedFirst = primary ? isSimplifiedChineseLang(primary) : false;
    const hasTraditionalFirst = primary ? isTraditionalChineseLang(primary) : false;
    const hasAnySimplifiedLater = langs.slice(1).some(isSimplifiedChineseLang);
    const hasAnyChineseLater = langs.slice(1).some(isAnyChineseLang);
    const expectedLangs = ipCountry ? COUNTRY_EXPECTED_LANGS[ipCountry] ?? ['en'] : null;
    const primaryBase = primary.toLowerCase().split(/[-_]/)[0];

    if (!langs.length) {
      items.push({
        id: 'language',
        name: '浏览器语言',
        status: 'unknown',
        weight: 22,
        detectedValue: '未获取到',
        expectedValue: expectedLangs?.join(', ') ?? null,
        evidence: '无法读取 navigator.languages。',
        suggestion: null,
        source: 'navigator.languages',
      });
    } else if ((hasSimplifiedFirst || hasTraditionalFirst) && ipCountry && !isChineseSpokenIp) {
      chineseTracePoints += hasSimplifiedFirst ? 24 : 14;
      consistencyPenalty += 4;
      items.push({
        id: 'language',
        name: '浏览器语言',
        status: 'notice',
        weight: 22,
        detectedValue: langs.join(', '),
        expectedValue: expectedLangs?.join(', ') ?? 'en-US',
        evidence: `浏览器首选语言为 ${primary}，与出口所在地${countryCodeToZh(ipCountry)}主流语言不同。海外华人、旅居或习惯中文界面都属常见情况，无需为此强行更改日常使用语言。`,
        suggestion: null,
        source: 'navigator.languages',
      });
    } else if (hasAnySimplifiedLater && ipCountry && !isChineseSpokenIp) {
      chineseTracePoints += 12;
      items.push({
        id: 'language',
        name: '浏览器语言',
        status: 'normal',
        weight: 22,
        detectedValue: langs.join(', '),
        expectedValue: expectedLangs?.join(', ') ?? 'en-US',
        evidence: `首选语言为 ${primary}，备选列表中含中文偏好（属正常多语用户设置）。`,
        suggestion: null,
        source: 'navigator.languages',
      });
    } else if (
      ipCountry &&
      expectedLangs &&
      !expectedLangs.includes(primaryBase) &&
      primaryBase !== 'en'
    ) {
      if (hasAnyChineseLater) chineseTracePoints += 6;
      consistencyPenalty += 3;
      items.push({
        id: 'language',
        name: '浏览器语言',
        status: 'notice',
        weight: 22,
        detectedValue: langs.join(', '),
        expectedValue: expectedLangs.join(', '),
        evidence: `首选语言 ${primary} 与出口国家${countryCodeToZh(ipCountry)}常见语言（${expectedLangs.join(' / ')}）不同，属正常个人偏好参考。`,
        suggestion: null,
        source: 'navigator.languages',
      });
    } else {
      if (hasSimplifiedFirst) chineseTracePoints += 24;
      else if (hasTraditionalFirst) chineseTracePoints += 12;
      else if (hasAnyChineseLater) chineseTracePoints += 6;
      items.push({
        id: 'language',
        name: '浏览器语言',
        status: 'normal',
        weight: 22,
        detectedValue: langs.join(', '),
        expectedValue: expectedLangs?.join(', ') ?? null,
        evidence: `浏览器首选语言 ${primary}${ipCountry ? ` 与出口国家${countryCodeToZh(ipCountry)}常见语言兼容` : ''}。`,
        suggestion: null,
        source: 'navigator.languages',
      });
    }
  }

  // 4. Intl Locale（不再与 language 重复重扣）
  {
    const locale = snapshot.intlLocale;
    if (!locale) {
      items.push({
        id: 'intl_locale',
        name: 'Intl 区域格式',
        status: 'unknown',
        weight: 10,
        detectedValue: '未获取到',
        expectedValue: null,
        evidence: '未能读取 Intl.DateTimeFormat().resolvedOptions().locale。',
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    } else {
      if (isSimplifiedChineseLang(locale)) chineseTracePoints += 10;
      else if (isTraditionalChineseLang(locale)) chineseTracePoints += 5;
      items.push({
        id: 'intl_locale',
        name: 'Intl 区域格式',
        status: 'normal',
        weight: 10,
        detectedValue: locale,
        expectedValue: null,
        evidence: `浏览器默认区域格式为 ${locale}（跟随系统/浏览器语言设置）。`,
        suggestion: null,
        source: 'Intl.DateTimeFormat',
      });
    }
  }

  // 5. 中文字体（低权重系统参考，不扣一致性重分）
  {
    if (!snapshot.fontProbeSupported) {
      items.push({
        id: 'chinese_fonts',
        name: '中文字体痕迹',
        status: 'unknown',
        weight: 14,
        detectedValue: '未检测到（Canvas 不可用或受限）',
        expectedValue: null,
        evidence: '无法通过 Canvas measureText 比对已安装中文字体。',
        suggestion: null,
        source: 'Canvas measureText',
      });
    } else {
      const scCount = snapshot.simplifiedChineseFonts.length;
      const tcCount = snapshot.traditionalChineseFonts.length;
      const totalCn = scCount + tcCount;
      const isAppleOs = snapshot.osFamily === 'macos' || snapshot.osFamily === 'ios';

      if (scCount > 0 && ipCountry && !isChineseSpokenIp) {
        chineseTracePoints += isAppleOs ? Math.min(8, 3 + scCount) : Math.min(14, 6 + scCount * 2);
        const preview = snapshot.simplifiedChineseFonts.slice(0, 4).join('、');
        items.push({
          id: 'chinese_fonts',
          name: '中文字体痕迹',
          status: 'normal',
          weight: 14,
          detectedValue: `检测到 ${scCount} 个简体中文字体（${preview}${scCount > 4 ? ' 等' : ''}）`,
          expectedValue: isAppleOs ? 'macOS/iOS 全球预装，属正常系统特征' : '系统语言包附带字体',
          evidence: isAppleOs
            ? `检测到 ${preview} 等字体；Apple 设备全球均预装中文字体，属正常系统特征。`
            : `检测到 ${preview} 等中文系统字体，仅作低权重系统特征参考，无需卸载。`,
          suggestion: null,
          source: 'Canvas measureText 基线对比',
        });
      } else if (totalCn > 0) {
        if (scCount > 0) chineseTracePoints += isAppleOs ? 4 : 8;
        else if (tcCount > 0) chineseTracePoints += 4;
        const preview = [...snapshot.simplifiedChineseFonts, ...snapshot.traditionalChineseFonts]
          .slice(0, 4)
          .join('、');
        items.push({
          id: 'chinese_fonts',
          name: '中文字体痕迹',
          status: 'normal',
          weight: 14,
          detectedValue: `检测到 ${totalCn} 个中文字体（${preview}${totalCn > 4 ? ' 等' : ''}）`,
          expectedValue: null,
          evidence: '已测得常规系统字体集合。',
          suggestion: null,
          source: 'Canvas measureText 基线对比',
        });
      } else {
        items.push({
          id: 'chinese_fonts',
          name: '中文字体痕迹',
          status: 'normal',
          weight: 14,
          detectedValue: '未检测到常见中文专属字体',
          expectedValue: null,
          evidence: '基线宽度比对未检出微软雅黑、苹方、宋体等中文专属字体。',
          suggestion: null,
          source: 'Canvas measureText 基线对比',
        });
      }
    }
  }

  // 6. speechSynthesis 语音包（低权重参考，不触发告警）
  {
    if (!snapshot.speechVoicesSupported) {
      items.push({
        id: 'speech_voices',
        name: '系统语音包（TTS）',
        status: 'unknown',
        weight: 8,
        detectedValue: '未获取到',
        expectedValue: null,
        evidence: '当前浏览器未暴露 speechSynthesis 语音包列表。',
        suggestion: null,
        source: 'window.speechSynthesis',
      });
    } else {
      const cnVoices = snapshot.speechVoiceLangs.filter(isAnyChineseLang);
      const hasScVoice = cnVoices.some(isSimplifiedChineseLang);
      const totalLangs = snapshot.speechVoiceLangs.length;
      if (hasScVoice && totalLangs <= 8) chineseTracePoints += 6;
      items.push({
        id: 'speech_voices',
        name: '系统语音包（TTS）',
        status: 'normal',
        weight: 8,
        detectedValue: `共 ${totalLangs} 种语音语言${cnVoices.length ? `（含 ${cnVoices.slice(0, 2).join(', ')}）` : ''}`,
        expectedValue: null,
        evidence:
          totalLangs > 6
            ? `系统内置多国语音包（${totalLangs} 种语言），仅作背景参考。`
            : '系统语言包自带的语音列表，仅作低权重参考。',
        suggestion: null,
        source: 'window.speechSynthesis',
      });
    }
  }

  // 7. 币种格式（低权重参考，不再重复扣分）
  {
    const { cny, usd } = snapshot.currencySample;
    if (!cny && !usd) {
      items.push({
        id: 'currency_format',
        name: '币种格式特征',
        status: 'unknown',
        weight: 4,
        detectedValue: '未获取到',
        expectedValue: null,
        evidence: '无法通过 Intl.NumberFormat 生成币种样例。',
        suggestion: null,
        source: 'Intl.NumberFormat',
      });
    } else {
      const looksChineseCurrency =
        Boolean(cny && /^¥\s*100/.test(cny)) && Boolean(usd && /US\$|美元/.test(usd));
      if (looksChineseCurrency) chineseTracePoints += 4;
      items.push({
        id: 'currency_format',
        name: '币种格式特征',
        status: 'normal',
        weight: 4,
        detectedValue: `CNY: ${cny ?? '-'} · USD: ${usd ?? '-'}`,
        expectedValue: null,
        evidence: '默认货币格式跟随浏览器语言与区域设置，仅作背景参考。',
        suggestion: null,
        source: 'Intl.NumberFormat',
      });
    }
  }

  // 8. 国旗 Emoji（极低权重参考，绝不判 severe）
  {
    items.push({
      id: 'flag_emoji',
      name: '国旗 Emoji 渲染（低权重参考）',
      status: snapshot.flagEmoji.supported ? 'normal' : 'unknown',
      weight: 2,
      detectedValue:
        snapshot.flagEmoji.rendersAsFlagGlyph === true
          ? '完整国旗字形'
          : snapshot.flagEmoji.rendersAsFlagGlyph === false
            ? '拆分为两位地区字母'
            : '未测得',
      expectedValue: null,
      evidence: snapshot.flagEmoji.note,
      suggestion: null,
      source: 'Canvas Emoji 参考',
    });
  }

  // 9. 网络环境项：WebRTC（仅国外 STUN 真泄露为 severe，国内 STUN 额外地址为 notice）
  if (context.webrtc) {
    const wr = context.webrtc;
    const wrStatus: EnvironmentCheckItem['status'] =
      wr.status === 'critical'
        ? 'severe'
        : wr.status === 'risk' || wr.status === 'notice'
          ? 'notice'
          : wr.status === 'ok'
            ? 'normal'
            : 'unknown';
    if (wrStatus === 'severe') consistencyPenalty += 30;
    else if (wrStatus === 'notice') consistencyPenalty += 8;
    items.push({
      id: 'webrtc',
      name: 'WebRTC 地址对比',
      status: wrStatus,
      weight: 20,
      detectedValue:
        wr.leakedIps.length > 0
          ? `观察到额外地址 ${wr.leakedIps.join(', ')}`
          : wr.globalStunIps.length > 0
            ? wr.globalStunIps.join(', ')
            : wr.conclusion,
      expectedValue: '与网页主出口一致或仅 mDNS',
      evidence: wr.evidence,
      suggestion: wr.suggestion ?? null,
      source: '国内外 STUN 对比',
    });
  }

  // 10. 网络环境项：DNS
  if (context.dns) {
    const dns = context.dns;
    const dnsStatus: EnvironmentCheckItem['status'] =
      dns.status === 'critical' || dns.status === 'risk'
        ? 'severe'
        : dns.status === 'notice'
          ? 'notice'
          : dns.status === 'ok'
            ? 'normal'
            : 'unknown';
    if (dnsStatus === 'severe') consistencyPenalty += 24;
    else if (dnsStatus === 'notice') consistencyPenalty += 6;
    items.push({
      id: 'dns',
      name: dns.beta ? 'DNS 解析服务商（Beta）' : 'DNS 解析服务商',
      status: dnsStatus,
      weight: 15,
      detectedValue:
        dns.resolvers.length > 0
          ? [
              ...new Set(
                dns.resolvers
                  .slice(0, 2)
                  .map((r) => `${r.isp ?? r.ip}${r.country ? ` (${r.country})` : ''}`),
              ),
            ].join('、')
          : dns.conclusion,
      expectedValue: ipCountry ? `${countryCodeToZh(ipCountry)}或公共 Anycast DNS` : null,
      evidence: dns.evidence,
      suggestion: dns.suggestion ?? null,
      source: dns.source,
    });
  }

  // 11. 网络环境项：IPv6（使用真实来源与诚实 3 态表述，绝不把 cloudflare-cn.com 标错）
  if (context.egress) {
    const v6Detail = getObservedIpv6Detail(context.egress, ipCountry);
    const v6ItemStatus: EnvironmentCheckItem['status'] =
      v6Detail.scope === 'none'
        ? 'normal'
        : v6Detail.hasCrossRegionConflict
          ? 'notice'
          : 'normal';
    if (v6Detail.hasCrossRegionConflict) consistencyPenalty += 6;

    items.push({
      id: 'ipv6',
      name: 'IPv6 双栈出口',
      status: v6ItemStatus,
      weight: 10,
      detectedValue: v6Detail.ip
        ? `${v6Detail.ip}${v6Detail.providerHint ? `（${v6Detail.providerHint}）` : ''}`
        : '本次未测得 IPv6',
      expectedValue: '双栈启用时宜与 IPv4 归属同地区',
      evidence: v6Detail.summary,
      suggestion: v6Detail.hasCrossRegionConflict
        ? '如希望双栈出口地区一致，可核对本机 IPv6 网络与 IPv4 出口所在地区是否相同。'
        : null,
      source: v6Detail.source,
    });
  }

  const clampedTrace = Math.min(100, Math.max(0, Math.round(chineseTracePoints)));
  const chineseTraceLevel: EnvironmentReport['chineseTraceLevel'] =
    clampedTrace >= 55
      ? 'high'
      : clampedTrace >= 30
        ? 'medium'
        : clampedTrace >= 10
          ? 'low'
          : 'none';

  const consistencyScore = Math.max(0, Math.min(100, Math.round(100 - consistencyPenalty)));

  const severeCount = items.filter((i) => i.status === 'severe').length;
  const noticeCount = items.filter((i) => i.status === 'notice').length;

  let status: ProbeStatus = 'ok';
  if (severeCount >= 2) {
    status = 'critical';
  } else if (severeCount === 1) {
    status = 'risk';
  } else if (noticeCount > 0) {
    status = 'notice';
  }

  const suggestions = buildPrioritySuggestions({
    environmentItems: items,
    webrtc: context.webrtc ?? null,
    dns: context.dns ?? null,
    egress: context.egress ?? null,
    ipCountry,
    browserFamily: snapshot.browserFamily,
    osFamily: snapshot.osFamily,
  });

  const headline = buildEnvironmentHeadline(severeCount, noticeCount);
  const chineseBrowserSignals = buildChineseBrowserSignals(snapshot);

  return {
    status,
    consistencyScore,
    chineseTraceLevel,
    headline,
    items,
    suggestions,
    timezoneAlignment,
    languageAlignment,
    chineseBrowserSignals,
    latencyMs: context.latencyMs ?? 0,
  };
}

function buildEnvironmentHeadline(severeCount: number, noticeCount: number): string {
  if (severeCount >= 1) {
    return `检测到 ${severeCount} 项高优先核对的网络或设备内部异常`;
  }
  if (noticeCount > 0) {
    return `本机未见严重异常，另有 ${noticeCount} 项温和差异供按需核对`;
  }
  return '本机设置与已测网络通道未见明显冲突';
}

// ============================================================================
// 合并 IP + 环境 + 分流 + 平台后的「优先核对（0–3 条）」与一句总评生成器
// ============================================================================

export interface CombinedSuggestionsInput {
  ipReport?: IpReport | null;
  environmentItems?: EnvironmentCheckItem[];
  webrtc?: WebRtcReport | null;
  dns?: DnsLeakReport | null;
  egress?: EgressReport | null;
  platforms?: Partial<Record<PlatformId, PlatformVerdict | null>>;
  ipCountry?: string | null;
  browserFamily?: BrowserFamily;
  osFamily?: BrowserEnvironmentSnapshot['osFamily'];
}

interface CandidateSuggestion extends Omit<FixSuggestion, 'priority'> {
  rankWeight: number;
}

const SEVERITY_ORDER: Record<FixSuggestion['severity'], number> = {
  critical: 3,
  high: 2,
  medium: 1,
};

/**
 * 按真实影响生成面向 C 端的「优先核对」清单：
 * - 上限 3 条，允许 0 条，只有 1 条值得查就只给 1 条；
 * - 彻底移除机房整改命令、移除默认改英文/改系统时间处方；
 * - 每条提供清晰三段式（observed / whenToCare / howToVerify）+ 当前浏览器真实可用的纯环境设置入口。
 */
export function buildPrioritySuggestions(input: CombinedSuggestionsInput): FixSuggestion[] {
  const candidates: CandidateSuggestion[] = [];
  const seenIds = new Set<string>();
  const browserFamily = input.browserFamily ?? 'unknown';
  const osFamily = input.osFamily ?? 'unknown';
  const isMobileOs = osFamily === 'android' || osFamily === 'ios';
  const ipCountry =
    normalizeCountryCode(input.ipCountry) ??
    normalizeCountryCode(input.ipReport?.geo.primary.countryCode);

  // 分流正证据判定：国外通道确实走主出口时，国内额外地址属于预期分流，不进清单
  const split = assessSplitRouting({
    mainIp: input.ipReport?.ip ?? null,
    mainCountry: ipCountry,
    webrtc: input.webrtc,
    egress: input.egress,
  });

  const pushCandidate = (item: CandidateSuggestion) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    candidates.push(item);
  };

  // 1. IP 本身命中高危风险（Tor / 确认黑名单 / 外部滥用标记 / 高危邻居 / 商业 VPN·代理 / 其他 0 命中低分；绝不把未命中黑名单的地址误报成上榜！）
  if (input.ipReport) {
    const { score, flags, neighbor } = input.ipReport;
    // 复用全站唯一共享事实源，绝不把纯「外部滥用情报」占位计数当成公开黑名单上榜
    const hasDirectBlacklist = hasDirectBlacklistHit(input.ipReport);
    const isNeighborHeavy =
      neighbor.level === 'heavy' ||
      neighbor.level === 'elevated' ||
      neighbor.flaggedCount >= 20 ||
      neighbor.highConfidenceCount >= 10;
    const isVpnOrProxy =
      flags.isVpn || flags.isProxy || flags.isWarp || flags.isResidentialProxy;

    if (flags.isTor) {
      const observed = '该地址命中公开 Tor 出口节点名单。';
      const whenToCare =
        '用于账号登录、注册、支付或访问风控严格的网站时，Tor 出口很容易触发人机验证或直接被拒。';
      const howToVerify =
        '若需访问对 IP 信誉敏感的服务，请直接更换常规干净出口地址后回到本页点击「重新检测」。';

      pushCandidate({
        id: 'fix-ip-risk',
        severity: 'critical',
        rankWeight: 100,
        title: '当前地址为 Tor 出口节点，极易触发平台拦截',
        action: '这是出口 IP 本身的匿名网络属性，改浏览器设置无效；请直接更换常规干净的出口地址。',
        detail: `${observed} ${whenToCare}`,
        observed,
        whenToCare,
        howToVerify,
        guide: buildExitReputationActionGuide('tor'),
        category: 'ip',
      });
    } else if (hasDirectBlacklist) {
      const cleanSummary =
        flags.blacklistSummary && !flags.blacklistSummary.includes('未见命中')
          ? `（${flags.blacklistSummary}）`
          : '';
      const observed = `该地址命中公开黑名单记录${cleanSummary}，当前纯净度为 ${score.value ?? '未知'} 分。`;
      const whenToCare =
        '用于账号登录、注册、支付或访问风控严格的网站时，黑名单记录很容易触发高频验证或直接拦截。';
      const howToVerify =
        '更换其他未命中黑名单的出口地址后回到本页点击「重新检测」，确认黑名单记录清零。';

      pushCandidate({
        id: 'fix-ip-risk',
        severity: 'critical',
        rankWeight: 100,
        title: '当前 IP 命中公开黑名单，易触发额外风控拦截',
        action: '这是出口 IP 本身的信誉问题，改浏览器设置无效；若用于登录或注册，请直接更换未命中黑名单的出口地址。',
        detail: `${observed} ${whenToCare}`,
        observed,
        whenToCare,
        howToVerify,
        guide: buildExitReputationActionGuide('blacklist'),
        category: 'ip',
      });
    } else if (flags.isAbuser) {
      const observed = `当前实时黑名单未见本地址上榜，但外部风控情报标记了滥用风险，综合纯净度为 ${score.value ?? '未知'} 分。`;
      const whenToCare =
        '即使实时黑名单未直接收录，外部风控库的滥用标记仍可能使敏感网站收紧核验或增加人机验证。';
      const howToVerify =
        '查看下方评分账单确认标记来源；若频繁遇到验证或受阻，更换低风险独立出口后回到本页复测。';
      const externalAbuseGuide: ActionGuide = {
        plainSummary:
          '外部风控源标记了该地址的滥用风险，但当前实时黑名单未见上榜。改浏览器设置无效，按实际使用体验决定是否更换出口。',
        effort: '1 分钟 · 无需改浏览器',
        branches: [
          {
            id: 'exit-external-abuse',
            label: '核对来源或换出口',
            when: '实时黑名单未上榜，但外部风控源有滥用标记',
            verdictBadge: { label: '按实际体验更换干净出口', tone: 'check' },
            steps: [
              {
                title: '查看本页「分数是怎么来的」与明细中的外部情报来源',
                detail: '确认该标记来自哪家外部风控库，若日常访问顺畅可先保持观察。',
              },
              {
                title: '若频繁触发人机验证或受限，更换低复用独立出口后回来点「重新检测」',
                detail: '确认外部风控标记消失、综合纯净度恢复正常。',
              },
            ],
          },
        ],
        doneWhen: '更换出口后重新检测，外部风控滥用标记消失且综合评分回升即可。',
      };

      pushCandidate({
        id: 'fix-ip-risk',
        severity: score.value !== null && score.value < 50 ? 'critical' : 'high',
        rankWeight: 98,
        title: '外部风控源标记了滥用风险（当前实时黑名单未见上榜）',
        action: '这是出口 IP 的外部风控记录，改浏览器设置无效；若用于重要登录或频繁弹验证，建议更换低风险的独立出口地址。',
        detail: `${observed} ${whenToCare}`,
        observed,
        whenToCare,
        howToVerify,
        guide: externalAbuseGuide,
        category: 'ip',
      });
    } else if (score.value !== null && score.value < 50) {
      if (isNeighborHeavy) {
        const observed = `本次公开黑名单未见本地址直接命中，但同 /24 网段（${neighbor.cidr24 ?? '同网段'}）检出 ${neighbor.flaggedCount} 个异常邻居，综合纯净度为 ${score.value} 分。`;
        const whenToCare =
          '同网段异常邻居偏多时，部分风控严格的网站可能按网段连带收紧核验或增加人机验证。';
        const howToVerify =
          '换一条前三段不同的新网段出口地址后回到本页复测，确认同 /24 异常邻居降至较低水平。';

        pushCandidate({
          id: 'fix-ip-risk',
          severity: 'critical',
          rankWeight: 100,
          title: '同网段异常邻居偏多（本 IP 未直接上榜）',
          action: '这是整段 /24 网段连带风险，改浏览器设置无效；若用于重要登录或频繁弹验证，建议更换前三段不同的新网段出口。',
          detail: `${observed} ${whenToCare}`,
          observed,
          whenToCare,
          howToVerify,
          guide: buildExitReputationActionGuide('neighbor'),
          category: 'ip',
        });
      } else if (isVpnOrProxy) {
        const providerHint = flags.vpnProvider ? `（${flags.vpnProvider}）` : '';
        const observed = `本次公开黑名单未见本地址命中，但该地址被标记为高复用商业 VPN / 代理出口${providerHint}，综合纯净度为 ${score.value} 分。`;
        const whenToCare =
          '商业共享出口多人复用，访问对风控敏感的服务时较容易出现高频验证码或登录受阻。';
        const howToVerify =
          '更换低复用、无代理标记的独立出口地址后复测，确认匿名网络项恢复正常。';

        pushCandidate({
          id: 'fix-ip-risk',
          severity: 'critical',
          rankWeight: 100,
          title: '当前地址属于高复用 VPN / 代理出口（本 IP 未直接上榜）',
          action: '改浏览器设置无法消除共享出口属性；若高频遇到验证或受阻，请换低复用的独立出口地址。',
          detail: `${observed} ${whenToCare}`,
          observed,
          whenToCare,
          howToVerify,
          guide: buildExitReputationActionGuide('vpn'),
          category: 'ip',
        });
      } else {
        const observed = `本次公开黑名单未见本地址命中，但出口综合信誉分偏低（${score.value} 分 · ${score.label}），触发了网段属性或归属相关扣分。`;
        const whenToCare =
          '日常使用顺畅可继续观察；若在敏感网站频繁遇到人机验证或登录受限，建议对照下方扣分账单决定是否更换出口。';
        const howToVerify =
          '查看下方「分数是怎么来的」确认具体扣分来源；如需更换出口，换完后回到本页复测。';
        const lowScoreGuide: ActionGuide = {
          plainSummary:
            '本次公开黑名单未见本地址命中，低分来自网段属性、归属或其他风险扣分项。改浏览器设置无效，按实际体验决定是否更换出口。',
          effort: '1 分钟 · 无需改浏览器',
          branches: [
            {
              id: 'exit-low-score-check',
              label: '查看账单或换出口',
              when: '本地址未直接上黑名单，但综合信誉分偏低',
              verdictBadge: { label: '先看扣分项，按需换出口', tone: 'check' },
              steps: [
                {
                  title: '先看下方「分数是怎么来的」确认具体扣分原因',
                  detail: '核对是网段属性、归属分歧还是共享特征拉低了综合评分。',
                },
                {
                  title: '若经常触发验证码或受限，更换低风险独立出口后再测',
                  detail: '回来点「重新检测」，确认综合信誉分提升且无高危扣分。',
                },
              ],
            },
          ],
          doneWhen: '更换出口后重新检测，综合信誉分回升且不再触发高危扣分即可。',
        };

        pushCandidate({
          id: 'fix-ip-risk',
          severity: 'high',
          rankWeight: 96,
          title: '出口综合信誉分偏低（本次公开黑名单未见本地址命中）',
          action: '先对照下方扣分账单确认原因；若频繁遇到验证或受限，直接更换低风险的独立出口地址。',
          detail: `${observed} ${whenToCare}`,
          observed,
          whenToCare,
          howToVerify,
          guide: lowScoreGuide,
          category: 'ip',
        });
      }
    }
  }

  // 2. 国外 STUN WebRTC 观察到非主出口公网地址（高优先级核对）
  if (input.webrtc && input.webrtc.status === 'critical') {
    const globalObservers = input.webrtc.candidates
      .filter((c) => c.region === 'global' && c.ips.length > 0)
      .map((c) => formatStunServerLabel(c.stunServer));
    const observerLabel = [...new Set(globalObservers)].join(' / ') || '国外 STUN';
    const observed = `${observerLabel} 通过 WebRTC 观察到了与网页主出口不同的公网地址（${input.webrtc.globalStunIps.join('、') || input.webrtc.leakedIps.join('、')}）。`;
    const whenToCare =
      '这意味着海外网站无需借助国内服务，即可直接在浏览器内读到另一个公网地址。';
    const howToVerify = buildWebRtcBrowserGuide(browserFamily, osFamily);

    pushCandidate({
      id: 'fix-webrtc-global',
      severity: 'critical',
      rankWeight: 95,
      title: `国外 WebRTC 测试（${observerLabel}）观察到与主出口不同的公网地址`,
      action: isMobileOs
        ? '手机浏览器无法安装桌面扩展，请先切换网络或排查系统连接设置后在本机重新检测。'
        : browserFamily === 'firefox'
          ? '在 Firefox 地址栏打开 about:config，将 media.peerconnection.ice.default_address_only 设为 true 后重新检测。'
          : browserFamily === 'chrome' || browserFamily === 'edge'
            ? 'Chrome / Edge 无原生开关，请安装 Google 官方扩展「WebRTC Network Limiter」并选第 2 项（仅使用默认公网接口）后重新检测。'
            : browserFamily === 'safari'
              ? 'Safari 请在「Safari 设置 → 网站 → 摄像头 / 麦克风」收回不必要的音视频权限后重新检测，仍以 STUN 实测为准。'
              : '请按所用桌面浏览器的 WebRTC 隐私策略调整（Chrome / Edge 可装官方扩展，Firefox 可在 about:config 开启仅默认地址，Safari 可收回不必要的音视频权限）后重新检测；手机端请先切换网络后在本机重新检测。',
      detail: input.webrtc.evidence,
      observed,
      whenToCare,
      howToVerify,
      guide: buildWebRtcActionGuide('global_leak'),
      category: 'environment',
    });
  }

  // 3. 设备内部时钟自相矛盾（Date 与 Intl 打架）
  const offsetItem = input.environmentItems?.find((i) => i.id === 'utc_offset');
  if (offsetItem?.status === 'severe') {
    const observed = offsetItem.evidence;
    const whenToCare =
      '正常操作系统中 Date 与 Intl 时区始终一致；两者互相矛盾往往会被直接识别为改写浏览器环境的痕迹。';
    const howToVerify =
      '检查是否安装了只改写单一时区 API 的浏览器扩展或脚本，关闭后刷新本页点击「重新检测」，确认两项偏移恢复一致。';

    pushCandidate({
      id: 'fix-tz-self-conflict',
      severity: 'critical',
      rankWeight: 92,
      title: '同一设备内 Date 偏移与 Intl 时区互相矛盾',
      action: '打开扩展管理页（chrome://extensions），关闭只改写局部时区接口或防指纹的冲突扩展，恢复系统与浏览器自洽。',
      detail: offsetItem.evidence,
      observed,
      whenToCare,
      howToVerify,
      guide: buildClockContradictionActionGuide(),
      category: 'environment',
    });
  }

  // 4. DNS 解析经过中国大陆（全受限 / 混合分流）或跨区非公共运营商 DNS
  if (input.dns && (input.dns.status === 'critical' || input.dns.status === 'risk')) {
    const observed = input.dns.conclusion;
    const whenToCare =
      '出口位于海外但域名解析仍经过本地运营商 DNS 时，上游网络或依赖 DNS 归属地的服务会观察到跨区差异。';
    const howToVerify = buildDnsBrowserGuide(browserFamily, osFamily);
    const guideVariant = input.dns.status === 'critical' ? 'all_cn' : 'cross_region';

    pushCandidate({
      id: 'fix-dns',
      severity: 'high',
      rankWeight: 85,
      title: input.dns.conclusion,
      action:
        '先在浏览器把安全 DNS 设为「开启 + 自定义」（Cloudflare / Google）；若系统已接管或打不开网页则设为「关闭」。',
      detail: input.dns.evidence,
      observed,
      whenToCare,
      howToVerify,
      guide: buildDnsActionGuide(guideVariant),
      category: 'environment',
    });
  } else if (input.dns && input.dns.status === 'notice' && input.dns.cnLeakScope === 'mixed_split') {
    const observed = input.dns.conclusion;
    const whenToCare =
      '部分测试域名走海外、部分走国内常见于按域名分流。日常使用无异常可保持现状；如需全部统一走海外解析再按步骤调整。';
    const howToVerify = buildDnsBrowserGuide(browserFamily, osFamily);

    pushCandidate({
      id: 'fix-dns-mixed',
      severity: 'medium',
      rankWeight: 56,
      title: '测试域名存在混合 DNS 解析（同时含海外与国内解析器）',
      action: '常见于按域名分流，日常正常可不管；想统一走海外可调浏览器安全 DNS。',
      detail: input.dns.evidence,
      observed,
      whenToCare,
      howToVerify,
      guide: buildDnsActionGuide('mixed_split'),
      category: 'environment',
    });
  }

  // 5. 平台明确观察到地区不支持
  const unsupportedPlatforms = Object.values(input.platforms ?? {}).filter(
    (p): p is PlatformVerdict => Boolean(p && p.status === 'unsupported'),
  );
  if (unsupportedPlatforms.length > 0) {
    const names = unsupportedPlatforms.map((p) => p.name).join(' / ');
    const observed = unsupportedPlatforms
      .map((p) => `${p.name}（${p.seenCountry ? countryCodeToZh(p.seenCountry) : '受限地区'}）`)
      .join('、');
    const whenToCare = '目标平台对受限地区的网络访问通常会直接拒绝登录或返回地区错误。';
    const howToVerify =
      '核对下方「谁能看到你哪个 IP」及对应平台专页显示的出口地区；调整网络环境后点「重新检测」确认该平台变为「地区可访问」。';

    pushCandidate({
      id: 'fix-platform-region',
      severity: 'high',
      rankWeight: 80,
      title: `${names} 当前检测出口位于不支持地区`,
      action: '这是出口所在地问题，改浏览器设置无效；请将网络出口切换至官方支持的国家/地区后再重新检测。',
      detail: unsupportedPlatforms.map((p) => `${p.name}：${p.evidence}`).join('；'),
      observed: `本次观测到 ${observed} 命中平台地区限制。`,
      whenToCare,
      howToVerify,
      guide: buildRegionUnsupportedActionGuide(names, false),
      category: 'platform',
    });
  }

  // 6. 仅国内 STUN 观察到另一个公网地址（温和 medium 提示，绝不恐吓）
  if (
    input.webrtc &&
    input.webrtc.hasDomesticLeak &&
    input.webrtc.status !== 'critical' &&
    split.webrtc !== 'expected_split'
  ) {
    const chinaObservers = input.webrtc.candidates
      .filter((c) => c.region === 'china' && c.ips.length > 0)
      .map((c) => formatStunServerLabel(c.stunServer));
    const observerLabel = [...new Set(chinaObservers)].join(' / ') || '国内 STUN';
    const observed = `${observerLabel} 返回了与网页主出口不同的公网地址（本次没拿到国外 STUN 的对照结果，无法确认只是国内分流）。`;
    const whenToCare =
      '若这属于你预期的国内直连分流，可以保留现状；仅当你不希望网页通过国内 STUN 读到第二个公网地址时才需要处理。';
    const howToVerify = buildWebRtcBrowserGuide(browserFamily, osFamily);

    pushCandidate({
      id: 'fix-webrtc-domestic',
      severity: 'medium',
      rankWeight: 58,
      title: `国内 WebRTC 测试（${observerLabel}）观察到另一个公网地址`,
      action: isMobileOs
        ? '若属于预期网络分流可保留现状；手机浏览器无法安装桌面扩展，若在意额外地址请先切换网络后在本机重新检测。'
        : '若属于预期网络分流可保留现状；若在意网页读到额外地址，按下方浏览器指引限制即可。',
      detail: input.webrtc.evidence,
      observed,
      whenToCare,
      howToVerify,
      guide: buildWebRtcActionGuide('domestic_unproven'),
      category: 'environment',
    });
  }

  // 7. 不同 AI 平台回显了不同出口 IP
  if (input.egress?.splitRoutingDetected) {
    const aiEndpoints = input.egress.endpoints.filter((e) => e.category === 'ai' && e.ip);
    const aiUnique = new Set(aiEndpoints.map((e) => e.ip));
    if (aiUnique.size > 1) {
      const observed = aiEndpoints
        .map((e) => `${e.label} 看到 ${e.ip}${e.country ? ` (${e.country})` : ''}`)
        .join('，');
      const whenToCare =
        '不同 AI 网站落到了不同出口地址，可能导致各平台地区表现不一致。';
      const howToVerify =
        '展开下方多站出口对照表核对各平台回显出口；如需调整，完成后点击「重新检测」确认各 AI 站点归属一致。';

      pushCandidate({
        id: 'fix-ai-split',
        severity: 'medium',
        rankWeight: 54,
        title: '不同 AI 平台看到了不同的出口 IP',
        action: '对照多站出口表核实各 AI 平台实际回显的出口地址是否符合你的预期。',
        detail: input.egress.summary,
        observed,
        whenToCare,
        howToVerify,
        category: 'routing',
      });
    }
  }

  // 8. IPv6 跨地区冲突（仅当实测到跨国国际双栈冲突时提示；仅国内站测得 IPv6 尚不能判断海外双栈，不推关闭网卡 IPv6）
  if (input.egress) {
    const v6Detail = getObservedIpv6Detail(input.egress, ipCountry);
    if (
      v6Detail.scope === 'international' &&
      v6Detail.hasCrossRegionConflict &&
      v6Detail.ip &&
      split.ipv6 !== 'expected_split'
    ) {
      const observed = v6Detail.summary;
      const whenToCare =
        '现代浏览器访问同时支持 IPv4 与 IPv6 的网站时常会优先走 IPv6，跨区双栈可能导致目标站看到的地区与 IPv4 不一致。';
      const howToVerify =
        '若在意双栈归属一致，可核对本机网络设置中的 IPv6 出口地区；调整后点「重新检测」查看 IPv6 项是否不再跨区。';

      pushCandidate({
        id: 'fix-ipv6',
        severity: 'medium',
        rankWeight: 48,
        title: `检测到与 IPv4 跨区的 IPv6 出口${v6Detail.providerHint ? `（${v6Detail.providerHint}）` : ''}`,
        action: '最快做法：在系统网络里关闭公网 IPv6（macOS 选「仅本地链接」，Windows 取消勾选 IPv6）。',
        detail: v6Detail.summary,
        observed,
        whenToCare,
        howToVerify,
        guide: buildIpv6ActionGuide(),
        category: 'routing',
      });
    }
  }

  return candidates
    .sort((a, b) => {
      const sevDiff = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
      if (sevDiff !== 0) return sevDiff;
      return b.rankWeight - a.rankWeight;
    })
    .slice(0, 3)
    .map((item, idx) => ({
      id: item.id,
      priority: (idx + 1) as 1 | 2 | 3,
      severity: item.severity,
      title: item.title,
      action: item.action,
      detail: item.detail,
      observed: item.observed,
      whenToCare: item.whenToCare,
      howToVerify: item.howToVerify,
      ...(item.guide ? { guide: item.guide } : {}),
      category: item.category,
    }));
}

/**
 * 重构一句总评：
 * - 拆清「地址本身」与「本机另有发现」两层；
 * - 消除负面主句后接「；但」的语文病句；
 * - 加载中间态（!ipReport 或 isComplete === false）绝不提前报平安（「未见明显异常」）或输出「证据不足」；
 * - 绝不使用「露馅」「真实出口」，绝不在指定 IP 末尾追加多余的「（指定 IP 离线与在线核验完成）」。
 */
export function buildOverallHeadline(input: {
  ipReport?: IpReport | null;
  environment?: EnvironmentReport | null;
  webrtc?: WebRtcReport | null;
  dns?: DnsLeakReport | null;
  egress?: EgressReport | null;
  mode?: 'self' | 'lookup';
  /** 自检模式下是否已完成全部动态通道核验（未传时默认 true 以保持单测与静态调用兼容） */
  isComplete?: boolean;
}): string {
  const report = input.ipReport;
  if (!report || report.isPrivate) {
    return '';
  }

  const scoreVal = report.score.value;
  const isDc = report.ipType === 'datacenter' || report.flags.isDatacenter;
  const isBackbone = report.ipTypeReasonCode === 'backbone_transit';
  const hasBlacklist =
    report.flags.isTor ||
    report.flags.inSpamhausDrop ||
    report.flags.inAsnDrop ||
    report.flags.ipsumHits >= 3 ||
    report.flags.inBitwire ||
    (report.flags.effectiveDnsblHits?.length ?? 0) > 0;

  let addressClause: string;
  let isPositiveAddress = false;

  if (scoreVal === null || report.score.insufficientEvidence) {
    addressClause = '该地址可用证据不足，暂不出总分';
  } else if (scoreVal >= 90) {
    isPositiveAddress = true;
    addressClause = isDc
      ? '该地址极度纯净（数据中心/机房段）'
      : '该地址极度纯净，本次查询名单未见异常';
  } else if (scoreVal >= 80) {
    isPositiveAddress = true;
    addressClause = isDc
      ? '该地址本身较干净，属于数据中心/机房段'
      : isBackbone
        ? '该地址本身较干净，属于骨干转接网络'
        : '该地址整体较干净，未见明显风险记录';
  } else if (scoreVal >= 65) {
    addressClause = isDc
      ? '该地址属于机房段，纯净度中性（轻度风控）'
      : isBackbone
        ? '该地址属于骨干转接网络，纯净度中性'
        : '该地址纯净度中性，未命中公开黑名单';
  } else if (scoreVal >= 50) {
    addressClause = isDc
      ? '该地址属于机房段，纯净度偏杂（中度风控）'
      : '该地址纯净度偏杂，存在中度风控信号';
  } else if (scoreVal >= 30) {
    addressClause = hasBlacklist
      ? '该地址命中公开风险记录，风险偏高'
      : '该地址存在明显风险信号，风险偏高';
  } else {
    addressClause = '该地址属极高风险，命中多项高危记录';
  }

  if (input.mode === 'lookup') {
    return `${addressClause}。`;
  }

  // 本机另有发现（只汇报真正值得关注的观测，不拿普通中文/时区吓人）
  const localFindings: string[] = [];
  const wr = input.webrtc;
  if (wr?.status === 'critical') {
    localFindings.push('国外 WebRTC 测试观察到额外公网地址');
  } else if (wr?.hasDomesticLeak) {
    const split = assessSplitRouting({
      mainIp: report.ip,
      mainCountry: report.geo.primary.countryCode ?? null,
      webrtc: wr,
      egress: input.egress,
    });
    if (split.webrtc !== 'expected_split') {
      localFindings.push('国内 WebRTC 测试观察到额外公网地址');
    }
  }

  if (input.dns && (input.dns.status === 'critical' || input.dns.status === 'risk')) {
    localFindings.push('DNS 解析经过跨区运营商服务器');
  }

  const hasClockConflict = input.environment?.items.some(
    (i) => i.id === 'utc_offset' && i.status === 'severe',
  );
  if (hasClockConflict) {
    localFindings.push('本机时钟读数内部不一致');
  }

  const isComplete = input.isComplete ?? true;

  // 严格杜绝加载中间态“提前报平安”：未收口前绝不输出「本机网络通道与设备时钟未见明显异常」
  if (!isComplete) {
    if (localFindings.length > 0) {
      const connector = isPositiveAddress ? '；但已发现' : '；同时已发现';
      return `${addressClause}${connector}${localFindings.join('，')}，其余通道核验中…`;
    }
    return `${addressClause}；正在核验网络通道与平台连通性…`;
  }

  if (localFindings.length > 0) {
    const connector = isPositiveAddress ? '；但本机另有发现：' : '；同时本机另有发现：';
    return `${addressClause}${connector}${localFindings.join('，')}。`;
  }

  if (input.environment) {
    return `${addressClause}；本机网络通道与设备时钟未见明显异常。`;
  }

  return `${addressClause}。`;
}

/**
 * 浏览器端一键执行本机环境检测
 */
export async function runEnvironmentProbe(
  context: Omit<EnvironmentEvaluationContext, 'latencyMs'> = {},
): Promise<ProbeResult<EnvironmentReport>> {
  const startedAt = perfNow();
  const snapshot = await collectBrowserEnvironmentSnapshot();
  const report = evaluateEnvironment(snapshot, {
    ...context,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  });
  return wrapEnvironmentProbeResult(report);
}

export function wrapEnvironmentProbeResult(
  report: EnvironmentReport,
): ProbeResult<EnvironmentReport> {
  const severeCount = report.items.filter((i) => i.status === 'severe').length;
  const noticeCount = report.items.filter((i) => i.status === 'notice').length;

  return {
    id: 'environment',
    name: '本机设置与网络环境',
    status: report.status,
    conclusion: report.headline,
    evidence:
      severeCount > 0
        ? `发现 ${severeCount} 项高优先核对异常、${noticeCount} 项温和提示。`
        : noticeCount > 0
          ? `未见严重异常，有 ${noticeCount} 项温和环境差异供按需参考。`
          : '已检测的本机设置与网络通道未见明显冲突。',
    suggestion: report.suggestions[0]?.action ?? null,
    source: '本地浏览器检测（不上传数据）',
    latencyMs: report.latencyMs,
    data: report,
    updatedAt: nowIso(),
  };
}
