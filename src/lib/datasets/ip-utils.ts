import type { CliEgressRelation, IpVersion } from '@/types/ipqc';

export interface ParsedIp {
  normalized: string;
  version: IpVersion;
  ipv4Int: number | null;
  ipv6Hi: bigint | null;
  ipv6Lo: bigint | null;
  isPrivate: boolean;
  isBogon: boolean;
  cidr24: string | null;
  cidr48: string | null;
  cidr64: string | null;
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function ipv4ToInt(ip: string): number | null {
  const m = IPV4_RE.exec(ip.trim());
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (
    a > 255 ||
    b > 255 ||
    c > 255 ||
    d > 255 ||
    (m[1].length > 1 && m[1].startsWith('0')) ||
    (m[2].length > 1 && m[2].startsWith('0')) ||
    (m[3].length > 1 && m[3].startsWith('0')) ||
    (m[4].length > 1 && m[4].startsWith('0'))
  ) {
    return null;
  }
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

export function intToIpv4(n: number): string {
  const u = n >>> 0;
  return `${(u >>> 24) & 255}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

export function isPrivateIpv4(u: number): boolean {
  const a = (u >>> 24) & 255;
  const b = (u >>> 16) & 255;
  const c = (u >>> 8) & 255;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved
  return false;
}

export function ipv6ToParts(raw: string): { hi: bigint; lo: bigint; normalized: string } | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  if (!s.includes(':')) return null;

  // Handle IPv4-embedded suffix (e.g. ::ffff:192.0.2.128)
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const v4Part = s.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi16 = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo16 = (v4Int & 0xffff).toString(16);
    s = `${s.slice(0, lastColon)}:${hi16}:${lo16}`;
  }

  const parts = s.split('::');
  if (parts.length > 2) return null;

  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];

  const totalGroups = left.length + right.length;
  if (parts.length === 1 && totalGroups !== 8) return null;
  if (parts.length === 2 && totalGroups > 7) return null;

  const missing = 8 - totalGroups;
  const groups = [
    ...left,
    ...Array.from({ length: parts.length === 2 ? missing : 0 }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const nums: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }

  const hi =
    (BigInt(nums[0]) << 48n) |
    (BigInt(nums[1]) << 32n) |
    (BigInt(nums[2]) << 16n) |
    BigInt(nums[3]);
  const lo =
    (BigInt(nums[4]) << 48n) |
    (BigInt(nums[5]) << 32n) |
    (BigInt(nums[6]) << 16n) |
    BigInt(nums[7]);

  const normalized = formatIpv6(nums);
  return { hi, lo, normalized };
}

function formatIpv6(groups: number[]): string {
  // RFC 5952 canonical compression
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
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

/**
 * 判定 IPv6 地址（高/低 64 位）是否属于内网、回环、组播、文档、丢弃或 NAT64 等 RFC 保留段。
 */
export function isPrivateIpv6(hi: bigint, lo: bigint): boolean {
  if (hi === 0n && lo === 0n) return true; // ::/128 未指定地址
  if (hi === 0n && lo === 1n) return true; // ::1/128 回环地址
  if (hi === 0n && (lo >> 32n) === 0n) return true; // ::/96 已废弃 IPv4 兼容保留段
  if (hi === 0n && (lo >> 32n) === 0xffffn) {
    // ::ffff:0:0/96 IPv4 映射段，复用 IPv4 私网/保留判定
    return isPrivateIpv4(Number(lo & 0xffffffffn) >>> 0);
  }
  if (hi === 0x0100000000000000n) return true; // 100::/64 RFC 6666 丢弃段 (Discard-Only)
  if (hi === 0x0064ff9b00000000n && (lo >> 32n) === 0n) {
    return true; // 64:ff9b::/96 RFC 6052 Well-Known NAT64 翻译段
  }
  if ((hi >> 16n) === 0x0064ff9b0001n) {
    return true; // 64:ff9b:1::/48 RFC 8215 本地 NAT64 翻译段
  }

  const first16 = Number((hi >> 48n) & 0xffffn);
  const second16 = Number((hi >> 32n) & 0xffffn);
  const third16 = Number((hi >> 16n) & 0xffffn);

  if ((first16 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA 唯一本地地址
  if ((first16 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地地址
  if ((first16 & 0xffc0) === 0xfec0) return true; // fec0::/10 已废弃站点本地地址
  if ((first16 & 0xff00) === 0xff00) return true; // ff00::/8 组播地址
  if (first16 === 0x2001 && second16 === 0x0db8) {
    return true; // 2001:db8::/32 RFC 3849 文档地址
  }
  if (first16 === 0x2001 && second16 === 0x0002 && third16 === 0x0000) {
    return true; // 2001:2::/48 RFC 5180 基准测试段
  }
  if (first16 === 0x2001 && (second16 & 0xfff0) === 0x0010) {
    return true; // 2001:10::/28 RFC 4843 ORCHID 保留段
  }
  if (first16 === 0x2001 && (second16 & 0xfff0) === 0x0020) {
    return true; // 2001:20::/28 RFC 7343 ORCHIDv2 非全球可路由保留段
  }
  return false;
}

export function parseIp(raw: string): ParsedIp | null {
  if (!raw || typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;

  // Unwrap IPv4-mapped IPv6 ::ffff:a.b.c.d
  const mappedMatch = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(trimmed);
  if (mappedMatch) {
    trimmed = mappedMatch[1];
  }

  const v4 = ipv4ToInt(trimmed);
  if (v4 !== null) {
    const normalized = intToIpv4(v4);
    const isPrivate = isPrivateIpv4(v4);
    const prefix24 = intToIpv4(v4 & 0xffffff00);
    return {
      normalized,
      version: 4,
      ipv4Int: v4,
      ipv6Hi: null,
      ipv6Lo: null,
      isPrivate,
      isBogon: isPrivate,
      cidr24: `${prefix24}/24`,
      cidr48: null,
      cidr64: null,
    };
  }

  const v6 = ipv6ToParts(trimmed);
  if (v6) {
    // Also detect ::ffff:x:y canonical form and unwrap to IPv4
    if (v6.hi === 0n && (v6.lo >> 32n) === 0xffffn) {
      const unwrapped = Number(v6.lo & 0xffffffffn) >>> 0;
      const normalized = intToIpv4(unwrapped);
      const isPrivate = isPrivateIpv4(unwrapped);
      return {
        normalized,
        version: 4,
        ipv4Int: unwrapped,
        ipv6Hi: null,
        ipv6Lo: null,
        isPrivate,
        isBogon: isPrivate,
        cidr24: `${intToIpv4(unwrapped & 0xffffff00)}/24`,
        cidr48: null,
        cidr64: null,
      };
    }

    const isPrivate = isPrivateIpv6(v6.hi, v6.lo);
    const g0 = Number((v6.hi >> 48n) & 0xffffn).toString(16);
    const g1 = Number((v6.hi >> 32n) & 0xffffn).toString(16);
    const g2 = Number((v6.hi >> 16n) & 0xffffn).toString(16);
    const g3 = Number(v6.hi & 0xffffn).toString(16);
    return {
      normalized: v6.normalized,
      version: 6,
      ipv4Int: null,
      ipv6Hi: v6.hi,
      ipv6Lo: v6.lo,
      isPrivate,
      isBogon: isPrivate,
      cidr24: null,
      cidr48: `${g0}:${g1}:${g2}::/48`,
      cidr64: `${g0}:${g1}:${g2}:${g3}::/64`,
    };
  }

  return null;
}

/**
 * 判断被查 IP 是否落在 [startAddr, endAddr] 地址范围内。
 */
export function isIpInRange(
  parsed: ParsedIp,
  startAddr: string | null | undefined,
  endAddr: string | null | undefined,
): boolean {
  if (!startAddr || !endAddr) return false;
  const start = parseIp(startAddr);
  const end = parseIp(endAddr);
  if (!start || !end || start.version !== parsed.version || end.version !== parsed.version) {
    return false;
  }
  if (parsed.version === 4) {
    return (
      parsed.ipv4Int !== null &&
      start.ipv4Int !== null &&
      end.ipv4Int !== null &&
      parsed.ipv4Int >= start.ipv4Int &&
      parsed.ipv4Int <= end.ipv4Int
    );
  }
  if (
    parsed.ipv6Hi === null ||
    parsed.ipv6Lo === null ||
    start.ipv6Hi === null ||
    start.ipv6Lo === null ||
    end.ipv6Hi === null ||
    end.ipv6Lo === null
  ) {
    return false;
  }
  const target = (parsed.ipv6Hi << 64n) | parsed.ipv6Lo;
  const loBound = (start.ipv6Hi << 64n) | start.ipv6Lo;
  const hiBound = (end.ipv6Hi << 64n) | end.ipv6Lo;
  return target >= loBound && target <= hiBound;
}

export function getNetworkCacheKey(parsed: ParsedIp): string {
  if (parsed.version === 4 && parsed.cidr24) return `net4:${parsed.cidr24}`;
  if (parsed.version === 6 && parsed.cidr48) return `net6:${parsed.cidr48}`;
  return `net:${parsed.normalized}`;
}

/**
 * 获取单 IP 风险缓存键：
 * - IPv4 使用精确 `/32` 规范地址 `ip4:<normalized>`
 * - IPv6 使用精确 128 位规范地址 `ip6v2:<normalized>`（新前缀彻底隔离旧 `/64` 缓存，防止同 `/64` 内不同主机风控串号）
 */
export function getIpRiskCacheKey(parsed: ParsedIp): string {
  if (parsed.version === 4) return `ip4:${parsed.normalized}`;
  if (parsed.version === 6) return `ip6v2:${parsed.normalized}`;
  return `ip:${parsed.normalized}`;
}

export function ipToReverseArpaName(parsed: ParsedIp): string | null {
  if (!parsed || !parsed.normalized) return null;
  if (parsed.version === 4) {
    if (parsed.ipv4Int === null || !Number.isFinite(parsed.ipv4Int)) return null;
    const u = parsed.ipv4Int >>> 0;
    const a = (u >>> 24) & 255;
    const b = (u >>> 16) & 255;
    const c = (u >>> 8) & 255;
    const d = u & 255;
    if (intToIpv4(u) !== parsed.normalized) return null;
    return `${d}.${c}.${b}.${a}.in-addr.arpa`;
  }
  if (parsed.version === 6) {
    if (parsed.ipv6Hi === null || parsed.ipv6Lo === null) return null;
    if (parsed.ipv6Hi < 0n || parsed.ipv6Lo < 0n) return null;
    if (parsed.ipv6Hi > 0xffffffffffffffffn || parsed.ipv6Lo > 0xffffffffffffffffn) {
      return null;
    }
    const hiHex = parsed.ipv6Hi.toString(16).padStart(16, '0');
    const loHex = parsed.ipv6Lo.toString(16).padStart(16, '0');
    const fullHex = `${hiHex}${loHex}`;
    if (fullHex.length !== 32) return null;
    return `${fullHex.split('').reverse().join('.')}.ip6.arpa`;
  }
  return null;
}

export function getPtrCacheKey(parsed: ParsedIp): string {
  if (parsed.version === 4) return `ptr4:${parsed.normalized}`;
  if (parsed.version === 6) return `ptr6:${parsed.normalized}`;
  return `ptr:${parsed.normalized}`;
}

/** 常用 ISO-3166-1 alpha-2 国家/地区中文名映射 */
export const COUNTRY_NAMES_ZH: Record<string, string> = {
  US: '美国',
  JP: '日本',
  SG: '新加坡',
  HK: '中国香港',
  TW: '中国台湾',
  MO: '中国澳门',
  CN: '中国大陆',
  KR: '韩国',
  GB: '英国',
  UK: '英国',
  DE: '德国',
  FR: '法国',
  NL: '荷兰',
  CA: '加拿大',
  AU: '澳大利亚',
  NZ: '新西兰',
  CH: '瑞士',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  DK: '丹麦',
  IE: '爱尔兰',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  AT: '奥地利',
  BE: '比利时',
  PL: '波兰',
  CZ: '捷克',
  RO: '罗马尼亚',
  BG: '保加利亚',
  UA: '乌克兰',
  RU: '俄罗斯',
  BY: '白俄罗斯',
  TR: '土耳其',
  IL: '以色列',
  AE: '阿联酋',
  SA: '沙特阿拉伯',
  IN: '印度',
  ID: '印度尼西亚',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
  PH: '菲律宾',
  BR: '巴西',
  AR: '阿根廷',
  CL: '智利',
  MX: '墨西哥',
  CO: '哥伦比亚',
  ZA: '南非',
  EG: '埃及',
  NG: '尼日利亚',
  LU: '卢森堡',
  IS: '冰岛',
  EE: '爱沙尼亚',
  LV: '拉脱维亚',
  LT: '立陶宛',
  SK: '斯洛伐克',
  HU: '匈牙利',
  GR: '希腊',
  HR: '克罗地亚',
  RS: '塞尔维亚',
  MD: '摩尔多瓦',
  KZ: '哈萨克斯坦',
  IR: '伊朗',
  KP: '朝鲜',
  SY: '叙利亚',
  CU: '古巴',
  VE: '委内瑞拉',
  PK: '巴基斯坦',
  BD: '孟加拉国',
  KH: '柬埔寨',
  LA: '老挝',
  MM: '缅甸',
  MN: '蒙古',
  SC: '塞舌尔',
  PA: '巴拿马',
  VG: '英属维尔京群岛',
  KY: '开曼群岛',
  ZZ: '未知',
};

export function countryCodeToZh(code: string | null | undefined): string | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!upper || upper === 'NONE' || upper === 'ZZ') return null;
  return COUNTRY_NAMES_ZH[upper] ?? upper;
}

function normalizeIso2Country(code: string | null | undefined): string | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper) || upper === 'ZZ') return null;
  return upper;
}

/**
 * 对比网页端与终端（CLI）的公网出口关系：
 * - 任一端缺失或为私网/回环地址 -> 'unknown'
 * - 规范 IP 完全一致 -> 'exact'
 * - IPv4 vs IPv6 跨协议族，且两端的非空 ASN 与 ISO-2 国家码完全一致 -> 'dual_stack_same_asn'
 * - 其余差异 -> 'different'
 */
export function resolveCliEgressRelation(input: {
  browserIp: string | null | undefined;
  cliIp: string | null | undefined;
  browserAsn?: number | null;
  cliAsn?: number | null;
  browserCountryCode?: string | null;
  cliCountryCode?: string | null;
}): CliEgressRelation {
  const b = input.browserIp ? parseIp(input.browserIp) : null;
  const c = input.cliIp ? parseIp(input.cliIp) : null;
  if (!b || !c || b.isPrivate || c.isPrivate) {
    return 'unknown';
  }
  if (b.normalized === c.normalized) {
    return 'exact';
  }
  if (b.version !== c.version) {
    const bCc = normalizeIso2Country(input.browserCountryCode);
    const cCc = normalizeIso2Country(input.cliCountryCode);
    if (
      typeof input.browserAsn === 'number' &&
      typeof input.cliAsn === 'number' &&
      input.browserAsn > 0 &&
      input.browserAsn === input.cliAsn &&
      bCc &&
      cCc &&
      bCc === cCc
    ) {
      return 'dual_stack_same_asn';
    }
  }
  return 'different';
}
