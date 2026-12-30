/**
 * 浏览器端探针通用工具函数（纯 TypeScript，兼容浏览器与 Node 测试环境）
 */

import type { PtrInfo } from '@/types/ipqc';

export interface FetchTimeoutResult {
  ok: boolean;
  status: number;
  text: string;
  headers: Headers;
  latencyMs: number;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function perfNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * 带超时控制的 fetch，确保单项探测在弱网/代理下也能按时收敛。
 */
export async function fetchWithTimeout(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
  fetchImpl: typeof fetch = globalThis.fetch,
  onTimeout?: () => void,
): Promise<{ response: Response; latencyMs: number }> {
  const { timeoutMs = 4500, signal: externalSignal, ...rest } = options;
  const controller = new AbortController();
  const startedAt = perfNow();

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    controller.abort();
    onTimeout?.();
  }, timeoutMs);
  try {
    const response = await fetchImpl(url, {
      ...rest,
      cache: rest.cache ?? 'no-store',
      signal: controller.signal,
    });
    return {
      response,
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function isValidIpv4(ip: string): boolean {
  const trimmed = ip.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

export function isValidIpv6(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed.includes(':') || trimmed.length < 2 || trimmed.length > 45) return false;
  // 剔除 zone index（如 fe80::1%en0）
  const bare = trimmed.split('%')[0];
  if (!/^[0-9a-fA-F:.]+$/.test(bare)) return false;
  const doubleColons = bare.split('::');
  if (doubleColons.length > 2) return false;

  const validateGroup = (group: string): boolean => /^[0-9a-fA-F]{1,4}$/.test(group);

  // 允许末尾嵌入 IPv4（如 ::ffff:192.0.2.1）
  const hasEmbeddedV4 = bare.includes('.');
  let normalized = bare;
  if (hasEmbeddedV4) {
    const lastColon = bare.lastIndexOf(':');
    const v4Part = bare.slice(lastColon + 1);
    if (!isValidIpv4(v4Part)) return false;
    normalized = `${bare.slice(0, lastColon)}:0:0`;
  }

  const parts = normalized.split('::');
  if (parts.length === 1) {
    const groups = parts[0].split(':');
    return groups.length === 8 && groups.every(validateGroup);
  }
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts[1] ? parts[1].split(':') : [];
  if (head.length + tail.length >= 8) return false;
  return head.every(validateGroup) && tail.every(validateGroup);
}

export function isValidIp(ip: string | null | undefined): boolean {
  if (!ip || typeof ip !== 'string') return false;
  return isValidIpv4(ip) || isValidIpv6(ip);
}

export function getIpFamily(ip: string): 4 | 6 | null {
  if (isValidIpv4(ip)) return 4;
  if (isValidIpv6(ip)) return 6;
  return null;
}

/**
 * 判断 IP 是否属于私网 / 回环 / 链路本地 / CGNAT / 保留地址（非公网可达地址）
 */
export function isPrivateOrSpecialIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase();
  if (isValidIpv4(trimmed)) {
    const [a, b] = trimmed.split('.').map(Number);
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Fake-IP
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Fake-IP / benchmark
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (isValidIpv6(trimmed)) {
    const bare = trimmed.split('%')[0];
    if (bare === '::' || bare === '::1') return true;
    if (/^fe[89ab][0-9a-f]:/i.test(bare)) return true; // link-local fe80::/10
    if (/^f[cd][0-9a-f]{2}:/i.test(bare)) return true; // unique local fc00::/7
    if (/^ff[0-9a-f]{2}:/i.test(bare)) return true; // multicast
    if (
      /^::ffff:(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(
        bare,
      )
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function isPublicIp(ip: string | null | undefined): boolean {
  return typeof ip === 'string' && isValidIp(ip) && !isPrivateOrSpecialIp(ip);
}

/**
 * 脱敏单个 IPv4 / IPv6 地址（公开分享保护）
 */
export function maskIpAddress(ip: string): string {
  const trimmed = ip.trim();
  if (isValidIpv4(trimmed)) {
    const parts = trimmed.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.***`;
  }
  if (isValidIpv6(trimmed)) {
    const bare = trimmed.split('%')[0];
    const parts = bare.split(':').filter((p) => p.length > 0);
    if (parts.length >= 2) {
      return `${parts.slice(0, Math.min(3, parts.length)).join(':')}:****`;
    }
    return '****:****';
  }
  return ip;
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'net.uk',
  'ltd.uk',
  'plc.uk',
  'ne.jp',
  'or.jp',
  'ad.jp',
  'co.jp',
  'gr.jp',
  'ed.jp',
  'go.jp',
  'ac.jp',
  'lg.jp',
  'com.sg',
  'net.sg',
  'org.sg',
  'edu.sg',
  'gov.sg',
  'com.cn',
  'net.cn',
  'org.cn',
  'edu.cn',
  'gov.cn',
  'com.tw',
  'net.tw',
  'org.tw',
  'edu.tw',
  'idv.tw',
  'com.hk',
  'net.hk',
  'org.hk',
  'edu.hk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'co.kr',
  'ne.kr',
  'or.kr',
  'com.br',
  'net.br',
  'com.mx',
  'co.nz',
  'net.nz',
  'co.za',
  'co.in',
  'net.in',
  'com.tr',
  'com.my',
  'net.my',
  'com.ph',
  'com.vn',
  'co.id',
  'net.id',
  'co.th',
]);

const IP_FRAGMENT_LABEL_RE =
  /^(?:[a-z]{0,8}[-_.]?)?\d{1,3}(?:[-_.x]\d{1,3}){2,3}(?:[-_.][a-z]{0,8})?$/i;
const DECIMAL_IP_LABEL_RE = /^(?:[a-z]{0,8}[-_]?)?\d{8,10}(?:[-_]?[a-z]{0,8})?$/i;
const IPV6_FRAGMENT_LABEL_RE = /(?:^|[-_])[0-9a-f]{1,4}(?:--?[0-9a-f]{0,4}){3,}(?:$|[-_])/i;

function isIpFragmentLabel(label: string): boolean {
  return (
    IP_FRAGMENT_LABEL_RE.test(label) ||
    DECIMAL_IP_LABEL_RE.test(label) ||
    IPV6_FRAGMENT_LABEL_RE.test(label)
  );
}

/**
 * 脱敏 PTR 反向解析主机名：隐藏左侧携带 IP 片段的主机标签，仅保留可注册父域后缀，
 * 避免从 `c-73-158-20-5.hsd1.ca.comcast.net` 或 `p1234.ocn.ne.jp` 还原出真实 IP。
 */
export function maskPtrHostname(hostname: string, maskIp: boolean): string {
  const trimmed = hostname.trim();
  if (!trimmed) return '';
  if (!maskIp) return trimmed;

  const clean = trimmed.replace(/\.+$/, '');
  if (!clean || isValidIp(clean)) {
    return '***';
  }

  const labels = clean.split('.').filter(Boolean);
  if (labels.length <= 1) {
    return '***';
  }

  if (labels.length === 2) {
    const joinedLower = `${labels[0]}.${labels[1]}`.toLowerCase();
    if (
      MULTI_PART_PUBLIC_SUFFIXES.has(joinedLower) ||
      joinedLower === 'in-addr.arpa' ||
      joinedLower === 'ip6.arpa' ||
      /^\d+$/.test(labels[1]) ||
      isIpFragmentLabel(labels[1])
    ) {
      return '***';
    }
    return `***.${labels[1]}`;
  }

  const last2Lower = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`.toLowerCase();
  if (last2Lower === 'in-addr.arpa' || last2Lower === 'ip6.arpa') {
    return `***.${last2Lower}`;
  }

  if (MULTI_PART_PUBLIC_SUFFIXES.has(last2Lower)) {
    if (labels.length === 3) {
      return `***.${last2Lower}`;
    }
    const registrableLabel = labels[labels.length - 3];
    if (isIpFragmentLabel(registrableLabel)) {
      return `***.${last2Lower}`;
    }
    return `***.${labels.slice(-3).join('.')}`;
  }

  const registrableLabel = labels[labels.length - 2];
  if (isIpFragmentLabel(registrableLabel)) {
    return `***.${labels[labels.length - 1]}`;
  }
  return `***.${labels.slice(-2).join('.')}`;
}

/**
 * 对 PTR 主机名模板做与 formatDisplayPtr 同等严格的 IP 打码脱敏：
 * 开启隐藏 IP 时隐藏所有左侧主机模板标签并抹除十进制 / 分隔 IPv4 / IPv6 片段，
 * 避免通过模板残留字符或子域定位还原真实 IP。
 */
export function maskPtrTemplate(template: string | null | undefined, maskIp: boolean): string {
  const trimmed = template?.trim() ?? '';
  if (!trimmed) return '';
  if (!maskIp) return trimmed;

  if (!/\s/.test(trimmed)) {
    const maskedHost = maskPtrHostname(trimmed, true);
    const scrubbed = maskedHost
      .replace(/\b(?:\d{1,3}[-_.]){3}\d{1,3}\b/g, '***')
      .replace(/\b\d{8,10}\b/g, '***');
    return sanitizeIpsInText(scrubbed);
  }

  const scrubbed = trimmed
    .replace(/\b(?:\d{1,3}[-_.]){3}\d{1,3}\b/g, '***.***.***.***')
    .replace(/\b\d{8,10}\b/g, '***');
  return sanitizeIpsInText(scrubbed);
}

/**
 * 格式化 PTR 反向解析展示文案，清晰区分四种查询状态并随隐私开关同步脱敏主机名。
 */
export function formatDisplayPtr(ptr: PtrInfo | undefined, maskIp: boolean): string {
  if (!ptr || ptr.status === 'not_queried') {
    return '未查询 PTR';
  }
  if (ptr.status === 'nxdomain') {
    return '无 PTR 记录';
  }
  if (ptr.status === 'error') {
    return 'PTR 查询超时/失败';
  }

  const displayHost = ptr.hostname ? maskPtrHostname(ptr.hostname, maskIp) : '有 PTR 记录';
  let note: string;
  if (ptr.ownershipVerified && ptr.forwardConfirmed) {
    note = 'FCrDNS 正向回验通过 · 已核验运营商归属';
  } else if (ptr.ownershipVerified) {
    note = '已核验运营商归属';
  } else if (ptr.forwardConfirmed) {
    note = 'FCrDNS 正向回验通过';
  } else {
    note = '未通过正向回验';
  }
  return `${displayHost}（${note}）`;
}

/**
 * 批量脱敏任意文本中的所有 IPv4 / IPv6 地址（含可选保留指定目标 IP）。
 * - maskPrimaryIp: 是否脱敏 primaryIp（默认 true）
 * - maskSecondaryIps: 是否脱敏除 primaryIp 外的所有其他 IP（默认 true，强制保护 WebRTC/分流第二地址）
 */
export function sanitizeIpsInText(
  text: string,
  options: {
    primaryIp?: string | null;
    maskPrimaryIp?: boolean;
    maskSecondaryIps?: boolean;
  } = {},
): string {
  if (!text) return text;
  const primaryNorm = options.primaryIp?.trim().toLowerCase() ?? null;
  const maskPrimary = options.maskPrimaryIp ?? true;
  const maskSecondary = options.maskSecondaryIps ?? true;

  if (!maskPrimary && !maskSecondary) return text;

  const shouldMask = (candidate: string): boolean => {
    const norm = candidate.trim().toLowerCase();
    if (primaryNorm && norm === primaryNorm) {
      return maskPrimary;
    }
    return maskSecondary;
  };

  // 先替换 IPv4（含可能的 /24 CIDR 后缀中的网络地址，如 203.0.113.0/24）
  let out = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g, (match) => {
    const [addr, prefix] = match.split('/');
    if (!isValidIpv4(addr)) return match;
    // 若 primaryIp 与该 /24 同一前缀且 maskPrimary 为真，同样脱敏
    if (prefix) {
      const sameNet =
        primaryNorm &&
        isValidIpv4(primaryNorm) &&
        primaryNorm.split('.').slice(0, 3).join('.') === addr.split('.').slice(0, 3).join('.');
      if ((sameNet && maskPrimary) || (!sameNet && maskSecondary)) {
        const parts = addr.split('.');
        return `${parts[0]}.${parts[1]}.***.0/${prefix}`;
      }
      return match;
    }
    return shouldMask(addr) ? maskIpAddress(addr) : match;
  });

  // 再替换 IPv6（匹配至少含两个冒号的合法 IPv6 片段）
  out = out.replace(/(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?(?![0-9a-fA-F:])/g, (match) => {
    const [addr, prefix] = match.split('/');
    if (!isValidIpv6(addr)) return match;
    if (!shouldMask(addr)) return match;
    const masked = maskIpAddress(addr);
    return prefix ? `${masked}/${prefix}` : masked;
  });

  return out;
}

/**
 * 解析 Cloudflare /cdn-cgi/trace 纯文本响应
 */
export interface CloudflareTraceData {
  ip: string | null;
  loc: string | null;
  colo: string | null;
  warp: string | null;
  http: string | null;
  tls: string | null;
  sni: string | null;
  raw: Record<string, string>;
}

export function parseCloudflareTrace(body: string): CloudflareTraceData {
  const raw: Record<string, string> = {};
  for (const line of body.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) raw[key] = value;
  }
  const ip = raw.ip && isValidIp(raw.ip) ? raw.ip.trim() : null;
  const loc = raw.loc && /^[A-Z]{2}$/.test(raw.loc) && raw.loc !== 'XX' ? raw.loc : null;
  return {
    ip,
    loc,
    colo: raw.colo || null,
    warp: raw.warp || null,
    http: raw.http || null,
    tls: raw.tls || null,
    sni: raw.sni || null,
    raw,
  };
}

/**
 * 从任意文本中提取首个合法 IPv4 / IPv6
 */
export function extractIpFromText(text: string): string | null {
  const trimmed = text.trim();
  if (isValidIp(trimmed)) return trimmed;

  const v4Match = trimmed.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  if (v4Match && isValidIpv4(v4Match[0])) return v4Match[0];

  const v6Match = trimmed.match(/\b(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\b/);
  if (v6Match && isValidIpv6(v6Match[0])) return v6Match[0];

  return null;
}

/**
 * 根据常见 IPv6 前缀识别可读运营商/云商提示（避免向普通用户只扔一串 2408: 十六进制）
 */
export interface Ipv6ProviderHint {
  provider: string;
  countryCode: string | null;
}

export function identifyIpv6ProviderHint(ipv6: string | null | undefined): Ipv6ProviderHint | null {
  if (!ipv6 || !isValidIpv6(ipv6)) return null;
  const lower = ipv6.trim().toLowerCase();
  if (lower.startsWith('2408:')) return { provider: '中国联通', countryCode: 'CN' };
  if (lower.startsWith('2409:')) return { provider: '中国移动', countryCode: 'CN' };
  if (lower.startsWith('240e:')) return { provider: '中国电信', countryCode: 'CN' };
  if (lower.startsWith('240a:')) return { provider: '中国广电', countryCode: 'CN' };
  if (lower.startsWith('2001:da8:') || lower.startsWith('2402:f000:')) {
    return { provider: '中国教育网 (CERNET)', countryCode: 'CN' };
  }
  if (lower.startsWith('2400:da00:') || lower.startsWith('2408:400')) {
    return { provider: '阿里云', countryCode: 'CN' };
  }
  if (lower.startsWith('2402:4e00:')) return { provider: '腾讯云', countryCode: 'CN' };
  if (lower.startsWith('2606:4700:') || lower.startsWith('2a06:98c1:')) {
    return { provider: 'Cloudflare', countryCode: null };
  }
  if (lower.startsWith('2001:4860:') || lower.startsWith('2607:f8b0:')) {
    return { provider: 'Google', countryCode: null };
  }
  if (lower.startsWith('2600:1f') || lower.startsWith('2406:da')) {
    return { provider: 'AWS', countryCode: null };
  }
  return null;
}

export type BrowserFamily = 'chrome' | 'edge' | 'firefox' | 'safari' | 'unknown';

export function detectBrowserFamily(ua: string): BrowserFamily {
  if (!ua) return 'unknown';
  if (/Edg(?:e|A|iOS)?\//i.test(ua)) return 'edge';
  if (/Firefox|FxiOS/i.test(ua)) return 'firefox';
  if (/(?:Chrome|CriOS)\//i.test(ua) && !/Edg/i.test(ua)) return 'chrome';
  if (/Safari\//i.test(ua) && !/Chrome|CriOS|Android/i.test(ua)) return 'safari';
  return 'unknown';
}

const COUNTRY_NAME_ZH: Record<string, string> = {
  CN: '中国大陆',
  HK: '中国香港',
  MO: '中国澳门',
  TW: '中国台湾',
  US: '美国',
  JP: '日本',
  SG: '新加坡',
  KR: '韩国',
  GB: '英国',
  DE: '德国',
  FR: '法国',
  NL: '荷兰',
  CA: '加拿大',
  AU: '澳大利亚',
  RU: '俄罗斯',
  BY: '白俄罗斯',
  IR: '伊朗',
  KP: '朝鲜',
  SY: '叙利亚',
  CU: '古巴',
  VE: '委内瑞拉',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
  PH: '菲律宾',
  ID: '印度尼西亚',
  IN: '印度',
  CH: '瑞士',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  PL: '波兰',
  IE: '爱尔兰',
  BR: '巴西',
  MX: '墨西哥',
  AR: '阿根廷',
  TR: '土耳其',
  AE: '阿联酋',
  ZA: '南非',
  NZ: '新西兰',
};

export function countryCodeToZh(code: string | null | undefined): string {
  if (!code) return '未知地区';
  const upper = code.trim().toUpperCase();
  if (COUNTRY_NAME_ZH[upper]) return COUNTRY_NAME_ZH[upper];
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const display = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
      const name = display.of(upper);
      if (name && name !== upper) return name;
    }
  } catch {
    // 忽略不支持 DisplayNames 的旧环境
  }
  return upper;
}

export function normalizeCountryCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(upper) && upper !== 'XX' && upper !== 'ZZ' && upper !== 'T1') {
    return upper;
  }
  return null;
}
