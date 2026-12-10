/**
 * Hostinger Dokploy 独立计算引擎 HTTP 服务（监听 4100）：
 * - GET  /health     ：健康检查、Unbound RFC 5782 自检态与每日预算状态（零密钥泄露）
 * - POST /v1/inspect ：Bearer 常量时间鉴权，并发执行 RDAP + Unbound DNSBL + 外部多源适配，返回与 OnlineEnrichment 对齐 JSON
 * - GET  /v1/whoami  ：单栈客户端 IP 回显（带 Access-Control-Allow-Origin: https://ipqc.cc 与 Cache-Control: no-store）
 */

import crypto from 'node:crypto';
import dns from 'node:dns';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';

// 在仅配通 IPv4 的 Docker 桥接网络中，强制优先使用 A 记录而非不可达的 AAAA 记录
dns.setDefaultResultOrder('ipv4first');
import { buildExternalConsensus, IntelAdapters } from './adapters';
import { loadEngineConfig, type EngineConfig } from './config';
import { EngineStorage } from './db';
import { UnboundDnsblService } from './dnsbl';
import { parseIp, type ParsedIp } from './ip-utils';
import { lookupServerRdap, type ServerRdapOptions } from './rdap';
import type {
  AsnTrafficInfo,
  EngineInspectRequest,
  EngineInspectResponse,
  ExposedServicesInfo,
  ExternalSourceVote,
  RegistryLookupResult,
} from './types';

const MAX_BODY_BYTES = 16 * 1024;
const STARTED_AT_MS = Date.now();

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

function extractWhoamiClientIp(req: IncomingMessage): {
  parsed: ParsedIp;
  detectedVia: string;
} {
  const cfConnecting = typeof req.headers['cf-connecting-ip'] === 'string'
    ? req.headers['cf-connecting-ip'].trim()
    : '';
  if (cfConnecting) {
    const p = parseIp(cfConnecting);
    if (p) return { parsed: p, detectedVia: 'cf-connecting-ip' };
  }

  const xff = typeof req.headers['x-forwarded-for'] === 'string'
    ? req.headers['x-forwarded-for']
    : '';
  if (xff) {
    const candidates = xff
      .split(',')
      .map((s) => parseIp(s.trim()))
      .filter((p): p is ParsedIp => p !== null);
    const chosen = candidates.find((p) => !p.isPrivate) ?? candidates[0];
    if (chosen) return { parsed: chosen, detectedVia: 'x-forwarded-for' };
  }

  const xReal = typeof req.headers['x-real-ip'] === 'string'
    ? req.headers['x-real-ip'].trim()
    : '';
  if (xReal) {
    const p = parseIp(xReal);
    if (p) return { parsed: p, detectedVia: 'x-real-ip' };
  }

  const remote = req.socket?.remoteAddress ? parseIp(req.socket.remoteAddress) : null;
  if (remote) {
    return { parsed: remote, detectedVia: 'socket' };
  }
  return { parsed: parseIp('127.0.0.1')!, detectedVia: 'local-fallback' };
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
  const rdapFn = deps.rdapLookup ?? lookupServerRdap;
  const hintAsn = typeof reqBody.asn === 'number' && reqBody.asn > 0 ? reqBody.asn : null;

  const [registry, dnsblOut, ipapiOut, ipqueryOut, shodanOut, abuseOut, proxyOut, earlyRadarOut] =
    await Promise.all([
      needRegistry ? rdapFn(parsed, deps.storage).catch(() => null) : Promise.resolve(null),
      needRisk
        ? deps.dnsbl.queryIp(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      deps.adapters.queryIpapiIs(parsed, deps.storage).catch(() => ({
        result: null,
        vote: {
          id: 'ipapi_is',
          label: 'ipapi.is',
          status: 'unavailable' as const,
          flags: [],
          scope: 'ip' as const,
          observedAt: new Date().toISOString(),
        },
      })),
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
            },
          }))
        : Promise.resolve({
            result: null,
            vote: {
              id: 'ipquery_io',
              label: 'ipquery.io',
              status: 'unavailable' as const,
              flags: [],
              scope: 'ip' as const,
              observedAt: new Date().toISOString(),
            },
          }),
      needRisk && parsed.version === 4
        ? deps.adapters.queryShodanInternetDb(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      needRisk
        ? deps.adapters.queryAbuseIpDb(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      needRisk
        ? deps.adapters.queryProxyCheck(parsed, deps.storage).catch(() => null)
        : Promise.resolve(null),
      hintAsn
        ? deps.adapters.queryCloudflareRadar(hintAsn, deps.storage).catch(() => null)
        : Promise.resolve(null),
    ]);

  const ipapi = ipapiOut.result;
  const ipquery = ipqueryOut.result;
  const effectiveAsn = hintAsn ?? ipapi?.asn ?? ipquery?.asn ?? null;
  let asnTraffic: AsnTrafficInfo | null = earlyRadarOut;
  if (!asnTraffic && effectiveAsn) {
    asnTraffic = await deps.adapters.queryCloudflareRadar(effectiveAsn, deps.storage).catch(() => null);
  }

  let fallbackGeo: { geo: EngineInspectResponse['geo']; asn: number | null; org: string | null } | null = null;
  if (needGeo && !ipapi?.geo && !ipquery?.geo) {
    fallbackGeo = await deps.adapters.queryFallbackGeo(parsed, deps.storage).catch(() => null);
  }

  // 未配置 IPAPI_IS_KEY 且未返回风控布尔字段时不将无效 unavailable 噪声塞入共识分母
  const votes: ExternalSourceVote[] = [];
  if (deps.config.ipapiIsKey || ipapiOut.vote.status !== 'unavailable') {
    votes.push(ipapiOut.vote);
  }
  if (needRisk || ipqueryOut.vote.status !== 'unavailable') {
    votes.push(ipqueryOut.vote);
  }
  if (abuseOut) votes.push(abuseOut.vote);
  if (proxyOut) votes.push(proxyOut.vote);
  const externalConsensus = buildExternalConsensus(votes);

  const exposedServices: ExposedServicesInfo | null = shodanOut;
  const geo = ipapi?.geo ?? ipquery?.geo ?? fallbackGeo?.geo ?? null;
  const secondaryGeo = ipapi?.geo && ipquery?.geo ? ipquery.geo : null;
  const asn = effectiveAsn ?? fallbackGeo?.asn ?? null;
  const org = ipapi?.org ?? ipquery?.org ?? fallbackGeo?.org ?? null;

  const isDatacenter =
    ipapi?.isDatacenter === true || ipquery?.isDatacenter === true || proxyOut?.isDatacenter === true
      ? true
      : ipapi?.isDatacenter === false || ipquery?.isDatacenter === false
        ? false
        : null;
  const isVpn =
    ipapi?.isVpn === true || ipquery?.isVpn === true || proxyOut?.isVpn === true
      ? true
      : ipapi?.isVpn === false || ipquery?.isVpn === false
        ? false
        : null;
  const isProxy =
    ipapi?.isProxy === true || ipquery?.isProxy === true || proxyOut?.isProxy === true
      ? true
      : ipapi?.isProxy === false || ipquery?.isProxy === false
        ? false
        : null;
  const isTor =
    ipapi?.isTor === true || ipquery?.isTor === true
      ? true
      : ipapi?.isTor === false || ipquery?.isTor === false
        ? false
        : null;
  const isMobile =
    ipapi?.isMobile === true || ipquery?.isMobile === true
      ? true
      : ipapi?.isMobile === false || ipquery?.isMobile === false
        ? false
        : null;
  const isAbuser =
    ipapi?.isAbuser === true || abuseOut?.isAbuser === true
      ? true
      : ipapi?.isAbuser === false
        ? false
        : null;
  const isWarp = ipapi?.isWarp === true ? true : null;

  const activeSourceTags: string[] = [];
  if (dnsblOut && dnsblOut.stats.succeeded > 0) activeSourceTags.push('Unbound DNSBL');
  if (registry?.status === 'ok') activeSourceTags.push('Server RDAP');
  const ipapiHasUsefulSignal = Boolean(
    ipapi &&
      (ipapi.geo !== null ||
        ipapi.isDatacenter !== null ||
        ipapi.isVpn !== null ||
        ipapi.isProxy !== null ||
        ipapi.isTor !== null ||
        ipapi.isAbuser !== null),
  );
  if (ipapiHasUsefulSignal) activeSourceTags.push('ipapi.is');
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
  if (abuseOut && abuseOut.vote.status !== 'unavailable') activeSourceTags.push('AbuseIPDB');
  if (proxyOut && proxyOut.vote.status !== 'unavailable') activeSourceTags.push('proxycheck.io');

  return {
    ok: true,
    source: activeSourceTags.length > 0 ? activeSourceTags.join(' + ') : 'ipqc-engine',
    fetchedAt: new Date().toISOString(),
    geo,
    ...(secondaryGeo ? { secondaryGeo } : {}),
    asn,
    org,
    companyType: ipapi?.companyType ?? null,
    isDatacenter,
    isVpn,
    isProxy,
    isTor,
    isMobile,
    isAbuser,
    isBot: ipapi?.isBot ?? null,
    isBogon: ipapi?.isBogon ?? null,
    isWarp,
    abuserScore: ipapi?.abuserScore ?? null,
    abuserLevel: ipapi?.abuserLevel ?? null,
    riskScore: ipquery?.riskScore ?? null,
    vpnService: ipapi?.vpnService ?? null,
    datacenterName: ipapi?.datacenterName ?? null,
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
        sendJson(res, 200, {
          ok: true,
          service: 'ipqc-engine',
          uptimeSec: Math.floor((Date.now() - STARTED_AT_MS) / 1000),
          postgresConnected: deps.storage.isPostgresConnected(),
          unbound: {
            host: deps.config.unboundHost,
            port: deps.config.unboundPort,
            healthyCount,
            unhealthyCount,
            zones,
          },
          budgets: deps.adapters.budget.getSnapshot(),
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
          const extracted = extractWhoamiClientIp(req);
          sendJson(
            res,
            200,
            {
              ip: extracted.parsed.normalized,
              version: extracted.parsed.version,
              isPrivate: extracted.parsed.isPrivate,
              detectedVia: extracted.detectedVia,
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
  const storage = new EngineStorage(config.databaseUrl);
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
