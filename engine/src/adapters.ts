/**
 * 可插拔外部情报适配器集合：
 * - ipquery.io（免费免密钥多源风险识别：is_proxy/is_vpn/is_tor/is_datacenter/is_mobile，IP 级 24h 缓存，4 态输出）
 * - ipapi.is 已停用：其条款 §2.3 禁止用其数据回答第三方的 IP 查询，本引擎不再请求、不再读取其缓存。
 * - Cloudflare Radar（配置 CF_RADAR_API_TOKEN 时查 ASN 近 30 天人类/机器比，按 ASN 缓 7 天）
 * - Shodan InternetDB（仅 IPv4 /32 缓 48h，仅采集 ports / tags / cpes）
 * - AbuseIPDB（按需配 Key 启用，4 态输出）
 * - proxycheck.io（v2 整条链路映射、72h 上游观测到期缓存、UTC-7 跨实例持久化额度 + 调用类别优先级 + 影子模式、4 态输出）
 * - 统一带预算控制、单源熔断、在途合并与严格字节/超时上限保护。
 */

import { getEffectiveLimitForCallClass, type EngineConfig } from './config';
import { buildIntelCacheKey, type EngineStorage } from './db';
import { countryCodeToZh, type ParsedIp } from './ip-utils';
import {
  CircuitBreaker,
  DailyBudgetTracker,
  getQuotaDayUtcMinus7,
  getQuotaHourUtcMinus7,
  InFlightCoalescer,
  parseRetryAfterSeconds,
  readResponseTextBounded,
} from './resilience';
import type {
  AsnTrafficInfo,
  ExposedServicesInfo,
  ExternalConsensusInfo,
  ExternalProxyHint,
  ExternalSourceUnavailableReason,
  ExternalSourceVote,
  GeoLocation,
  InspectCallClass,
  VpnLabelKind,
} from './types';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
export const PROXYCHECK_CACHE_TTL_MS = 72 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const ADAPTER_TIMEOUT_MS = 1700;
const ADAPTER_MAX_BYTES = 256 * 1024;

/** proxycheck 缓存结构版本与新键命名空间：彻底淘汰缺少 operator 的旧缓存 */
export const PROXYCHECK_CACHE_SOURCE = 'proxycheck_v2';
export const PROXYCHECK_SHADOW_SEEN_SOURCE = 'proxycheck_shadow_seen';
export const PROXYCHECK_CACHE_SCHEMA_VERSION = 2;

/** proxycheck 仅作提示、绝不计分/绝不并入 isProxy 的代理类型白名单（小写匹配） */
const PROXYCHECK_PROXY_HINT_TYPES = new Set([
  'socks',
  'socks4',
  'socks4a',
  'socks5',
  'http',
  'https',
  'compromised server',
  'open proxy',
  'web proxy',
  'public proxy',
  'anonymous proxy',
  'proxy',
]);

const PROXYCHECK_METADATA_KEYS = new Set([
  'status',
  'message',
  'node',
  'query time',
  'block',
  'block_reason',
  'attack history',
]);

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

interface AbuseIpDbCachePayload {
  abuseConfidenceScore: number;
  usageType: string | null;
  isTor: boolean;
  observedAt: string;
}

/**
 * proxycheck v2 缓存载荷：
 * - 显式携带 schemaVersion=2 与 operatorName（缺少 operator 的旧缓存绝不复用）；
 * - 严禁存储或透出 risk 字段。
 */
export interface ProxyCheckCachePayload {
  schemaVersion: 2;
  proxy: boolean;
  type: string | null;
  operatorName: string | null;
  observedAt: string;
}

export interface ProxyCheckOutcome {
  vote: ExternalSourceVote;
  /** 仅当 proxy=yes & type=VPN & 有 operator.name 时为 true，其余一律 null */
  isVpn: boolean | null;
  /** 仅当 proxy=yes & type=TOR 时为 true，其余一律 null */
  isTor: boolean | null;
  vpnService: string | null;
  vpnServiceSource: string | null;
  vpnRole: VpnLabelKind | null;
  /** SOCKS/HTTP/Compromised Server 等代理类型的独立提示（绝不进入 isProxy 或 proxyVotes） */
  proxyHint: ExternalProxyHint | null;
  /** 上游观测时间（命中真实响应或有效 72h 缓存时非空） */
  upstreamObservedAt: string | null;
  /** 两层共享的绝对缓存过期时间（严格为 upstreamObservedAt + 72h） */
  cacheExpiresAt: string | null;
}

export interface QueryProxyCheckOptions {
  callClass?: InspectCallClass;
  ownListConcluded?: boolean;
  nowMs?: number;
}

interface ShodanCachePayload {
  ports: number[];
  tags: string[];
  cpes: string[];
  observedAt: string;
}

type BoundedFetchResult<T> =
  | { ok: true; data: T | null; status: number }
  | { ok: false; reason: ExternalSourceUnavailableReason; status?: number };

function parseRatioOrPercent(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isQuotaMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('limit') ||
    lower.includes('exhausted') ||
    lower.includes('quota') ||
    lower.includes('queries') ||
    lower.includes('burst')
  );
}

/**
 * 纯函数：解析 proxycheck.io v2 JSON 响应并做严格结构校验。
 * 绝不读取、保存或映射 risk 字段；对 error / denied / 缺字段精确返回 unavailableReason。
 */
export function parseProxyCheckResponsePayload(
  data: unknown,
  targetIp: string,
  observedAt: string,
):
  | { ok: true; payload: ProxyCheckCachePayload }
  | { ok: false; reason: ExternalSourceUnavailableReason; detail?: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: 'invalid_response', detail: 'proxycheck 返回非对象响应' };
  }

  const record = data as Record<string, unknown>;
  const statusStr = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
  const msg = typeof record.message === 'string' ? record.message.trim() : '';

  if (statusStr === 'denied') {
    if (isQuotaMessage(msg)) {
      return { ok: false, reason: 'quota_exhausted', detail: 'proxycheck：今日额度已用完' };
    }
    return {
      ok: false,
      reason: 'http_error',
      detail: msg ? `proxycheck 拒绝请求（${msg}）` : 'proxycheck 拒绝请求',
    };
  }

  if (statusStr === 'error') {
    return {
      ok: false,
      reason: 'invalid_response',
      detail: msg ? `proxycheck 返回错误（${msg}）` : 'proxycheck 返回错误状态',
    };
  }

  if (statusStr !== 'ok' && statusStr !== 'warning') {
    return { ok: false, reason: 'invalid_response', detail: 'proxycheck 缺少有效 status 字段' };
  }

  let rawEntry: unknown = record[targetIp];
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    const fallbackPair = Object.entries(record).find(
      ([k, v]) =>
        !PROXYCHECK_METADATA_KEYS.has(k.toLowerCase()) &&
        typeof v === 'object' &&
        v !== null &&
        !Array.isArray(v),
    );
    rawEntry = fallbackPair?.[1];
  }

  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return { ok: false, reason: 'invalid_response', detail: 'proxycheck 响应缺少目标 IP 数据节点' };
  }

  const entry = rawEntry as Record<string, unknown>;
  const proxyRaw = typeof entry.proxy === 'string' ? entry.proxy.trim().toLowerCase() : '';
  if (proxyRaw !== 'yes' && proxyRaw !== 'no') {
    return { ok: false, reason: 'invalid_response', detail: 'proxycheck 缺少有效 proxy 字段' };
  }

  const rawType = typeof entry.type === 'string' && entry.type.trim() ? entry.type.trim() : null;
  let operatorName: string | null = null;
  if (entry.operator && typeof entry.operator === 'object' && !Array.isArray(entry.operator)) {
    const op = entry.operator as Record<string, unknown>;
    if (typeof op.name === 'string' && op.name.trim()) {
      operatorName = op.name.trim();
    }
  }

  return {
    ok: true,
    payload: {
      schemaVersion: PROXYCHECK_CACHE_SCHEMA_VERSION,
      proxy: proxyRaw === 'yes',
      type: rawType,
      operatorName,
      observedAt,
    },
  };
}

/**
 * 纯函数：按 2.1 整条链路规格将校验后的 proxycheck 载荷映射为四态投票与结构化信号。
 * - VPN + operator.name -> hit, flags=['vpn'], isVpn=true, vpnService, vpnServiceSource='proxycheck', vpnRole='external_labeled'
 * - VPN 无 operator.name（泛标） -> clean, flags=[], detail='proxycheck：VPN/机房类泛标', 绝不进任何布尔值/计分
 * - SOCKS/HTTP/Compromised Server/Open Proxy -> hit, flags=[], proxyHintType, proxyHint, 绝不进 proxyVotes 或 isProxy
 * - TOR -> hit, flags=['tor'], isTor=true, detail='proxycheck 标为 Tor 出口'
 * - WireGuard / OpenVPN / 未知 type -> clean, flags=[], rawType 与 detail 原文保留
 * - proxy: "no" -> clean, flags=[], 不展示命中
 */
export function mapProxyCheckPayloadToOutcome(
  payload: ProxyCheckCachePayload,
  options: { cached: boolean } = { cached: false },
): ProxyCheckOutcome {
  const observedMs = Date.parse(payload.observedAt);
  const cacheExpiresAt = Number.isFinite(observedMs)
    ? new Date(observedMs + PROXYCHECK_CACHE_TTL_MS).toISOString()
    : null;

  const baseVote: Omit<ExternalSourceVote, 'status' | 'flags'> = {
    id: 'proxycheck',
    label: 'proxycheck.io',
    scope: 'ip',
    observedAt: payload.observedAt,
    cached: options.cached,
    cachedAt: options.cached ? payload.observedAt : null,
    rawType: payload.type,
  };

  if (!payload.proxy) {
    return {
      vote: {
        ...baseVote,
        status: 'clean',
        flags: [],
      },
      isVpn: null,
      isTor: null,
      vpnService: null,
      vpnServiceSource: null,
      vpnRole: null,
      proxyHint: null,
      upstreamObservedAt: payload.observedAt,
      cacheExpiresAt,
    };
  }

  const typeLower = (payload.type ?? '').trim().toLowerCase();

  // 1. TOR 出口（不区分大小写）
  if (typeLower === 'tor') {
    return {
      vote: {
        ...baseVote,
        status: 'hit',
        flags: ['tor'],
        detail: 'proxycheck 标为 Tor 出口',
      },
      isVpn: null,
      isTor: true,
      vpnService: null,
      vpnServiceSource: null,
      vpnRole: null,
      proxyHint: null,
      upstreamObservedAt: payload.observedAt,
      cacheExpiresAt,
    };
  }

  // 2. VPN：区分“带厂商名”与“无厂商名泛标”
  if (typeLower === 'vpn') {
    if (payload.operatorName) {
      return {
        vote: {
          ...baseVote,
          status: 'hit',
          flags: ['vpn'],
          vpnService: payload.operatorName,
          vpnRole: 'external_labeled',
          detail: `proxycheck 标为 VPN（${payload.operatorName}）`,
        },
        isVpn: true,
        isTor: null,
        vpnService: payload.operatorName,
        vpnServiceSource: 'proxycheck',
        vpnRole: 'external_labeled',
        proxyHint: null,
        upstreamObservedAt: payload.observedAt,
        cacheExpiresAt,
      };
    }

    // 泛标 VPN（无 operator.name）：绝不打任何标记、绝不并入任何布尔值、不参与判型与计分
    return {
      vote: {
        ...baseVote,
        status: 'clean',
        flags: [],
        detail: 'proxycheck：VPN/机房类泛标',
      },
      isVpn: null,
      isTor: null,
      vpnService: null,
      vpnServiceSource: null,
      vpnRole: null,
      proxyHint: null,
      upstreamObservedAt: payload.observedAt,
      cacheExpiresAt,
    };
  }

  // 3. SOCKS / HTTP / Compromised Server / Open Proxy 等代理类型：仅作独立提示，绝不进 proxy 投票或 isProxy
  if (PROXYCHECK_PROXY_HINT_TYPES.has(typeLower)) {
    const displayType = payload.type ?? 'Proxy';
    return {
      vote: {
        ...baseVote,
        status: 'hit',
        flags: [],
        proxyHintType: displayType,
        detail: `proxycheck 标为代理（${displayType}）`,
      },
      isVpn: null,
      isTor: null,
      vpnService: null,
      vpnServiceSource: null,
      vpnRole: null,
      proxyHint: {
        source: 'proxycheck',
        type: displayType,
        observedAt: payload.observedAt,
      },
      upstreamObservedAt: payload.observedAt,
      cacheExpiresAt,
    };
  }

  // 4. WireGuard / OpenVPN / 未知 type：不打类型/计分标记，rawType 与 detail 原文保留
  const rawDisplay = payload.type ?? 'unknown';
  return {
    vote: {
      ...baseVote,
      status: 'clean',
      flags: [],
      rawType: payload.type,
      detail: `proxycheck：${rawDisplay}`,
    },
    isVpn: null,
    isTor: null,
    vpnService: null,
    vpnServiceSource: null,
    vpnRole: null,
    proxyHint: null,
    upstreamObservedAt: payload.observedAt,
    cacheExpiresAt,
  };
}

function makeProxyCheckEmptyOutcome(vote: ExternalSourceVote): ProxyCheckOutcome {
  return {
    vote,
    isVpn: null,
    isTor: null,
    vpnService: null,
    vpnServiceSource: null,
    vpnRole: null,
    proxyHint: null,
    upstreamObservedAt: null,
    cacheExpiresAt: null,
  };
}

function isValidProxyCheckV2Cache(
  payload: unknown,
  nowMs: number,
): payload is ProxyCheckCachePayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const p = payload as Partial<ProxyCheckCachePayload>;
  if (p.schemaVersion !== PROXYCHECK_CACHE_SCHEMA_VERSION) return false;
  if (typeof p.proxy !== 'boolean') return false;
  if (p.type !== null && typeof p.type !== 'string') return false;
  if (p.operatorName !== null && typeof p.operatorName !== 'string') return false;
  if (typeof p.observedAt !== 'string') return false;
  const observedMs = Date.parse(p.observedAt);
  if (!Number.isFinite(observedMs)) return false;
  // 严格从上游观测时间算起，超过 72 小时即视作失效
  return observedMs + PROXYCHECK_CACHE_TTL_MS > nowMs;
}

export class IntelAdapters {
  public readonly budget: DailyBudgetTracker;
  public readonly breaker: CircuitBreaker;
  private readonly coalescer = new InFlightCoalescer();

  constructor(
    private readonly config: EngineConfig,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.budget = new DailyBudgetTracker(
      {
        ipquery_io: config.limits.ipqueryDailyLimit,
        cf_radar: config.limits.cfRadarDailyLimit,
        shodan_internetdb: config.limits.shodanDailyLimit,
        abuseipdb: config.limits.abuseIpDbDailyLimit,
        proxycheck: config.limits.proxyCheckDailyLimit,
        ipwho_is: config.limits.ipwhoDailyLimit,
      },
      {
        proxycheck: getQuotaDayUtcMinus7,
      },
    );
    this.breaker = new CircuitBreaker(3, 60_000);
  }

  private async fetchJsonBounded<T>(
    sourceId: string,
    url: string,
    options: {
      headers?: Record<string, string>;
      timeoutMs?: number;
      allow404?: boolean;
      skipMemoryBudget?: boolean;
      skipBreakerCheck?: boolean;
      recordSuccessInFetch?: boolean;
      nowMs?: number;
    } = {},
  ): Promise<BoundedFetchResult<T>> {
    const nowMs = options.nowMs ?? Date.now();
    if (!options.skipBreakerCheck && !this.breaker.canRequest(sourceId, nowMs)) {
      return { ok: false, reason: 'circuit_open' };
    }
    if (!options.skipMemoryBudget && !this.budget.tryConsume(sourceId, nowMs)) {
      return { ok: false, reason: 'quota_exhausted' };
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
        this.breaker.recordFailure(sourceId, {
          immediateOpen: true,
          cooldownMs: retrySec * 1000,
          nowMs,
        });
        return { ok: false, reason: 'quota_exhausted', status: 429 };
      }

      if (options.allow404 && res.status === 404) {
        if (options.recordSuccessInFetch !== false) {
          this.breaker.recordSuccess(sourceId);
        }
        return { ok: true, data: null, status: 404 };
      }

      if (!res.ok) {
        this.breaker.recordFailure(sourceId, {
          cooldownMs: res.status >= 500 ? 60_000 : 120_000,
          nowMs,
        });
        return { ok: false, reason: 'http_error', status: res.status };
      }

      const { text } = await readResponseTextBounded(res, ADAPTER_MAX_BYTES, controller);
      let json: T;
      try {
        json = JSON.parse(text) as T;
      } catch {
        this.breaker.recordFailure(sourceId, { nowMs });
        return { ok: false, reason: 'invalid_response', status: res.status };
      }

      if (options.recordSuccessInFetch !== false) {
        this.breaker.recordSuccess(sourceId);
      }
      return { ok: true, data: json, status: res.status };
    } catch (err) {
      this.breaker.recordFailure(sourceId, { nowMs });
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return { ok: false, reason: 'timeout' };
      }
      if (err instanceof Error && err.message.includes('exceeds')) {
        return { ok: false, reason: 'invalid_response' };
      }
      return { ok: false, reason: 'http_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 免费免密钥多源风险情报 ipquery.io（严格按单 IP /32 或 /128 缓存 24h，绝不聚合到 IPv6 /64）。
   */
  public async queryIpQueryIo(
    parsed: ParsedIp,
    storage: EngineStorage,
  ): Promise<{ result: IpqueryIntelResult | null; vote: ExternalSourceVote }> {
    if (parsed.isPrivate || parsed.isBogon) {
      return {
        result: null,
        vote: {
          id: 'ipquery_io',
          label: 'ipquery.io',
          status: 'skipped',
          flags: [],
          scope: 'ip',
          observedAt: new Date().toISOString(),
          cached: false,
          cachedAt: null,
          skipReason: 'private_ip',
        },
      };
    }

    const cacheKey = buildIntelCacheKey('ipquery_io', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<IpqueryIntelResult>(cacheKey);
    if (cached?.payload) {
      return {
        result: cached.payload,
        vote: this.buildIpqueryVote(cached.payload, true),
      };
    }

    const fetched = await this.coalescer.run(
      cacheKey,
      async (): Promise<
        { ok: true; result: IpqueryIntelResult } | { ok: false; reason: ExternalSourceUnavailableReason }
      > => {
        const url = `https://api.ipquery.io/${encodeURIComponent(parsed.normalized)}`;
        const res = await this.fetchJsonBounded<Record<string, unknown>>('ipquery_io', url, {
          timeoutMs: ADAPTER_TIMEOUT_MS,
        });
        if (!res.ok) {
          return { ok: false, reason: res.reason };
        }
        if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
          return { ok: false, reason: 'invalid_response' };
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
        return { ok: true, result };
      },
    );

    if (fetched.ok) {
      return {
        result: fetched.result,
        vote: this.buildIpqueryVote(fetched.result, false),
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
        unavailableReason: fetched.reason,
        cached: false,
        cachedAt: null,
      },
    };
  }

  private buildIpqueryVote(res: IpqueryIntelResult, cached: boolean): ExternalSourceVote {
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
        unavailableReason: 'invalid_response',
        cached,
        cachedAt: cached ? res.observedAt : null,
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
      cached,
      cachedAt: cached ? res.observedAt : null,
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
    if (parsed.isPrivate || parsed.isBogon) {
      return {
        vote: {
          id: 'abuseipdb',
          label: 'AbuseIPDB',
          status: 'skipped',
          flags: [],
          scope: 'ip',
          observedAt: new Date().toISOString(),
          cached: false,
          cachedAt: null,
          skipReason: 'private_ip',
        },
        isAbuser: null,
      };
    }

    const cacheKey = buildIntelCacheKey('abuseipdb', 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<AbuseIpDbCachePayload>(cacheKey);
    if (cached?.payload) {
      return this.toAbuseIpDbVote(cached.payload, true);
    }

    const fetched = await this.coalescer.run(
      cacheKey,
      async (): Promise<
        { ok: true; payload: AbuseIpDbCachePayload } | { ok: false; reason: ExternalSourceUnavailableReason }
      > => {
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

        if (!res.ok) return { ok: false, reason: res.reason };
        if (!res.data?.data) return { ok: false, reason: 'invalid_response' };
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
        return { ok: true, payload };
      },
    );

    if (!fetched.ok) {
      return {
        vote: {
          id: 'abuseipdb',
          label: 'AbuseIPDB',
          status: 'unavailable',
          flags: [],
          scope: 'ip',
          observedAt: new Date().toISOString(),
          unavailableReason: fetched.reason,
          cached: false,
          cachedAt: null,
        },
        isAbuser: null,
      };
    }
    return this.toAbuseIpDbVote(fetched.payload, false);
  }

  private toAbuseIpDbVote(
    payload: AbuseIpDbCachePayload,
    cached: boolean,
  ): { vote: ExternalSourceVote; isAbuser: boolean } {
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
        cached,
        cachedAt: cached ? payload.observedAt : null,
      },
      isAbuser,
    };
  }

  /**
   * proxycheck.io v2 整条链路适配器：
   * - 支持 4 态（hit / clean / skipped / unavailable）与精确 unavailableReason；
   * - 升级为 proxycheck_v2 命名空间 + schemaVersion=2，彻底作废缺少 operator 的旧缓存；
   * - 严格从上游观测时间算起 72h 缓存，并透出 upstreamObservedAt 与 cacheExpiresAt；
   * - 跨实例持久化 UTC-7 额度日原子预算 + 调用类别优先级（self_check > ip_lookup > tools_api）；
   * - 支持 PROXYCHECK_SHADOW_MODE 影子计数（每日需求、小时峰值、自有名单跳过、额度跳过，绝不发真实请求）。
   */
  public async queryProxyCheck(
    parsed: ParsedIp,
    storage: EngineStorage,
    options: QueryProxyCheckOptions = {},
  ): Promise<ProxyCheckOutcome> {
    const nowMs = options.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const quotaDay = getQuotaDayUtcMinus7(nowMs);
    const hourKey = getQuotaHourUtcMinus7(nowMs);
    const callClass: InspectCallClass = options.callClass ?? 'self_check';

    // 1. 私网 / 保留地址：策略跳过，不请求上游
    if (parsed.isPrivate || parsed.isBogon) {
      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'skipped',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        cached: false,
        cachedAt: null,
        skipReason: 'private_ip',
        detail: '私网或保留地址，按策略跳过 proxycheck',
      });
    }

    // 2. 主站离线自有名单已能直接下结论（Tor / 名单内 VPN / Apple 中继 / WARP 等）：策略跳过
    if (options.ownListConcluded === true) {
      await storage.recordDailyQuotaMetrics('proxycheck', quotaDay, { skippedOwnList: 1 });
      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'skipped',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        cached: false,
        cachedAt: null,
        skipReason: 'own_list_concluded',
        detail: '自有名单已下结论，按策略跳过 proxycheck',
      });
    }

    // 3. 查询 v2 缓存（严格校验 schemaVersion=2 且未超过上游观测时间 + 72h；绝不读旧 proxycheck:ip:<ip> 缓存）
    const cacheKey = buildIntelCacheKey(PROXYCHECK_CACHE_SOURCE, 'ip', parsed.normalized);
    const cached = await storage.getIntelCache<ProxyCheckCachePayload>(cacheKey, nowMs);
    if (cached && isValidProxyCheckV2Cache(cached.payload, nowMs)) {
      return mapProxyCheckPayloadToOutcome(cached.payload, { cached: true });
    }

    // 4. 影子模式（无 Key 或显式启用 PROXYCHECK_SHADOW_MODE 时激活）：只计数不真调上游
    if (this.config.proxyCheckShadowMode) {
      const shadowCacheKey = buildIntelCacheKey(PROXYCHECK_SHADOW_SEEN_SOURCE, 'ip', parsed.normalized);
      const seen = await storage.getIntelCache<{ observedAt: string }>(shadowCacheKey, nowMs);
      const seenMs = seen?.payload?.observedAt ? Date.parse(seen.payload.observedAt) : Number.NaN;
      if (Number.isFinite(seenMs) && seenMs + PROXYCHECK_CACHE_TTL_MS > nowMs) {
        return makeProxyCheckEmptyOutcome({
          id: 'proxycheck',
          label: 'proxycheck.io',
          status: 'skipped',
          flags: [],
          scope: 'ip',
          observedAt: nowIso,
          cached: false,
          cachedAt: null,
          skipReason: 'shadow_mode',
          detail: 'proxycheck 影子模式（72h 模拟缓存命中），未请求上游',
        });
      }

      const row = await storage.getDailyQuotaRow('proxycheck', quotaDay);
      const simulatedUsed = Math.max(0, row.shadowDemandCount - row.shadowSkippedQuota);
      const effectiveLimit = getEffectiveLimitForCallClass(
        this.config.limits.proxyCheckDailyLimit,
        callClass,
        this.config.proxyCheckPriorityThresholds,
      );
      const wouldExceedQuota = simulatedUsed >= effectiveLimit;
      await storage.recordDailyQuotaMetrics('proxycheck', quotaDay, {
        shadowDemand: 1,
        hourKey,
        skippedQuota: wouldExceedQuota ? 1 : 0,
      });

      if (!wouldExceedQuota) {
        const shadowExpiresAt = new Date(nowMs + PROXYCHECK_CACHE_TTL_MS).toISOString();
        await storage.setIntelCache(
          PROXYCHECK_SHADOW_SEEN_SOURCE,
          'ip',
          parsed.normalized,
          { observedAt: nowIso },
          PROXYCHECK_CACHE_TTL_MS,
          nowIso,
          shadowExpiresAt,
          nowMs,
        );
      }

      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'skipped',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        cached: false,
        cachedAt: null,
        skipReason: 'shadow_mode',
        detail: wouldExceedQuota
          ? 'proxycheck 影子模式（已达模拟额度阈值），未请求上游'
          : 'proxycheck 影子模式（已记录需求量），未请求上游',
      });
    }

    // 5. 非 shadow 模式但未配置 API Key -> 明确返回 not_configured
    if (!this.config.proxyCheckApiKey) {
      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        unavailableReason: 'not_configured',
        cached: false,
        cachedAt: null,
        detail: 'proxycheck 未配置 API Key',
      });
    }

    // 6. 若同 IP 已有在途真实请求，直接并发合并复用，避免重复消费额度
    const inFlight = this.coalescer.get<ProxyCheckOutcome>(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    // 7. 熔断检查（不消耗额度）
    if (!this.breaker.canRequest('proxycheck', nowMs)) {
      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        unavailableReason: 'circuit_open',
        cached: false,
        cachedAt: null,
        detail: 'proxycheck 熔断冷却中',
      });
    }

    // 8. 持久化跨实例 UTC-7 原子预算消费（含调用类别优先级分级阈值）
    const dailyLimit = this.config.limits.proxyCheckDailyLimit;
    const effectiveLimit = getEffectiveLimitForCallClass(
      dailyLimit,
      callClass,
      this.config.proxyCheckPriorityThresholds,
    );
    const consumed = await storage.tryConsumeDailyQuota('proxycheck', quotaDay, effectiveLimit);
    this.budget.syncExternalUsage('proxycheck', quotaDay, consumed.usedCount);

    if (!consumed.allowed) {
      await storage.recordDailyQuotaMetrics('proxycheck', quotaDay, { skippedQuota: 1 });
      const isPriorityThrottled = effectiveLimit < dailyLimit && consumed.usedCount < dailyLimit;
      return makeProxyCheckEmptyOutcome({
        id: 'proxycheck',
        label: 'proxycheck.io',
        status: 'unavailable',
        flags: [],
        scope: 'ip',
        observedAt: nowIso,
        unavailableReason: 'quota_exhausted',
        cached: false,
        cachedAt: null,
        detail: isPriorityThrottled
          ? `proxycheck：${callClass} 调用类别已达日额度保留阈值`
          : 'proxycheck：今日额度已用完',
      });
    }

    // 9. 发起上游请求并做在途合并
    return this.coalescer.run(cacheKey, async (): Promise<ProxyCheckOutcome> => {
      const url = `https://proxycheck.io/v2/${encodeURIComponent(parsed.normalized)}?key=${encodeURIComponent(this.config.proxyCheckApiKey)}&vpn=1&asn=1&risk=1`;
      const res = await this.fetchJsonBounded<Record<string, unknown>>('proxycheck', url, {
        skipMemoryBudget: true,
        skipBreakerCheck: true,
        recordSuccessInFetch: false,
        nowMs,
      });

      if (!res.ok) {
        if (res.reason === 'quota_exhausted') {
          await storage.recordDailyQuotaMetrics('proxycheck', quotaDay, { skippedQuota: 1 });
        }
        return makeProxyCheckEmptyOutcome({
          id: 'proxycheck',
          label: 'proxycheck.io',
          status: 'unavailable',
          flags: [],
          scope: 'ip',
          observedAt: nowIso,
          unavailableReason: res.reason,
          cached: false,
          cachedAt: null,
          detail:
            res.reason === 'quota_exhausted'
              ? 'proxycheck：上游返回额度限制'
              : res.reason === 'timeout'
                ? 'proxycheck 请求超时'
                : res.reason === 'invalid_response'
                  ? 'proxycheck 返回无效响应'
                  : 'proxycheck 上游接口异常',
        });
      }

      const parsedPayload = parseProxyCheckResponsePayload(res.data, parsed.normalized, nowIso);
      if (!parsedPayload.ok) {
        if (parsedPayload.reason === 'quota_exhausted') {
          this.breaker.recordFailure('proxycheck', {
            immediateOpen: true,
            cooldownMs: 90_000,
            nowMs,
          });
          await storage.recordDailyQuotaMetrics('proxycheck', quotaDay, { skippedQuota: 1 });
        } else {
          this.breaker.recordFailure('proxycheck', { nowMs });
        }
        return makeProxyCheckEmptyOutcome({
          id: 'proxycheck',
          label: 'proxycheck.io',
          status: 'unavailable',
          flags: [],
          scope: 'ip',
          observedAt: nowIso,
          unavailableReason: parsedPayload.reason,
          cached: false,
          cachedAt: null,
          detail: parsedPayload.detail ?? 'proxycheck 响应无效',
        });
      }

      this.breaker.recordSuccess('proxycheck');
      const expiresAtIso = new Date(
        Date.parse(parsedPayload.payload.observedAt) + PROXYCHECK_CACHE_TTL_MS,
      ).toISOString();
      await storage.setIntelCache(
        PROXYCHECK_CACHE_SOURCE,
        'ip',
        parsed.normalized,
        parsedPayload.payload,
        PROXYCHECK_CACHE_TTL_MS,
        parsedPayload.payload.observedAt,
        expiresAtIso,
        nowMs,
      );
      return mapProxyCheckPayloadToOutcome(parsedPayload.payload, { cached: false });
    });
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
  let checkedSources = 0;
  let succeededSources = 0;
  let skippedSources = 0;
  let proxyVotes = 0;
  let vpnVotes = 0;
  let torVotes = 0;
  let hostingVotes = 0;
  let abuserVotes = 0;

  for (const s of sources) {
    if (s.status === 'skipped') {
      skippedSources += 1;
      continue;
    }
    checkedSources += 1;
    if (s.status === 'hit' || s.status === 'clean') {
      succeededSources += 1;
    }
    if (s.status === 'hit') {
      if (s.flags.includes('proxy')) proxyVotes += 1;
      if (s.flags.includes('vpn')) vpnVotes += 1;
      if (s.flags.includes('tor')) torVotes += 1;
      if (s.flags.includes('hosting')) hostingVotes += 1;
      if (s.flags.includes('abuser')) abuserVotes += 1;
    }
  }

  return {
    checkedSources,
    succeededSources,
    proxyVotes,
    vpnVotes,
    torVotes,
    hostingVotes,
    abuserVotes,
    skippedSources,
    sources,
  };
}
