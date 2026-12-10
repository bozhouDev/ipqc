#!/usr/bin/env node
/**
 * 从 IANA 官方 CC0 RDAP Bootstrap（ipv4.json / ipv6.json）提取五大注册局路由表，
 * 生成纯 TS/JS、零 Node 依赖模块：src/lib/datasets/rdap-bootstrap.ts
 *
 * 用法：
 *   node scripts/build-rdap-bootstrap.mjs
 *   node scripts/build-rdap-bootstrap.mjs --ipv4 /path/ipv4.json --ipv6 /path/ipv6.json --out src/lib/datasets/rdap-bootstrap.ts
 */

import fs from 'node:fs';
import path from 'node:path';

const IANA_IPV4_URL = 'https://data.iana.org/rdap/ipv4.json';
const IANA_IPV6_URL = 'https://data.iana.org/rdap/ipv6.json';
const DEFAULT_OUT = path.join(
  process.cwd(),
  'src/lib/datasets/rdap-bootstrap.ts'
);

const USER_AGENT = 'ipqc-rdap-bootstrap-builder/1.0 (+https://ipqc.cc)';

function parseArgs(argv) {
  const opts = {
    ipv4Path: null,
    ipv6Path: null,
    outPath: DEFAULT_OUT,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ipv4' && argv[i + 1]) opts.ipv4Path = argv[++i];
    else if (argv[i] === '--ipv6' && argv[i + 1]) opts.ipv6Path = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) opts.outPath = argv[++i];
  }
  return opts;
}

async function loadJson(url, localPath) {
  if (localPath) {
    return JSON.parse(fs.readFileSync(localPath, 'utf8'));
  }
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

function identifyRegistry(urls) {
  for (const u of urls) {
    const low = String(u).toLowerCase();
    if (low.includes('arin.net')) return 'arin';
    if (low.includes('db.ripe.net') || low.includes('ripe.net')) return 'ripe';
    if (low.includes('apnic.net')) return 'apnic';
    if (low.includes('lacnic.net')) return 'lacnic';
    if (low.includes('afrinic.net')) return 'afrinic';
  }
  return null;
}

function selectHttpsUrls(urls) {
  const cleaned = urls
    .map((u) => String(u).trim())
    .filter(Boolean)
    .map((u) => (u.endsWith('/') ? u : `${u}/`));
  const httpsOnly = cleaned.filter((u) => u.startsWith('https://'));
  return httpsOnly.length > 0 ? httpsOnly : cleaned;
}

function parseIpv4Int(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val >>> 0;
}

function parseIpv4Cidr(cidr) {
  const [addr, lenStr] = cidr.split('/');
  const ipInt = parseIpv4Int(addr);
  const len = Number(lenStr);
  if (ipInt === null || !Number.isInteger(len) || len < 0 || len > 32) {
    throw new Error(`Invalid IPv4 CIDR in IANA bootstrap: ${cidr}`);
  }
  const mask = len === 0 ? 0 : (~((1 << (32 - len)) - 1)) >>> 0;
  return { cidr, netInt: (ipInt & mask) >>> 0, prefixLen: len };
}

function parseIpv6ToHiLo(raw) {
  const s = raw.trim().toLowerCase();
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((parts.length === 1 && missing !== 0) || (parts.length === 2 && missing < 1)) {
    return null;
  }
  const groups = [
    ...left,
    ...Array.from({ length: parts.length === 2 ? missing : 0 }, () => '0'),
    ...right,
  ];
  let full = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    full = (full << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return full;
}

function parseIpv6Cidr(cidr) {
  const [addr, lenStr] = cidr.split('/');
  const ipBig = parseIpv6ToHiLo(addr);
  const len = Number(lenStr);
  if (ipBig === null || !Number.isInteger(len) || len < 0 || len > 128) {
    throw new Error(`Invalid IPv6 CIDR in IANA bootstrap: ${cidr}`);
  }
  const shift = BigInt(128 - len);
  const mask = len === 0 ? 0n : (((1n << 128n) - 1n) >> shift) << shift;
  return { cidr, netHex: (ipBig & mask).toString(16), prefixLen: len };
}

function extractBootstrapData(v4Json, v6Json) {
  const baseUrls = {
    arin: [],
    ripe: [],
    apnic: [],
    lacnic: [],
    afrinic: [],
  };

  const v4Routes = [];
  for (const [cidrs, urls] of v4Json.services || []) {
    const registry = identifyRegistry(urls);
    if (!registry) continue;
    const httpsUrls = selectHttpsUrls(urls);
    if (baseUrls[registry].length === 0) {
      baseUrls[registry] = httpsUrls;
    }
    for (const cidr of cidrs) {
      const parsed = parseIpv4Cidr(cidr);
      v4Routes.push({ ...parsed, registry });
    }
  }

  const v6Routes = [];
  for (const [cidrs, urls] of v6Json.services || []) {
    const registry = identifyRegistry(urls);
    if (!registry) continue;
    const httpsUrls = selectHttpsUrls(urls);
    if (baseUrls[registry].length === 0) {
      baseUrls[registry] = httpsUrls;
    }
    for (const cidr of cidrs) {
      const parsed = parseIpv6Cidr(cidr);
      v6Routes.push({ ...parsed, registry });
    }
  }

  // 最长前缀优先排序，保证首次命中即最长前缀匹配
  v4Routes.sort((a, b) => b.prefixLen - a.prefixLen || a.netInt - b.netInt);
  v6Routes.sort((a, b) => b.prefixLen - a.prefixLen || a.cidr.localeCompare(b.cidr));

  for (const reg of Object.keys(baseUrls)) {
    if (baseUrls[reg].length === 0) {
      throw new Error(`Missing RDAP base URL for registry: ${reg}`);
    }
  }
  if (v4Routes.length < 200 || v6Routes.length < 25) {
    throw new Error(
      `Unexpectedly small bootstrap table: v4=${v4Routes.length}, v6=${v6Routes.length}`
    );
  }

  const v4Pub = String(v4Json.publication || 'unknown');
  const v6Pub = String(v6Json.publication || 'unknown');
  const version = `iana-cc0:v4=${v4Pub.slice(0, 10)},v6=${v6Pub.slice(0, 10)}`;

  return { version, v4Pub, v6Pub, baseUrls, v4Routes, v6Routes };
}

function renderTypeScriptModule(data) {
  const v4Rows = data.v4Routes
    .map(
      (r) =>
        `  [${r.netInt}, ${r.prefixLen}, '${r.registry}', '${r.cidr}'],`
    )
    .join('\n');

  const v6Rows = data.v6Routes
    .map(
      (r) =>
        `  [0x${r.netHex}n, ${r.prefixLen}, '${r.registry}', '${r.cidr}'],`
    )
    .join('\n');

  return `/**
 * IANA RDAP Bootstrap 路由表（CC0 公共领域数据）。
 * 由 scripts/build-rdap-bootstrap.mjs 从官方源自动生成：
 * - IPv4: https://data.iana.org/rdap/ipv4.json (publication: ${data.v4Pub})
 * - IPv6: https://data.iana.org/rdap/ipv6.json (publication: ${data.v6Pub})
 *
 * 零 Node.js 依赖纯 TypeScript 模块，可供浏览器前端、Serverless 与 ipqc-toolkit 直接复用。
 */

export const RDAP_BOOTSTRAP_VERSION = '${data.version}';

export type RdapRegistry = 'arin' | 'ripe' | 'apnic' | 'lacnic' | 'afrinic';

export interface RdapRegistryResolution {
  registry: RdapRegistry;
  rdapBaseUrls: string[];
  officialUrl: string;
  matchedPrefix: string;
  prefixLength: number;
}

export const RDAP_REGISTRY_BASE_URLS: Readonly<Record<RdapRegistry, readonly string[]>> = {
  arin: ${JSON.stringify(data.baseUrls.arin)},
  ripe: ${JSON.stringify(data.baseUrls.ripe)},
  apnic: ${JSON.stringify(data.baseUrls.apnic)},
  lacnic: ${JSON.stringify(data.baseUrls.lacnic)},
  afrinic: ${JSON.stringify(data.baseUrls.afrinic)},
};

/**
 * 构造五大注册局（及巴西 NIC.br）的官方 Web 查询链接。
 */
export function buildOfficialRegistryUrl(
  registry: RdapRegistry | 'registro_br',
  ip?: string | null
): string {
  const trimmed = typeof ip === 'string' ? ip.trim() : '';
  const encoded = trimmed ? encodeURIComponent(trimmed) : '';
  switch (registry) {
    case 'arin':
      return encoded
        ? \`https://search.arin.net/rdap/?query=\${encoded}\`
        : 'https://search.arin.net/rdap/';
    case 'ripe':
      return encoded
        ? \`https://apps.db.ripe.net/db-web-ui/query?searchtext=\${encoded}\`
        : 'https://apps.db.ripe.net/db-web-ui/query';
    case 'apnic':
      return encoded
        ? \`https://wq.apnic.net/static/search.html?query=\${encoded}\`
        : 'https://wq.apnic.net/static/search.html';
    case 'lacnic':
      return encoded
        ? \`https://rdap.lacnic.net/rdap/ip/\${encoded}\`
        : 'https://query.milacnic.lacnic.net/';
    case 'afrinic':
      return encoded
        ? \`https://afrinic.net/whois?searchtext=\${encoded}\`
        : 'https://afrinic.net/whois';
    case 'registro_br':
      return encoded
        ? \`https://rdap.registro.br/ip/\${encoded}\`
        : 'https://registro.br/tecnologia/ferramentas/whois/';
  }
}

export function buildRdapIpQueryUrl(baseUrl: string, ip: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : \`\${baseUrl}/\`;
  return \`\${normalizedBase}ip/\${encodeURIComponent(ip.trim())}\`;
}

type V4RouteTuple = readonly [netInt: number, prefixLen: number, registry: RdapRegistry, cidr: string];
type V6RouteTuple = readonly [netInt: bigint, prefixLen: number, registry: RdapRegistry, cidr: string];

/** 按前缀长度降序排列的 IPv4 Bootstrap 路由表 */
export const RDAP_IPV4_ROUTES: readonly V4RouteTuple[] = [
${v4Rows}
];

/** 按前缀长度降序排列的 IPv6 Bootstrap 路由表 */
export const RDAP_IPV6_ROUTES: readonly V6RouteTuple[] = [
${v6Rows}
];

const IPV4_RE = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/;

function parseIpv4Int(raw: string): number | null {
  const m = IPV4_RE.exec(raw);
  if (!m) return null;
  for (let i = 1; i <= 4; i++) {
    if (m[i].length > 1 && m[i].startsWith('0')) return null;
  }
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

function intToIpv4(n: number): string {
  const u = n >>> 0;
  return \`\${(u >>> 24) & 255}.\${(u >>> 16) & 255}.\${(u >>> 8) & 255}.\${u & 255}\`;
}

function isNonRoutableIpv4(u: number): boolean {
  const a = (u >>> 24) & 255;
  const b = (u >>> 16) & 255;
  const c = (u >>> 8) & 255;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 RFC 6598 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 RFC 3927 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay (deprecated)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 RFC 2544 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved / broadcast
  return false;
}

function parseIpv6BigInt(raw: string): bigint | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  if (!s.includes(':')) return null;

  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4Int = parseIpv4Int(s.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi16 = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo16 = (v4Int & 0xffff).toString(16);
    s = \`\${s.slice(0, lastColon)}:\${hi16}:\${lo16}\`;
  }

  const parts = s.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const total = left.length + right.length;
  if (parts.length === 1 && total !== 8) return null;
  if (parts.length === 2 && total > 7) return null;

  const missing = parts.length === 2 ? 8 - total : 0;
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return val;
}

function isNonRoutableIpv6(val: bigint): boolean {
  if (val === 0n || val === 1n) return true; // ::/128, ::1/128
  const first16 = Number((val >> 112n) & 0xffffn);
  const second16 = Number((val >> 96n) & 0xffffn);
  if ((first16 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first16 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first16 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((first16 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first16 === 0x2001 && second16 === 0x0db8) return true; // 2001:db8::/32 documentation
  if (first16 === 0x0100 && second16 === 0x0000 && (val >> 64n) === 0x0100000000000000n) {
    return true; // 100::/64 discard-only (RFC 6666)
  }
  return false;
}

function resolveIpv4(ipInt: number, displayIp: string): RdapRegistryResolution | null {
  if (isNonRoutableIpv4(ipInt)) return null;
  let best: V4RouteTuple | null = null;
  for (let i = 0; i < RDAP_IPV4_ROUTES.length; i++) {
    const route = RDAP_IPV4_ROUTES[i];
    const prefixLen = route[1];
    if (best && prefixLen <= best[1]) break;
    const matched =
      prefixLen === 0
        ? true
        : ((ipInt ^ route[0]) >>> (32 - prefixLen)) === 0;
    if (matched) {
      best = route;
      break;
    }
  }
  if (!best) return null;
  const registry = best[2];
  return {
    registry,
    rdapBaseUrls: [...RDAP_REGISTRY_BASE_URLS[registry]],
    officialUrl: buildOfficialRegistryUrl(registry, displayIp),
    matchedPrefix: best[3],
    prefixLength: best[1],
  };
}

function resolveIpv6(val: bigint, displayIp: string): RdapRegistryResolution | null {
  if (isNonRoutableIpv6(val)) return null;
  let best: V6RouteTuple | null = null;
  for (let i = 0; i < RDAP_IPV6_ROUTES.length; i++) {
    const route = RDAP_IPV6_ROUTES[i];
    const prefixLen = route[1];
    if (best && prefixLen <= best[1]) break;
    const shift = BigInt(128 - prefixLen);
    const matched = prefixLen === 0 ? true : (val >> shift) === (route[0] >> shift);
    if (matched) {
      best = route;
      break;
    }
  }
  if (!best) return null;
  const registry = best[2];
  return {
    registry,
    rdapBaseUrls: [...RDAP_REGISTRY_BASE_URLS[registry]],
    officialUrl: buildOfficialRegistryUrl(registry, displayIp),
    matchedPrefix: best[3],
    prefixLength: best[1],
  };
}

/**
 * 基于 IANA RDAP Bootstrap 路由表对公网 IPv4 / IPv6 执行最长前缀匹配。
 * 自动排除 RFC 私网、保留、回环、CGNAT、链路本地、文档与多播地址（返回 null）。
 */
export function resolveRdapRegistry(ip: string): RdapRegistryResolution | null {
  if (!ip || typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!trimmed || trimmed.length > 64) return null;

  const v4Int = parseIpv4Int(trimmed);
  if (v4Int !== null) {
    return resolveIpv4(v4Int, intToIpv4(v4Int));
  }

  const v6Val = parseIpv6BigInt(trimmed);
  if (v6Val === null) return null;

  // 解包 ::ffff:a.b.c.d / ::ffff:0:0/96 IPv4-mapped IPv6
  if ((v6Val >> 32n) === 0xffffn) {
    const unwrapped = Number(v6Val & 0xffffffffn) >>> 0;
    return resolveIpv4(unwrapped, intToIpv4(unwrapped));
  }

  return resolveIpv6(v6Val, trimmed);
}
`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [v4Json, v6Json] = await Promise.all([
    loadJson(IANA_IPV4_URL, opts.ipv4Path),
    loadJson(IANA_IPV6_URL, opts.ipv6Path),
  ]);
  const data = extractBootstrapData(v4Json, v6Json);
  const code = renderTypeScriptModule(data);
  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, code, 'utf8');
  console.log(
    `✓ Generated ${opts.outPath} (${data.version}, v4=${data.v4Routes.length}, v6=${data.v6Routes.length})`
  );
}

main().catch((err) => {
  console.error('❌ Failed to build RDAP bootstrap:', err);
  process.exit(1);
});
