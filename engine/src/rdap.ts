/**
 * 服务端 RDAP 穿透器与脱敏缓存引擎：
 * - 复用 IANA RDAP Bootstrap 路由表与 rdap.registro.br 跳转识别；
 * - 逐跳校验重定向 URL 仅允许官方 RIR HTTPS 域名（防 SSRF）；
 * - 含 response.text() / 流式读取全过程受 4000ms 总超时与 512KB 上限保护；
 * - 每注册局最多 3 并发 + 同 /24（IPv6 /48）在途请求合并；
 * - 正常结果 14 天子网索引（rdap_subnet_lookup）+ 30 天对象缓存（rdap_objects），429 按 Retry-After 或 60~300s 短缓存；
 * - 严格脱敏：绝不存储个人实体、联系方式、vCard 电话邮箱或 remarks 原文，且按当前被查 IP 动态重建 officialUrl。
 */

import type { EngineStorage, RdapObjectRow, RdapSubnetLookupRow } from './db';
import { isIpInRange, type ParsedIp } from './ip-utils';
import {
  InFlightCoalescer,
  parseRetryAfterSeconds,
  readResponseTextBounded,
  RegistrySemaphore,
} from './resilience';
import type {
  KnownRegistryId,
  RegistryCuratedMatch,
  RegistryDirectRegistrant,
  RegistryId,
  RegistryKeywordTags,
  RegistryLookupResult,
} from './types';

export type RdapRegistry = 'arin' | 'ripe' | 'apnic' | 'lacnic' | 'afrinic';

export const RDAP_TOTAL_TIMEOUT_MS = 2200;
export const RDAP_MAX_BYTES = 512 * 1024;
export const RDAP_SUBNET_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const RDAP_OBJECT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RDAP_SANITIZER_VERSION = 2;
const RDAP_MAX_REDIRECTS = 5;

const RDAP_REGISTRY_BASE_URLS: Readonly<Record<RdapRegistry, string>> = {
  arin: 'https://rdap.arin.net/registry/',
  ripe: 'https://rdap.db.ripe.net/',
  apnic: 'https://rdap.apnic.net/',
  lacnic: 'https://rdap.lacnic.net/rdap/',
  afrinic: 'https://rdap.afrinic.net/rdap/',
};

const ALLOWED_RIR_BASE_DOMAINS = [
  'arin.net',
  'ripe.net',
  'apnic.net',
  'lacnic.net',
  'afrinic.net',
  'registro.br',
] as const;

/**
 * 逐跳 SSRF URL 校验：仅允许官方 RIR 域名且必须为无凭据的标准 HTTPS 链接。
 */
export function isAllowedRirRdapUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host) return false;
    return ALLOWED_RIR_BASE_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    );
  } catch {
    return false;
  }
}

export function buildOfficialRegistryUrl(
  registry: KnownRegistryId | 'unknown',
  ip?: string | null,
): string {
  const trimmed = typeof ip === 'string' ? ip.trim() : '';
  const encoded = trimmed ? encodeURIComponent(trimmed) : '';
  switch (registry) {
    case 'arin':
      return encoded
        ? `https://search.arin.net/rdap/?query=${encoded}`
        : 'https://search.arin.net/rdap/';
    case 'ripe':
      return encoded
        ? `https://apps.db.ripe.net/db-web-ui/query?searchtext=${encoded}`
        : 'https://apps.db.ripe.net/db-web-ui/query';
    case 'apnic':
      return encoded
        ? `https://wq.apnic.net/static/search.html?query=${encoded}`
        : 'https://wq.apnic.net/static/search.html';
    case 'lacnic':
      return encoded
        ? `https://rdap.lacnic.net/rdap/ip/${encoded}`
        : 'https://query.milacnic.lacnic.net/';
    case 'afrinic':
      return encoded
        ? `https://afrinic.net/whois?searchtext=${encoded}`
        : 'https://afrinic.net/whois';
    case 'registro_br':
      return encoded
        ? `https://rdap.registro.br/ip/${encoded}`
        : 'https://registro.br/tecnologia/ferramentas/whois/';
    default:
      return '';
  }
}

// IANA RDAP Bootstrap IPv4/IPv6 路由表（与主仓 rdap-bootstrap.ts 保持同源）
const RDAP_IPV4_SLASH8: ReadonlyArray<readonly [firstOctet: number, registry: RdapRegistry]> = [
  [1, 'apnic'], [2, 'ripe'], [3, 'arin'], [4, 'arin'], [5, 'ripe'], [6, 'arin'], [7, 'arin'],
  [8, 'arin'], [9, 'arin'], [11, 'arin'], [12, 'arin'], [13, 'arin'], [14, 'apnic'], [15, 'arin'],
  [16, 'arin'], [17, 'arin'], [18, 'arin'], [19, 'arin'], [20, 'arin'], [21, 'arin'], [22, 'arin'],
  [23, 'arin'], [24, 'arin'], [25, 'ripe'], [26, 'arin'], [27, 'apnic'], [28, 'arin'], [29, 'arin'],
  [30, 'arin'], [31, 'ripe'], [32, 'arin'], [33, 'arin'], [34, 'arin'], [35, 'arin'], [36, 'apnic'],
  [37, 'ripe'], [38, 'arin'], [39, 'apnic'], [40, 'arin'], [41, 'afrinic'], [42, 'apnic'], [43, 'apnic'],
  [44, 'arin'], [45, 'arin'], [46, 'ripe'], [47, 'arin'], [48, 'arin'], [49, 'apnic'], [50, 'arin'],
  [51, 'ripe'], [52, 'arin'], [53, 'ripe'], [54, 'arin'], [55, 'arin'], [56, 'arin'], [57, 'ripe'],
  [58, 'apnic'], [59, 'apnic'], [60, 'apnic'], [61, 'apnic'], [62, 'ripe'], [63, 'arin'], [64, 'arin'],
  [65, 'arin'], [66, 'arin'], [67, 'arin'], [68, 'arin'], [69, 'arin'], [70, 'arin'], [71, 'arin'],
  [72, 'arin'], [73, 'arin'], [74, 'arin'], [75, 'arin'], [76, 'arin'], [77, 'ripe'], [78, 'ripe'],
  [79, 'ripe'], [80, 'ripe'], [81, 'ripe'], [82, 'ripe'], [83, 'ripe'], [84, 'ripe'], [85, 'ripe'],
  [86, 'ripe'], [87, 'ripe'], [88, 'ripe'], [89, 'ripe'], [90, 'ripe'], [91, 'ripe'], [92, 'ripe'],
  [93, 'ripe'], [94, 'ripe'], [95, 'ripe'], [96, 'arin'], [97, 'arin'], [98, 'arin'], [99, 'arin'],
  [100, 'arin'], [101, 'apnic'], [102, 'afrinic'], [103, 'apnic'], [104, 'arin'], [105, 'afrinic'],
  [106, 'apnic'], [107, 'arin'], [108, 'arin'], [109, 'ripe'], [110, 'apnic'], [111, 'apnic'],
  [112, 'apnic'], [113, 'apnic'], [114, 'apnic'], [115, 'apnic'], [116, 'apnic'], [117, 'apnic'],
  [118, 'apnic'], [119, 'apnic'], [120, 'apnic'], [121, 'apnic'], [122, 'apnic'], [123, 'apnic'],
  [124, 'apnic'], [125, 'apnic'], [126, 'apnic'], [128, 'arin'], [129, 'arin'], [130, 'arin'],
  [131, 'arin'], [132, 'arin'], [133, 'apnic'], [134, 'arin'], [135, 'arin'], [136, 'arin'],
  [137, 'arin'], [138, 'arin'], [139, 'arin'], [140, 'arin'], [141, 'ripe'], [142, 'arin'],
  [143, 'arin'], [144, 'arin'], [145, 'ripe'], [146, 'arin'], [147, 'arin'], [148, 'arin'],
  [149, 'arin'], [150, 'apnic'], [151, 'ripe'], [152, 'arin'], [153, 'apnic'], [154, 'afrinic'],
  [155, 'arin'], [156, 'arin'], [157, 'arin'], [158, 'arin'], [159, 'arin'], [160, 'arin'],
  [161, 'arin'], [162, 'arin'], [163, 'apnic'], [164, 'arin'], [165, 'arin'], [166, 'arin'],
  [167, 'arin'], [168, 'arin'], [169, 'arin'], [170, 'arin'], [171, 'apnic'], [172, 'arin'],
  [173, 'arin'], [174, 'arin'], [175, 'apnic'], [176, 'ripe'], [177, 'lacnic'], [178, 'ripe'],
  [179, 'lacnic'], [180, 'apnic'], [181, 'lacnic'], [182, 'apnic'], [183, 'apnic'], [184, 'arin'],
  [185, 'ripe'], [186, 'lacnic'], [187, 'lacnic'], [188, 'ripe'], [189, 'lacnic'], [190, 'lacnic'],
  [191, 'lacnic'], [192, 'arin'], [193, 'ripe'], [194, 'ripe'], [195, 'ripe'], [196, 'afrinic'],
  [197, 'afrinic'], [198, 'arin'], [199, 'arin'], [200, 'lacnic'], [201, 'lacnic'], [202, 'apnic'],
  [203, 'apnic'], [204, 'arin'], [205, 'arin'], [206, 'arin'], [207, 'arin'], [208, 'arin'],
  [209, 'arin'], [210, 'apnic'], [211, 'apnic'], [212, 'ripe'], [213, 'ripe'], [214, 'arin'],
  [215, 'arin'], [216, 'arin'], [217, 'ripe'], [218, 'apnic'], [219, 'apnic'], [220, 'apnic'],
  [221, 'apnic'], [222, 'apnic'], [223, 'apnic'],
];

const V4_SLASH8_MAP = new Map<number, RdapRegistry>(RDAP_IPV4_SLASH8);

const RDAP_IPV6_ROUTES: ReadonlyArray<readonly [netInt: bigint, prefixLen: number, registry: RdapRegistry]> = [
  [0x20011200000000000000000000000000n, 23, 'lacnic'],
  [0x20011800000000000000000000000000n, 23, 'arin'],
  [0x20011a00000000000000000000000000n, 23, 'ripe'],
  [0x20010200000000000000000000000000n, 23, 'apnic'],
  [0x20010400000000000000000000000000n, 23, 'arin'],
  [0x20014000000000000000000000000000n, 23, 'ripe'],
  [0x20014200000000000000000000000000n, 23, 'afrinic'],
  [0x20014400000000000000000000000000n, 23, 'apnic'],
  [0x20014600000000000000000000000000n, 23, 'ripe'],
  [0x20014800000000000000000000000000n, 23, 'arin'],
  [0x20014a00000000000000000000000000n, 23, 'ripe'],
  [0x20014c00000000000000000000000000n, 23, 'ripe'],
  [0x20010600000000000000000000000000n, 23, 'ripe'],
  [0x20010c00000000000000000000000000n, 23, 'apnic'],
  [0x20010e00000000000000000000000000n, 23, 'apnic'],
  [0x26100000000000000000000000000000n, 23, 'arin'],
  [0x26200000000000000000000000000000n, 23, 'arin'],
  [0x20011400000000000000000000000000n, 22, 'ripe'],
  [0x20011c00000000000000000000000000n, 22, 'ripe'],
  [0x20010800000000000000000000000000n, 22, 'ripe'],
  [0x20015000000000000000000000000000n, 20, 'ripe'],
  [0x2001a000000000000000000000000000n, 20, 'apnic'],
  [0x2001b000000000000000000000000000n, 20, 'apnic'],
  [0x20012000000000000000000000000000n, 19, 'ripe'],
  [0x20018000000000000000000000000000n, 19, 'apnic'],
  [0x20030000000000000000000000000000n, 18, 'ripe'],
  [0x24000000000000000000000000000000n, 12, 'apnic'],
  [0x24100000000000000000000000000000n, 12, 'apnic'],
  [0x26000000000000000000000000000000n, 12, 'arin'],
  [0x26300000000000000000000000000000n, 12, 'arin'],
  [0x28000000000000000000000000000000n, 12, 'lacnic'],
  [0x2a000000000000000000000000000000n, 12, 'ripe'],
  [0x2a100000000000000000000000000000n, 12, 'ripe'],
  [0x2c000000000000000000000000000000n, 12, 'afrinic'],
];

export function resolveRdapBootstrapRegistry(parsed: ParsedIp): RdapRegistry | null {
  if (parsed.isPrivate || parsed.isBogon) return null;
  if (parsed.version === 4 && parsed.ipv4Int !== null) {
    const firstOctet = (parsed.ipv4Int >>> 24) & 255;
    return V4_SLASH8_MAP.get(firstOctet) ?? null;
  }
  if (parsed.version === 6 && parsed.ipv6Hi !== null && parsed.ipv6Lo !== null) {
    const val = (parsed.ipv6Hi << 64n) | parsed.ipv6Lo;
    for (const [netInt, prefixLen, reg] of RDAP_IPV6_ROUTES) {
      const shift = BigInt(128 - prefixLen);
      if ((val >> shift) === (netInt >> shift)) {
        return reg;
      }
    }
  }
  return null;
}

// ============================================================================
// 受控机构词库与脱敏清洗（严格词边界，绝不存个人实体或备注原文）
// ============================================================================

interface CuratedEntry {
  canonicalName: string;
  patterns: readonly string[];
  excludePatterns?: readonly string[];
  source: string;
}

const CURATED_CLOUD_ORGS: readonly CuratedEntry[] = [
  { canonicalName: 'Amazon Web Services (AWS)', patterns: ['AMAZON', 'AMAZON WEB SERVICES', 'AMAZON DATA SERVICES', 'AMAZON TECHNOLOGIES', 'AWS'], source: 'AWS IP Ranges / ARIN & RIPE RDAP' },
  { canonicalName: 'Google Cloud (GCP)', patterns: ['GOOGLE LLC', 'GOOGLE CLOUD', 'GOOGLE IRELAND', 'GOOGLE'], excludePatterns: ['GOOGLE FIBER'], source: 'Google Cloud IP Ranges / ARIN & RIPE RDAP' },
  { canonicalName: 'Microsoft Azure', patterns: ['MICROSOFT CORPORATION', 'MICROSOFT AZURE', 'MICROSOFT LIMITED'], source: 'Azure IP Ranges / ARIN RDAP' },
  { canonicalName: 'Oracle Cloud', patterns: ['ORACLE CORPORATION', 'ORACLE CLOUD', 'ORACLE AMERICA'], source: 'OCI IP Ranges / ARIN RDAP' },
  { canonicalName: 'Alibaba Cloud', patterns: ['ALIBABA', 'ALIBABA CLOUD', 'ALIYUN', 'ALIBABA.COM'], source: 'APNIC & ARIN RDAP' },
  { canonicalName: 'Tencent Cloud', patterns: ['TENCENT', 'TENCENT CLOUD', 'SHENZHEN TENCENT'], source: 'APNIC & ARIN RDAP' },
  { canonicalName: 'Huawei Cloud', patterns: ['HUAWEI CLOUD', 'HUAWEI INTERNATIONAL', 'HUAWEI SOFTWARE TECHNOLOGIES'], source: 'APNIC & RIPE RDAP' },
  { canonicalName: 'Vultr (The Constant Company)', patterns: ['VULTR', 'VULTR HOLDINGS', 'THE CONSTANT COMPANY', 'CHOOPA'], source: 'PeeringDB / ARIN RDAP' },
  { canonicalName: 'DigitalOcean', patterns: ['DIGITALOCEAN'], source: 'ARIN RDAP' },
  { canonicalName: 'Hetzner Online', patterns: ['HETZNER', 'HETZNER ONLINE'], source: 'RIPE RDAP' },
  { canonicalName: 'OVHcloud', patterns: ['OVH', 'OVH SAS', 'OVHCLOUD', 'OVH HOSTING', 'OVH US'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'Linode / Akamai Connected Cloud', patterns: ['LINODE', 'AKAMAI CONNECTED CLOUD', 'AKAMAI TECHNOLOGIES'], source: 'ARIN RDAP' },
  { canonicalName: 'Contabo', patterns: ['CONTABO'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'Leaseweb', patterns: ['LEASEWEB'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'Scaleway / Online SAS', patterns: ['SCALEWAY', 'ONLINE SAS', 'ONLINE S.A.S.'], source: 'RIPE RDAP' },
  { canonicalName: 'M247', patterns: ['M247'], source: 'RIPE RDAP' },
  { canonicalName: 'Datacamp / CDN77', patterns: ['DATACAMP', 'DATACAMP LIMITED', 'CDN77'], source: 'RIPE RDAP' },
  { canonicalName: 'Cloudflare', patterns: ['CLOUDFLARE'], source: 'ARIN RDAP' },
  { canonicalName: 'Fastly', patterns: ['FASTLY'], source: 'ARIN RDAP' },
  { canonicalName: 'IBM Cloud / SoftLayer', patterns: ['SOFTLAYER', 'IBM CLOUD'], source: 'ARIN RDAP' },
  { canonicalName: 'IT7 Networks (BandwagonHost)', patterns: ['IT7 NETWORKS', 'BANDWAGONHOST'], source: 'ARIN RDAP' },
  { canonicalName: 'G-Core Labs', patterns: ['G-CORE', 'GCORE'], source: 'RIPE RDAP' },
  { canonicalName: 'netcup', patterns: ['NETCUP'], source: 'RIPE RDAP' },
  { canonicalName: 'HostHatch', patterns: ['HOSTHATCH'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'FranTech / BuyVM', patterns: ['FRANTECH', 'BUYVM'], source: 'ARIN RDAP' },
  { canonicalName: 'ColoCrossing', patterns: ['COLOCROSSING'], source: 'ARIN RDAP' },
  { canonicalName: 'QuadraNet', patterns: ['QUADRANET'], source: 'ARIN RDAP' },
  { canonicalName: 'Hostwinds', patterns: ['HOSTWINDS'], source: 'ARIN RDAP' },
  { canonicalName: 'Psychz Networks', patterns: ['PSYCHZ'], source: 'ARIN RDAP' },
  { canonicalName: 'Kamatera', patterns: ['KAMATERA'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'Selectel', patterns: ['SELECTEL'], source: 'RIPE RDAP' },
  { canonicalName: 'TimeWeb', patterns: ['TIMEWEB'], source: 'RIPE RDAP' },
  { canonicalName: 'Aeza Group', patterns: ['AEZA'], source: 'RIPE RDAP' },
  { canonicalName: 'Fly.io', patterns: ['FLY.IO'], source: 'ARIN RDAP' },
  // 高频代理 / 机房补充名单
  { canonicalName: 'Oxylabs', patterns: ['OXYLABS', 'CLOUD-INTERNET-SERVICES'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'IPRoyal', patterns: ['IPROYAL'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'PacketHub', patterns: ['PACKETHUB'], source: 'RIPE & ARIN RDAP' },
  { canonicalName: 'Eleven Holdings', patterns: ['ELEVEN HOLDINGS', 'HK-ELEVEN'], source: 'APNIC RDAP' },
  { canonicalName: 'Bright Data (Luminati)', patterns: ['BRIGHT DATA', 'LUMINATI'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'Evoxt', patterns: ['EVOXT'], source: 'APNIC & ARIN RDAP' },
  { canonicalName: 'Sharon Networks', patterns: ['SHARON NETWORKS'], source: 'APNIC & ARIN RDAP' },
  { canonicalName: 'MoeDove', patterns: ['MOEDOVE'], source: 'ARIN RDAP' },
  { canonicalName: 'Akile', patterns: ['AKILE', 'AKILECLOUD'], source: 'APNIC RDAP' },
  { canonicalName: 'Bage Cloud', patterns: ['BAGE', 'BAGE CLOUD'], source: 'APNIC & ARIN RDAP' },
  { canonicalName: 'DMIT', patterns: ['DMIT', 'DMIT INC'], source: 'ARIN & APNIC RDAP' },
  { canonicalName: 'Misaka Network', patterns: ['MISAKA', 'MISAKA NETWORK'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'CNSERVERS', patterns: ['CNSERVERS'], source: 'ARIN RDAP' },
  { canonicalName: 'Hostsymbol', patterns: ['HOSTSYMBOL'], source: 'RIPE RDAP' },
  { canonicalName: 'EstNOC', patterns: ['ESTNOC'], source: 'RIPE RDAP' },
  { canonicalName: 'Realcloud', patterns: ['REALCLOUD'], source: 'RIPE RDAP' },
  { canonicalName: 'Tzulo', patterns: ['TZULO'], source: 'ARIN RDAP' },
];

const CURATED_LEASING_ORGS: readonly CuratedEntry[] = [
  { canonicalName: 'IPXO', patterns: ['IPXO', 'IPXO LLC', 'IPXO LIMITED'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'IPv4.Global (Hilco Streambank)', patterns: ['IPV4.GLOBAL', 'IPV4 GLOBAL', 'HILCO STREAMBANK'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'InterLIR', patterns: ['INTERLIR', 'INTERLIR GMBH'], source: 'RIPE RDAP' },
  { canonicalName: 'LogicWeb', patterns: ['LOGICWEB', 'LOGICWEB INC'], source: 'ARIN & RIPE RDAP' },
  { canonicalName: 'IPNetZone', patterns: ['IPNETZONE'], source: 'ARIN RDAP (IPNetZone Leasing)' },
  { canonicalName: 'VeloxMedia', patterns: ['VELOXMEDIA'], source: 'APNIC & ARIN RDAP (VeloxMedia)' },
  {
    canonicalName: 'Internet Utilities NA LLC',
    patterns: ['INTERNET UTILITIES NA LLC', 'INTERNET UTILITIES NA'],
    source: 'ARIN RDAP (16.221.x block verified 2026-12-10)',
  },
];

const HOSTING_KEYWORDS = [
  'DATACENTER', 'DATA-CENTER', 'DATA CENTER', 'HOSTING', 'CLOUD', 'VPS', 'VDS',
  'DEDICATED', 'COLOCATION', 'COLO', 'SERVER', 'SERVERS', 'PROXY', 'VPN', 'TOR',
  'RELAY', 'IDC', 'KVM', 'BAREMETAL', 'BARE-METAL', 'EC2', 'DROPLET',
];

const REMARKS_DISALLOWED_HOSTING_KEYWORDS = new Set(['SERVER', 'SERVERS', 'RELAY']);

const REMARK_BOILERPLATE_PHRASE_RE =
  /\b(?:https?:\/\/\S+|whois\.[a-z0-9.-]+|rdap\.[a-z0-9.-]+|(?:whois|rwhois|rdap|nameserver|name|dns|mail|smtp|time|ntp|ldap)[-\s]+servers?)\b/gi;

const CLAUSE_NEGATION_PREFIX_RE =
  /(?:^|\b)(?:no|not|never|neither|nor|prohibit(?:ed)?|forbid(?:den)?|without)\s+(?:[a-z0-9-]+\s+){0,5}$/i;
const CLAUSE_NEGATION_SUFFIX_RE =
  /^\s+(?:is\s+|are\s+)?(?:prohibited|forbidden|not\s+allowed|not\s+permitted)(?:\b|$)/i;

const ACCESS_KEYWORDS = [
  'CPE', 'BROADBAND', 'DYNAMIC', 'POOL', 'DSL', 'ADSL', 'VDSL', 'FTTH', 'FTTP',
  'FIBER', 'FIBRE', 'RESIDENTIAL', 'CABLE', 'DIALUP', 'DIAL-UP', 'HOME', 'GPON',
  'PPPOE', 'XDSL', 'HSD',
];

const STATIC_KEYWORDS = ['STATIC'];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeUpper(text: string): string {
  return text.toUpperCase().replace(/\s+/g, ' ').trim();
}

function matchesWholeBoundaryPhrase(text: string, phrase: string): boolean {
  const haystack = normalizeUpper(text);
  const needle = normalizeUpper(phrase);
  if (!haystack || !needle) return false;
  const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRegex(needle)}(?:$|[^A-Z0-9])`);
  return re.test(haystack);
}

function sanitizeRemarkLineForKeywords(line: string): string {
  return line.replace(REMARK_BOILERPLATE_PHRASE_RE, ' ').replace(/\s+/g, ' ').trim();
}

function isPhraseNegatedInClause(clause: string, phrase: string): boolean {
  const haystack = normalizeUpper(clause);
  const needle = normalizeUpper(phrase);
  if (!haystack || !needle) return false;
  const re = new RegExp(`(?:^|[^A-Z0-9])(${escapeRegex(needle)})(?:$|[^A-Z0-9])`, 'g');
  let m: RegExpExecArray | null;
  let foundAny = false;
  let hasPositive = false;
  while ((m = re.exec(haystack)) !== null) {
    foundAny = true;
    const innerOffset = m[0].indexOf(m[1]);
    const idx = m.index + (innerOffset >= 0 ? innerOffset : 0);
    const prefix = haystack.slice(Math.max(0, idx - 48), idx);
    const suffix = haystack.slice(idx + m[1].length, idx + m[1].length + 32);
    if (!CLAUSE_NEGATION_PREFIX_RE.test(prefix) && !CLAUSE_NEGATION_SUFFIX_RE.test(suffix)) {
      hasPositive = true;
      break;
    }
  }
  return foundAny && !hasPositive;
}

function matchCuratedOrg(orgName: string | null | undefined): RegistryCuratedMatch | null {
  if (!orgName || !orgName.trim()) return null;
  for (const e of CURATED_CLOUD_ORGS) {
    if (e.excludePatterns?.some((ex) => matchesWholeBoundaryPhrase(orgName, ex))) continue;
    if (e.patterns.some((pat) => matchesWholeBoundaryPhrase(orgName, pat))) {
      return { list: 'cloud_hosting', entry: e.canonicalName, source: e.source };
    }
  }
  for (const e of CURATED_LEASING_ORGS) {
    if (e.excludePatterns?.some((ex) => matchesWholeBoundaryPhrase(orgName, ex))) continue;
    if (e.patterns.some((pat) => matchesWholeBoundaryPhrase(orgName, pat))) {
      return { list: 'ip_leasing', entry: e.canonicalName, source: e.source };
    }
  }
  return null;
}

function collectHitsFromLine(
  text: string,
  keywords: readonly string[],
  options: { exclude?: ReadonlySet<string>; skipNegated?: boolean } = {},
): string[] {
  const out: string[] = [];
  const clauses = options.skipNegated
    ? text.split(/[.;,!?\n/]+/).map((c) => c.trim()).filter(Boolean)
    : [text];
  for (const kw of keywords) {
    if (options.exclude?.has(kw)) continue;
    let matched = false;
    for (const clause of clauses) {
      if (!matchesWholeBoundaryPhrase(clause, kw)) continue;
      if (options.skipNegated && isPhraseNegatedInClause(clause, kw)) continue;
      matched = true;
      break;
    }
    if (matched && !out.includes(kw)) out.push(kw);
  }
  return out;
}

function extractKeywordBreakdown(
  netname: string | null | undefined,
  remarkLines: readonly string[],
): { keywordTags: RegistryKeywordTags; nameHostingKeywords: string[] } {
  const hosting = new Set<string>();
  const access = new Set<string>();
  const staticSet = new Set<string>();
  const nameHostingSet = new Set<string>();

  if (netname && netname.trim()) {
    const cleanedNet = sanitizeRemarkLineForKeywords(netname);
    for (const kw of collectHitsFromLine(cleanedNet, HOSTING_KEYWORDS)) {
      hosting.add(kw);
      nameHostingSet.add(kw);
    }
    for (const kw of collectHitsFromLine(netname, ACCESS_KEYWORDS)) access.add(kw);
    for (const kw of collectHitsFromLine(netname, STATIC_KEYWORDS)) staticSet.add(kw);
  }

  for (const line of remarkLines) {
    const cleaned = sanitizeRemarkLineForKeywords(line);
    if (!cleaned) continue;
    for (const kw of collectHitsFromLine(cleaned, HOSTING_KEYWORDS, {
      exclude: REMARKS_DISALLOWED_HOSTING_KEYWORDS,
      skipNegated: true,
    })) {
      hosting.add(kw);
    }
    for (const kw of collectHitsFromLine(cleaned, ACCESS_KEYWORDS)) access.add(kw);
    for (const kw of collectHitsFromLine(cleaned, STATIC_KEYWORDS)) staticSet.add(kw);
  }

  return {
    keywordTags: {
      hosting: [...hosting],
      access: [...access],
      static: [...staticSet],
      sanitizerVersion: RDAP_SANITIZER_VERSION,
    },
    nameHostingKeywords: [...nameHostingSet],
  };
}

const REGISTRY_SOURCE_LABEL: Record<KnownRegistryId, string> = {
  arin: 'ARIN RDAP',
  ripe: 'RIPE RDAP',
  apnic: 'APNIC RDAP',
  lacnic: 'LACNIC RDAP',
  afrinic: 'AFRINIC RDAP',
  registro_br: 'Registro.br RDAP',
};

const RWHOIS_PATTERN = /\brwhois\b|rwhois:\/\//i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normStr(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function extractVcardProp(props: unknown[], target: string): string | null {
  for (const row of props) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const name = typeof row[0] === 'string' ? row[0].trim().toLowerCase() : '';
    if (name !== target) continue;
    const val = row[3];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) return item.trim();
      }
    }
  }
  return null;
}

function detectEffectiveRegistry(
  initialRegistry: RdapRegistry,
  responseUrl: string | null | undefined,
  payload: Record<string, unknown>,
): KnownRegistryId {
  if (responseUrl) {
    try {
      const host = new URL(responseUrl).hostname.toLowerCase();
      if (host === 'rdap.registro.br' || host.endsWith('.registro.br')) {
        return 'registro_br';
      }
    } catch {
      // ignore
    }
  }
  const port43 = normStr(payload.port43);
  if (port43 && port43.toLowerCase().includes('registro.br')) return 'registro_br';
  if ('nicbr_autnum' in payload) return 'registro_br';
  if (Array.isArray(payload.links)) {
    for (const link of payload.links) {
      if (!isRecord(link)) continue;
      const href = normStr(link.href);
      if (href && href.toLowerCase().includes('rdap.registro.br')) return 'registro_br';
    }
  }
  return initialRegistry;
}

function extractDirectRegistrant(
  payload: Record<string, unknown>,
  registry: KnownRegistryId,
): RegistryDirectRegistrant | null {
  if (!Array.isArray(payload.entities)) return null;
  for (const entity of payload.entities) {
    if (!isRecord(entity)) continue;
    const roles = Array.isArray(entity.roles)
      ? entity.roles.filter((r): r is string => typeof r === 'string').map((r) => r.trim().toLowerCase())
      : [];
    if (!roles.includes('registrant')) continue;
    if (!Array.isArray(entity.vcardArray) || entity.vcardArray.length < 2) continue;
    const props = entity.vcardArray[1];
    if (!Array.isArray(props)) continue;
    const kind = extractVcardProp(props, 'kind')?.toLowerCase() ?? null;
    if (kind !== 'org') continue;
    const orgName = extractVcardProp(props, 'fn') ?? extractVcardProp(props, 'org');
    if (!orgName) continue;
    return {
      name: orgName,
      handle: normStr(entity.handle) ?? '',
      source: REGISTRY_SOURCE_LABEL[registry],
    };
  }
  return null;
}

function collectRemarksTransiently(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (!Array.isArray(payload.remarks)) return out;
  for (const r of payload.remarks) {
    if (!isRecord(r)) continue;
    const title = normStr(r.title);
    if (title) out.push(title);
    if (Array.isArray(r.description)) {
      for (const line of r.description) {
        const s = normStr(line);
        if (s) out.push(s);
      }
    }
  }
  return out;
}

function detectRwhoisHint(payload: Record<string, unknown>, remarkTexts: readonly string[]): boolean {
  const port43 = normStr(payload.port43);
  if (port43 && RWHOIS_PATTERN.test(port43)) return true;
  for (const t of remarkTexts) {
    if (RWHOIS_PATTERN.test(t)) return true;
  }
  const hasRwhoisLink = (links: unknown) => {
    if (!Array.isArray(links)) return false;
    for (const l of links) {
      if (!isRecord(l)) continue;
      const href = normStr(l.href);
      const rel = normStr(l.rel);
      const type = normStr(l.type);
      if (
        (href && RWHOIS_PATTERN.test(href)) ||
        (rel && RWHOIS_PATTERN.test(rel)) ||
        (type && RWHOIS_PATTERN.test(type))
      ) {
        return true;
      }
    }
    return false;
  };
  if (hasRwhoisLink(payload.links)) return true;
  if (Array.isArray(payload.entities)) {
    for (const ent of payload.entities) {
      if (isRecord(ent) && hasRwhoisLink(ent.links)) return true;
    }
  }
  return false;
}

export interface SanitizedRdapObject {
  registry: KnownRegistryId;
  handle: string;
  startAddr: string | null;
  endAddr: string | null;
  name: string | null;
  rawType: string | null;
  rdapStatus: string[];
  directRegistrant: RegistryDirectRegistrant | null;
  curatedMatch: RegistryCuratedMatch | null;
  keywordTags: RegistryKeywordTags;
  nameHostingKeywords: string[];
  sanitizerVersion: number;
  rwhoisHint: boolean;
}

export function sanitizeRdapPayloadForEngine(
  payload: unknown,
  context: {
    ip: string;
    initialRegistry: RdapRegistry;
    responseUrl?: string | null;
  },
): SanitizedRdapObject | null {
  if (!isRecord(payload)) return null;
  const objClass = normStr(payload.objectClassName)?.toLowerCase() ?? null;
  if (objClass && objClass !== 'ip network') {
    return null;
  }
  const registry = detectEffectiveRegistry(context.initialRegistry, context.responseUrl, payload);
  const startAddr = normStr(payload.startAddress);
  const endAddr = normStr(payload.endAddress);
  const name = normStr(payload.name);
  const rawType = normStr(payload.type);
  const handle =
    normStr(payload.handle) ??
    (startAddr && endAddr ? `${registry}:${startAddr}-${endAddr}` : `${registry}:ip:${context.ip}`);
  const rdapStatus = Array.isArray(payload.status)
    ? payload.status.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean)
    : [];
  const directRegistrant = extractDirectRegistrant(payload, registry);
  const curatedMatch = directRegistrant ? matchCuratedOrg(directRegistrant.name) : null;
  const remarkTexts = collectRemarksTransiently(payload);
  const { keywordTags, nameHostingKeywords } = extractKeywordBreakdown(name, remarkTexts);
  const rwhoisHint = detectRwhoisHint(payload, remarkTexts);

  return {
    registry,
    handle,
    startAddr,
    endAddr,
    name,
    rawType,
    rdapStatus,
    directRegistrant,
    curatedMatch,
    keywordTags,
    nameHostingKeywords,
    sanitizerVersion: RDAP_SANITIZER_VERSION,
    rwhoisHint,
  };
}

function toLookupResult(obj: SanitizedRdapObject | RdapObjectRow, targetIp: string): RegistryLookupResult {
  const isRow = 'start_addr' in obj;
  const registry = obj.registry as KnownRegistryId;
  const start = isRow ? obj.start_addr : obj.startAddr;
  const end = isRow ? obj.end_addr : obj.endAddr;
  const rawKeywordTags = isRow ? obj.keyword_tags : obj.keywordTags;
  const nameHostingKeywords = isRow
    ? extractKeywordBreakdown(obj.name, []).nameHostingKeywords
    : obj.nameHostingKeywords;
  const sanitizerVersion = rawKeywordTags?.sanitizerVersion ?? (isRow ? 1 : obj.sanitizerVersion);
  return {
    registry,
    status: 'ok',
    handle: obj.handle,
    name: obj.name,
    rawType: isRow ? obj.raw_type : obj.rawType,
    rdapStatus: isRow ? obj.rdap_status : obj.rdapStatus,
    range: start && end ? { start, end } : null,
    directRegistrant: isRow ? obj.direct_registrant : obj.directRegistrant,
    curatedMatch: isRow ? obj.curated_match : obj.curatedMatch,
    keywordTags: {
      hosting: rawKeywordTags?.hosting ?? [],
      access: rawKeywordTags?.access ?? [],
      static: rawKeywordTags?.static ?? [],
      ...(typeof sanitizerVersion === 'number' ? { sanitizerVersion } : {}),
    },
    nameHostingKeywords,
    sanitizerVersion,
    rwhoisHint: isRow ? obj.rwhois_hint : obj.rwhoisHint,
    // 按当前被查 IP 动态重建官方链接，绝不串号
    officialUrl: buildOfficialRegistryUrl(registry, targetIp),
  };
}

function makeUnavailable(
  registry: RegistryId,
  ip: string,
  reason: string,
  status: 'unavailable' | 'unsupported' = 'unavailable',
): RegistryLookupResult {
  return {
    registry,
    status,
    handle: null,
    name: null,
    rawType: null,
    rdapStatus: [],
    range: null,
    directRegistrant: null,
    curatedMatch: null,
    keywordTags: { hosting: [], access: [], static: [] },
    rwhoisHint: false,
    officialUrl: buildOfficialRegistryUrl(registry, ip),
    reason,
  };
}

const registrySemaphore = new RegistrySemaphore(3);
const rdapCoalescer = new InFlightCoalescer();

export interface ServerRdapOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

const FALLBACK_RIR_ORDER: readonly RdapRegistry[] = ['arin', 'ripe', 'apnic', 'lacnic'];

function detectRegistryFromHost(rawUrl: string): RdapRegistry | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
    if (host === 'arin.net' || host.endsWith('.arin.net')) return 'arin';
    if (host === 'ripe.net' || host.endsWith('.ripe.net')) return 'ripe';
    if (host === 'apnic.net' || host.endsWith('.apnic.net')) return 'apnic';
    if (host === 'lacnic.net' || host.endsWith('.lacnic.net')) return 'lacnic';
    if (host === 'afrinic.net' || host.endsWith('.afrinic.net')) return 'afrinic';
    return null;
  } catch {
    return null;
  }
}

type SingleRegistryOutcome =
  | { ok: true; obj: SanitizedRdapObject }
  | { ok: false; kind: 'http_404' | 'http_429' | 'http_err' | 'error'; registry: RdapRegistry; reason: string; retrySec?: number };

async function querySingleRegistry(
  targetRegistry: RdapRegistry,
  parsed: ParsedIp,
  deadlineMs: number,
  fetchImpl: typeof fetch,
  maxBytes: number,
  attemptOptions?: {
    attemptCapMs?: number;
    avoidRedirectRegistries?: ReadonlySet<RdapRegistry>;
  },
): Promise<SingleRegistryOutcome> {
  return registrySemaphore.withSlot(
    targetRegistry,
    async () => {
      const remMs = deadlineMs - Date.now();
      if (remMs <= 50) {
        return {
          ok: false,
          kind: 'error',
          registry: targetRegistry,
          reason: '注册局查询超时',
        };
      }
      const budgetMs = attemptOptions?.attemptCapMs
        ? Math.min(remMs, attemptOptions.attemptCapMs)
        : remMs;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), budgetMs);
      if (typeof timer === 'object' && 'unref' in timer) timer.unref();
      let currentUrl = `${RDAP_REGISTRY_BASE_URLS[targetRegistry]}ip/${encodeURIComponent(parsed.normalized)}`;

      try {
        let response: Response | null = null;
        for (let hop = 0; hop <= RDAP_MAX_REDIRECTS; hop += 1) {
          if (!isAllowedRirRdapUrl(currentUrl)) {
            throw new Error(`SSRF blocked non-RIR URL: ${currentUrl}`);
          }
          const res = await fetchImpl(currentUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/rdap+json, application/json',
              'User-Agent': 'ipqc-engine/1.0 (+https://ipqc.cc)',
            },
            redirect: 'manual',
            signal: controller.signal,
          });

          if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get('location');
            if (!location) {
              throw new Error(`RDAP redirect ${res.status} without Location`);
            }
            const nextUrl = new URL(location, currentUrl).toString();
            if (!isAllowedRirRdapUrl(nextUrl)) {
              throw new Error(`SSRF blocked redirect target: ${nextUrl}`);
            }
            const redirectReg = detectRegistryFromHost(nextUrl);
            if (
              redirectReg &&
              attemptOptions?.avoidRedirectRegistries?.has(redirectReg)
            ) {
              return {
                ok: false,
                kind: 'error',
                registry: targetRegistry,
                reason: '注册局暂时不可达',
              };
            }
            currentUrl = nextUrl;
            continue;
          }

          response = res;
          break;
        }

        if (!response) {
          throw new Error('RDAP too many redirects');
        }

        if (response.status === 429) {
          const retrySec = parseRetryAfterSeconds(response.headers.get('retry-after'), 60, 300, 120);
          return {
            ok: false,
            kind: 'http_429',
            registry: targetRegistry,
            retrySec,
            reason: `注册局限速（HTTP 429，退避 ${retrySec} 秒）`,
          };
        }

        if (response.status === 404) {
          return {
            ok: false,
            kind: 'http_404',
            registry: targetRegistry,
            reason: '注册局返回 HTTP 404',
          };
        }

        if (!response.ok) {
          return {
            ok: false,
            kind: 'http_err',
            registry: targetRegistry,
            reason: `注册局返回 HTTP ${response.status}`,
          };
        }

        const { text } = await readResponseTextBounded(response, maxBytes, controller);
        const parsedJson: unknown = JSON.parse(text);
        const sanitized = sanitizeRdapPayloadForEngine(parsedJson, {
          ip: parsed.normalized,
          initialRegistry: targetRegistry,
          responseUrl: response.url || currentUrl,
        });

        if (!sanitized) {
          return {
            ok: false,
            kind: 'error',
            registry: targetRegistry,
            reason: '注册局返回格式异常',
          };
        }

        return { ok: true, obj: sanitized };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'RDAP 查询失败';
        const reason =
          err instanceof Error && err.name === 'AbortError'
            ? '注册局查询超时（2200ms）'
            : msg.includes('SSRF')
              ? '注册局跳转地址校验未通过'
              : msg.includes('exceeds')
                ? '注册局响应体超过 512KB 安全上限'
                : '注册局暂时不可达';
        return { ok: false, kind: 'error', registry: targetRegistry, reason };
      } finally {
        clearTimeout(timer);
      }
    },
    deadlineMs,
  );
}

async function persistRdapSuccess(
  storage: EngineStorage,
  writeKey: string,
  sanitized: SanitizedRdapObject,
  nowIso: string,
): Promise<void> {
  const objRow: RdapObjectRow = {
    handle: sanitized.handle,
    registry: sanitized.registry,
    start_addr: sanitized.startAddr,
    end_addr: sanitized.endAddr,
    name: sanitized.name,
    raw_type: sanitized.rawType,
    rdap_status: sanitized.rdapStatus,
    direct_registrant: sanitized.directRegistrant,
    curated_match: sanitized.curatedMatch,
    keyword_tags: sanitized.keywordTags,
    rwhois_hint: sanitized.rwhoisHint,
    fetched_at: nowIso,
    expires_at: new Date(Date.now() + RDAP_OBJECT_TTL_MS).toISOString(),
  };
  const subnetRow: RdapSubnetLookupRow = {
    subnet_key: writeKey,
    handle: sanitized.handle,
    status: 'ok',
    reason: null,
    registry: sanitized.registry,
    queried_at: nowIso,
    expires_at: new Date(Date.now() + RDAP_SUBNET_TTL_MS).toISOString(),
  };
  await Promise.all([
    storage.setRdapObject(objRow),
    storage.setRdapSubnetLookup(subnetRow),
  ]);
}

async function executeLiveRdapQuery(
  parsed: ParsedIp,
  initialRegistry: RdapRegistry,
  writeKey: string,
  storage: EngineStorage,
  deadlineMs: number,
  fetchImpl: typeof fetch,
  maxBytes: number,
): Promise<{ ok: true; obj: SanitizedRdapObject } | { ok: false; registry: RdapRegistry; reason: string }> {
  const nowIso = new Date().toISOString();
  const primaryAttemptOptions =
    initialRegistry === 'afrinic' && deadlineMs - Date.now() > 1500
      ? { attemptCapMs: 1100 }
      : undefined;
  let primary: SingleRegistryOutcome;
  try {
    primary = await querySingleRegistry(
      initialRegistry,
      parsed,
      deadlineMs,
      fetchImpl,
      maxBytes,
      primaryAttemptOptions,
    );
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError' ? '注册局查询超时' : '注册局暂时不可达';
    primary = { ok: false, kind: 'error', registry: initialRegistry, reason };
  }

  if (primary.ok) {
    await persistRdapSuccess(storage, writeKey, primary.obj, nowIso);
    return { ok: true, obj: primary.obj };
  }

  // 当首选 RIR 非限速失败（HTTP 404 / 连接或握手异常）且剩余预算 > 600ms 时，按候选 RIR 顺序回退（并避开已失败注册局）
  const failedRegistries = new Set<RdapRegistry>([initialRegistry]);
  if (primary.kind !== 'http_429' && deadlineMs - Date.now() > 600) {
    const candidates = FALLBACK_RIR_ORDER.filter((r) => r !== initialRegistry);
    for (const candidate of candidates) {
      if (deadlineMs - Date.now() <= 550) break;
      try {
        const fb = await querySingleRegistry(
          candidate,
          parsed,
          deadlineMs,
          fetchImpl,
          maxBytes,
          { avoidRedirectRegistries: failedRegistries },
        );
        if (
          fb.ok &&
          fb.obj.startAddr &&
          fb.obj.endAddr &&
          isIpInRange(parsed, fb.obj.startAddr, fb.obj.endAddr)
        ) {
          await persistRdapSuccess(storage, writeKey, fb.obj, nowIso);
          return { ok: true, obj: fb.obj };
        }
        failedRegistries.add(candidate);
      } catch {
        failedRegistries.add(candidate);
      }
    }
  }

  if (primary.kind === 'http_429' || primary.kind === 'http_404' || primary.kind === 'http_err') {
    const ttlMs = primary.kind === 'http_429' ? (primary.retrySec ?? 120) * 1000 : 60_000;
    await storage.setRdapSubnetLookup({
      subnet_key: writeKey,
      handle: null,
      status: 'unavailable',
      reason: primary.reason,
      registry: initialRegistry,
      queried_at: nowIso,
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
    });
  }

  return { ok: false, registry: primary.registry, reason: primary.reason };
}

export async function lookupServerRdap(
  parsed: ParsedIp,
  storage: EngineStorage,
  options: ServerRdapOptions = {},
): Promise<RegistryLookupResult> {
  if (parsed.isPrivate || parsed.isBogon) {
    return makeUnavailable('unknown', parsed.normalized, '内网或保留地址不支持 RDAP 查询', 'unsupported');
  }

  const initialRegistry = resolveRdapBootstrapRegistry(parsed);
  if (!initialRegistry) {
    return makeUnavailable('unknown', parsed.normalized, '无法定位所属 RIR 注册局', 'unsupported');
  }

  // 在进入并发排队前即锁定请求级绝对截止时间（确保排队等待也扣在总预算内）
  const deadlineMs = Date.now() + Math.max(100, options.timeoutMs ?? RDAP_TOTAL_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxBytes = options.maxBytes ?? RDAP_MAX_BYTES;

  const subnetKey =
    parsed.version === 4 && parsed.cidr24
      ? `v4:${parsed.cidr24}`
      : parsed.version === 6 && parsed.cidr48
        ? `v6:${parsed.cidr48}`
        : `ip:${parsed.normalized}`;
  const exactSubnetKey = `ip:${parsed.normalized}`;

  let subnetRangeMismatch = false;
  // 1. 读 rdap_subnet_lookup + rdap_objects 缓存（校验 sanitizerVersion=2 与实际 IP 覆盖范围）
  const cachedSubnet = await storage.getRdapSubnetLookup(subnetKey);
  if (cachedSubnet) {
    if (cachedSubnet.status === 'ok' && cachedSubnet.handle) {
      const cachedObj = await storage.getRdapObject(cachedSubnet.handle);
      if (
        cachedObj &&
        cachedObj.registry === cachedSubnet.registry &&
        (cachedObj.keyword_tags?.sanitizerVersion ?? 0) >= RDAP_SANITIZER_VERSION
      ) {
        if (isIpInRange(parsed, cachedObj.start_addr, cachedObj.end_addr)) {
          return toLookupResult(cachedObj, parsed.normalized);
        }
        subnetRangeMismatch = true;
      }
    } else if (cachedSubnet.status !== 'ok') {
      return makeUnavailable(
        cachedSubnet.registry,
        parsed.normalized,
        cachedSubnet.reason || '注册局近期限速或暂不可用',
        cachedSubnet.status === 'unsupported' ? 'unsupported' : 'unavailable',
      );
    }
  }

  if (subnetRangeMismatch && exactSubnetKey !== subnetKey) {
    const exactCached = await storage.getRdapSubnetLookup(exactSubnetKey);
    if (exactCached?.status === 'ok' && exactCached.handle) {
      const exactObj = await storage.getRdapObject(exactCached.handle);
      if (
        exactObj &&
        exactObj.registry === exactCached.registry &&
        (exactObj.keyword_tags?.sanitizerVersion ?? 0) >= RDAP_SANITIZER_VERSION &&
        isIpInRange(parsed, exactObj.start_addr, exactObj.end_addr)
      ) {
        return toLookupResult(exactObj, parsed.normalized);
      }
    }
  }

  const targetKey = subnetRangeMismatch ? exactSubnetKey : subnetKey;

  // 2. 同 /24 (或 /48) 在途并发合并；若返回的网段不覆盖当前等待者 IP（如并发查同 /24 不同 /29），回退精确 IP 独立补查
  const liveObj = await rdapCoalescer.run(targetKey, () =>
    executeLiveRdapQuery(parsed, initialRegistry, targetKey, storage, deadlineMs, fetchImpl, maxBytes),
  );

  if (liveObj.ok) {
    if (isIpInRange(parsed, liveObj.obj.startAddr, liveObj.obj.endAddr)) {
      return toLookupResult(liveObj.obj, parsed.normalized);
    }
    if (exactSubnetKey !== targetKey && deadlineMs - Date.now() > 250) {
      const exactRes = await rdapCoalescer.run(exactSubnetKey, () =>
        executeLiveRdapQuery(parsed, initialRegistry, exactSubnetKey, storage, deadlineMs, fetchImpl, maxBytes),
      );
      if (exactRes.ok && isIpInRange(parsed, exactRes.obj.startAddr, exactRes.obj.endAddr)) {
        return toLookupResult(exactRes.obj, parsed.normalized);
      }
      if (!exactRes.ok) {
        return makeUnavailable(exactRes.registry, parsed.normalized, exactRes.reason, 'unavailable');
      }
    }
    return makeUnavailable(liveObj.obj.registry, parsed.normalized, '注册局返回网段范围与目标 IP 不匹配', 'unavailable');
  }
  return makeUnavailable(liveObj.registry, parsed.normalized, liveObj.reason, 'unavailable');
}
