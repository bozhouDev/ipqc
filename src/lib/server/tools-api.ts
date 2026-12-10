/**
 * 工具接口 `/api/tools/v1/*` 公共处理器：
 * - 支持 `residential`、`purity`、`blacklist` 三个工具端点；
 * - 独立滑窗限流（每调用方每分钟 <= 10 次 + 每日 <= 300 次）+ 共享重查询保护（heavy-guard.ts）；
 * - 绝不建立“谁查过哪些 IP”的记录表；
 * - 解析 `User-Agent: ipqc-toolkit/<version> (tool=<tool>; agent=<agent>)` 上报无 IP 的 `tool_call` 事件。
 */

import { containsIpLiteral } from '@/lib/analytics/payload';
import {
  sendUmamiServerEvent,
  type UmamiServerConfig,
} from '@/lib/analytics/umami-server';
import { parseIp } from '@/lib/datasets/ip-utils';
import { buildOfficialRegistryUrl } from '@/lib/datasets/rdap-bootstrap';
import { getDatasetStore } from '@/lib/datasets/store';
import { evaluateFourGates, RULE_BUNDLE_VERSION } from '@/lib/residential/rules';
import {
  DNSBL_ZONES_META,
  SCORING_MODEL_VERSION,
} from '@/lib/scoring/rules-metadata';
import { checkHeavyHttpAccess } from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import { sampleNeighborPtr } from '@/lib/server/neighbor-ptr';
import { DNSBL_PARSER_VERSION } from '@/lib/server/online-sources';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  isRateLimitExceeded,
  jsonNoStore,
  resolveSiteOrigin,
} from '@/lib/server/security';
import type {
  DnsblCategory,
  DnsblSummaryStats,
  DnsblZoneResult,
  KnownRegistryId,
  NeighborPtrSummary,
  RegistryLookupResult,
  ResidentialGateKey,
  ResidentialGateResult,
  ResidentialVerdict,
  ToolBlacklistResponse,
  ToolPurityResponse,
  ToolResidentialResponse,
} from '@/types/ipqc';

export type ToolName = 'residential' | 'purity' | 'blacklist';

export const TOOLS_RATE_LIMIT_PER_MIN = 10;
export const TOOLS_RATE_LIMIT_PER_DAY = 300;
const MINUTE_WINDOW_MS = 60_000;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;

const SAFE_UA_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/i;

export interface ParsedToolkitUserAgent {
  tool: ToolName;
  agent: string;
  version: string;
}

function sanitizeUaToken(raw: string | null | undefined, lowercase = false): string {
  const trimmed = (raw ?? '').trim();
  const normalized = lowercase ? trimmed.toLowerCase() : trimmed;
  if (
    !normalized ||
    !SAFE_UA_TOKEN_RE.test(normalized) ||
    containsIpLiteral(normalized)
  ) {
    return 'unknown';
  }
  return normalized;
}

/**
 * 解析并白名单清洗 `User-Agent: ipqc-toolkit/<version> (tool=<tool>; agent=<agent>)`；
 * 无法识别或包含非法字符 / IP 字面量的字段统一记为 `unknown`。
 */
export function parseToolkitUserAgent(
  userAgent: string | null | undefined,
  routeTool: ToolName,
): ParsedToolkitUserAgent {
  const ua = (userAgent ?? '').trim();
  if (!ua) {
    return { tool: routeTool, agent: 'unknown', version: 'unknown' };
  }

  const versionMatch = /ipqc-toolkit\/([^\s();]+)/i.exec(ua);
  const version = sanitizeUaToken(versionMatch?.[1], false);

  const agentMatch = /\bagent\s*=\s*([^;\s)]+)/i.exec(ua);
  const agent = sanitizeUaToken(agentMatch?.[1], true);

  return {
    tool: routeTool,
    agent,
    version,
  };
}

export function buildToolReportUrl(
  siteOrigin: string,
  normalizedIp: string,
  isExplicitLookup: boolean,
  agent: string,
): string {
  const base = siteOrigin.replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (isExplicitLookup) {
    params.set('ip', normalizedIp);
  }
  params.set('ref', 'ipqc-toolkit');
  params.set('agent', agent || 'unknown');
  return `${base}/?${params.toString()}`;
}

export type ToolsRateLimitResult =
  | { allowed: true; callerKey: string }
  | { allowed: false; retryAfterSec: number; error: string };

/**
 * 工具接口独立滑窗限流（每分钟 <= 10 次 + 每日 <= 300 次）+ 共享重查询保护。
 * 仅使用内存短期调用方计数，绝不记录“谁查过哪些 IP”。
 */
export function checkToolsAccess(
  headers: Headers,
  options: { refresh?: boolean } = {},
): ToolsRateLimitResult {
  const callerKey = getRateLimitIdentity(headers);

  // 先做只读日上限预检，避免已被日限流拒绝的请求污染分钟桶
  if (isRateLimitExceeded(`tools:day:${callerKey}`, TOOLS_RATE_LIMIT_PER_DAY, DAY_WINDOW_MS)) {
    const dayInfo = checkRateLimit(
      `tools:day:${callerKey}`,
      TOOLS_RATE_LIMIT_PER_DAY,
      DAY_WINDOW_MS,
    );
    return {
      allowed: false,
      retryAfterSec: dayInfo.retryAfterSec || 3600,
      error: `工具接口已达每日调用上限（每天最多 ${TOOLS_RATE_LIMIT_PER_DAY} 次），请明天再试`,
    };
  }

  const minCheck = checkRateLimit(
    `tools:min:${callerKey}`,
    TOOLS_RATE_LIMIT_PER_MIN,
    MINUTE_WINDOW_MS,
  );
  if (!minCheck.allowed) {
    return {
      allowed: false,
      retryAfterSec: minCheck.retryAfterSec,
      error: `工具接口调用过于频繁（每分钟最多 ${TOOLS_RATE_LIMIT_PER_MIN} 次），请稍后再试`,
    };
  }

  const dayCheck = checkRateLimit(
    `tools:day:${callerKey}`,
    TOOLS_RATE_LIMIT_PER_DAY,
    DAY_WINDOW_MS,
  );
  if (!dayCheck.allowed) {
    return {
      allowed: false,
      retryAfterSec: dayCheck.retryAfterSec,
      error: `工具接口已达每日调用上限（每天最多 ${TOOLS_RATE_LIMIT_PER_DAY} 次），请明天再试`,
    };
  }

  const heavyGuard = checkHeavyHttpAccess(headers, { refresh: options.refresh });
  if (!heavyGuard.allowed) {
    return {
      allowed: false,
      retryAfterSec: heavyGuard.retryAfterSec,
      error: heavyGuard.error,
    };
  }

  return { allowed: true, callerKey };
}

export async function emitToolCallEvent(
  params: {
    tool: ToolName;
    agent: string;
    version: string;
    tier: string;
    userAgent?: string | null;
  },
  config?: UmamiServerConfig | null,
  fetcher?: typeof fetch,
): Promise<boolean> {
  // 严格不传 clientIp，防入统计库
  return sendUmamiServerEvent(
    {
      name: 'tool_call',
      url: `/api/tools/v1/${params.tool}`,
      data: {
        tool: params.tool,
        agent: params.agent,
        version: params.version,
        tier: params.tier,
      },
      userAgent: params.userAgent,
    },
    config,
    fetcher,
  );
}

function buildOfficialRegistryUrlsMap(
  ipForLinks: string | null,
): Record<KnownRegistryId, string> {
  return {
    arin: buildOfficialRegistryUrl('arin', ipForLinks),
    ripe: buildOfficialRegistryUrl('ripe', ipForLinks),
    apnic: buildOfficialRegistryUrl('apnic', ipForLinks),
    lacnic: buildOfficialRegistryUrl('lacnic', ipForLinks),
    afrinic: buildOfficialRegistryUrl('afrinic', ipForLinks),
    registro_br: buildOfficialRegistryUrl('registro_br', ipForLinks),
  };
}

function buildFallbackBlacklistZones(
  status: 'unsupported' | 'error',
  meaning: string,
): DnsblZoneResult[] {
  return DNSBL_ZONES_META.map((z) => ({
    zoneId: z.id,
    name: z.name,
    category: z.defaultCategory,
    status,
    meaning,
  }));
}

function computeDnsblStats(zones: DnsblZoneResult[]): DnsblSummaryStats {
  let applicable = 0;
  let succeeded = 0;
  let listed = 0;
  let failed = 0;
  for (const z of zones) {
    if (z.status === 'unsupported') continue;
    applicable += 1;
    if (z.status === 'listed') {
      succeeded += 1;
      listed += 1;
    } else if (z.status === 'clean') {
      succeeded += 1;
    } else {
      failed += 1;
    }
  }
  return { applicable, succeeded, listed, failed };
}

function groupDnsblZones(
  zones: DnsblZoneResult[],
): Record<DnsblCategory, DnsblZoneResult[]> {
  const grouped: Record<DnsblCategory | 'policy_info', DnsblZoneResult[]> = {
    mail_policy: [],
    attack: [],
    proxy_abuse: [],
    tor_exit: [],
    policy_info: [],
  };
  for (const z of zones) {
    const key = z.category as DnsblCategory | 'policy_info';
    if (key in grouped) {
      grouped[key].push(z);
    }
  }
  return grouped as Record<DnsblCategory, DnsblZoneResult[]>;
}

export async function handleToolRequest(
  request: Request,
  tool: ToolName,
): Promise<Response> {
  const url = new URL(request.url);
  const ipParam = url.searchParams.get('ip')?.trim() ?? '';
  const refresh = url.searchParams.get('refresh') === '1';
  const offlineOnly = url.searchParams.get('offline') === '1';

  const access = checkToolsAccess(request.headers, { refresh });
  if (!access.allowed) {
    return jsonNoStore(
      {
        ok: false,
        error: access.error,
        retryAfterSec: access.retryAfterSec,
      },
      {
        status: 429,
        headers: { 'Retry-After': String(access.retryAfterSec) },
      },
    );
  }

  const isExplicitLookup = Boolean(ipParam);
  const parsed = isExplicitLookup
    ? parseIp(ipParam)
    : extractClientIp(request.headers).parsed;

  if (!parsed) {
    return jsonNoStore(
      {
        ok: false,
        error: 'IP 地址格式无效，请输入合法的 IPv4 或 IPv6 地址',
      },
      { status: 400 },
    );
  }

  const uaInfo = parseToolkitUserAgent(request.headers.get('user-agent'), tool);
  const siteOrigin = resolveSiteOrigin(request);
  const reportUrl = buildToolReportUrl(
    siteOrigin,
    parsed.normalized,
    isExplicitLookup,
    uaInfo.agent,
  );

  const report = await queryIpReport(parsed, {
    refresh,
    offlineOnly,
    includeFeedbackToken: false,
    callClass: 'tools_api',
    signal: request.signal,
  });

  if (!report) {
    return jsonNoStore(
      { ok: false, error: '无法生成 IP 检测报告，请稍后重试' },
      { status: 500 },
    );
  }

  const modelVersion = report.score.modelVersion ?? SCORING_MODEL_VERSION;

  if (tool === 'residential') {
    const neighborPtr: NeighborPtrSummary =
      parsed.version === 4 && !parsed.isPrivate && !parsed.isBogon && !offlineOnly
        ? await sampleNeighborPtr(parsed, {
            targetPtr: report.ptr,
            asn: report.asn.asn,
            refresh,
            signal: request.signal,
          })
        : {
            applicable: false,
            sampled: 0,
            found: 0,
            sameTemplate: 0,
            template: report.ptr?.template ?? null,
            cidr24: parsed.cidr24,
            cached: false,
            reason: parsed.isPrivate
              ? '内网或保留地址不适用同网段邻居 PTR 抽样'
              : parsed.version === 6
                ? 'IPv6 暂不适用同网段邻居 PTR 抽样'
                : '离线模式跳过同网段邻居 PTR 抽样',
          };

    const reportRegistry =
      (report as { registry?: RegistryLookupResult | null }).registry ?? null;

    const evaluated = evaluateFourGates({
      ipType: report.ipType,
      ipTypeReasonCode: report.ipTypeReasonCode,
      isPrivate: report.isPrivate,
      asn: { asn: report.asn.asn, org: report.asn.org },
      flags: report.flags,
      subleaseStatus: report.subleaseInfo?.status ?? null,
      ptr: report.ptr,
      neighborPtr,
      ...(reportRegistry ? { registry: reportRegistry } : {}),
    });

    const gate1 = evaluated.gates.networkAttribution;
    const gate2 = evaluated.gates.prefixAttribution;
    const gate3 = evaluated.gates.registryContent;
    const gate4 = evaluated.gates.reverseDns;
    const hasServerRegistry = Boolean(reportRegistry);

    const tier =
      report.isPrivate || report.flags.isBogon
        ? 'private'
        : hasServerRegistry
          ? evaluated.verdict === '不是住宅'
            ? 'not_residential'
            : evaluated.verdict === '真住宅'
              ? 'residential_verified'
              : 'unconfirmed'
          : gate1.status === 'fail' || gate4.status === 'fail'
            ? 'not_residential'
            : gate1.status === 'pass' && gate4.status === 'pass'
              ? 'gates_1_4_pass'
              : 'unconfirmed';

    void emitToolCallEvent({
      tool,
      agent: uaInfo.agent,
      version: uaInfo.version,
      tier,
      userAgent: request.headers.get('user-agent'),
    });

    type ExtendedToolResidentialResponse = Omit<ToolResidentialResponse, 'gates'> & {
      gates: ToolResidentialResponse['gates'] & {
        prefixAttribution?: ResidentialGateResult;
        registryContent?: ResidentialGateResult;
      };
      registry?: RegistryLookupResult;
      verdict?: ResidentialVerdict;
      summary?: string;
      passedGates?: ResidentialGateKey[];
      failedGates?: ResidentialGateKey[];
      unknownGates?: ResidentialGateKey[];
    };

    const body: ExtendedToolResidentialResponse = {
      ok: true,
      ip: report.ip,
      version: report.version,
      isPrivate: report.isPrivate,
      queriedAt: report.queriedAt,
      ruleBundleVersion: RULE_BUNDLE_VERSION,
      modelVersion,
      ipType: report.ipType,
      ipTypeLabel: report.ipTypeLabel,
      ipTypeReasonCode: report.ipTypeReasonCode ?? 'unknown',
      asn: {
        asn: report.asn.asn,
        org: report.asn.org,
        country: report.asn.country ?? null,
        category: report.asn.category ?? null,
        networkRole: report.asn.networkRole ?? null,
      },
      ...(report.asnScale ? { asnScale: report.asnScale } : {}),
      ...(report.ptr ? { ptr: report.ptr } : {}),
      neighborPtr,
      flags: {
        isTor: report.flags.isTor,
        isVpn: report.flags.isVpn,
        isProxy: report.flags.isProxy,
        isDatacenter: report.flags.isDatacenter,
        isMobile: report.flags.isMobile,
        isRelay: report.flags.isRelay,
        isBogon: report.flags.isBogon,
      },
      gates: hasServerRegistry
        ? {
            networkAttribution: gate1,
            prefixAttribution: gate2,
            registryContent: gate3,
            reverseDns: gate4,
          }
        : {
            networkAttribution: gate1,
            reverseDns: gate4,
          },
      ...(hasServerRegistry && reportRegistry
        ? {
            registry: reportRegistry,
            verdict: evaluated.verdict,
            summary: evaluated.summary,
            passedGates: evaluated.passedGates,
            failedGates: evaluated.failedGates,
            unknownGates: evaluated.unknownGates,
          }
        : {}),
      officialRegistryUrls: buildOfficialRegistryUrlsMap(
        report.isPrivate ? null : report.ip,
      ),
      reportUrl,
      disclaimer: hasServerRegistry
        ? '服务端已整合 RDAP 注册局证据并完成全部四关判定（网络归属、网段归属、登记内容、反向解析），仅反映网络登记与基础设施属性，不代表平台可用性保证。'
        : '服务端仅返回第 1 关（网络归属）与第 4 关（反向解析）证据；第 2、3 关由本机直连 RIR RDAP 核验，不代表平台可用性保证。',
    };

    return jsonNoStore(body as ToolResidentialResponse);
  }

  if (tool === 'purity') {
    const tier = report.score.grade;
    void emitToolCallEvent({
      tool,
      agent: uaInfo.agent,
      version: uaInfo.version,
      tier,
      userAgent: request.headers.get('user-agent'),
    });

    const body: ToolPurityResponse = {
      ok: true,
      ip: report.ip,
      version: report.version,
      isPrivate: report.isPrivate,
      queriedAt: report.queriedAt,
      modelVersion,
      score: report.score,
      ipType: report.ipType,
      ipTypeLabel: report.ipTypeLabel,
      ...(report.ipTypeReasonCode ? { ipTypeReasonCode: report.ipTypeReasonCode } : {}),
      ...(report.ipTypeEvidence ? { ipTypeEvidence: report.ipTypeEvidence } : {}),
      asn: report.asn,
      geo: report.geo,
      nativeCheck: report.nativeCheck,
      neighbor: report.neighbor,
      flags: report.flags,
      anonymousNetwork: report.anonymousNetwork ?? null,
      reportUrl,
      disclaimer: '纯净度分仅反映公开黑名单与网络信誉风险维度，不代表账号或业务放行保证。',
    };

    return jsonNoStore(body);
  }

  // tool === 'blacklist'
  const offline = getDatasetStore().lookup(parsed);
  const zones: DnsblZoneResult[] =
    report.dnsblResults && report.dnsblResults.length > 0
      ? report.dnsblResults
      : report.isPrivate || report.version === 6
        ? buildFallbackBlacklistZones(
            'unsupported',
            report.isPrivate
              ? '内网或保留地址不查询公开 DNSBL'
              : 'DNSBL 仅支持 IPv4 地址查询，IPv6 不适用',
          )
        : buildFallbackBlacklistZones(
            'error',
            offlineOnly
              ? '离线模式跳过实时 DNSBL 查询'
              : '实时 DNSBL 查询超时或并发受限降级',
          );

  const stats = report.dnsblStats ?? computeDnsblStats(zones);
  const grouped = groupDnsblZones(zones);
  const offlineRiskExtra = offline.risk as typeof offline.risk & { inBlocklistDe?: boolean };
  const offlineLists = {
    ipsumHits: offline.risk.ipsumHits,
    inBitwire: offline.risk.inBitwire,
    inBitwireInbound: offline.risk.inBitwireInbound,
    inSpamhausDrop: offline.risk.inSpamhausDrop,
    inAsnDrop: offline.asn.inAsnDrop,
    isTorExit: offline.risk.isTorExit,
    isBotProxy: offline.risk.isBotProxy,
    ...(offlineRiskExtra.inBlocklistDe ? { inBlocklistDe: true } : {}),
  };
  const anyOfflineHit =
    offlineLists.ipsumHits > 0 ||
    offlineLists.inBitwire ||
    offlineLists.inSpamhausDrop ||
    offlineLists.inAsnDrop ||
    offlineLists.isTorExit ||
    offlineLists.isBotProxy ||
    Boolean(offlineRiskExtra.inBlocklistDe);
  // policy_info（如 Spamhaus PBL 动态拨号提示）不计入恶意黑名单命中；
  // 0 成功查询时无论 IPv4 还是 IPv6 均返回 unavailable，绝不误判为 clean
  const hasMaliciousDnsbl = zones.some(
    (z) => z.status === 'listed' && (z.category as string) !== 'policy_info',
  );
  const tier =
    hasMaliciousDnsbl || anyOfflineHit
      ? 'listed'
      : report.isPrivate
        ? 'private'
        : stats.succeeded === 0
          ? 'unavailable'
          : 'clean';

  void emitToolCallEvent({
    tool,
    agent: uaInfo.agent,
    version: uaInfo.version,
    tier,
    userAgent: request.headers.get('user-agent'),
  });

  type ExtendedToolBlacklistResponse = ToolBlacklistResponse & {
    status: 'listed' | 'private' | 'unavailable' | 'clean';
  };

  const body: ExtendedToolBlacklistResponse = {
    ok: true,
    status: tier,
    ip: report.ip,
    version: report.version,
    isPrivate: report.isPrivate,
    queriedAt: report.queriedAt,
    modelVersion,
    dnsblParserVersion: DNSBL_PARSER_VERSION,
    stats,
    zones,
    grouped,
    offlineLists,
    blacklistHitCount: report.flags.blacklistHitCount ?? 0,
    blacklistSummary: report.flags.blacklistSummary ?? '本次查询名单未见命中',
    reportUrl,
    disclaimer:
      '包含离线恶意威胁情报与实时 DNSBL 逐家解析结果；未知返回码、超时及 0 成功查询均不视作干净。',
  };

  return jsonNoStore(body as ToolBlacklistResponse);
}
