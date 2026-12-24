/**
 * 「网站眼中的你 · 浏览器指纹与隐私档案」纯前端探针引擎与画像判词生成器
 *
 * 设计与合规边界：
 * - 100% 纯前端本地采集与本地计算：0 字节指纹上传、0 第三方外链请求、0 广告脚本探针；
 * - 复用站内 `browser-signals.ts`、`locale-alignment.ts`、`environment.ts` 与 `utils.ts`，绝不重复造轮子；
 * - SSR / Node / 高隐私加固浏览器全链路安全降级，所有异步探针均带超时与 try/catch 保护；
 * - 客观中立，绝不恐吓正常中文用户，绝不出现任何代理客户端名称、绕过教程、保活/能用承诺或内部版本号。
 */

import type {
  BrowserAuthenticitySignals,
  DnsLeakReport,
  EgressReport,
  IpReport,
  ProbeResult,
  ScoreGrade,
  WebRtcReport,
} from '@/types/ipqc';
import { collectBrowserAuthenticitySignals, fnv1aHash } from './browser-signals';
import {
  buildDnsBrowserGuide,
  buildWebRtcBrowserGuide,
  detectOsFamily,
  formatUtcOffsetFromJsOffset,
  getOffsetMinutesForTimeZone,
  type BrowserEnvironmentSnapshot,
} from './environment';
import {
  compareLanguageAlignment,
  compareTimezoneAlignment,
  getTimezoneOffsetMinutes,
  type LanguageAlignmentResult,
  type TimezoneAlignmentResult,
} from './locale-alignment';
import {
  countryCodeToZh,
  detectBrowserFamily,
  isValidIpv6,
  maskIpAddress,
  normalizeCountryCode,
  sanitizeIpsInText,
  type BrowserFamily,
} from './utils';

// ============================================================================
// 导出核心类型契约（供 UI、分享卡、实时活体与单元测试共享）
// ============================================================================

export type DossierVerdictCode =
  | 'loading'
  | 'cross_border_leak'
  | 'dual_clock'
  | 'privacy_shield'
  | 'high_refresh_multi'
  | 'dev_workstation'
  | 'mobile_touch'
  | 'zero_delta'
  | 'standard_desktop';

export type DossierTone = 'ok' | 'warn' | 'bad' | 'neu';

export type DossierEvidenceGroup =
  | 'clock'
  | 'device'
  | 'browser'
  | 'fingerprint'
  | 'network'
  | 'missing';

export type DossierEvidenceState = 'ok' | 'warn' | 'bad' | 'neu' | 'live' | 'missing';

export type FingerprintProtectionKind =
  | 'brave'
  | 'firefox-rfp'
  | 'firefox-fpp'
  | 'safari-advanced'
  | 'extension-noise'
  | 'none';

export type DeviceFormCategory = 'desktop' | 'laptop' | 'tablet' | 'mobile' | 'unknown';

export interface PhysicalScreenInfo {
  cssWidth: number;
  cssHeight: number;
  availWidth: number;
  availHeight: number;
  innerWidth: number;
  innerHeight: number;
  dpr: number;
  colorDepth: number;
  physicalWidth: number;
  physicalHeight: number;
  panelLabel: string | null;
  isExtended: boolean | null;
  screenX: number | null;
  screenY: number | null;
  taskbarHeight: number;
}

export interface DeviceModelGuess {
  category: DeviceFormCategory;
  label: string;
  basis: string;
}

export interface GpuProfileInfo {
  rawRenderer: string | null;
  cleanName: string | null;
  secondaryRenderer: string | null;
  secondaryCleanName: string | null;
  isVirtualOrSoftware: boolean;
  virtualReason: string | null;
  usageTier: 'workstation' | 'gaming' | 'integrated' | 'mobile' | 'virtual' | 'unknown';
  usageLabel: string;
}

export interface FontProbeInfo {
  supported: boolean;
  probedCount: number;
  detected: string[];
  cjkFonts: string[];
  developerFonts: string[];
  designFonts: string[];
  officeFonts: string[];
  fontHash: string | null;
  clues: string[];
}

export interface DisplayPreferencesInfo {
  colorScheme: 'dark' | 'light' | 'no-preference';
  colorGamut: 'rec2020' | 'p3' | 'srgb' | 'unknown';
  hdr: boolean;
  reducedMotion: boolean;
  contrastPreference: 'more' | 'less' | 'custom' | 'no-preference';
  forcedColors: boolean;
  defaultFontSizePx: number | null;
}

export interface BatterySnapshot {
  status: 'supported' | 'blocked' | 'unsupported';
  charging: boolean | null;
  level: number | null;
  summary: string;
}

export interface LocaleHabitsInfo {
  timezone: string | null;
  intlLocale: string | null;
  languages: string[];
  dateOffsetMinutes: number | null;
  intlOffsetMinutes: number | null;
  clockInternalConsistent: boolean;
  hourCycle: '12h' | '24h' | 'unknown';
  weekStartDay: '周一' | '周日' | '周六' | '其他' | '未知';
  localPeriodLabel: string;
  localTimeShort: string;
}

export interface IntegrityProbeInfo {
  jsEngine: 'V8' | 'SpiderMonkey' | 'JavaScriptCore' | 'Unknown';
  jsFeatureScore: number;
  jsFeatureTotal: number;
  cssFeatureScore: number;
  cssFeatureTotal: number;
  iframeTamperDetected: boolean;
  tamperNotes: string[];
  timerPrecisionMs: number | null;
}

export interface ExtensionProbeInfo {
  detectedNames: string[];
  categories: Array<'devtools' | 'wallet' | 'appearance' | 'translate' | 'writing'>;
}

export interface InputHardwareInfo {
  maxTouchPoints: number;
  primaryPointer: 'fine' | 'coarse' | 'none' | 'unknown';
  anyHover: boolean;
  scrollbarWidthPx: number | null;
}

export interface MediaCapabilitiesSnapshot {
  av1HwDecode: boolean | null;
  hevcHwDecode: boolean | null;
  cameras: number | null;
  microphones: number | null;
  speakers: number | null;
  passkeyAvailable: boolean | null;
  storageQuotaGb: number | null;
}

export interface StorageTraceChannel {
  id: 'localStorage' | 'indexedDB' | 'cacheStorage' | 'windowName';
  label: string;
  supported: boolean;
  present: boolean;
  tokenPreview: string | null;
}

export interface StorageTraceStatus {
  activeToken: string | null;
  channels: StorageTraceChannel[];
  presentCount: number;
  supportedCount: number;
  recoveredFromPartialClear: boolean;
  summary: string;
}

export interface EntropyBreakdownItem {
  id: string;
  label: string;
  bits: number;
  maxBits: number;
  note: string;
  protectedZero?: boolean;
}

export interface EntropyEstimate {
  entropyBits: number;
  cohortDenominator: number;
  rarityLabel: string;
  level: 'protected' | 'low' | 'moderate' | 'high';
  protectionKind: FingerprintProtectionKind;
  protectionLabel: string;
  isProtected: boolean;
  breakdown: EntropyBreakdownItem[];
  topContributors: EntropyBreakdownItem[];
}

export interface Ipv6Eui64CheckResult {
  checked: boolean;
  isIpv6: boolean;
  hasEui64Mac: boolean;
  addressKind: 'eui64' | 'temporary_or_random' | 'teredo' | '6to4' | 'not_ipv6';
  maskedMacPreview: string | null;
  summary: string;
}

export interface LocalFingerprintSnapshot {
  collectedAt: string;
  isBrowser: boolean;
  osFamily: BrowserEnvironmentSnapshot['osFamily'];
  browserFamily: BrowserFamily;
  browserSignals: BrowserAuthenticitySignals;
  screen: PhysicalScreenInfo;
  deviceModel: DeviceModelGuess;
  gpu: GpuProfileInfo;
  refreshRateHz: number | null;
  refreshRateSource: 'raf' | 'skipped-reduced-motion' | 'skipped-hidden' | 'unsupported';
  fonts: FontProbeInfo;
  display: DisplayPreferencesInfo;
  battery: BatterySnapshot;
  locale: LocaleHabitsInfo;
  integrity: IntegrityProbeInfo;
  adblockDetected: boolean | null;
  extensions: ExtensionProbeInfo;
  input: InputHardwareInfo;
  capabilities: MediaCapabilitiesSnapshot;
  storageTraces: StorageTraceStatus;
  /** 纯本地 SHA-256 综合指纹短码（如 FP-8A3F-C12B），绝不上传 */
  fpid: string;
  /** 纯本地 SHA-256 跨浏览器硬件特征短码（如 HW-4E10-9B2D），绝不上传 */
  hwid: string;
  entropy: EntropyEstimate;
}

export interface ClockFaceReading {
  roleLabel: string;
  placeLabel: string;
  timeZone: string | null;
  dateLabel: string;
  timeLabel: string;
  utcOffsetLabel: string;
  offsetMinutes: number | null;
}

export type DualClockStatus =
  | 'pending'
  | 'unavailable'
  | 'same-zone'
  | 'cross-day-ahead'
  | 'cross-day-behind'
  | 'same-day-diff';

export interface DualClockComparison {
  status: DualClockStatus;
  utcInstantIso: string;
  exitClock: ClockFaceReading | null;
  browserClock: ClockFaceReading | null;
  diffMinutes: number | null;
  dayDelta: number;
  bridgeLabel: string;
  ariaLabel: string;
  /** 严格白名单内的第一人称短句（可直接供脱敏分享卡复用） */
  shareFirstPersonLine:
    | '我的浏览器先到了明天。'
    | '我的两只钟，走着不同的时间。'
    | '两只钟走在同一刻。'
    | '已读取当前浏览器的公开特征。';
  summary: string;
  needsAttention: boolean;
}

export interface DossierStorySegment {
  text: string;
  proofId?: string;
  emphasis?: DossierTone;
  hideOnNarrow?: boolean;
}

export interface DossierFact {
  id: string;
  label: string;
  value: string;
  tone: DossierTone;
  proofId: string;
}

export interface DossierCtaLink {
  label: string;
  href: string;
}

export interface DossierNarrativeParagraph {
  id: 'device_now' | 'habits_fingerprint' | 'network_risk';
  title: string;
  segments: DossierStorySegment[];
}

export interface DossierPersonaTag {
  id: string;
  label: string;
  tone: DossierTone;
  proofId: string;
  reason: string;
}

export interface DossierControllabilityItem {
  id: string;
  tier: 'verify' | 'adjustable' | 'fixed';
  tierLabel: '建议优先核对' | '浏览器层可控' | '硬件固有 / 正常习惯';
  title: string;
  summary: string;
  proofId: string;
  cta?: DossierCtaLink | null;
}

export interface DossierEvidenceItem {
  id: string;
  group: DossierEvidenceGroup;
  groupLabel: string;
  label: string;
  value: string;
  source: string;
  detail: string;
  boundaryNote?: string;
  state: DossierEvidenceState;
  stateLabel: string;
  needsAttention: boolean;
  isMissing: boolean;
  isLive?: boolean;
  countsTowardMeter?: boolean;
  cta?: DossierCtaLink | null;
}

export interface FingerprintScanInput {
  ipReport?: IpReport | null;
  webrtc?: ProbeResult<WebRtcReport> | null;
  dns?: ProbeResult<DnsLeakReport> | null;
  egress?: ProbeResult<EgressReport> | null;
  networkLoading?: boolean;
  now?: Date;
}

export interface FingerprintDossier {
  ready: boolean;
  networkReady: boolean;
  networkLoading: boolean;
  verdictCode: DossierVerdictCode;
  verdictLabel: string;
  /** 一句高冲击力的大白话总侧写（用于首屏主标题下方或脱敏文字卡） */
  headlinePortrait: string;
  storySegments: DossierStorySegment[];
  /** 三幕式生活化第二人称侧写段落（每一处推导词均带 proofId 可双向溯源高亮） */
  narrative: DossierNarrativeParagraph[];
  /** 最多 5 枚有实证依据的人设/环境短标签（宁缺毋滥，每枚可点击溯源） */
  personaTags: DossierPersonaTag[];
  /** 三层理性核对边界（建议优先核对 / 浏览器层可控 / 硬件固有或正常习惯） */
  controllability: DossierControllabilityItem[];
  /** 诚实留白注脚：说明网站读不到姓名/年龄/真实身份，反向建立可信度 */
  honestyFootnote: string;
  alertHeadline: string;
  alertSegments: DossierStorySegment[];
  dualClock: DualClockComparison;
  facts: DossierFact[];
  evidence: DossierEvidenceItem[];
  readableCount: number;
  totalSlots: 12;
  alertCount: number;
  missingCount: number;
  entropy: EntropyEstimate | null;
  ipv6Eui64: Ipv6Eui64CheckResult;
  timezoneAlignment: TimezoneAlignmentResult | null;
  languageAlignment: LanguageAlignmentResult | null;
  /** 仅含白名单编码与计数的机读行，不含 IP/城市/日期/型号/哈希 */
  mrzLine: string;
  mrzCompactLine: string;
  /** 仅用于内部本地展示与 Markdown 脱敏生成，绝不透传到脱敏海报 */
  meta: {
    exitCountryCode: string | null;
    exitCountryName: string | null;
    exitCitySafe: string | null;
    ipMasked: string | null;
    ipScore: number | null;
    ipGrade: ScoreGrade | 'none';
    ipGradeLabel: string | null;
    ipTypeLabel: string | null;
    localSnapshot: LocalFingerprintSnapshot | null;
  };
}

// ============================================================================
// 内部常量与白名单表
// ============================================================================

const ASYNC_TIMEOUT_MS = 450;
const RAF_TIMEOUT_MS = 950;
const STORAGE_KEY = 'ipqc_fp_trace_v1';
const IDB_NAME = 'ipqc_fp_trace_db';
const IDB_STORE = 'traces';
const CACHE_NAME = 'ipqc_fp_trace_cache';
const CACHE_URL = '/__ipqc_local_trace_marker__';
const WINDOW_NAME_PREFIX = 'ipqc_trace:';

export const VERDICT_LABELS: Record<DossierVerdictCode, string> = {
  loading: '档案读取中',
  cross_border_leak: '跨界通道访客',
  dual_clock: '双时区访客',
  privacy_shield: '隐私护盾访客',
  high_refresh_multi: '高刷多屏访客',
  dev_workstation: '开发主力访客',
  mobile_touch: '移动触控访客',
  zero_delta: '零差值访客',
  standard_desktop: '常规桌面访客',
};

const VERDICT_MRZ_CODES: Record<DossierVerdictCode, string> = {
  loading: 'SCANNING',
  cross_border_leak: 'CROSS<CHAN',
  dual_clock: 'DUAL<CLOCK',
  privacy_shield: 'SHIELD<ON',
  high_refresh_multi: 'HIGH<HZ',
  dev_workstation: 'DEV<DESK',
  mobile_touch: 'MOBILE<UI',
  zero_delta: 'ZERO<DIFF',
  standard_desktop: 'STD<DESK',
};

const GROUP_LABELS: Record<DossierEvidenceGroup, string> = {
  clock: '两地时钟',
  device: '设备与硬件',
  browser: '浏览器与偏好',
  fingerprint: '指纹与存储',
  network: 'IP 与泄露',
  missing: '未读到与边界',
};

/** 常见物理面板表（宽 × 高），用于去除系统/浏览器缩放还原真实面板规格 */
const STANDARD_PANELS: ReadonlyArray<{ w: number; h: number; label: string }> = [
  { w: 6016, h: 3384, label: '6K 专业屏' },
  { w: 5120, h: 2880, label: '5K 视网膜屏' },
  { w: 5120, h: 2160, label: '5K 超宽屏' },
  { w: 5120, h: 1440, label: '双 2K 带鱼屏' },
  { w: 4480, h: 2520, label: '4.5K 视网膜屏' },
  { w: 4096, h: 2304, label: '4K Retina' },
  { w: 3840, h: 2400, label: '4K+ 16:10 屏' },
  { w: 3840, h: 2160, label: '4K UHD' },
  { w: 3840, h: 1600, label: '4K 超宽屏' },
  { w: 3456, h: 2234, label: 'Liquid Retina XDR 16"' },
  { w: 3440, h: 1440, label: 'UWQHD 带鱼屏' },
  { w: 3200, h: 2000, label: '3.2K 高分屏' },
  { w: 3200, h: 1800, label: '3.2K QHD+' },
  { w: 3072, h: 1920, label: '3K Retina' },
  { w: 3024, h: 1964, label: 'Liquid Retina XDR 14"' },
  { w: 2880, h: 1864, label: 'Liquid Retina 15"' },
  { w: 2880, h: 1800, label: '2.8K Retina' },
  { w: 2880, h: 1620, label: '2.8K 高分屏' },
  { w: 2736, h: 1824, label: '3:2 高分屏' },
  { w: 2560, h: 1664, label: 'Liquid Retina 13.6"' },
  { w: 2560, h: 1600, label: '2.5K Retina' },
  { w: 2560, h: 1440, label: '2.5K QHD' },
  { w: 2560, h: 1080, label: 'WFHD 超宽屏' },
  { w: 2304, h: 1440, label: 'Retina 12"' },
  { w: 2256, h: 1504, label: '3:2 笔记本屏' },
  { w: 1920, h: 1200, label: 'WUXGA 16:10' },
  { w: 1920, h: 1080, label: 'FHD 1080p' },
  { w: 1600, h: 900, label: 'HD+ 900p' },
  { w: 1536, h: 864, label: '缩放 1080p' },
  { w: 1440, h: 900, label: 'WXGA+' },
  { w: 1366, h: 768, label: 'HD 768p' },
  { w: 1280, h: 800, label: 'WXGA' },
  { w: 1280, h: 720, label: 'HD 720p' },
];

/** 42 种精选常见字体（纯本地 Canvas measureText，零权限弹窗） */
const FONT_CATALOG = {
  cjk: [
    'PingFang SC',
    'PingFang TC',
    'Hiragino Sans GB',
    'Microsoft YaHei',
    'Microsoft JhengHei',
    'SimSun',
    'SimHei',
    'KaiTi',
    'Source Han Sans SC',
    'Noto Sans CJK SC',
    'WenQuanYi Micro Hei',
    'STHeiti',
  ],
  developer: [
    'JetBrains Mono',
    'Fira Code',
    'Cascadia Code',
    'Cascadia Mono',
    'Source Code Pro',
    'Hack',
    'Iosevka',
    'Maple Mono',
    'SF Mono',
    'Menlo',
    'Consolas',
    'Monaco',
  ],
  design: [
    'Myriad Pro',
    'Adobe Clean',
    'Helvetica Neue',
    'Futura',
    'Avenir Next',
    'DIN Alternate',
    'Inter',
    'Roboto',
    'Alibaba PuHuiTi',
  ],
  office: [
    'Aptos',
    'Calibri',
    'Cambria',
    'Segoe UI',
    'Georgia',
    'Times New Roman',
    'Arial',
    'Verdana',
    'Tahoma',
  ],
} as const;

/** 常见第三方编程字体（非系统自带，辨识度更高） */
const THIRD_PARTY_DEV_FONTS = new Set([
  'JetBrains Mono',
  'Fira Code',
  'Cascadia Code',
  'Cascadia Mono',
  'Source Code Pro',
  'Hack',
  'Iosevka',
  'Maple Mono',
]);

const TIMEZONE_CITY_ZH: Record<string, string> = {
  'Asia/Shanghai': '上海',
  'Asia/Chongqing': '重庆',
  'Asia/Harbin': '哈尔滨',
  'Asia/Urumqi': '乌鲁木齐',
  'Asia/Hong_Kong': '香港',
  'Asia/Macau': '澳门',
  'Asia/Taipei': '台北',
  'Asia/Tokyo': '东京',
  'Asia/Seoul': '首尔',
  'Asia/Singapore': '新加坡',
  'Asia/Kuala_Lumpur': '吉隆坡',
  'Asia/Bangkok': '曼谷',
  'Asia/Ho_Chi_Minh': '胡志明市',
  'Asia/Jakarta': '雅加达',
  'Asia/Manila': '马尼拉',
  'Asia/Kolkata': '加尔各答',
  'Asia/Dubai': '迪拜',
  'America/Los_Angeles': '洛杉矶',
  'America/New_York': '纽约',
  'America/Chicago': '芝加哥',
  'America/Denver': '丹佛',
  'America/Phoenix': '凤凰城',
  'America/Toronto': '多伦多',
  'America/Vancouver': '温哥华',
  'America/Sao_Paulo': '圣保罗',
  'America/Mexico_City': '墨西哥城',
  'Europe/London': '伦敦',
  'Europe/Paris': '巴黎',
  'Europe/Berlin': '柏林',
  'Europe/Amsterdam': '阿姆斯特丹',
  'Europe/Zurich': '苏黎世',
  'Europe/Dublin': '都柏林',
  'Europe/Madrid': '马德里',
  'Europe/Rome': '罗马',
  'Europe/Stockholm': '斯德哥尔摩',
  'Europe/Warsaw': '华沙',
  'Europe/Moscow': '莫斯科',
  'Europe/Istanbul': '伊斯坦布尔',
  'Australia/Sydney': '悉尼',
  'Australia/Melbourne': '墨尔本',
  'Pacific/Auckland': '奥克兰',
  UTC: 'UTC',
  'Etc/UTC': 'UTC',
  'Etc/GMT': 'UTC',
};

const REFRESH_TIERS = [60, 75, 90, 120, 144, 165, 240, 360] as const;

// ============================================================================
// 通用安全辅助与纯 TS SHA-256（兼容非安全上下文与 Node 单测）
// ============================================================================

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);

    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256SyncFallback(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((val) => val.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256HexLocal(input: string): Promise<string> {
  try {
    if (
      typeof globalThis.crypto !== 'undefined' &&
      globalThis.crypto.subtle &&
      typeof globalThis.crypto.subtle.digest === 'function'
    ) {
      const encoded = new TextEncoder().encode(input);
      const buf = await globalThis.crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // 非安全上下文回退到纯 JS SHA-256
  }
  return sha256SyncFallback(input);
}

function formatShortCode(prefix: 'FP' | 'HW', hex: string): string {
  const clean = hex.slice(0, 8).toUpperCase();
  return `${prefix}-${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

// ============================================================================
// 纯函数探针推理工具（便于单元测试直接覆盖）
// ============================================================================

/**
 * 去除系统/浏览器缩放，结合常见 4K/5K/6K/Retina 面板表还原估算物理像素规格。
 */
export function inferPhysicalScreen(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): { physicalWidth: number; physicalHeight: number; panelLabel: string | null } {
  const safeW = Number.isFinite(cssWidth) && cssWidth > 0 ? Math.round(cssWidth) : 0;
  const safeH = Number.isFinite(cssHeight) && cssHeight > 0 ? Math.round(cssHeight) : 0;
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;

  if (safeW === 0 || safeH === 0) {
    return { physicalWidth: 0, physicalHeight: 0, panelLabel: null };
  }

  const rawW = Math.round(safeW * safeDpr);
  const rawH = Math.round(safeH * safeDpr);
  const landscape = rawW >= rawH;
  const major = Math.max(rawW, rawH);
  const minor = Math.min(rawW, rawH);

  // 优先精确匹配，其次在 ±3% 误差内选择最近面板（避免 3024×1964 被 3072×1920 抢先吸附）
  let bestPanel: (typeof STANDARD_PANELS)[number] | null = null;
  let bestErr = Infinity;
  for (const panel of STANDARD_PANELS) {
    if (major === panel.w && minor === panel.h) {
      bestPanel = panel;
      bestErr = 0;
      break;
    }
    const wDiff = Math.abs(major - panel.w) / panel.w;
    const hDiff = Math.abs(minor - panel.h) / panel.h;
    if (wDiff <= 0.03 && hDiff <= 0.03) {
      const err = wDiff + hDiff;
      if (err < bestErr) {
        bestErr = err;
        bestPanel = panel;
      }
    }
  }
  if (bestPanel) {
    return {
      physicalWidth: landscape ? bestPanel.w : bestPanel.h,
      physicalHeight: landscape ? bestPanel.h : bestPanel.w,
      panelLabel: bestPanel.label,
    };
  }

  // 处理 macOS HiDPI 常见“默认缩放”逻辑点阵（例如 2560×1440@2x = 5120×2880，1512×982@2x = 3024×1964）
  let fallbackLabel: string | null = null;
  if (major >= 5800) fallbackLabel = '6K 级超清屏';
  else if (major >= 4800) fallbackLabel = '5K 级超清屏';
  else if (major >= 3700) fallbackLabel = '4K 级超清屏';
  else if (major >= 2450) fallbackLabel = '2.5K 级高分屏';
  else if (major >= 1880) fallbackLabel = '1080p 级屏幕';

  return {
    physicalWidth: rawW,
    physicalHeight: rawH,
    panelLabel: fallbackLabel,
  };
}

/**
 * 清洗 WebGL UNMASKED_RENDERER 字符串，提取人类可读的显卡型号。
 */
export function cleanGpuRendererName(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;

  // ANGLE (Vendor, Renderer, Backend) 拆解
  const angleMatch = text.match(/^ANGLE\s*\(([^,]+),\s*(.+)\)$/i);
  if (angleMatch) {
    const inner = angleMatch[2].trim();
    const metalMatch = inner.match(/ANGLE\s+Metal\s+Renderer:\s*([^,)]+)/i);
    if (metalMatch) {
      text = metalMatch[1].trim();
    } else {
      text = inner.split(',')[0]?.trim() || inner;
    }
  }

  text = text
    .replace(/\bDirect3D(?:11|9|12)?\b.*$/i, '')
    .replace(/\bvs_\d+_\d+\b.*$/i, '')
    .replace(/\bps_\d+_\d+\b.*$/i, '')
    .replace(/\bOpenGL\s+Engine\b/gi, '')
    .replace(/\bMetal\b/gi, '')
    .replace(/\bUnspecified\s+Version\b/gi, '')
    .replace(/\(0x[0-9a-f]+\)/gi, '')
    .replace(/\(R\)|\(TM\)|®|™/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[,/\s-]+$/g, '')
    .trim();

  return text || raw.trim();
}

/**
 * 结合显卡名称、平台与刷新率分类显卡用途与虚拟机/软件渲染状态。
 */
export function classifyGpuProfile(params: {
  rawRenderer: string | null;
  secondaryRenderer?: string | null;
  osFamily: BrowserEnvironmentSnapshot['osFamily'];
  refreshRateHz: number | null;
  isFallbackAdapter?: boolean | null;
}): GpuProfileInfo {
  const cleanName = cleanGpuRendererName(params.rawRenderer);
  const secondaryCleanName = cleanGpuRendererName(params.secondaryRenderer);
  const combined = `${params.rawRenderer ?? ''} ${params.secondaryRenderer ?? ''}`;

  const vmPatterns: Array<[RegExp, string]> = [
    [/SwiftShader/i, '检测到 SwiftShader 软件渲染器'],
    [/llvmpipe|softpipe/i, '检测到 llvmpipe/softpipe 软件渲染器'],
    [/VMware|SVGA3D/i, '检测到 VMware 虚拟显卡'],
    [/VirtualBox/i, '检测到 VirtualBox 虚拟显卡'],
    [/Parallels/i, '检测到 Parallels 虚拟显卡'],
    [/Microsoft Basic Render/i, '检测到 Microsoft Basic 软件渲染'],
    [/QEMU|VirGL|Bochs/i, '检测到 QEMU/VirGL 虚拟显卡'],
    [/Hyper-V|Citrix/i, '检测到远程桌面/虚拟化显卡'],
  ];

  for (const [pattern, reason] of vmPatterns) {
    if (pattern.test(combined)) {
      return {
        rawRenderer: params.rawRenderer,
        cleanName,
        secondaryRenderer: params.secondaryRenderer ?? null,
        secondaryCleanName,
        isVirtualOrSoftware: true,
        virtualReason: reason,
        usageTier: 'virtual',
        usageLabel: '虚拟机或软件渲染环境',
      };
    }
  }

  if (params.isFallbackAdapter === true) {
    return {
      rawRenderer: params.rawRenderer,
      cleanName,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: true,
      virtualReason: 'WebGPU 报告使用软件回退适配器',
      usageTier: 'virtual',
      usageLabel: '软件回退渲染环境',
    };
  }

  if (!cleanName) {
    return {
      rawRenderer: params.rawRenderer,
      cleanName: null,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: 'unknown',
      usageLabel: '浏览器未提供具体显卡名称',
    };
  }

  const effectiveName = secondaryCleanName || cleanName;

  if (params.osFamily === 'ios' || params.osFamily === 'android') {
    return {
      rawRenderer: params.rawRenderer,
      cleanName,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: 'mobile',
      usageLabel: '移动端集成图形核心',
    };
  }

  // Apple Silicon 系列（避免把 120Hz ProMotion Mac 误判为游戏 PC）
  if (/Apple\s+M[1-9]/i.test(effectiveName)) {
    const isProTier = /Pro|Max|Ultra/i.test(effectiveName);
    return {
      rawRenderer: params.rawRenderer,
      cleanName,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: isProTier ? 'workstation' : 'integrated',
      usageLabel: isProTier ? '高配创作与多任务图形核心' : 'Apple 芯片集成图形核心',
    };
  }

  // 独立显卡（NVIDIA RTX/GTX/Quadro / AMD Radeon RX/PRO）
  if (
    /RTX\s*\d{3,4}|GTX\s*(?:16|10|9)\d{2}|Radeon\s+RX|Quadro|RTX\s*A\d{3,4}|Arc\s+A\d{3}/i.test(
      effectiveName,
    )
  ) {
    const isHighRefresh = (params.refreshRateHz ?? 0) >= 120;
    return {
      rawRenderer: params.rawRenderer,
      cleanName,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: isHighRefresh ? 'gaming' : 'workstation',
      usageLabel: isHighRefresh ? '高刷独立显卡桌面平台' : '独立显卡创作与计算平台',
    };
  }

  // 核显
  if (/Intel|UHD|Iris|Radeon\s+Graphics|Vega\s+\d|Apple\s+GPU/i.test(effectiveName)) {
    return {
      rawRenderer: params.rawRenderer,
      cleanName,
      secondaryRenderer: params.secondaryRenderer ?? null,
      secondaryCleanName,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: 'integrated',
      usageLabel: '日常办公集成图形核心',
    };
  }

  return {
    rawRenderer: params.rawRenderer,
    cleanName,
    secondaryRenderer: params.secondaryRenderer ?? null,
    secondaryCleanName,
    isVirtualOrSoftware: false,
    virtualReason: null,
    usageTier: 'integrated',
    usageLabel: '标准图形渲染硬件',
  };
}

/**
 * 结合操作系统、点阵尺寸、触控、电池与显卡做克制的机型粗推（绝不胡编具体子型号）。
 */
export function guessDeviceModel(params: {
  osFamily: BrowserEnvironmentSnapshot['osFamily'];
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  gpuCleanName: string | null;
  maxTouchPoints: number;
  battery: BatterySnapshot;
  userAgent: string;
}): DeviceModelGuess {
  const { osFamily, cssWidth, cssHeight, dpr, gpuCleanName, maxTouchPoints, battery, userAgent } =
    params;
  const maxDim = Math.max(cssWidth, cssHeight);
  const minDim = Math.min(cssWidth, cssHeight);

  if (osFamily === 'macos') {
    const mChip = gpuCleanName?.match(/Apple\s+M\d+(?:\s+(?:Pro|Max|Ultra))?/i)?.[0] ?? null;
    if (maxDim === 1728 && minDim === 1117 && dpr >= 2) {
      return {
        category: 'laptop',
        label: mChip ? `MacBook Pro 16 · ${mChip}` : 'MacBook Pro 16',
        basis: '内置视网膜默认点阵与图形芯片匹配',
      };
    }
    if (maxDim === 1512 && minDim === 982 && dpr >= 2) {
      return {
        category: 'laptop',
        label: mChip ? `MacBook Pro 14 · ${mChip}` : 'MacBook Pro 14',
        basis: '内置视网膜默认点阵与图形芯片匹配',
      };
    }
    if (maxDim === 1710 && minDim === 1112 && dpr >= 2) {
      return {
        category: 'laptop',
        label: mChip ? `MacBook Air 15 · ${mChip}` : 'MacBook Air 15',
        basis: '内置视网膜默认点阵与图形芯片匹配',
      };
    }
    if (maxDim === 1470 && minDim === 956 && dpr >= 2) {
      return {
        category: 'laptop',
        label: mChip ? `MacBook Air 13 · ${mChip}` : 'MacBook Air 13',
        basis: '内置视网膜默认点阵与图形芯片匹配',
      };
    }
    if (maxDim === 1440 && minDim === 900 && dpr >= 2) {
      return {
        category: 'laptop',
        label: mChip ? `MacBook 13 · ${mChip}` : 'MacBook 13',
        basis: '视网膜点阵尺寸与系统平台粗推',
      };
    }
    return {
      category: 'desktop',
      label: mChip ? `Mac · ${mChip}` : 'Mac 桌面/笔记本',
      basis: mChip ? 'macOS 平台与 Apple 芯片渲染器' : 'macOS 平台（外接屏或非默认缩放）',
    };
  }

  if (osFamily === 'ios') {
    if (/iPad/i.test(userAgent) || minDim >= 744) {
      return {
        category: 'tablet',
        label: 'iPad 平板',
        basis: 'iOS/iPadOS 平台与屏幕点阵尺寸',
      };
    }
    if (maxDim === 956 && minDim === 440) {
      return { category: 'mobile', label: 'iPhone Pro Max（大屏）', basis: '逻辑点阵与像素比粗推' };
    }
    if (maxDim === 874 && minDim === 402) {
      return { category: 'mobile', label: 'iPhone Pro（6.3 英寸）', basis: '逻辑点阵与像素比粗推' };
    }
    if (maxDim === 932 && minDim === 430) {
      return { category: 'mobile', label: 'iPhone Plus / Pro Max', basis: '逻辑点阵与像素比粗推' };
    }
    if (maxDim === 852 && minDim === 393) {
      return { category: 'mobile', label: 'iPhone（灵动岛标准屏）', basis: '逻辑点阵与像素比粗推' };
    }
    if (maxDim === 844 && minDim === 390) {
      return { category: 'mobile', label: 'iPhone（6.1 英寸标准屏）', basis: '逻辑点阵与像素比粗推' };
    }
    return {
      category: 'mobile',
      label: 'iPhone 移动设备',
      basis: 'iOS 平台与触控屏幕特征',
    };
  }

  if (osFamily === 'android') {
    const isTablet = minDim >= 680 || (!/Mobile/i.test(userAgent) && maxDim >= 960);
    return {
      category: isTablet ? 'tablet' : 'mobile',
      label: isTablet ? 'Android 平板' : 'Android 移动设备',
      basis: 'Android 平台与屏幕逻辑尺寸',
    };
  }

  if (osFamily === 'windows') {
    const isLaptopByGpu = Boolean(gpuCleanName && /Laptop|Mobile|Max-Q|Iris/i.test(gpuCleanName));
    const isLaptopByBattery =
      battery.status === 'supported' &&
      (battery.charging === false || (battery.level !== null && battery.level < 100));
    if (isLaptopByGpu || isLaptopByBattery) {
      return {
        category: 'laptop',
        label: 'Windows 笔记本电脑',
        basis: isLaptopByBattery ? 'Windows 平台与电池供电特征' : 'Windows 平台与移动端显卡特征',
      };
    }
    return {
      category: 'desktop',
      label: 'Windows 桌面设备',
      basis: 'Windows 平台与屏幕特征',
    };
  }

  if (osFamily === 'linux') {
    return {
      category: maxTouchPoints > 0 && minDim < 800 ? 'tablet' : 'desktop',
      label: 'Linux 桌面设备',
      basis: 'Linux 系统平台',
    };
  }

  return {
    category: maxTouchPoints > 0 && minDim > 0 && minDim < 768 ? 'mobile' : 'unknown',
    label: '未知设备类型',
    basis: '缺少完整系统平台标识',
  };
}

/**
 * 将 rAF 帧间隔中位数（ms）吸附到常见标准刷新率档位（60/75/90/120/144/165/240/360 Hz）。
 */
export function snapRefreshRate(medianFrameMs: number): number | null {
  if (!Number.isFinite(medianFrameMs) || medianFrameMs <= 1.5 || medianFrameMs > 60) {
    return null;
  }
  const rawHz = 1000 / medianFrameMs;
  for (const tier of REFRESH_TIERS) {
    if (Math.abs(rawHz - tier) / tier <= 0.085) {
      return tier;
    }
  }
  const rounded = Math.round(rawHz);
  return rounded >= 24 && rounded <= 360 ? rounded : null;
}

/**
 * 纯本地检测 IPv6 地址是否携带 EUI-64（ff:fe）网卡 MAC 派生位。
 * 零网络开销，仅基于标准 RFC 4291 接口标识位规则。
 */
export function inspectIpv6Eui64Mac(ipv6: string | null | undefined): Ipv6Eui64CheckResult {
  if (!ipv6 || !isValidIpv6(ipv6)) {
    return {
      checked: false,
      isIpv6: false,
      hasEui64Mac: false,
      addressKind: 'not_ipv6',
      maskedMacPreview: null,
      summary: '当前未观测到公网 IPv6 地址，无需检查 EUI-64 网卡位。',
    };
  }

  const bare = ipv6.trim().split('%')[0].toLowerCase();
  const expanded = expandIpv6Hextets(bare);
  if (!expanded) {
    return {
      checked: false,
      isIpv6: false,
      hasEui64Mac: false,
      addressKind: 'not_ipv6',
      maskedMacPreview: null,
      summary: 'IPv6 格式未能展开，跳过 EUI-64 网卡位检查。',
    };
  }

  // Teredo 2001:0000::/32
  if (expanded[0] === 0x2001 && expanded[1] === 0x0000) {
    return {
      checked: true,
      isIpv6: true,
      hasEui64Mac: false,
      addressKind: 'teredo',
      maskedMacPreview: null,
      summary: '检测到 Teredo 隧道 IPv6 前缀，不含 EUI-64 网卡位。',
    };
  }

  // 6to4 2002::/16
  if (expanded[0] === 0x2002) {
    return {
      checked: true,
      isIpv6: true,
      hasEui64Mac: false,
      addressKind: '6to4',
      maskedMacPreview: null,
      summary: '检测到 6to4 过渡前缀，不含 EUI-64 网卡位。',
    };
  }

  // 接口标识为后 64 位（hextets 4, 5, 6, 7），EUI-64 特征为第 11 字节 0xff 且第 12 字节 0xfe
  const byte11 = expanded[5] & 0xff;
  const byte12 = (expanded[6] >> 8) & 0xff;
  const hasEui64Mac = byte11 === 0xff && byte12 === 0xfe;

  if (hasEui64Mac) {
    // 反转 U/L 位得到 OUI 首字节，仅展示脱敏前缀，绝不输出完整 MAC
    const oui0 = (((expanded[4] >> 8) & 0xff) ^ 0x02).toString(16).padStart(2, '0');
    const oui1 = (expanded[4] & 0xff).toString(16).padStart(2, '0');
    const oui2 = ((expanded[5] >> 8) & 0xff).toString(16).padStart(2, '0');
    const maskedMacPreview = `${oui0}:${oui1}:${oui2}:**:**:**`;
    return {
      checked: true,
      isIpv6: true,
      hasEui64Mac: true,
      addressKind: 'eui64',
      maskedMacPreview,
      summary: `公网 IPv6 后 64 位包含 ff:fe（EUI-64 特征，OUI 前缀 ${maskedMacPreview}），建议在系统网络设置中确认已启用 IPv6 隐私扩展（RFC 4941）。`,
    };
  }

  return {
    checked: true,
    isIpv6: true,
    hasEui64Mac: false,
    addressKind: 'temporary_or_random',
    maskedMacPreview: null,
    summary: '公网 IPv6 后 64 位未见 EUI-64（ff:fe）网卡位，符合临时隐私地址或随机接口标识特征。',
  };
}

function expandIpv6Hextets(bare: string): number[] | null {
  let normalized = bare;
  if (bare.includes('.')) {
    const lastColon = bare.lastIndexOf(':');
    const v4 = bare.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${bare.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 1) return null;

  const full = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (full.length !== 8) return null;
  const nums = full.map((h) => Number.parseInt(h, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

// ============================================================================
// 纯本地静态先验信息熵模型（0 上传、透明拆解、防护正向降权）
// ============================================================================

export interface EntropyModelInput {
  osFamily: BrowserEnvironmentSnapshot['osFamily'];
  browserFamily: BrowserFamily;
  isBrave: boolean;
  screen: Pick<PhysicalScreenInfo, 'physicalWidth' | 'physicalHeight' | 'dpr' | 'isExtended'>;
  refreshRateHz: number | null;
  gpu: Pick<GpuProfileInfo, 'cleanName' | 'isVirtualOrSoftware' | 'usageTier'>;
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
  fonts: Pick<FontProbeInfo, 'supported' | 'detected' | 'developerFonts' | 'designFonts'>;
  timezone: string | null;
  languages: string[];
  canvasHash: string | null;
  canvasConsistent: boolean | null;
  audioConsistent: boolean | null;
  timerPrecisionMs: number | null;
  colorGamut: DisplayPreferencesInfo['colorGamut'];
  hdr: boolean;
  adblockDetected: boolean | null;
  extensionsCount: number;
}

export function detectFingerprintProtection(input: EntropyModelInput): {
  kind: FingerprintProtectionKind;
  label: string;
  isProtected: boolean;
} {
  const hasRandomCanvas = input.canvasConsistent === false;
  const hasRandomAudio = input.audioConsistent === false;

  if (input.isBrave && (hasRandomCanvas || hasRandomAudio)) {
    return {
      kind: 'brave',
      label: 'Brave 随机化防指纹已生效',
      isProtected: true,
    };
  }

  if (input.isBrave) {
    return {
      kind: 'brave',
      label: 'Brave 原生隐私护盾',
      isProtected: true,
    };
  }

  // Firefox Resist Fingerprinting (RFP): 粗化计时器 + UTC 或标准窗口特征
  if (
    input.browserFamily === 'firefox' &&
    ((input.timerPrecisionMs !== null && input.timerPrecisionMs >= 10) ||
      (input.timezone === 'UTC' && hasRandomCanvas))
  ) {
    return {
      kind: 'firefox-rfp',
      label: 'Firefox 防指纹模式（RFP）已生效',
      isProtected: true,
    };
  }

  if (input.browserFamily === 'firefox' && (hasRandomCanvas || hasRandomAudio)) {
    return {
      kind: 'firefox-fpp',
      label: 'Firefox 防指纹保护（FPP）已生效',
      isProtected: true,
    };
  }

  // Safari 高级防指纹（iOS/macOS 隐藏具体 GPU/高随机性或高度标准化）
  if (
    input.browserFamily === 'safari' &&
    (hasRandomCanvas ||
      hasRandomAudio ||
      (input.gpu.cleanName !== null && /^Apple GPU$/i.test(input.gpu.cleanName)))
  ) {
    return {
      kind: 'safari-advanced',
      label: 'Safari 原生防指纹与参数收敛',
      isProtected: true,
    };
  }

  if (hasRandomCanvas || hasRandomAudio) {
    return {
      kind: 'extension-noise',
      label: '检测到渲染随机噪声防护',
      isProtected: true,
    };
  }

  return {
    kind: 'none',
    label: '未检测到随机化防指纹',
    isProtected: false,
  };
}

function formatCohortRarity(bits: number, isProtected: boolean): {
  cohortDenominator: number;
  rarityLabel: string;
} {
  const denom = Math.max(8, Math.round(2 ** bits));
  if (isProtected && bits < 12) {
    return {
      cohortDenominator: denom,
      rarityLabel: '已启用防护 · 渲染指纹已降权',
    };
  }
  if (denom >= 1_000_000) {
    return {
      cohortDenominator: denom,
      rarityLabel: `纯本地估算 · 约 1 / ${(denom / 10_000).toFixed(0)} 万台设备`,
    };
  }
  if (denom >= 10_000) {
    return {
      cohortDenominator: denom,
      rarityLabel: `纯本地估算 · 约 1 / ${(denom / 10_000).toFixed(1)} 万台设备`,
    };
  }
  if (denom >= 1_000) {
    return {
      cohortDenominator: denom,
      rarityLabel: `纯本地估算 · 约 1 / ${Math.round(denom / 100) * 100} 台设备`,
    };
  }
  return {
    cohortDenominator: denom,
    rarityLabel: `纯本地估算 · 约 1 / ${denom} 台设备`,
  };
}

/**
 * 纯本地静态先验信息熵模型（保守相关性折扣，绝不虚高、绝不上报后端）。
 * 当识别到 Brave / Firefox RFP / Safari 防护时，给予随机化/收敛项 0 bits 降权并标记正面盾牌。
 */
export function estimateLocalEntropy(input: EntropyModelInput): EntropyEstimate {
  const protection = detectFingerprintProtection(input);
  const breakdown: EntropyBreakdownItem[] = [];

  // 1. 平台与浏览器基线
  let platformBits = 1.6;
  if (input.osFamily === 'linux') platformBits = 2.8;
  else if (input.osFamily === 'macos') platformBits = 2.2;
  else if (input.osFamily === 'ios') platformBits = 1.4;
  else if (input.osFamily === 'android') platformBits = 1.8;
  else if (input.osFamily === 'windows') platformBits = 1.6;
  if (input.browserFamily === 'firefox') platformBits += 0.6;
  else if (input.browserFamily === 'safari') platformBits += 0.3;
  if (protection.kind === 'firefox-rfp') {
    platformBits = 1.2;
  }
  breakdown.push({
    id: 'platform',
    label: '系统与浏览器内核',
    bits: Number(platformBits.toFixed(1)),
    maxBits: 3.5,
    note:
      protection.kind === 'firefox-rfp'
        ? 'Firefox RFP 统一了平台暴露特征'
        : '基础操作系统与浏览器大类分布先验',
  });

  // 2. 屏幕分辨率 + DPR + 刷新率 + 多屏
  let screenBits = 1.8;
  const maxDim = Math.max(input.screen.physicalWidth, input.screen.physicalHeight);
  if (protection.kind === 'firefox-rfp') {
    screenBits = 0;
  } else {
    if (maxDim >= 4800) screenBits += 1.4;
    else if (maxDim >= 3700) screenBits += 0.9;
    else if (maxDim >= 2500) screenBits += 0.5;
    if (input.refreshRateHz && input.refreshRateHz >= 120) screenBits += 0.7;
    if (input.screen.isExtended === true) screenBits += 0.6;
    if (input.osFamily === 'ios') screenBits = Math.min(screenBits, 2.0);
  }
  screenBits = Math.min(4.4, screenBits);
  breakdown.push({
    id: 'screen',
    label: '屏幕规格与多屏',
    bits: Number(screenBits.toFixed(1)),
    maxBits: 4.4,
    note:
      protection.kind === 'firefox-rfp'
        ? 'RFP 已收窄窗口与屏幕读数（0 bits）'
        : maxDim >= 3700
          ? '高分辨率/多屏组合在人群中占比较低'
          : '常见屏幕尺寸与像素密度分布',
    protectedZero: protection.kind === 'firefox-rfp',
  });

  // 3. 显卡与硬件线程
  let gpuBits = 1.2;
  if (protection.kind === 'firefox-rfp' || protection.kind === 'safari-advanced') {
    gpuBits = 0;
  } else if (input.gpu.cleanName) {
    gpuBits = input.gpu.isVirtualOrSoftware
      ? 3.6
      : input.gpu.usageTier === 'workstation' || input.gpu.usageTier === 'gaming'
        ? 3.4
        : 2.3;
    if (input.hardwareConcurrency && input.hardwareConcurrency >= 12) gpuBits += 0.6;
    else if (input.hardwareConcurrency && input.hardwareConcurrency >= 8) gpuBits += 0.3;
  }
  gpuBits = Math.min(4.2, gpuBits);
  breakdown.push({
    id: 'gpu',
    label: '图形渲染器与核数',
    bits: Number(gpuBits.toFixed(1)),
    maxBits: 4.2,
    note:
      gpuBits === 0
        ? '浏览器已收敛具体显卡暴露（0 bits）'
        : input.gpu.cleanName
          ? 'WebGL 显卡名称与 CPU 线程组合具有较高区分度'
          : '未暴露具体显卡型号',
    protectedZero: gpuBits === 0 && protection.isProtected,
  });

  // 4. 字体列表
  let fontBits = 0.6;
  const thirdPartyDevCount = input.fonts.developerFonts.filter((f) =>
    THIRD_PARTY_DEV_FONTS.has(f),
  ).length;
  if (!input.fonts.supported || protection.kind === 'firefox-rfp') {
    fontBits = 0;
  } else if (protection.kind === 'brave' || protection.kind === 'safari-advanced') {
    fontBits = thirdPartyDevCount > 0 ? 1.0 : 0;
  } else {
    fontBits = 0.9;
    fontBits += Math.min(2.2, thirdPartyDevCount * 0.85);
    fontBits += Math.min(1.0, input.fonts.designFonts.length * 0.25);
    if (input.fonts.detected.length >= 16) fontBits += 0.4;
  }
  fontBits = Math.min(4.2, fontBits);
  breakdown.push({
    id: 'fonts',
    label: '已装字体组合',
    bits: Number(fontBits.toFixed(1)),
    maxBits: 4.2,
    note:
      fontBits === 0
        ? '浏览器限制或标准化了字体集合（0 bits）'
        : thirdPartyDevCount > 0
          ? '检出第三方编程/专业字体，显著提升区分度'
          : '以系统预装字体为主，辨识度温和',
    protectedZero: fontBits === 0 && protection.isProtected,
  });

  // 5. Canvas + Audio 渲染确定性（防护随机化时严格给 0 bits！）
  let renderBits = 0;
  const renderProtectedZero =
    protection.kind === 'brave' ||
    protection.kind === 'firefox-rfp' ||
    protection.kind === 'firefox-fpp' ||
    protection.kind === 'safari-advanced' ||
    input.canvasConsistent === false ||
    input.audioConsistent === false;

  if (renderProtectedZero) {
    renderBits = 0;
  } else {
    if (input.canvasHash && input.canvasConsistent === true) renderBits += 2.2;
    if (input.audioConsistent === true) renderBits += 1.0;
  }
  breakdown.push({
    id: 'render',
    label: 'Canvas 与音频渲染',
    bits: Number(renderBits.toFixed(1)),
    maxBits: 3.2,
    note: renderProtectedZero
      ? '已启用渲染随机化或噪声防护，跨会话不可复用（0 bits）'
      : '同参数连续两次渲染结果一致，可辅助稳定识别',
    protectedZero: renderProtectedZero,
  });

  // 6. 时区与语言偏好
  let localeBits = 1.4;
  if (protection.kind === 'firefox-rfp' && input.timezone === 'UTC') {
    localeBits = 0;
  } else {
    if (input.languages.length >= 3) localeBits += 0.8;
    else if (input.languages.length === 2) localeBits += 0.4;
    if (input.timezone && input.timezone !== 'UTC') localeBits += 0.5;
  }
  localeBits = Math.min(2.8, localeBits);
  breakdown.push({
    id: 'locale',
    label: '时区与语言列表',
    bits: Number(localeBits.toFixed(1)),
    maxBits: 2.8,
    note:
      localeBits === 0
        ? 'RFP 已将时区归零为 UTC（0 bits）'
        : '系统时区与多语言排序组合',
    protectedZero: localeBits === 0 && protection.isProtected,
  });

  // 7. 偏好、色域与扩展标记
  let prefBits = 0.5;
  if (input.colorGamut === 'p3' || input.colorGamut === 'rec2020') prefBits += 0.4;
  if (input.hdr) prefBits += 0.4;
  if (input.adblockDetected === true) prefBits += 0.5;
  if (input.extensionsCount > 0) prefBits += Math.min(1.2, input.extensionsCount * 0.6);
  prefBits = Math.min(2.5, prefBits);
  breakdown.push({
    id: 'prefs',
    label: '显示偏好与可见扩展',
    bits: Number(prefBits.toFixed(1)),
    maxBits: 2.5,
    note:
      input.extensionsCount > 0
        ? '页面可见的扩展注入或广色域设置增加了特征维度'
        : '常规深浅色与显示偏好',
  });

  // 保守相关性折扣（特征之间存在 OS/硬件正相关，总和乘 0.88 防止虚高）
  const rawSum = breakdown.reduce((acc, item) => acc + item.bits, 0);
  const discounted = rawSum * (protection.isProtected ? 0.8 : 0.88);
  const entropyBits = Number(Math.max(3.0, Math.min(22.0, discounted)).toFixed(1));
  const { cohortDenominator, rarityLabel } = formatCohortRarity(
    entropyBits,
    protection.isProtected,
  );

  const level: EntropyEstimate['level'] = protection.isProtected
    ? 'protected'
    : entropyBits >= 16.5
      ? 'high'
      : entropyBits >= 12.5
        ? 'moderate'
        : 'low';

  const topContributors = [...breakdown]
    .filter((item) => item.bits > 0)
    .sort((a, b) => b.bits - a.bits)
    .slice(0, 3);

  return {
    entropyBits,
    cohortDenominator,
    rarityLabel,
    level,
    protectionKind: protection.kind,
    protectionLabel: protection.label,
    isProtected: protection.isProtected,
    breakdown,
    topContributors,
  };
}

// ============================================================================
// 浏览器端探针采集实现（纯本地、SSR 安全、全超时保护）
// ============================================================================

async function measureRefreshRateRaf(): Promise<{
  hz: number | null;
  source: LocalFingerprintSnapshot['refreshRateSource'];
}> {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    return { hz: null, source: 'unsupported' };
  }
  try {
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return { hz: null, source: 'skipped-reduced-motion' };
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return { hz: null, source: 'skipped-hidden' };
    }
  } catch {
    // 忽略异常继续尝试
  }

  return new Promise((resolve) => {
    const deltas: number[] = [];
    let lastTs = 0;
    let frameId = 0;
    let settled = false;

    const finish = (hz: number | null, source: LocalFingerprintSnapshot['refreshRateSource']) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (frameId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frameId);
      }
      resolve({ hz, source });
    };

    const timer = setTimeout(() => {
      if (deltas.length >= 10) {
        const sorted = [...deltas].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        finish(snapRefreshRate(median), 'raf');
      } else {
        finish(null, 'unsupported');
      }
    }, RAF_TIMEOUT_MS);

    const step = (ts: number) => {
      if (settled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        finish(null, 'skipped-hidden');
        return;
      }
      if (lastTs > 0) {
        const dt = ts - lastTs;
        if (dt > 1.5 && dt < 100) {
          deltas.push(dt);
        }
      }
      lastTs = ts;
      if (deltas.length >= 34) {
        const sorted = [...deltas].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        finish(snapRefreshRate(median), 'raf');
        return;
      }
      frameId = window.requestAnimationFrame(step);
    };

    frameId = window.requestAnimationFrame(step);
  });
}

function probeSecondaryWebglRenderer(): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', {
      powerPreference: 'high-performance',
    }) as WebGLRenderingContext | null;
    if (!gl || typeof gl.getParameter !== 'function') return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const r = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      if (typeof r === 'string' && r.trim()) return r.trim();
    }
    const fallback = gl.getParameter(gl.RENDERER);
    return typeof fallback === 'string' && fallback.trim() ? fallback.trim() : null;
  } catch {
    return null;
  }
}

function probeInstalledFonts(): FontProbeInfo {
  const allFonts = [
    ...FONT_CATALOG.cjk,
    ...FONT_CATALOG.developer,
    ...FONT_CATALOG.design,
    ...FONT_CATALOG.office,
  ];
  const uniqueFonts = Array.from(new Set(allFonts));

  if (typeof document === 'undefined') {
    return {
      supported: false,
      probedCount: uniqueFonts.length,
      detected: [],
      cjkFonts: [],
      developerFonts: [],
      designFonts: [],
      officeFonts: [],
      fontHash: null,
      clues: [],
    };
  }

  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.measureText !== 'function') {
      return {
        supported: false,
        probedCount: uniqueFonts.length,
        detected: [],
        cjkFonts: [],
        developerFonts: [],
        designFonts: [],
        officeFonts: [],
        fontHash: null,
        clues: [],
      };
    }

    const sample = 'mmmmmmmmmmlliWMQ0123测试中文漢字{}[]()';
    const baselines = ['monospace', 'sans-serif', 'serif'] as const;
    const measure = (fontSpec: string): number => {
      ctx.font = `72px ${fontSpec}`;
      return ctx.measureText(sample).width;
    };
    const baseWidths = baselines.map((base) => measure(base));
    const isPresent = (name: string): boolean =>
      baselines.some((base, idx) => Math.abs(measure(`"${name}", ${base}`) - baseWidths[idx]) > 0.5);

    const detected = uniqueFonts.filter(isPresent);
    const detectedSet = new Set(detected);
    const cjkFonts = FONT_CATALOG.cjk.filter((f) => detectedSet.has(f));
    const developerFonts = FONT_CATALOG.developer.filter((f) => detectedSet.has(f));
    const designFonts = FONT_CATALOG.design.filter((f) => detectedSet.has(f));
    const officeFonts = FONT_CATALOG.office.filter((f) => detectedSet.has(f));

    const clues: string[] = [];
    const thirdPartyDev = developerFonts.filter((f) => THIRD_PARTY_DEV_FONTS.has(f));
    if (thirdPartyDev.length > 0) {
      clues.push(`检出编程等宽字体（${thirdPartyDev.slice(0, 3).join(' / ')}）`);
    }
    if (designFonts.some((f) => ['Myriad Pro', 'Adobe Clean', 'DIN Alternate', 'Alibaba PuHuiTi'].includes(f))) {
      clues.push('检出常见设计与排版字体');
    }
    if (officeFonts.some((f) => ['Aptos', 'Calibri', 'Cambria'].includes(f))) {
      clues.push('检出 Office 常用办公字体');
    }

    return {
      supported: true,
      probedCount: uniqueFonts.length,
      detected,
      cjkFonts,
      developerFonts,
      designFonts,
      officeFonts,
      fontHash: detected.length > 0 ? fnv1aHash(detected.join(',')) : null,
      clues,
    };
  } catch {
    return {
      supported: false,
      probedCount: uniqueFonts.length,
      detected: [],
      cjkFonts: [],
      developerFonts: [],
      designFonts: [],
      officeFonts: [],
      fontHash: null,
      clues: [],
    };
  }
}

function probeDisplayPreferences(): DisplayPreferencesInfo {
  const fallback: DisplayPreferencesInfo = {
    colorScheme: 'no-preference',
    colorGamut: 'unknown',
    hdr: false,
    reducedMotion: false,
    contrastPreference: 'no-preference',
    forcedColors: false,
    defaultFontSizePx: null,
  };
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return fallback;
  }

  const matches = (query: string): boolean => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };

  const colorScheme: DisplayPreferencesInfo['colorScheme'] = matches('(prefers-color-scheme: dark)')
    ? 'dark'
    : matches('(prefers-color-scheme: light)')
      ? 'light'
      : 'no-preference';

  const colorGamut: DisplayPreferencesInfo['colorGamut'] = matches('(color-gamut: rec2020)')
    ? 'rec2020'
    : matches('(color-gamut: p3)')
      ? 'p3'
      : matches('(color-gamut: srgb)')
        ? 'srgb'
        : 'unknown';

  const hdr = matches('(dynamic-range: high)');
  const reducedMotion = matches('(prefers-reduced-motion: reduce)');
  const contrastPreference: DisplayPreferencesInfo['contrastPreference'] = matches(
    '(prefers-contrast: more)',
  )
    ? 'more'
    : matches('(prefers-contrast: less)')
      ? 'less'
      : matches('(prefers-contrast: custom)')
        ? 'custom'
        : 'no-preference';
  const forcedColors = matches('(forced-colors: active)');

  let defaultFontSizePx: number | null = null;
  try {
    if (typeof document !== 'undefined' && document.body) {
      const probe = document.createElement('span');
      probe.style.cssText =
        'position:absolute;visibility:hidden;pointer-events:none;font-size:medium;';
      document.body.appendChild(probe);
      const parsed = Number.parseFloat(window.getComputedStyle(probe).fontSize);
      probe.remove();
      if (Number.isFinite(parsed) && parsed > 0) {
        defaultFontSizePx = Math.round(parsed * 10) / 10;
      }
    }
  } catch {
    defaultFontSizePx = null;
  }

  return {
    colorScheme,
    colorGamut,
    hdr,
    reducedMotion,
    contrastPreference,
    forcedColors,
    defaultFontSizePx,
  };
}

interface BatteryManagerLike {
  charging: boolean;
  level: number;
}

async function probeBatterySnapshot(): Promise<BatterySnapshot> {
  if (typeof navigator === 'undefined') {
    return {
      status: 'unsupported',
      charging: null,
      level: null,
      summary: '浏览器已屏蔽 · 隐私加分',
    };
  }
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
  if (typeof nav.getBattery !== 'function') {
    return {
      status: 'blocked',
      charging: null,
      level: null,
      summary: '浏览器已屏蔽 · 隐私加分',
    };
  }

  try {
    const bat = await withTimeout(nav.getBattery(), ASYNC_TIMEOUT_MS, null);
    if (!bat) {
      return {
        status: 'blocked',
        charging: null,
        level: null,
        summary: '浏览器已屏蔽 · 隐私加分',
      };
    }
    const rawLevel = Number(bat.level);
    if (!Number.isFinite(rawLevel) || rawLevel < 0 || rawLevel > 1) {
      return {
        status: 'blocked',
        charging: null,
        level: null,
        summary: '浏览器已屏蔽 · 隐私加分',
      };
    }
    const pct = Math.round(rawLevel * 100);
    const charging = Boolean(bat.charging);
    const summary = charging
      ? pct >= 100
        ? '已接通电源（100%）'
        : `充电中（${pct}%）`
      : `电池供电（剩余 ${pct}%）`;

    return {
      status: 'supported',
      charging,
      level: pct,
      summary,
    };
  } catch {
    return {
      status: 'blocked',
      charging: null,
      level: null,
      summary: '浏览器已屏蔽 · 隐私加分',
    };
  }
}

function getLocalPeriodLabel(hour24: number): string {
  if (hour24 >= 0 && hour24 < 5) return `凌晨 ${hour24} 时`;
  if (hour24 >= 5 && hour24 < 8) return `清晨 ${hour24} 时`;
  if (hour24 >= 8 && hour24 < 12) return `上午 ${hour24} 时`;
  if (hour24 >= 12 && hour24 < 14) return `中午 ${hour24} 时`;
  if (hour24 >= 14 && hour24 < 18) return `下午 ${hour24} 时`;
  if (hour24 >= 18 && hour24 < 22) return `傍晚 ${hour24} 时`;
  return `深夜 ${hour24} 时`;
}

function probeLocaleHabits(now: Date = new Date()): LocaleHabitsInfo {
  let timezone: string | null = null;
  let intlLocale: string | null = null;
  try {
    const opts = Intl.DateTimeFormat().resolvedOptions();
    timezone = opts.timeZone || null;
    intlLocale = opts.locale || null;
  } catch {
    // ignore
  }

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

  const dateOffsetMinutes = Number.isFinite(now.getTimezoneOffset())
    ? now.getTimezoneOffset()
    : null;
  const intlOffsetMinutes = timezone ? getOffsetMinutesForTimeZone(timezone, now) : null;
  const clockInternalConsistent =
    dateOffsetMinutes === null ||
    intlOffsetMinutes === null ||
    Math.abs(dateOffsetMinutes - intlOffsetMinutes) <= 1;

  let hourCycle: LocaleHabitsInfo['hourCycle'] = 'unknown';
  try {
    const resolvedHour = Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
    const hc = resolvedHour.hourCycle;
    if (hc === 'h11' || hc === 'h12') hourCycle = '12h';
    else if (hc === 'h23' || hc === 'h24') hourCycle = '24h';
    else if (typeof resolvedHour.hour12 === 'boolean') {
      hourCycle = resolvedHour.hour12 ? '12h' : '24h';
    }
  } catch {
    hourCycle = 'unknown';
  }

  let weekStartDay: LocaleHabitsInfo['weekStartDay'] = '未知';
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Locale === 'function') {
      const loc = new Intl.Locale(intlLocale || languages[0] || 'zh-CN') as Intl.Locale & {
        getWeekInfo?: () => { firstDay?: number };
        weekInfo?: { firstDay?: number };
      };
      const firstDay = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
      if (firstDay === 1) weekStartDay = '周一';
      else if (firstDay === 7) weekStartDay = '周日';
      else if (firstDay === 6) weekStartDay = '周六';
      else if (typeof firstDay === 'number') weekStartDay = '其他';
    }
  } catch {
    weekStartDay = '未知';
  }

  let hour24 = now.getHours();
  let minute = now.getMinutes();
  if (timezone) {
    const parts = extractDateTimeParts(now, timezone);
    if (parts) {
      hour24 = parts.hour;
      minute = parts.minute;
    }
  }

  return {
    timezone,
    intlLocale,
    languages,
    dateOffsetMinutes,
    intlOffsetMinutes,
    clockInternalConsistent,
    hourCycle,
    weekStartDay,
    localPeriodLabel: getLocalPeriodLabel(hour24),
    localTimeShort: `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

function probeIntegrityAndModernity(): IntegrityProbeInfo {
  // 1. 真实 JS 引擎探测（改 UA 改不掉）
  let jsEngine: IntegrityProbeInfo['jsEngine'] = 'Unknown';
  try {
    (JSON.parse('null') as { x: unknown }).x;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Cannot read properties of null/i.test(msg)) jsEngine = 'V8';
    else if (/is null|JSON\.parse\(\.\.\.\) is null/i.test(msg)) jsEngine = 'SpiderMonkey';
    else if (/null is not an object/i.test(msg)) jsEngine = 'JavaScriptCore';
  }

  // 2. JS 现代特性覆盖（不维护过期版本号表）
  const jsChecks: Array<() => boolean> = [
    () => typeof Object.hasOwn === 'function',
    () => typeof Array.prototype.at === 'function',
    () => typeof globalThis.structuredClone === 'function',
    () => typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function',
    () => typeof Object.groupBy === 'function',
    () => typeof Promise.withResolvers === 'function',
    () => typeof Array.prototype.toSorted === 'function',
    () => typeof (Set.prototype as unknown as Record<string, unknown>).union === 'function',
    () => typeof globalThis.WebAssembly?.validate === 'function',
    () => typeof globalThis.AbortSignal?.timeout === 'function',
  ];
  const jsFeatureScore = jsChecks.reduce((acc, fn) => {
    try {
      return acc + (fn() ? 1 : 0);
    } catch {
      return acc;
    }
  }, 0);

  // 3. CSS 现代特性覆盖
  const cssProbes = [
    'selector(:has(a))',
    'color: color-mix(in srgb, red 50%, blue)',
    'text-wrap: balance',
    'grid-template-columns: subgrid',
    'container-type: inline-size',
    'color: oklch(60% 0.15 240)',
    'scrollbar-gutter: stable',
    'content-visibility: auto',
  ];
  let cssFeatureScore = 0;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    for (const rule of cssProbes) {
      try {
        if (CSS.supports(rule)) cssFeatureScore += 1;
      } catch {
        // ignore
      }
    }
  }

  // 4. 计时精度检测（识别 Firefox RFP 16.7ms / 100ms 粗化）
  let timerPrecisionMs: number | null = null;
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    let minDiff = Infinity;
    let prev = performance.now();
    for (let i = 0; i < 3000; i += 1) {
      const cur = performance.now();
      const diff = cur - prev;
      if (diff > 0 && diff < minDiff) {
        minDiff = diff;
      }
      prev = cur;
      if (minDiff <= 0.1 && i > 200) break;
    }
    if (Number.isFinite(minDiff) && minDiff < 1000) {
      timerPrecisionMs = Math.round(minDiff * 100) / 100;
    }
  }

  // 5. iframe 原型链与读数一致性检查（捕获主线程猴子补丁）
  const tamperNotes: string[] = [];
  if (typeof document !== 'undefined' && document.body) {
    let iframe: HTMLIFrameElement | null = null;
    try {
      iframe = document.createElement('iframe');
      iframe.style.cssText =
        'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;';
      iframe.setAttribute('aria-hidden', 'true');
      document.body.appendChild(iframe);
      const cleanWin = iframe.contentWindow as (Window & { Function?: typeof Function }) | null;
      const cleanToString = cleanWin?.Function?.prototype?.toString;
      if (cleanWin && typeof cleanToString === 'function') {
        const targets: Array<[string, unknown]> = [
          ['Canvas.toDataURL', HTMLCanvasElement.prototype.toDataURL],
          ['Date.getTimezoneOffset', Date.prototype.getTimezoneOffset],
        ];
        for (const [label, fn] of targets) {
          if (typeof fn === 'function') {
            try {
              const src = cleanToString.call(fn);
              if (!/\[native code\]/.test(src)) {
                tamperNotes.push(`${label} 非原生函数实现`);
              }
            } catch {
              tamperNotes.push(`${label} 原型校验异常`);
            }
          }
        }

        if (
          typeof navigator !== 'undefined' &&
          cleanWin.navigator &&
          cleanWin.navigator.platform &&
          navigator.platform &&
          cleanWin.navigator.platform !== navigator.platform
        ) {
          tamperNotes.push('主窗口与干净 iframe 的 platform 读数不一致');
        }
      }
    } catch {
      // 忽略受限 CSP 场景
    } finally {
      iframe?.remove();
    }
  }

  return {
    jsEngine,
    jsFeatureScore,
    jsFeatureTotal: jsChecks.length,
    cssFeatureScore,
    cssFeatureTotal: cssProbes.length,
    iframeTamperDetected: tamperNotes.length > 0,
    tamperNotes,
    timerPrecisionMs,
  };
}

/**
 * 纯 DOM 诱饵广告拦截检测（绝对 0 外部网络请求！）
 */
function probeAdblockDomDecoy(): boolean | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const decoy = document.createElement('div');
  try {
    decoy.className = 'adsbox ad-banner ad-placement pub_300x250 text-ad';
    decoy.setAttribute('aria-hidden', 'true');
    decoy.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:16px;height:16px;pointer-events:none;opacity:0;';
    document.body.appendChild(decoy);
    const style = typeof window !== 'undefined' ? window.getComputedStyle(decoy) : null;
    const hiddenByRule =
      decoy.offsetHeight === 0 ||
      style?.display === 'none' ||
      style?.visibility === 'hidden';
    return hiddenByRule;
  } catch {
    return null;
  } finally {
    decoy.remove();
  }
}

/**
 * 零请求 DOM / Window 扩展痕迹探测（不发起任何 chrome-extension:// 请求）。
 */
function probeVisibleExtensions(): ExtensionProbeInfo {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { detectedNames: [], categories: [] };
  }

  const names = new Set<string>();
  const categories = new Set<ExtensionProbeInfo['categories'][number]>();
  const win = window as unknown as Record<string, unknown>;

  try {
    if ('__REACT_DEVTOOLS_GLOBAL_HOOK__' in win) {
      names.add('React DevTools');
      categories.add('devtools');
    }
    if ('__VUE_DEVTOOLS_GLOBAL_HOOK__' in win) {
      names.add('Vue DevTools');
      categories.add('devtools');
    }
    if ('__REDUX_DEVTOOLS_EXTENSION__' in win) {
      names.add('Redux DevTools');
      categories.add('devtools');
    }
    if (win.ethereum && typeof win.ethereum === 'object') {
      const eth = win.ethereum as Record<string, unknown>;
      if (eth.isMetaMask) names.add('MetaMask');
      else if (eth.isRabby) names.add('Rabby Wallet');
      else if (eth.isCoinbaseWallet) names.add('Coinbase Wallet');
      else names.add('Web3 钱包注入');
      categories.add('wallet');
    }
    if ('okxwallet' in win) {
      names.add('OKX Wallet');
      categories.add('wallet');
    }
    if ('solana' in win && typeof win.solana === 'object') {
      names.add('Solana 钱包');
      categories.add('wallet');
    }
    if (
      document.documentElement?.hasAttribute('data-darkreader-mode') ||
      Boolean(document.querySelector('style.darkreader'))
    ) {
      names.add('Dark Reader');
      categories.add('appearance');
    }
    if (
      document.documentElement?.hasAttribute('data-immersive-translate-walked') ||
      Boolean(document.querySelector('immersive-translate-trans'))
    ) {
      names.add('沉浸式翻译');
      categories.add('translate');
    }
    if (
      document.documentElement?.classList.contains('translated-ltr') ||
      document.documentElement?.classList.contains('translated-rtl')
    ) {
      names.add('浏览器网页翻译');
      categories.add('translate');
    }
    if (
      document.body?.hasAttribute('data-gr-ext-installed') ||
      Boolean(document.querySelector('grammarly-desktop-integration'))
    ) {
      names.add('Grammarly');
      categories.add('writing');
    }
  } catch {
    // 忽略异常
  }

  return {
    detectedNames: Array.from(names),
    categories: Array.from(categories),
  };
}

function probeInputHardware(): InputHardwareInfo {
  const maxTouchPoints =
    typeof navigator !== 'undefined' && Number.isFinite(navigator.maxTouchPoints)
      ? navigator.maxTouchPoints
      : 0;

  let primaryPointer: InputHardwareInfo['primaryPointer'] = 'unknown';
  let anyHover = false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(pointer: fine)').matches) primaryPointer = 'fine';
      else if (window.matchMedia('(pointer: coarse)').matches) primaryPointer = 'coarse';
      else if (window.matchMedia('(pointer: none)').matches) primaryPointer = 'none';
      anyHover = window.matchMedia('(any-hover: hover)').matches;
    } catch {
      // ignore
    }
  }

  let scrollbarWidthPx: number | null = null;
  if (typeof document !== 'undefined' && document.body) {
    const box = document.createElement('div');
    try {
      box.style.cssText =
        'position:fixed;left:-9999px;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden;';
      document.body.appendChild(box);
      scrollbarWidthPx = Math.max(0, box.offsetWidth - box.clientWidth);
    } catch {
      scrollbarWidthPx = null;
    } finally {
      box.remove();
    }
  }

  return {
    maxTouchPoints,
    primaryPointer,
    anyHover,
    scrollbarWidthPx,
  };
}

async function probeMediaCapabilities(): Promise<MediaCapabilitiesSnapshot> {
  if (typeof navigator === 'undefined') {
    return {
      av1HwDecode: null,
      hevcHwDecode: null,
      cameras: null,
      microphones: null,
      speakers: null,
      passkeyAvailable: null,
      storageQuotaGb: null,
    };
  }

  const checkDecode = async (contentType: string): Promise<boolean | null> => {
    try {
      const mc = navigator.mediaCapabilities;
      if (!mc || typeof mc.decodingInfo !== 'function') return null;
      const res = await withTimeout(
        mc.decodingInfo({
          type: 'media-source',
          video: {
            contentType,
            width: 1920,
            height: 1080,
            bitrate: 4_000_000,
            framerate: 30,
          },
        }),
        ASYNC_TIMEOUT_MS,
        null,
      );
      if (!res) return null;
      return Boolean(res.supported && res.powerEfficient);
    } catch {
      return null;
    }
  };

  const countMediaDevices = async (): Promise<{
    cameras: number | null;
    microphones: number | null;
    speakers: number | null;
  }> => {
    try {
      const md = navigator.mediaDevices;
      if (!md || typeof md.enumerateDevices !== 'function') {
        return { cameras: null, microphones: null, speakers: null };
      }
      const list = await withTimeout(md.enumerateDevices(), ASYNC_TIMEOUT_MS, null);
      if (!list) return { cameras: null, microphones: null, speakers: null };
      return {
        cameras: list.filter((d) => d.kind === 'videoinput').length,
        microphones: list.filter((d) => d.kind === 'audioinput').length,
        speakers: list.filter((d) => d.kind === 'audiooutput').length,
      };
    } catch {
      return { cameras: null, microphones: null, speakers: null };
    }
  };

  const checkPasskey = async (): Promise<boolean | null> => {
    try {
      const pkc = (globalThis as unknown as { PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> } }).PublicKeyCredential;
      if (!pkc || typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') {
        return null;
      }
      return await withTimeout(
        pkc.isUserVerifyingPlatformAuthenticatorAvailable(),
        ASYNC_TIMEOUT_MS,
        null,
      );
    } catch {
      return null;
    }
  };

  const checkStorageQuota = async (): Promise<number | null> => {
    try {
      if (!navigator.storage || typeof navigator.storage.estimate !== 'function') return null;
      const est = await withTimeout(navigator.storage.estimate(), ASYNC_TIMEOUT_MS, null);
      if (!est || typeof est.quota !== 'number' || !Number.isFinite(est.quota)) return null;
      return Math.round((est.quota / 1024 ** 3) * 10) / 10;
    } catch {
      return null;
    }
  };

  const [av1HwDecode, hevcHwDecode, devices, passkeyAvailable, storageQuotaGb] = await Promise.all([
    checkDecode('video/mp4; codecs="av01.0.04M.08"'),
    checkDecode('video/mp4; codecs="hvc1.1.6.L120.90"'),
    countMediaDevices(),
    checkPasskey(),
    checkStorageQuota(),
  ]);

  return {
    av1HwDecode,
    hevcHwDecode,
    cameras: devices.cameras,
    microphones: devices.microphones,
    speakers: devices.speakers,
    passkeyAvailable,
    storageQuotaGb,
  };
}

// ============================================================================
// 4 处本地存储留痕读写与一键彻底抹除（纯本地、0 网络请求）
// ============================================================================

function generateLocalTraceToken(): string {
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function readWindowNameTrace(): { supported: boolean; token: string | null } {
  if (typeof window === 'undefined') return { supported: false, token: null };
  try {
    const raw = window.name || '';
    const match = raw.match(/ipqc_trace:([A-F0-9]{8})/i);
    return { supported: true, token: match ? match[1].toUpperCase() : null };
  } catch {
    return { supported: false, token: null };
  }
}

function writeWindowNameTrace(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const cleaned = (window.name || '').replace(/\|?ipqc_trace:[A-F0-9]{8}/gi, '').trim();
    if (!token) {
      window.name = cleaned;
    } else {
      window.name = cleaned ? `${cleaned}|${WINDOW_NAME_PREFIX}${token}` : `${WINDOW_NAME_PREFIX}${token}`;
    }
  } catch {
    // ignore
  }
}

async function readIdbTrace(): Promise<{ supported: boolean; token: string | null }> {
  if (typeof indexedDB === 'undefined') return { supported: false, token: null };
  return withTimeout(
    new Promise<{ supported: boolean; token: string | null }>((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onerror = () => resolve({ supported: false, token: null });
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const getReq = tx.objectStore(IDB_STORE).get('marker');
            getReq.onsuccess = () => {
              const val = typeof getReq.result === 'string' ? getReq.result : null;
              db.close();
              resolve({ supported: true, token: val });
            };
            getReq.onerror = () => {
              db.close();
              resolve({ supported: true, token: null });
            };
          } catch {
            db.close();
            resolve({ supported: true, token: null });
          }
        };
      } catch {
        resolve({ supported: false, token: null });
      }
    }),
    ASYNC_TIMEOUT_MS,
    { supported: false, token: null },
  );
}

async function writeIdbTrace(token: string): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  return withTimeout(
    new Promise<boolean>((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(token, 'marker');
            tx.oncomplete = () => {
              db.close();
              resolve(true);
            };
            tx.onerror = () => {
              db.close();
              resolve(false);
            };
          } catch {
            db.close();
            resolve(false);
          }
        };
      } catch {
        resolve(false);
      }
    }),
    ASYNC_TIMEOUT_MS,
    false,
  );
}

async function clearIdbTrace(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await withTimeout(
    new Promise<void>((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(IDB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      } catch {
        resolve();
      }
    }),
    ASYNC_TIMEOUT_MS,
    undefined,
  );
}

async function readCacheStorageTrace(): Promise<{ supported: boolean; token: string | null }> {
  if (typeof caches === 'undefined' || typeof caches.open !== 'function') {
    return { supported: false, token: null };
  }
  return withTimeout(
    (async () => {
      try {
        const hasCache = await caches.has(CACHE_NAME);
        if (!hasCache) return { supported: true, token: null };
        const cache = await caches.open(CACHE_NAME);
        const match = await cache.match(CACHE_URL);
        if (!match) return { supported: true, token: null };
        const text = (await match.text()).trim();
        return { supported: true, token: text || null };
      } catch {
        return { supported: false, token: null };
      }
    })(),
    ASYNC_TIMEOUT_MS,
    { supported: false, token: null },
  );
}

async function writeCacheStorageTrace(token: string): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof caches.open !== 'function' || typeof Response === 'undefined') {
    return false;
  }
  return withTimeout(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(CACHE_URL, new Response(token, { headers: { 'Content-Type': 'text/plain' } }));
        return true;
      } catch {
        return false;
      }
    })(),
    ASYNC_TIMEOUT_MS,
    false,
  );
}

/**
 * 检查 4 处本地存储留痕通道（localStorage / IndexedDB / CacheStorage / window.name）。
 * 默认只读检查；传入 `{ seedIfMissing: true }` 可执行留痕演示并在部分清除后演示恢复。
 */
export async function inspectStorageTraces(
  options: { seedIfMissing?: boolean } = {},
): Promise<StorageTraceStatus> {
  const seed = Boolean(options.seedIfMissing);

  // 1. localStorage
  let lsSupported = false;
  let lsToken: string | null = null;
  if (typeof window !== 'undefined') {
    try {
      lsSupported = Boolean(window.localStorage);
      lsToken = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      lsSupported = false;
      lsToken = null;
    }
  }

  // 2. IndexedDB & 3. CacheStorage & 4. window.name
  const [idbRes, cacheRes] = await Promise.all([readIdbTrace(), readCacheStorageTrace()]);
  const wnRes = readWindowNameTrace();

  const existingTokens = [lsToken, idbRes.token, cacheRes.token, wnRes.token].filter(
    (t): t is string => Boolean(t),
  );
  const existingPresentCount = existingTokens.length;
  const supportedCount = [lsSupported, idbRes.supported, cacheRes.supported, wnRes.supported].filter(
    Boolean,
  ).length;

  let activeToken: string | null = existingTokens[0] ?? null;
  let recoveredFromPartialClear = false;

  if (seed && supportedCount > 0) {
    if (!activeToken) {
      activeToken = generateLocalTraceToken();
    } else if (existingPresentCount < supportedCount) {
      recoveredFromPartialClear = true;
    }

    if (lsSupported && !lsToken) {
      try {
        window.localStorage.setItem(STORAGE_KEY, activeToken);
        lsToken = activeToken;
      } catch {
        // ignore
      }
    }
    if (idbRes.supported && !idbRes.token) {
      const ok = await writeIdbTrace(activeToken);
      if (ok) idbRes.token = activeToken;
    }
    if (cacheRes.supported && !cacheRes.token) {
      const ok = await writeCacheStorageTrace(activeToken);
      if (ok) cacheRes.token = activeToken;
    }
    if (wnRes.supported && !wnRes.token) {
      writeWindowNameTrace(activeToken);
      wnRes.token = activeToken;
    }
  }

  const channels: StorageTraceChannel[] = [
    {
      id: 'localStorage',
      label: 'localStorage',
      supported: lsSupported,
      present: Boolean(lsToken),
      tokenPreview: lsToken ? `${lsToken.slice(0, 4)}…` : null,
    },
    {
      id: 'indexedDB',
      label: 'IndexedDB',
      supported: idbRes.supported,
      present: Boolean(idbRes.token),
      tokenPreview: idbRes.token ? `${idbRes.token.slice(0, 4)}…` : null,
    },
    {
      id: 'cacheStorage',
      label: 'CacheStorage',
      supported: cacheRes.supported,
      present: Boolean(cacheRes.token),
      tokenPreview: cacheRes.token ? `${cacheRes.token.slice(0, 4)}…` : null,
    },
    {
      id: 'windowName',
      label: 'window.name',
      supported: wnRes.supported,
      present: Boolean(wnRes.token),
      tokenPreview: wnRes.token ? `${wnRes.token.slice(0, 4)}…` : null,
    },
  ];

  const presentCount = channels.filter((c) => c.present).length;
  let summary: string;
  if (supportedCount === 0) {
    summary = '当前环境未开放本地存储通道。';
  } else if (presentCount === 0) {
    summary = `4 处本地存储通道均无留痕（可用 ${supportedCount} 处），可点击自测演示多通道持久标记。`;
  } else if (recoveredFromPartialClear) {
    summary = `已从残余通道恢复本地标记（${presentCount} / ${supportedCount} 处留痕），说明只清单一缓存仍可被认出。`;
  } else {
    summary = `当前已在 ${presentCount} / ${supportedCount} 处本地通道写入随机标记（仅存本机，可一键彻底抹除）。`;
  }

  return {
    activeToken,
    channels,
    presentCount,
    supportedCount,
    recoveredFromPartialClear,
    summary,
  };
}

/**
 * 一键彻底抹除本页 4 处本地存储留痕，并返回清除后的状态。
 */
export async function clearStorageTraces(): Promise<StorageTraceStatus> {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  writeWindowNameTrace(null);
  await Promise.all([
    clearIdbTrace(),
    typeof caches !== 'undefined' && typeof caches.delete === 'function'
      ? withTimeout(caches.delete(CACHE_NAME), ASYNC_TIMEOUT_MS, false)
      : Promise.resolve(false),
  ]);

  return inspectStorageTraces({ seedIfMissing: false });
}

// ============================================================================
// 主采集函数：collectLocalFingerprintSnapshot()
// ============================================================================

export async function collectLocalFingerprintSnapshot(
  options: { now?: Date } = {},
): Promise<LocalFingerprintSnapshot> {
  const now = options.now ?? new Date();
  const isBrowser = typeof window !== 'undefined' && typeof navigator !== 'undefined';

  if (!isBrowser) {
    const emptyStorage: StorageTraceStatus = {
      activeToken: null,
      channels: [
        { id: 'localStorage', label: 'localStorage', supported: false, present: false, tokenPreview: null },
        { id: 'indexedDB', label: 'IndexedDB', supported: false, present: false, tokenPreview: null },
        { id: 'cacheStorage', label: 'CacheStorage', supported: false, present: false, tokenPreview: null },
        { id: 'windowName', label: 'window.name', supported: false, present: false, tokenPreview: null },
      ],
      presentCount: 0,
      supportedCount: 0,
      recoveredFromPartialClear: false,
      summary: '非浏览器环境，跳过本地存储检查。',
    };
    const browserSignals = await collectBrowserAuthenticitySignals();
    const emptyScreen: PhysicalScreenInfo = {
      cssWidth: 0,
      cssHeight: 0,
      availWidth: 0,
      availHeight: 0,
      innerWidth: 0,
      innerHeight: 0,
      dpr: 1,
      colorDepth: 24,
      physicalWidth: 0,
      physicalHeight: 0,
      panelLabel: null,
      isExtended: null,
      screenX: null,
      screenY: null,
      taskbarHeight: 0,
    };
    const emptyGpu: GpuProfileInfo = {
      rawRenderer: null,
      cleanName: null,
      secondaryRenderer: null,
      secondaryCleanName: null,
      isVirtualOrSoftware: false,
      virtualReason: null,
      usageTier: 'unknown',
      usageLabel: '等待浏览器环境读取',
    };
    const emptyFonts: FontProbeInfo = {
      supported: false,
      probedCount: 42,
      detected: [],
      cjkFonts: [],
      developerFonts: [],
      designFonts: [],
      officeFonts: [],
      fontHash: null,
      clues: [],
    };
    const emptyDisplay: DisplayPreferencesInfo = {
      colorScheme: 'no-preference',
      colorGamut: 'unknown',
      hdr: false,
      reducedMotion: false,
      contrastPreference: 'no-preference',
      forcedColors: false,
      defaultFontSizePx: null,
    };
    const emptyBattery: BatterySnapshot = {
      status: 'unsupported',
      charging: null,
      level: null,
      summary: '浏览器已屏蔽 · 隐私加分',
    };
    const emptyLocale = probeLocaleHabits(now);
    const emptyIntegrity: IntegrityProbeInfo = {
      jsEngine: 'Unknown',
      jsFeatureScore: 0,
      jsFeatureTotal: 10,
      cssFeatureScore: 0,
      cssFeatureTotal: 8,
      iframeTamperDetected: false,
      tamperNotes: [],
      timerPrecisionMs: null,
    };
    const entropy = estimateLocalEntropy({
      osFamily: 'unknown',
      browserFamily: 'unknown',
      isBrave: false,
      screen: emptyScreen,
      refreshRateHz: null,
      gpu: emptyGpu,
      hardwareConcurrency: null,
      deviceMemory: null,
      fonts: emptyFonts,
      timezone: null,
      languages: [],
      canvasHash: null,
      canvasConsistent: null,
      audioConsistent: null,
      timerPrecisionMs: null,
      colorGamut: 'unknown',
      hdr: false,
      adblockDetected: null,
      extensionsCount: 0,
    });
    return {
      collectedAt: now.toISOString(),
      isBrowser: false,
      osFamily: 'unknown',
      browserFamily: 'unknown',
      browserSignals,
      screen: emptyScreen,
      deviceModel: { category: 'unknown', label: '等待浏览器读取', basis: 'SSR 安全降级' },
      gpu: emptyGpu,
      refreshRateHz: null,
      refreshRateSource: 'unsupported',
      fonts: emptyFonts,
      display: emptyDisplay,
      battery: emptyBattery,
      locale: emptyLocale,
      integrity: emptyIntegrity,
      adblockDetected: null,
      extensions: { detectedNames: [], categories: [] },
      input: { maxTouchPoints: 0, primaryPointer: 'unknown', anyHover: false, scrollbarWidthPx: null },
      capabilities: {
        av1HwDecode: null,
        hevcHwDecode: null,
        cameras: null,
        microphones: null,
        speakers: null,
        passkeyAvailable: null,
        storageQuotaGb: null,
      },
      storageTraces: emptyStorage,
      fpid: 'FP-0000-0000',
      hwid: 'HW-0000-0000',
      entropy,
    };
  }

  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  const osFamily = detectOsFamily(ua);
  const browserFamily = detectBrowserFamily(ua);

  const checkIsBrave = async (): Promise<boolean> => {
    try {
      const nav = navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } };
      if (!nav.brave || typeof nav.brave.isBrave !== 'function') return false;
      return await withTimeout(nav.brave.isBrave(), 200, false);
    } catch {
      return false;
    }
  };

  // 并行跑所有异步探针，单项均带超时保护
  const [browserSignals, rafRes, battery, capabilities, storageTraces, isBrave] = await Promise.all([
    collectBrowserAuthenticitySignals(),
    measureRefreshRateRaf(),
    probeBatterySnapshot(),
    probeMediaCapabilities(),
    inspectStorageTraces({ seedIfMissing: false }),
    checkIsBrave(),
  ]);

  // 同步本地探针
  const scr = window.screen as Screen & { isExtended?: boolean };
  const cssWidth = Number.isFinite(scr?.width) ? scr.width : window.innerWidth || 0;
  const cssHeight = Number.isFinite(scr?.height) ? scr.height : window.innerHeight || 0;
  const availWidth = Number.isFinite(scr?.availWidth) ? scr.availWidth : cssWidth;
  const availHeight = Number.isFinite(scr?.availHeight) ? scr.availHeight : cssHeight;
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? Math.round(window.devicePixelRatio * 100) / 100
    : 1;
  const colorDepth = Number.isFinite(scr?.colorDepth) ? scr.colorDepth : 24;
  const { physicalWidth, physicalHeight, panelLabel } = inferPhysicalScreen(cssWidth, cssHeight, dpr);

  const screenInfo: PhysicalScreenInfo = {
    cssWidth,
    cssHeight,
    availWidth,
    availHeight,
    innerWidth: window.innerWidth || 0,
    innerHeight: window.innerHeight || 0,
    dpr,
    colorDepth,
    physicalWidth,
    physicalHeight,
    panelLabel,
    isExtended: typeof scr?.isExtended === 'boolean' ? scr.isExtended : null,
    screenX: Number.isFinite(window.screenX) ? Math.round(window.screenX) : null,
    screenY: Number.isFinite(window.screenY) ? Math.round(window.screenY) : null,
    taskbarHeight: Math.max(0, cssHeight - availHeight),
  };

  const secondaryRaw = probeSecondaryWebglRenderer();
  const secondaryRenderer =
    secondaryRaw && secondaryRaw !== browserSignals.webglRenderer ? secondaryRaw : null;

  const gpu = classifyGpuProfile({
    rawRenderer: browserSignals.webglRenderer,
    secondaryRenderer,
    osFamily,
    refreshRateHz: rafRes.hz,
    isFallbackAdapter: browserSignals.webgpuInfo?.isFallbackAdapter ?? null,
  });

  const input = probeInputHardware();
  const deviceModel = guessDeviceModel({
    osFamily,
    cssWidth,
    cssHeight,
    dpr,
    gpuCleanName: gpu.cleanName,
    maxTouchPoints: input.maxTouchPoints,
    battery,
    userAgent: ua,
  });

  const fonts = probeInstalledFonts();
  const display = probeDisplayPreferences();
  const locale = probeLocaleHabits(now);
  const integrity = probeIntegrityAndModernity();
  const adblockDetected = probeAdblockDomDecoy();
  const extensions = probeVisibleExtensions();

  // 纯本地 SHA-256 综合指纹短码 & 跨浏览器硬件短码（严禁包含 IP）
  const fpidSeed = [
    browserSignals.canvasHash ?? 'no-canvas',
    browserSignals.webglHash ?? 'no-webgl',
    String(browserSignals.audioConsistent ?? 'na'),
    fonts.fontHash ?? 'no-fonts',
    `${screenInfo.physicalWidth}x${screenInfo.physicalHeight}@${screenInfo.dpr}`,
    locale.timezone ?? 'no-tz',
    locale.languages.join(','),
    String(browserSignals.hardwareConcurrency ?? 'na'),
    String(browserSignals.deviceMemory ?? 'na'),
    osFamily,
    String(input.maxTouchPoints),
  ].join('|');

  const hwidSeed = [
    osFamily,
    `${screenInfo.physicalWidth}x${screenInfo.physicalHeight}`,
    String(screenInfo.colorDepth),
    String(browserSignals.hardwareConcurrency ?? 'na'),
    gpu.cleanName ?? 'no-gpu',
    locale.timezone ?? 'no-tz',
    [...fonts.detected].sort().join(','),
  ].join('|');

  const [fpidHex, hwidHex] = await Promise.all([
    sha256HexLocal(fpidSeed),
    sha256HexLocal(hwidSeed),
  ]);

  const entropy = estimateLocalEntropy({
    osFamily,
    browserFamily,
    isBrave,
    screen: screenInfo,
    refreshRateHz: rafRes.hz,
    gpu,
    hardwareConcurrency: browserSignals.hardwareConcurrency,
    deviceMemory: browserSignals.deviceMemory,
    fonts,
    timezone: locale.timezone,
    languages: locale.languages,
    canvasHash: browserSignals.canvasHash,
    canvasConsistent: browserSignals.canvasConsistent ?? null,
    audioConsistent: browserSignals.audioConsistent ?? null,
    timerPrecisionMs: integrity.timerPrecisionMs,
    colorGamut: display.colorGamut,
    hdr: display.hdr,
    adblockDetected,
    extensionsCount: extensions.detectedNames.length,
  });

  return {
    collectedAt: now.toISOString(),
    isBrowser: true,
    osFamily,
    browserFamily,
    browserSignals,
    screen: screenInfo,
    deviceModel,
    gpu,
    refreshRateHz: rafRes.hz,
    refreshRateSource: rafRes.source,
    fonts,
    display,
    battery,
    locale,
    integrity,
    adblockDetected,
    extensions,
    input,
    capabilities,
    storageTraces,
    fpid: formatShortCode('FP', fpidHex),
    hwid: formatShortCode('HW', hwidHex),
    entropy,
  };
}

// ============================================================================
// 双时区同一 UTC 时刻精确对照（DST 感知，严格对齐 Codex 状态表）
// ============================================================================

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function extractDateTimeParts(date: Date, timeZone: string): LocalDateParts | null {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(date);
    let year = NaN;
    let month = NaN;
    let day = NaN;
    let hour = NaN;
    let minute = NaN;
    for (const p of parts) {
      if (p.type === 'year') year = Number(p.value);
      else if (p.type === 'month') month = Number(p.value);
      else if (p.type === 'day') day = Number(p.value);
      else if (p.type === 'hour') hour = Number(p.value);
      else if (p.type === 'minute') minute = Number(p.value);
    }
    if (
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day) ||
      !Number.isFinite(hour) ||
      !Number.isFinite(minute)
    ) {
      return null;
    }
    return {
      year,
      month,
      day,
      hour: hour === 24 ? 0 : hour,
      minute,
    };
  } catch {
    return null;
  }
}

export function formatTimezoneCityZh(timeZone: string | null | undefined): string {
  if (!timeZone) return '本机';
  const trimmed = timeZone.trim();
  if (TIMEZONE_CITY_ZH[trimmed]) return TIMEZONE_CITY_ZH[trimmed];
  const segments = trimmed.split('/');
  const tail = segments[segments.length - 1] ?? trimmed;
  return tail.replace(/_/g, ' ');
}

function formatUtcOffsetCompact(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '−';
  const abs = Math.abs(offsetMinutes);
  const h = String(Math.floor(abs / 60)).padStart(2, '0');
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

function formatSignedHourDiff(diffMinutes: number): string {
  if (diffMinutes === 0) return '0 h';
  const sign = diffMinutes > 0 ? '+' : '−';
  const abs = Math.abs(diffMinutes);
  const hours = abs / 60;
  const formatted = Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '');
  return `${sign}${formatted} h`;
}

function buildClockFace(
  roleLabel: string,
  placeLabel: string,
  timeZone: string,
  now: Date,
): ClockFaceReading | null {
  const parts = extractDateTimeParts(now, timeZone);
  const offsetMinutes = getTimezoneOffsetMinutes(timeZone, now);
  if (!parts || offsetMinutes === null) return null;
  return {
    roleLabel,
    placeLabel,
    timeZone,
    dateLabel: `${parts.month} 月 ${parts.day} 日`,
    timeLabel: `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`,
    utcOffsetLabel: formatUtcOffsetCompact(offsetMinutes),
    offsetMinutes,
  };
}

/**
 * 在同一 UTC 时刻精确对照「出口当地时钟」与「浏览器时钟」（自动考虑当日夏令时）。
 */
export function computeDualClockComparison(params: {
  browserTimeZone: string | null;
  exitTimeZone: string | null;
  exitPlaceLabel?: string | null;
  now?: Date;
  networkLoading?: boolean;
}): DualClockComparison {
  const now = params.now ?? new Date();
  const utcInstantIso = now.toISOString();
  const browserTz = params.browserTimeZone?.trim() || null;
  const exitTz = params.exitTimeZone?.trim() || null;

  const browserPlace = formatTimezoneCityZh(browserTz);
  const exitPlace = params.exitPlaceLabel?.trim() || formatTimezoneCityZh(exitTz);

  const browserClock = browserTz ? buildClockFace('浏览器', browserPlace, browserTz, now) : null;
  const exitClock = exitTz ? buildClockFace('网络出口', exitPlace, exitTz, now) : null;

  if (!exitClock && params.networkLoading) {
    return {
      status: 'pending',
      utcInstantIso,
      exitClock: null,
      browserClock,
      diffMinutes: null,
      dayDelta: 0,
      bridgeLabel: '核验中…',
      ariaLabel: '正在核验网络出口时钟',
      shareFirstPersonLine: '已读取当前浏览器的公开特征。',
      summary: '正在核验网络出口所在时区，完成后将对照同一 UTC 时刻的两地时钟。',
      needsAttention: false,
    };
  }

  if (!browserClock || !exitClock || browserClock.offsetMinutes === null || exitClock.offsetMinutes === null) {
    return {
      status: 'unavailable',
      utcInstantIso,
      exitClock,
      browserClock,
      diffMinutes: null,
      dayDelta: 0,
      bridgeLabel: '—',
      ariaLabel: '缺少可对照的完整两地时区',
      shareFirstPersonLine: '已读取当前浏览器的公开特征。',
      summary: !browserClock
        ? '未读取到浏览器时区，暂无法计算两地时差。'
        : '暂未获取到出口 IP 对应时区，两地时钟对照暂不可用。',
      needsAttention: false,
    };
  }

  const diffMinutes = browserClock.offsetMinutes - exitClock.offsetMinutes;
  const bParts = extractDateTimeParts(now, browserTz!);
  const eParts = extractDateTimeParts(now, exitTz!);
  let dayDelta = 0;
  if (bParts && eParts) {
    const bDayKey = Date.UTC(bParts.year, bParts.month - 1, bParts.day);
    const eDayKey = Date.UTC(eParts.year, eParts.month - 1, eParts.day);
    dayDelta = Math.round((bDayKey - eDayKey) / 86_400_000);
  }

  if (diffMinutes === 0) {
    return {
      status: 'same-zone',
      utcInstantIso,
      exitClock,
      browserClock,
      diffMinutes: 0,
      dayDelta: 0,
      bridgeLabel: '0 h',
      ariaLabel: '浏览器与网络出口处于同一时区',
      shareFirstPersonLine: '两只钟走在同一刻。',
      summary: `同一 UTC 时刻，网络出口（${exitClock.utcOffsetLabel}）与浏览器（${browserClock.utcOffsetLabel}）均为 ${browserClock.dateLabel} ${browserClock.timeLabel}，无时差。`,
      needsAttention: false,
    };
  }

  const bridgeLabel = formatSignedHourDiff(diffMinutes);
  const absHours = Math.abs(diffMinutes) / 60;
  const absHoursLabel = Number.isInteger(absHours)
    ? `${absHours} 小时`
    : `${absHours.toFixed(1).replace(/\.0$/, '')} 小时`;
  const directionText = diffMinutes > 0 ? `快 ${absHoursLabel}` : `慢 ${absHoursLabel}`;

  const status: DualClockStatus =
    dayDelta > 0 ? 'cross-day-ahead' : dayDelta < 0 ? 'cross-day-behind' : 'same-day-diff';

  // 严格遵守 Codex 状态表：只有日期不同且浏览器领先才用「我的浏览器先到了明天。」
  const shareFirstPersonLine: DualClockComparison['shareFirstPersonLine'] =
    status === 'cross-day-ahead'
      ? '我的浏览器先到了明天。'
      : '我的两只钟，走着不同的时间。';

  return {
    status,
    utcInstantIso,
    exitClock,
    browserClock,
    diffMinutes,
    dayDelta,
    bridgeLabel,
    ariaLabel: `查看浏览器比出口当地${directionText}的依据`,
    shareFirstPersonLine,
    summary: `同一刻，出口当地（${exitClock.placeLabel}）是 ${exitClock.dateLabel} ${exitClock.timeLabel}，浏览器显示 ${browserClock.dateLabel} ${browserClock.timeLabel}，浏览器比出口当地${directionText}。相差时区只说明两边采用了不同时区，出差或跨区办公时很常见。`,
    needsAttention: Math.abs(diffMinutes) > 60,
  };
}

// ============================================================================
// 主档案生成器：buildFingerprintDossier()
// ============================================================================

function resolveSafeExitLocation(ipReport: IpReport | null | undefined): {
  countryCode: string | null;
  countryName: string | null;
  citySafe: string | null;
  displayPlace: string | null;
  timezone: string | null;
} {
  const primary = ipReport?.geo?.primary;
  if (!primary) {
    return {
      countryCode: null,
      countryName: null,
      citySafe: null,
      displayPlace: null,
      timezone: null,
    };
  }
  const countryCode = normalizeCountryCode(primary.countryCode);
  const countryName = primary.countryName || (countryCode ? countryCodeToZh(countryCode) : null);
  // Codex 状态表：城市定位存在跨国冲突则降为地区或不显示城市
  const hasConflict = ipReport.geo.discrepancyLevel === 'country';
  const citySafe = !hasConflict && primary.city?.trim() ? primary.city.trim() : null;
  const displayPlace = citySafe || countryName || null;

  return {
    countryCode,
    countryName,
    citySafe,
    displayPlace,
    timezone: primary.timezone?.trim() || null,
  };
}

function buildMrzLines(params: {
  verdictCode: DossierVerdictCode;
  readableCount: number;
  totalSlots: 12;
  local: LocalFingerprintSnapshot | null;
}): { full: string; compact: string } {
  const verdictToken = VERDICT_MRZ_CODES[params.verdictCode];
  const r = String(params.readableCount).padStart(2, '0');
  const t = String(params.totalSlots).padStart(2, '0');
  const deviceToken =
    params.local?.deviceModel.category === 'mobile' || params.local?.deviceModel.category === 'tablet'
      ? 'MOBILE'
      : 'DESKTOP';
  const dpiToken = (params.local?.screen.dpr ?? 1) >= 1.5 ? 'HIDPI' : 'STDPI';
  const modeToken = params.local ? 'LIVE' : 'INIT';

  const compact = `IPQC<<${verdictToken}<<${r}<${t}<<${modeToken}`;
  const full = `${compact}<<<<${deviceToken}<${dpiToken}<BROWSER<<<<<<<<<<MASKED<<<<<<<<`;
  return { full, compact };
}

export function buildFingerprintDossier(
  local: LocalFingerprintSnapshot | null,
  scan: FingerprintScanInput = {},
): FingerprintDossier {
  const now = scan.now ?? new Date();
  const ipReport = scan.ipReport ?? null;
  const webrtc = scan.webrtc ?? null;
  const dns = scan.dns ?? null;
  const egress = scan.egress ?? null;
  const networkLoading = Boolean(scan.networkLoading && !ipReport);
  const networkReady = Boolean(ipReport);

  const exitGeo = resolveSafeExitLocation(ipReport);
  const dualClock = computeDualClockComparison({
    browserTimeZone: local?.locale.timezone ?? null,
    exitTimeZone: exitGeo.timezone,
    exitPlaceLabel: exitGeo.displayPlace,
    now,
    networkLoading,
  });

  const timezoneAlignment =
    local?.locale.timezone || exitGeo.timezone
      ? compareTimezoneAlignment(
          local?.locale.timezone ?? null,
          exitGeo.timezone,
          exitGeo.countryCode,
          now,
        )
      : null;

  const languageAlignment =
    local && local.locale.languages.length > 0
      ? compareLanguageAlignment(local.locale.languages, exitGeo.countryCode)
      : null;

  // IPv6 EUI-64 检查（检查 egress.ipv6 或主 IP 若为 IPv6）
  const observedIpv6 =
    egress?.data?.ipv6 || (ipReport?.version === 6 ? ipReport.ip : null);
  const ipv6Eui64 = inspectIpv6Eui64Mac(observedIpv6);

  // ========================================================================
  // 判定确证跨界通道 / 内部自相矛盾
  // ========================================================================
  const hasWebRtcCritical = webrtc?.status === 'critical';
  const hasDnsLeak = Boolean(dns?.data?.hasLeak === true);
  const hasInternalTamper = Boolean(
    local &&
      (local.integrity.iframeTamperDetected ||
        local.browserSignals.platformConsistency === 'mismatch' ||
        !local.locale.clockInternalConsistent ||
        local.browserSignals.webdriver ||
        local.browserSignals.headlessHints.length > 0),
  );
  const hasCrossBorderOrIntegrityAlert = hasWebRtcCritical || hasDnsLeak || hasInternalTamper;

  // ========================================================================
  // 严格白名单 5 字短判词
  // ========================================================================
  let verdictCode: DossierVerdictCode = 'standard_desktop';
  if (!local) {
    verdictCode = 'loading';
  } else if (hasCrossBorderOrIntegrityAlert) {
    verdictCode = 'cross_border_leak';
  } else if (
    dualClock.status === 'cross-day-ahead' ||
    dualClock.status === 'cross-day-behind' ||
    dualClock.status === 'same-day-diff'
  ) {
    verdictCode = 'dual_clock';
  } else if (local.entropy.isProtected) {
    verdictCode = 'privacy_shield';
  } else if (
    local.deviceModel.category === 'mobile' ||
    local.deviceModel.category === 'tablet'
  ) {
    verdictCode = 'mobile_touch';
  } else if (
    local.screen.isExtended === true ||
    (local.refreshRateHz !== null && local.refreshRateHz >= 120)
  ) {
    verdictCode = 'high_refresh_multi';
  } else if (
    local.fonts.developerFonts.some((f) => THIRD_PARTY_DEV_FONTS.has(f)) ||
    local.extensions.categories.includes('devtools')
  ) {
    verdictCode = 'dev_workstation';
  } else if (dualClock.status === 'same-zone') {
    verdictCode = 'zero_delta';
  } else {
    verdictCode = 'standard_desktop';
  }

  const verdictLabel = VERDICT_LABELS[verdictCode];
  const browserPlace = formatTimezoneCityZh(local?.locale.timezone);

  // ========================================================================
  // 主事实句（带可点击词段 proofId）
  // ========================================================================
  let storySegments: DossierStorySegment[];
  if (!local) {
    storySegments = [{ text: '正在本地读取浏览器与设备信息，不向服务器上传指纹。' }];
  } else if (hasWebRtcCritical) {
    storySegments = [
      { text: '检测到 ' },
      { text: 'WebRTC 通道', proofId: 'webrtc', emphasis: 'bad' },
      { text: ' 返回了与当前出口不同的公网地址，建议优先核对。' },
    ];
  } else if (hasDnsLeak) {
    storySegments = [
      { text: '检测到 ' },
      { text: 'DNS 解析器', proofId: 'dns', emphasis: 'warn' },
      { text: ' 所在地区与当前网络出口不同，建议展开核对。' },
    ];
  } else if (hasInternalTamper) {
    storySegments = [
      { text: '浏览器 ' },
      { text: '内部接口读数', proofId: 'integrity', emphasis: 'warn' },
      { text: ' 存在自相矛盾，点此查看具体冲突依据。' },
    ];
  } else if (
    (dualClock.status === 'cross-day-ahead' ||
      dualClock.status === 'cross-day-behind' ||
      dualClock.status === 'same-day-diff') &&
    exitGeo.displayPlace
  ) {
    storySegments = [
      { text: '网络', hideOnNarrow: true },
      { text: '出口在' },
      { text: exitGeo.displayPlace, proofId: 'ip' },
      { text: '，浏览器' },
      { text: '却', hideOnNarrow: true },
      { text: '用' },
      { text: '着', hideOnNarrow: true },
      { text: browserPlace, proofId: 'zone' },
      { text: '时间。' },
    ];
  } else if (dualClock.status === 'same-zone' && exitGeo.displayPlace) {
    storySegments = [
      { text: '网络出口在' },
      { text: exitGeo.displayPlace, proofId: 'ip' },
      { text: '，与浏览器的' },
      { text: browserPlace, proofId: 'zone' },
      { text: '时区走在同一刻。' },
    ];
  } else if (networkLoading) {
    storySegments = [
      { text: '浏览器使用' },
      { text: browserPlace, proofId: 'zone' },
      { text: '时间，正在核验' },
      { text: '网络出口与纯净度', proofId: 'ip_purity' },
      { text: '…' },
    ];
  } else {
    storySegments = [
      { text: '网页已读取你的' },
      { text: local.deviceModel.label, proofId: 'os' },
      { text: '与' },
      { text: browserPlace, proofId: 'zone' },
      { text: '时区设置，全部信息均在本机实时计算。' },
    ];
  }

  // ========================================================================
  // 6 格固定事实（含第 6 格 IPQC 独家 IP 纯净度与泄露摘要）
  // ========================================================================
  const ipPurityFact = buildIpPurityFact(ipReport, webrtc, dns, networkLoading);

  const facts: DossierFact[] = local
    ? [
        {
          id: 'os',
          label: '操作系统与机型',
          value:
            local.deviceModel.label !== '未知设备类型'
              ? local.deviceModel.label
              : local.browserSignals.osLabel,
          tone: 'neu',
          proofId: 'os',
        },
        {
          id: 'browser',
          label: '浏览器与防护',
          value: local.entropy.isProtected
            ? `${local.browserSignals.browserLabel} · 已防护`
            : local.browserSignals.browserLabel,
          tone: local.entropy.isProtected ? 'ok' : 'neu',
          proofId: 'browser',
        },
        {
          id: 'screen',
          label: '屏幕与刷新率',
          value: formatScreenFactValue(local),
          tone: 'neu',
          proofId: 'screen',
        },
        {
          id: 'gpu',
          label: '图形与处理器',
          value: formatGpuCpuFactValue(local),
          tone: local.gpu.isVirtualOrSoftware ? 'warn' : 'neu',
          proofId: 'gpu',
        },
        {
          id: 'lang',
          label: '首选语言与外观',
          value: formatLangSchemeFactValue(local),
          tone: 'neu',
          proofId: 'lang',
        },
        ipPurityFact,
      ]
    : [
        { id: 'os', label: '操作系统与机型', value: '—', tone: 'neu', proofId: 'os' },
        { id: 'browser', label: '浏览器与防护', value: '—', tone: 'neu', proofId: 'browser' },
        { id: 'screen', label: '屏幕与刷新率', value: '—', tone: 'neu', proofId: 'screen' },
        { id: 'gpu', label: '图形与处理器', value: '—', tone: 'neu', proofId: 'gpu' },
        { id: 'lang', label: '首选语言与外观', value: '—', tone: 'neu', proofId: 'lang' },
        ipPurityFact,
      ];

  // ========================================================================
  // 全量探针证据列表（6 组，其中 12 项计入书脊主刻度分母）
  // ========================================================================
  const evidence = buildEvidenceItems({
    local,
    ipReport,
    webrtc,
    dns,
    egress,
    networkLoading,
    exitGeo,
    dualClock,
    languageAlignment,
    ipv6Eui64,
  });

  const meterItems = evidence.filter((item) => item.countsTowardMeter);
  const totalSlots: 12 = 12;
  const readableCount = Math.min(
    totalSlots,
    meterItems.filter((item) => !item.isMissing && item.value !== '—' && item.value !== '核验中…' && item.value !== '暂未获取')
      .length,
  );

  const alertItems = evidence.filter((item) => item.needsAttention);
  const missingItems = evidence.filter((item) => item.isMissing);
  const alertCount = alertItems.length;
  const missingCount = missingItems.length;

  // 仅看需留意视图的标题与聚焦句
  let alertHeadline: string;
  let alertSegments: DossierStorySegment[];
  if (!local) {
    alertHeadline = '档案读取中';
    alertSegments = [{ text: '正在读取浏览器信息…' }];
  } else if (alertCount > 0) {
    const primaryAlert = alertItems[0];
    alertHeadline = `有 ${alertCount} 处差异值得留意`;
    alertSegments =
      primaryAlert.id === 'offset' && dualClock.diffMinutes !== null
        ? [
            { text: '浏览器和网络出口的当地时间，相差 ' },
            {
              text: `${Math.abs(dualClock.diffMinutes) / 60} 小时`.replace(/\.0 小时/, ' 小时'),
              proofId: 'offset',
              emphasis: 'warn',
            },
            { text: '。' },
          ]
        : [
            { text: '首要留意项为 ' },
            {
              text: primaryAlert.label,
              proofId: primaryAlert.id,
              emphasis: primaryAlert.state === 'bad' ? 'bad' : 'warn',
            },
            { text: `：${primaryAlert.value}。` },
          ];
  } else if (networkReady) {
    alertHeadline = '未发现需要复核的差异';
    alertSegments = [{ text: '本轮未发现需要复核的差异。' }];
  } else {
    alertHeadline = '还缺少可对照的数据';
    alertSegments = [{ text: '网络出口或通道探测尚未完成，暂无法完成全部对照。' }];
  }

  const mrz = buildMrzLines({
    verdictCode,
    readableCount,
    totalSlots,
    local,
  });

  const narrative = buildNarrativeParagraphs({
    local,
    ipReport,
    webrtc,
    dns,
    networkLoading,
    exitGeo,
    dualClock,
    ipv6Eui64,
    hasWebRtcCritical,
    hasDnsLeak,
    hasInternalTamper,
  });

  const personaTags = buildPersonaTags({
    local,
    dualClock,
    hasWebRtcCritical,
    hasDnsLeak,
    hasInternalTamper,
  });

  const controllability = buildControllabilityItems({
    local,
    ipReport,
    webrtc,
    dns,
    ipv6Eui64,
    hasWebRtcCritical,
    hasDnsLeak,
    hasInternalTamper,
  });

  const headlinePortrait = buildHeadlinePortrait({
    local,
    verdictCode,
    dualClock,
    ipReport,
  });

  const honestyFootnote =
    '至于你的姓名、年龄或真实身份，网站无法从浏览器接口直接读出；但高辨识度特征叠加固定出口，足以在清空 Cookie 后跨会话串联同一台设备。';

  return {
    ready: Boolean(local),
    networkReady,
    networkLoading,
    verdictCode,
    verdictLabel,
    headlinePortrait,
    storySegments,
    narrative,
    personaTags,
    controllability,
    honestyFootnote,
    alertHeadline,
    alertSegments,
    dualClock,
    facts,
    evidence,
    readableCount,
    totalSlots,
    alertCount,
    missingCount,
    entropy: local?.entropy ?? null,
    ipv6Eui64,
    timezoneAlignment,
    languageAlignment,
    mrzLine: mrz.full,
    mrzCompactLine: mrz.compact,
    meta: {
      exitCountryCode: exitGeo.countryCode,
      exitCountryName: exitGeo.countryName,
      exitCitySafe: exitGeo.citySafe,
      ipMasked: ipReport?.ip ? maskIpAddress(ipReport.ip) : null,
      ipScore: ipReport?.score.value ?? null,
      ipGrade: ipReport?.score.grade ?? 'none',
      ipGradeLabel: ipReport?.score.label ?? null,
      ipTypeLabel: ipReport?.ipTypeLabel ?? null,
      localSnapshot: local,
    },
  };
}

// ============================================================================
// 内部格式化与证据组装辅助
// ============================================================================

function formatScreenFactValue(local: LocalFingerprintSnapshot): string {
  const { physicalWidth, physicalHeight, cssWidth, cssHeight, dpr, isExtended } = local.screen;
  const dims =
    physicalWidth > 0 && physicalHeight > 0
      ? `${physicalWidth}×${physicalHeight}`
      : `${cssWidth}×${cssHeight}`;
  const parts = [dims];
  if (local.refreshRateHz) parts.push(`${local.refreshRateHz}Hz`);
  else if (dpr > 1) parts.push(`${dpr}×`);
  if (isExtended === true) parts.push('多屏');
  return parts.join(' · ');
}

function formatGpuCpuFactValue(local: LocalFingerprintSnapshot): string {
  const gpuText = local.gpu.cleanName || '通用渲染器';
  const cpuText = local.browserSignals.hardwareConcurrency
    ? `${local.browserSignals.hardwareConcurrency} 线程`
    : null;
  const shortGpu = gpuText.length > 22 ? `${gpuText.slice(0, 21)}…` : gpuText;
  return cpuText ? `${shortGpu} · ${cpuText}` : shortGpu;
}

function formatLangSchemeFactValue(local: LocalFingerprintSnapshot): string {
  const primaryLang = local.locale.languages[0] || local.locale.intlLocale || '未读取';
  const langLabel =
    primaryLang.toLowerCase().startsWith('zh-cn') || primaryLang.toLowerCase() === 'zh-hans'
      ? '简体中文'
      : primaryLang.toLowerCase().startsWith('zh-tw') || primaryLang.toLowerCase().startsWith('zh-hk')
        ? '繁体中文'
        : primaryLang;
  const schemeLabel =
    local.display.colorScheme === 'dark'
      ? '深色'
      : local.display.colorScheme === 'light'
        ? '浅色'
        : '跟随系统';
  return `${langLabel} · ${schemeLabel}`;
}

function buildIpPurityFact(
  ipReport: IpReport | null,
  webrtc: ProbeResult<WebRtcReport> | null,
  dns: ProbeResult<DnsLeakReport> | null,
  networkLoading: boolean,
): DossierFact {
  if (!ipReport && networkLoading) {
    return {
      id: 'ip_purity',
      label: 'IP 纯净度与泄露',
      value: '核验中…',
      tone: 'neu',
      proofId: 'ip_purity',
    };
  }
  if (!ipReport) {
    return {
      id: 'ip_purity',
      label: 'IP 纯净度与泄露',
      value: '暂未获取',
      tone: 'neu',
      proofId: 'ip_purity',
    };
  }

  const scoreVal = ipReport.score.value;
  const scorePart =
    scoreVal !== null ? `${scoreVal} 分 ${ipReport.score.label}` : ipReport.score.label;

  let leakPart = '0 跨界泄露';
  let tone: DossierTone =
    scoreVal === null
      ? 'neu'
      : scoreVal >= 80
        ? 'ok'
        : scoreVal >= 65
          ? 'neu'
          : scoreVal >= 50
            ? 'warn'
            : 'bad';

  if (webrtc?.status === 'critical') {
    leakPart = 'WebRTC 跨界';
    tone = 'bad';
  } else if (dns?.data?.hasLeak === true) {
    leakPart = 'DNS 跨区';
    tone = tone === 'bad' ? 'bad' : 'warn';
  } else if (!webrtc && !dns) {
    leakPart = '通道核验中';
  }

  return {
    id: 'ip_purity',
    label: 'IP 纯净度与泄露',
    value: `${scorePart} · ${leakPart}`,
    tone,
    proofId: 'ip_purity',
  };
}

function buildEvidenceItems(ctx: {
  local: LocalFingerprintSnapshot | null;
  ipReport: IpReport | null;
  webrtc: ProbeResult<WebRtcReport> | null;
  dns: ProbeResult<DnsLeakReport> | null;
  egress: ProbeResult<EgressReport> | null;
  networkLoading: boolean;
  exitGeo: ReturnType<typeof resolveSafeExitLocation>;
  dualClock: DualClockComparison;
  languageAlignment: LanguageAlignmentResult | null;
  ipv6Eui64: Ipv6Eui64CheckResult;
}): DossierEvidenceItem[] {
  const { local, ipReport, webrtc, dns, egress, networkLoading, exitGeo, dualClock, languageAlignment, ipv6Eui64 } =
    ctx;
  const items: DossierEvidenceItem[] = [];

  const push = (item: Omit<DossierEvidenceItem, 'groupLabel'>) => {
    items.push({ ...item, groupLabel: GROUP_LABELS[item.group] });
  };

  // --- Group 1: clock ---
  push({
    id: 'offset',
    group: 'clock',
    label: '两地时钟对照',
    value:
      dualClock.status === 'pending'
        ? '核验中…'
        : dualClock.status === 'unavailable'
          ? '缺少完整时区对照'
          : dualClock.status === 'same-zone'
            ? '两地无时差（0 h）'
            : `浏览器与出口相差 ${dualClock.bridgeLabel}`,
    source: `IP Geo × Intl · ${dualClock.utcInstantIso.slice(0, 16).replace('T', ' ')} UTC`,
    detail: dualClock.summary,
    boundaryNote: '时区差异仅反映两端配置不同，不等于地址泄露，也无法单独推导国籍。',
    state: dualClock.needsAttention
      ? 'warn'
      : dualClock.status === 'same-zone'
        ? 'ok'
        : 'neu',
    stateLabel: dualClock.needsAttention
      ? '需留意'
      : dualClock.status === 'same-zone'
        ? '一致'
        : dualClock.status === 'pending'
          ? '核验中'
          : '对照',
    needsAttention: dualClock.needsAttention,
    isMissing: false,
    countsTowardMeter: false,
  });

  // Meter #1: zone
  const tzValue = local?.locale.timezone
    ? `${local.locale.timezone}${local.locale.intlOffsetMinutes !== null ? ` · ${formatUtcOffsetFromJsOffset(local.locale.intlOffsetMinutes)}` : ''}`
    : '—';
  push({
    id: 'zone',
    group: 'clock',
    label: '浏览器时区',
    value: tzValue,
    source: 'Intl.DateTimeFormat · Date.getTimezoneOffset',
    detail: local
      ? local.locale.clockInternalConsistent
        ? `浏览器按 ${local.locale.timezone ?? '默认'} 时区展示时间，Date 偏移与 Intl 时区内部一致。`
        : '检测到 Date.getTimezoneOffset 与 Intl.DateTimeFormat 时区偏移不一致，可能存在时区改写扩展。'
      : '正在读取浏览器时区。',
    boundaryNote: '同一时区覆盖多个城市，且可由使用者自行设定。',
    state: local && !local.locale.clockInternalConsistent ? 'warn' : 'neu',
    stateLabel: local && !local.locale.clockInternalConsistent ? '需留意' : '可读',
    needsAttention: Boolean(local && !local.locale.clockInternalConsistent),
    isMissing: false,
    countsTowardMeter: true,
  });

  push({
    id: 'time_habits',
    group: 'clock',
    label: '当地时段与历法习惯',
    value: local
      ? `${local.locale.localPeriodLabel} · ${local.locale.hourCycle === '12h' ? '12 小时制' : local.locale.hourCycle === '24h' ? '24 小时制' : '默认制式'} · 周起${local.locale.weekStartDay}`
      : '—',
    source: 'Intl.DateTimeFormat · Intl.Locale.getWeekInfo',
    detail: local
      ? `浏览器当地时间约为 ${local.locale.localTimeShort}（${local.locale.localPeriodLabel}），一周起始日为${local.locale.weekStartDay}。`
      : '正在读取历法偏好。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
  });

  // --- Group 2: device ---
  // Meter #2: os
  push({
    id: 'os',
    group: 'device',
    label: '操作系统与机型推测',
    value: local ? `${local.browserSignals.osLabel} · ${local.deviceModel.label}` : '—',
    source: 'NavigatorUAData · screen · WebGL',
    detail: local
      ? `${local.deviceModel.basis}。仅凭浏览器公开字段无法读取设备序列号或精确配置单。`
      : '正在读取操作系统与设备形态。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // Meter #3: screen
  push({
    id: 'screen',
    group: 'device',
    label: '屏幕、缩放与刷新率',
    value: local
      ? [
          `${local.screen.physicalWidth} × ${local.screen.physicalHeight}`,
          local.screen.panelLabel,
          `${local.screen.dpr}×`,
          local.refreshRateHz ? `${local.refreshRateHz} Hz` : null,
          local.screen.isExtended === true ? '多屏' : local.screen.isExtended === false ? '单屏' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'screen.width/height · devicePixelRatio · rAF · screen.isExtended',
    detail: local
      ? `CSS 逻辑分辨率为 ${local.screen.cssWidth} × ${local.screen.cssHeight}（任务栏/Dock 占用约 ${local.screen.taskbarHeight}px），色深 ${local.screen.colorDepth} 位。${
          local.refreshRateSource === 'skipped-reduced-motion'
            ? '检测到系统开启「减少动态效果」，已跳过 rAF 刷新率采样。'
            : local.refreshRateHz
              ? `rAF 采样帧率吸附至 ${local.refreshRateHz} Hz。`
              : '当前页未完成刷新率采样。'
        }`
      : '正在读取屏幕与显示参数。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // Meter #4: gpu
  push({
    id: 'gpu',
    group: 'device',
    label: '图形渲染器与处理器',
    value: local
      ? [
          local.gpu.cleanName ?? '未暴露具体显卡',
          local.browserSignals.hardwareConcurrency ? `${local.browserSignals.hardwareConcurrency} 线程` : null,
          local.browserSignals.deviceMemory ? `${local.browserSignals.deviceMemory} GB 内存档` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'WebGL · WebGPU · hardwareConcurrency · deviceMemory',
    detail: local
      ? `${local.gpu.usageLabel}${local.gpu.secondaryCleanName ? `（高性能上下文另见：${local.gpu.secondaryCleanName}）` : ''}。${
          local.gpu.isVirtualOrSoftware && local.gpu.virtualReason
            ? `${local.gpu.virtualReason}。`
            : '显卡与线程数属于硬件固有特征，不建议用第三方插件强行伪造，以免留下引擎破绽。'
        }`
      : '正在读取显卡与处理器信息。',
    state: local?.gpu.isVirtualOrSoftware ? 'warn' : 'neu',
    stateLabel: local?.gpu.isVirtualOrSoftware ? '需留意' : '可读',
    needsAttention: Boolean(local?.gpu.isVirtualOrSoftware),
    isMissing: false,
    countsTowardMeter: true,
  });

  push({
    id: 'battery',
    group: 'device',
    label: '电池与电源状态',
    value: local ? local.battery.summary : '—',
    source: 'navigator.getBattery()',
    detail: local
      ? local.battery.status === 'supported'
        ? '当前浏览器允许网页读取充放电与电量百分比，插拔电源时会实时同步变化。'
        : 'Safari、Firefox 等浏览器已主动屏蔽 Battery Status API，避免网站利用电量做短期追踪，属于隐私加分项。'
      : '正在检查电池接口。',
    state: local && local.battery.status !== 'supported' ? 'ok' : 'neu',
    stateLabel: local && local.battery.status !== 'supported' ? '隐私加分' : '实时',
    needsAttention: false,
    isMissing: false,
    isLive: local?.battery.status === 'supported',
  });

  push({
    id: 'input_hw',
    group: 'device',
    label: '输入方式、解码与外设',
    value: local
      ? [
          local.input.primaryPointer === 'coarse' ? '触屏优先' : '指针/键鼠',
          local.input.maxTouchPoints > 0 ? `${local.input.maxTouchPoints} 点触控` : '0 触控点',
          local.capabilities.av1HwDecode === true ? 'AV1 硬解' : null,
          local.capabilities.hevcHwDecode === true ? 'HEVC 硬解' : null,
          local.capabilities.passkeyAvailable === true ? '支持 Passkey' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'matchMedia(pointer) · mediaCapabilities · enumerateDevices · WebAuthn',
    detail: local
      ? `滚动条实测宽 ${local.input.scrollbarWidthPx ?? '未知'}px；枚举到音视频通道（不含权限弹窗）：摄像头 ${local.capabilities.cameras ?? '未读'}、麦克风 ${local.capabilities.microphones ?? '未读'}、扬声器 ${local.capabilities.speakers ?? '未读'}${
          local.capabilities.storageQuotaGb !== null ? `；浏览器可用存储配额约 ${local.capabilities.storageQuotaGb} GB。` : '。'
        }`
      : '正在读取外设与解码能力。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
  });

  // --- Group 3: browser ---
  // Meter #5: browser
  push({
    id: 'browser',
    group: 'browser',
    label: '浏览器内核与现代特性',
    value: local
      ? `${local.browserSignals.browserLabel} · ${local.integrity.jsEngine}（ES ${local.integrity.jsFeatureScore}/${local.integrity.jsFeatureTotal} · CSS ${local.integrity.cssFeatureScore}/${local.integrity.cssFeatureTotal}）`
      : '—',
    source: 'NavigatorUAData · JS/CSS Feature Detection',
    detail: local
      ? `通过真实引擎特征与现代 JS/CSS 特性支持度评估浏览器内核（无需维护易过期的固定版本号对照表）。Cookie 状态：${local.browserSignals.cookieEnabled ? '已启用' : '已禁用'}。`
      : '正在读取浏览器内核信息。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // Meter #6: lang
  push({
    id: 'lang',
    group: 'browser',
    label: '首选语言与区域习惯',
    value: local
      ? local.locale.languages.length > 0
        ? local.locale.languages.slice(0, 3).join(' · ')
        : local.locale.intlLocale || '未读取'
      : '—',
    source: 'navigator.languages · Intl.DateTimeFormat',
    detail:
      languageAlignment?.summary ??
      '这是浏览器界面语言偏好，跨区办公或多语用户保留中文界面完全正常，无需刻意修改。',
    boundaryNote: '界面语言属于日常偏好，不能据此推断国籍或常住地。',
    state: languageAlignment?.status === 'aligned' ? 'ok' : 'neu',
    stateLabel: languageAlignment?.status === 'aligned' ? '一致' : '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
  });

  // Meter #7: window (live)
  push({
    id: 'window',
    group: 'browser',
    label: '窗口尺寸',
    value: local ? `${local.screen.innerWidth} × ${local.screen.innerHeight}` : '—',
    source: 'window.innerWidth × innerHeight',
    detail: '当前浏览器视口可用的 CSS 像素尺寸。拖拽缩放浏览器窗口时网页可实时感知变化。',
    state: 'live',
    stateLabel: '实时',
    needsAttention: false,
    isMissing: false,
    isLive: true,
    countsTowardMeter: true,
  });

  // Meter #8: scheme (live)
  push({
    id: 'scheme',
    group: 'browser',
    label: '系统外观与色域',
    value: local
      ? [
          local.display.colorScheme === 'dark' ? '深色' : local.display.colorScheme === 'light' ? '浅色' : '默认',
          local.display.colorGamut !== 'unknown' ? local.display.colorGamut.toUpperCase() : null,
          local.display.hdr ? 'HDR' : null,
          local.display.reducedMotion ? '减少动效' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '—',
    source: 'prefers-color-scheme · color-gamut · dynamic-range',
    detail: local
      ? `网页可直接查询系统级深浅色偏好（独立于本页手动切换的主题）。默认字号实测 ${local.display.defaultFontSizePx ?? 16}px。`
      : '正在读取显示偏好。',
    state: 'live',
    stateLabel: '实时',
    needsAttention: false,
    isMissing: false,
    isLive: true,
    countsTowardMeter: true,
  });

  push({
    id: 'adblock_ext',
    group: 'browser',
    label: '广告拦截与可见扩展',
    value: local
      ? [
          local.adblockDetected === true
            ? '已检出广告拦截（纯本地诱饵）'
            : local.adblockDetected === false
              ? '未检出 DOM 广告拦截'
              : '未检测',
          local.extensions.detectedNames.length > 0
            ? `可见扩展：${local.extensions.detectedNames.join(' / ')}`
            : '未见页面全局扩展注入',
        ].join(' · ')
      : '—',
    source: '纯本地 DOM 诱饵（0 外部请求）· Window/DOM 公开标记',
    detail:
      '本项仅在本地插入隐藏样式诱饵并检查已注入当前页面的公开标记，绝不向第三方广告域名或 chrome-extension:// 发起请求。',
    state: local?.adblockDetected === true ? 'ok' : 'neu',
    stateLabel: local?.adblockDetected === true ? '已拦截' : '可读',
    needsAttention: false,
    isMissing: false,
  });

  const integrityNeedsAttention = Boolean(
    local &&
      (local.integrity.iframeTamperDetected ||
        local.browserSignals.platformConsistency === 'mismatch' ||
        local.browserSignals.webdriver ||
        local.browserSignals.headlessHints.length > 0),
  );
  push({
    id: 'integrity',
    group: 'browser',
    label: '环境自洽与防篡改检查',
    value: !local
      ? '—'
      : integrityNeedsAttention
        ? [
            local.integrity.iframeTamperDetected ? '检出原型链改写' : null,
            local.browserSignals.platformConsistency === 'mismatch' ? 'UA 与平台不一致' : null,
            local.browserSignals.webdriver ? 'webdriver=true' : null,
            local.browserSignals.headlessHints.length > 0
              ? `自动化特征（${local.browserSignals.headlessHints.join('/')}）`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : '0 处内部篡改或自动化痕迹',
    source: 'iframe 原生原型比对 · UA/Platform 一致性 · webdriver',
    detail: !local
      ? '正在检查浏览器自洽性。'
      : integrityNeedsAttention
        ? [
            ...local.integrity.tamperNotes,
            local.browserSignals.platformMismatchDetail,
          ]
            .filter(Boolean)
            .join('；') || '检测到浏览器暴露接口存在不一致或自动化标记，建议检查是否开启了伪装扩展或自动化工具。'
        : '主线程与干净 iframe 原生方法、UA 与平台标识、自动化标记均未发现矛盾。',
    state: integrityNeedsAttention ? 'warn' : 'ok',
    stateLabel: integrityNeedsAttention ? '需留意' : '一致',
    needsAttention: integrityNeedsAttention,
    isMissing: false,
  });

  // --- Group 4: fingerprint ---
  push({
    id: 'entropy',
    group: 'fingerprint',
    label: '纯本地估算信息熵与防护盾牌',
    value: local
      ? `~${local.entropy.entropyBits.toFixed(1)} bits · ${local.entropy.protectionLabel}`
      : '—',
    source: '纯本地公开先验模型（0 指纹上传）',
    detail: local
      ? `${local.entropy.rarityLabel}。主要贡献项：${
          local.entropy.topContributors.map((c) => `${c.label}（+${c.bits} bits）`).join('、') || '无显著高熵项'
        }。本数值基于公开浏览器分布先验纯本地估算，不依赖任何后端人群库。`
      : '正在本地估算信息熵。',
    boundaryNote: '高熵仅说明设备组合较易区分，不代表账号存在风险；Brave/Firefox RFP/Safari 防护项已按 0 bits 降权。',
    state: local?.entropy.isProtected ? 'ok' : 'neu',
    stateLabel: local?.entropy.isProtected ? '已防护' : '本地估算',
    needsAttention: false,
    isMissing: false,
  });

  push({
    id: 'fpid_hwid',
    group: 'fingerprint',
    label: '综合指纹短码与硬件特征码',
    value: local ? `${local.fpid} · 硬件 ${local.hwid}` : '—',
    source: '本地 SHA-256（Canvas · WebGL · Audio · 硬件特征）',
    detail: local
      ? `Canvas 两次渲染${local.browserSignals.canvasConsistent === false ? '存在随机化噪声（防护生效）' : local.browserSignals.canvasConsistent === true ? '完全一致' : '未读取'}；离线音频渲染${
          local.browserSignals.audioConsistent === false
            ? '存在随机化噪声（防护生效）'
            : local.browserSignals.audioConsistent === true
              ? '完全一致'
              : '未读取'
        }。两枚短码完全在本机计算，绝不写入分享图或发送到服务器。`
      : '正在本地计算指纹短码。',
    state: local?.entropy.isProtected ? 'ok' : 'neu',
    stateLabel: '纯本地',
    needsAttention: false,
    isMissing: false,
  });

  // Meter #9: fonts
  const hasDevFonts = Boolean(
    local?.fonts.developerFonts.some((f) => THIRD_PARTY_DEV_FONTS.has(f)),
  );
  push({
    id: 'fonts',
    group: 'fingerprint',
    label: '常见字体测宽与软件线索',
    value: local
      ? local.fonts.supported
        ? `命中 ${local.fonts.detected.length} / ${local.fonts.probedCount} 款${
            local.fonts.clues.length > 0 ? ` · ${local.fonts.clues[0]}` : ''
          }`
        : '浏览器已限制 Canvas 字体测宽'
      : '—',
    source: 'Canvas measureText 基线比对（未请求 Local Font Access 授权）',
    detail: local
      ? local.fonts.detected.length > 0
        ? `已匹配字体样例：${local.fonts.detected.slice(0, 10).join('、')}${local.fonts.detected.length > 10 ? ' 等' : ''}。未弹窗申请系统全量字体列表权限。`
        : '未从候选清单中测出明显宽度差异，或浏览器已限制字体指纹。'
      : '正在比对常见字体基线。',
    state: 'neu',
    stateLabel: '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
    cta: hasDevFonts
      ? { label: '排查 Claude / 终端多域名出口一致性 →', href: '/claude' }
      : null,
  });

  push({
    id: 'storage_traces',
    group: 'fingerprint',
    label: '本地 4 处存储留痕通道',
    value: local ? local.storageTraces.summary : '—',
    source: 'localStorage · IndexedDB · CacheStorage · window.name',
    detail:
      '现代浏览器提供多种独立本地存储通道，只清空 Cookie 或单一存储后，网站仍可能从其余通道恢复随机标记。可在下方手动触发本地留痕自测或一键彻底抹除。',
    state: 'neu',
    stateLabel: local && local.storageTraces.presentCount > 0 ? `已留痕 ${local.storageTraces.presentCount}` : '可控',
    needsAttention: false,
    isMissing: false,
  });

  // --- Group 5: network ---
  // Meter #10: ip
  const geoSourceCount = ipReport?.geo.sourceCount ?? ipReport?.geo.sources.length ?? 0;
  const geoConsistent = Boolean(ipReport && geoSourceCount >= 2 && !ipReport.geo.hasDiscrepancy);
  push({
    id: 'ip',
    group: 'network',
    label: '出口定位',
    value: !ipReport
      ? networkLoading
        ? '核验中…'
        : '暂未获取'
      : [exitGeo.countryName, exitGeo.citySafe].filter(Boolean).join(' · ') || '未知地区',
    source: ipReport
      ? `IP Geo · ${geoSourceCount || 1} 源${ipReport.geo.discrepancyLevel === 'country' ? '（存在跨国分歧）' : ''}`
      : 'IP Geo',
    detail: ipReport
      ? ipReport.geo.discrepancyLevel === 'country'
        ? '多份地理库对出口国家存在分歧，卡片已自动降级为地区级展示。出口定位仅代表网络接入位置，不能确定个人真实位置。'
        : `网络出口 IP（${maskIpAddress(ipReport.ip)}）定位至 ${[exitGeo.countryName, exitGeo.citySafe].filter(Boolean).join(' · ') || '未知地区'}，所属机构 ${ipReport.asn.org ?? '未知'}。`
      : networkLoading
        ? '正在通过 IPQC 只读接口核验当前网络出口位置…'
        : '暂未获取到出口定位数据，可稍后重新检测。',
    state: geoConsistent ? 'ok' : ipReport?.geo.discrepancyLevel === 'country' ? 'warn' : 'neu',
    stateLabel: !ipReport
      ? networkLoading
        ? '核验中'
        : '未获取'
      : geoConsistent
        ? '一致'
        : ipReport.geo.discrepancyLevel === 'country'
          ? '有分歧'
          : '可读',
    needsAttention: false,
    isMissing: false,
    countsTowardMeter: true,
    cta: { label: '查看首页 15+ 源透明 IP 纯净度账单 →', href: '/' },
  });

  const isNonResidential = Boolean(
    ipReport && (ipReport.ipType === 'datacenter' || ipReport.ipType === 'isp_unverified'),
  );
  const ipLowPurity = Boolean(ipReport && ipReport.score.value !== null && ipReport.score.value < 50);
  push({
    id: 'ip_purity',
    group: 'network',
    label: 'IP 纯净度与网络角色',
    value: !ipReport
      ? networkLoading
        ? '核验中…'
        : '暂未获取'
      : `${ipReport.score.value !== null ? `${ipReport.score.value} / 100（${ipReport.score.label}）` : ipReport.score.label} · ${ipReport.ipTypeLabel}`,
    source: 'IPQC 15+ 源透明纯净度引擎',
    detail: ipReport
      ? `登记与定位：${ipReport.nativeCheck.label}；同 /24 邻居：${sanitizeIpsInText(ipReport.neighbor.summary, { primaryIp: ipReport.ip, maskPrimaryIp: true, maskSecondaryIps: true })}。`
      : networkLoading
        ? '正在并行评估黑名单、同网段邻居与 RIR 归属…'
        : '暂未获取到 IP 纯净度报告。',
    state: !ipReport ? 'neu' : ipLowPurity ? 'bad' : ipReport.score.value !== null && ipReport.score.value >= 80 ? 'ok' : 'neu',
    stateLabel: !ipReport ? (networkLoading ? '核验中' : '未获取') : ipLowPurity ? '需留意' : ipReport.score.label,
    needsAttention: ipLowPurity,
    isMissing: false,
    cta: isNonResidential
      ? { label: '四关核验是否真住宅宽带 →', href: '/residential-ip-check' }
      : { label: '打开首页完整 IP 质检报告 →', href: '/' },
  });

  const webrtcNeedsAttention = webrtc?.status === 'critical';
  push({
    id: 'webrtc',
    group: 'network',
    label: 'WebRTC 地址对比',
    value: !webrtc
      ? networkLoading
        ? '核验中…'
        : '未执行或暂不可用'
      : sanitizeIpsInText(webrtc.conclusion, {
          primaryIp: ipReport?.ip ?? null,
          maskPrimaryIp: true,
          maskSecondaryIps: true,
        }),
    source: webrtc?.source || 'WebRTC STUN（国内外 5 组）',
    detail: webrtc
      ? sanitizeIpsInText(webrtc.evidence, {
          primaryIp: ipReport?.ip ?? null,
          maskPrimaryIp: true,
          maskSecondaryIps: true,
        })
      : '通过国内外多组 STUN 对照 WebRTC 是否在同协议族内返回与 HTTP 出口不同的公网地址。',
    boundaryNote: webrtcNeedsAttention
      ? buildWebRtcBrowserGuide(local?.browserFamily ?? 'unknown')
      : '正常国内分流或 mDNS 保护地址不会标红。',
    state: !webrtc
      ? 'neu'
      : webrtc.status === 'critical'
        ? 'bad'
        : webrtc.status === 'ok'
          ? 'ok'
          : 'neu',
    stateLabel: !webrtc
      ? networkLoading
        ? '核验中'
        : '未获取'
      : webrtc.status === 'critical'
        ? '需留意'
        : webrtc.status === 'ok'
          ? '正常'
          : '参考',
    needsAttention: webrtcNeedsAttention,
    isMissing: false,
    cta: { label: '前往 WebRTC 5 组 STUN 专项检测 →', href: '/webrtc-leak-test' },
  });

  const dnsNeedsAttention = Boolean(dns?.data?.hasLeak === true);
  push({
    id: 'dns',
    group: 'network',
    label: 'DNS 解析服务商',
    value: !dns
      ? networkLoading
        ? '核验中…'
        : '未执行或暂不可用'
      : sanitizeIpsInText(dns.conclusion, {
          primaryIp: ipReport?.ip ?? null,
          maskPrimaryIp: true,
          maskSecondaryIps: true,
        }),
    source: dns?.source || 'IPQC 权威 DNS 观测',
    detail: dns
      ? sanitizeIpsInText(dns.evidence, {
          primaryIp: ipReport?.ip ?? null,
          maskPrimaryIp: true,
          maskSecondaryIps: true,
        })
      : '检测递归 DNS 出口所在地区与服务商，并自动豁免常见全球 Anycast 公共 DNS。',
    boundaryNote: dnsNeedsAttention
      ? buildDnsBrowserGuide(local?.browserFamily ?? 'unknown', local?.osFamily ?? 'unknown')
      : undefined,
    state: !dns
      ? 'neu'
      : dnsNeedsAttention
        ? 'warn'
        : dns.status === 'ok'
          ? 'ok'
          : 'neu',
    stateLabel: !dns
      ? networkLoading
        ? '核验中'
        : '未获取'
      : dnsNeedsAttention
        ? '需留意'
        : dns.status === 'ok'
          ? '一致'
          : '参考',
    needsAttention: dnsNeedsAttention,
    isMissing: false,
    cta: { label: '前往自建权威 DNS 泄露专项测试 →', href: '/dns-leak-test' },
  });

  push({
    id: 'egress_v6',
    group: 'network',
    label: '多站分流与 IPv6 网卡位',
    value: !egress?.data
      ? ipv6Eui64.checked
        ? ipv6Eui64.hasEui64Mac
          ? '检出 IPv6 EUI-64 网卡位'
          : 'IPv6 未见 EUI-64 网卡位'
        : networkLoading
          ? '核验中…'
          : '未获取到双栈明细'
      : [
          egress.data.splitRoutingDetected ? '存在多站分流（中性观察）' : '已测站点出口一致',
          ipv6Eui64.checked
            ? ipv6Eui64.hasEui64Mac
              ? 'IPv6 含 EUI-64 位'
              : 'IPv6 隐私地址正常'
            : '未见公网 IPv6',
        ].join(' · '),
    source: '多站出口对比 · RFC 4291 EUI-64 位检查',
    detail: `${
      egress?.data
        ? `${sanitizeIpsInText(egress.data.summary, {
            primaryIp: ipReport?.ip ?? null,
            maskPrimaryIp: true,
            maskSecondaryIps: true,
          })} `
        : ''
    }${ipv6Eui64.summary}`,
    boundaryNote: '正常国内外分流本身不代表风险，也不会标红。',
    state: ipv6Eui64.hasEui64Mac ? 'warn' : 'neu',
    stateLabel: ipv6Eui64.hasEui64Mac ? '需留意' : '可读',
    needsAttention: ipv6Eui64.hasEui64Mac,
    isMissing: false,
    cta: { label: '查看多平台出口与 AI 连通性排查 →', href: '/claude' },
  });

  // --- Group 6: missing（2 项计入 12 格分母 + 1 项身份边界说明） ---
  // Meter #11: missing_geo
  push({
    id: 'missing_geo',
    group: 'missing',
    label: '精确位置（GPS / 经纬度）',
    value: '未请求权限',
    source: 'Geolocation API',
    detail: `本次没有发起定位弹窗请求，无法从这项接口取得经纬度（当前权限状态：${
      local?.browserSignals.geolocationPermission ?? 'unsupported'
    }）。上方出口城市仅来自网络出口定位。`,
    boundaryNote: '未请求不代表其他网站无法请求，授权前请留意浏览器弹窗。',
    state: 'missing',
    stateLabel: '未读到',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: true,
  });

  // Meter #12: missing_av
  push({
    id: 'missing_av',
    group: 'missing',
    label: '摄像头与麦克风采集',
    value: '未请求权限',
    source: 'MediaDevices.getUserMedia()',
    detail:
      '本页未向浏览器申请摄像头画面或麦克风录音权限，也无法读取具体外设型号名称。',
    boundaryNote: '现代浏览器仅在用户明确点击允许后才会向网页开放音视频流。',
    state: 'missing',
    stateLabel: '未读到',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: true,
  });

  push({
    id: 'missing_identity',
    group: 'missing',
    label: '真实姓名、年龄与账号身份',
    value: '浏览器不提供',
    source: 'Web 平台隐私边界',
    detail:
      '标准网页接口无法直接获知你的真实姓名、年龄、手机号或登录账号；跨站广告与风控系统通常依靠 Cookie、登录态或高辨识度硬件指纹间接串联历史行为。',
    state: 'missing',
    stateLabel: '未读到',
    needsAttention: false,
    isMissing: true,
    countsTowardMeter: false,
  });

  return items;
}

// ============================================================================
// 生活化第二人称大白话侧写引擎（三幕式段落 + 人设标签 + 三层理性核对清单）
// ============================================================================

function formatScreenNarrativePhrase(local: LocalFingerprintSnapshot): string {
  const parts: string[] = [];
  if (local.screen.panelLabel) {
    parts.push(local.screen.panelLabel);
  } else if (local.screen.physicalWidth > 0 && local.screen.physicalHeight > 0) {
    parts.push(`${local.screen.physicalWidth}×${local.screen.physicalHeight}`);
  }
  if (local.display.colorGamut === 'p3') parts.push('P3 广色域');
  else if (local.display.colorGamut === 'rec2020') parts.push('Rec.2020 广色域');
  if (local.display.hdr) parts.push('HDR');
  if (local.refreshRateHz) parts.push(`${local.refreshRateHz}Hz`);
  if (parts.length === 0) {
    return `${local.screen.cssWidth}×${local.screen.cssHeight} 屏幕`;
  }
  return `${parts.join(' · ')} 屏幕`;
}

function buildNarrativeParagraphs(ctx: {
  local: LocalFingerprintSnapshot | null;
  ipReport: IpReport | null;
  webrtc: ProbeResult<WebRtcReport> | null;
  dns: ProbeResult<DnsLeakReport> | null;
  networkLoading: boolean;
  exitGeo: ReturnType<typeof resolveSafeExitLocation>;
  dualClock: DualClockComparison;
  ipv6Eui64: Ipv6Eui64CheckResult;
  hasWebRtcCritical: boolean;
  hasDnsLeak: boolean;
  hasInternalTamper: boolean;
}): DossierNarrativeParagraph[] {
  const {
    local,
    ipReport,
    webrtc,
    dns,
    networkLoading,
    exitGeo,
    dualClock,
    ipv6Eui64,
    hasWebRtcCritical,
    hasDnsLeak,
    hasInternalTamper,
  } = ctx;

  if (!local) {
    return [
      {
        id: 'device_now',
        title: '此刻的你与这台设备',
        segments: [{ text: '正在本地读取你的设备形态、屏幕规格与系统偏好，所有计算均在本机完成。' }],
      },
      {
        id: 'habits_fingerprint',
        title: '网站能拼出的习惯与指纹',
        segments: [{ text: '正在测量常见字体、渲染一致性与纯本地估算信息熵，绝不向服务器上传任何指纹。' }],
      },
      {
        id: 'network_risk',
        title: '风控眼中的出口与通道',
        segments: [{ text: '正在同步核验当前出口定位、IP 纯净度与 WebRTC / DNS 通道状态…' }],
      },
    ];
  }

  // --------------------------------------------------------------------------
  // 第一幕：此刻的你与这台设备
  // --------------------------------------------------------------------------
  const deviceSegs: DossierStorySegment[] = [];
  const isHandheld =
    local.deviceModel.category === 'mobile' || local.deviceModel.category === 'tablet';

  deviceSegs.push(
    { text: isHandheld ? '你正拿着一台 ' : '你正坐在一台 ' },
    { text: local.deviceModel.label, proofId: 'os' },
    { text: isHandheld ? '，用 ' : ' 前，用 ' },
    { text: local.browserSignals.browserLabel, proofId: 'browser' },
    { text: ' 打开了这个页面' },
  );

  // 屏幕与多屏
  if (local.screen.cssWidth > 0 && local.screen.cssHeight > 0) {
    deviceSegs.push(
      { text: '——眼前是一块 ' },
      { text: formatScreenNarrativePhrase(local), proofId: 'screen' },
    );
    if (local.screen.isExtended === true) {
      deviceSegs.push(
        { text: '，还接了 ' },
        { text: '不止一块显示器', proofId: 'screen' },
      );
    }
  }

  // 显眼显卡 / 虚拟机补充
  if (local.gpu.isVirtualOrSoftware) {
    deviceSegs.push(
      { text: '，图形层显示为 ' },
      { text: local.gpu.usageLabel, proofId: 'gpu', emphasis: 'warn' },
    );
  } else if (
    local.gpu.cleanName &&
    (local.gpu.usageTier === 'gaming' || local.gpu.usageTier === 'workstation') &&
    !local.deviceModel.label.includes(local.gpu.cleanName)
  ) {
    deviceSegs.push(
      { text: '，配备 ' },
      { text: `${local.gpu.cleanName}（${local.gpu.usageLabel}）`, proofId: 'gpu' },
    );
  }
  deviceSegs.push({ text: '。' });

  // 此刻时间、外观与供电
  deviceSegs.push(
    { text: '此刻你的当地时间大约是 ' },
    { text: `${local.locale.localPeriodLabel}（${local.locale.localTimeShort}）`, proofId: 'time_habits' },
  );
  if (local.display.colorScheme === 'dark' || local.display.colorScheme === 'light') {
    deviceSegs.push(
      { text: '，系统偏爱 ' },
      {
        text: local.display.colorScheme === 'dark' ? '深色模式' : '浅色模式',
        proofId: 'scheme',
      },
    );
  }
  if (local.battery.status === 'supported') {
    deviceSegs.push(
      { text: '，当前 ' },
      { text: local.battery.summary, proofId: 'battery' },
    );
  } else {
    deviceSegs.push(
      { text: '；' },
      { text: '电池接口已被浏览器屏蔽', proofId: 'battery', emphasis: 'ok' },
    );
  }
  if (local.display.defaultFontSizePx && Math.abs(local.display.defaultFontSizePx - 16) >= 1) {
    deviceSegs.push(
      { text: '，还调整过 ' },
      { text: `默认字号（${local.display.defaultFontSizePx}px）`, proofId: 'scheme' },
    );
  }
  if (local.display.reducedMotion) {
    deviceSegs.push({ text: '，并开启了 ' }, { text: '减少动态效果', proofId: 'scheme' });
  }
  deviceSegs.push({ text: '。' });

  // --------------------------------------------------------------------------
  // 第二幕：网站能拼出的习惯与指纹
  // --------------------------------------------------------------------------
  const habitSegs: DossierStorySegment[] = [];
  const thirdPartyDevFonts = local.fonts.developerFonts.filter((f) =>
    THIRD_PARTY_DEV_FONTS.has(f),
  );
  const hasDevTools = local.extensions.categories.includes('devtools');
  const hasWallet = local.extensions.categories.includes('wallet');
  const designHits = local.fonts.designFonts.filter((f) =>
    ['Myriad Pro', 'Adobe Clean', 'DIN Alternate', 'Alibaba PuHuiTi'].includes(f),
  );

  let wroteClueSentence = false;
  if (thirdPartyDevFonts.length > 0 && hasDevTools) {
    habitSegs.push(
      { text: '本机检出 ' },
      {
        text: `${thirdPartyDevFonts.slice(0, 2).join('、')} 等 ${thirdPartyDevFonts.length} 款编程字体`,
        proofId: 'fonts',
      },
      { text: ' 以及 ' },
      {
        text: local.extensions.detectedNames
          .filter((n) => /DevTools/i.test(n))
          .slice(0, 2)
          .join(' / '),
        proofId: 'adblock_ext',
      },
      { text: '，平时大概率 ' },
      { text: '会写代码', proofId: 'fonts' },
      { text: '；' },
    );
    wroteClueSentence = true;
  } else if (thirdPartyDevFonts.length > 0) {
    habitSegs.push(
      { text: '系统里装了 ' },
      {
        text: `${thirdPartyDevFonts.slice(0, 2).join('、')}${thirdPartyDevFonts.length > 2 ? ` 等 ${thirdPartyDevFonts.length} 款编程字体` : ''}`,
        proofId: 'fonts',
      },
      { text: '，透露出平时可能 ' },
      { text: '常与代码打交道', proofId: 'fonts' },
      { text: '；' },
    );
    wroteClueSentence = true;
  } else if (hasDevTools) {
    habitSegs.push(
      { text: '页面里能感知到 ' },
      {
        text: local.extensions.detectedNames
          .filter((n) => /DevTools/i.test(n))
          .slice(0, 2)
          .join(' / '),
        proofId: 'adblock_ext',
      },
      { text: '，大概率 ' },
      { text: '有前端或开发习惯', proofId: 'adblock_ext' },
      { text: '；' },
    );
    wroteClueSentence = true;
  } else if (designHits.length > 0) {
    habitSegs.push(
      { text: '字体清单里包含 ' },
      { text: designHits.slice(0, 2).join('、'), proofId: 'fonts' },
      { text: '，可能常接触 ' },
      { text: '设计或排版工作', proofId: 'fonts' },
      { text: '；' },
    );
    wroteClueSentence = true;
  }

  if (hasWallet) {
    const walletNames = local.extensions.detectedNames.filter((n) =>
      /MetaMask|Rabby|Coinbase|OKX|Solana|钱包/i.test(n),
    );
    habitSegs.push(
      { text: wroteClueSentence ? '同时页面暴露了 ' : '页面里能直接看到 ' },
      { text: walletNames.slice(0, 2).join(' / ') || 'Web3 钱包扩展', proofId: 'adblock_ext' },
      { text: '；' },
    );
    wroteClueSentence = true;
  }

  if (local.adblockDetected === true) {
    habitSegs.push(
      { text: wroteClueSentence ? '你开启了 ' : '纯本地诱饵测出你开启了 ' },
      { text: '广告拦截', proofId: 'adblock_ext', emphasis: 'ok' },
      { text: '。' },
    );
  } else if (wroteClueSentence) {
    habitSegs.push({ text: '以上线索均无需弹窗授权即可被网页读取。' });
  }

  // 防指纹盾牌 + 本地估算熵值 + 跨浏览器硬件特征码
  if (local.entropy.isProtected) {
    habitSegs.push(
      { text: '在防追踪层面，你的浏览器已启用 ' },
      { text: local.entropy.protectionLabel, proofId: 'entropy', emphasis: 'ok' },
      { text: '，渲染类指纹已按 0 bits 降权（纯本地估算剩余 ' },
      { text: `~${local.entropy.entropyBits.toFixed(1)} bits`, proofId: 'entropy' },
      { text: '），跨会话静态追踪难度明显提高。' },
    );
  } else {
    const topNames = local.entropy.topContributors.slice(0, 2).map((c) => c.label);
    habitSegs.push(
      { text: '当前未检测到随机化防指纹；即使清空 Cookie 或打开无痕窗口，仅靠硬件与字体拼出的 ' },
      { text: `跨浏览器硬件短码 ${local.hwid}`, proofId: 'fpid_hwid' },
      { text: ' 依然稳定，纯本地估算组合信息熵约 ' },
      { text: `${local.entropy.entropyBits.toFixed(1)} bits`, proofId: 'entropy' },
      { text: `（${local.entropy.rarityLabel.replace(/^纯本地估算 · /, '')}）` },
    );
    if (topNames.length > 0) {
      habitSegs.push(
        { text: '，最容易让你显眼的是 ' },
        { text: topNames.join('与'), proofId: 'entropy' },
      );
    }
    habitSegs.push({ text: '。' });
  }

  // --------------------------------------------------------------------------
  // 第三幕：风控眼中的出口与通道（IPQC 降维层）
  // --------------------------------------------------------------------------
  const netSegs: DossierStorySegment[] = [];
  if (!ipReport && networkLoading) {
    netSegs.push(
      { text: '正在并行核验你的 ' },
      { text: '15+ 源 IP 纯净度', proofId: 'ip_purity' },
      { text: '、' },
      { text: 'WebRTC 5 组 STUN', proofId: 'webrtc' },
      { text: ' 与 ' },
      { text: '权威 DNS 通道', proofId: 'dns' },
      { text: '，完成后将补齐风控视角侧写。' },
    );
  } else if (!ipReport) {
    netSegs.push(
      { text: '暂未获取到网络出口与 IP 纯净度报告，以上均为纯本地浏览器侧写，可点击重新检测补齐网络核验。' },
    );
  } else {
    const placeLabel =
      [exitGeo.countryName, exitGeo.citySafe].filter(Boolean).join(' · ') || '未知地区';
    const scorePart =
      ipReport.score.value !== null
        ? `${ipReport.score.value} / 100（${ipReport.score.label}）`
        : ipReport.score.label;
    const blacklistCount = ipReport.flags.blacklistHitCount ?? 0;

    netSegs.push(
      { text: '在网站风控眼里，你经由 ' },
      { text: placeLabel, proofId: 'ip' },
      { text: ' 接入，出口类型为 ' },
      { text: ipReport.ipTypeLabel, proofId: 'ip_purity' },
      { text: '，IP 纯净度 ' },
      {
        text: scorePart,
        proofId: 'ip_purity',
        emphasis:
          ipReport.score.value !== null && ipReport.score.value < 50
            ? 'bad'
            : ipReport.score.value !== null && ipReport.score.value >= 80
              ? 'ok'
              : 'neu',
      },
      {
        text: `（${ipReport.nativeCheck.label}，黑名单 ${blacklistCount > 0 ? `命中 ${blacklistCount} 类` : '0 命中'}）。`,
      },
    );

    // 时钟差描写（冷静客观，不恐吓中文用户）
    if (dualClock.status === 'cross-day-ahead' && dualClock.exitClock && dualClock.browserClock) {
      netSegs.push(
        { text: '有意思的是，出口当地还是 ' },
        { text: `${dualClock.exitClock.dateLabel} ${dualClock.exitClock.timeLabel}`, proofId: 'offset' },
        { text: '，而你的浏览器已经过到了 ' },
        { text: `${dualClock.browserClock.dateLabel} ${dualClock.browserClock.timeLabel}`, proofId: 'offset', emphasis: 'warn' },
        { text: `（相差 ${dualClock.bridgeLabel}），旅居或跨区办公时很常见。` },
      );
    } else if (
      (dualClock.status === 'cross-day-behind' || dualClock.status === 'same-day-diff') &&
      dualClock.diffMinutes !== null
    ) {
      netSegs.push(
        { text: '出口当地与浏览器时钟相差 ' },
        { text: dualClock.bridgeLabel, proofId: 'offset', emphasis: 'warn' },
        { text: '，属于常见的跨区时差，不代表地址泄露。' },
      );
    } else if (dualClock.status === 'same-zone') {
      netSegs.push(
        { text: '出口所在地与你的浏览器 ' },
        { text: '时区完全一致', proofId: 'offset', emphasis: 'ok' },
        { text: '。' },
      );
    }

    // 真实跨界泄露 / 内部自相矛盾
    if (hasWebRtcCritical) {
      netSegs.push(
        { text: '需要优先核对的是，' },
        { text: 'WebRTC 通道', proofId: 'webrtc', emphasis: 'bad' },
        { text: ' 返回了与当前出口同协议族不同的公网地址。' },
      );
    } else if (hasDnsLeak) {
      netSegs.push(
        { text: '需要留意的是，' },
        { text: 'DNS 解析服务商', proofId: 'dns', emphasis: 'warn' },
        { text: ' 所在地区与当前网络出口不一致。' },
      );
    } else if (hasInternalTamper) {
      netSegs.push(
        { text: '需要留意的是，浏览器 ' },
        { text: '内部接口读数存在自相矛盾', proofId: 'integrity', emphasis: 'warn' },
        { text: '，可能受到改写扩展或自动化环境影响。' },
      );
    } else if (ipv6Eui64.hasEui64Mac) {
      netSegs.push(
        { text: '另外，公网 ' },
        { text: 'IPv6 末尾带有 EUI-64 网卡位', proofId: 'egress_v6', emphasis: 'warn' },
        { text: '，建议确认系统已开启 IPv6 隐私扩展。' },
      );
    } else if (webrtc || dns) {
      netSegs.push(
        { text: '通道核验显示，' },
        { text: 'WebRTC 与 DNS 未见跨界泄露', proofId: 'webrtc', emphasis: 'ok' },
        { text: '，浏览器内部自洽且 ' },
        { text: '0 处篡改痕迹', proofId: 'integrity', emphasis: 'ok' },
        { text: '。' },
      );
    }
  }

  return [
    { id: 'device_now', title: '此刻的你与这台设备', segments: deviceSegs },
    { id: 'habits_fingerprint', title: '网站能拼出的习惯与指纹', segments: habitSegs },
    { id: 'network_risk', title: '风控眼中的出口与通道', segments: netSegs },
  ];
}

function buildPersonaTags(ctx: {
  local: LocalFingerprintSnapshot | null;
  dualClock: DualClockComparison;
  hasWebRtcCritical: boolean;
  hasDnsLeak: boolean;
  hasInternalTamper: boolean;
}): DossierPersonaTag[] {
  const { local, dualClock, hasWebRtcCritical, hasDnsLeak, hasInternalTamper } = ctx;
  if (!local) return [];

  const tags: DossierPersonaTag[] = [];
  const add = (tag: DossierPersonaTag) => {
    if (tags.length < 5) tags.push(tag);
  };

  if (hasWebRtcCritical) {
    add({
      id: 'webrtc-cross',
      label: 'WebRTC 跨界待查',
      tone: 'bad',
      proofId: 'webrtc',
      reason: 'STUN 返回了与当前出口不同的同族公网地址',
    });
  } else if (hasDnsLeak) {
    add({
      id: 'dns-cross',
      label: 'DNS 跨区解析',
      tone: 'warn',
      proofId: 'dns',
      reason: '递归 DNS 解析服务商所在地区与出口不同',
    });
  } else if (hasInternalTamper) {
    add({
      id: 'integrity-warn',
      label: '接口自洽异常',
      tone: 'warn',
      proofId: 'integrity',
      reason: '检测到原型链改写、平台冲突或自动化标记',
    });
  }

  if (dualClock.status === 'cross-day-ahead') {
    add({
      id: 'cross-day',
      label: `跨日时差 ${dualClock.bridgeLabel}`,
      tone: 'warn',
      proofId: 'offset',
      reason: '同一 UTC 时刻浏览器日期已进入次日',
    });
  }

  if (local.entropy.isProtected) {
    add({
      id: 'shield',
      label: '防指纹护盾',
      tone: 'ok',
      proofId: 'entropy',
      reason: local.entropy.protectionLabel,
    });
  }

  if (local.screen.isExtended === true) {
    add({
      id: 'multiscreen',
      label: local.refreshRateHz && local.refreshRateHz >= 120 ? `${local.refreshRateHz}Hz 多屏` : '多屏显示',
      tone: 'neu',
      proofId: 'screen',
      reason: 'screen.isExtended 报告当前接入多台显示器',
    });
  } else if (local.refreshRateHz && local.refreshRateHz >= 120) {
    add({
      id: 'high-hz',
      label: `${local.refreshRateHz}Hz 高刷屏`,
      tone: 'neu',
      proofId: 'screen',
      reason: 'rAF 帧间隔实测达到高刷档位',
    });
  } else if (local.screen.panelLabel && /4K|5K|6K|XDR/i.test(local.screen.panelLabel)) {
    add({
      id: 'hidpi-panel',
      label: local.screen.panelLabel,
      tone: 'neu',
      proofId: 'screen',
      reason: '物理分辨率去缩放匹配高分面板',
    });
  }

  const thirdPartyDevFonts = local.fonts.developerFonts.filter((f) =>
    THIRD_PARTY_DEV_FONTS.has(f),
  );
  if (thirdPartyDevFonts.length > 0 || local.extensions.categories.includes('devtools')) {
    add({
      id: 'dev-clue',
      label: '写代码线索',
      tone: 'neu',
      proofId: thirdPartyDevFonts.length > 0 ? 'fonts' : 'adblock_ext',
      reason: '检出第三方编程等宽字体或开发者工具注入',
    });
  } else if (
    local.fonts.designFonts.some((f) => ['Myriad Pro', 'Adobe Clean', 'DIN Alternate'].includes(f))
  ) {
    add({
      id: 'design-clue',
      label: '设计排版字体',
      tone: 'neu',
      proofId: 'fonts',
      reason: '检出常见设计类排版字体',
    });
  }

  if (local.extensions.categories.includes('wallet')) {
    add({
      id: 'wallet',
      label: 'Web3 钱包注入',
      tone: 'neu',
      proofId: 'adblock_ext',
      reason: '检测到页面全局钱包提供方对象',
    });
  }

  if (local.adblockDetected === true) {
    add({
      id: 'adblock',
      label: '广告拦截在线',
      tone: 'ok',
      proofId: 'adblock_ext',
      reason: '纯本地 DOM 诱饵命中隐藏规则',
    });
  }

  const localHour = Number(local.locale.localTimeShort.split(':')[0]);
  if (Number.isFinite(localHour) && (localHour >= 23 || localHour < 5)) {
    add({
      id: 'night-owl',
      label: '深夜在线',
      tone: 'neu',
      proofId: 'time_habits',
      reason: `浏览器当地时间为 ${local.locale.localTimeShort}`,
    });
  }

  if (local.display.colorScheme === 'dark') {
    add({
      id: 'dark-scheme',
      label: '深色偏好',
      tone: 'neu',
      proofId: 'scheme',
      reason: 'prefers-color-scheme 为 dark',
    });
  }

  if (local.battery.status !== 'supported') {
    add({
      id: 'battery-shield',
      label: '电池接口已屏蔽',
      tone: 'ok',
      proofId: 'battery',
      reason: '浏览器主动限制 Battery Status API',
    });
  }

  return tags;
}

function buildControllabilityItems(ctx: {
  local: LocalFingerprintSnapshot | null;
  ipReport: IpReport | null;
  webrtc: ProbeResult<WebRtcReport> | null;
  dns: ProbeResult<DnsLeakReport> | null;
  ipv6Eui64: Ipv6Eui64CheckResult;
  hasWebRtcCritical: boolean;
  hasDnsLeak: boolean;
  hasInternalTamper: boolean;
}): DossierControllabilityItem[] {
  const {
    local,
    ipReport,
    ipv6Eui64,
    hasWebRtcCritical,
    hasDnsLeak,
    hasInternalTamper,
  } = ctx;
  if (!local) return [];

  const items: DossierControllabilityItem[] = [];

  // 1. 建议优先核对（仅真异常才列出）
  if (hasWebRtcCritical) {
    items.push({
      id: 'ctrl-webrtc',
      tier: 'verify',
      tierLabel: '建议优先核对',
      title: 'WebRTC 返回了额外同族公网地址',
      summary: buildWebRtcBrowserGuide(local.browserFamily),
      proofId: 'webrtc',
      cta: { label: '前往 WebRTC 专项排查 →', href: '/webrtc-leak-test' },
    });
  }
  if (hasDnsLeak) {
    items.push({
      id: 'ctrl-dns',
      tier: 'verify',
      tierLabel: '建议优先核对',
      title: 'DNS 解析服务商所在地区与出口不一致',
      summary: buildDnsBrowserGuide(local.browserFamily, local.osFamily),
      proofId: 'dns',
      cta: { label: '前往权威 DNS 专项排查 →', href: '/dns-leak-test' },
    });
  }
  if (hasInternalTamper) {
    items.push({
      id: 'ctrl-integrity',
      tier: 'verify',
      tierLabel: '建议优先核对',
      title: '浏览器内部接口存在自相矛盾',
      summary:
        '检测到原型链改写、时区内部冲突或 UA/平台不匹配。通常由伪装类浏览器扩展引起，建议逐一停用后刷新复核。',
      proofId: 'integrity',
    });
  }
  if (ipv6Eui64.hasEui64Mac) {
    items.push({
      id: 'ctrl-eui64',
      tier: 'verify',
      tierLabel: '建议优先核对',
      title: '公网 IPv6 包含 EUI-64 网卡位',
      summary: '建议在系统网络设置中确认开启 IPv6 临时隐私地址（RFC 4941），避免暴露网卡前缀。',
      proofId: 'egress_v6',
    });
  }
  if (ipReport && ipReport.score.value !== null && ipReport.score.value < 50) {
    items.push({
      id: 'ctrl-ip',
      tier: 'verify',
      tierLabel: '建议优先核对',
      title: `当前出口 IP 纯净度偏低（${ipReport.score.value} / 100）`,
      summary: '出口命中黑名单、高危邻居或托管特征时，较容易在敏感网站触发额外人机验证。',
      proofId: 'ip_purity',
      cta: { label: '查看完整 IP 扣分账单 →', href: '/' },
    });
  }

  // 2. 浏览器层可控
  if (!local.entropy.isProtected) {
    items.push({
      id: 'ctrl-shield',
      tier: 'adjustable',
      tierLabel: '浏览器层可控',
      title: '按需使用浏览器原生防指纹机制',
      summary:
        '相比叠加第三方伪装扩展，主流浏览器的原生防追踪、严格追踪保护或隔离配置文件更不易留下篡改破绽。',
      proofId: 'entropy',
    });
  }
  if (local.extensions.detectedNames.length > 0) {
    items.push({
      id: 'ctrl-ext',
      tier: 'adjustable',
      tierLabel: '浏览器层可控',
      title: `收窄 ${local.extensions.detectedNames.length} 款扩展的站点读取权限`,
      summary:
        '把开发者工具、钱包或翻译扩展设为「点击时启用」或仅限指定网站，可减少向全部页面注入可见标记。',
      proofId: 'adblock_ext',
    });
  }
  items.push({
    id: 'ctrl-storage',
    tier: 'adjustable',
    tierLabel: '浏览器层可控',
    title: '清理本地留痕需覆盖 4 处存储通道',
    summary:
      '仅删除 Cookie 无法清空 IndexedDB 与 CacheStorage；可在下方存储自测区一键抹除本页留痕。',
    proofId: 'storage_traces',
  });

  // 3. 硬件固有 / 正常习惯（明确止焦虑）
  items.push({
    id: 'ctrl-hardware',
    tier: 'fixed',
    tierLabel: '硬件固有 / 正常习惯',
    title: '屏幕、显卡、预装字体与日常中文习惯不必折腾',
    summary:
      '显卡型号、高分屏、中文语言与本地时区属于正常硬件与使用习惯。用扩展强行篡改这些参数，反而容易在引擎层暴露异常痕迹。',
    proofId: 'gpu',
  });

  return items;
}

function buildHeadlinePortrait(ctx: {
  local: LocalFingerprintSnapshot | null;
  verdictCode: DossierVerdictCode;
  dualClock: DualClockComparison;
  ipReport: IpReport | null;
}): string {
  const { local, verdictCode, dualClock, ipReport } = ctx;
  if (!local) return '正在本机读取浏览器特征与网络出口…';
  if (verdictCode === 'cross_border_leak') {
    return '检测到通道跨界或内部接口矛盾，建议先展开下方核对项。';
  }
  if (dualClock.status === 'cross-day-ahead') {
    return '我的浏览器先到了明天——出口与本机正处在同一刻的两个日期。';
  }
  if (verdictCode === 'privacy_shield') {
    return `${local.entropy.protectionLabel}，渲染类指纹已按 0 bits 降权。`;
  }
  if (verdictCode === 'high_refresh_multi') {
    return `${local.deviceModel.label} · 高刷多屏环境，纯本地估算熵约 ${local.entropy.entropyBits.toFixed(1)} bits。`;
  }
  if (verdictCode === 'dev_workstation') {
    return `检出编程环境线索的 ${local.deviceModel.label}，纯本地估算熵约 ${local.entropy.entropyBits.toFixed(1)} bits。`;
  }
  if (verdictCode === 'zero_delta') {
    const scoreSuffix =
      ipReport?.score.value !== null && ipReport?.score.value !== undefined
        ? `，IP 纯净度 ${ipReport.score.value} 分`
        : '';
    return `两地时钟走在同一刻，0 篡改、0 跨界泄露${scoreSuffix}。`;
  }
  return `${local.deviceModel.label} · ${local.browserSignals.browserLabel}，纯本地读取 ${local.fonts.detected.length} 项常见字体与硬件特征。`;
}
