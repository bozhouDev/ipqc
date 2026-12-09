/**
 * 100% 商用合规的在线情报补充适配器：
 *
 * 1. 实时 DNSBL（via Cloudflare DoH `cloudflare-dns.com/dns-query`）：
 *    并发查 5 家公开免费 DNSBL（bl.spamcop.net / b.barracudacentral.org / bl.blocklist.de /
 *    dnsbl-1.uceprotect.net / all.s5h.net），按单 IP 缓存 36 小时；避开禁公共 DoH 的 Spamhaus（已离线加载 DROP）。
 * 2. 多库归属地与时区校验：
 *    - 主选 `ipwho.is`（官方明确允许免费商用 1,000 次/天，按 /24 缓存 14 天，提供城市/时区/经纬度/ISP）；
 *    - 兜底 `get.geojs.io`（Fair Use 免费可用）。
 *
 * 【合规红线】绝不调用非商用的 ip-api.com 免费版、api.ip.sb、shodan internetdb 或违反 ToS 2.3 的 ipapi.is 公开查询！
 */

import { countryCodeToZh } from '@/lib/datasets/ip-utils';
import type { OnlineEnrichment } from '@/lib/scoring';
import type { GeoLocation } from '@/types/ipqc';

const USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';

export const DNSBL_ZONES = [
  { id: 'spamcop', zone: 'bl.spamcop.net', name: 'SpamCop', weight: 1, kind: 'mail_policy' },
  {
    id: 'barracuda',
    zone: 'b.barracudacentral.org',
    name: 'Barracuda',
    weight: 1,
    kind: 'mail_policy',
  },
  { id: 'blocklist_de', zone: 'bl.blocklist.de', name: 'Blocklist.de', weight: 1, kind: 'attack' },
  {
    id: 'uceprotect',
    zone: 'dnsbl-1.uceprotect.net',
    name: 'UCEPROTECT L1',
    weight: 0.5,
    kind: 'mail_policy',
  },
  { id: 's5h', zone: 'all.s5h.net', name: 'S5H', weight: 0.5, kind: 'mail_policy' },
] as const;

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

/**
 * 经 Cloudflare DoH 并发查询 5 家免费公开 DNSBL（仅限 IPv4）
 */
export async function queryDnsblViaDoh(
  ipv4: string,
  timeoutMs = 1100
): Promise<{ hits: string[]; checked: number }> {
  const octets = ipv4.split('.');
  if (octets.length !== 4) return { hits: [], checked: 0 };
  const reversed = octets.reverse().join('.');

  const results = await Promise.all(
    DNSBL_ZONES.map(async (z) => {
      const url = `https://cloudflare-dns.com/dns-query?name=${reversed}.${z.zone}&type=A`;
      const data = await fetchJsonWithTimeout<DohResponse>(url, timeoutMs, {
        Accept: 'application/dns-json',
      });
      if (!data || typeof data.Status !== 'number') return null;
      // Status === 0 且返回 127.0.0.x A 记录即命中黑名单
      const listed =
        data.Status === 0 &&
        Array.isArray(data.Answer) &&
        data.Answer.some(
          (a) => a.type === 1 && typeof a.data === 'string' && a.data.startsWith('127.')
        );
      return { name: z.name, listed };
    })
  );

  let checked = 0;
  const hits: string[] = [];
  for (const r of results) {
    if (!r) continue;
    checked++;
    if (r.listed) hits.push(r.name);
  }
  return { hits, checked };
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

  const dnsblPromise =
    options.needRisk && version === 4
      ? queryDnsblViaDoh(ip, Math.min(timeoutMs, 1100))
      : Promise.resolve({ hits: [] as string[], checked: 0 });

  const [geoEnrichment, dnsbl] = await Promise.all([geoPromise, dnsblPromise]);

  const degraded = options.needGeo && !geoEnrichment;
  return {
    geoEnrichment,
    dnsblHits: dnsbl.hits,
    dnsblChecked: dnsbl.checked,
    degraded,
    degradeReason: degraded
      ? '在线地理验证源超时或已达日限额，当前使用本地双库离线地理与全量风控库计算'
      : null,
  };
}
