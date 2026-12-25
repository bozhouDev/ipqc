/**
 * AI 平台（Claude / ChatGPT / Gemini）网络层真实信号探测 + 地区快照判定
 *
 * 严格遵守的产品与 P0/P1 严谨度规则：
 * 1. 四档标签严格限定为：地区可访问 / IP 有风险 / 地区不支持 / 测不到，**绝不出现「能用」二字**！
 * 2. 始终附带声明：「只代表网络和 IP 层面，账号、支付、使用行为另算」。
 * 3. 分清证据来源（evidenceBasis）：live-api / trace-only / ip-inferred，并显式标注 targetIp。
 * 4. 消除跨出口归因错位：若平台回显出口 B 与本站出口 A 不同，绝不把 A 的风险扣到 B 头上；
 *    优先消费 B 的独立离线报告（egressReputationVerified=true），未核实时明确标注「该平台走了独立出口，信誉暂未核实」。
 * 5. 停止用中文偏好/地理时差/仅国内 STUN 分流把三家 AI 平台全点亮橙色「IP 有风险」；
 *    同时通过 riskTone 清晰区分「datacenter-only（仅机房属性，无黑名单与严重泄露）」与「elevated-risk（命中黑名单/Tor/VPN/国外泄露）」。
 * 6. 严谨对待状态码与地区表：
 *    - 首屏 apiDetail 用人话描述（已收到认证响应（地区放行）/ 地区检查接口有响应 / 接口已响应（测试密钥按预期被拒）），原始状态码放在 evidence；
 *    - Claude/ChatGPT 通用 403 若缺少地区受限正文且地区不在受限表，不武断判「地区不支持」，诚实归类为「测不到（拦截原因未明）」；
 *    - Gemini HTTP 400 必须命中 API_KEY_INVALID 才确认为接口地区放行，并独立输出 appSupported / apiSupported 双轨布尔与快照日期；
 *    - 地区规则采用受限排除表取反，诚实标注「不在已知受限地区列表内（参考官方地区快照 YYYY-MM-DD）」，绝不误写「已在官方支持名单中查到」。
 */

import { resolveDnsblZoneRules } from '@/lib/scoring/rules-metadata';
import {
  PLATFORM_DISCLAIMER,
  PLATFORM_STATUS_LABELS,
  type DnsLeakReport,
  type EnvironmentReport,
  type IpReport,
  type PlatformDiagnostics,
  type PlatformEndpointProbe,
  type PlatformEndpointStatus,
  type PlatformEvidenceBasis,
  type PlatformId,
  type PlatformRiskTone,
  type PlatformStatus,
  type PlatformVerdict,
  type WebRtcReport,
} from '@/types/ipqc';
import {
  countryCodeToZh,
  fetchWithTimeout,
  normalizeCountryCode,
  parseCloudflareTrace,
  perfNow,
  type CloudflareTraceData,
} from './utils';

/** 地区快照日期 */
export const AI_REGION_SNAPSHOT_DATE = '2026-12-09';

const COMMON_RESTRICTED_COUNTRIES = new Set([
  'CN',
  'RU',
  'BY',
  'IR',
  'KP',
  'SY',
  'CU',
  'AF',
]);

/** Claude 已知受限地区集合（快照 2026-12-09） */
export const CLAUDE_UNSUPPORTED_COUNTRIES = new Set([
  ...COMMON_RESTRICTED_COUNTRIES,
  'HK',
  'MO',
  'VE',
  'SD',
  'SS',
  'SO',
  'CF',
  'CD',
  'ER',
  'LY',
  'YE',
]);

/** ChatGPT 已知受限地区集合（快照 2026-12-09） */
export const CHATGPT_UNSUPPORTED_COUNTRIES = new Set([
  ...COMMON_RESTRICTED_COUNTRIES,
  'HK',
  'MO',
  'VE',
  'SD',
  'SS',
  'CF',
  'CD',
  'ER',
  'LY',
  'YE',
]);

/** Gemini API 已知受限地区集合（快照 2026-12-09） */
export const GEMINI_API_UNSUPPORTED_COUNTRIES = new Set([
  ...COMMON_RESTRICTED_COUNTRIES,
  'HK',
  'MO',
  'VE',
  'SD',
  'SS',
  'CF',
  'CD',
  'ER',
  'LY',
  'YE',
]);

/** Gemini 网页/App 已知受限地区集合（快照 2026-12-09） */
export const GEMINI_APP_UNSUPPORTED_COUNTRIES = new Set([
  ...COMMON_RESTRICTED_COUNTRIES,
  'HK',
  'MO',
  'VE',
  'SD',
  'SS',
]);

/**
 * 核对地区是否不在已知受限列表内（注意：这是排除表取反判定，文案须如实表述）
 */
export function isCountrySupportedForPlatform(
  platform: PlatformId,
  countryCode: string | null | undefined,
): boolean | null {
  const cc = normalizeCountryCode(countryCode);
  if (!cc) return null;
  if (platform === 'claude') return !CLAUDE_UNSUPPORTED_COUNTRIES.has(cc);
  if (platform === 'chatgpt') return !CHATGPT_UNSUPPORTED_COUNTRIES.has(cc);
  return !GEMINI_API_UNSUPPORTED_COUNTRIES.has(cc);
}

export function getGeminiListSupport(countryCode: string | null | undefined): {
  appSupported: boolean | null;
  apiSupported: boolean | null;
} {
  const cc = normalizeCountryCode(countryCode);
  if (!cc) return { appSupported: null, apiSupported: null };
  return {
    appSupported: !GEMINI_APP_UNSUPPORTED_COUNTRIES.has(cc),
    apiSupported: !GEMINI_API_UNSUPPORTED_COUNTRIES.has(cc),
  };
}

// ============================================================================
// 风险叠加评估：严格区分「高危风险/真泄露」vs「仅机房属性」，不再惩罚正常中文设置
// ============================================================================

export interface RiskOverlayContext {
  /** 仅应传入与本平台 targetIp 匹配的 IpReport（若跨出口且未核实，必须传 null！） */
  ipReport?: IpReport | null;
  /** 本站主出口 IP（用于识别平台是否走了独立出口） */
  primarySiteIp?: string | null;
  /** 当平台走了独立出口时，该出口的信誉是否已独立核实 */
  egressReputationVerified?: boolean;
  environment?: EnvironmentReport | null;
  webrtc?: WebRtcReport | null;
  dns?: DnsLeakReport | null;
}

export interface ClassifiedRiskReasons {
  elevated: string[];
  datacenterOnly: string[];
  all: string[];
}

export function classifyNetworkAndEnvRiskReasons(
  context: RiskOverlayContext,
): ClassifiedRiskReasons {
  const elevated: string[] = [];
  const datacenterOnly: string[] = [];
  const report = context.ipReport;

  if (report) {
    const f = report.flags;
    if (f.isTor) {
      elevated.push('出口命中 Tor 出口节点名单');
    }
    if (f.inSpamhausDrop || f.inAsnDrop) {
      elevated.push('出口命中 Spamhaus 高危网段名单');
    }
    const dnsblResultMap = new Map(
      (report.dnsblResults ?? [])
        .filter((r) => r.status === 'listed')
        .flatMap((r) => [
          [r.name.toLowerCase(), r] as const,
          [r.zoneId.toLowerCase(), r] as const,
        ]),
    );
    const hasAiActiveDnsbl = (f.effectiveDnsblHits ?? []).some((hitName) => {
      const matchedResult = dnsblResultMap.get(hitName.trim().toLowerCase());
      const codes =
        matchedResult &&
        Array.isArray(matchedResult.codes) &&
        matchedResult.codes.length > 0
          ? matchedResult.codes
          : matchedResult?.code
            ? [matchedResult.code]
            : undefined;
      return resolveDnsblZoneRules(
        matchedResult?.zoneId || hitName,
        codes,
      ).includeInAiActiveBlacklist;
    });
    const hasOfflineBlocklistDe =
      report.score.breakdown.some((b) => b.id === 'blocklist_de') ||
      Boolean(f.blacklistSummary?.includes('Blocklist.de'));
    const hasDirectBlacklist =
      f.ipsumHits >= 1 ||
      f.inBitwire ||
      f.isBotProxy ||
      hasAiActiveDnsbl ||
      hasOfflineBlocklistDe;
    if (hasDirectBlacklist) {
      const hasCleanSummary =
        !f.blacklistSummary ||
        f.blacklistSummary.includes('未见命中') ||
        f.blacklistSummary.includes('未见高危命中') ||
        f.blacklistSummary.includes('未见恶意命中');
      elevated.push(
        !hasCleanSummary
          ? `出口命中公开黑名单（${f.blacklistSummary}）`
          : '出口命中公开恶意黑名单',
      );
    } else if (f.isAbuser && !f.inSpamhausDrop && !f.inAsnDrop) {
      elevated.push('出口被外部风控源标记为滥用风险');
    }
    if (f.isWarp && !f.isRelay) {
      elevated.push('识别为 Cloudflare WARP 共享隧道出口');
    } else if (f.isVpn && !f.isRelay) {
      elevated.push(
        f.vpnProvider ? `识别为商业 VPN 出口（${f.vpnProvider}）` : '识别为商业 VPN 出口',
      );
    } else if (f.isResidentialProxy && !f.isRelay) {
      elevated.push('识别为商业住宅代理池出口');
    } else if ((f.isProxy || f.isBot) && !f.isRelay) {
      elevated.push('识别为代理/中继节点');
    }
    if (
      report.score.value !== null &&
      report.score.value < 50 &&
      elevated.length === 0
    ) {
      elevated.push(`该出口 IP 纯净度分偏低（${report.score.value} 分）`);
    }

    if (report.ipType === 'datacenter' || f.isDatacenter) {
      datacenterOnly.push(
        f.cloudProvider
          ? `属于数据中心/机房段（${f.cloudProvider}）`
          : '属于数据中心/机房段',
      );
    } else if (report.ipTypeReasonCode === 'backbone_transit') {
      datacenterOnly.push(
        report.asn.org
          ? `属于骨干转接网络（${report.asn.org}）`
          : '属于骨干转接网络',
      );
    }
  }

  // 仅真正的国外 STUN 泄露（critical）计入平台风险；仅国内 STUN 分流（notice）不点亮三家平台橙牌
  if (context.webrtc && context.webrtc.status === 'critical') {
    elevated.push('国外 WebRTC 测试观察到非主出口公网地址');
  }

  // DNS 泄露（非公共 Anycast）计入平台风险
  if (context.dns && (context.dns.status === 'critical' || context.dns.status === 'risk')) {
    elevated.push('DNS 解析经过跨区或中国大陆运营商服务器');
  }

  // 仅设备内部自相矛盾（如 Date 与 Intl 时区互相冲突）计入高危环境异常；
  // 正常的中文浏览器语言、地理时差、字体、语音包绝不再把 AI 平台打成「IP 有风险」！
  if (context.environment) {
    const internalContradiction = context.environment.items.find(
      (i) => i.id === 'utc_offset' && i.status === 'severe',
    );
    if (internalContradiction) {
      elevated.push('设备内部时钟读数（Date 与 Intl）自相矛盾');
    }
  }

  return {
    elevated,
    datacenterOnly,
    all: [...elevated, ...datacenterOnly],
  };
}

/** 向后兼容导出 */
export function collectNetworkAndEnvRiskReasons(context: RiskOverlayContext): string[] {
  return classifyNetworkAndEnvRiskReasons(context).all;
}

// ============================================================================
// 忠实展示标题 + 多域名排障诊断引擎（严禁标题比证据更吓人，绝不出现「能用」二字）
// ============================================================================

const SLOW_ENDPOINT_THRESHOLD_MS = 2500;

function formatLatencyText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  if (rounded >= 1000) {
    return `${(rounded / 1000).toFixed(2)}s`;
  }
  return `${rounded}ms`;
}

function isBackboneTransitOnly(report: IpReport | null | undefined): boolean {
  return Boolean(
    report &&
      report.ipTypeReasonCode === 'backbone_transit' &&
      report.ipType !== 'datacenter' &&
      !report.flags.isDatacenter,
  );
}

/**
 * 忠实于实测证据的展示标题规则：
 * - live-api pass: clean -> 接口已连通 · 地区放行 / datacenter-only -> 接口已连通 · 机房出口（或骨干出口） / elevated-risk -> 接口已连通 · 出口高风险
 * - 地区受限 -> 地区不支持
 * - 接口未返回可读响应 / 403 原因未明 -> 测不到
 * - ip-inferred: clean -> 地区可访问 / datacenter-only -> 地区可访问 · 机房段（或骨干段） / elevated-risk -> 出口有高危风险 / region-restricted -> 地区不支持 / unknown -> 暂无法推断
 */
export function resolvePlatformDisplayLabel(params: {
  status: PlatformStatus;
  evidenceBasis: PlatformEvidenceBasis;
  apiProbeStatus: NonNullable<PlatformVerdict['apiProbeStatus']>;
  riskTone: PlatformRiskTone;
  isBackboneOnly?: boolean;
}): string {
  const { status, evidenceBasis, apiProbeStatus, riskTone, isBackboneOnly } = params;

  if (status === 'unsupported' || riskTone === 'region-restricted') {
    return '地区不支持';
  }

  if (evidenceBasis === 'ip-inferred') {
    if (riskTone === 'clean') return '地区可访问';
    if (riskTone === 'datacenter-only') {
      return isBackboneOnly ? '地区可访问 · 骨干段' : '地区可访问 · 机房段';
    }
    if (riskTone === 'elevated-risk') return '出口有高危风险';
    if (riskTone === 'unknown' || status === 'unavailable') return '暂无法推断';
  }

  if (evidenceBasis === 'live-api' && apiProbeStatus === 'pass') {
    if (riskTone === 'clean') return '接口已连通 · 地区放行';
    if (riskTone === 'datacenter-only') {
      return isBackboneOnly ? '接口已连通 · 骨干出口' : '接口已连通 · 机房出口';
    }
    if (riskTone === 'elevated-risk') return '接口已连通 · 出口高风险';
  }

  if (status === 'unavailable') {
    return '测不到';
  }

  return PLATFORM_STATUS_LABELS[status];
}

export interface TraceEndpointRaw {
  reachable: boolean;
  ip: string | null;
  country: string | null;
  colo: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  error: string | null;
}

function buildTraceEndpointProbe(params: {
  id: string;
  role: string;
  host: string;
  platform: PlatformId;
  trace: TraceEndpointRaw;
}): PlatformEndpointProbe {
  const { id, role, host, platform, trace } = params;
  const country = normalizeCountryCode(trace.country);
  const supported = isCountrySupportedForPlatform(platform, country);
  const latencyMs = trace.latencyMs;

  let status: PlatformEndpointStatus;
  let detail: string;

  if (!trace.reachable) {
    status = 'error';
    detail = trace.httpStatus
      ? `HTTP ${trace.httpStatus} · 未读到回显`
      : trace.error
        ? `请求超时或未连通（${trace.error}）`
        : '请求超时或未连通';
  } else if (supported === false) {
    status = 'restricted';
    detail = `回显地区受限（${country ? countryCodeToZh(country) : '受限地区'}）`;
  } else if (latencyMs !== null && latencyMs >= SLOW_ENDPOINT_THRESHOLD_MS) {
    status = 'slow';
    detail = `回显可达 · 响应偏慢（${formatLatencyText(latencyMs)}）`;
  } else {
    status = 'ok';
    detail = trace.colo ? `回显正常 · CF ${trace.colo}` : '回显正常';
  }

  return {
    id,
    role,
    host,
    reachable: trace.reachable,
    ip: trace.ip,
    country,
    colo: trace.colo,
    httpStatus: trace.httpStatus,
    latencyMs,
    status,
    detail,
  };
}

/**
 * 基于多域名实测自动生成排障诊断（跨出口分流检测 + 网页/API 耗时落差检测 + 单域名失败检测）
 */
export function buildPlatformDiagnostics(
  platform: PlatformId,
  endpoints: PlatformEndpointProbe[],
): PlatformDiagnostics {
  const tracedEndpoints = endpoints.filter((e) => e.reachable && (e.ip || e.country));
  const uniqueCountries = [
    ...new Set(
      tracedEndpoints
        .map((e) => normalizeCountryCode(e.country))
        .filter((c): c is string => Boolean(c)),
    ),
  ];
  const uniqueIps = [
    ...new Set(tracedEndpoints.map((e) => e.ip).filter((ip): ip is string => Boolean(ip))),
  ];

  const routingConsistent: boolean | null =
    tracedEndpoints.length >= 2
      ? uniqueCountries.length <= 1 && uniqueIps.length <= 1
      : null;

  // 1. 跨域名出口分流检测
  let splitRoutingNote: string | null = null;
  if (uniqueCountries.length > 1) {
    const pairs = tracedEndpoints
      .map((e) => `${e.role}(${e.host})→${e.country ? countryCodeToZh(e.country) : '未知'}`)
      .join('，');
    const restrictedEps = tracedEndpoints.filter(
      (e) => isCountrySupportedForPlatform(platform, e.country) === false,
    );
    const restrictedWarn =
      restrictedEps.length > 0
        ? `其中 ${restrictedEps.map((e) => `${e.host}（${countryCodeToZh(e.country)}）`).join('、')} 落入受限地区，`
        : '';
    splitRoutingNote = `检测到跨地区分流：${pairs}。${restrictedWarn}多域名出口不一致易引发 OAuth 刷新、登录跳转或会话校验异常。`;
  } else if (uniqueIps.length > 1) {
    const pairs = tracedEndpoints
      .filter((e) => e.ip)
      .map((e) => `${e.role}(${e.host})→${e.ip}`)
      .join('，');
    splitRoutingNote = `检测到多域名走了 ${uniqueIps.length} 个不同出口 IP（${pairs}），同平台子域名分流可能引发 OAuth 刷新或会话校验异常。`;
  }

  // 2. 网页与 API 耗时落差 / 高延迟瓶颈检测
  let latencyGapNote: string | null = null;
  const webEp = endpoints.find((e) => e.role === '网页端');
  const apiEp = endpoints.find((e) => e.role === 'API 接口');
  if (apiEp && apiEp.reachable && apiEp.latencyMs !== null) {
    const apiMs = apiEp.latencyMs;
    const webMs = webEp && webEp.reachable && webEp.latencyMs !== null ? webEp.latencyMs : null;
    const ratioTrigger =
      webMs !== null && webMs > 0 && apiMs >= webMs * 3 && apiMs > 1500;
    const highApiWithNormalWeb =
      webMs !== null && apiMs > SLOW_ENDPOINT_THRESHOLD_MS && webMs < 2000;

    if (webMs !== null && (ratioTrigger || highApiWithNormalWeb)) {
      const ratioText = (apiMs / Math.max(webMs, 1)).toFixed(1);
      latencyGapNote = `网页可达（${formatLatencyText(webMs)}），但 ${apiEp.host} 耗时达 ${formatLatencyText(apiMs)}（约 ${ratioText}×），瓶颈在 ${apiEp.host} 路由/链路。`;
    } else if (apiMs > SLOW_ENDPOINT_THRESHOLD_MS) {
      latencyGapNote = `${apiEp.host} 实测耗时达 ${formatLatencyText(apiMs)}，接口链路延迟偏高。`;
    }
  }

  // 3. 单域名失败/超时而其他域名正常检测（严禁把 restricted / blocked 计入正常 okEps）
  const okEps = endpoints.filter(
    (e) => e.reachable && (e.status === 'ok' || e.status === 'slow'),
  );
  const failedEps = endpoints.filter(
    (e) => !e.reachable || e.status === 'error' || e.status === 'blocked',
  );
  const restrictedEps = endpoints.filter((e) => e.status === 'restricted');
  const partialFailNote =
    okEps.length > 0 && failedEps.length > 0
      ? `部分域名异常：${failedEps.map((e) => `${e.role}(${e.host})`).join('、')}未正常响应，而${okEps.map((e) => e.role).join('、')}可达，建议排查对应子域名的分流或拦截规则。`
      : null;

  // 4. 综合排障摘要（地区受限结论优先于单纯高延迟提示，且严格区分全部受限 vs 部分受限与部分未响应）
  let restrictionSummary: string | null = null;
  if (okEps.length === 0 && restrictedEps.length > 0) {
    if (restrictedEps.length === 1 && endpoints.length === 1) {
      const ep = restrictedEps[0];
      const slowSuffix =
        ep.latencyMs !== null && ep.latencyMs > SLOW_ENDPOINT_THRESHOLD_MS
          ? '，链路延迟偏高'
          : '';
      restrictionSummary = `${ep.host} 接口可达，返回地区受限${
        ep.latencyMs !== null ? `（耗时 ${formatLatencyText(ep.latencyMs)}${slowSuffix}）` : ''
      }。`;
    } else if (restrictedEps.length === endpoints.length) {
      const maxRestrictedMs = Math.max(
        ...restrictedEps
          .map((e) => e.latencyMs)
          .filter((n): n is number => typeof n === 'number' && n >= 0),
        -1,
      );
      const slowSuffix =
        maxRestrictedMs > SLOW_ENDPOINT_THRESHOLD_MS
          ? `（最慢 ${formatLatencyText(maxRestrictedMs)}，链路延迟偏高）`
          : '';
      restrictionSummary = `实测域名均触发地区受限${slowSuffix}，请核对当前出口归属地区。`;
    } else {
      const restrictedHosts = restrictedEps
        .map((e) => `${e.role}(${e.host})`)
        .join('、');
      const otherHosts = endpoints
        .filter((e) => e.status !== 'restricted')
        .map((e) => `${e.role}(${e.host})`)
        .join('、');
      restrictionSummary = `${restrictedHosts} 返回地区受限，其余 ${otherHosts} 未响应或受阻，请核对出口归属地区与网络连通性。`;
    }
  }

  const summaryParts: string[] = [];
  if (splitRoutingNote) summaryParts.push(splitRoutingNote);
  if (restrictionSummary) {
    summaryParts.push(restrictionSummary);
  } else {
    if (latencyGapNote) summaryParts.push(latencyGapNote);
    if (partialFailNote) summaryParts.push(partialFailNote);
  }

  let summary: string;
  if (summaryParts.length > 0) {
    summary = summaryParts.join(' ');
  } else if (endpoints.length === 0) {
    summary = '暂无多域名实测记录。';
  } else if (okEps.length === 0) {
    summary = '核心域名均未返回有效响应，请检查当前网络连通性。';
  } else if (routingConsistent === true) {
    const countryStr = uniqueCountries[0] ? countryCodeToZh(uniqueCountries[0]) : '同一地区';
    const colos = [
      ...new Set(tracedEndpoints.map((e) => e.colo).filter((c): c is string => Boolean(c))),
    ];
    const coloStr =
      colos.length === 1
        ? ` · CF ${colos[0]}`
        : colos.length > 1
          ? ` · CF ${colos.slice(0, 2).join('/')}`
          : '';
    const latencies = endpoints
      .map((e) => e.latencyMs)
      .filter((n): n is number => typeof n === 'number' && n >= 0);
    const maxLatency = latencies.length > 0 ? Math.max(...latencies) : null;
    summary = `${endpoints.length} 个核心域名出口一致（${countryStr}${coloStr}）${maxLatency !== null ? `，最慢 ${formatLatencyText(maxLatency)}` : ''}，未发现跨域名分流或明显链路瓶颈。`;
  } else {
    const firstOk = okEps[0];
    summary = `${firstOk.host} 实测可达${firstOk.latencyMs !== null ? `（耗时 ${formatLatencyText(firstOk.latencyMs)}）` : ''}，响应正常。`;
  }

  return {
    routingConsistent,
    uniqueCountries,
    uniqueIps,
    splitRoutingNote,
    latencyGapNote,
    summary,
  };
}

// ============================================================================
// 单平台原始信号结构 + 纯判定函数（100% 可单测）
// ============================================================================

export interface ClaudeRawProbe {
  traceIp: string | null;
  traceCountry: string | null;
  traceColo?: string | null;
  traceLatencyMs?: number | null;
  traceReachable: boolean;
  apiHttpStatus: number | null;
  apiBodySnippet: string | null;
  apiError: string | null;
  apiLatencyMs?: number | null;
  apiTrace?: TraceEndpointRaw | null;
  platformTrace?: TraceEndpointRaw | null;
  consoleTrace?: TraceEndpointRaw | null;
  latencyMs: number;
}

export interface ChatGptRawProbe {
  traceIp: string | null;
  traceCountry: string | null;
  traceColo?: string | null;
  traceLatencyMs?: number | null;
  traceReachable: boolean;
  apiHttpStatus: number | null;
  cookieConsentRequired: boolean | null;
  unsupportedCountryFlag: boolean;
  apiBodySnippet: string | null;
  apiError: string | null;
  apiLatencyMs?: number | null;
  apiTrace?: TraceEndpointRaw | null;
  platformTrace?: TraceEndpointRaw | null;
  latencyMs: number;
}

export interface GeminiRawProbe {
  seenIp: string | null;
  seenCountry: string | null;
  apiHttpStatus: number | null;
  apiKeyInvalidSeen: boolean;
  locationUnsupportedSeen: boolean;
  apiBodySnippet: string | null;
  apiError: string | null;
  latencyMs: number;
}

const REGION_RESTRICTION_BODY_RE =
  /unsupported_country|not available in your (?:country|region)|country.*not supported|region.*not supported|user location is not supported|sanction|blocked in your/i;

function resolveCrossEgressMeta(
  seenIp: string | null,
  riskContext: RiskOverlayContext,
): {
  targetIp: string | null;
  usesDifferentEgress: boolean;
  egressReputationVerified: boolean;
  effectiveRiskContext: RiskOverlayContext;
} {
  const primarySiteIp = riskContext.primarySiteIp ?? null;
  const usesDifferentEgress = Boolean(seenIp && primarySiteIp && seenIp !== primarySiteIp);

  if (usesDifferentEgress) {
    // 严格防止跨出口归因错位：只有当传入的 ipReport 明确属于 seenIp 时才用它评估该出口信誉
    const reportMatchesSeenIp =
      Boolean(riskContext.ipReport && riskContext.ipReport.ip === seenIp);
    const verified = riskContext.egressReputationVerified ?? reportMatchesSeenIp;
    return {
      targetIp: seenIp,
      usesDifferentEgress: true,
      egressReputationVerified: verified && reportMatchesSeenIp,
      effectiveRiskContext: {
        ...riskContext,
        ipReport: reportMatchesSeenIp ? riskContext.ipReport : null,
      },
    };
  }

  return {
    targetIp: seenIp ?? riskContext.ipReport?.ip ?? primarySiteIp,
    usesDifferentEgress: false,
    egressReputationVerified: Boolean(riskContext.ipReport),
    effectiveRiskContext: riskContext,
  };
}

export function evaluateClaudeVerdict(
  raw: ClaudeRawProbe,
  riskContext: RiskOverlayContext = {},
): PlatformVerdict {
  const primarySeenIp = raw.traceIp ?? raw.apiTrace?.ip ?? null;
  const {
    targetIp,
    usesDifferentEgress,
    egressReputationVerified,
    effectiveRiskContext,
  } = resolveCrossEgressMeta(primarySeenIp, riskContext);

  const seenCountry =
    normalizeCountryCode(raw.traceCountry) ??
    normalizeCountryCode(raw.apiTrace?.country) ??
    normalizeCountryCode(effectiveRiskContext.ipReport?.geo.primary.countryCode);
  const inSupportedList = isCountrySupportedForPlatform('claude', seenCountry);

  const bodyExplicitlyRestricted = Boolean(
    raw.apiBodySnippet && REGION_RESTRICTION_BODY_RE.test(raw.apiBodySnippet),
  );
  const apiGenericForbidden = raw.apiHttpStatus === 403 && !bodyExplicitlyRestricted;
  const apiRegionRestricted =
    bodyExplicitlyRestricted || (raw.apiHttpStatus === 403 && inSupportedList === false);
  const apiPassed = raw.apiHttpStatus === 401 || raw.apiHttpStatus === 200;

  let apiProbeStatus: NonNullable<PlatformVerdict['apiProbeStatus']> = 'unverified';
  if (apiPassed) apiProbeStatus = 'pass';
  else if (apiRegionRestricted) apiProbeStatus = 'restricted';
  else if (apiGenericForbidden) apiProbeStatus = 'blocked';
  else if (raw.apiError) apiProbeStatus = 'error';

  const evidenceBasis: PlatformEvidenceBasis =
    apiPassed || apiRegionRestricted || apiGenericForbidden
      ? 'live-api'
      : raw.traceReachable || Boolean(raw.apiTrace?.reachable)
        ? 'trace-only'
        : 'ip-inferred';

  const classified = classifyNetworkAndEnvRiskReasons(effectiveRiskContext);
  const reasons: string[] = [];
  let status: PlatformStatus;
  let riskTone: PlatformRiskTone;
  let apiDetail: string;
  let evidence: string;
  let suggestion: string | null = null;

  const diffEgressNote =
    usesDifferentEgress && !egressReputationVerified
      ? `（注意：claude.ai 走了独立出口 ${primarySeenIp}，与本站出口不同，该出口信誉暂未核实）`
      : usesDifferentEgress && egressReputationVerified
        ? `（claude.ai 走了独立出口 ${primarySeenIp}，以下信誉按该独立出口核实）`
        : '';

  if (inSupportedList === false || apiRegionRestricted) {
    status = 'unsupported';
    riskTone = 'region-restricted';
    apiDetail = apiRegionRestricted ? '接口返回地区受限响应' : '地区位于已知受限列表';
    if (seenCountry && inSupportedList === false) {
      reasons.push(
        `claude.ai 回显地区为${countryCodeToZh(seenCountry)}（${seenCountry}），位于已知受限地区列表内（快照 ${AI_REGION_SNAPSHOT_DATE}）`,
      );
    }
    if (apiRegionRestricted) {
      reasons.push(
        `api.anthropic.com 返回 HTTP ${raw.apiHttpStatus ?? 403}，响应内容指向地区受限`,
      );
    }
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '当前出口地区命中 Anthropic 地区限制，可核对 claude.ai 实际回显的出口归属。';
  } else if (apiPassed) {
    apiDetail = '已收到认证响应（地区放行）';
    if (classified.elevated.length > 0) {
      status = 'risky';
      riskTone = 'elevated-risk';
      reasons.push(
        `接口地区层已放行，但检测到高危风险信号：${classified.elevated.join('；')}`,
      );
      if (classified.datacenterOnly.length > 0) {
        reasons.push(classified.datacenterOnly.join('；'));
      }
      evidence = `api.anthropic.com/v1/models 返回 HTTP ${raw.apiHttpStatus}（缺少密钥的认证提示，表明未按地区拦截），claude.ai 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? `${countryCodeToZh(seenCountry)}，不在已知受限列表内，参考快照 ${AI_REGION_SNAPSHOT_DATE}` : '地区未知'}）；但存在高危信号：${classified.all.join('，')}。${diffEgressNote}`;
      suggestion = '建议先核对置顶的高优先异常项，或评估更换未命中黑名单的出口。';
    } else if (classified.datacenterOnly.length > 0) {
      status = 'risky';
      riskTone = 'datacenter-only';
      const isBackboneOnly =
        effectiveRiskContext.ipReport?.ipTypeReasonCode === 'backbone_transit' &&
        effectiveRiskContext.ipReport?.ipType !== 'datacenter' &&
        !effectiveRiskContext.ipReport?.flags.isDatacenter;
      reasons.push(
        `${isBackboneOnly ? '地区可访问 · 仅骨干网属性' : '地区可访问 · 仅机房属性'}（${classified.datacenterOnly.join('；')}，本次核验未命中黑名单或严重泄露）`,
      );
      evidence = `api.anthropic.com/v1/models 返回 HTTP ${raw.apiHttpStatus}（认证响应，表明地区层放行），claude.ai 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? `${countryCodeToZh(seenCountry)}，不在已知受限列表内，参考快照 ${AI_REGION_SNAPSHOT_DATE}` : '地区未知'}）；该出口未命中黑名单与严重网络泄露，${isBackboneOnly ? '出口属于骨干转接网络，仅凭网络角色无法判断平台是否会要求验证' : '属于数据中心/机房段，较家宽更易触发人机验证'}。${diffEgressNote}`;
      suggestion = null;
    } else {
      status = 'accessible';
      riskTone = 'clean';
      reasons.push(
        `api.anthropic.com 返回认证响应（地区层放行），${seenCountry ? `${countryCodeToZh(seenCountry)}不在已知受限地区列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}）` : '未触发地区拦截'}${usesDifferentEgress && !egressReputationVerified ? '；独立出口信誉暂未核实' : ''}`,
      );
      evidence = `api.anthropic.com/v1/models 返回 HTTP ${raw.apiHttpStatus}（仅提示缺少 API Key，表明未按地区拒绝），claude.ai 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? countryCodeToZh(seenCountry) : '地区未知'}）。${diffEgressNote}`;
      suggestion = null;
    }
  } else if (apiGenericForbidden) {
    // 通用 403 且正文无地区受限证据、loc 也不在受限列表 -> 诚实归类为「测不到」，不武断判地区不支持
    status = 'unavailable';
    riskTone = 'unknown';
    apiDetail = '接口返回拦截响应（原因未明）';
    reasons.push(
      `api.anthropic.com 返回 HTTP 403，但未包含明确的地区受限说明${seenCountry ? `且回显地区（${countryCodeToZh(seenCountry)}）不在已知受限列表内` : ''}，可能是防火墙或风控拦截，按严谨口径记为「测不到」`,
    );
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '可在 /cli 页面复制只读命令，在终端直接核对 api.anthropic.com 的原始响应内容。';
  } else {
    status = 'unavailable';
    riskTone = 'unknown';
    apiDetail = '接口未返回可读响应';
    reasons.push(
      raw.apiError
        ? `api.anthropic.com 浏览器直测未读到有效响应（${raw.apiError}），按严谨口径记为「测不到」`
        : '关键探测超时或未返回可读状态码',
    );
    if (seenCountry && inSupportedList === true) {
      reasons.push(
        `注：claude.ai 网站回显地区为${countryCodeToZh(seenCountry)}（不在已知受限列表内），但因接口未读到响应，不据此推断为地区可访问`,
      );
    }
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '可稍后重测，或在 /cli 页面使用透明只读命令在终端核对 api.anthropic.com 响应。';
  }

  // 构建 Claude 多域名排障矩阵（网页 / API / 开发者控制台 / Console）
  const webEndpoint = buildTraceEndpointProbe({
    id: 'claude-web',
    role: '网页端',
    host: 'claude.ai',
    platform: 'claude',
    trace: {
      reachable: raw.traceReachable,
      ip: raw.traceIp,
      country: raw.traceCountry,
      colo: raw.traceColo ?? null,
      httpStatus: raw.traceReachable ? 200 : null,
      latencyMs: raw.traceLatencyMs ?? (raw.traceReachable ? raw.latencyMs : null),
      error: raw.traceReachable ? null : '未读到回显',
    },
  });

  const apiCountry = normalizeCountryCode(raw.apiTrace?.country ?? null);
  const apiCountrySupported = isCountrySupportedForPlatform('claude', apiCountry);
  const apiLatencyMs =
    raw.apiLatencyMs !== undefined
      ? raw.apiLatencyMs
      : raw.apiHttpStatus !== null
        ? raw.latencyMs
        : raw.apiTrace?.latencyMs ?? null;
  let apiEpStatus: PlatformEndpointStatus;
  let apiEpDetail: string;
  if (apiRegionRestricted || apiCountrySupported === false) {
    apiEpStatus = 'restricted';
    apiEpDetail =
      apiCountrySupported === false && apiCountry
        ? `HTTP ${raw.apiHttpStatus ?? 403} · 出口落入受限地区（${countryCodeToZh(apiCountry)}）`
        : `HTTP ${raw.apiHttpStatus ?? 403} · 地区受限`;
  } else if (apiGenericForbidden) {
    apiEpStatus = 'blocked';
    apiEpDetail = 'HTTP 403 · 拦截原因未明';
  } else if (apiPassed) {
    const isSlow = apiLatencyMs !== null && apiLatencyMs >= SLOW_ENDPOINT_THRESHOLD_MS;
    apiEpStatus = isSlow ? 'slow' : 'ok';
    apiEpDetail = `HTTP ${raw.apiHttpStatus} · 认证层放行${isSlow ? '（响应偏慢）' : ''}`;
  } else {
    apiEpStatus = 'error';
    apiEpDetail = raw.apiTrace?.reachable
      ? '边缘回显可达，接口未返回可读响应'
      : raw.apiError
        ? `接口未连通（${raw.apiError}）`
        : '接口超时或未返回可读响应';
  }

  const apiEndpoint: PlatformEndpointProbe = {
    id: 'claude-api',
    role: 'API 接口',
    host: 'api.anthropic.com',
    reachable: apiPassed || apiRegionRestricted || apiGenericForbidden || Boolean(raw.apiTrace?.reachable),
    ip: raw.apiTrace?.ip ?? null,
    country: apiCountry,
    colo: raw.apiTrace?.colo ?? null,
    httpStatus: raw.apiHttpStatus,
    latencyMs: apiLatencyMs,
    status: apiEpStatus,
    detail: apiEpDetail,
  };

  const endpoints: PlatformEndpointProbe[] = [webEndpoint, apiEndpoint];
  if (raw.platformTrace) {
    endpoints.push(
      buildTraceEndpointProbe({
        id: 'claude-platform',
        role: '开发者控制台',
        host: 'platform.claude.com',
        platform: 'claude',
        trace: raw.platformTrace,
      }),
    );
  }
  if (raw.consoleTrace) {
    endpoints.push(
      buildTraceEndpointProbe({
        id: 'claude-console',
        role: 'Console 控制台',
        host: 'console.anthropic.com',
        platform: 'claude',
        trace: raw.consoleTrace,
      }),
    );
  }

  const diagnostics = buildPlatformDiagnostics('claude', endpoints);
  if (!suggestion && diagnostics.splitRoutingNote) {
    suggestion = '请核对 claude.ai、api.anthropic.com 与控制台域名的出口分流规则，确保同平台子域名走同一地区出口。';
  } else if (!suggestion && diagnostics.latencyGapNote) {
    suggestion = '网页端正常但 API 链路较慢，建议排查 api.anthropic.com 对应路由或直连延迟。';
  }

  const displayLabel = resolvePlatformDisplayLabel({
    status,
    evidenceBasis,
    apiProbeStatus,
    riskTone,
    isBackboneOnly: isBackboneTransitOnly(effectiveRiskContext.ipReport),
  });

  return {
    platform: 'claude',
    name: 'Claude',
    status,
    label: PLATFORM_STATUS_LABELS[status],
    displayLabel,
    disclaimer: PLATFORM_DISCLAIMER,
    targetIp,
    evidenceBasis,
    usesDifferentEgress,
    egressReputationVerified,
    riskTone,
    seenIp: primarySeenIp,
    seenCountry,
    inSupportedList,
    snapshotDate: AI_REGION_SNAPSHOT_DATE,
    apiProbeStatus,
    apiHttpStatus: raw.apiHttpStatus,
    apiDetail,
    endpoints,
    diagnostics,
    reasons,
    evidence,
    suggestion,
    source: `Claude 多域名实测（claude.ai / api.anthropic.com / platform.claude.com / console.anthropic.com，参考地区快照 ${AI_REGION_SNAPSHOT_DATE}）`,
    latencyMs: raw.latencyMs,
  };
}

export function evaluateChatGptVerdict(
  raw: ChatGptRawProbe,
  riskContext: RiskOverlayContext = {},
): PlatformVerdict {
  const primarySeenIp = raw.traceIp ?? raw.apiTrace?.ip ?? null;
  const {
    targetIp,
    usesDifferentEgress,
    egressReputationVerified,
    effectiveRiskContext,
  } = resolveCrossEgressMeta(primarySeenIp, riskContext);

  const seenCountry =
    normalizeCountryCode(raw.traceCountry) ??
    normalizeCountryCode(raw.apiTrace?.country) ??
    normalizeCountryCode(effectiveRiskContext.ipReport?.geo.primary.countryCode);
  const inSupportedList = isCountrySupportedForPlatform('chatgpt', seenCountry);

  const bodyExplicitlyRestricted =
    raw.unsupportedCountryFlag ||
    Boolean(raw.apiBodySnippet && REGION_RESTRICTION_BODY_RE.test(raw.apiBodySnippet));
  const apiGenericForbidden = raw.apiHttpStatus === 403 && !bodyExplicitlyRestricted;
  const apiRegionRestricted =
    bodyExplicitlyRestricted || (raw.apiHttpStatus === 403 && inSupportedList === false);
  const apiPassed = raw.apiHttpStatus === 200 && !bodyExplicitlyRestricted;

  let apiProbeStatus: NonNullable<PlatformVerdict['apiProbeStatus']> = 'unverified';
  if (apiPassed) apiProbeStatus = 'pass';
  else if (apiRegionRestricted) apiProbeStatus = 'restricted';
  else if (apiGenericForbidden) apiProbeStatus = 'blocked';
  else if (raw.apiError) apiProbeStatus = 'error';

  const evidenceBasis: PlatformEvidenceBasis =
    apiPassed || apiRegionRestricted || apiGenericForbidden
      ? 'live-api'
      : raw.traceReachable || Boolean(raw.apiTrace?.reachable)
        ? 'trace-only'
        : 'ip-inferred';

  const classified = classifyNetworkAndEnvRiskReasons(effectiveRiskContext);
  const reasons: string[] = [];
  let status: PlatformStatus;
  let riskTone: PlatformRiskTone;
  let apiDetail: string;
  let evidence: string;
  let suggestion: string | null = null;

  const diffEgressNote =
    usesDifferentEgress && !egressReputationVerified
      ? `（注意：chatgpt.com 走了独立出口 ${primarySeenIp}，与本站出口不同，该出口信誉暂未核实）`
      : usesDifferentEgress && egressReputationVerified
        ? `（chatgpt.com 走了独立出口 ${primarySeenIp}，以下信誉按该独立出口核实）`
        : '';

  if (inSupportedList === false || apiRegionRestricted) {
    status = 'unsupported';
    riskTone = 'region-restricted';
    apiDetail = apiRegionRestricted ? '地区检查接口返回受限' : '地区位于已知受限列表';
    if (seenCountry && inSupportedList === false) {
      reasons.push(
        `chatgpt.com 回显地区为${countryCodeToZh(seenCountry)}（${seenCountry}），位于已知受限地区列表内（快照 ${AI_REGION_SNAPSHOT_DATE}）`,
      );
    }
    if (apiRegionRestricted) {
      reasons.push('OpenAI 地区检查接口（cookie_requirements）返回地区不支持信号');
    }
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '当前出口地区命中 OpenAI 地区限制，可核对 chatgpt.com 实际回显的出口归属。';
  } else if (apiPassed) {
    apiDetail = '地区检查接口有响应';
    if (classified.elevated.length > 0) {
      status = 'risky';
      riskTone = 'elevated-risk';
      reasons.push(
        `OpenAI 地区检查接口正常放行，但检测到高危风险信号：${classified.elevated.join('；')}`,
      );
      if (classified.datacenterOnly.length > 0) {
        reasons.push(classified.datacenterOnly.join('；'));
      }
      evidence = `OpenAI 地区检查接口（api.openai.com/compliance/cookie_requirements）返回 HTTP 200 且无 unsupported_country 标志，chatgpt.com 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? `${countryCodeToZh(seenCountry)}，不在已知受限列表内，参考快照 ${AI_REGION_SNAPSHOT_DATE}` : '地区未知'}）；但存在高危信号：${classified.all.join('，')}。本次仅测浏览器端网络层。${diffEgressNote}`;
      suggestion = '建议先核对置顶的高优先异常项，或评估更换未命中黑名单的出口。';
    } else if (classified.datacenterOnly.length > 0) {
      status = 'risky';
      riskTone = 'datacenter-only';
      const isBackboneOnly =
        effectiveRiskContext.ipReport?.ipTypeReasonCode === 'backbone_transit' &&
        effectiveRiskContext.ipReport?.ipType !== 'datacenter' &&
        !effectiveRiskContext.ipReport?.flags.isDatacenter;
      reasons.push(
        `${isBackboneOnly ? '地区可访问 · 仅骨干网属性' : '地区可访问 · 仅机房属性'}（${classified.datacenterOnly.join('；')}，本次核验未命中黑名单或严重泄露）`,
      );
      evidence = `OpenAI 地区检查接口返回 HTTP 200 且未触发地区受限，chatgpt.com 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? `${countryCodeToZh(seenCountry)}，不在已知受限列表内，参考快照 ${AI_REGION_SNAPSHOT_DATE}` : '地区未知'}）；该出口未命中黑名单与严重网络泄露，${isBackboneOnly ? '出口属于骨干转接网络，仅凭网络角色无法判断平台是否会要求验证' : '属于数据中心/机房段，较家宽更易触发人机验证'}。本次仅测浏览器端网络层。${diffEgressNote}`;
      suggestion = null;
    } else {
      status = 'accessible';
      riskTone = 'clean';
      reasons.push(
        `OpenAI 地区检查接口有正常响应，${seenCountry ? `${countryCodeToZh(seenCountry)}不在已知受限地区列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}）` : '未触发地区限制'}${usesDifferentEgress && !egressReputationVerified ? '；独立出口信誉暂未核实' : ''}`,
      );
      evidence = `api.openai.com/compliance/cookie_requirements 返回 HTTP 200（cookie_consent_required=${String(raw.cookieConsentRequired)}），chatgpt.com 回显出口 ${primarySeenIp ?? '未读到'}（${seenCountry ? countryCodeToZh(seenCountry) : '地区未知'}）。本次仅测浏览器端网络层。${diffEgressNote}`;
      suggestion = null;
    }
  } else if (apiGenericForbidden) {
    status = 'unavailable';
    riskTone = 'unknown';
    apiDetail = '接口返回拦截响应（原因未明）';
    reasons.push(
      `api.openai.com 返回 HTTP 403，但未包含明确的地区受限说明${seenCountry ? `且回显地区（${countryCodeToZh(seenCountry)}）不在已知受限列表内` : ''}，按严谨口径记为「测不到」`,
    );
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '可稍后点击「重新检测」复核接口响应。';
  } else {
    status = 'unavailable';
    riskTone = 'unknown';
    apiDetail = '接口未返回可读响应';
    reasons.push(
      raw.apiError
        ? `OpenAI 地区检查接口探测失败或超时（${raw.apiError}），按严谨口径记为「测不到」`
        : '未能获取 ChatGPT 关键信号',
    );
    evidence = `${reasons.join('；')}。${diffEgressNote}`;
    suggestion = '请稍后重试；若持续超时，说明当前网络到 api.openai.com 不稳定或未连通。';
  }

  // 构建 ChatGPT 多域名排障矩阵（网页 / API / 开发者控制台）
  const webEndpoint = buildTraceEndpointProbe({
    id: 'chatgpt-web',
    role: '网页端',
    host: 'chatgpt.com',
    platform: 'chatgpt',
    trace: {
      reachable: raw.traceReachable,
      ip: raw.traceIp,
      country: raw.traceCountry,
      colo: raw.traceColo ?? null,
      httpStatus: raw.traceReachable ? 200 : null,
      latencyMs: raw.traceLatencyMs ?? (raw.traceReachable ? raw.latencyMs : null),
      error: raw.traceReachable ? null : '未读到回显',
    },
  });

  const apiCountry = normalizeCountryCode(raw.apiTrace?.country ?? null);
  const apiCountrySupported = isCountrySupportedForPlatform('chatgpt', apiCountry);
  const apiLatencyMs =
    raw.apiLatencyMs !== undefined
      ? raw.apiLatencyMs
      : raw.apiHttpStatus !== null
        ? raw.latencyMs
        : raw.apiTrace?.latencyMs ?? null;
  let apiEpStatus: PlatformEndpointStatus;
  let apiEpDetail: string;
  if (apiRegionRestricted || apiCountrySupported === false) {
    apiEpStatus = 'restricted';
    apiEpDetail =
      apiCountrySupported === false && apiCountry
        ? `HTTP ${raw.apiHttpStatus ?? 403} · 出口落入受限地区（${countryCodeToZh(apiCountry)}）`
        : `HTTP ${raw.apiHttpStatus ?? 403} · 地区受限`;
  } else if (apiGenericForbidden) {
    apiEpStatus = 'blocked';
    apiEpDetail = 'HTTP 403 · 拦截原因未明';
  } else if (apiPassed) {
    const isSlow = apiLatencyMs !== null && apiLatencyMs >= SLOW_ENDPOINT_THRESHOLD_MS;
    apiEpStatus = isSlow ? 'slow' : 'ok';
    apiEpDetail = `HTTP 200 · 合规接口放行${isSlow ? '（响应偏慢）' : ''}`;
  } else {
    apiEpStatus = 'error';
    apiEpDetail = raw.apiTrace?.reachable
      ? '边缘回显可达，合规接口未返回可读响应'
      : raw.apiError
        ? `接口未连通（${raw.apiError}）`
        : '接口超时或未返回可读响应';
  }

  const apiEndpoint: PlatformEndpointProbe = {
    id: 'chatgpt-api',
    role: 'API 接口',
    host: 'api.openai.com',
    reachable: apiPassed || apiRegionRestricted || apiGenericForbidden || Boolean(raw.apiTrace?.reachable),
    ip: raw.apiTrace?.ip ?? null,
    country: apiCountry,
    colo: raw.apiTrace?.colo ?? null,
    httpStatus: raw.apiHttpStatus,
    latencyMs: apiLatencyMs,
    status: apiEpStatus,
    detail: apiEpDetail,
  };

  const endpoints: PlatformEndpointProbe[] = [webEndpoint, apiEndpoint];
  if (raw.platformTrace) {
    endpoints.push(
      buildTraceEndpointProbe({
        id: 'chatgpt-platform',
        role: '开发者控制台',
        host: 'platform.openai.com',
        platform: 'chatgpt',
        trace: raw.platformTrace,
      }),
    );
  }

  const diagnostics = buildPlatformDiagnostics('chatgpt', endpoints);
  if (!suggestion && diagnostics.splitRoutingNote) {
    suggestion = '请核对 chatgpt.com、api.openai.com 与 platform.openai.com 的出口分流规则，避免跨区登录异常。';
  } else if (!suggestion && diagnostics.latencyGapNote) {
    suggestion = '网页端正常但 api.openai.com 链路偏慢，建议排查对应 API 路由延迟。';
  }

  const displayLabel = resolvePlatformDisplayLabel({
    status,
    evidenceBasis,
    apiProbeStatus,
    riskTone,
    isBackboneOnly: isBackboneTransitOnly(effectiveRiskContext.ipReport),
  });

  return {
    platform: 'chatgpt',
    name: 'ChatGPT',
    status,
    label: PLATFORM_STATUS_LABELS[status],
    displayLabel,
    disclaimer: PLATFORM_DISCLAIMER,
    targetIp,
    evidenceBasis,
    usesDifferentEgress,
    egressReputationVerified,
    riskTone,
    seenIp: primarySeenIp,
    seenCountry,
    inSupportedList,
    snapshotDate: AI_REGION_SNAPSHOT_DATE,
    apiProbeStatus,
    apiHttpStatus: raw.apiHttpStatus,
    apiDetail,
    endpoints,
    diagnostics,
    reasons,
    evidence,
    suggestion,
    source: `OpenAI 多域名实测（chatgpt.com / api.openai.com / platform.openai.com，参考地区快照 ${AI_REGION_SNAPSHOT_DATE}）`,
    latencyMs: raw.latencyMs,
  };
}

export function evaluateGeminiVerdict(
  raw: GeminiRawProbe,
  riskContext: RiskOverlayContext = {},
): PlatformVerdict {
  const {
    targetIp,
    usesDifferentEgress,
    egressReputationVerified,
    effectiveRiskContext,
  } = resolveCrossEgressMeta(raw.seenIp, riskContext);

  const seenCountry =
    normalizeCountryCode(raw.seenCountry) ??
    normalizeCountryCode(effectiveRiskContext.ipReport?.geo.primary.countryCode);
  const listSupport = getGeminiListSupport(seenCountry);

  // 严格核对 Gemini 400：只有包含 API_KEY_INVALID（或 200）才确认到达接口并地区放行
  const apiRestricted = raw.locationUnsupportedSeen;
  const apiPassed = raw.apiKeyInvalidSeen || raw.apiHttpStatus === 200;
  // 主站参照地区位于 Gemini API 受限名单但实测 API 返回放行响应 -> 推断 API 独立按域名分流
  const inferredGeminiSplit = Boolean(apiPassed && listSupport.apiSupported === false);
  const apiSupported = apiPassed ? true : apiRestricted ? false : listSupport.apiSupported;
  const appSupported = listSupport.appSupported;
  const inSupportedList = apiSupported;
  const effectiveUsesDifferentEgress = usesDifferentEgress || inferredGeminiSplit;
  const effectiveEgressVerified = inferredGeminiSplit ? false : egressReputationVerified;
  const effectiveTargetIp = inferredGeminiSplit ? null : targetIp;
  const riskContextForGemini = inferredGeminiSplit
    ? { ...effectiveRiskContext, ipReport: null }
    : effectiveRiskContext;

  let apiProbeStatus: NonNullable<PlatformVerdict['apiProbeStatus']> = 'unverified';
  if (apiPassed) apiProbeStatus = 'pass';
  else if (apiRestricted) apiProbeStatus = 'restricted';
  else if (raw.apiHttpStatus === 403 || raw.apiHttpStatus === 400) apiProbeStatus = 'blocked';
  else if (raw.apiError) apiProbeStatus = 'error';

  const evidenceBasis: PlatformEvidenceBasis =
    apiPassed || apiRestricted || raw.apiHttpStatus !== null ? 'live-api' : 'ip-inferred';

  const classified = classifyNetworkAndEnvRiskReasons(riskContextForGemini);
  const reasons: string[] = [];
  let status: PlatformStatus;
  let riskTone: PlatformRiskTone;
  let apiDetail: string;
  let evidence: string;
  let suggestion: string | null = null;

  const appApiNote =
    '注：Gemini 网页/App 与 Gemini API 的地区政策并非同一份名单，且网页端还会结合 Google 账号归属地（本站看不到你的账号地区）。';

  if (apiRestricted || (!apiPassed && apiSupported === false && appSupported === false)) {
    status = 'unsupported';
    riskTone = 'region-restricted';
    apiDetail = apiRestricted ? '接口返回地区受限响应' : '地区位于已知受限列表';
    if (seenCountry && listSupport.apiSupported === false) {
      reasons.push(
        `参考出口地区${countryCodeToZh(seenCountry)}（${seenCountry}）位于 Gemini 已知受限地区列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}）`,
      );
    } else if (seenCountry && apiRestricted && listSupport.apiSupported === true) {
      reasons.push(
        `参考出口地区${countryCodeToZh(seenCountry)}（${seenCountry}）未列在已知受限列表内，但接口实测返回地区受限`,
      );
    }
    if (apiRestricted) {
      reasons.push('generativelanguage.googleapis.com 返回 User location is not supported');
    }
    evidence = `${reasons.join('；')}。${appApiNote}`;
    suggestion = '确认出口归属地区符合 Gemini 对应产品（网页/App 或 API）的地区政策，并留意 Google 账号归属地。';
  } else if (apiPassed) {
    apiDetail = '接口已响应（测试密钥按预期被拒）';
    if (inferredGeminiSplit) {
      status = 'risky';
      riskTone = 'elevated-risk';
      reasons.push(
        `Gemini API 接口实测返回放行响应（API_KEY_INVALID），但本站参照地区${seenCountry ? `${countryCodeToZh(seenCountry)}（${seenCountry}）` : ''}位于受限列表，推断开发者 API 使用了独立分流（网页/App 仍可能受限）`,
      );
      if (classified.elevated.length > 0) {
        reasons.push(classified.elevated.join('；'));
      }
      evidence = `generativelanguage.googleapis.com 实测返回 HTTP ${raw.apiHttpStatus}（API_KEY_INVALID，API 放行）；但参照出口地区${seenCountry ? `${countryCodeToZh(seenCountry)}（${seenCountry}）` : ''}不在支持列表内，网页端或 App 仍可能受阻。${appApiNote}`;
      suggestion = '核对浏览器访问 gemini.google.com 与 generativelanguage.googleapis.com 是否均路由到支持地区，并留意 Google 账号归属地。';
    } else if (classified.elevated.length > 0) {
      status = 'risky';
      riskTone = 'elevated-risk';
      reasons.push(
        `Gemini API 接口已响应且未按地区拦截，但检测到高危风险信号：${classified.elevated.join('；')}`,
      );
      if (classified.datacenterOnly.length > 0) {
        reasons.push(classified.datacenterOnly.join('；'));
      }
      evidence = `generativelanguage.googleapis.com 实测返回 HTTP ${raw.apiHttpStatus}（API_KEY_INVALID，表明接口已响应且未按地区拦截）；但存在高危信号：${classified.all.join('，')}。${appApiNote}`;
      suggestion = '建议先核对置顶的高优先异常项，同时留意 Google 账号自身归属地区。';
    } else if (classified.datacenterOnly.length > 0) {
      status = 'risky';
      riskTone = 'datacenter-only';
      const isBackboneOnly =
        riskContextForGemini.ipReport?.ipTypeReasonCode === 'backbone_transit' &&
        riskContextForGemini.ipReport?.ipType !== 'datacenter' &&
        !riskContextForGemini.ipReport?.flags.isDatacenter;
      reasons.push(
        `${isBackboneOnly ? '地区可访问 · 仅骨干网属性' : '地区可访问 · 仅机房属性'}（${classified.datacenterOnly.join('；')}，本次核验未命中黑名单或严重泄露）`,
      );
      evidence = `generativelanguage.googleapis.com 实测返回 HTTP ${raw.apiHttpStatus}（API_KEY_INVALID，测试密钥按预期被拒，表明接口地区放行）；该出口未命中黑名单与严重网络泄露，${isBackboneOnly ? '出口属于骨干转接网络，仅凭网络角色无法判断平台是否会要求验证' : '属于数据中心/机房段，较家宽更易触发人机验证'}。${appApiNote}`;
      suggestion = null;
    } else {
      status = 'accessible';
      riskTone = 'clean';
      reasons.push(
        `Gemini API 接口已响应（测试密钥按预期被拒），参考地区${seenCountry ? `${countryCodeToZh(seenCountry)}不在已知受限列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}）` : '未触发地区限制'}`,
      );
      evidence = `generativelanguage.googleapis.com/v1beta/models?key=INVALID_TEST 返回 HTTP ${raw.apiHttpStatus}（API_KEY_INVALID，表明 API 网络层未按地区拦截）。${appApiNote}`;
      suggestion = null;
    }
  } else {
    status = 'unavailable';
    riskTone = 'unknown';
    apiDetail =
      raw.apiHttpStatus !== null
        ? '接口返回未识别响应（原因未明）'
        : '接口未返回可读响应';
    reasons.push(
      raw.apiError
        ? `generativelanguage.googleapis.com 探测失败或超时（${raw.apiError}），按严谨口径记为「测不到」`
        : `generativelanguage.googleapis.com 返回 HTTP ${raw.apiHttpStatus ?? '未知'} 且未含 API_KEY_INVALID 或地区受限说明，按严谨口径记为「测不到」`,
    );
    evidence = `${reasons.join('；')}。${appApiNote}`;
    suggestion = '请稍后重试，确认当前网络能否连通 generativelanguage.googleapis.com。';
  }

  let geminiEpStatus: PlatformEndpointStatus;
  let geminiEpDetail: string;
  if (apiRestricted) {
    geminiEpStatus = 'restricted';
    geminiEpDetail = `HTTP ${raw.apiHttpStatus ?? 400} · 地区受限（location not supported）`;
  } else if (apiPassed) {
    const isSlow = raw.latencyMs >= SLOW_ENDPOINT_THRESHOLD_MS;
    geminiEpStatus = isSlow ? 'slow' : 'ok';
    geminiEpDetail =
      raw.apiHttpStatus === 200
        ? `HTTP 200 · 接口放行${isSlow ? '（响应偏慢）' : ''}`
        : `HTTP ${raw.apiHttpStatus ?? 400} · API_KEY_INVALID（地区放行${isSlow ? '，响应偏慢' : ''}）`;
  } else if (raw.apiHttpStatus === 403 || raw.apiHttpStatus === 400) {
    geminiEpStatus = 'blocked';
    geminiEpDetail = `HTTP ${raw.apiHttpStatus} · 响应未识别`;
  } else {
    geminiEpStatus = 'error';
    geminiEpDetail = raw.apiError ? `接口未连通（${raw.apiError}）` : '接口超时或未返回可读响应';
  }

  // generativelanguage.googleapis.com 不提供客户端 IP 回显字段，严禁把本站/Cloudflare 参考地址写进端点实测 ip
  const endpoints: PlatformEndpointProbe[] = [
    {
      id: 'gemini-api',
      role: 'API 接口',
      host: 'generativelanguage.googleapis.com',
      reachable: apiPassed || apiRestricted || raw.apiHttpStatus !== null,
      ip: null,
      country: inferredGeminiSplit ? null : seenCountry,
      colo: null,
      httpStatus: raw.apiHttpStatus,
      latencyMs: raw.apiHttpStatus !== null || !raw.apiError ? raw.latencyMs : null,
      status: geminiEpStatus,
      detail: geminiEpDetail,
    },
  ];
  const diagnostics = buildPlatformDiagnostics('gemini', endpoints);

  const displayLabel = resolvePlatformDisplayLabel({
    status,
    evidenceBasis,
    apiProbeStatus,
    riskTone,
    isBackboneOnly: isBackboneTransitOnly(riskContextForGemini.ipReport),
  });

  return {
    platform: 'gemini',
    name: 'Gemini',
    status,
    label: PLATFORM_STATUS_LABELS[status],
    displayLabel,
    disclaimer: PLATFORM_DISCLAIMER,
    targetIp: effectiveTargetIp,
    evidenceBasis,
    usesDifferentEgress: effectiveUsesDifferentEgress,
    egressReputationVerified: effectiveEgressVerified,
    riskTone,
    appSupported,
    apiSupported,
    // Gemini 接口本身无 IP 回显，seenIp 恒为 null，避免下游把参考地址误判为平台实测同出口
    seenIp: null,
    seenCountry: inferredGeminiSplit ? null : seenCountry,
    inSupportedList,
    snapshotDate: AI_REGION_SNAPSHOT_DATE,
    apiProbeStatus,
    apiHttpStatus: raw.apiHttpStatus,
    apiDetail,
    endpoints,
    diagnostics,
    reasons,
    evidence,
    suggestion,
    source: `Gemini API 接口实测 + 网页/App 与 API 双轨地区快照（${AI_REGION_SNAPSHOT_DATE}）`,
    latencyMs: raw.latencyMs,
  };
}

// ============================================================================
// 真实浏览器异步探测函数
// ============================================================================

export interface AiPlatformProbesOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  existingTraces?: {
    claude?: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    chatgpt?: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
    cloudflare?: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null;
  };
  riskContext?: RiskOverlayContext;
  onPlatformResult?: (platform: PlatformId, verdict: PlatformVerdict, raw: unknown) => void;
}

export interface AiPlatformProbeBundle {
  verdicts: Record<PlatformId, PlatformVerdict>;
  raw: {
    claude: ClaudeRawProbe;
    chatgpt: ChatGptRawProbe;
    gemini: GeminiRawProbe;
  };
}

async function fetchTraceEndpoint(
  url: string,
  existing: (CloudflareTraceData & { latencyMs: number; reachable: boolean }) | null | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<TraceEndpointRaw> {
  if (existing && (existing.ip || existing.loc)) {
    return {
      reachable: existing.reachable,
      ip: existing.ip,
      country: existing.loc,
      colo: existing.colo ?? null,
      httpStatus: existing.reachable ? 200 : null,
      latencyMs: existing.latencyMs,
      error: null,
    };
  }
  const startedAt = perfNow();
  try {
    const { response } = await fetchWithTimeout(
      url,
      { method: 'GET', timeoutMs, signal },
      fetchImpl,
    );
    const latencyMs = Math.max(0, Math.round(perfNow() - startedAt));
    if (!response.ok) {
      return {
        reachable: false,
        ip: null,
        country: null,
        colo: null,
        httpStatus: response.status,
        latencyMs,
        error: `HTTP ${response.status}`,
      };
    }
    const parsed = parseCloudflareTrace(await response.text());
    return {
      reachable: Boolean(parsed.ip || parsed.loc),
      ip: parsed.ip,
      country: parsed.loc,
      colo: parsed.colo,
      httpStatus: response.status,
      latencyMs,
      error: null,
    };
  } catch (err) {
    return {
      reachable: false,
      ip: null,
      country: null,
      colo: null,
      httpStatus: null,
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
      error: err instanceof Error ? err.message : '网络请求超时或失败',
    };
  }
}

export async function probeClaudeRaw(
  options: Pick<
    AiPlatformProbesOptions,
    'timeoutMs' | 'fetchImpl' | 'signal' | 'existingTraces'
  > = {},
): Promise<ClaudeRawProbe> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const [webTrace, apiTrace, apiRes, platformTrace, consoleTrace] = await Promise.all([
    fetchTraceEndpoint(
      'https://claude.ai/cdn-cgi/trace',
      options.existingTraces?.claude,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
    fetchTraceEndpoint(
      'https://api.anthropic.com/cdn-cgi/trace',
      null,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
    (async () => {
      const apiStartedAt = perfNow();
      try {
        const { response } = await fetchWithTimeout(
          'https://api.anthropic.com/v1/models',
          {
            method: 'GET',
            headers: {
              'anthropic-dangerous-direct-browser-access': 'true',
            },
            timeoutMs,
            signal: options.signal,
          },
          fetchImpl,
        );
        const text = await response.text().catch(() => '');
        return {
          status: response.status,
          body: text.slice(0, 300),
          error: null as string | null,
          latencyMs: Math.max(0, Math.round(perfNow() - apiStartedAt)),
        };
      } catch (err) {
        return {
          status: null as number | null,
          body: null as string | null,
          error: err instanceof Error ? err.message : '网络请求失败或无 CORS 头',
          latencyMs: Math.max(0, Math.round(perfNow() - apiStartedAt)),
        };
      }
    })(),
    fetchTraceEndpoint(
      'https://platform.claude.com/cdn-cgi/trace',
      null,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
    fetchTraceEndpoint(
      'https://console.anthropic.com/cdn-cgi/trace',
      null,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
  ]);

  return {
    traceIp: webTrace.ip,
    traceCountry: webTrace.country,
    traceColo: webTrace.colo,
    traceLatencyMs: webTrace.latencyMs,
    traceReachable: webTrace.reachable,
    apiHttpStatus: apiRes.status,
    apiBodySnippet: apiRes.body,
    apiError: apiRes.error,
    apiLatencyMs: apiRes.latencyMs,
    apiTrace,
    platformTrace,
    consoleTrace,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  };
}

export async function probeChatGptRaw(
  options: Pick<
    AiPlatformProbesOptions,
    'timeoutMs' | 'fetchImpl' | 'signal' | 'existingTraces'
  > = {},
): Promise<ChatGptRawProbe> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const [webTrace, apiTrace, apiRes, platformTrace] = await Promise.all([
    fetchTraceEndpoint(
      'https://chatgpt.com/cdn-cgi/trace',
      options.existingTraces?.chatgpt,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
    fetchTraceEndpoint(
      'https://api.openai.com/cdn-cgi/trace',
      null,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
    (async () => {
      const apiStartedAt = perfNow();
      try {
        const { response } = await fetchWithTimeout(
          'https://api.openai.com/compliance/cookie_requirements',
          { method: 'GET', timeoutMs, signal: options.signal },
          fetchImpl,
        );
        const text = await response.text().catch(() => '');
        let cookieConsentRequired: boolean | null = null;
        let unsupportedCountryFlag = /unsupported_country/i.test(text);
        try {
          const json = JSON.parse(text) as Record<string, unknown>;
          if (typeof json.cookie_consent_required === 'boolean') {
            cookieConsentRequired = json.cookie_consent_required;
          }
          if (
            json.error &&
            JSON.stringify(json.error).toLowerCase().includes('unsupported_country')
          ) {
            unsupportedCountryFlag = true;
          }
        } catch {
          // 非 JSON 响应继续按正则结果判断
        }
        return {
          status: response.status,
          cookieConsentRequired,
          unsupportedCountryFlag,
          body: text.slice(0, 300),
          error: null as string | null,
          latencyMs: Math.max(0, Math.round(perfNow() - apiStartedAt)),
        };
      } catch (err) {
        return {
          status: null as number | null,
          cookieConsentRequired: null,
          unsupportedCountryFlag: false,
          body: null as string | null,
          error: err instanceof Error ? err.message : '网络请求超时或失败',
          latencyMs: Math.max(0, Math.round(perfNow() - apiStartedAt)),
        };
      }
    })(),
    fetchTraceEndpoint(
      'https://platform.openai.com/cdn-cgi/trace',
      null,
      timeoutMs,
      fetchImpl,
      options.signal,
    ),
  ]);

  return {
    traceIp: webTrace.ip,
    traceCountry: webTrace.country,
    traceColo: webTrace.colo,
    traceLatencyMs: webTrace.latencyMs,
    traceReachable: webTrace.reachable,
    apiHttpStatus: apiRes.status,
    cookieConsentRequired: apiRes.cookieConsentRequired,
    unsupportedCountryFlag: apiRes.unsupportedCountryFlag,
    apiBodySnippet: apiRes.body,
    apiError: apiRes.error,
    apiLatencyMs: apiRes.latencyMs,
    apiTrace,
    platformTrace,
    latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
  };
}

export async function probeGeminiRaw(
  options: Pick<
    AiPlatformProbesOptions,
    'timeoutMs' | 'fetchImpl' | 'signal' | 'existingTraces'
  > & {
    fallbackIp?: string | null;
    fallbackCountry?: string | null;
  } = {},
): Promise<GeminiRawProbe> {
  const startedAt = perfNow();
  const timeoutMs = options.timeoutMs ?? 4500;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const seenIp = options.existingTraces?.cloudflare?.ip ?? options.fallbackIp ?? null;
  const seenCountry = options.existingTraces?.cloudflare?.loc ?? options.fallbackCountry ?? null;

  try {
    const { response } = await fetchWithTimeout(
      'https://generativelanguage.googleapis.com/v1beta/models?key=INVALID_TEST',
      { method: 'GET', timeoutMs, signal: options.signal },
      fetchImpl,
    );
    const text = await response.text().catch(() => '');
    const apiKeyInvalidSeen = /API_KEY_INVALID/i.test(text);
    const locationUnsupportedSeen =
      /User location is not supported|location is not supported/i.test(text);

    return {
      seenIp,
      seenCountry,
      apiHttpStatus: response.status,
      apiKeyInvalidSeen,
      locationUnsupportedSeen,
      apiBodySnippet: text.slice(0, 300),
      apiError: null,
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    };
  } catch (err) {
    return {
      seenIp,
      seenCountry,
      apiHttpStatus: null,
      apiKeyInvalidSeen: false,
      locationUnsupportedSeen: false,
      apiBodySnippet: null,
      apiError: err instanceof Error ? err.message : '网络请求超时或失败',
      latencyMs: Math.max(0, Math.round(perfNow() - startedAt)),
    };
  }
}

/**
 * 并发探测三大 AI 平台，并在各自完成时通过回调流式通知 UI
 */
export async function runAiPlatformProbes(
  options: AiPlatformProbesOptions = {},
): Promise<AiPlatformProbeBundle> {
  const riskContext = options.riskContext ?? {};

  const claudePromise = probeClaudeRaw(options).then((raw) => {
    const verdict = evaluateClaudeVerdict(raw, riskContext);
    options.onPlatformResult?.('claude', verdict, raw);
    return { raw, verdict };
  });

  const chatgptPromise = probeChatGptRaw(options).then((raw) => {
    const verdict = evaluateChatGptVerdict(raw, riskContext);
    options.onPlatformResult?.('chatgpt', verdict, raw);
    return { raw, verdict };
  });

  const geminiPromise = probeGeminiRaw({
    ...options,
    fallbackIp: riskContext.ipReport?.ip ?? null,
    fallbackCountry: riskContext.ipReport?.geo.primary.countryCode ?? null,
  }).then((raw) => {
    const verdict = evaluateGeminiVerdict(raw, riskContext);
    options.onPlatformResult?.('gemini', verdict, raw);
    return { raw, verdict };
  });

  const [claude, chatgpt, gemini] = await Promise.all([
    claudePromise,
    chatgptPromise,
    geminiPromise,
  ]);

  return {
    verdicts: {
      claude: claude.verdict,
      chatgpt: chatgpt.verdict,
      gemini: gemini.verdict,
    },
    raw: {
      claude: claude.raw,
      chatgpt: chatgpt.raw,
      gemini: gemini.raw,
    },
  };
}

/**
 * 指定 IP（lookup）模式下的静态平台评估（纯函数兼容保留；现行页面与编排器已对第三方 IP 禁用 AI 检测，AI 检测仅限本机出口实测）
 */
export function evaluatePlatformsForLookupIp(
  ipReport: IpReport,
): Record<PlatformId, PlatformVerdict> {
  const cc = normalizeCountryCode(ipReport.geo.primary.countryCode);
  const classified = classifyNetworkAndEnvRiskReasons({ ipReport });
  const geminiLists = getGeminiListSupport(cc);

  const buildOne = (platform: PlatformId, name: PlatformVerdict['name']): PlatformVerdict => {
    const inSupportedList = isCountrySupportedForPlatform(platform, cc);
    let status: PlatformStatus;
    let riskTone: PlatformRiskTone;
    const reasons: string[] = [];

    if (!cc || inSupportedList === null) {
      status = 'unavailable';
      riskTone = 'unknown';
      reasons.push('无法确认该指定 IP 的归属国家，无法对照地区快照');
    } else if (inSupportedList === false) {
      status = 'unsupported';
      riskTone = 'region-restricted';
      reasons.push(
        `该 IP 归属${countryCodeToZh(cc)}（${cc}），位于 ${name} 已知受限地区列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}）`,
      );
    } else if (classified.elevated.length > 0) {
      status = 'risky';
      riskTone = 'elevated-risk';
      reasons.push(
        `${countryCodeToZh(cc)}不在已知受限列表内，但命中高危信号：${classified.elevated.join('；')}`,
      );
      if (classified.datacenterOnly.length > 0) {
        reasons.push(classified.datacenterOnly.join('；'));
      }
    } else if (classified.datacenterOnly.length > 0) {
      status = 'risky';
      riskTone = 'datacenter-only';
      const isBackboneOnly =
        ipReport.ipTypeReasonCode === 'backbone_transit' &&
        ipReport.ipType !== 'datacenter' &&
        !ipReport.flags.isDatacenter;
      reasons.push(
        `${countryCodeToZh(cc)}不在已知受限列表内 · ${isBackboneOnly ? '仅骨干网属性' : '仅机房属性'}（${classified.datacenterOnly.join('；')}，本次核验未命中黑名单）`,
      );
    } else {
      status = 'accessible';
      riskTone = 'clean';
      reasons.push(
        `该 IP 归属${countryCodeToZh(cc)}（${cc}），不在 ${name} 已知受限地区列表内（参考快照 ${AI_REGION_SNAPSHOT_DATE}），本次核验未见风险信号`,
      );
    }

    const extraGeminiNote =
      platform === 'gemini'
        ? '；注：Gemini 网页/App 与 API 地区政策存在差异，且网页端另看 Google 账号归属地（本站看不到）'
        : '';

    const displayLabel = resolvePlatformDisplayLabel({
      status,
      evidenceBasis: 'ip-inferred',
      apiProbeStatus: 'unverified',
      riskTone,
      isBackboneOnly: isBackboneTransitOnly(ipReport),
    });

    return {
      platform,
      name,
      status,
      label: PLATFORM_STATUS_LABELS[status],
      displayLabel,
      disclaimer: PLATFORM_DISCLAIMER,
      targetIp: ipReport.ip,
      evidenceBasis: 'ip-inferred',
      usesDifferentEgress: false,
      egressReputationVerified: true,
      riskTone,
      ...(platform === 'gemini'
        ? {
            appSupported: geminiLists.appSupported,
            apiSupported: geminiLists.apiSupported,
          }
        : {}),
      seenIp: ipReport.ip,
      seenCountry: cc,
      inSupportedList,
      snapshotDate: AI_REGION_SNAPSHOT_DATE,
      apiProbeStatus: 'unverified',
      apiHttpStatus: null,
      apiDetail: '按归属地推断（未从此地址直连）',
      reasons,
      evidence: `${reasons.join('；')}${extraGeminiNote}。`,
      suggestion:
        riskTone === 'elevated-risk'
          ? '该地址命中公开风险记录，用于风控敏感场景前建议复核扣分明细。'
          : null,
      source: `地区快照（${AI_REGION_SNAPSHOT_DATE}）+ 指定 IP 离线/在线信誉`,
      latencyMs: 0,
    };
  };

  return {
    claude: buildOne('claude', 'Claude'),
    chatgpt: buildOne('chatgpt', 'ChatGPT'),
    gemini: buildOne('gemini', 'Gemini'),
  };
}
