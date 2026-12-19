import { formatDisplayPtr, maskPtrHostname, maskPtrTemplate } from '@/lib/probes/utils';
import type {
  IpType,
  IpTypeReasonCode,
  PlatformStatus,
  ProbeStatus,
  PtrInfo,
  ScoreGrade,
  ScoreGradeLabel,
} from '@/types/ipqc';

export { formatDisplayPtr, maskPtrHostname, maskPtrTemplate };

export interface TierVisualMeta {
  tier: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  toneVar: string;
  bgVar: string;
  vividVar: string;
  gradeLabel: ScoreGradeLabel;
  shortLabel: string;
  riskLabel: string;
  rangeLabel: string;
  stampMain: string;
  stampSub: string;
  shortDesc: string;
}

export const TIER_META: Record<ScoreGrade, TierVisualMeta> = {
  extremely_clean: {
    tier: 6,
    toneVar: 'var(--tone-tier6)',
    bgVar: 'var(--tone-tier6-bg)',
    vividVar: 'var(--vivid-tier6)',
    gradeLabel: '极度纯净',
    shortLabel: '极净',
    riskLabel: '极低风险',
    rangeLabel: '90–100',
    stampMain: '极度纯净',
    stampSub: 'IPQC CERTIFIED',
    shortDesc: '未见明显滥用记录，网络类型请另看家宽、移动或骨干网等标识',
  },
  clean: {
    tier: 5,
    toneVar: 'var(--tone-tier5)',
    bgVar: 'var(--tone-tier5-bg)',
    vividVar: 'var(--vivid-tier5)',
    gradeLabel: '纯净',
    shortLabel: '纯净',
    riskLabel: '低风险',
    rangeLabel: '80–89',
    stampMain: '纯净通过',
    stampSub: 'IPQC PASSED',
    shortDesc: '干净企业云、Anycast 基础设施或合规私密转发',
  },
  moderate: {
    tier: 4,
    toneVar: 'var(--tone-tier4)',
    bgVar: 'var(--tone-tier4-bg)',
    vividVar: 'var(--vivid-tier4)',
    gradeLabel: '中性',
    shortLabel: '中性',
    riskLabel: '轻度风控',
    rangeLabel: '65–79',
    stampMain: '中性可用',
    stampSub: 'IPQC NEUTRAL',
    shortDesc: '公共 VPS 机房、跨区广播或零星邻居波动，未命中黑名单',
  },
  mild_risk: {
    tier: 3,
    toneVar: 'var(--tone-tier3)',
    bgVar: 'var(--tone-tier3-bg)',
    vividVar: 'var(--vivid-tier3)',
    gradeLabel: '偏杂',
    shortLabel: '偏杂',
    riskLabel: '中度风控',
    rangeLabel: '50–64',
    stampMain: '建议复核',
    stampSub: 'IPQC NOTICE',
    shortDesc: '高频代理承载网段、单源黑名单或同段轻度污染',
  },
  risky: {
    tier: 2,
    toneVar: 'var(--tone-tier2)',
    bgVar: 'var(--tone-tier2-bg)',
    vividVar: 'var(--vivid-tier2)',
    gradeLabel: '风险偏高',
    shortLabel: '较高',
    riskLabel: '高风险',
    rangeLabel: '30–49',
    stampMain: '风险偏高',
    stampSub: 'IPQC CAUTION',
    shortDesc: '商业 VPN 出口、开放代理、多源黑名单或同段显著污染',
  },
  high_risk: {
    tier: 1,
    toneVar: 'var(--tone-tier1)',
    bgVar: 'var(--tone-tier1-bg)',
    vividVar: 'var(--vivid-tier1)',
    gradeLabel: '极高风险',
    shortLabel: '极高',
    riskLabel: '极高风险',
    rangeLabel: '0–29',
    stampMain: '高危拦截',
    stampSub: 'IPQC HIGH RISK',
    shortDesc: 'Tor 出口、Spamhaus DROP 或多源高危黑名单重度命中',
  },
  insufficient: {
    tier: 0,
    toneVar: 'var(--tone-tier0)',
    bgVar: 'var(--tone-tier0-bg)',
    vividVar: 'var(--vivid-tier0)',
    gradeLabel: '证据不足',
    shortLabel: '不足',
    riskLabel: '暂不评估',
    rangeLabel: '—',
    stampMain: '信息不足',
    stampSub: 'IPQC PENDING',
    shortDesc: '独立信号源不足，不强行输出总分',
  },
};

export function getTierMeta(grade?: ScoreGrade | null): TierVisualMeta {
  if (!grade || !(grade in TIER_META)) {
    return TIER_META.insufficient;
  }
  return TIER_META[grade];
}

export function getPlatformTone(status: PlatformStatus): 'ok' | 'warn' | 'bad' | 'neutral' {
  switch (status) {
    case 'accessible':
      return 'ok';
    case 'risky':
      return 'warn';
    case 'unsupported':
      return 'bad';
    case 'unavailable':
    default:
      return 'neutral';
  }
}

export type PlatformVerdictLike = Pick<
  import('@/types/ipqc').PlatformVerdict,
  'status' | 'label' | 'displayLabel' | 'evidenceBasis' | 'apiProbeStatus' | 'riskTone'
>;

export interface PlatformVisualStyle {
  tone: 'ok' | 'calm' | 'warn' | 'bad' | 'neutral';
  bg: string;
  color: string;
  dot: string;
}

/**
 * 忠实于实测证据的平台展示标题（严禁标题比证据更吓人，绝不出现「能用」二字）
 */
export function getPlatformDisplayLabel(
  verdict: PlatformVerdictLike | null | undefined,
): string {
  if (!verdict) return '测不到';
  if (verdict.displayLabel) return verdict.displayLabel;

  if (verdict.status === 'unsupported' || verdict.riskTone === 'region-restricted') {
    return '地区不支持';
  }

  if (verdict.evidenceBasis === 'ip-inferred') {
    switch (verdict.riskTone) {
      case 'clean':
        return '地区可访问';
      case 'datacenter-only':
        return '地区可访问 · 机房段';
      case 'elevated-risk':
        return '出口有高危风险';
      case 'unknown':
      default:
        return verdict.status === 'accessible'
          ? '地区可访问'
          : verdict.status === 'unavailable'
            ? '暂无法推断'
            : verdict.label;
    }
  }

  if (verdict.apiProbeStatus === 'pass') {
    if (verdict.riskTone === 'datacenter-only') return '接口已连通 · 机房出口';
    if (verdict.riskTone === 'elevated-risk') return '接口已连通 · 出口高风险';
    if (verdict.riskTone === 'clean' || verdict.status === 'accessible') {
      return '接口已连通 · 地区放行';
    }
  }

  if (verdict.status === 'unavailable') return '测不到';
  return verdict.label || '测不到';
}

/**
 * 区分 datacenter-only 的克制提示色（冷静青色）与 elevated-risk 的高危警告色（橙红）
 */
export function getPlatformVisualStyle(
  verdict: PlatformVerdictLike | null | undefined,
): PlatformVisualStyle {
  if (!verdict) {
    return {
      tone: 'neutral',
      bg: 'var(--tone-neutral-bg)',
      color: 'var(--tone-neutral)',
      dot: 'var(--vivid-tier0)',
    };
  }
  if (verdict.status === 'unsupported' || verdict.riskTone === 'region-restricted') {
    return {
      tone: 'bad',
      bg: 'var(--tone-bad-bg)',
      color: 'var(--tone-bad)',
      dot: 'var(--vivid-tier1)',
    };
  }
  if (verdict.status === 'unavailable') {
    return {
      tone: 'neutral',
      bg: 'var(--tone-neutral-bg)',
      color: 'var(--tone-neutral)',
      dot: 'var(--vivid-tier0)',
    };
  }
  if (verdict.status === 'risky') {
    if (verdict.riskTone === 'datacenter-only') {
      return {
        tone: 'calm',
        bg: 'var(--tone-tier4-bg)',
        color: 'var(--tone-tier4)',
        dot: 'var(--vivid-tier4)',
      };
    }
    if (verdict.riskTone === 'elevated-risk') {
      return {
        tone: 'warn',
        bg: 'var(--tone-tier2-bg)',
        color: 'var(--tone-tier2)',
        dot: 'var(--vivid-tier2)',
      };
    }
    return {
      tone: 'warn',
      bg: 'var(--tone-warn-bg)',
      color: 'var(--tone-warn)',
      dot: 'var(--vivid-tier3)',
    };
  }
  return {
    tone: 'ok',
    bg: 'var(--tone-ok-bg)',
    color: 'var(--tone-ok)',
    dot: 'var(--vivid-tier5)',
  };
}

/**
 * 格式化多域名实测耗时：
 * - detailed（排障矩阵）: <1000ms 显示 420ms，>=1000ms 显示 1.85s
 * - compact（首页平台副行）: >=100ms 显示 0.4s / 1.9s，<100ms 显示 45ms
 */
export function formatEndpointLatency(
  ms: number | null | undefined,
  compact = false,
): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  if (compact) {
    if (rounded >= 100) {
      return `${(rounded / 1000).toFixed(1)}s`;
    }
    return `${rounded}ms`;
  }
  if (rounded >= 1000) {
    return `${(rounded / 1000).toFixed(2)}s`;
  }
  return `${rounded}ms`;
}

export function getProbeTone(status: ProbeStatus): 'ok' | 'warn' | 'bad' | 'neutral' {
  switch (status) {
    case 'ok':
      return 'ok';
    case 'notice':
    case 'risk':
      return 'warn';
    case 'critical':
      return 'bad';
    default:
      return 'neutral';
  }
}

/**
 * 统一映射 IP 网络类型与原因码到视觉语气：
 * - residential / mobile -> ok（绿）
 * - datacenter / backbone_transit -> warn（橙黄提示）
 * - isp_unverified 及其他机构/未知类型 -> neutral（中性灰，绝不标成家宽绿色）
 */
export function getIpTypeTone(
  ipType: IpType,
  reasonCode?: IpTypeReasonCode | null,
): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (
    reasonCode === 'curated_leasing_entity' ||
    reasonCode === 'curated_isp_proxy_asn'
  ) {
    return 'warn';
  }
  if (ipType === 'residential' || ipType === 'mobile') {
    return 'ok';
  }
  if (ipType === 'datacenter' || reasonCode === 'backbone_transit') {
    return 'warn';
  }
  return 'neutral';
}

export function getToneColors(tone: 'ok' | 'warn' | 'bad' | 'neutral'): {
  background: string;
  color: string;
} {
  if (tone === 'ok') return { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' };
  if (tone === 'warn') return { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' };
  if (tone === 'bad') return { background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' };
  return { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' };
}

export interface PtrVerificationBadge {
  label: string;
  tone: 'ok' | 'warn' | 'neutral';
}

/**
 * 为 PTR 反向解析状态生成统一的验证状态徽章口径。
 */
export function getPtrVerificationBadges(ptr: PtrInfo | undefined): PtrVerificationBadge[] {
  if (!ptr || ptr.status === 'not_queried') {
    return [{ label: '未查询', tone: 'neutral' }];
  }
  if (ptr.status === 'nxdomain') {
    return [{ label: '无记录', tone: 'neutral' }];
  }
  if (ptr.status === 'error') {
    return [{ label: '查询失败', tone: 'warn' }];
  }
  if (ptr.ownershipVerified && ptr.forwardConfirmed) {
    return [
      { label: '已核验运营商归属', tone: 'ok' },
      { label: 'FCrDNS 正向回验通过', tone: 'ok' },
    ];
  }
  if (ptr.ownershipVerified) {
    return [{ label: '已核验运营商归属', tone: 'ok' }];
  }
  if (ptr.forwardConfirmed) {
    return [{ label: 'FCrDNS 正向回验通过', tone: 'neutral' }];
  }
  return [{ label: '未通过正向回验', tone: 'warn' }];
}

/**
 * 国家代码转中文国家/地区名（纯静态确定性表，保证 SSR 与 CSR 100% 一致）
 */
const COUNTRY_ZH_MAP: Record<string, string> = {
  US: '美国',
  CN: '中国大陆',
  HK: '中国香港',
  TW: '中国台湾',
  MO: '中国澳门',
  JP: '日本',
  SG: '新加坡',
  KR: '韩国',
  GB: '英国',
  UK: '英国',
  DE: '德国',
  FR: '法国',
  CA: '加拿大',
  AU: '澳大利亚',
  NL: '荷兰',
  CH: '瑞士',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  DK: '丹麦',
  IE: '爱尔兰',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  PL: '波兰',
  AT: '奥地利',
  BE: '比利时',
  LU: '卢森堡',
  CZ: '捷克',
  RO: '罗马尼亚',
  BG: '保加利亚',
  HU: '匈牙利',
  GR: '希腊',
  IS: '冰岛',
  UA: '乌克兰',
  RU: '俄罗斯',
  BY: '白俄罗斯',
  IN: '印度',
  VN: '越南',
  TH: '泰国',
  MY: '马来西亚',
  ID: '印度尼西亚',
  PH: '菲律宾',
  TR: '土耳其',
  AE: '阿联酋',
  SA: '沙特阿拉伯',
  IL: '以色列',
  ZA: '南非',
  NZ: '新西兰',
  BR: '巴西',
  MX: '墨西哥',
  AR: '阿根廷',
  CL: '智利',
  CO: '哥伦比亚',
  KP: '朝鲜',
  IR: '伊朗',
  SY: '叙利亚',
  CU: '古巴',
};

export function countryCodeToZhName(code?: string | null): string {
  if (!code) return '未知';
  const upper = code.trim().toUpperCase();
  return COUNTRY_ZH_MAP[upper] ?? upper;
}

/**
 * 国家代码转国旗 Emoji（纯 ASCII 区域指示符运算，无外部图片依赖）
 */
export function countryCodeToFlag(code?: string | null): string {
  if (!code || code.length !== 2) return '🌐';
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '🌐';
  const A = 0x1f1e6;
  return String.fromCodePoint(
    A + (upper.charCodeAt(0) - 65),
    A + (upper.charCodeAt(1) - 65),
  );
}

/**
 * 判断 IP 是否为私网 / 回环 / 链路本地 / 保留地址（前端纵深防御，避免自检首屏闪现 127.0.0.1 等本地地址）
 */
export function isPrivateOrLoopbackIp(raw?: string | null): boolean {
  if (!raw) return false;
  let ip = raw.trim().toLowerCase();
  if (!ip) return false;
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === 'localhost') {
    return true;
  }
  // IPv4 private / loopback / link-local / CGNAT / unspecified
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  // IPv6 ULA (fc00::/7), link-local (fe80::/10)
  if (ip.includes(':')) {
    if (/^(?:fc|fd)[0-9a-f]{0,2}:/i.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  }
  return false;
}

/**
 * 隐私打码：保留段首与段尾便于辨识网段特征，同时隐去关键定位段
 */
export function formatDisplayIp(ip: string | null | undefined, masked: boolean): string {
  if (!ip) return '—.—.—.—';
  if (!masked) return ip;
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.***.${parts[3]}`;
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    if (parts.length >= 2) {
      return `${parts.slice(0, 2).join(':')}::****`;
    }
  }
  return ip;
}

/**
 * 当开启隐私打码时，同步对文案中内嵌的公网 IPv4 / IPv6（例如 WebRTC 暴露地址）进行脱敏
 */
export function maskIpsInText(text: string, masked: boolean): string {
  if (!masked || !text) return text;
  // IPv4
  let out = text.replace(
    /\b(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
    (match) => formatDisplayIp(match, true),
  );
  // IPv6（兼容压缩 :: 形式如 2400:3200::1，同时避开时间格式 14:28:09 与纯冒号）
  out = out.replace(
    /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9a-fA-F:])/g,
    (match) => {
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(match)) return match;
      if (!/[0-9a-fA-F]/.test(match)) return match;
      return formatDisplayIp(match, true);
    },
  );
  return out;
}

/**
 * 格式化导出底部检测时间戳（hydration-safe：仅在已有 ISO 字符串时格式化）
 */
export function formatExportTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * 严格前端 IPv4 / IPv6 输入校验
 */
export function isValidIpInput(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  const ipv4Re =
    /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  if (ipv4Re.test(value)) return true;

  // 严谨 IPv6 校验（含 :: 缩写与分段长度校验）
  if (!value.includes(':') || !/^[0-9a-fA-F:]+$/.test(value)) return false;
  if (value.includes(':::')) return false;
  const doubleColons = value.split('::');
  if (doubleColons.length > 2) return false;
  if (doubleColons.length === 2) {
    const left = doubleColons[0] ? doubleColons[0].split(':') : [];
    const right = doubleColons[1] ? doubleColons[1].split(':') : [];
    if (left.length + right.length > 7) return false;
    return [...left, ...right].every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
  }
  const groups = value.split(':');
  return groups.length === 8 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

/**
 * 将合法 IPv4 / IPv6 字符串规范化（IPv6 按 RFC 5952 小写压缩），无效返回 null。
 */
export function canonicalizeIpInput(raw: string): string | null {
  const value = raw.trim();
  if (!isValidIpInput(value)) return null;
  if (!value.includes(':')) {
    return value;
  }
  const lower = value.toLowerCase();
  const doubleColons = lower.split('::');
  let groups: number[] = [];
  if (doubleColons.length === 2) {
    const left = doubleColons[0] ? doubleColons[0].split(':') : [];
    const right = doubleColons[1] ? doubleColons[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    const expanded = [
      ...left,
      ...Array.from({ length: Math.max(0, missing) }, () => '0'),
      ...right,
    ];
    groups = expanded.map((g) => Number.parseInt(g, 16));
  } else {
    groups = lower.split(':').map((g) => Number.parseInt(g, 16));
  }
  if (groups.length !== 8 || groups.some((n) => Number.isNaN(n))) return lower;

  // RFC 5952 最长全零段压缩
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i += 1) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen += 1;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const head = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(':');
  const tail = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(':');
  return `${head}::${tail}`;
}

export type ParsedUserTarget =
  | { kind: 'ip'; ip: string; cleaned: boolean; sourceProtocol?: string }
  | { kind: 'domain'; hostname: string; cleaned: boolean; sourceProtocol?: string }
  | { kind: 'invalid'; error: string };

const NETWORK_URI_SCHEMES = new Set([
  'http',
  'https',
  'socks',
  'socks4',
  'socks4a',
  'socks5',
  'socks5h',
  'vless',
  'trojan',
  'hysteria',
  'hysteria2',
  'hy2',
  'tuic',
  'ssh',
]);

const AUTH_REQUIRED_PROXY_SCHEMES = new Set([
  'vless',
  'trojan',
  'hysteria',
  'hysteria2',
  'hy2',
  'tuic',
]);

const RESERVED_LOCAL_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
  '.localdomain',
];

function decodeBase64Utf8(raw: string): string | null {
  const normalized = raw.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function isValidPortNumber(rawPort: string): boolean {
  if (!/^\d{1,5}$/.test(rawPort)) return false;
  const port = Number(rawPort);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * 校验并规范化公网域名（支持 IDNA 转 Punycode），拒绝纯 IP、单标签主机名及本地域名后缀。
 */
export function normalizePublicHostname(raw: string): string | null {
  const trimmed = raw.trim().replace(/\.+$/, '');
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s@/?#:[\]\\]/.test(trimmed)) return null;
  if (isValidIpInput(trimmed)) return null;

  let asciiHost = '';
  try {
    const url = new URL(`https://${trimmed}`);
    if (url.username || url.password || url.port) return null;
    asciiHost = url.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }

  if (!asciiHost || asciiHost.length > 253) return null;
  if (isValidIpInput(asciiHost)) return null;
  if (
    asciiHost === 'localhost' ||
    RESERVED_LOCAL_HOST_SUFFIXES.some((suffix) => asciiHost.endsWith(suffix))
  ) {
    return null;
  }

  const labels = asciiHost.split('.');
  if (labels.length < 2) return null;
  const labelRe = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!labels.every((label) => labelRe.test(label))) return null;

  const tld = labels[labels.length - 1];
  // 公共顶级域不能为纯数字（防止把 999.999.999.999 误认成域名）
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$/.test(tld)) return null;

  return asciiHost;
}

function parseHostOrHostPort(
  rawHostPort: string,
  sourceProtocol?: string,
): ParsedUserTarget | null {
  const target = rawHostPort.trim();
  if (!target) return null;

  // [ipv6] 或 [ipv6]:port
  const bracketMatch = target.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/);
  if (bracketMatch) {
    const inner = bracketMatch[1].trim();
    const port = bracketMatch[2];
    if (port !== undefined && !isValidPortNumber(port)) return null;
    const ip = canonicalizeIpInput(inner);
    return ip ? { kind: 'ip', ip, cleaned: true, ...(sourceProtocol ? { sourceProtocol } : {}) } : null;
  }

  // 纯 IP（含无括号 IPv6 或纯 IPv4）
  const pureIp = canonicalizeIpInput(target);
  if (pureIp) {
    return { kind: 'ip', ip: pureIp, cleaned: true, ...(sourceProtocol ? { sourceProtocol } : {}) };
  }

  // host:port（仅允许单个冒号且端口为 1..65535）
  const colonIdx = target.indexOf(':');
  if (colonIdx !== -1) {
    if (target.indexOf(':', colonIdx + 1) !== -1) {
      return null;
    }
    const hostPart = target.slice(0, colonIdx);
    const portPart = target.slice(colonIdx + 1);
    if (!isValidPortNumber(portPart)) return null;
    const ip = canonicalizeIpInput(hostPart);
    if (ip) {
      return { kind: 'ip', ip, cleaned: true, ...(sourceProtocol ? { sourceProtocol } : {}) };
    }
    const domain = normalizePublicHostname(hostPart);
    if (domain) {
      return {
        kind: 'domain',
        hostname: domain,
        cleaned: true,
        ...(sourceProtocol ? { sourceProtocol } : {}),
      };
    }
    return null;
  }

  const domain = normalizePublicHostname(target);
  if (domain) {
    return {
      kind: 'domain',
      hostname: domain,
      cleaned: true,
      ...(sourceProtocol ? { sourceProtocol } : {}),
    };
  }
  return null;
}

function parseVmessUri(raw: string): ParsedUserTarget {
  const afterScheme = raw.slice('vmess://'.length);
  const b64Part = afterScheme.split('#')[0]?.split('?')[0]?.trim() ?? '';
  const decoded = decodeBase64Utf8(b64Part);
  if (!decoded) {
    return { kind: 'invalid', error: 'vmess:// 链接 Base64 解析失败，无法提取节点地址' };
  }
  let obj: unknown;
  try {
    obj = JSON.parse(decoded);
  } catch {
    return { kind: 'invalid', error: 'vmess:// 链接 JSON 配置解析失败，无法提取节点地址' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { kind: 'invalid', error: 'vmess:// 链接缺少有效节点配置对象' };
  }
  const addRaw = (obj as { add?: unknown }).add;
  if (typeof addRaw !== 'string' || !addRaw.trim()) {
    return { kind: 'invalid', error: 'vmess:// 链接缺少有效主机地址（add 字段）' };
  }
  const addClean = addRaw.trim().replace(/^\[|\]$/g, '');
  const ip = canonicalizeIpInput(addClean);
  if (ip) {
    return { kind: 'ip', ip, cleaned: true, sourceProtocol: 'vmess' };
  }
  const hostname = normalizePublicHostname(addClean);
  if (hostname) {
    return { kind: 'domain', hostname, cleaned: true, sourceProtocol: 'vmess' };
  }
  return { kind: 'invalid', error: 'vmess:// 链接中的 add 字段不是合法公网 IP 或域名' };
}

function parseShadowsocksUri(raw: string): ParsedUserTarget {
  const afterScheme = raw.slice('ss://'.length);
  const authority = afterScheme.split(/[/?#]/)[0]?.trim() ?? '';
  if (!authority) {
    return { kind: 'invalid', error: 'ss:// 链接缺少服务器地址' };
  }

  // SIP002 格式：ss://userinfo@host:port/?...#...
  if (authority.includes('@')) {
    const hostPort = authority.slice(authority.lastIndexOf('@') + 1).trim();
    const resolved = parseHostOrHostPort(hostPort, 'ss');
    return (
      resolved ?? {
        kind: 'invalid',
        error: 'ss:// 链接中的服务器主机或端口无效，已丢弃凭据且未猜测 IP',
      }
    );
  }

  // 旧版整段 Base64：ss://base64(method:password@host:port)#remark
  const decoded = decodeBase64Utf8(authority);
  if (!decoded) {
    return { kind: 'invalid', error: 'ss:// 链接 Base64 解析失败，无法提取服务器地址' };
  }
  const atIdx = decoded.lastIndexOf('@');
  if (atIdx === -1) {
    return { kind: 'invalid', error: 'ss:// 链接缺少认证与主机分隔符，无法提取服务器地址' };
  }
  const hostPort = decoded.slice(atIdx + 1).split(/[/?#]/)[0]?.trim() ?? '';
  const resolved = parseHostOrHostPort(hostPort, 'ss');
  return (
    resolved ?? {
      kind: 'invalid',
      error: 'ss:// 链接解码后的主机或端口无效',
    }
  );
}

/**
 * 在浏览器内存里安全解析用户输入的目标（IP / 域名 / 代理分享链接）：
 * - 彻底剥离并丢弃密码、UUID、查询参数、路径与节点备注；
 * - 绝不在 URI 解析失败后从参数/碎片中盲捞第一个 IPv4；
 * - 仅返回纯净的 IP 或公网域名，或明确 `{ kind: 'invalid', error }`。
 */
export function parseUserTargetInput(raw: string): ParsedUserTarget {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'invalid', error: '请输入要查询的 IPv4/IPv6 地址、域名或节点链接' };
  }

  const candidate = trimmed.replace(/^[\s"'`<>]+|[\s"'`<>]+$/g, '').trim();
  if (!candidate) {
    return { kind: 'invalid', error: '请输入要查询的 IPv4/IPv6 地址、域名或节点链接' };
  }

  // 1. 纯 IPv4 / IPv6
  const directIp = canonicalizeIpInput(candidate);
  if (directIp) {
    return { kind: 'ip', ip: directIp, cleaned: directIp !== raw };
  }

  // 2. 完整协议 URI（代理分享链接 / http / https）—— 解析失败绝不兜底盲捞 IP！
  const schemeMatch = candidate.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'vmess') {
      return parseVmessUri(candidate);
    }
    if (scheme === 'ss') {
      return parseShadowsocksUri(candidate);
    }
    if (!NETWORK_URI_SCHEMES.has(scheme)) {
      return { kind: 'invalid', error: `不支持的链接协议 (${scheme}://)` };
    }

    const authorityAndPath = candidate.split(/[?#]/)[0] ?? '';
    if (/\s/.test(authorityAndPath)) {
      return {
        kind: 'invalid',
        error: `${scheme}:// 链接主体包含未转义空白字符，无法安全解析`,
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(candidate);
    } catch {
      return {
        kind: 'invalid',
        error: `${scheme}:// 链接格式无效，已丢弃凭据且未尝试猜测 IP`,
      };
    }

    if (
      AUTH_REQUIRED_PROXY_SCHEMES.has(scheme) &&
      !parsedUrl.username &&
      !parsedUrl.password
    ) {
      return {
        kind: 'invalid',
        error: `${scheme}:// 链接缺少节点凭据分隔符（@），无法安全识别服务器地址`,
      };
    }

    const host = parsedUrl.hostname.replace(/^\[|\]$/g, '').trim();
    const ip = canonicalizeIpInput(host);
    if (ip) {
      return { kind: 'ip', ip, cleaned: true, sourceProtocol: scheme };
    }
    const hostname = normalizePublicHostname(host);
    if (hostname) {
      return { kind: 'domain', hostname, cleaned: true, sourceProtocol: scheme };
    }
    return {
      kind: 'invalid',
      error: `无法从 ${scheme}:// 链接提取有效的公网 IP 或域名`,
    };
  }

  // 3. CIDR 形式（如 45.76.1.1/24 或 2606:4700::/32）
  const cidrMatch = candidate.match(/^(\[?[^/\s@?#]+\]?)\/(\d{1,3})$/);
  if (cidrMatch) {
    const base = cidrMatch[1].replace(/^\[|\]$/g, '');
    const mask = Number(cidrMatch[2]);
    const ip = canonicalizeIpInput(base);
    if (ip) {
      const maxMask = ip.includes(':') ? 128 : 32;
      if (mask >= 0 && mask <= maxMask) {
        return { kind: 'ip', ip, cleaned: true };
      }
    }
    return { kind: 'invalid', error: 'CIDR 网段格式无效，请检查 IP 与前缀长度' };
  }

  // 4. 拒绝含空白、@、路径或非标准 scheme:（避免把邮箱或碎片文本误认成域名/盲猜 IP）
  if (/[\s@/?#]/.test(candidate)) {
    return {
      kind: 'invalid',
      error: '输入包含未识别的分隔符或空白，请粘贴纯 IP、域名或完整节点链接',
    };
  }

  // 5. [ipv6]、[ipv6]:port、ip:port、domain:port 或纯域名
  const parsedHostPort = parseHostOrHostPort(candidate);
  if (parsedHostPort && parsedHostPort.kind !== 'invalid') {
    const cleaned =
      parsedHostPort.kind === 'ip'
        ? parsedHostPort.ip !== raw
        : parsedHostPort.hostname !== raw;
    return { ...parsedHostPort, cleaned };
  }

  return {
    kind: 'invalid',
    error: '没认出有效 IP 或公网域名。支持 IP、domain:port、http(s):// 或 vless/trojan/vmess/ss/socks5/hysteria2 链接',
  };
}

/**
 * 向后兼容的纯 IP 提取器：
 * 严格委托给 `parseUserTargetInput`，仅在明确解析为 IP 时返回，绝不盲猜污染参数中的 IP。
 */
export function extractIpFromUserInput(
  raw: string,
): { ip: string; cleaned: boolean } | null {
  const parsed = parseUserTargetInput(raw);
  if (parsed.kind === 'ip') {
    return { ip: parsed.ip, cleaned: parsed.cleaned };
  }
  return null;
}

export interface SampleIpPreset {
  ip: string;
  label: string;
  tag: string;
  dotColor: string;
}

/**
 * 快捷体验样本 IP（覆盖真实代表性家宽 / 知名云 / 公共 VPS / Tor 出口）
 */
export const SAMPLE_IP_PRESETS: SampleIpPreset[] = [
  {
    ip: '73.158.20.5',
    label: '美国家宽样本',
    tag: 'Comcast',
    dotColor: 'var(--vivid-tier5)',
  },
  {
    ip: '1.1.1.1',
    label: 'Cloudflare',
    tag: 'Anycast',
    dotColor: 'var(--vivid-tier4)',
  },
  {
    ip: '45.76.1.1',
    label: 'Vultr 机房样本',
    tag: 'VPS',
    dotColor: 'var(--vivid-tier3)',
  },
  {
    ip: '185.220.101.1',
    label: 'Tor 出口样本',
    tag: '高危',
    dotColor: 'var(--vivid-tier1)',
  },
];

/**
 * 生成质检单号（如 No. QC-20261209-0742）
 * 注意：首帧 SSR 无时间戳时返回固定占位，避免静态预渲染与水合时钟不一致触发 Hydration #418。
 */
export function buildCertificateSerial(dateInput?: string | null, seedScore?: number | null): string {
  if (!dateInput) {
    return 'No. QC-LIVE';
  }
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    return 'No. QC-LIVE';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const tail =
    typeof seedScore === 'number'
      ? `${pad(Math.min(99, Math.max(0, Math.round(seedScore))))}${pad(d.getSeconds())}`
      : `${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `No. QC-${ymd}-${tail}`;
}
