/**
 * Hostinger Dokploy 独立计算引擎 HTTP 服务（监听 4100）：
 * - GET  /health     ：健康检查、Unbound RFC 5782 自检态、proxycheck UTC-7 额度与 shadow 统计及脱敏环境状态（零密钥泄露）
 * - POST /v1/inspect ：Bearer 常量时间鉴权，并发执行 RDAP + Unbound DNSBL + 外部多源适配，返回与 OnlineEnrichment 对齐 JSON
 * - GET  /v1/whoami  ：受信任代理边界保护的客户端 IP 回显（仅直连命中 TRUSTED_PROXIES 时采信转发头，零伪造信任）
 */

import crypto from 'node:crypto';
import dns from 'node:dns';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';

// 在仅配通 IPv4 的 Docker 桥接网络中，强制优先使用 A 记录而非不可达的 AAAA 记录
dns.setDefaultResultOrder('ipv4first');
import { buildExternalConsensus, IntelAdapters } from './adapters';
import {
  DEFAULT_TRUSTED_PROXIES,
  getEffectiveLimitForCallClass,
  loadEngineConfig,
  type EngineConfig,
} from './config';
import { EngineStorage } from './db';
import { UnboundDnsblService } from './dnsbl';
import { isIpInCidrList, parseIp, type ParsedIp } from './ip-utils';
import { lookupServerRdap, type ServerRdapOptions } from './rdap';
import { getQuotaDayUtcMinus7, summarizeHourlyDemand } from './resilience';
import type {
  AsnTrafficInfo,
  EngineInspectRequest,
  EngineInspectResponse,
  ExposedServicesInfo,
  ExternalSourceVote,
  InspectCallClass,
  RegistryLookupResult,
} from './types';

const MAX_BODY_BYTES = 16 * 1024;
const STARTED_AT_MS = Date.now();

/** 全球公共 Anycast DNS 基础设施地址（防止单源误标 Tor/VPN 污染基础设施判定） */
const PUBLIC_ANYCAST_DNS_IPS = new Set([
  '1.1.1.1',
  '1.0.0.1',
  '8.8.8.8',
  '8.8.4.4',
  '9.9.9.9',
  '149.112.112.112',
  '208.67.222.222',
  '208.67.220.220',
  '2606:4700:4700::1111',
  '2606:4700:4700::1001',
  '2001:4860:4860::8888',
  '2001:4860:4860::8844',
  '2620:fe::fe',
]);

function normalizeCallClass(raw: unknown): InspectCallClass {
  if (raw === 'self_check' || raw === 'ip_lookup' || raw === 'tools_api') {
    return raw;
  }
  return 'self_check';
}

/**
 * 常量时间校验 Authorization: Bearer <ENGINE_SHARED_SECRET>。
 * 使用 SHA-256 定长摘要后做 timingSafeEqual，避免因长度差异暴露时序侧信道。
 */
export function verifyBearerSecret(
  authHeader: string | string[] | undefined,
  expectedSecret: string,
): boolean {
  if (!expectedSecret || typeof authHeader !== 'string') return false;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m) return false;
  const provided = m[1].trim();
  if (!provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expectedSecret, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    ...extraHeaders,
  });
  res.end(json);
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        fail(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', (err) => fail(err));
  });
}

export interface WhoamiExtraction {
  parsed: ParsedIp;
  detectedVia: 'cf-connecting-ip' | 'x-forwarded-for' | 'x-real-ip' | 'socket' | 'local-fallback';
  /** 直连 socket.remoteAddress 是否命中受信任代理白名单 */
  trustedProxy: boolean;
  /** 本次响应是否实际采信了受信任代理转发头 */
  forwardedHeadersTrusted: boolean;
  /** 请求携带了转发头但因直连来源不受信任而被忽略 */
  ignoredUntrustedForwardHeaders: boolean;
}

function firstHeaderString(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return '';
}

/**
 * 严格按受信任代理边界提取客户端 IP：
 * - 仅当直连 socket.remoteAddress 命中 trustedProxies（默认回环与 RFC1918 私网容器代理段）时才采信转发头；
 * - 对 X-Forwarded-For 采用自右向左剥离受信任代理的方式，防止客户端预填伪造前置 IP；
 * - 直连来源不受信任时彻底忽略 CF-Connecting-IP / X-Forwarded-For / X-Real-IP，回退到 socket.remoteAddress。
 */
export function extractWhoamiClientIp(
  req: IncomingMessage,
  trustedProxies: readonly string[] = DEFAULT_TRUSTED_PROXIES,
): WhoamiExtraction {
  const remoteRaw = req.socket?.remoteAddress ?? '';
  const remote = remoteRaw ? parseIp(remoteRaw) : null;
  const trustedProxy = remote !== null && isIpInCidrList(remote, trustedProxies);

  const cfConnecting = firstHeaderString(req.headers['cf-connecting-ip']);
  const xff = firstHeaderString(req.headers['x-forwarded-for']);
  const xReal = firstHeaderString(req.headers['x-real-ip']);
  const hasAnyForwardHeader = Boolean(cfConnecting || xff || xReal);

  if (trustedProxy) {
    if (cfConnecting) {
      const p = parseIp(cfConnecting);
      if (p) {
        return {
          parsed: p,
          detectedVia: 'cf-connecting-ip',
          trustedProxy: true,
          forwardedHeadersTrusted: true,
          ignoredUntrustedForwardHeaders: false,
        };
      }
    }

    if (xff) {
      const candidates = xff
        .split(',')
        .map((s) => parseIp(s.trim()))
        .filter((p): p is ParsedIp => p !== null);
      if (candidates.length > 0) {
        // 自右向左剥离受信任中继代理，取最右侧首个非受信任代理 IP（抵御客户端前置伪造头）
        let chosen: ParsedIp | null = null;
        for (let i = candidates.length - 1; i >= 0; i -= 1) {
          if (!isIpInCidrList(candidates[i], trustedProxies)) {
            chosen = candidates[i];
            break;
          }
        }
        chosen = chosen ?? candidates[0];
        return {
          parsed: chosen,
          detectedVia: 'x-forwarded-for',
          trustedProxy: true,
          forwardedHeadersTrusted: true,
          ignoredUntrustedForwardHeaders: false,
        };
      }
    }

    if (xReal) {
      const p = parseIp(xReal);
      if (p) {
        return {
          parsed: p,
          detectedVia: 'x-real-ip',
          trustedProxy: true,
          forwardedHeadersTrusted: true,
          ignoredUntrustedForwardHeaders: false,
        };
      }
    }
  }

  if (remote) {
    return {
      parsed: remote,
      detectedVia: 'socket',
      trustedProxy,
      forwardedHeadersTrusted: false,
      ignoredUntrustedForwardHeaders: !trustedProxy && hasAnyForwardHeader,
    };
  }

  return {
    parsed: parseIp('127.0.0.1')!,
    detectedVia: 'local-fallback',
    trustedProxy: false,
    forwardedHeadersTrusted: false,
    ignoredUntrustedForwardHeaders: hasAnyForwardHeader,
  };
}

export interface EngineAppDependencies {
  config: EngineConfig;
  storage: EngineStorage;
  dnsbl: UnboundDnsblService;
  adapters: IntelAdapters;
  rdapLookup?: (parsed: ParsedIp, storage: EngineStorage, opts?: ServerRdapOptions) => Promise<RegistryLookupResult>;
}

export async function runEngineInspect(
  reqBody: EngineInspectRequest,
  deps: EngineAppDependencies,
): Promise<EngineInspectResponse | { error: string; status: number }> {
  const parsed = parseIp(reqBody.ip);
  if (!parsed || parsed.isPrivate || parsed.isBogon) {
    return { error: 'Invalid, private, or bogon IP address', status: 400 };
  }

  const needGeo = reqBody.needGeo !== false;
  const needRisk = reqBody.needRisk !== false;
  const needRegistry = reqBody.needRegistry !== false;
  const callClass = normalizeCallClass(reqBody.callClass);
  const ownListConcluded = reqBody.ownListConcluded === true;
  const rdapFn = deps.rdapLookup ?? lookupServerRdap;
  const hintAsn = typeof reqBody.asn === 'number' && reqBody.asn > 0 ? reqBody.asn : null;
  const isPublicAnycast = PUBLIC_ANYCAST_DNS_IPS.has(parsed.normalized);

  // ipapi.is 已停用：其条款 §2.3 禁止用其数据回答第三方的 IP 查询，这里不再请求它，也不读它的旧缓存。
  const [registry, dnsblOut, ipqueryOut, shodanOut, abuseOut, proxyOut, earlyRadarOut] =
    await Promise.all([
      needRegistry ? rdapFn(parsed, deps.storage).catch(() => null) : Promise.resolve(null),
      needRisk
        ? deps.dnsbl.queryIp(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      needRisk || needGeo
        ? deps.adapters.queryIpQueryIo(parsed, deps.storage).catch(() => ({
            result: null,
            vote: {
              id: 'ipquery_io',
              label: 'ipquery.io',
              status: 'unavailable' as const,
              flags: [],
              scope: 'ip' as const,
              observedAt: new Date().toISOString(),
              unavailableReason: 'http_error' as const,
              cached: false,
              cachedAt: null,
            },
          }))
        : Promise.resolve({
            result: null,
            vote: {
              id: 'ipquery_io',
              label: 'ipquery.io',
              status: 'skipped' as const,
              flags: [],
              scope: 'ip' as const,
              observedAt: new Date().toISOString(),
              cached: false,
              cachedAt: null,
              skipReason: 'not_requested',
            },
          }),
      needRisk && parsed.version === 4
        ? deps.adapters.queryShodanInternetDb(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      needRisk
        ? deps.adapters.queryAbuseIpDb(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      needRisk
        ? deps.adapters
            .queryProxyCheck(parsed, deps.storage, { callClass, ownListConcluded })
            .catch(() => ({
              vote: {
                id: 'proxycheck',
                label: 'proxycheck.io',
                status: 'unavailable' as const,
                flags: [],
                scope: 'ip' as const,
                observedAt: new Date().toISOString(),
                unavailableReason: 'http_error' as const,
                cached: false,
                cachedAt: null,
              },
              isVpn: null,
              isTor: null,
              vpnService: null,
              vpnServiceSource: null,
              vpnRole: null,
              proxyHint: null,
              upstreamObservedAt: null,
              cacheExpiresAt: null,
            }))
        : Promise.resolve(null),
      hintAsn
        ? deps.adapters.queryCloudflareRadar(hintAsn, deps.storage).catch(() => null)
        : Promise.resolve(null),
    ]);

  const ipquery = ipqueryOut.result;
  const effectiveAsn = hintAsn ?? ipquery?.asn ?? null;
  let asnTraffic: AsnTrafficInfo | null = earlyRadarOut;
  if (!asnTraffic && effectiveAsn) {
    asnTraffic = await deps.adapters.queryCloudflareRadar(effectiveAsn, deps.storage).catch(() => null);
  }

  let fallbackGeo: { geo: EngineInspectResponse['geo']; asn: number | null; org: string | null } | null = null;
  if (needGeo && !ipquery?.geo) {
    fallbackGeo = await deps.adapters.queryFallbackGeo(parsed, deps.storage).catch(() => null);
  }

  // 汇总各外部源投票（ipquery 在未请求风险且未执行时不计入分母；proxycheck 在已配置 Key、显式配 shadow 或自有名单跳过时暴露）
  const votes: ExternalSourceVote[] = [];
  if (needRisk || (ipqueryOut.vote.status !== 'unavailable' && ipqueryOut.vote.status !== 'skipped')) {
    votes.push(ipqueryOut.vote);
  }
  if (abuseOut) votes.push(abuseOut.vote);
  const shouldExposeProxyVote = Boolean(
    proxyOut &&
      (deps.config.proxyCheckApiKey ||
        deps.config.proxyCheckShadowModeExplicit ||
        ownListConcluded),
  );
  if (proxyOut && shouldExposeProxyVote) {
    votes.push(proxyOut.vote);
  }
  const externalConsensus = buildExternalConsensus(votes);

  const exposedServices: ExposedServicesInfo | null = shodanOut;
  const geo = ipquery?.geo ?? fallbackGeo?.geo ?? null;
  const asn = effectiveAsn ?? fallbackGeo?.asn ?? null;
  const org = ipquery?.org ?? fallbackGeo?.org ?? null;

  // 布尔字段合并（严格遵守 2.1 整条链路规格）：
  // - proxycheck 绝不并入 isDatacenter / isProxy / isAbuser（防止泛标 VPN/66 与 SOCKS/HTTP 代理提示偷偷进计分或反证机房）
  // - proxycheck 仅在带 operator.name 的 VPN 时并入 isVpn + vpnService + vpnServiceSource + vpnRole
  // - proxycheck 仅在 type=TOR 时并入 isTor（保留公共 Anycast DNS 保护逻辑）
  const isDatacenter =
    ipquery?.isDatacenter === true
      ? true
      : ipquery?.isDatacenter === false
        ? false
        : null;
  const proxyLabeledVpn = !isPublicAnycast && proxyOut?.isVpn === true && Boolean(proxyOut.vpnService);
  const isVpn =
    ipquery?.isVpn === true || proxyLabeledVpn
      ? true
      : ipquery?.isVpn === false
        ? false
        : null;
  const isProxy =
    ipquery?.isProxy === true
      ? true
      : ipquery?.isProxy === false
        ? false
        : null;
  const proxyTor = !isPublicAnycast && proxyOut?.isTor === true;
  const isTor =
    ipquery?.isTor === true || proxyTor
      ? true
      : ipquery?.isTor === false
        ? false
        : null;
  const isMobile = ipquery?.isMobile === true ? true : ipquery?.isMobile === false ? false : null;
  // 滥用标记目前只来自 AbuseIPDB（配置 Key 时）；未命中时保持 null，绝不读取 proxycheck risk
  const isAbuser = abuseOut?.isAbuser === true ? true : null;
  // WARP 识别改由主站离线数据集负责（offlineCloud.isWarp），引擎不再输出
  const isWarp = null;

  const vpnService = proxyLabeledVpn ? (proxyOut?.vpnService ?? null) : null;
  const vpnServiceSource = vpnService ? (proxyOut?.vpnServiceSource ?? 'proxycheck') : null;
  const vpnRole = vpnService ? (proxyOut?.vpnRole ?? 'external_labeled') : null;
  const proxyHint = proxyOut?.proxyHint ?? null;
  const upstreamObservedAt = proxyOut?.upstreamObservedAt ?? null;
  const cacheExpiresAt = proxyOut?.cacheExpiresAt ?? null;

  const activeSourceTags: string[] = [];
  if (dnsblOut && dnsblOut.stats.succeeded > 0) activeSourceTags.push('Unbound DNSBL');
  if (registry?.status === 'ok') activeSourceTags.push('Server RDAP');
  const ipqueryHasUsefulSignal = Boolean(
    ipquery &&
      (ipquery.geo !== null ||
        ipquery.isDatacenter !== null ||
        ipquery.isVpn !== null ||
        ipquery.isProxy !== null ||
        ipquery.isTor !== null ||
        ipquery.isMobile !== null),
  );
  if (ipqueryHasUsefulSignal) activeSourceTags.push('ipquery.io');
  if (fallbackGeo) activeSourceTags.push('ipwho.is');
  if (asnTraffic) activeSourceTags.push('CF Radar');
  if (exposedServices) activeSourceTags.push('Shodan InternetDB');
  if (abuseOut && (abuseOut.vote.status === 'hit' || abuseOut.vote.status === 'clean')) {
    activeSourceTags.push('AbuseIPDB');
  }
  if (proxyOut && (proxyOut.vote.status === 'hit' || proxyOut.vote.status === 'clean')) {
    activeSourceTags.push('proxycheck.io');
  }

  return {
    ok: true,
    source: activeSourceTags.length > 0 ? activeSourceTags.join(' + ') : 'ipqc-engine',
    fetchedAt: new Date().toISOString(),
    geo,
    asn,
    org,
    companyType: null,
    isDatacenter,
    isVpn,
    isProxy,
    isTor,
    isMobile,
    isAbuser,
    isBot: null,
    isBogon: null,
    isWarp,
    abuserScore: null,
    abuserLevel: null,
    // 严禁映射或透出 proxycheck.risk，仅保留 ipquery.risk_score
    riskScore: ipquery?.riskScore ?? null,
    vpnService,
    vpnServiceSource,
    vpnRole,
    proxyHint,
    upstreamObservedAt,
    cacheExpiresAt,
    datacenterName: null,
    dnsblHits: dnsblOut?.hits ?? [],
    dnsblChecked: dnsblOut?.checked ?? 0,
    dnsblResults: dnsblOut?.results ?? [],
    dnsblStats: dnsblOut?.stats ?? { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
    dnsblParserVersion: dnsblOut?.parserVersion ?? 2,
    registry: registry ?? null,
    externalConsensus,
    asnTraffic,
    exposedServices,
  };
}

export function createEngineServer(deps: EngineAppDependencies): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && reqUrl.pathname === '/health') {
        const zones = deps.dnsbl.getHealthSnapshot();
        const healthyCount = zones.filter((z) => z.healthy).length;
        const unhealthyCount = zones.length - healthyCount;
        const nowMs = Date.now();
        const proxyQuotaDay = getQuotaDayUtcMinus7(nowMs);
        const proxyQuotaRow = await deps.storage.getDailyQuotaRow('proxycheck', proxyQuotaDay);
        deps.adapters.budget.syncExternalUsage('proxycheck', proxyQuotaDay, proxyQuotaRow.usedCount);
        const { peakHourlyDemand, peakHour } = summarizeHourlyDemand(proxyQuotaRow.hourlyDemand);
        const dailyLimit = deps.config.limits.proxyCheckDailyLimit;
        const thresholds = deps.config.proxyCheckPriorityThresholds;

        sendJson(res, 200, {
          ok: true,
          service: 'ipqc-engine',
          uptimeSec: Math.floor((nowMs - STARTED_AT_MS) / 1000),
          postgresConnected: deps.storage.isPostgresConnected(),
          unbound: {
            host: deps.config.unboundHost,
            port: deps.config.unboundPort,
            healthyCount,
            unhealthyCount,
            zones,
          },
          budgets: deps.adapters.budget.getSnapshot(nowMs),
          proxycheck: {
            quotaDay: proxyQuotaDay,
            quotaTimezone: 'UTC-07:00',
            used: proxyQuotaRow.usedCount,
            limit: dailyLimit,
            remaining: Math.max(0, dailyLimit - proxyQuotaRow.usedCount),
            priorityThresholds: thresholds,
            effectiveLimits: {
              self_check: getEffectiveLimitForCallClass(dailyLimit, 'self_check', thresholds),
              ip_lookup: getEffectiveLimitForCallClass(dailyLimit, 'ip_lookup', thresholds),
              tools_api: getEffectiveLimitForCallClass(dailyLimit, 'tools_api', thresholds),
            },
            shadowMode: deps.config.proxyCheckShadowMode,
            shadow: {
              totalDemand: proxyQuotaRow.shadowDemandCount,
              peakHourlyDemand,
              peakHour,
              hourlyDemand: proxyQuotaRow.hourlyDemand,
              skippedOwnList: proxyQuotaRow.shadowSkippedOwnList,
              skippedQuota: proxyQuotaRow.shadowSkippedQuota,
            },
            persistence: deps.storage.getQuotaPersistenceMode(),
          },
          env: deps.config.envStatus,
        });
        return;
      }

      if (reqUrl.pathname === '/v1/whoami') {
        const corsHeaders = {
          'Access-Control-Allow-Origin': deps.config.corsAllowedOrigin,
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        };
        if (method === 'OPTIONS') {
          res.writeHead(204, {
            ...corsHeaders,
            'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          });
          res.end();
          return;
        }
        if (method === 'GET') {
          const extracted = extractWhoamiClientIp(req, deps.config.trustedProxies);
          sendJson(
            res,
            200,
            {
              ip: extracted.parsed.normalized,
              version: extracted.parsed.version,
              isPrivate: extracted.parsed.isPrivate,
              detectedVia: extracted.detectedVia,
              trustedProxy: extracted.trustedProxy,
              forwardedHeadersTrusted: extracted.forwardedHeadersTrusted,
              ignoredUntrustedForwardHeaders: extracted.ignoredUntrustedForwardHeaders,
              timestamp: new Date().toISOString(),
            },
            corsHeaders,
          );
          return;
        }
      }

      if (method === 'POST' && reqUrl.pathname === '/v1/inspect') {
        if (!verifyBearerSecret(req.headers.authorization, deps.config.sharedSecret)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }

        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Invalid JSON body';
          sendJson(res, msg.includes('large') ? 413 : 400, { ok: false, error: msg });
          return;
        }

        if (!body || typeof body !== 'object' || typeof (body as { ip?: unknown }).ip !== 'string') {
          sendJson(res, 400, { ok: false, error: 'Missing required string field: ip' });
          return;
        }

        const result = await runEngineInspect(body as EngineInspectRequest, deps);
        if ('error' in result) {
          sendJson(res, result.status, { ok: false, error: result.error });
          return;
        }

        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
      } else {
        res.end();
      }
    }
  });

  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
  return server;
}

function startMain(): void {
  const config = loadEngineConfig();
  const storage = new EngineStorage(config.databaseUrl, config.quotaStateFile);
  const dnsbl = new UnboundDnsblService(config.unboundHost, config.unboundPort);
  const adapters = new IntelAdapters(config);

  void storage.ensurePostgres().catch(() => {});
  storage.startCleanupSchedule();
  dnsbl.startPeriodicSelfCheck();

  const server = createEngineServer({ config, storage, dnsbl, adapters });
  server.listen(config.port, '0.0.0.0', () => {
    console.log(`[ipqc-engine] listening on 0.0.0.0:${config.port}`);
  });

  const shutdown = () => {
    dnsbl.stopPeriodicSelfCheck();
    server.close(() => {
      void storage.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  startMain();
}
