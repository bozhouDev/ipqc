/**
 * 可插拔外部情报适配器集合：
 * - ipquery.io（免费免密钥多源风险识别：is_proxy/is_vpn/is_tor/is_datacenter/is_mobile，IP 级 24h 缓存）
 * - ipapi.is（可选 Key，每日新查预算，IP 级 is_abuser 严格按 /32 或 /128 缓 24h）
 * - Cloudflare Radar（配置 CF_RADAR_API_TOKEN 时查 ASN 近 30 天人类/机器比，按 ASN 缓 7 天）
 * - Shodan InternetDB（仅 IPv4 /32 缓 48h，仅采集 ports / tags / cpes）
 * - AbuseIPDB & proxycheck.io（按需配 Key 启用，全部汇总进 externalConsensus）
 * - 统一带每日预算控制、单源熔断、在途合并与严格字节/超时上限保护。
 */

import type { EngineConfig } from './config';
import { buildIntelCacheKey, type EngineStorage } from './db';
import { countryCodeToZh, type ParsedIp } from './ip-utils';
import {
  CircuitBreaker,
  DailyBudgetTracker,
  InFlightCoalescer,
  parseRetryAfterSeconds,
  readResponseTextBounded,
} from './resilience';
import type {
  AsnTrafficInfo,
  ExposedServicesInfo,
  ExternalConsensusInfo,
  ExternalSourceVote,
  GeoLocation,
} from './types';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const ADAPTER_TIMEOUT_MS = 1700;
const ADAPTER_MAX_BYTES = 256 * 1024;

export interface IpapiIntelResult {
  geo: GeoLocation | null;
  asn: number | null;
  org: string | null;
  companyType: string | null;
  datacenterName: string | null;
  vpnService: string | null;
  isDatacenter: boolean | null;
  isVpn: boolean | null;
  isProxy: boolean | null;
  isTor: boolean | null;
  isMobile: boolean | null;
  isAbuser: boolean | null;
  isBot: boolean | null;
  isBogon: boolean | null;
  isWarp: boolean | null;
  abuserScore: number | null;
  abuserLevel: string | null;
  observedAt: string;
}

export interface IpqueryIntelResult {
  geo: GeoLocation | null;
  asn: number | null;
  org: string | null;
  isDatacenter: boolean | null;
  isVpn: boolean | null;
  isProxy: boolean | null;
  isTor: boolean | null;
  isMobile: boolean | null;
  riskScore: number | null;
  observedAt: string;
}

interface IpapiNetworkCachePayload {
  geo: GeoLocation | null;
  asn: number | null;
  org: string | null;
  companyType: string | null;
  datacenterName: string | null;
  isDatacenter: boolean | null;
  observedAt: string;
}

interface AbuseIpDbCachePayload {
  abuseConfidenceScore: number;
  usageType: string | null;
  isTor: boolean;
  observedAt: string;
}

interface ProxyCheckCachePayload {
  isProxy: boolean;
  type: string | null;
  risk: number | null;
  observedAt: string;
}

interface ShodanCachePayload {
  ports: number[];
  tags: string[];
  cpes: string[];
  observedAt: string;
}

function parseAbuserScoreText(raw: unknown): { score: number | null; level: string | null } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { score: raw, level: null };
  }
  if (typeof raw !== 'string') return { score: null, level: null };
  const trimmed = raw.trim();
  if (!trimmed) return { score: null, level: null };
  const m = /^([0-9]+(?:\.[0-9]+)?)(?:\s*\(([^)]+)\))?/.exec(trimmed);
  if (!m) return { score: null, level: null };
  const score = Number(m[1]);
  return {
    score: Number.isFinite(score) ? score : null,
    level: m[2] ? m[2].trim() : null,
  };
}

function parseRatioOrPercent(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export class IntelAdapters {
  public readonly budget: DailyBudgetTracker;
  public readonly breaker: CircuitBreaker;
  private readonly coalescer = new InFlightCoalescer();

  constructor(
    private readonly config: EngineConfig,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.budget = new DailyBudgetTracker({
      ipapi_is: config.limits.ipapiDailyLimit,
      ipquery_io: config.limits.ipqueryDailyLimit,
      cf_radar: config.limits.cfRadarDailyLimit,
      shodan_internetdb: config.limits.shodanDailyLimit,
      abuseipdb: config.limits.abuseIpDbDailyLimit,
      proxycheck: config.limits.proxyCheckDailyLimit,
      ipwho_is: config.limits.ipwhoDailyLimit,
    });
    this.breaker = new CircuitBreaker(3, 60_000);
  }

  private async fetchJsonBounded<T>(
    sourceId: string,
    url: string,
    options: {
      headers?: Record<string, string>;
      timeoutMs?: number;
      allow404?: boolean;
    } = {},
  ): Promise<{ ok: true; data: T | null; status: number } | { ok: false; status?: number }> {
    if (!this.breaker.canRequest(sourceId)) {
      return { ok: false };
    }
    if (!this.budget.tryConsume(sourceId)) {
      return { ok: false };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ADAPTER_TIMEOUT_MS);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ipqc-engine/1.0 (+https://ipqc.cc)',
          ...options.headers,
        },
        signal: controller.signal,
      });

      if (res.status === 429) {
        const retrySec = parseRetryAfterSeconds(res.headers.get('retry-after'), 30, 300, 90);
        this.breaker.recordFailure(sourceId, { immediateOpen: true, cooldownMs: retrySec * 1000 });
        return { ok: false, status: 429 };
      }

      if (options.allow404 && res.status === 404) {
        this.breaker.recordSuccess(sourceId);
        return { ok: true, data: null, status: 404 };
      }

      if (!res.ok) {
        this.breaker.recordFailure(sourceId, { cooldownMs: res.status >= 500 ? 60_000 : 120_000 });
        return { ok: false, status: res.status };
      }

      const { text } = await readResponseTextBounded(res, ADAPTER_MAX_BYTES, controller);
      const json = JSON.parse(text) as T;
      this.breaker.recordSuccess(sourceId);
      return { ok: true, data: json, status: res.status };
    } catch {
      this.breaker.recordFailure(sourceId);
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  public async queryIpapiIs(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ result: IpapiIntelResult | null; vote: ExternalSourceVote }> {
    const ipCacheKey = buildIntelCacheKey('ipapi_is', 'ip', parsed.normalized);
    const netTarget =
      parsed.version === 4 && parsed.cidr24
        ? parsed.cidr24
        : parsed.version === 6 && parsed.cidr48
          ? parsed.cidr48
          : parsed.normalized;
    const netCacheKey = buildIntelCacheKey('ipapi_is_net', 'network', netTarget);

    const cachedIp = await storage.getIntelCache<IpapiIntelResult>(ipCacheKey);
    if (cachedIp?.payload) {
      return {
        result: cachedIp.payload,
        vote: this.buildIpapiVote(cachedIp.payload, 'ip'),
      };
    }

    const fetched = await this.coalescer.run(ipCacheKey, async (): Promise<IpapiIntelResult | null> => {
      const keyParam = this.config.ipapiIsKey
        ? `&key=${encodeURIComponent(this.config.ipapiIsKey)}`
        : '';
      const url = `https://api.ipapi.is/?q=${encodeURIComponent(parsed.normalized)}${keyParam}`;
      const res = await this.fetchJsonBounded<Record<string, unknown>>('ipapi_is', url);
      if (!res.ok || !res.data || typeof res.data.error === 'string') {
        return null;
      }

      const d = res.data;
      const loc = (d.location && typeof d.location === 'object' ? d.location : {}) as Record<string, unknown>;
      const asnObj = (d.asn && typeof d.asn === 'object' ? d.asn : {}) as Record<string, unknown>;
      const companyObj = (d.company && typeof d.company === 'object' ? d.company : {}) as Record<string, unknown>;
      const dcObj = (d.datacenter && typeof d.datacenter === 'object' ? d.datacenter : {}) as Record<string, unknown>;
      const vpnObj = (d.vpn && typeof d.vpn === 'object' ? d.vpn : {}) as Record<string, unknown>;

      const cc = typeof loc.country_code === 'string' && loc.country_code.trim()
        ? loc.country_code.trim().toUpperCase()
        : null;
      const geo: GeoLocation | null = cc
        ? {
            source: 'ipapi.is',
            countryCode: cc,
            countryName: countryCodeToZh(cc) ?? (typeof loc.country === 'string' ? loc.country : cc),
            region: typeof loc.state === 'string' ? loc.state : null,
            city: typeof loc.city === 'string' ? loc.city : null,
            latitude: typeof loc.latitude === 'number' ? loc.latitude : null,
            longitude: typeof loc.longitude === 'number' ? loc.longitude : null,
            timezone: typeof loc.timezone === 'string' ? loc.timezone : null,
            isp: typeof companyObj.name === 'string' ? companyObj.name : null,
          }
        : null;

      const parsedAbuser = parseAbuserScoreText(companyObj.abuser_score ?? asnObj.abuser_score);
      const vpnService = typeof vpnObj.service === 'string' && vpnObj.service.trim()
        ? vpnObj.service.trim()
        : null;
      const datacenterName = typeof dcObj.datacenter === 'string' && dcObj.datacenter.trim()
        ? dcObj.datacenter.trim()
        : null;
      const companyName = typeof companyObj.name === 'string' ? companyObj.name.trim() : null;
      const asnOrg = typeof asnObj.org === 'string' ? asnObj.org.trim() : null;
      const isWarp =
        Boolean(vpnService && /\bwarp\b/i.test(vpnService)) ||
        Boolean(companyName && /cloudflare\s*warp/i.test(companyName)) ||
        Boolean(datacenterName && /cloudflare\s*warp/i.test(datacenterName));
      const rawIsVpn = typeof d.is_vpn === 'boolean' ? d.is_vpn : null;
      const isWarpOnlyVpn = isWarp && (!vpnService || /\bwarp\b/i.test(vpnService));

      const observedAt = new Date().toISOString();
      const result: IpapiIntelResult = {
        geo,
        asn: typeof asnObj.asn === 'number' ? asnObj.asn : null,
        org: asnOrg ?? companyName ?? null,
        companyType: typeof companyObj.type === 'string' ? companyObj.type : typeof asnObj.type === 'string' ? asnObj.type : null,
        datacenterName,
        vpnService,
        isDatacenter: typeof d.is_datacenter === 'boolean' ? d.is_datacenter : null,
        // WARP 已通过独立 isWarp 标志进入 cloudflare_warp 口径，不重复置 isVpn 避免叠扣商业 VPN
        isVpn: isWarpOnlyVpn ? false : rawIsVpn,
        isProxy: typeof d.is_proxy === 'boolean' ? d.is_proxy : null,
        isTor: typeof d.is_tor === 'boolean' ? d.is_tor : null,
        isMobile: typeof d.is_mobile === 'boolean' ? d.is_mobile : null,
        isAbuser: typeof d.is_abuser === 'boolean' ? d.is_abuser : null,
        isBot: typeof d.is_crawler === 'boolean' ? d.is_crawler : null,
        isBogon: typeof d.is_bogon === 'boolean' ? d.is_bogon : null,
        isWarp,
        abuserScore: parsedAbuser.score,
        abuserLevel: parsedAbuser.level,
        observedAt,
      };

      const netPayload: IpapiNetworkCachePayload = {
        geo,
        asn: result.asn,
        org: result.org,
        companyType: result.companyType,
        datacenterName: result.datacenterName,
        isDatacenter: result.isDatacenter,
        observedAt,
      };

      await Promise.all([
        storage.setIntelCache('ipapi_is', 'ip', parsed.normalized, result, ONE_DAY_MS, observedAt),
        storage.setIntelCache('ipapi_is_net', 'network', netTarget, netPayload, SEVEN_DAYS_MS, observedAt),
      ]);

      return result;
    });

    if (fetched) {
      return {
        result: fetched,
        vote: this.buildIpapiVote(fetched, 'ip'),
      };
    }

    // 预算耗尽或临时受限时，降级到网络级只读元数据（绝不传播单 IP is_abuser / is_vpn / is_proxy）
    const cachedNet = await storage.getIntelCache<IpapiNetworkCachePayload>(netCacheKey);
    if (cachedNet?.payload) {
      const netRes: IpapiIntelResult = {
        geo: cachedNet.payload.geo,
        asn: cachedNet.payload.asn,
        org: cachedNet.payload.org,
        companyType: cachedNet.payload.companyType,
        datacenterName: cachedNet.payload.datacenterName,
        vpnService: null,
        isDatacenter: cachedNet.payload.isDatacenter,
        isVpn: null,
        isProxy: null,
        isTor: null,
        isMobile: null,
        isAbuser: null,
        isBot: null,
        isBogon: null,
        isWarp: null,
        abuserScore: null,
        abuserLevel: null,
        observedAt: cachedNet.payload.observedAt,
      };
      const flags = netRes.isDatacenter ? ['hosting'] : [];
      return {
        result: netRes,
        vote: {
          id: 'ipapi_is',
          label: 'ipapi.is',
          status: flags.length > 0 ? 'hit' : 'unavailable',
          flags,
          scope: 'prefix',
          observedAt: netRes.observedAt,
        },
      };
    }

    return {
      result: null,
      vote: {
        id: 'ipapi_is',
        label: 'ipapi.is',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: new Date().toISOString(),
      },
    };
  }

  private buildIpapiVote(res: IpapiIntelResult, scope: 'ip' | 'prefix'): ExternalSourceVote {
    const hasRiskSignal =
      res.isProxy !== null ||
      res.isVpn !== null ||
      res.isDatacenter !== null ||
      res.isAbuser !== null ||
      res.isTor !== null;
    if (!hasRiskSignal) {
      return {
        id: 'ipapi_is',
        label: 'ipapi.is',
        status: 'unavailable',
        flags: [],
        scope,
        observedAt: res.observedAt,
      };
    }
    const flags: string[] = [];
    if (res.isProxy && !res.isWarp) flags.push('proxy');
    if (res.isVpn && !res.isWarp) flags.push('vpn');
    if (res.isDatacenter) flags.push('hosting');
    if (res.isAbuser) flags.push('abuser');
    if (res.isTor) flags.push('tor');
    return {
      id: 'ipapi_is',
      label: 'ipapi.is',
      status: flags.length > 0 ? 'hit' : 'clean',
      flags,
      scope,
      observedAt: res.observedAt,
    };
  }

  /**
   * 免费免密钥多源风险情报 ipquery.io（严格按单 IP /32 或 /128 缓存 24h，绝不聚合到 IPv6 /64）。
   */
  public async queryIpQueryIo(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ result: IpqueryIntelResult | null; vote: ExternalSourceVote }> {
    const cacheKey = buildIntelCacheKey('ipquery_io', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<IpqueryIntelResult>(cacheKey);
    if (cached?.payload) {
      return {
        result: cached.payload,
        vote: this.buildIpqueryVote(cached.payload),
      };
    }

    const fetched = await this.coalescer.run(cacheKey, async (): Promise<IpqueryIntelResult | null> => {
      const url = `https://api.ipquery.io/${encodeURIComponent(parsed.normalized)}`;
      const res = await this.fetchJsonBounded<Record<string, unknown>>('ipquery_io', url, {
        timeoutMs: ADAPTER_TIMEOUT_MS,
      });
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        return null;
      }

      const d = res.data;
      const ispObj = (d.isp && typeof d.isp === 'object' ? d.isp : {}) as Record<string, unknown>;
      const locObj = (d.location && typeof d.location === 'object' ? d.location : {}) as Record<string, unknown>;
      const riskObj = (d.risk && typeof d.risk === 'object' ? d.risk : {}) as Record<string, unknown>;

      let parsedAsn: number | null = null;
      if (typeof ispObj.asn === 'number' && Number.isInteger(ispObj.asn)) {
        parsedAsn = ispObj.asn;
      } else if (typeof ispObj.asn === 'string') {
        const m = /(\d+)/.exec(ispObj.asn.trim());
        if (m) parsedAsn = Number(m[1]);
      }

      const org =
        typeof ispObj.org === 'string' && ispObj.org.trim()
          ? ispObj.org.trim()
          : typeof ispObj.isp === 'string' && ispObj.isp.trim()
            ? ispObj.isp.trim()
            : null;

      const cc =
        typeof locObj.country_code === 'string' && locObj.country_code.trim()
          ? locObj.country_code.trim().toUpperCase()
          : null;
      const geo: GeoLocation | null = cc
        ? {
            source: 'ipquery.io',
            countryCode: cc,
            countryName: countryCodeToZh(cc) ?? (typeof locObj.country === 'string' ? locObj.country : cc),
            region: typeof locObj.state === 'string' && locObj.state ? locObj.state : null,
            city: typeof locObj.city === 'string' && locObj.city ? locObj.city : null,
            latitude: typeof locObj.latitude === 'number' ? locObj.latitude : null,
            longitude: typeof locObj.longitude === 'number' ? locObj.longitude : null,
            timezone: typeof locObj.timezone === 'string' && locObj.timezone ? locObj.timezone : null,
            isp: typeof ispObj.isp === 'string' && ispObj.isp ? ispObj.isp : org,
          }
        : null;

      const observedAt = new Date().toISOString();
      const result: IpqueryIntelResult = {
        geo,
        asn: parsedAsn,
        org,
        isDatacenter: typeof riskObj.is_datacenter === 'boolean' ? riskObj.is_datacenter : null,
        isVpn: typeof riskObj.is_vpn === 'boolean' ? riskObj.is_vpn : null,
        isProxy: typeof riskObj.is_proxy === 'boolean' ? riskObj.is_proxy : null,
        isTor: typeof riskObj.is_tor === 'boolean' ? riskObj.is_tor : null,
        isMobile: typeof riskObj.is_mobile === 'boolean' ? riskObj.is_mobile : null,
        riskScore: typeof riskObj.risk_score === 'number' ? riskObj.risk_score : null,
        observedAt,
      };

      await storage.setIntelCache('ipquery_io', 'ip', parsed.normalized, result, ONE_DAY_MS, observedAt);
      return result;
    });

    if (fetched) {
      return {
        result: fetched,
        vote: this.buildIpqueryVote(fetched),
      };
    }

    return {
      result: null,
      vote: {
        id: 'ipquery_io',
        label: 'ipquery.io',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: new Date().toISOString(),
      },
    };
  }

  private buildIpqueryVote(res: IpqueryIntelResult): ExternalSourceVote {
    const hasRiskSignal =
      res.isProxy !== null ||
      res.isVpn !== null ||
      res.isDatacenter !== null ||
      res.isTor !== null ||
      res.isMobile !== null;
    if (!hasRiskSignal) {
      return {
        id: 'ipquery_io',
        label: 'ipquery.io',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: res.observedAt,
      };
    }
    const flags: string[] = [];
    if (res.isProxy) flags.push('proxy');
    if (res.isVpn) flags.push('vpn');
    if (res.isDatacenter) flags.push('hosting');
    if (res.isTor) flags.push('tor');
    return {
      id: 'ipquery_io',
      label: 'ipquery.io',
      status: flags.length > 0 ? 'hit' : 'clean',
      flags,
      scope: 'ip',
      observedAt: res.observedAt,
    };
  }

  public async queryCloudflareRadar(
    asn: number | null,
    storage: EngineStorage,
  ): Promise<AsnTrafficInfo | null> {
    if (!this.config.cfRadarApiToken || !asn || asn <= 0) return null;
    const target = `as${asn}`;
    const cacheKey = buildIntelCacheKey('cf_radar', 'asn', target);
    const cached = await storage.getIntelCache<AsnTrafficInfo>(cacheKey);
    if (cached?.payload) return cached.payload;

    return this.coalescer.run(cacheKey, async () => {
      const url = `https://api.cloudflare.com/client/v4/radar/http/summary/bot_class?asn=${asn}&dateRange=30d`;
      const res = await this.fetchJsonBounded<{
        success?: boolean;
        result?: {
          summary_0?: Record<string, unknown>;
          summary?: Record<string, unknown>;
        };
      }>('cf_radar', url, {
        headers: {
          Authorization: `Bearer ${this.config.cfRadarApiToken}`,
        },
      });

      if (!res.ok || !res.data || res.data.success !== true) return null;
      const summary = res.data.result?.summary_0 ?? res.data.result?.summary;
      if (!summary || typeof summary !== 'object') return null;

      let rawBot = parseRatioOrPercent(summary.BOT ?? summary.bot);
      let rawHuman = parseRatioOrPercent(summary.HUMAN ?? summary.human);
      if (rawBot === null && rawHuman === null) return null;

      if ((rawBot ?? 0) > 1.0001 || (rawHuman ?? 0) > 1.0001) {
        if (rawBot !== null) rawBot = rawBot / 100;
        if (rawHuman !== null) rawHuman = rawHuman / 100;
      }

      const clamp = (v: number | null) =>
        v === null ? null : Number(Math.max(0, Math.min(1, v)).toFixed(4));

      const info: AsnTrafficInfo = {
        humanRatio: clamp(rawHuman),
        botRatio: clamp(rawBot),
        windowDays: 30,
        source: 'Cloudflare Radar (30d)',
      };
      await storage.setIntelCache('cf_radar', 'asn', target, info, SEVEN_DAYS_MS);
      return info;
    });
  }

  public async queryShodanInternetDb(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<ExposedServicesInfo | null> {
    if (parsed.version !== 4) return null;
    const cacheKey = buildIntelCacheKey('shodan_internetdb', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<ShodanCachePayload>(cacheKey);
    if (cached?.payload) {
      return this.toExposedServices(cached.payload);
    }

    const payload = await this.coalescer.run(cacheKey, async (): Promise<ShodanCachePayload | null> => {
      const url = `https://internetdb.shodan.io/${encodeURIComponent(parsed.normalized)}`;
      const res = await this.fetchJsonBounded<{
        ports?: unknown;
        tags?: unknown;
        cpes?: unknown;
      }>('shodan_internetdb', url, { allow404: true });

      if (!res.ok) return null;

      const observedAt = new Date().toISOString();
      if (res.status === 404 || !res.data) {
        const empty: ShodanCachePayload = { ports: [], tags: [], cpes: [], observedAt };
        await storage.setIntelCache('shodan_internetdb', 'ip', parsed.normalized, empty, TWO_DAYS_MS, observedAt);
        return empty;
      }

      // 仅采集 ports / tags / cpes，绝不采集或落盘 hostnames / vulns
      const ports = Array.isArray(res.data.ports)
        ? res.data.ports.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0 && p <= 65535).slice(0, 64)
        : [];
      const tags = Array.isArray(res.data.tags)
        ? res.data.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim()).slice(0, 32)
        : [];
      const cpes = Array.isArray(res.data.cpes)
        ? res.data.cpes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim()).slice(0, 32)
        : [];

      const record: ShodanCachePayload = { ports, tags, cpes, observedAt };
      await storage.setIntelCache('shodan_internetdb', 'ip', parsed.normalized, record, TWO_DAYS_MS, observedAt);
      return record;
    });

    return payload ? this.toExposedServices(payload) : null;
  }

  private toExposedServices(payload: ShodanCachePayload): ExposedServicesInfo | null {
    if (payload.ports.length === 0 && payload.tags.length === 0 && payload.cpes.length === 0) {
      return null;
    }
    return {
      ports: payload.ports,
      tags: payload.tags,
      cpes: payload.cpes,
      observedAt: payload.observedAt,
      source: 'Shodan InternetDB',
    };
  }

  public async queryAbuseIpDb(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ vote: ExternalSourceVote; isAbuser: boolean | null } | null> {
    if (!this.config.abuseIpDbApiKey) return null;
    const cacheKey = buildIntelCacheKey('abuseipdb', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<AbuseIpDbCachePayload>(cacheKey);
    if (cached?.payload) {
      return this.toAbuseIpDbVote(cached.payload);
    }

    const fetched = await this.coalescer.run(cacheKey, async (): Promise<AbuseIpDbCachePayload | null> => {
      const url = `https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(parsed.normalized)}&maxAgeInDays=90`;
      const res = await this.fetchJsonBounded<{
        data?: {
          abuseConfidenceScore?: number;
          usageType?: string | null;
          isTor?: boolean;
        };
      }>('abuseipdb', url, {
        headers: {
          Key: this.config.abuseIpDbApiKey,
        },
      });

      if (!res.ok || !res.data?.data) return null;
      const observedAt = new Date().toISOString();
      const payload: AbuseIpDbCachePayload = {
        abuseConfidenceScore:
          typeof res.data.data.abuseConfidenceScore === 'number'
            ? res.data.data.abuseConfidenceScore
            : 0,
        usageType: typeof res.data.data.usageType === 'string' ? res.data.data.usageType : null,
        isTor: Boolean(res.data.data.isTor),
        observedAt,
      };
      await storage.setIntelCache('abuseipdb', 'ip', parsed.normalized, payload, ONE_DAY_MS, observedAt);
      return payload;
    });

    if (!fetched) {
      return {
        vote: {
          id: 'abuseipdb',
          label: 'AbuseIPDB',
          status: 'unavailable',
          flags: [],
          scope: 'ip',
          observedAt: new Date().toISOString(),
        },
        isAbuser: null,
      };
    }
    return this.toAbuseIpDbVote(fetched);
  }

  private toAbuseIpDbVote(payload: AbuseIpDbCachePayload): { vote: ExternalSourceVote; isAbuser: boolean } {
    const flags: string[] = [];
    const usage = (payload.usageType || '').toLowerCase();
    const isAbuser = payload.abuseConfidenceScore >= 50;
    if (payload.abuseConfidenceScore >= 25) flags.push('abuser');
    if (payload.isTor) flags.push('tor');
    if (usage.includes('data center') || usage.includes('web hosting') || usage.includes('transit')) {
      flags.push('hosting');
    }
    if (usage.includes('proxy') || usage.includes('vpn')) {
      flags.push('proxy');
    }
    return {
      vote: {
        id: 'abuseipdb',
        label: 'AbuseIPDB',
        status: flags.length > 0 ? 'hit' : 'clean',
        flags,
        scope: 'ip',
        observedAt: payload.observedAt,
      },
      isAbuser,
    };
  }

  public async queryProxyCheck(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ vote: ExternalSourceVote; isProxy: boolean; isVpn: boolean; isDatacenter: boolean } | null> {
    if (!this.config.proxyCheckApiKey) return null;
    const cacheKey = buildIntelCacheKey('proxycheck', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<ProxyCheckCachePayload>(cacheKey);
    if (cached?.payload) {
      return this.toProxyCheckVote(cached.payload);
    }

    const fetched = await this.coalescer.run(cacheKey, async (): Promise<ProxyCheckCachePayload | null> => {
      const url = `https://proxycheck.io/v2/${encodeURIComponent(parsed.normalized)}?key=${encodeURIComponent(this.config.proxyCheckApiKey)}&vpn=1&asn=1&risk=1`;
      const res = await this.fetchJsonBounded<Record<string, unknown>>('proxycheck', url);
      if (!res.ok || !res.data || res.data.status === 'error' || res.data.status === 'denied') {
        return null;
      }

      const rawEntry = res.data[parsed.normalized] ??
        Object.entries(res.data).find(([k, v]) => k !== 'status' && typeof v === 'object' && v !== null)?.[1];
      if (!rawEntry || typeof rawEntry !== 'object') return null;

      const entry = rawEntry as Record<string, unknown>;
      const observedAt = new Date().toISOString();
      const payload: ProxyCheckCachePayload = {
        isProxy: String(entry.proxy || '').toLowerCase() === 'yes',
        type: typeof entry.type === 'string' ? entry.type : null,
        risk: typeof entry.risk === 'number' ? entry.risk : null,
        observedAt,
      };
      await storage.setIntelCache('proxycheck', 'ip', parsed.normalized, payload, ONE_DAY_MS, observedAt);
      return payload;
    });

    if (!fetched) {
      return {
        vote: {
          id: 'proxycheck',
          label: 'proxycheck.io',
          status: 'unavailable',
          flags: [],
          scope: 'ip',
          observedAt: new Date().toISOString(),
        },
        isProxy: false,
        isVpn: false,
        isDatacenter: false,
      };
    }
    return this.toProxyCheckVote(fetched);
  }

  private toProxyCheckVote(payload: ProxyCheckCachePayload): {
    vote: ExternalSourceVote;
    isProxy: boolean;
    isVpn: boolean;
    isDatacenter: boolean;
  } {
    const flags: string[] = [];
    const typeLower = (payload.type || '').toLowerCase();
    const isVpn = typeLower === 'vpn' || typeLower === 'wireguard' || typeLower === 'openvpn';
    const isDatacenter = typeLower.includes('hosting') || typeLower.includes('data center');
    const isProxy = payload.isProxy && !isVpn;
    if (payload.isProxy) flags.push('proxy');
    if (isVpn) flags.push('vpn');
    if (isDatacenter) flags.push('hosting');
    if ((payload.risk ?? 0) >= 66) flags.push('abuser');

    return {
      vote: {
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: flags.length > 0 ? 'hit' : 'clean',
        flags,
        scope: 'ip',
        observedAt: payload.observedAt,
      },
      isProxy,
      isVpn,
      isDatacenter,
    };
  }

  public async queryFallbackGeo(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ geo: GeoLocation; asn: number | null; org: string | null } | null> {
    const netTarget =
      parsed.version === 4 && parsed.cidr24
        ? parsed.cidr24
        : parsed.version === 6 && parsed.cidr48
          ? parsed.cidr48
          : parsed.normalized;
    const cacheKey = buildIntelCacheKey('ipwho_is', 'network', netTarget);
    const cached = await storage.getIntelCache<{ geo: GeoLocation; asn: number | null; org: string | null }>(cacheKey);
    if (cached?.payload) return cached.payload;

    return this.coalescer.run(cacheKey, async () => {
      const url = `https://ipwho.is/${encodeURIComponent(parsed.normalized)}`;
      const res = await this.fetchJsonBounded<{
        success?: boolean;
        country?: string;
        country_code?: string;
        region?: string;
        city?: string;
        latitude?: number;
        longitude?: number;
        timezone?: { id?: string };
        connection?: { asn?: number; org?: string; isp?: string };
      }>('ipwho_is', url);
      if (!res.ok || !res.data || res.data.success !== true || !res.data.country_code) {
        return null;
      }
      const cc = res.data.country_code.toUpperCase();
      const out = {
        geo: {
          source: 'ipwho.is',
          countryCode: cc,
          countryName: countryCodeToZh(cc) ?? res.data.country ?? cc,
          region: res.data.region ?? null,
          city: res.data.city ?? null,
          latitude: typeof res.data.latitude === 'number' ? res.data.latitude : null,
          longitude: typeof res.data.longitude === 'number' ? res.data.longitude : null,
          timezone: res.data.timezone?.id ?? null,
          isp: res.data.connection?.isp ?? res.data.connection?.org ?? null,
        } satisfies GeoLocation,
        asn: typeof res.data.connection?.asn === 'number' ? res.data.connection.asn : null,
        org: res.data.connection?.org ?? res.data.connection?.isp ?? null,
      };
      await storage.setIntelCache('ipwho_is', 'network', netTarget, out, FOURTEEN_DAYS_MS);
      return out;
    });
  }
}

export function buildExternalConsensus(sources: ExternalSourceVote[]): ExternalConsensusInfo {
  let succeededSources = 0;
  let proxyVotes = 0;
  let vpnVotes = 0;
  let hostingVotes = 0;
  let abuserVotes = 0;

  for (const s of sources) {
    if (s.status !== 'unavailable') succeededSources += 1;
    if (s.status === 'hit') {
      if (s.flags.includes('proxy')) proxyVotes += 1;
      if (s.flags.includes('vpn')) vpnVotes += 1;
      if (s.flags.includes('hosting')) hostingVotes += 1;
      if (s.flags.includes('abuser')) abuserVotes += 1;
    }
  }

  return {
    checkedSources: sources.length,
    succeededSources,
    proxyVotes,
    vpnVotes,
    hostingVotes,
    abuserVotes,
    sources,
  };
}
