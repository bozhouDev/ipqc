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

import { countryCodeToZh, parseIp } from '@/lib/datasets/ip-utils';
import type { OnlineEnrichment } from '@/lib/scoring';
import {
  DNSBL_ZONES_META,
  getDnsblRule,
  resolveDnsblZoneRules,
} from '@/lib/scoring/rules-metadata';
import type {
  DnsblSummaryStats,
  DnsblZoneResult,
  GeoLocation,
} from '@/types/ipqc';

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
