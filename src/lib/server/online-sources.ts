/**
 * 100% 商用合规的在线情报补充适配器：
 *
 * 1. 实时 DNSBL（via Cloudflare DoH `cloudflare-dns.com/dns-query`）：
 *    并发查 9 家商用合规公开免费 DNSBL（SpamCop / Barracuda / Blocklist.de /
 *    UCEPROTECT L1 / S5H / DroneBL / 0spam / dan.me.uk Tor Exit / JustSpam），
 *    严格区分 listed / clean(NXDOMAIN) / refused(127.255.255.* & REFUSED) /
 *    error(NODATA / 未知返回码 / SERVFAIL / 429 / 超时) / unsupported(IPv6)。
 * 2. 多库归属地与时区校验：
 *    - 主选 `ipwho.is`（官方明确允许免费商用 1,000 次/天，按 /24 缓存 14 天，提供城市/时区/经纬度/ISP）；
 *    - 兜底 `get.geojs.io`（Fair Use 免费可用）。
 *
 * 【合规红线】绝不调用非商用的 ip-api.com 免费版、api.ip.sb、shodan internetdb 或违反 ToS 2.3 的 ipapi.is 公开查询！
 * 【DNSBL 红线】绝不加入 Spamhaus/CBL/SpamRats/WPBL/Manitu/SORBS/Tornevall/PSBL/Mailspike！
 */

import http from 'node:http';
import https from 'node:https';
import { countryCodeToZh, parseIp } from '@/lib/datasets/ip-utils';
import { buildOfficialRegistryUrl } from '@/lib/datasets/rdap-bootstrap';
import type { OnlineEnrichment } from '@/lib/scoring';
import {
  DNSBL_ZONES_META,
  getDnsblRule,
  resolveDnsblZoneRules,
} from '@/lib/scoring/rules-metadata';
import type {
  CachedAsnTrafficInfo,
  CachedExposedServicesInfo,
  CachedExternalConsensusInfo,
} from '@/lib/server/storage';
import type {
  DnsblSummaryStats,
  DnsblZoneResult,
  ExternalProxyHint,
  ExternalSourceUnavailableReason,
  ExternalSourceVote,
  GeoLocation,
  InspectCallClass,
  RegistryLookupResult,
  VpnLabelKind,
} from '@/types/ipqc';

export type ExtendedOnlineEnrichment = OnlineEnrichment & {
  isWarp?: boolean | null;
  vpnServiceSource?: string | null;
  vpnRole?: VpnLabelKind | null;
  proxyHint?: ExternalProxyHint | null;
  upstreamObservedAt?: string | null;
  cacheExpiresAt?: string | null;
  registry?: RegistryLookupResult | null;
  externalConsensus?: CachedExternalConsensusInfo | null;
  asnTraffic?: CachedAsnTrafficInfo | null;
  exposedServices?: CachedExposedServicesInfo | null;
};

const USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';

export const DNSBL_PARSER_VERSION = 2;

export const DNSBL_ZONES = DNSBL_ZONES_META.map((z) => ({
  id: z.id,
  zone: z.zone,
  name: z.name,
  category: z.defaultCategory,
  ttlMs: z.defaultTtlMs,
}));

const BACKOFF_CONSECUTIVE_THRESHOLD = 2;
const BACKOFF_DURATION_MS = 30_000;

interface DohRateLimitState {
  consecutive429: number;
  backoffUntil: number;
}

interface ZoneRefusedState {
  consecutiveRefused: number;
  backoffUntil: number;
}

const dohRateLimitState: DohRateLimitState = {
  consecutive429: 0,
  backoffUntil: 0,
};

const zoneRefusedStates = new Map<string, ZoneRefusedState>();

/** 仅供测试重置进程内退避状态 */
export function resetDnsblBackoffState(): void {
  dohRateLimitState.consecutive429 = 0;
  dohRateLimitState.backoffUntil = 0;
  zoneRefusedStates.clear();
}

function isZoneBackedOff(zoneId: string, now: number): boolean {
  const st = zoneRefusedStates.get(zoneId);
  return Boolean(st && now < st.backoffUntil);
}

function recordZoneRefused(zoneId: string, now: number): void {
  const prev = zoneRefusedStates.get(zoneId) ?? {
    consecutiveRefused: 0,
    backoffUntil: 0,
  };
  prev.consecutiveRefused += 1;
  if (prev.consecutiveRefused >= BACKOFF_CONSECUTIVE_THRESHOLD) {
    prev.backoffUntil = now + BACKOFF_DURATION_MS;
  }
  zoneRefusedStates.set(zoneId, prev);
}

function resetZoneRefused(zoneId: string): void {
  zoneRefusedStates.delete(zoneId);
}

function recordDoh429(now: number): void {
  dohRateLimitState.consecutive429 += 1;
  if (dohRateLimitState.consecutive429 >= BACKOFF_CONSECUTIVE_THRESHOLD) {
    dohRateLimitState.backoffUntil = now + BACKOFF_DURATION_MS;
  }
}

function resetDoh429(): void {
  dohRateLimitState.consecutive429 = 0;
  dohRateLimitState.backoffUntil = 0;
}

interface IpWhoDailyQuota {
  day: string;
  used: number;
}

const ipwhoQuota: IpWhoDailyQuota = {
  day: new Date().toISOString().slice(0, 10),
  used: 0,
};

function consumeIpWhoQuota(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (ipwhoQuota.day !== today) {
    ipwhoQuota.day = today;
    ipwhoQuota.used = 0;
  }
  const limit = Number(process.env.IPWHO_DAILY_LIMIT || 900);
  if (ipwhoQuota.used >= limit) return false;
  ipwhoQuota.used++;
  return true;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  extraHeaders?: Record<string, string>
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...extraHeaders,
      },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface DohResponse {
  Status?: number;
  Answer?: Array<{ type?: number; data?: string }>;
}

const LOOPBACK_IPV4_RE = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isValidLoopbackCode(raw: string): boolean {
  const m = LOOPBACK_IPV4_RE.exec(raw.trim());
  if (!m) return false;
  for (let i = 1; i <= 3; i++) {
    const seg = m[i];
    if (seg.length > 1 && seg.startsWith('0')) return false;
    const n = Number(seg);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
  }
  return true;
}

function summarizeDnsblResults(results: DnsblZoneResult[]): {
  hits: string[];
  checked: number;
  stats: DnsblSummaryStats;
} {
  let applicable = 0;
  let succeeded = 0;
  let listed = 0;
  let failed = 0;
  const hits: string[] = [];

  for (const r of results) {
    if (r.status === 'unsupported') continue;
    applicable++;
    if (r.status === 'listed') {
      succeeded++;
      listed++;
      hits.push(r.name);
    } else if (r.status === 'clean') {
      succeeded++;
    } else {
      failed++;
    }
  }

  return {
    hits,
    checked: succeeded,
    stats: { applicable, succeeded, listed, failed },
  };
}

async function fetchDohJsonWithStatus(
  url: string,
  timeoutMs: number,
): Promise<
  | { ok: true; data: DohResponse }
  | { ok: false; kind: 'rate_limited' | 'http_error' | 'timeout' | 'network_error'; httpStatus?: number }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/dns-json',
      },
      cache: 'no-store',
    });
    if (res.status === 429) {
      return { ok: false, kind: 'rate_limited', httpStatus: 429 };
    }
    if (!res.ok) {
      return { ok: false, kind: 'http_error', httpStatus: res.status };
    }
    const data = (await res.json()) as DohResponse;
    return { ok: true, data };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, kind: 'timeout' };
    }
    return { ok: false, kind: 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

export interface QueryDnsblResult {
  hits: string[];
  checked: number;
  results: DnsblZoneResult[];
  stats: DnsblSummaryStats;
  parserVersion: number;
}

/**
 * 经 Cloudflare DoH 并发查询 9 家商用合规免费 DNSBL（仅限 IPv4；IPv6 返回 unsupported）
 */
export async function queryDnsblViaDoh(
  ipOrIpv4: string,
  timeoutMs = 1100,
): Promise<QueryDnsblResult> {
  const parsed = parseIp(ipOrIpv4);
  if (!parsed) {
    return {
      hits: [],
      checked: 0,
      results: [],
      stats: { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
      parserVersion: DNSBL_PARSER_VERSION,
    };
  }

  if (parsed.version === 6) {
    const unsupportedResults: DnsblZoneResult[] = DNSBL_ZONES_META.map((z) => ({
      zoneId: z.id,
      name: z.name,
      category: z.defaultCategory,
      status: 'unsupported',
      meaning: 'DNSBL 仅支持 IPv4 地址查询，IPv6 不适用',
    }));
    return {
      hits: [],
      checked: 0,
      results: unsupportedResults,
      stats: { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
      parserVersion: DNSBL_PARSER_VERSION,
    };
  }

  const reversed = parsed.normalized.split('.').reverse().join('.');
  const now = Date.now();
  const isDohBackedOff = now < dohRateLimitState.backoffUntil;

  const results: DnsblZoneResult[] = await Promise.all(
    DNSBL_ZONES_META.map(async (z): Promise<DnsblZoneResult> => {
      if (isDohBackedOff) {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          meaning: 'DoH 端点连续返回 HTTP 429，短暂退避 30 秒',
        };
      }
      if (isZoneBackedOff(z.id, now)) {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'refused',
          meaning: '该 DNSBL 近期连续拒绝查询，短暂退避 30 秒',
        };
      }

      const url = `https://cloudflare-dns.com/dns-query?name=${reversed}.${z.zone}&type=A`;
      const fetched = await fetchDohJsonWithStatus(url, timeoutMs);
      const finishedAt = Date.now();

      if (!fetched.ok) {
        if (fetched.kind === 'rate_limited') {
          recordDoh429(finishedAt);
          return {
            zoneId: z.id,
            name: z.name,
            category: z.defaultCategory,
            status: 'error',
            meaning: 'DoH 查询触发速率限制 (HTTP 429)',
          };
        }
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          meaning:
            fetched.kind === 'timeout'
              ? 'DoH 查询超时'
              : fetched.kind === 'http_error'
                ? `DoH 返回 HTTP ${fetched.httpStatus ?? '错误'}`
                : 'DoH 网络请求失败',
        };
      }

      resetDoh429();
      const data = fetched.data;
      if (!data || typeof data.Status !== 'number') {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          meaning: 'DoH 响应缺少有效的 DNS Status 字段',
        };
      }

      if (data.Status === 3) {
        resetZoneRefused(z.id);
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'clean',
          meaning: '未列入',
        };
      }

      if (data.Status === 5) {
        recordZoneRefused(z.id, finishedAt);
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'refused',
          meaning: 'DNSBL 拒绝查询 (DNS Status=5 REFUSED)',
        };
      }

      if (data.Status !== 0) {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          meaning: `DNSBL 查询返回异常 DNS 状态 (Status=${data.Status})`,
        };
      }

      // Status === 0 (NOERROR)：必须至少有符合 127.* 的 A 记录，否则按 NODATA 错误处理（未知绝不算干净）
      const answers = Array.isArray(data.Answer) ? data.Answer : [];
      const loopbackCodes: string[] = [];
      for (const ans of answers) {
        if (ans && ans.type === 1 && typeof ans.data === 'string') {
          const trimmed = ans.data.trim();
          if (isValidLoopbackCode(trimmed) && !loopbackCodes.includes(trimmed)) {
            loopbackCodes.push(trimmed);
          }
        }
      }

      if (loopbackCodes.length === 0) {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          meaning: 'DNSBL 返回 NODATA（无 127.x A 记录），按查询异常处理',
        };
      }

      const refusedCode = loopbackCodes.find((c) => c.startsWith('127.255.255.'));
      if (refusedCode) {
        recordZoneRefused(z.id, finishedAt);
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'refused',
          codes: loopbackCodes,
          code: refusedCode,
          meaning: `DNSBL 返回查询受限码 (${refusedCode})，公共解析器查询被拒`,
        };
      }

      const knownCodes: string[] = [];
      const unknownCodes: string[] = [];
      for (const code of loopbackCodes) {
        if (getDnsblRule(z.id, code)) {
          knownCodes.push(code);
        } else {
          unknownCodes.push(code);
        }
      }

      // 未知返回码绝不算干净，也不误判为已列入
      if (knownCodes.length === 0) {
        return {
          zoneId: z.id,
          name: z.name,
          category: z.defaultCategory,
          status: 'error',
          codes: loopbackCodes,
          code: loopbackCodes[0],
          meaning: `DNSBL 返回未知状态码 (${unknownCodes.join(', ')})，不视作干净`,
        };
      }

      resetZoneRefused(z.id);
      const resolved = resolveDnsblZoneRules(z.id, knownCodes);
      return {
        zoneId: z.id,
        name: z.name,
        category: resolved.category,
        status: 'listed',
        codes: loopbackCodes,
        code: knownCodes[0],
        meaning:
          unknownCodes.length > 0
            ? `${resolved.meaning}（另含未收录状态码: ${unknownCodes.join(', ')}）`
            : resolved.meaning,
      };
    }),
  );

  const summary = summarizeDnsblResults(results);
  return {
    hits: summary.hits,
    checked: summary.checked,
    results,
    stats: summary.stats,
    parserVersion: DNSBL_PARSER_VERSION,
  };
}

interface IpWhoIsPayload {
  success?: boolean;
  country?: string;
  country_code?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  timezone?: { id?: string };
  connection?: { asn?: number; org?: string; isp?: string };
}

async function fetchIpWhoIs(ip: string, timeoutMs: number): Promise<OnlineEnrichment | null> {
  if (!consumeIpWhoQuota()) return null;
  const data = await fetchJsonWithTimeout<IpWhoIsPayload>(
    `https://ipwho.is/${encodeURIComponent(ip)}`,
    timeoutMs
  );
  if (!data || data.success !== true) return null;

  const cc = data.country_code?.toUpperCase() || null;
  const geo: GeoLocation | null = cc
    ? {
        source: 'ipwho.is',
        countryCode: cc,
        countryName: countryCodeToZh(cc) ?? data.country ?? cc,
        region: data.region ?? null,
        city: data.city ?? null,
        latitude: typeof data.latitude === 'number' ? data.latitude : null,
        longitude: typeof data.longitude === 'number' ? data.longitude : null,
        timezone: data.timezone?.id ?? null,
        isp: data.connection?.isp ?? data.connection?.org ?? null,
      }
    : null;

  return {
    source: 'ipwho.is',
    fetchedAt: new Date().toISOString(),
    geo,
    asn: typeof data.connection?.asn === 'number' ? data.connection.asn : null,
    org: data.connection?.org ?? data.connection?.isp ?? null,
  };
}

interface GeoJsPayload {
  country_code?: string;
  country?: string;
  region?: string;
  city?: string;
  latitude?: string;
  longitude?: string;
  timezone?: string;
  asn?: number;
  organization_name?: string;
}

async function fetchGeoJs(ip: string, timeoutMs: number): Promise<OnlineEnrichment | null> {
  const data = await fetchJsonWithTimeout<GeoJsPayload>(
    `https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`,
    timeoutMs
  );
  if (!data || !data.country_code || data.country_code === 'nil') return null;

  const cc = data.country_code.toUpperCase();
  const lat = data.latitude ? Number(data.latitude) : null;
  const lon = data.longitude ? Number(data.longitude) : null;

  const geo: GeoLocation = {
    source: 'GeoJS',
    countryCode: cc,
    countryName: countryCodeToZh(cc) ?? data.country ?? cc,
    region: data.region ?? null,
    city: data.city ?? null,
    latitude: lat !== null && Number.isFinite(lat) ? lat : null,
    longitude: lon !== null && Number.isFinite(lon) ? lon : null,
    timezone: data.timezone ?? null,
    isp: data.organization_name ?? null,
  };

  return {
    source: 'GeoJS',
    fetchedAt: new Date().toISOString(),
    geo,
    asn: typeof data.asn === 'number' ? data.asn : null,
    org: data.organization_name ?? null,
  };
}

export interface OnlineFetchOutcome {
  geoEnrichment: OnlineEnrichment | null;
  dnsblHits: string[];
  dnsblChecked: number;
  dnsblResults: DnsblZoneResult[];
  dnsblStats: DnsblSummaryStats;
  dnsblParserVersion: number;
  degraded: boolean;
  degradeReason: string | null;
}

export async function fetchCompliantOnlineSignals(
  ip: string,
  version: 4 | 6,
  options: { needGeo: boolean; needRisk: boolean; timeoutMs?: number }
): Promise<OnlineFetchOutcome> {
  const timeoutMs = options.timeoutMs ?? 1200;

  const geoPromise = options.needGeo
    ? (async () => {
        const w = await fetchIpWhoIs(ip, timeoutMs);
        if (w) return w;
        return fetchGeoJs(ip, Math.min(timeoutMs, 1000));
      })()
    : Promise.resolve(null);

  const dnsblPromise: Promise<QueryDnsblResult> = options.needRisk
    ? queryDnsblViaDoh(ip, Math.min(timeoutMs, 1100))
    : Promise.resolve({
        hits: [],
        checked: 0,
        results: [],
        stats: { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
        parserVersion: DNSBL_PARSER_VERSION,
      });

  const [geoEnrichment, dnsbl] = await Promise.all([geoPromise, dnsblPromise]);

  const degraded = options.needGeo && !geoEnrichment;
  return {
    geoEnrichment,
    dnsblHits: dnsbl.hits,
    dnsblChecked: dnsbl.checked,
    dnsblResults: dnsbl.results,
    dnsblStats: dnsbl.stats,
    dnsblParserVersion: dnsbl.parserVersion,
    degraded,
    degradeReason: degraded
      ? '在线地理验证源超时或已达日限额，当前使用本地双库离线地理与全量风控库计算'
      : null,
  };
}

// ============================================================================
// 域名公网 A / AAAA DoH 解析（供 /api/resolve-target 使用）
// ============================================================================

export interface ResolveHostnameResult {
  ok: boolean;
  ipv4: string[];
  ipv6: string[];
  filteredPrivateCount: number;
  upstreamFailed: boolean;
}

/**
 * 仅经 Cloudflare DoH 并发解析公网域名的 A 与 AAAA 记录（默认 2500ms 超时），
 * 逐条通过 parseIp 过滤剔除私网与保留地址，返回最多 4 个 IPv4 + 4 个 IPv6。
 */
export async function resolvePublicHostnameViaDoh(
  asciiHost: string,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ResolveHostnameResult> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer === 'object' && 'unref' in timer) timer.unref();

  const queryType = async (rrType: 1 | 28): Promise<{ ok: boolean; ips: string[]; filteredPrivate: number }> => {
    const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(asciiHost)}&type=${rrType}`;
    try {
      const res = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/dns-json',
        },
        cache: 'no-store',
      });
      if (!res.ok) return { ok: false, ips: [], filteredPrivate: 0 };
      const data = (await res.json()) as DohResponse;
      if (!data || typeof data.Status !== 'number') {
        return { ok: false, ips: [], filteredPrivate: 0 };
      }
      if (data.Status === 3) {
        return { ok: true, ips: [], filteredPrivate: 0 };
      }
      if (data.Status !== 0) {
        return { ok: false, ips: [], filteredPrivate: 0 };
      }

      const expectedVersion = rrType === 1 ? 4 : 6;
      const ips: string[] = [];
      let filteredPrivate = 0;
      const answers = Array.isArray(data.Answer) ? data.Answer : [];
      for (const ans of answers) {
        if (!ans || ans.type !== rrType || typeof ans.data !== 'string') continue;
        const parsed = parseIp(ans.data.trim());
        if (!parsed || parsed.version !== expectedVersion) continue;
        if (parsed.isPrivate || parsed.isBogon) {
          filteredPrivate += 1;
          continue;
        }
        if (!ips.includes(parsed.normalized)) {
          ips.push(parsed.normalized);
        }
        if (ips.length >= 4) break;
      }
      return { ok: true, ips, filteredPrivate };
    } catch {
      return { ok: false, ips: [], filteredPrivate: 0 };
    }
  };

  try {
    const [v4Res, v6Res] = await Promise.all([queryType(1), queryType(28)]);
    const upstreamFailed = !v4Res.ok && !v6Res.ok;
    return {
      ok: !upstreamFailed,
      ipv4: v4Res.ips.slice(0, 4),
      ipv6: v6Res.ips.slice(0, 4),
      filteredPrivateCount: v4Res.filteredPrivate + v6Res.filteredPrivate,
      upstreamFailed,
    };
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  }
}

// ============================================================================
// Hostinger 独立计算引擎客户端（2800ms 超时 + HTTP Keep-Alive 连接池复用）
// ============================================================================

const INITIAL_GLOBAL_FETCH = globalThis.fetch;
const ENGINE_HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30_000 });
const ENGINE_HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30_000 });
const ENGINE_MAX_RESPONSE_BYTES = 1024 * 1024;

export function getEngineClientConfig(): { url: string; secret: string } | null {
  const rawUrl = process.env.IPQC_ENGINE_URL?.trim();
  const secret = process.env.IPQC_ENGINE_SECRET?.trim();
  if (!rawUrl || !secret) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return { url: rawUrl.replace(/\/+$/, ''), secret };
  } catch {
    return null;
  }
}

export function isEngineConfigured(): boolean {
  return getEngineClientConfig() !== null;
}

function postJsonKeepAlive(
  endpointUrl: string,
  headers: Record<string, string>,
  bodyText: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; text: string } | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }

    const u = new URL(endpointUrl);
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const agent = isHttps ? ENGINE_HTTPS_AGENT : ENGINE_HTTP_AGENT;

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (val: { status: number; text: string } | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(val);
    };

    const req = lib.request(
      u,
      {
        method: 'POST',
        agent,
        headers: {
          ...headers,
          Connection: 'keep-alive',
          'Content-Length': String(Buffer.byteLength(bodyText, 'utf8')),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > ENGINE_MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', () => finish(null));
      },
    );

    const onAbort = () => {
      req.destroy();
      finish(null);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      req.destroy();
      finish(null);
    }, timeoutMs);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();

    req.on('error', () => finish(null));
    req.write(bodyText);
    req.end();
  });
}

export interface EngineInspectInput {
  ip: string;
  asn?: number | null;
  needGeo?: boolean;
  needRisk?: boolean;
  needRegistry?: boolean;
  callClass?: InspectCallClass;
  ownListConcluded?: boolean;
}

const VALID_VPN_ROLES = new Set<VpnLabelKind>([
  'external_labeled',
  'server_entry',
  'verified_exit',
]);

const VALID_UNAVAILABLE_REASONS = new Set<ExternalSourceUnavailableReason>([
  'timeout',
  'circuit_open',
  'quota_exhausted',
  'http_error',
  'invalid_response',
  'not_configured',
]);

function parseVpnRole(raw: unknown): VpnLabelKind | null {
  return typeof raw === 'string' && VALID_VPN_ROLES.has(raw as VpnLabelKind)
    ? (raw as VpnLabelKind)
    : null;
}

function parseProxyHint(raw: unknown): ExternalProxyHint | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.source !== 'string' || !r.source.trim()) return null;
  if (typeof r.type !== 'string' || !r.type.trim()) return null;
  const observedAt =
    typeof r.observedAt === 'string' && r.observedAt.trim()
      ? r.observedAt.trim()
      : new Date().toISOString();
  return {
    source: r.source.trim(),
    type: r.type.trim(),
    observedAt,
  };
}

function normalizeExternalConsensus(raw: unknown): CachedExternalConsensusInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawSources = Array.isArray(obj.sources) ? obj.sources : [];
  const sources: ExternalSourceVote[] = [];

  for (const item of rawSources) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const s = item as Record<string, unknown>;
    if (typeof s.id !== 'string' || typeof s.label !== 'string') continue;
    const status =
      s.status === 'hit' ||
      s.status === 'clean' ||
      s.status === 'skipped' ||
      s.status === 'unavailable'
        ? s.status
        : 'unavailable';
    const scope =
      s.scope === 'ip' || s.scope === 'prefix' || s.scope === 'asn' ? s.scope : 'ip';
    const flags = Array.isArray(s.flags)
      ? s.flags.filter((f): f is string => typeof f === 'string')
      : [];
    const observedAt =
      typeof s.observedAt === 'string' && s.observedAt.trim()
        ? s.observedAt.trim()
        : new Date().toISOString();

    const vote: ExternalSourceVote = {
      id: s.id,
      label: s.label,
      status,
      flags,
      scope,
      observedAt,
    };

    if (
      typeof s.unavailableReason === 'string' &&
      VALID_UNAVAILABLE_REASONS.has(s.unavailableReason as ExternalSourceUnavailableReason)
    ) {
      vote.unavailableReason = s.unavailableReason as ExternalSourceUnavailableReason;
    }
    if (typeof s.cached === 'boolean') {
      vote.cached = s.cached;
    }
    if (typeof s.cachedAt === 'string' || s.cachedAt === null) {
      vote.cachedAt = s.cachedAt;
    }
    if (typeof s.skipReason === 'string' || s.skipReason === null) {
      vote.skipReason = s.skipReason;
    }
    if (typeof s.detail === 'string' || s.detail === null) {
      vote.detail = s.detail;
    }
    if (typeof s.vpnService === 'string' || s.vpnService === null) {
      vote.vpnService = s.vpnService;
    }
    const voteVpnRole = parseVpnRole(s.vpnRole);
    if (voteVpnRole !== null || s.vpnRole === null) {
      vote.vpnRole = voteVpnRole;
    }
    if (typeof s.proxyHintType === 'string' || s.proxyHintType === null) {
      vote.proxyHintType = s.proxyHintType;
    }
    if (typeof s.rawType === 'string' || s.rawType === null) {
      vote.rawType = s.rawType;
    }
    sources.push(vote);
  }

  const skippedCount =
    typeof obj.skippedSources === 'number'
      ? obj.skippedSources
      : sources.filter((s) => s.status === 'skipped').length;
  const torVotes =
    typeof obj.torVotes === 'number'
      ? obj.torVotes
      : sources.filter((s) => s.status === 'hit' && s.flags.includes('tor')).length;

  return {
    checkedSources:
      typeof obj.checkedSources === 'number'
        ? obj.checkedSources
        : sources.filter((s) => s.status !== 'skipped').length,
    succeededSources:
      typeof obj.succeededSources === 'number'
        ? obj.succeededSources
        : sources.filter((s) => s.status === 'hit' || s.status === 'clean').length,
    proxyVotes: typeof obj.proxyVotes === 'number' ? obj.proxyVotes : 0,
    vpnVotes: typeof obj.vpnVotes === 'number' ? obj.vpnVotes : 0,
    ...(typeof obj.torVotes === 'number' || torVotes > 0 ? { torVotes } : {}),
    hostingVotes: typeof obj.hostingVotes === 'number' ? obj.hostingVotes : 0,
    abuserVotes: typeof obj.abuserVotes === 'number' ? obj.abuserVotes : 0,
    ...(typeof obj.skippedSources === 'number' || skippedCount > 0
      ? { skippedSources: skippedCount }
      : {}),
    sources,
  };
}

/**
 * 调用 Hostinger 独立引擎 `/v1/inspect`：
 * - 默认 2800ms 超时 + Keep-Alive 长连接复用；
 * - 任意网络异常、超时、非 200 或契约不符均安全返回 null，由调用方无缝降级回 DoH + ipwho.is。
 */
export async function fetchEngineInspect(
  payload: EngineInspectInput,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ExtendedOnlineEnrichment | null> {
  const cfg = getEngineClientConfig();
  if (!cfg) return null;

  const timeoutMs = options.timeoutMs ?? 2800;
  const endpoint = `${cfg.url}/v1/inspect`;
  const bodyText = JSON.stringify(payload);
  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${cfg.secret}`,
    'User-Agent': USER_AGENT,
  };

  try {
    let rawStatus = 0;
    let rawText = '';

    // 生产态原生 fetch 未被单测替换时使用 Keep-Alive Agent 池；单测 stub globalThis.fetch 或传 fetchImpl 时走 fetch
    const useFetch = Boolean(options.fetchImpl) || globalThis.fetch !== INITIAL_GLOBAL_FETCH;
    if (useFetch) {
      const f = options.fetchImpl ?? globalThis.fetch;
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (options.signal) options.signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (typeof timer === 'object' && 'unref' in timer) timer.unref();
      try {
        const res = await f(endpoint, {
          method: 'POST',
          headers: reqHeaders,
          body: bodyText,
          cache: 'no-store',
          signal: controller.signal,
        });
        rawStatus = res.status;
        if (!res.ok) return null;
        rawText = await res.text();
      } finally {
        clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
      }
    } else {
      const res = await postJsonKeepAlive(endpoint, reqHeaders, bodyText, timeoutMs, options.signal);
      if (!res || res.status < 200 || res.status >= 300) return null;
      rawStatus = res.status;
      rawText = res.text;
    }

    if (!rawText || rawStatus < 200 || rawStatus >= 300) return null;
    const data = JSON.parse(rawText) as Record<string, unknown>;
    if (!data || data.ok !== true || typeof data.source !== 'string') {
      return null;
    }

    const rawReg = data.registry as RegistryLookupResult | null | undefined;
    const registry: RegistryLookupResult | null =
      rawReg && typeof rawReg === 'object'
        ? {
            ...rawReg,
            // 无论引擎返回如何，按当前被查 IP 现场确保 officialUrl 与目标一致
            officialUrl:
              rawReg.registry && rawReg.registry !== 'unknown'
                ? buildOfficialRegistryUrl(rawReg.registry, payload.ip)
                : '',
          }
        : null;

    return {
      source: data.source,
      fetchedAt:
        typeof data.fetchedAt === 'string' ? data.fetchedAt : new Date().toISOString(),
      geo: (data.geo as GeoLocation | null | undefined) ?? null,
      secondaryGeo: (data.secondaryGeo as GeoLocation | null | undefined) ?? null,
      asn: typeof data.asn === 'number' ? data.asn : null,
      org: typeof data.org === 'string' ? data.org : null,
      companyType: typeof data.companyType === 'string' ? data.companyType : null,
      isDatacenter: typeof data.isDatacenter === 'boolean' ? data.isDatacenter : null,
      isVpn: typeof data.isVpn === 'boolean' ? data.isVpn : null,
      isProxy: typeof data.isProxy === 'boolean' ? data.isProxy : null,
      isTor: typeof data.isTor === 'boolean' ? data.isTor : null,
      isMobile: typeof data.isMobile === 'boolean' ? data.isMobile : null,
      isAbuser: typeof data.isAbuser === 'boolean' ? data.isAbuser : null,
      isBot: typeof data.isBot === 'boolean' ? data.isBot : null,
      isBogon: typeof data.isBogon === 'boolean' ? data.isBogon : null,
      isWarp: typeof data.isWarp === 'boolean' ? data.isWarp : null,
      abuserScore: typeof data.abuserScore === 'number' ? data.abuserScore : null,
      abuserLevel: typeof data.abuserLevel === 'string' ? data.abuserLevel : null,
      riskScore: typeof data.riskScore === 'number' ? data.riskScore : null,
      vpnService: typeof data.vpnService === 'string' ? data.vpnService : null,
      vpnServiceSource:
        typeof data.vpnServiceSource === 'string' ? data.vpnServiceSource : null,
      vpnRole: parseVpnRole(data.vpnRole ?? data.vpnLabelKind),
      proxyHint: parseProxyHint(data.proxyHint),
      upstreamObservedAt:
        typeof data.upstreamObservedAt === 'string' ? data.upstreamObservedAt : null,
      cacheExpiresAt:
        typeof data.cacheExpiresAt === 'string' ? data.cacheExpiresAt : null,
      datacenterName: typeof data.datacenterName === 'string' ? data.datacenterName : null,
      dnsblHits: Array.isArray(data.dnsblHits)
        ? data.dnsblHits.filter((x): x is string => typeof x === 'string')
        : [],
      dnsblChecked: typeof data.dnsblChecked === 'number' ? data.dnsblChecked : 0,
      dnsblResults: Array.isArray(data.dnsblResults)
        ? (data.dnsblResults as DnsblZoneResult[])
        : undefined,
      dnsblStats: (data.dnsblStats as DnsblSummaryStats | undefined) ?? undefined,
      dnsblParserVersion:
        typeof data.dnsblParserVersion === 'number' ? data.dnsblParserVersion : DNSBL_PARSER_VERSION,
      registry,
      externalConsensus: normalizeExternalConsensus(data.externalConsensus),
      asnTraffic: (data.asnTraffic as CachedAsnTrafficInfo | null | undefined) ?? null,
      exposedServices:
        (data.exposedServices as CachedExposedServicesInfo | null | undefined) ?? null,
    };
  } catch {
    return null;
  }
}
