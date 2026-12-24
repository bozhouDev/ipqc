import { ANTHROPIC_DIRECT_CHECK_CMD } from '@/lib/probes/anthropic-probe-cmd';
import {
  countryCodeToZh,
  getIpRiskCacheKey,
  getNetworkCacheKey,
  getPtrCacheKey,
  parseIp,
  type ParsedIp,
} from '@/lib/datasets/ip-utils';
import { evaluatePtrResidentialEvidence } from '@/lib/datasets/ptr-ownership';
import { buildOfficialRegistryUrl } from '@/lib/datasets/rdap-bootstrap';
import { getDatasetStore, type OfflineLookupResult } from '@/lib/datasets/store';
import { RDAP_SANITIZER_VERSION } from '@/lib/residential/curated-lists';
import { evaluateIpReport, type OnlineEnrichment } from '@/lib/scoring';
import { resolveDnsblZoneRules } from '@/lib/scoring/rules-metadata';
import { coalesceInFlight, runWithHeavyGuard } from '@/lib/server/heavy-guard';
import {
  DNSBL_PARSER_VERSION,
  fetchCompliantOnlineSignals,
  fetchEngineInspect,
  isEngineConfigured,
  type ExtendedOnlineEnrichment,
} from '@/lib/server/online-sources';
import {
  enrichPtrMetadata,
  isLegacyUnverifiedPtrCacheRecord,
  lookupPtrWithCache,
} from '@/lib/server/ptr';
import { signFeedbackToken } from '@/lib/server/security';
import {
  computeEffectiveRiskCacheTtlMs,
  getStorage,
  isSharedRiskCacheExpired,
  resolveSharedCacheExpiration,
  type IpRiskCacheRecord,
  type NetworkCacheRecord,
} from '@/lib/server/storage';
import type {
  CliEgressRelation,
  DnsblSummaryStats,
  DnsblZoneResult,
  InspectCallClass,
  IpReport,
  PtrInfo,
  RegistryLookupResult,
} from '@/types/ipqc';

const TOR_EXIT_REFRESH_MS = 30 * 60 * 1000;
const RISK_TTL_MS = 36 * 60 * 60 * 1000;
const DOH_USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';

export interface QueryIpOptions {
  /** 强制跳过单 IP 缓存刷新实时风险源 */
  refresh?: boolean;
  /** 仅查本地离线库（极速 <5ms，供首屏/离网模式） */
  offlineOnly?: boolean;
  /** 是否签发被封回报防投毒令牌 */
  includeFeedbackToken?: boolean;
  /** 在线源最大等待时间 */
  onlineTimeoutMs?: number;
  /** 调用类别：用于引擎外部源额度优先级控制（self_check > ip_lookup > tools_api） */
  callClass?: InspectCallClass;
  /** 外部取消信号 */
  signal?: AbortSignal;
}

/**
 * 判断离线自有名单是否已能直接下结论（Plan B 2.1）：
 * 命中 Tor、带厂商名的已知 VPN、Apple 中继、WARP、私网/保留地址时返回 true，
 * 通知引擎跳过 proxycheck 以节省商业额度。
 */
export function isOwnListConcluded(
  parsed: ParsedIp,
  offline: OfflineLookupResult,
): boolean {
  if (parsed.isPrivate || parsed.isBogon) return true;
  if (offline.risk.isTorExit) return true;
  const cloud = offline.cloud as OfflineLookupResult['cloud'] & { isWarp?: boolean };
  if (cloud.isRelay) return true;
  if (cloud.isWarp) return true;
  if (cloud.isVpn && Boolean(cloud.provider && cloud.provider.trim())) return true;
  if (
    offline.ownLibrary?.vpnEntry?.matched &&
    Boolean(offline.ownLibrary.vpnEntry.provider && offline.ownLibrary.vpnEntry.provider.trim())
  ) {
    return true;
  }
  return false;
}

function summarizeDnsbl(results: DnsblZoneResult[]): {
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
    applicable += 1;
    if (r.status === 'listed') {
      succeeded += 1;
      listed += 1;
      hits.push(r.name);
    } else if (r.status === 'clean') {
      succeeded += 1;
    } else {
      failed += 1;
    }
  }

  return {
    hits,
    checked: succeeded,
    stats: { applicable, succeeded, listed, failed },
  };
}

async function queryDanTorexitSingle(
  ipv4Normalized: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DnsblZoneResult> {
  const reversed = ipv4Normalized.split('.').reverse().join('.');
  const url = `https://cloudflare-dns.com/dns-query?name=${reversed}.torexit.dan.me.uk&type=A`;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': DOH_USER_AGENT,
        Accept: 'application/dns-json',
      },
      cache: 'no-store',
    });
    if (res.status === 429) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        meaning: 'DoH 查询触发速率限制 (HTTP 429)',
      };
    }
    if (!res.ok) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        meaning: `DoH 返回 HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as {
      Status?: number;
      Answer?: Array<{ type?: number; data?: string }>;
    };
    if (!data || typeof data.Status !== 'number') {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        meaning: 'DoH 响应缺少有效的 DNS Status 字段',
      };
    }
    if (data.Status === 3) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'clean',
        meaning: '未列入',
      };
    }
    if (data.Status === 5) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'refused',
        meaning: 'DNSBL 拒绝查询 (DNS Status=5 REFUSED)',
      };
    }
    if (data.Status !== 0) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        meaning: `DNSBL 查询返回异常 DNS 状态 (Status=${data.Status})`,
      };
    }
    const answers = Array.isArray(data.Answer) ? data.Answer : [];
    const codes = Array.from(
      new Set(
        answers
          .filter((a) => a && a.type === 1 && typeof a.data === 'string')
          .map((a) => a.data!.trim())
          .filter((c) => /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(c)),
      ),
    );
    if (codes.length === 0) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        meaning: 'DNSBL 返回 NODATA（无 127.x A 记录），按查询异常处理',
      };
    }
    const refused = codes.find((c) => c.startsWith('127.255.255.'));
    if (refused) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'refused',
        codes,
        code: refused,
        meaning: `DNSBL 返回查询受限码 (${refused})，公共解析器查询被拒`,
      };
    }
    if (!codes.includes('127.0.0.100')) {
      return {
        zoneId: 'dan_torexit',
        name: 'dan.me.uk Tor Exit',
        category: 'tor_exit',
        status: 'error',
        codes,
        code: codes[0],
        meaning: `DNSBL 返回未知状态码 (${codes.join(', ')})，不视作干净`,
      };
    }
    const resolved = resolveDnsblZoneRules('dan_torexit', ['127.0.0.100']);
    return {
      zoneId: 'dan_torexit',
      name: 'dan.me.uk Tor Exit',
      category: resolved.category,
      status: 'listed',
      codes,
      code: '127.0.0.100',
      meaning: resolved.meaning,
    };
  } catch {
    return {
      zoneId: 'dan_torexit',
      name: 'dan.me.uk Tor Exit',
      category: 'tor_exit',
      status: 'error',
      meaning: 'dan.me.uk Tor Exit 查询失败或超时',
    };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function rebuildRegistryOfficialUrl(
  reg: RegistryLookupResult | null | undefined,
  targetIp: string,
): RegistryLookupResult | null {
  if (!reg) return null;
  return {
    ...reg,
    officialUrl:
      reg.registry && reg.registry !== 'unknown'
        ? buildOfficialRegistryUrl(reg.registry, targetIp)
        : '',
  };
}

function mergeCachedRecords(
  net: NetworkCacheRecord | null,
  risk: IpRiskCacheRecord | null,
  liveDnsblFallback?: {
    dnsblHits: string[];
    dnsblChecked: number;
    dnsblResults: DnsblZoneResult[];
    dnsblStats: DnsblSummaryStats;
    dnsblParserVersion: number;
  } | null,
  targetIp?: string,
): ExtendedOnlineEnrichment | null {
  if (!net && !risk && !liveDnsblFallback) return null;
  const source = [
    net?.source,
    risk?.source ?? (liveDnsblFallback ? 'Cloudflare DoH DNSBL' : undefined),
  ]
    .filter((x, i, arr) => Boolean(x) && arr.indexOf(x) === i)
    .join(' + ');
  const fetchedAt = risk?.fetchedAt ?? net?.fetchedAt ?? new Date().toISOString();

  const hasVersionedRisk =
    Boolean(risk) &&
    risk!.dnsblParserVersion === DNSBL_PARSER_VERSION &&
    Array.isArray(risk!.dnsblResults);

  const dnsblResults = hasVersionedRisk
    ? risk!.dnsblResults
    : liveDnsblFallback?.dnsblResults;
  const dnsblStats = hasVersionedRisk
    ? risk!.dnsblStats
    : liveDnsblFallback?.dnsblStats;
  const dnsblParserVersion = hasVersionedRisk
    ? risk!.dnsblParserVersion
    : liveDnsblFallback?.dnsblParserVersion;
  const dnsblHits = hasVersionedRisk
    ? (risk!.dnsblHits ?? [])
    : (liveDnsblFallback?.dnsblHits ?? []);
  const dnsblChecked = hasVersionedRisk
    ? (risk!.dnsblChecked ?? 0)
    : (liveDnsblFallback?.dnsblChecked ?? 0);

  const rebuiltRegistry =
    risk?.registry && targetIp
      ? rebuildRegistryOfficialUrl(risk.registry, targetIp)
      : (risk?.registry ?? null);

  return {
    source: source || '缓存源',
    fetchedAt,
    geo: net?.countryCode
      ? {
          source: net.source,
          countryCode: net.countryCode,
          countryName: net.countryName ?? countryCodeToZh(net.countryCode),
          region: net.region,
          city: net.city,
          latitude: net.latitude,
          longitude: net.longitude,
          timezone: net.timezone,
          isp: net.isp,
        }
      : null,
    asn: net?.asn ?? null,
    org: net?.org ?? null,
    companyType: net?.companyType ?? null,
    datacenterName: net?.datacenterName ?? null,
    isDatacenter: risk?.isDatacenter ?? null,
    isVpn: risk?.isVpn ?? null,
    isProxy: risk?.isProxy ?? null,
    isTor: risk?.isTor ?? null,
    isMobile: risk?.isMobile ?? null,
    isAbuser: risk?.isAbuser ?? null,
    isBot: risk?.isBot ?? null,
    isBogon: risk?.isBogon ?? null,
    isWarp: risk?.isWarp ?? null,
    abuserScore: risk?.abuserScore ?? null,
    abuserLevel: risk?.abuserLevel ?? null,
    riskScore: risk?.riskScore ?? null,
    vpnService: risk?.vpnService ?? null,
    vpnServiceSource: risk?.vpnServiceSource ?? null,
    vpnRole: risk?.vpnRole ?? null,
    proxyHint: risk?.proxyHint ?? null,
    upstreamObservedAt: risk?.upstreamObservedAt ?? null,
    cacheExpiresAt: risk?.cacheExpiresAt ?? null,
    dnsblHits,
    dnsblChecked,
    ...(dnsblResults ? { dnsblResults } : {}),
    ...(dnsblStats ? { dnsblStats } : {}),
    ...(dnsblParserVersion ? { dnsblParserVersion } : {}),
    ...(rebuiltRegistry ? { registry: rebuiltRegistry } : {}),
    ...(risk?.externalConsensus ? { externalConsensus: risk.externalConsensus } : {}),
    ...(risk?.asnTraffic ?? net?.asnTraffic
      ? { asnTraffic: risk?.asnTraffic ?? net?.asnTraffic ?? null }
      : {}),
    ...(risk?.exposedServices ? { exposedServices: risk.exposedServices } : {}),
  };
}

export async function queryIpReport(
  ipOrParsed: string | ParsedIp,
  options: QueryIpOptions = {}
): Promise<IpReport | null> {
  const t0 = performance.now();
  const parsed =
    typeof ipOrParsed === 'string' ? parseIp(ipOrParsed) : ipOrParsed;
  if (!parsed) return null;

  const store = getDatasetStore();
  const offline = store.lookup(parsed);

  if (parsed.isPrivate || parsed.isBogon || options.offlineOnly) {
    const ptrNotQueried: PtrInfo = {
      status: 'not_queried',
      hostname: null,
      forwardConfirmed: false,
      ownershipVerified: false,
    };
    const report = evaluateIpReport({
      parsed,
      offline,
      online: null,
      ptr: ptrNotQueried,
      cacheStatus: options.offlineOnly ? 'bypass' : 'miss',
      degraded: Boolean(options.offlineOnly),
      degradeReason: options.offlineOnly
        ? '极速离线模式，仅基于本地全量离线索引计算'
        : null,
      latencyMs: Math.round(performance.now() - t0),
    });
    if (options.includeFeedbackToken && !parsed.isPrivate) {
      report.feedbackToken = signFeedbackToken(parsed.normalized);
    }
    return report;
  }

  const storage = getStorage();
  const netKey = getNetworkCacheKey(parsed);
  const riskKey = getIpRiskCacheKey(parsed);
  const ptrKey = getPtrCacheKey(parsed);

  let cachedNet: NetworkCacheRecord | null = null;
  let cachedRisk: IpRiskCacheRecord | null = null;
  let cachedPtrHit: PtrInfo | null = null;

  if (!options.refresh) {
    const [netRes, riskRes, ptrCacheRec] = await Promise.all([
      storage.getNetworkCache(netKey),
      storage.getIpRiskCache(riskKey),
      storage.getPtrCache(ptrKey),
    ]);
    cachedNet = netRes;
    cachedRisk = riskRes;
    if (ptrCacheRec && !isLegacyUnverifiedPtrCacheRecord(ptrCacheRec)) {
      cachedPtrHit = {
        status: ptrCacheRec.status,
        hostname: ptrCacheRec.hostname,
        forwardConfirmed: ptrCacheRec.forwardConfirmed,
        ownershipVerified: false,
        queriedAt: ptrCacheRec.queriedAt,
        source: 'Cloudflare DoH PTR',
      };
    }
  } else {
    cachedNet = await storage.getNetworkCache(netKey);
    await Promise.all([
      storage.deleteIpRiskCache(riskKey),
      storage.deletePtrCache(ptrKey),
    ]);
  }

  // 严禁从旧缓存 dnsblHits / dnsblChecked 反推逐家结果：版本不一致或超过两层共享 72h 到期时间即视为无效并重查
  const hasValidRiskCache =
    Boolean(cachedRisk) &&
    cachedRisk!.dnsblParserVersion === DNSBL_PARSER_VERSION &&
    Array.isArray(cachedRisk!.dnsblResults) &&
    !isSharedRiskCacheExpired(cachedRisk!);
  const usableRisk: IpRiskCacheRecord | null = hasValidRiskCache ? cachedRisk : null;

  const engineConfigured = isEngineConfigured();
  const hasStaleRegistryCache =
    Boolean(usableRisk?.registry) &&
    usableRisk!.registry!.status === 'ok' &&
    usableRisk!.registry!.sanitizerVersion !== RDAP_SANITIZER_VERSION &&
    usableRisk!.registryRefreshedVersion !== RDAP_SANITIZER_VERSION;
  const needGeo = !cachedNet;
  const needRisk = !usableRisk;
  const needRegistryRefreshOnly =
    engineConfigured && !needRisk && hasStaleRegistryCache;
  const needEngineEnrich =
    engineConfigured &&
    (!usableRisk || usableRisk.engineEnriched !== true || needRegistryRefreshOnly);
  const torFetchedAtMs = usableRisk?.danTorexitFetchedAt
    ? Date.parse(usableRisk.danTorexitFetchedAt)
    : 0;
  const needTorRefresh =
    parsed.version === 4 &&
    !needRisk &&
    (!Number.isFinite(torFetchedAtMs) ||
      torFetchedAtMs <= 0 ||
      Date.now() - torFetchedAtMs >= TOR_EXIT_REFRESH_MS);
  const needPtr = !cachedPtrHit;

  let online: ExtendedOnlineEnrichment | null = null;
  let cacheStatus: IpReport['cacheStatus'] = 'miss';
  let degraded = false;
  let degradeReason: string | null = null;
  let resolvedPtr: PtrInfo;

  if (
    !needGeo &&
    !needRisk &&
    !needTorRefresh &&
    !needPtr &&
    !needEngineEnrich &&
    cachedPtrHit
  ) {
    resolvedPtr = cachedPtrHit;
    online = mergeCachedRecords(cachedNet, usableRisk, null, parsed.normalized);
    cacheStatus = options.refresh ? 'bypass' : 'hit';
  } else {
    const baseOnlineTimeoutMs =
      typeof options.onlineTimeoutMs === 'number' &&
      Number.isFinite(options.onlineTimeoutMs)
        ? Math.max(1, options.onlineTimeoutMs)
        : 1200;
    // 实网 Cloudflare DoH 串行双跳（PTR + A/AAAA）约 1.3s：常规请求放宽到至少 2400ms，仅显式极小超时 (<500ms) 保留紧缩保护
    const ptrTimeoutMs =
      baseOnlineTimeoutMs >= 500
        ? Math.max(baseOnlineTimeoutMs * 2, 2400)
        : baseOnlineTimeoutMs;
    // 引擎内部 RDAP 端到端截止时间为 2200ms：给网关预留 3000ms (> 2200ms + RTT)，总 guardTimeoutMs 维持 4200ms 不拉长尾延迟
    const engineTimeoutMs =
      baseOnlineTimeoutMs >= 500 ? 3000 : baseOnlineTimeoutMs;
    const guardTimeoutMs =
      baseOnlineTimeoutMs >= 500
        ? engineConfigured
          ? Math.max(engineTimeoutMs + 1200, ptrTimeoutMs + 400)
          : Math.max(baseOnlineTimeoutMs + 500, ptrTimeoutMs + 400)
        : Math.max(baseOnlineTimeoutMs + 350, 400);

    const guardRes = await runWithHeavyGuard(
      {
        coalesceKey: `report:${parsed.normalized}:${options.refresh ? 'refresh' : 'live'}`,
        timeoutMs: guardTimeoutMs,
        signal: options.signal,
      },
      async (guardSignal) => {
        const ptrPromise = cachedPtrHit
          ? Promise.resolve({ ptr: cachedPtrHit, cacheHit: true })
          : lookupPtrWithCache(parsed, {
              refresh: options.refresh,
              timeoutMs: ptrTimeoutMs,
              storage,
              signal: guardSignal,
              asn: offline.asn.asn,
            }).catch(() => ({
              ptr: {
                status: 'error',
                hostname: null,
                forwardConfirmed: false,
                ownershipVerified: false,
                queriedAt: new Date().toISOString(),
                source: 'Cloudflare DoH PTR',
              } satisfies PtrInfo,
              cacheHit: false,
            }));

        const nowIso = new Date().toISOString();
        const writes: Promise<void>[] = [];

        // 若配置了 Hostinger 独立引擎：并发调 engine-api（2800ms 超时 + Keep-Alive）与本地 PTR；
        // 引擎未配置或超时故障时 100% 无缝降级回 Cloudflare DoH + ipwho.is。
        if (
          engineConfigured &&
          (needGeo || needRisk || needTorRefresh || needEngineEnrich)
        ) {
          const requestRiskFromEngine =
            needRisk || needTorRefresh || !usableRisk || usableRisk.engineEnriched !== true;
          const ownListConcluded = isOwnListConcluded(parsed, offline);
          const enginePromise = fetchEngineInspect(
            {
              ip: parsed.normalized,
              asn: offline.asn.asn,
              needGeo: needGeo || requestRiskFromEngine,
              needRisk: requestRiskFromEngine,
              needRegistry: true,
              callClass: options.callClass ?? 'ip_lookup',
              ownListConcluded,
            },
            {
              timeoutMs: engineTimeoutMs,
              signal: guardSignal,
            },
          );

          const [resolvedPtrRes, engineOut] = await Promise.all([
            ptrPromise,
            enginePromise,
          ]);

          if (engineOut) {
            let nextNet = cachedNet;
            if (engineOut.geo?.countryCode) {
              nextNet = {
                countryCode: engineOut.geo.countryCode,
                countryName:
                  engineOut.geo.countryName ??
                  countryCodeToZh(engineOut.geo.countryCode),
                region: engineOut.geo.region ?? null,
                city: engineOut.geo.city ?? null,
                latitude: engineOut.geo.latitude ?? null,
                longitude: engineOut.geo.longitude ?? null,
                timezone: engineOut.geo.timezone ?? null,
                isp: engineOut.geo.isp ?? null,
                asn: engineOut.asn ?? cachedNet?.asn ?? null,
                org: engineOut.org ?? cachedNet?.org ?? null,
                companyType:
                  engineOut.companyType ?? cachedNet?.companyType ?? null,
                datacenterName:
                  engineOut.datacenterName ?? cachedNet?.datacenterName ?? null,
                ...(engineOut.asnTraffic
                  ? { asnTraffic: engineOut.asnTraffic }
                  : {}),
                source: engineOut.geo.source || engineOut.source,
                fetchedAt: engineOut.fetchedAt,
              };
              writes.push(storage.setNetworkCache(netKey, nextNet));
            }

            const danZone = engineOut.dnsblResults?.find(
              (r) => r.zoneId === 'dan_torexit',
            );
            const danSucceeded =
              parsed.version === 6 ||
              danZone?.status === 'clean' ||
              danZone?.status === 'listed';

            const refreshedRegistry =
              engineOut.registry?.status === 'ok'
                ? engineOut.registry
                : !needRegistryRefreshOnly
                  ? (engineOut.registry ?? null)
                  : (usableRisk?.registry ?? engineOut.registry ?? null);

            const preserveCachedDnsbl =
              (engineOut.dnsblChecked ?? 0) === 0 &&
              (usableRisk?.dnsblChecked ?? 0) > 0;
            const sharedExpiry = resolveSharedCacheExpiration({
              upstreamObservedAt: engineOut.upstreamObservedAt,
              cacheExpiresAt: engineOut.cacheExpiresAt,
            });

            const nextRisk: IpRiskCacheRecord =
              requestRiskFromEngine || !usableRisk
                ? {
                    isDatacenter: engineOut.isDatacenter ?? null,
                    isVpn: engineOut.isVpn ?? null,
                    isProxy: engineOut.isProxy ?? null,
                    isTor: engineOut.isTor ?? null,
                    isMobile: engineOut.isMobile ?? null,
                    isAbuser: engineOut.isAbuser ?? null,
                    isBot: engineOut.isBot ?? null,
                    isBogon: engineOut.isBogon ?? null,
                    isWarp: engineOut.isWarp ?? null,
                    abuserScore: engineOut.abuserScore ?? null,
                    abuserLevel: engineOut.abuserLevel ?? null,
                    riskScore: engineOut.riskScore ?? null,
                    vpnService: engineOut.vpnService ?? null,
                    vpnServiceSource: engineOut.vpnServiceSource ?? null,
                    vpnRole: engineOut.vpnRole ?? null,
                    proxyHint: engineOut.proxyHint ?? null,
                    dnsblHits: preserveCachedDnsbl
                      ? usableRisk!.dnsblHits
                      : (engineOut.dnsblHits ?? []),
                    dnsblChecked: preserveCachedDnsbl
                      ? usableRisk!.dnsblChecked
                      : (engineOut.dnsblChecked ?? 0),
                    dnsblParserVersion: preserveCachedDnsbl
                      ? usableRisk!.dnsblParserVersion
                      : (engineOut.dnsblParserVersion ?? DNSBL_PARSER_VERSION),
                    dnsblResults: preserveCachedDnsbl
                      ? usableRisk!.dnsblResults
                      : (engineOut.dnsblResults ?? []),
                    dnsblStats: preserveCachedDnsbl
                      ? usableRisk!.dnsblStats
                      : engineOut.dnsblStats,
                    ...(danSucceeded
                      ? { danTorexitFetchedAt: nowIso }
                      : usableRisk?.danTorexitFetchedAt
                        ? {
                            danTorexitFetchedAt:
                              usableRisk.danTorexitFetchedAt,
                          }
                        : {}),
                    registry: refreshedRegistry,
                    registryRefreshedVersion: RDAP_SANITIZER_VERSION,
                    externalConsensus: engineOut.externalConsensus ?? null,
                    asnTraffic: engineOut.asnTraffic ?? null,
                    exposedServices: engineOut.exposedServices ?? null,
                    upstreamObservedAt: sharedExpiry.upstreamObservedAt,
                    cacheExpiresAt: sharedExpiry.cacheExpiresAt,
                    engineEnriched: true,
                    source: engineOut.source,
                    fetchedAt: engineOut.fetchedAt,
                  }
                : {
                    // 仅刷新过期 RDAP 时完整保留既有已核验的 DNSBL / 风控布尔缓存与共享到期时间
                    ...usableRisk,
                    registry: refreshedRegistry,
                    registryRefreshedVersion: RDAP_SANITIZER_VERSION,
                    ...(engineOut.asnTraffic ? { asnTraffic: engineOut.asnTraffic } : {}),
                    engineEnriched: true,
                  };

            if (
              (nextRisk.dnsblChecked ?? 0) > 0 ||
              parsed.version === 6 ||
              Boolean(nextRisk.registry) ||
              Boolean(nextRisk.externalConsensus)
            ) {
              const hasHealthyDnsbl =
                (nextRisk.dnsblChecked ?? 0) > 0 || parsed.version === 6;
              const onlyUnavailableRegistry =
                !hasHealthyDnsbl && nextRisk.registry?.status === 'unavailable';
              const baseRiskTtlMs = onlyUnavailableRegistry
                ? 2 * 60 * 1000
                : hasHealthyDnsbl
                  ? RISK_TTL_MS
                  : 5 * 60 * 1000;
              const effectiveRiskTtlMs = computeEffectiveRiskCacheTtlMs(
                baseRiskTtlMs,
                nextRisk,
              );
              if (effectiveRiskTtlMs > 0) {
                writes.push(storage.setIpRiskCache(riskKey, nextRisk, effectiveRiskTtlMs));
              }
            }
            if (writes.length > 0) {
              await Promise.all(writes);
            }

            const mergedEngineOnline: ExtendedOnlineEnrichment = {
              ...engineOut,
              isDatacenter: nextRisk.isDatacenter,
              isVpn: nextRisk.isVpn,
              isProxy: nextRisk.isProxy,
              isTor: nextRisk.isTor,
              isMobile: nextRisk.isMobile,
              isAbuser: nextRisk.isAbuser,
              isBot: nextRisk.isBot,
              isBogon: nextRisk.isBogon,
              isWarp: nextRisk.isWarp ?? null,
              abuserScore: nextRisk.abuserScore,
              abuserLevel: nextRisk.abuserLevel,
              riskScore: nextRisk.riskScore,
              vpnService: nextRisk.vpnService,
              vpnServiceSource: nextRisk.vpnServiceSource ?? null,
              vpnRole: nextRisk.vpnRole ?? null,
              proxyHint: nextRisk.proxyHint ?? null,
              upstreamObservedAt: nextRisk.upstreamObservedAt ?? null,
              cacheExpiresAt: nextRisk.cacheExpiresAt ?? null,
              dnsblHits: nextRisk.dnsblHits ?? [],
              dnsblChecked: nextRisk.dnsblChecked ?? 0,
              dnsblResults: nextRisk.dnsblResults,
              dnsblStats: nextRisk.dnsblStats,
              dnsblParserVersion: nextRisk.dnsblParserVersion,
              externalConsensus: nextRisk.externalConsensus ?? null,
              asnTraffic: nextRisk.asnTraffic ?? null,
              exposedServices: nextRisk.exposedServices ?? null,
              geo: engineOut.geo ?? (cachedNet?.countryCode
                ? {
                    source: cachedNet.source,
                    countryCode: cachedNet.countryCode,
                    countryName:
                      cachedNet.countryName ??
                      countryCodeToZh(cachedNet.countryCode),
                    region: cachedNet.region,
                    city: cachedNet.city,
                    latitude: cachedNet.latitude,
                    longitude: cachedNet.longitude,
                    timezone: cachedNet.timezone,
                    isp: cachedNet.isp,
                  }
                : null),
              asn: engineOut.asn ?? cachedNet?.asn ?? null,
              org: engineOut.org ?? cachedNet?.org ?? null,
              companyType:
                engineOut.companyType ?? cachedNet?.companyType ?? null,
              datacenterName:
                engineOut.datacenterName ?? cachedNet?.datacenterName ?? null,
              registry: rebuildRegistryOfficialUrl(
                nextRisk.registry,
                parsed.normalized,
              ),
            };

            const localCacheStatus: IpReport['cacheStatus'] = options.refresh
              ? 'bypass'
              : cachedNet || usableRisk || resolvedPtrRes.cacheHit
                ? 'partial'
                : 'miss';

            return {
              ptr: resolvedPtrRes.ptr,
              online: mergedEngineOnline,
              cacheStatus: localCacheStatus,
              degraded: false,
              degradeReason: null as string | null,
            };
          }

          // engine-api 超时或故障时，保留已并发完成的 ptrPromise，无缝降级回 Cloudflare DoH + ipwho.is
          const [geoGuardOut, riskFetched, torRefreshed] = await Promise.all([
            needGeo
              ? coalesceInFlight(`geo:${netKey}`, async () => {
                  const hit = await storage.getNetworkCache(netKey);
                  if (hit) {
                    return {
                      geoEnrichment: {
                        source: hit.source,
                        fetchedAt: hit.fetchedAt,
                        geo: hit.countryCode
                          ? {
                              source: hit.source,
                              countryCode: hit.countryCode,
                              countryName:
                                hit.countryName ??
                                countryCodeToZh(hit.countryCode),
                              region: hit.region,
                              city: hit.city,
                              latitude: hit.latitude,
                              longitude: hit.longitude,
                              timezone: hit.timezone,
                              isp: hit.isp,
                            }
                          : null,
                        asn: hit.asn,
                        org: hit.org,
                      } satisfies OnlineEnrichment,
                      fromCache: true,
                      degraded: false,
                      degradeReason: null as string | null,
                    };
                  }
                  const geoRes = await fetchCompliantOnlineSignals(
                    parsed.normalized,
                    parsed.version,
                    {
                      needGeo: true,
                      needRisk: false,
                      timeoutMs: baseOnlineTimeoutMs,
                    },
                  );
                  return {
                    geoEnrichment: geoRes.geoEnrichment,
                    fromCache: false,
                    degraded: geoRes.degraded,
                    degradeReason: geoRes.degradeReason,
                  };
                })
              : Promise.resolve(null),
            needRisk
              ? fetchCompliantOnlineSignals(parsed.normalized, parsed.version, {
                  needGeo: false,
                  needRisk: true,
                  timeoutMs: baseOnlineTimeoutMs,
                })
              : Promise.resolve(null),
            needTorRefresh
              ? queryDanTorexitSingle(
                  parsed.normalized,
                  Math.min(baseOnlineTimeoutMs, 1100),
                  guardSignal,
                )
              : Promise.resolve(null),
          ]);

          let localDegraded = false;
          let localDegradeReason: string | null = null;
          let nextNet = cachedNet;
          if (needGeo) {
            if (geoGuardOut?.value.geoEnrichment?.geo?.countryCode) {
              const g = geoGuardOut.value.geoEnrichment;
              nextNet = {
                countryCode: g.geo!.countryCode,
                countryName: g.geo!.countryName,
                region: g.geo!.region ?? null,
                city: g.geo!.city ?? null,
                latitude: g.geo!.latitude ?? null,
                longitude: g.geo!.longitude ?? null,
                timezone: g.geo!.timezone ?? null,
                isp: g.geo!.isp ?? null,
                asn: g.asn ?? null,
                org: g.org ?? null,
                companyType: null,
                datacenterName: null,
                source: g.source,
                fetchedAt: g.fetchedAt,
              };
              if (!geoGuardOut.value.fromCache) {
                writes.push(storage.setNetworkCache(netKey, nextNet));
              }
            } else {
              localDegraded = true;
              localDegradeReason =
                geoGuardOut?.value.degradeReason ??
                '独立引擎不可用且在线地理验证源超时，当前使用本地离线地理与风控库计算';
            }
          }

          let nextRisk = usableRisk;
          let liveDnsblFallback: {
            dnsblHits: string[];
            dnsblChecked: number;
            dnsblResults: DnsblZoneResult[];
            dnsblStats: DnsblSummaryStats;
            dnsblParserVersion: number;
          } | null = null;

          if (needRisk && riskFetched) {
            if (riskFetched.dnsblChecked > 0 || parsed.version === 6) {
              const danZone = riskFetched.dnsblResults.find(
                (r) => r.zoneId === 'dan_torexit',
              );
              const danSucceeded =
                parsed.version === 6 ||
                danZone?.status === 'clean' ||
                danZone?.status === 'listed';

              nextRisk = {
                isDatacenter: null,
                isVpn: null,
                isProxy: null,
                isTor: null,
                isMobile: null,
                isAbuser: null,
                isBot: null,
                isBogon: null,
                abuserScore: null,
                abuserLevel: null,
                riskScore: null,
                vpnService: null,
                dnsblHits: riskFetched.dnsblHits,
                dnsblChecked: riskFetched.dnsblChecked,
                dnsblParserVersion: riskFetched.dnsblParserVersion,
                dnsblResults: riskFetched.dnsblResults,
                dnsblStats: riskFetched.dnsblStats,
                ...(danSucceeded ? { danTorexitFetchedAt: nowIso } : {}),
                source:
                  riskFetched.dnsblChecked > 0 ? 'Cloudflare DoH DNSBL' : 'offline',
                fetchedAt: nowIso,
              };
              writes.push(storage.setIpRiskCache(riskKey, nextRisk));
            } else {
              liveDnsblFallback = {
                dnsblHits: riskFetched.dnsblHits,
                dnsblChecked: riskFetched.dnsblChecked,
                dnsblResults: riskFetched.dnsblResults,
                dnsblStats: riskFetched.dnsblStats,
                dnsblParserVersion: riskFetched.dnsblParserVersion,
              };
            }
          } else if (needTorRefresh && usableRisk && torRefreshed) {
            const baseResults = usableRisk.dnsblResults ?? [];
            const hasDan = baseResults.some((r) => r.zoneId === 'dan_torexit');
            const updatedResults = hasDan
              ? baseResults.map((r) =>
                  r.zoneId === 'dan_torexit' ? torRefreshed : r,
                )
              : [...baseResults, torRefreshed];
            const summarized = summarizeDnsbl(updatedResults);
            const danSucceeded =
              torRefreshed.status === 'clean' || torRefreshed.status === 'listed';

            const mergedRisk: IpRiskCacheRecord = {
              ...usableRisk,
              dnsblHits: summarized.hits,
              dnsblChecked: summarized.checked,
              dnsblParserVersion: DNSBL_PARSER_VERSION,
              dnsblResults: updatedResults,
              dnsblStats: summarized.stats,
              ...(danSucceeded ? { danTorexitFetchedAt: nowIso } : {}),
            };
            nextRisk = mergedRisk;
            if (danSucceeded) {
              const origFetchedMs = Date.parse(usableRisk.fetchedAt);
              const baseRemainingTtlMs = Number.isFinite(origFetchedMs)
                ? Math.max(60_000, origFetchedMs + RISK_TTL_MS - Date.now())
                : RISK_TTL_MS;
              const effectiveRemainingTtlMs = computeEffectiveRiskCacheTtlMs(
                baseRemainingTtlMs,
                mergedRisk,
              );
              if (effectiveRemainingTtlMs > 0) {
                writes.push(
                  storage.setIpRiskCache(riskKey, mergedRisk, effectiveRemainingTtlMs),
                );
              }
            }
          }

          if (writes.length > 0) {
            await Promise.all(writes);
          }

          const localCacheStatus: IpReport['cacheStatus'] = options.refresh
            ? 'bypass'
            : cachedNet || usableRisk || resolvedPtrRes.cacheHit
              ? 'partial'
              : 'miss';

          return {
            ptr: resolvedPtrRes.ptr,
            online: mergeCachedRecords(
              nextNet,
              nextRisk,
              liveDnsblFallback,
              parsed.normalized,
            ),
            cacheStatus: localCacheStatus,
            degraded: localDegraded,
            degradeReason: localDegradeReason,
          };
        }

        const geoCoalescedPromise = needGeo
          ? coalesceInFlight(`geo:${netKey}`, async () => {
              const hit = await storage.getNetworkCache(netKey);
              if (hit) {
                return {
                  geoEnrichment: {
                    source: hit.source,
                    fetchedAt: hit.fetchedAt,
                    geo: hit.countryCode
                      ? {
                          source: hit.source,
                          countryCode: hit.countryCode,
                          countryName:
                            hit.countryName ?? countryCodeToZh(hit.countryCode),
                          region: hit.region,
                          city: hit.city,
                          latitude: hit.latitude,
                          longitude: hit.longitude,
                          timezone: hit.timezone,
                          isp: hit.isp,
                        }
                      : null,
                    asn: hit.asn,
                    org: hit.org,
                  } satisfies OnlineEnrichment,
                  fromCache: true,
                  degraded: false,
                  degradeReason: null as string | null,
                };
              }
              const geoRes = await fetchCompliantOnlineSignals(
                parsed.normalized,
                parsed.version,
                {
                  needGeo: true,
                  needRisk: false,
                  timeoutMs: baseOnlineTimeoutMs,
                },
              );
              return {
                geoEnrichment: geoRes.geoEnrichment,
                fromCache: false,
                degraded: geoRes.degraded,
                degradeReason: geoRes.degradeReason,
              };
            })
          : Promise.resolve(null);

        const riskPromise = needRisk
          ? fetchCompliantOnlineSignals(parsed.normalized, parsed.version, {
              needGeo: false,
              needRisk: true,
              timeoutMs: baseOnlineTimeoutMs,
            })
          : Promise.resolve(null);

        const torRefreshPromise = needTorRefresh
          ? queryDanTorexitSingle(
              parsed.normalized,
              Math.min(baseOnlineTimeoutMs, 1100),
              guardSignal,
            )
          : Promise.resolve(null);

        const [resolvedPtrRes, geoGuardOut, riskFetched, torRefreshed] =
          await Promise.all([
            ptrPromise,
            geoCoalescedPromise,
            riskPromise,
            torRefreshPromise,
          ]);

        let localDegraded = false;
        let localDegradeReason: string | null = null;

        let nextNet = cachedNet;
        if (needGeo) {
          if (geoGuardOut?.value.geoEnrichment?.geo?.countryCode) {
            const g = geoGuardOut.value.geoEnrichment;
            nextNet = {
              countryCode: g.geo!.countryCode,
              countryName: g.geo!.countryName,
              region: g.geo!.region ?? null,
              city: g.geo!.city ?? null,
              latitude: g.geo!.latitude ?? null,
              longitude: g.geo!.longitude ?? null,
              timezone: g.geo!.timezone ?? null,
              isp: g.geo!.isp ?? null,
              asn: g.asn ?? null,
              org: g.org ?? null,
              companyType: null,
              datacenterName: null,
              source: g.source,
              fetchedAt: g.fetchedAt,
            };
            if (!geoGuardOut.value.fromCache) {
              writes.push(storage.setNetworkCache(netKey, nextNet));
            }
          } else {
            localDegraded = true;
            localDegradeReason =
              geoGuardOut?.value.degradeReason ??
              '在线地理验证源超时或并发受限，当前使用本地双库离线地理与全量风控库计算';
          }
        }

        let nextRisk = usableRisk;
        let liveDnsblFallback: {
          dnsblHits: string[];
          dnsblChecked: number;
          dnsblResults: DnsblZoneResult[];
          dnsblStats: DnsblSummaryStats;
          dnsblParserVersion: number;
        } | null = null;

        if (needRisk && riskFetched) {
          if (riskFetched.dnsblChecked > 0 || parsed.version === 6) {
            const danZone = riskFetched.dnsblResults.find(
              (r) => r.zoneId === 'dan_torexit',
            );
            const danSucceeded =
              parsed.version === 6 ||
              danZone?.status === 'clean' ||
              danZone?.status === 'listed';

            nextRisk = {
              isDatacenter: null,
              isVpn: null,
              isProxy: null,
              isTor: null,
              isMobile: null,
              isAbuser: null,
              isBot: null,
              isBogon: null,
              abuserScore: null,
              abuserLevel: null,
              riskScore: null,
              vpnService: null,
              dnsblHits: riskFetched.dnsblHits,
              dnsblChecked: riskFetched.dnsblChecked,
              dnsblParserVersion: riskFetched.dnsblParserVersion,
              dnsblResults: riskFetched.dnsblResults,
              dnsblStats: riskFetched.dnsblStats,
              ...(danSucceeded ? { danTorexitFetchedAt: nowIso } : {}),
              source:
                riskFetched.dnsblChecked > 0 ? 'Cloudflare DoH DNSBL' : 'offline',
              fetchedAt: nowIso,
            };
            writes.push(storage.setIpRiskCache(riskKey, nextRisk));
          } else {
            liveDnsblFallback = {
              dnsblHits: riskFetched.dnsblHits,
              dnsblChecked: riskFetched.dnsblChecked,
              dnsblResults: riskFetched.dnsblResults,
              dnsblStats: riskFetched.dnsblStats,
              dnsblParserVersion: riskFetched.dnsblParserVersion,
            };
          }
        } else if (needTorRefresh && usableRisk && torRefreshed) {
          const baseResults = usableRisk.dnsblResults ?? [];
          const hasDan = baseResults.some((r) => r.zoneId === 'dan_torexit');
          const updatedResults = hasDan
            ? baseResults.map((r) =>
                r.zoneId === 'dan_torexit' ? torRefreshed : r,
              )
            : [...baseResults, torRefreshed];
          const summarized = summarizeDnsbl(updatedResults);
          const danSucceeded =
            torRefreshed.status === 'clean' || torRefreshed.status === 'listed';

          const mergedRisk: IpRiskCacheRecord = {
            ...usableRisk,
            dnsblHits: summarized.hits,
            dnsblChecked: summarized.checked,
            dnsblParserVersion: DNSBL_PARSER_VERSION,
            dnsblResults: updatedResults,
            dnsblStats: summarized.stats,
            ...(danSucceeded ? { danTorexitFetchedAt: nowIso } : {}),
          };
          nextRisk = mergedRisk;
          if (danSucceeded) {
            const origFetchedMs = Date.parse(usableRisk.fetchedAt);
            const baseRemainingTtlMs = Number.isFinite(origFetchedMs)
              ? Math.max(60_000, origFetchedMs + RISK_TTL_MS - Date.now())
              : RISK_TTL_MS;
            const effectiveRemainingTtlMs = computeEffectiveRiskCacheTtlMs(
              baseRemainingTtlMs,
              mergedRisk,
            );
            if (effectiveRemainingTtlMs > 0) {
              writes.push(
                storage.setIpRiskCache(riskKey, mergedRisk, effectiveRemainingTtlMs),
              );
            }
          }
        }

        if (writes.length > 0) {
          await Promise.all(writes);
        }

        const localCacheStatus: IpReport['cacheStatus'] = options.refresh
          ? 'bypass'
          : cachedNet || usableRisk || resolvedPtrRes.cacheHit
            ? 'partial'
            : 'miss';

        return {
          ptr: resolvedPtrRes.ptr,
          online: mergeCachedRecords(
            nextNet,
            nextRisk,
            liveDnsblFallback,
            parsed.normalized,
          ),
          cacheStatus: localCacheStatus,
          degraded: localDegraded,
          degradeReason: localDegradeReason,
        };
      },
    );

    if (guardRes.ok) {
      resolvedPtr = guardRes.value.ptr;
      online = guardRes.value.online;
      cacheStatus = guardRes.value.cacheStatus;
      degraded = guardRes.value.degraded;
      degradeReason = guardRes.value.degradeReason;
    } else {
      resolvedPtr = cachedPtrHit ?? {
        status: 'error',
        hostname: null,
        forwardConfirmed: false,
        ownershipVerified: false,
        queriedAt: new Date().toISOString(),
        source: 'Cloudflare DoH PTR',
      };
      online = mergeCachedRecords(cachedNet, usableRisk, null, parsed.normalized);
      cacheStatus = options.refresh
        ? 'bypass'
        : cachedNet || usableRisk || cachedPtrHit
          ? 'partial'
          : 'miss';
      degraded = true;
      degradeReason =
        guardRes.reason === 'overloaded'
          ? '当前重查询并发已达上限，已自动降级为本地离线与已缓存信号评估'
          : guardRes.reason === 'timeout'
            ? '在线重查询超时，已降级为本地离线与已缓存信号评估'
            : '在线重查询已取消，已降级为本地离线信号评估';
    }
  }

  const finalAsnNum = offline.asn.asn ?? online?.asn ?? null;
  const ptrEval =
    resolvedPtr.status === 'found'
      ? evaluatePtrResidentialEvidence(
          finalAsnNum,
          resolvedPtr.hostname,
          resolvedPtr.forwardConfirmed,
        )
      : { ownershipVerified: false };
  const enrichedPtr = enrichPtrMetadata(resolvedPtr, parsed, {
    asn: finalAsnNum,
    ownershipVerified: ptrEval.ownershipVerified,
  });

  // 显式透传新增服务端高阶字段（registry / externalConsensus / asnTraffic / exposedServices / isWarp / isAbuser / 72h 共享缓存时间 / proxyHint）
  const onlineForScoring: ExtendedOnlineEnrichment | null = online
    ? {
        ...online,
        isWarp: online.isWarp ?? null,
        isAbuser: online.isAbuser ?? null,
        vpnServiceSource: online.vpnServiceSource ?? null,
        vpnRole: online.vpnRole ?? null,
        proxyHint: online.proxyHint ?? null,
        upstreamObservedAt: online.upstreamObservedAt ?? null,
        cacheExpiresAt: online.cacheExpiresAt ?? null,
        registry: rebuildRegistryOfficialUrl(online.registry, parsed.normalized),
        externalConsensus: online.externalConsensus ?? null,
        asnTraffic: online.asnTraffic ?? null,
        exposedServices: online.exposedServices ?? null,
      }
    : null;

  const report = evaluateIpReport({
    parsed,
    offline,
    online: onlineForScoring as OnlineEnrichment | null,
    ptr: enrichedPtr,
    cacheStatus,
    degraded,
    degradeReason,
    latencyMs: Math.round(performance.now() - t0),
  });

  // 跨分支兼容兜底：若合并前主仓 evaluateIpReport 尚未拷贝新增字段，在此安全透传；绝不覆盖已计算出的值
  if (onlineForScoring) {
    const extReport = report as IpReport & {
      registry?: RegistryLookupResult | null;
      externalConsensus?: ExtendedOnlineEnrichment['externalConsensus'];
      asnTraffic?: ExtendedOnlineEnrichment['asnTraffic'];
      exposedServices?: ExtendedOnlineEnrichment['exposedServices'];
    };
    if (onlineForScoring.registry && extReport.registry === undefined) {
      extReport.registry = onlineForScoring.registry;
    }
    if (onlineForScoring.externalConsensus && extReport.externalConsensus === undefined) {
      extReport.externalConsensus = onlineForScoring.externalConsensus;
    }
    if (onlineForScoring.asnTraffic && extReport.asnTraffic === undefined) {
      extReport.asnTraffic = onlineForScoring.asnTraffic;
    }
    if (onlineForScoring.exposedServices && extReport.exposedServices === undefined) {
      extReport.exposedServices = onlineForScoring.exposedServices;
    }
    if (onlineForScoring.isWarp === true) {
      const extFlags = report.flags as typeof report.flags & { isWarp?: boolean };
      if (extFlags.isWarp === undefined) extFlags.isWarp = true;
    }
  }

  // 公共事实缓存与 feedbackToken 彻底分离：绝不存库或复用，每次响应前现场签发
  if (options.includeFeedbackToken) {
    report.feedbackToken = signFeedbackToken(parsed.normalized);
  }

  return report;
}

export { ANTHROPIC_DIRECT_CHECK_CMD };

function formatCliSecuritySummary(report: IpReport): {
  blacklist: string;
  anon: string;
  anonRows: string[];
  sublease: string | null;
} {
  const f = report.flags;
  const blacklist =
    f.blacklistSummary ??
    (f.effectiveDnsblHits && f.effectiveDnsblHits.length > 0
      ? `命中 ${f.effectiveDnsblHits.join(', ')}`
      : f.ipsumHits > 0
        ? `IPsum ${f.ipsumHits} 源`
        : '本次查询名单未见命中');

  let anon: string;
  const anonRows: string[] = [];
  if (report.anonymousNetwork) {
    anon = report.anonymousNetwork.headline;
    for (const row of report.anonymousNetwork.rows) {
      if (row.state === 'hit' || row.state === 'unavailable' || row.state === 'skipped') {
        anonRows.push(`${row.groupLabel} · ${row.sourceLabel}: ${row.summary}`);
      }
    }
  } else {
    const anonTags: string[] = [];
    if (f.isTor) anonTags.push('Tor 出口节点');
    if (f.isWarp) anonTags.push('Cloudflare WARP');
    if (f.isVpn) {
      anonTags.push(f.vpnProvider ? `商业 VPN (${f.vpnProvider})` : '商业 VPN');
    }
    if (f.isResidentialProxy) anonTags.push('商业住宅代理');
    if (f.isProxy || f.isBotProxy) anonTags.push('代理/中继节点');
    if (f.isRelay) anonTags.push('Apple iCloud Private Relay');
    anon = anonTags.length > 0 ? anonTags.join(' / ') : '未发现 Tor / VPN / 代理';
  }

  const sublease =
    report.subleaseInfo?.status === 'subleased_hosting' ||
    report.subleaseInfo?.status === 'subleased_org'
      ? `${report.subleaseInfo.label}${
          report.subleaseInfo.registrantOrg
            ? `（登记 ${report.subleaseInfo.registrantOrg}）`
            : ''
        }`
      : null;

  return { blacklist, anon, anonRows, sublease };
}

export function formatCliReport(
  report: IpReport,
  opts: {
    siteOrigin: string;
    /** true 表示带 ?ip= 查询指定目标 IP（非当前终端出口） */
    isExplicitLookup?: boolean;
    cliSessionLinked?: {
      token: string;
      browserIp: string | null;
      same: boolean | null;
      egressRelation?: CliEgressRelation;
    } | null;
  }
): string {
  const scoreVal =
    report.score.value !== null ? `${report.score.value} / 100` : '证据不足';
  const loc = [
    report.geo.primary.countryName ?? report.geo.primary.countryCode ?? '未知',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');

  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` (${report.asn.org})` : ''}`
    : '未知 ASN';
  const secSummary = formatCliSecuritySummary(report);

  const barFilled =
    report.score.value !== null ? Math.round(report.score.value / 5) : 0;
  const bar =
    report.score.value !== null
      ? `[${'█'.repeat(barFilled)}${'░'.repeat(20 - barFilled)}]`
      : '[░░░░░░░░░░░░░░░░░░░░]';

  const headerLines = opts.isExplicitLookup
    ? [
        `  目标 IP    : ${report.ip} (IPv${report.version})`,
        '  说明       : 指定 IP 查询结果（非本机出口），仅展示离线与公开信誉评估。',
      ]
    : [
        `  出口 IP    : ${report.ip} (IPv${report.version})`,
        '  说明       : 此为当前终端【访问本站】的出口 IP；若代理按域名分流，',
        '               访问海外网站或不同服务时的实际出口可能与此处不同。',
      ];

  const lines: string[] = [
    '┌──────────────────────────────────────────────────────────────┐',
    '│  IPQC · 中文 IP 纯净度终端质检报告             https://ipqc.cc │',
    '└──────────────────────────────────────────────────────────────┘',
    '',
    ...headerLines,
    '',
    `  纯净度评分 : ${scoreVal}  ${bar}  【${report.score.label}】`,
    `  网络类型   : ${report.ipTypeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''}`,
    ...(report.ipTypeEvidence ? [`  判定依据   : ${report.ipTypeEvidence}`] : []),
    ...(secSummary.sublease ? [`  子段归属   : ${secSummary.sublease}`] : []),
    `  黑名单     : ${secSummary.blacklist}`,
    `  匿名网络   : ${secSummary.anon}`,
    ...secSummary.anonRows.map((row) => `               · ${row}`),
    `  归属地     : ${loc}`,
    `  所属网络   : ${asnLine}`,
    `  原生/广播  : ${report.nativeCheck.label} (登记 ${report.nativeCheck.registeredCountry ?? '?'} / 定位 ${report.nativeCheck.locatedCountry ?? '?'})`,
    `  邻居污染   : ${report.neighbor.cidr24 ? `${report.neighbor.cidr24} 同 /24 有 ${report.neighbor.flaggedCount} 个地址被标记` : 'IPv6 暂不统计'}`,
    '',
    '  扣分与证据明细:',
  ];

  for (const item of report.score.breakdown) {
    const deltaStr = item.delta === 0 ? '  0' : String(item.delta).padStart(3);
    const capStr = typeof item.cap === 'number' ? ` [上限≤${item.cap}]` : '';
    lines.push(`    ${deltaStr}  ${item.label}${capStr}  (${item.source})`);
  }

  if (report.score.appliedCap) {
    lines.push(
      `    ※ 触发硬上限 <= ${report.score.appliedCap.cap} 分（${report.score.appliedCap.source}）`
    );
  }

  if (opts.cliSessionLinked) {
    lines.push('');
    lines.push('  ── 网页 ↔ 终端出口联动已亮灯 ──────────────────────────────');
    lines.push(`  会话令牌   : ${opts.cliSessionLinked.token}`);
    if (opts.cliSessionLinked.browserIp) {
      const relation = opts.cliSessionLinked.egressRelation;
      const verdict =
        relation === 'dual_stack_same_asn'
          ? '≈ 同运营商同国双栈（IPv4/IPv6 分流，属同一 ASN 与国家）'
          : relation === 'unknown'
            ? '? 存在私网或回环地址，暂无法对比公网出口'
            : opts.cliSessionLinked.same === true
              ? '✓ 一致（终端与浏览器走同一出口）'
              : '✗ 不一致（终端与浏览器出口不同，请检查终端代理环境变量）';
      lines.push(`  浏览器出口 : ${opts.cliSessionLinked.browserIp}`);
      lines.push(`  对比结论   : ${verdict}`);
    } else {
      lines.push('  状态       : 已回写终端出口，请切回网页查看实时对比结果。');
    }
  }

  lines.push('');
  const normalizedOrigin = opts.siteOrigin.replace(/\/+$/, '');
  const mdUrl = opts.isExplicitLookup
    ? `${normalizedOrigin}/?ip=${encodeURIComponent(report.ip)}&format=md`
    : `${normalizedOrigin}/?format=md`;
  lines.push(`  完整报告与环境检测: ${normalizedOrigin}/`);
  lines.push(`  一键复制 Markdown 卡: curl -s "${mdUrl}"`);
  lines.push('  数据署名: IP Geolocation by DB-IP (https://db-ip.com)');
  lines.push('');
  return lines.join('\n');
}

export function formatCliMarkdownCard(report: IpReport, siteOrigin: string): string {
  const scoreVal =
    report.score.value !== null
      ? `**${report.score.value} / 100（${report.score.label}）**`
      : '**证据不足**';
  const loc = [
    report.geo.primary.countryName ?? report.geo.primary.countryCode ?? '未知',
    report.geo.primary.region,
    report.geo.primary.city,
  ]
    .filter(Boolean)
    .join(' · ');
  const asnLine = report.asn.asn
    ? `AS${report.asn.asn}${report.asn.org ? ` ${report.asn.org}` : ''}`
    : '未知';
  const secSummary = formatCliSecuritySummary(report);

  const canonicalHome = `${siteOrigin.replace(/\/+$/, '')}/`;
  const lines = [
    `### IPQC 质检报告 · \`${report.ip}\``,
    '',
    '| 检测维度 | 结果 |',
    '|---|---|',
    `| 纯净度评分 | ${scoreVal} |`,
    `| 网络类型 | ${report.ipTypeLabel}${report.flags.cloudProvider ? ` (${report.flags.cloudProvider})` : ''} |`,
    ...(report.ipTypeEvidence ? [`| 判定依据 | ${report.ipTypeEvidence} |`] : []),
    ...(secSummary.sublease ? [`| 子段归属 | ${secSummary.sublease} |`] : []),
    `| 黑名单 | ${secSummary.blacklist} |`,
    `| 匿名网络 | ${secSummary.anon} |`,
    `| 归属地 | ${loc} |`,
    `| ASN | ${asnLine} |`,
    `| 原生 / 广播 | ${report.nativeCheck.label}（登记 ${report.nativeCheck.registeredCountry ?? '?'} / 定位 ${report.nativeCheck.locatedCountry ?? '?'}） |`,
    `| 同 /24 邻居污染 | ${report.neighbor.cidr24 ? `同 /24 有 ${report.neighbor.flaggedCount} 个地址被标记` : 'IPv6 暂不适用'} |`,
    '',
    `> 检测来源：ipqc.cc（算法公开透明 · 数据署名 DB-IP） · [用 IPQC 测测自己的网络](${canonicalHome})`,
    '',
  ];
  return lines.join('\n');
}
