import { parseIp, type ParsedIp } from '@/lib/datasets/ip-utils';
import { getDatasetStore, type OfflineLookupResult } from '@/lib/datasets/store';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  isRateLimitExceeded,
  jsonNoStore,
} from '@/lib/server/security';
import type {
  BoostExitKind,
  BoostExitReputationReason,
  BoostProxyHeaderSignal,
  BoostSafetyApiResponse,
  BoostSafetyLevel,
} from '@/lib/tools/network-boost-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NONCE_RE = /^[a-zA-Z0-9_-]{8,48}$/;
const SAFETY_CALLER_LIMIT_PER_MIN = 60;
const SAFETY_GLOBAL_LIMIT_PER_MIN = 3000;
const SAFETY_WINDOW_MS = 60_000;

/** 已知自身 CDN / 常见托管边缘反代标识（在 Via 头中严格剔除，严禁误报为透明代理） */
const KNOWN_CDN_VIA_TOKEN_RE =
  /\b(?:cloudflare|cf-[a-z0-9_-]*|fastly|akamai|cloudfront|google|gfe|vercel|netlify|fly\.io|railway|render|traefik|caddy|nginx|envoy|aws|azure|alicloud|aliyun|tencent|qcloud|cdn)\b/i;

/** 明确指向外部企业/透明中间代理的专用头名称 */
const ENTERPRISE_PROXY_EXACT_HEADERS = new Set([
  'proxy-connection',
  'x-proxy-id',
  'x-proxy-connection',
  'x-proxyuser-ip',
  'x-bluecoat-via',
  'x-squid-error',
  'x-authenticated-user',
]);

const ENTERPRISE_PROXY_PREFIX_RE =
  /^x-(?:zscaler|netskope|forcepoint|sangfor|fortinet|sophos)-/i;

const MOBILE_ASN_HINT_RE =
  /\b(?:mobile|wireless|cellular|lte|5g|cmcc|china\s+mobile|t-mobile|vodafone|verizon\s+wireless|at&t\s+mobility|orange\s+mobile|ntt\s+docomo|softbank\s+mobile|kddi)\b|移动/i;

function stripForwardedAddressToken(raw: string): string {
  let token = raw.trim();
  if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
    token = token.slice(1, -1).trim();
  }
  if (token.startsWith('[')) {
    const closeIdx = token.indexOf(']');
    if (closeIdx > 1) {
      return token.slice(1, closeIdx);
    }
  }
  // IPv4:port 形式剥离端口
  const v4Port = token.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (v4Port) return v4Port[1];
  return token;
}

function isLoopbackIp(parsed: ParsedIp | null): boolean {
  if (!parsed) return false;
  if (parsed.version === 4) {
    return parsed.normalized.startsWith('127.');
  }
  return parsed.normalized === '::1';
}

function detectViaSignal(headers: Headers): boolean {
  const raw = headers.get('via');
  if (!raw || !raw.trim()) return false;
  const hops = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const hop of hops) {
    if (!KNOWN_CDN_VIA_TOKEN_RE.test(hop)) {
      return true;
    }
  }
  return false;
}

function detectForwardedSignal(headers: Headers): boolean {
  const raw = headers.get('forwarded');
  if (!raw || !raw.trim()) return false;
  const hops = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (hops.length === 0) return false;

  const cfConnectingRaw = headers.get('cf-connecting-ip')?.trim() ?? '';
  const cfConnectingNorm = cfConnectingRaw ? (parseIp(cfConnectingRaw)?.normalized ?? null) : null;

  // 多跳 Forwarded 直接视为存在外部转发链
  if (hops.length >= 2) return true;

  const hop = hops[0];
  const forMatch = hop.match(/(?:^|;)\s*for=([^;]+)/i);
  const byMatch = hop.match(/(?:^|;)\s*by=([^;]+)/i);
  const byValue = byMatch ? stripForwardedAddressToken(byMatch[1]) : '';
  const hasExternalBy = Boolean(
    byValue &&
      !KNOWN_CDN_VIA_TOKEN_RE.test(byValue) &&
      !isLoopbackIp(parseIp(byValue)),
  );
  if (hasExternalBy) return true;

  if (!forMatch) {
    // 缺少标准 for= 参数但带了 Forwarded 头
    return !KNOWN_CDN_VIA_TOKEN_RE.test(hop);
  }

  const forToken = stripForwardedAddressToken(forMatch[1]);
  const parsedFor = parseIp(forToken);

  // 忽略单跳回环或与自身 CF-Connecting-IP 相同的单跳反代值
  if (isLoopbackIp(parsedFor)) return false;
  if (parsedFor && cfConnectingNorm && parsedFor.normalized === cfConnectingNorm) {
    return false;
  }

  return true;
}

function detectEnterpriseProxySignal(headers: Headers): boolean {
  for (const [rawKey, value] of headers.entries()) {
    if (!value || !value.trim()) continue;
    const key = rawKey.toLowerCase();
    if (ENTERPRISE_PROXY_EXACT_HEADERS.has(key) || ENTERPRISE_PROXY_PREFIX_RE.test(key)) {
      return true;
    }
  }
  return false;
}

function detectMultiHopXffSignal(headers: Headers): boolean {
  const xff = headers.get('x-forwarded-for');
  if (!xff || !xff.trim()) return false;
  const publicIps = new Set<string>();
  for (const segment of xff.split(',')) {
    const parsed = parseIp(segment.trim());
    if (parsed && !parsed.isPrivate && !parsed.isBogon) {
      publicIps.add(parsed.normalized);
    }
  }
  return publicIps.size >= 2;
}

function detectExternalProxySignals(headers: Headers): BoostProxyHeaderSignal[] {
  const signals: BoostProxyHeaderSignal[] = [];
  if (detectViaSignal(headers)) signals.push('via_header');
  if (detectForwardedSignal(headers)) signals.push('forwarded_header');
  if (detectEnterpriseProxySignal(headers)) signals.push('enterprise_proxy_header');
  if (detectMultiHopXffSignal(headers)) signals.push('multi_hop_xff');
  return signals;
}

function normalizeCountry(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1') {
    return code;
  }
  return null;
}

function classifyExitKind(lookup: OfflineLookupResult): BoostExitKind {
  if (
    lookup.cloud.isVpn ||
    lookup.cloud.isRelay ||
    lookup.cloud.isWarp ||
    lookup.ownLibrary?.vpnEntry?.matched
  ) {
    return 'vpn_or_relay';
  }
  if (
    lookup.cloud.isDatacenter ||
    lookup.asn.category === 'hosting' ||
    lookup.asn.networkRole === 'datacenter'
  ) {
    return 'datacenter';
  }
  if (
    lookup.asn.category === 'mobile' ||
    lookup.asn.networkRole === 'mobile' ||
    (lookup.asn.org && MOBILE_ASN_HINT_RE.test(lookup.asn.org))
  ) {
    return 'mobile';
  }
  if (lookup.asn.asn !== null || lookup.asn.category === 'isp') {
    return 'isp';
  }
  return 'unknown';
}

function classifyOfflineExitReputation(
  parsed: ParsedIp,
  lookup: OfflineLookupResult,
  cfCountry: string | null,
): BoostSafetyApiResponse['exit'] {
  const countryCode = normalizeCountry(
    cfCountry ?? lookup.geo.countryCode ?? lookup.secondaryGeoCountry ?? null,
  );

  if (parsed.isPrivate || parsed.isBogon) {
    return {
      level: 'unknown',
      reason: 'private_or_local',
      exitKind: 'unknown',
      countryCode,
    };
  }

  if (!lookup.datasetsLoaded) {
    return {
      level: 'unknown',
      reason: 'datasets_unavailable',
      exitKind: 'unknown',
      countryCode,
    };
  }

  const exitKind = classifyExitKind(lookup);
  let level: BoostSafetyLevel = 'ok';
  let reason: BoostExitReputationReason = 'clean';

  if (lookup.risk.inSpamhausDrop || lookup.asn.inAsnDrop) {
    level = 'risk';
    reason = 'spamhaus_drop';
  } else if (lookup.risk.isTorExit) {
    level = 'risk';
    reason = 'tor_exit';
  } else if (lookup.ownLibrary?.openProxy?.matched) {
    level = 'risk';
    reason = 'open_proxy';
  } else if (lookup.risk.ipsumHits >= 3) {
    level = 'risk';
    reason = 'abuse_multi';
  } else if (
    (lookup.risk.ipsumHits >= 1 && lookup.risk.ipsumHits <= 2) ||
    lookup.risk.inBitwire ||
    lookup.risk.inBlocklistDe ||
    lookup.risk.isBotProxy
  ) {
    level = 'warn';
    reason = 'abuse_mild';
  } else if (lookup.neighbor24.highConfidenceCount >= 8) {
    level = 'warn';
    reason = 'shared_neighbor_noise';
  }

  return {
    level,
    reason,
    exitKind,
    countryCode,
  };
}

/**
 * 极轻只读安全校验接口（GET /api/network-boost/safety?n=<nonce>）：
 * - 回显随机校验串 n，供浏览器端核对传输链路防篡改与异常跳转；
 * - 严格白名单过滤自身 CDN/Nginx 反代头，仅返回 4 类外部中间代理枚举（零原始头值）；
 * - 纯内存离线索引查询客户端出口信誉，0 外网请求，严禁回传 IP / ASN / 城市 / 坐标。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);

  // 严禁接受 ?ip= 参数，防止被滥用为免费第三方 IP 查询接口
  if (url.searchParams.has('ip')) {
    return jsonNoStore(
      { ok: false, error: 'Unsupported parameter: ip' },
      { status: 400 },
    );
  }

  const nonce = url.searchParams.get('n') ?? '';
  if (!NONCE_RE.test(nonce)) {
    return jsonNoStore(
      { ok: false, error: 'Invalid or missing nonce parameter n' },
      { status: 400 },
    );
  }

  // O(1) 全局只读预检，与 heavy:* 桶完全隔离
  if (isRateLimitExceeded('safety:global', SAFETY_GLOBAL_LIMIT_PER_MIN, SAFETY_WINDOW_MS)) {
    return jsonNoStore(
      { ok: false, error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': '5' } },
    );
  }

  const callerId = getRateLimitIdentity(request.headers);
  const callerCheck = checkRateLimit(
    `safety:caller:${callerId}`,
    SAFETY_CALLER_LIMIT_PER_MIN,
    SAFETY_WINDOW_MS,
  );
  if (!callerCheck.allowed) {
    return jsonNoStore(
      { ok: false, error: 'Rate limit exceeded' },
      {
        status: 429,
        headers: { 'Retry-After': String(callerCheck.retryAfterSec) },
      },
    );
  }

  const globalCheck = checkRateLimit(
    'safety:global',
    SAFETY_GLOBAL_LIMIT_PER_MIN,
    SAFETY_WINDOW_MS,
  );
  if (!globalCheck.allowed) {
    return jsonNoStore(
      { ok: false, error: 'Global rate limit exceeded' },
      {
        status: 429,
        headers: { 'Retry-After': String(globalCheck.retryAfterSec) },
      },
    );
  }

  const proxySignals = detectExternalProxySignals(request.headers);
  const extracted = extractClientIp(request.headers);
  const lookup = getDatasetStore().lookup(extracted.parsed);
  const exit = classifyOfflineExitReputation(extracted.parsed, lookup, extracted.cfCountry);

  const payload: BoostSafetyApiResponse = {
    ok: true,
    nonce,
    transport: {
      proxySignals,
    },
    exit,
    datasetsLoaded: lookup.datasetsLoaded,
  };

  return jsonNoStore(payload, { status: 200 });
}
