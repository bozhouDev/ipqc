/**
 * ipqc.cc 全局共享类型契约
 * 供后端离线引擎、打分算法、API 路由、浏览器探针引擎、前端 UI 与评测脚本共同使用。
 */

// ============================================================================
// 基础枚举与分档
// ============================================================================

export type IpVersion = 4 | 6;

export type SignalSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';

/**
 * 纯净度 6 档 + 证据不足（对应风控值 riskScore = 100 - purityScore）：
 * - 90–100 (风控 0–10):   extremely_clean（极度纯净 · 极低风险）
 * - 80–89  (风控 11–20):  clean（纯净 · 低风险）
 * - 65–79  (风控 21–35):  moderate（中性 · 轻度风控）
 * - 50–64  (风控 36–50):  mild_risk（偏杂 · 中度风控）
 * - 30–49  (风控 51–70):  risky（风险偏高 · 高风险）
 * - 0–29   (风控 71–100): high_risk（极高风险 · 极高风险）
 * - null   (风控 null):   insufficient（证据不足 · 暂不评估）
 */
export type ScoreGrade =
  | 'extremely_clean'
  | 'clean'
  | 'moderate'
  | 'mild_risk'
  | 'risky'
  | 'high_risk'
  | 'insufficient';

export type ScoreGradeLabel =
  | '极度纯净'
  | '纯净'
  | '中性'
  | '偏杂'
  | '风险偏高'
  | '极高风险'
  | '证据不足';

/** 兼容历史缓存与旧版测试夹具中的五档旧标签（现行 6 档引擎仅输出 ScoreGradeLabel） */
export type LegacyScoreGradeLabel = '一般' | '有风险' | '高风险';

export type IpType =
  | 'residential'
  | 'isp_unverified'
  | 'mobile'
  | 'datacenter'
  | 'business'
  | 'education'
  | 'government'
  | 'unknown';

export type IpTypeLabel =
  | '住宅家宽'
  | '运营商网络 · 未确认家宽'
  | '运营商网络 · 疑似转租'
  | 'ISP 代理段'
  | '移动蜂窝'
  | '数据中心/机房'
  | '商业宽带'
  | '骨干网'
  | '教育机构'
  | '政府机构'
  | '未知类型';

export type PtrStatus = 'found' | 'nxdomain' | 'error' | 'not_queried';

export interface PtrKeywordHits {
  hosting: string[];
  staticBusiness: string[];
  access: string[];
}

export interface PtrInfo {
  status: PtrStatus;
  hostname: string | null;
  forwardConfirmed: boolean;
  ownershipVerified: boolean;
  queriedAt?: string;
  source?: string;
  template?: string | null;
  keywordHits?: PtrKeywordHits;
}

export interface NeighborPtrSummary {
  applicable: boolean;
  sampled: number;
  found: number;
  sameTemplate: number;
  template: string | null;
  cidr24?: string | null;
  cached?: boolean;
  reason?: string | null;
}

export interface AsnScaleInfo {
  ipv4Announced: number | null;
  allocatedDate: string | null;
  isTier1: boolean;
  source?: string;
}

export type DnsblQueryStatus =
  | 'listed'
  | 'clean'
  | 'refused'
  | 'error'
  | 'unsupported';

export type DnsblCategory =
  | 'mail_policy'
  | 'attack'
  | 'proxy_abuse'
  | 'tor_exit'
  | 'policy_info';

export interface DnsblZoneResult {
  zoneId: string;
  name: string;
  category: DnsblCategory;
  status: DnsblQueryStatus;
  codes?: string[];
  code?: string;
  meaning?: string;
}

export interface DnsblSummaryStats {
  applicable: number;
  succeeded: number;
  listed: number;
  failed: number;
}

export interface BgpAdjacencyNeighbor {
  asn: number;
  name: string;
  observedPaths: number;
  tier1: boolean;
}

export interface BgpAdjacencySecondHop {
  asn: number;
  via: number;
}

export interface BgpAdjacencyInfo {
  scope: 'prefix' | 'origin_asn';
  neighbors: BgpAdjacencyNeighbor[];
  secondHop: BgpAdjacencySecondHop[];
  collectors: string[];
  snapshotDate: string;
}

export type IpTypeReasonCode =
  | 'apple_private_relay'
  | 'backbone_transit'
  | 'known_mobile'
  | 'known_datacenter'
  | 'known_residential_whitelist'
  | 'isp_access_provider'
  | 'ptr_verified_residential'
  | 'isp_unverified'
  | 'asn_drop_unverified'
  | 'curated_leasing_entity'
  | 'curated_isp_proxy_asn'
  | 'ipverse_category'
  | 'asn_keyword'
  | 'unknown';

export type NativeStatus = 'native' | 'broadcast' | 'unknown';

/** 运营商子段外租与原生归属正交判定状态 */
export type SubleaseStatus =
  | 'native_isp'
  | 'subleased_hosting'
  | 'subleased_org'
  | 'single_org'
  | 'unknown';

/** 子段外租与登记机构核验信息 */
export interface SubleaseInfo {
  status: SubleaseStatus;
  label: string;
  asnOrg: string | null;
  registrantOrg: string | null;
  evidence: string;
}

/** 调用类别：用于外部情报额度优先级控制（本机自查 > 指定 IP 查询 > 工具接口） */
export type InspectCallClass = 'self_check' | 'ip_lookup' | 'tools_api';

/** 外部源不可用的细分原因（区分超时、熔断、额度耗尽、接口异常、未配置） */
export type ExternalSourceUnavailableReason =
  | 'timeout'
  | 'circuit_open'
  | 'quota_exhausted'
  | 'http_error'
  | 'invalid_response'
  | 'not_configured';

/** VPN 标注口径分类（区分外部标注、服务器入口、已验证出口） */
export type VpnLabelKind = 'external_labeled' | 'server_entry' | 'verified_exit';

/** 外部单一情报源投票明细 */
export interface ExternalSourceVote {
  id: string;
  label: string;
  status: 'hit' | 'clean' | 'skipped' | 'unavailable';
  flags: string[];
  scope: 'ip' | 'prefix' | 'asn';
  observedAt: string;
  /** 不可用时的细分原因（只有明确额度耗尽才标 quota_exhausted） */
  unavailableReason?: ExternalSourceUnavailableReason;
  /** 本条结果是否来自缓存 */
  cached?: boolean;
  /** 缓存写入或上游观测时间（供展示“用了缓存（某时间）”） */
  cachedAt?: string | null;
  /** 按策略跳过的原因（如 own_list_concluded / private_ip / shadow_mode） */
  skipReason?: string | null;
  /** 不参与计分但需在来源详情中保留的中性说明（如 VPN/机房泛标、未知 type 原文） */
  detail?: string | null;
  /** 带厂商名的 VPN 名称（如 TunnelBear） */
  vpnService?: string | null;
  /** VPN 标注语义类别 */
  vpnRole?: VpnLabelKind | null;
  /** 仅作提示、不计分的外部代理类型（如 SOCKS5 / HTTP / Compromised Server） */
  proxyHintType?: string | null;
  /** 外部源原始 type 字段（用于 WireGuard/OpenVPN/未知类型原文展示） */
  rawType?: string | null;
}

/** 外部多源交叉共识汇总 */
export interface ExternalConsensusInfo {
  checkedSources: number;
  succeededSources: number;
  proxyVotes: number;
  vpnVotes: number;
  torVotes?: number;
  hostingVotes: number;
  abuserVotes: number;
  skippedSources?: number;
  sources: ExternalSourceVote[];
}

/** avastel 1 天名单独立提示字段（不复用 5 天名单的 BOT_PROXY 标记，不计分） */
export interface Avastel1dHint {
  matched: boolean;
  source: 'avastel_1d';
  /** 按上游快照日期记录（YYYY-MM-DD），重复下载同一快照不续期 */
  lastObserved: string;
}

/** 外部源判为代理（SOCKS/HTTP/被控服务器等）的独立提示字段（首月不计分） */
export interface ExternalProxyHint {
  source: string;
  type: string;
  observedAt: string;
}

/** 匿名网络来源行状态（四种查询态 + 命中态） */
export type AnonymousSourceQueryState =
  | 'hit'
  | 'clean'
  | 'cached'
  | 'skipped'
  | 'unavailable';

/** 匿名网络按来源分行的统一展示模型（首页、AI 页、工具接口、导出卡、Markdown、CLI 共用） */
export interface AnonymousNetworkSourceRow {
  group: 'own_list' | 'external';
  groupLabel: '本站名单' | '外部来源';
  sourceId: string;
  sourceLabel: string;
  state: AnonymousSourceQueryState;
  summary: string;
  detail?: string | null;
  observedAt?: string | null;
  cachedAt?: string | null;
  unavailableReason?: ExternalSourceUnavailableReason;
  /** 是否为住宅/动态代理观测提示（展示最后观测时间及“住宅代理出口可能同时有正常家庭用户”） */
  isDynamicHint?: boolean;
  /** 是否计入纯净度/AI 评分 */
  scored: boolean;
}

export interface AnonymousNetworkSummary {
  /** 仅当所有已启用且适用来源均查完未命中时才为 'clean' */
  overallState: 'hit' | 'hint_only' | 'clean' | 'partial_unavailable';
  headline: string;
  rows: AnonymousNetworkSourceRow[];
  allApplicableCheckedClean: boolean;
}

/** ASN 人类/机器请求流量占比（如 Cloudflare Radar） */
export interface AsnTrafficInfo {
  humanRatio: number | null;
  botRatio: number | null;
  windowDays: number;
  source: string;
}

/** 近期观测到的对外开放端口与服务标签（中性辅助信号） */
export interface ExposedServicesInfo {
  ports: number[];
  tags: string[];
  cpes: string[];
  observedAt: string;
  source: string;
}

// ============================================================================
// 纯净度评分与分项明细
// ============================================================================

export interface ScoreBreakdownItem {
  id: string;
  label: string;
  /** 明确中文解释：为什么加扣分或设上限 */
  reason: string;
  /** 分数变化（扣分为负数，信息项为 0） */
  delta: number;
  /** 若该规则施加了纯净度上限（等价于风险硬下限），标出上限值 */
  cap?: number;
  /** 数据来源标识 */
  source: string;
  severity: SignalSeverity;
  category:
    | 'reputation'
    | 'type'
    | 'network'
    | 'neighbor'
    | 'anonymizer'
    | 'origin';
}

export interface ScoreAppliedCap {
  cap: number;
  reason: string;
  source: string;
}

export interface ScoreSummary {
  /** 0-100，证据不足时为 null */
  value: number | null;
  grade: ScoreGrade;
  label: ScoreGradeLabel | LegacyScoreGradeLabel;
  /** 风控值 0-100（越低越安全，等于 100 - value；证据不足或内网时为 null） */
  riskScore?: number | null;
  /** 对应 6 档风控定位：极低风险 / 低风险 / 轻度风控 / 中度风控 / 高风险 / 极高风险 / 暂不评估 */
  riskLabel?: string;
  /** 当前档位纯净度分数区间（如 '65–79'；证据不足时为 '—'） */
  rangeLabel?: string;
  /** 面向 C 端的大白话短结论：干净 / 中性 / 偏杂 / 风险偏高 / 极高风险 / 证据不足 */
  verdict: string;
  insufficientEvidence: boolean;
  /** 实际参与本次评估的独立信号/数据源数量 */
  evidenceCount: number;
  baseScore: number;
  /** 触发的最低纯净度上限（如 Tor 出口 <= 30） */
  appliedCap: ScoreAppliedCap | null;
  breakdown: ScoreBreakdownItem[];
  /** 当前公开评分模型版本号（与 /methodology 同源） */
  modelVersion?: string;
}

// ============================================================================
// IP 报告核心结构（GET /api/ip & GET /api/ip/[ip]）
// ============================================================================

export interface AsnInfo {
  asn: number | null;
  org: string | null;
  handle?: string | null;
  domain?: string | null;
  domainSource?: 'IPLocate';
  country?: string | null;
  /** 来自 ipverse/as-metadata 等（isp / hosting / business / education...） */
  category?: string | null;
  networkRole?: string | null;
  route?: string | null;
  source: string;
}

export interface GeoLocation {
  source: string;
  countryCode: string | null;
  countryName: string | null;
  region?: string | null;
  city?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  isp?: string | null;
}

export type GeoDiscrepancyLevel = 'none' | 'city' | 'country';

/** Read-only comparisons, excluded from geolocation votes and risk evidence. */
export interface GeoReference {
  source: 'MaxMind GeoLite2' | 'IPLocate';
  countryCode: string;
  region?: string | null;
  city?: string | null;
}

export interface GeoComparison {
  references?: GeoReference[];
  primary: GeoLocation;
  sources: GeoLocation[];
  /** 有效地理源数量（用于区分单源与多源一致） */
  sourceCount?: number;
  /** 返回了城市级字段的地理源数量 */
  citySourceCount?: number;
  /** 分歧粒度：none（无分歧或单源）/ city（仅同国不同城细粒度差异）/ country（跨国分歧） */
  discrepancyLevel?: GeoDiscrepancyLevel;
  hasDiscrepancy: boolean;
  discrepancyNote?: string | null;
}

export interface NativeCheck {
  status: NativeStatus;
  label: '疑似原生' | '广播 IP' | '无法判定';
  registeredCountry: string | null;
  locatedCountry: string | null;
  /** 必须明确注明“登记国与定位国一致不等于一定原生” */
  note: string;
  source: string;
}

export interface NeighborPollution {
  cidr24: string | null;
  /** 同 /24 内命中黑名单（ipsum/bitwire）的 IP 数 */
  flaggedCount: number;
  /** 同 /24 内高置信命中（ipsum >= 3）的 IP 数 */
  highConfidenceCount: number;
  /** flaggedCount / 254 (0..1) */
  ratio: number;
  level: 'clean' | 'low' | 'elevated' | 'heavy' | 'unknown';
  summary: string;
  source: string;
}

export interface RiskFlags {
  /** 已识别的共享基础设施，不按个人用户的单一物理位置解读。 */
  infrastructureKind?: 'public_dns' | 'anycast_cdn';
  isTor: boolean;
  isVpn: boolean;
  isProxy: boolean;
  isDatacenter: boolean;
  isMobile: boolean;
  isAbuser: boolean;
  isBot: boolean;
  isRelay: boolean;
  isBogon: boolean;
  /** stamparm/ipsum 命中黑名单来源数（0 = 未命中） */
  ipsumHits: number;
  /** 是否命中 bitwire-it/ipblocklist 高置信出站名单 */
  inBitwire: boolean;
  /** 是否命中 Spamhaus DROP 极恶意网段 */
  inSpamhausDrop?: boolean;
  /** 是否命中离线 Spamhaus DROP 极恶意网段（不含实时 ZEN 127.0.0.9 回填） */
  inSpamhausDropOffline?: boolean;
  /** 所属 ASN 是否命中 Spamhaus ASN-DROP */
  inAsnDrop?: boolean;
  /** 是否命中 Avastel 代理 Bot 名单 */
  isBotProxy?: boolean;
  /** 全部命中的实时 DNSBL 列表（含家宽豁免提示项） */
  dnsblHits?: string[];
  /** 实际参与扣分的非豁免实时 DNSBL 列表 */
  effectiveDnsblHits?: string[];
  /** 统一口径后的黑名单命中大类计数（覆盖 IPsum / Bitwire / Spamhaus / Avastel / 有效 DNSBL） */
  blacklistHitCount?: number;
  /** 统一口径后的中文黑名单摘要（与扣分账单完全同步） */
  blacklistSummary?: string;
  /** 来自在线源或自研 ASN 污染密度的滥用比例（0..1） */
  abuserScore?: number | null;
  abuserLevel?: string | null;
  cloudProvider?: string | null;
  vpnProvider?: string | null;
  /** VPN 厂商名来源（如 proxycheck / own_list / x4bnet） */
  vpnProviderSource?: string | null;
  /** 区分外部标注 VPN / 服务器入口 / 已验证出口 */
  vpnLabelKind?: VpnLabelKind | null;
  /** avastel 1 天名单独立提示（绝不复用 BOT_PROXY，不计分） */
  avastel1d?: Avastel1dHint | null;
  /** 外部源代理提示（SOCKS/HTTP/Compromised Server，首月只提示不计分） */
  proxyHint?: ExternalProxyHint | null;
  /** 直属登记主体命中已核验租赁名单（D3 ②，显示“运营商网络 · 疑似转租”，首月不额外扣分） */
  inCuratedLeasingEntity?: boolean;
  curatedLeasingEntityName?: string | null;
  /** 是否命中 Cloudflare WARP 消费级共享隧道出口 */
  isWarp?: boolean;
  /** 是否为宽带运营商子段外租（伪双 ISP / 异机构转租） */
  isSubleased?: boolean;
  /** 是否为真实家宽但命中住宅代理池信号 */
  isResidentialProxy?: boolean;
}

export interface SignalItem {
  id: string;
  name: string;
  status: 'clean' | 'notice' | 'risk' | 'critical' | 'unknown';
  value: string;
  /** 为什么这么判 */
  reason: string;
  /** 数据来源 */
  source: string;
  category: 'type' | 'origin' | 'reputation' | 'anonymizer' | 'neighbor' | 'geo';
  severity: SignalSeverity;
}

export interface IpDataFreshness {
  offlineBuiltAt: string | null;
  onlineFetchedAt: string | null;
  onlineSource: string | null;
  degraded: boolean;
  degradeReason?: string | null;
  /** 上游商业源最早观测时间（用于与引擎共享 ≤72 小时到期时间） */
  upstreamObservedAt?: string | null;
  /** 两层共享的绝对缓存过期时间（ISO 8601） */
  cacheExpiresAt?: string | null;
}

export interface IpReport {
  ip: string;
  version: IpVersion;
  isPrivate: boolean;
  queriedAt: string;
  cacheStatus: 'hit' | 'partial' | 'miss' | 'bypass';
  dataFreshness: IpDataFreshness;
  score: ScoreSummary;
  ipType: IpType;
  ipTypeLabel: IpTypeLabel;
  ipTypeReasonCode?: IpTypeReasonCode;
  ipTypeSource: string;
  ipTypeEvidence?: string;
  ptr?: PtrInfo;
  neighborPtr?: NeighborPtrSummary;
  asn: AsnInfo;
  asnScale?: AsnScaleInfo;
  geo: GeoComparison;
  nativeCheck: NativeCheck;
  neighbor: NeighborPollution;
  flags: RiskFlags;
  dnsblResults?: DnsblZoneResult[];
  dnsblStats?: DnsblSummaryStats;
  bgpAdjacency?: BgpAdjacencyInfo;
  /** 服务端直出的注册局 RDAP 网段登记信息 */
  registry?: RegistryLookupResult | null;
  /** 运营商子段外租与原生归属核验结果 */
  subleaseInfo?: SubleaseInfo | null;
  /** 外部多情报源交叉共识投票 */
  externalConsensus?: ExternalConsensusInfo | null;
  /** ASN 近 N 天人类/机器流量占比 */
  asnTraffic?: AsnTrafficInfo | null;
  /** 近期观测到的对外开放端口与服务标签（不改类型、不单独扣分） */
  exposedServices?: ExposedServicesInfo | null;
  /** 匿名网络按来源分行的统一结论（本站名单 / 外部来源，区分四种查询状态） */
  anonymousNetwork?: AnonymousNetworkSummary | null;
  signals: SignalItem[];
  /** 供 /api/feedback 校验“仅允许提交当前会话测过的 IP”的签名令牌 */
  feedbackToken?: string;
  latencyMs: number;
}

// ============================================================================
// GET /api/whoami
// ============================================================================

export interface WhoamiResponse {
  ip: string;
  version: IpVersion;
  isPrivate: boolean;
  detectedVia:
    | 'cf-connecting-ip'
    | 'x-forwarded-for'
    | 'x-real-ip'
    | 'socket'
    | 'local-fallback';
  cfCountry?: string | null;
  cfColo?: string | null;
  userAgent?: string | null;
  acceptLanguage?: string | null;
  timestamp: string;
  localDevHint?: string | null;
}

// ============================================================================
// 浏览器端全维探针结果（src/lib/probes/**）
// ============================================================================

export type ProbeStatus =
  | 'idle'
  | 'running'
  | 'ok'
  | 'notice'
  | 'risk'
  | 'critical'
  | 'unknown'
  | 'error';

export interface ProbeResult<T = unknown> {
  id: string;
  name: string;
  status: ProbeStatus;
  /** 大白话结论 */
  conclusion: string;
  /** 为什么这么判 */
  evidence: string;
  /** 怎么改（仅诊断与一致性建议，绝不写代理配置或绕过教程） */
  suggestion?: string | null;
  source: string;
  latencyMs: number;
  data?: T;
  updatedAt: string;
}

/**
 * 平台网络层面状态：严格四档，绝不使用“能用”二字！
 */
export type PlatformId = 'claude' | 'chatgpt' | 'gemini';

export type PlatformStatus =
  | 'accessible'
  | 'risky'
  | 'unsupported'
  | 'unavailable';

export type PlatformStatusLabel =
  | '地区可访问'
  | 'IP 有风险'
  | '地区不支持'
  | '测不到';

export const PLATFORM_STATUS_LABELS: Record<PlatformStatus, PlatformStatusLabel> =
  {
    accessible: '地区可访问',
    risky: 'IP 有风险',
    unsupported: '地区不支持',
    unavailable: '测不到',
  };

export const PLATFORM_DISCLAIMER =
  '只代表网络和 IP 层面，账号、支付、使用行为另算';

export type PlatformEvidenceBasis = 'live-api' | 'trace-only' | 'ip-inferred';

export type PlatformRiskTone =
  | 'clean'
  | 'datacenter-only'
  | 'elevated-risk'
  | 'region-restricted'
  | 'unknown';

export type PlatformEndpointStatus = 'ok' | 'slow' | 'restricted' | 'blocked' | 'error';

export interface PlatformEndpointProbe {
  id: string;
  role: string;
  host: string;
  reachable: boolean;
  ip: string | null;
  country: string | null;
  colo: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  status: PlatformEndpointStatus;
  detail: string;
}

export interface PlatformDiagnostics {
  routingConsistent: boolean | null;
  uniqueCountries: string[];
  uniqueIps: string[];
  splitRoutingNote: string | null;
  latencyGapNote: string | null;
  summary: string;
}

export interface PlatformVerdict {
  platform: PlatformId;
  name: 'Claude' | 'ChatGPT' | 'Gemini';
  status: PlatformStatus;
  label: PlatformStatusLabel;
  /** 忠实于实测证据的展示标题（严禁标题比证据更吓人，绝不出现「能用」二字） */
  displayLabel?: string;
  disclaimer: string;
  /** 明确标注本次结论针对哪个出口/目标 IP */
  targetIp?: string | null;
  /** 证据来源类别：实测接口 / 仅网站回显 / 按 IP 资料推断 */
  evidenceBasis?: PlatformEvidenceBasis;
  /** 平台回显出口是否与本站主出口不同 */
  usesDifferentEgress?: boolean;
  /** 当走了独立出口时，该出口的信誉是否已完成核实 */
  egressReputationVerified?: boolean;
  /** 区分「仅机房」与「高危黑名单/匿名网络/地区受限」 */
  riskTone?: PlatformRiskTone;
  /** Gemini 等分轨平台：当前地区是否在网页/App 名单与 API 名单内 */
  appSupported?: boolean | null;
  apiSupported?: boolean | null;
  seenIp?: string | null;
  seenCountry?: string | null;
  inSupportedList?: boolean | null;
  /** 官方支持地区名单快照日期 */
  snapshotDate: string;
  apiProbeStatus?: 'pass' | 'restricted' | 'blocked' | 'unverified' | 'error';
  apiHttpStatus?: number | null;
  apiDetail?: string | null;
  /** 多域名实测排障矩阵（网页 / API / 开发者控制台 / Console 等独立出口、CF 节点与耗时） */
  endpoints?: PlatformEndpointProbe[];
  /** 基于多域名实测自动生成的跨出口分流与耗时落差排障诊断 */
  diagnostics?: PlatformDiagnostics;
  reasons: string[];
  evidence: string;
  suggestion?: string | null;
  source: string;
  latencyMs: number;
}

export type EgressEndpointGroup =
  | 'core'
  | 'social'
  | 'ecommerce'
  | 'freelance'
  | 'crypto'
  | 'productivity'
  | 'dev_cloud'
  | 'major_connectivity'
  | 'china';

export interface EgressEndpointResult {
  id: string;
  label: string;
  category: 'self' | 'ipv4' | 'ipv6' | 'ai' | 'global' | 'china';
  group?: EgressEndpointGroup;
  ip: string | null;
  country?: string | null;
  colo?: string | null;
  reachable: boolean;
  /** 是否真实回显可比对的出口 IP；false 表示仅测连通性，不计入同族 IP 一致性分母 */
  echoesIp?: boolean;
  status: ProbeStatus;
  latencyMs: number;
  source: string;
  note?: string | null;
}

export interface EgressReport {
  ipv4: string | null;
  ipv6: string | null;
  hasIpv6: boolean;
  chinaIp: string | null;
  endpoints: EgressEndpointResult[];
  splitRoutingDetected: boolean;
  uniqueIps: string[];
  summary: string;
  /** 可达站点数（含仅测连通性的站点） */
  reachableCount?: number;
  /** 实际回显可比对公网 IPv4 的站点数 */
  comparableIpv4Count?: number;
  /** 实际回显可比对公网 IPv6 的站点数 */
  comparableIpv6Count?: number;
  /** 仅测连通、不回显 IP 的可达站点数 */
  connectivityOnlyCount?: number;
}

export interface WebRtcCandidateResult {
  stunServer: string;
  region: 'global' | 'china';
  ips: string[];
  status: 'ok' | 'mdns_only' | 'private_only' | 'timeout' | 'error';
  latencyMs: number;
}

export type WebRtcNoticeReason =
  | 'domestic_stun_with_global_match'
  | 'domestic_stun_no_global_response'
  | 'empty_http_exit_list'
  | 'exit_in_cn_no_split_compare'
  | 'protocol_family_mismatch'
  | 'foreign_stun_matched_china_ip';

export type WebRtcUnknownReason =
  | 'webrtc_disabled'
  | 'mdns_only'
  | 'private_only'
  | 'all_timeout'
  | 'error';

export interface WebRtcReport {
  status: ProbeStatus;
  leakedIps: string[];
  globalStunIps: string[];
  chinaStunIps: string[];
  hasDomesticLeak: boolean;
  hasMdnsOnly: boolean;
  /** 供各展示面统一生成文案的细分原因（缺失时回退兼容旧数据） */
  noticeReason?: WebRtcNoticeReason | null;
  /** unknown 状态下的具体原因（区分禁用 / 纯 mDNS / 纯内网 / 超时 / 异常） */
  unknownReason?: WebRtcUnknownReason | null;
  /** 是否因出口与 STUN 协议族不同（如仅 IPv4 出口但 STUN 返回 IPv6）而未同族比对 */
  protocolFamilyMismatch?: boolean;
  candidates: WebRtcCandidateResult[];
  conclusion: string;
  evidence: string;
  suggestion?: string | null;
  latencyMs: number;
}

export interface DnsResolverInfo {
  ip: string;
  country?: string | null;
  isp?: string | null;
  source: string;
}

export interface DnsLeakReport {
  status: ProbeStatus;
  beta: boolean;
  resolvers: DnsResolverInfo[];
  hasLeak: boolean | null;
  /**
   * 海外出口观测到中国大陆解析器时的细分范围：
   * - 'all_cn'：所有返回结果的解析器均为中国大陆/国内服务商（明确本地解析）
   * - 'mixed_split'：同时观测到海外解析器与中国大陆解析器（常见于按域名分流或并行预解析）
   */
  cnLeakScope?: 'all_cn' | 'mixed_split' | null;
  conclusion: string;
  evidence: string;
  suggestion?: string | null;
  source: string;
  latencyMs: number;
}

export type EnvironmentCheckId =
  | 'timezone'
  | 'utc_offset'
  | 'language'
  | 'intl_locale'
  | 'chinese_fonts'
  | 'speech_voices'
  | 'currency_format'
  | 'flag_emoji'
  | 'webrtc'
  | 'dns'
  | 'ipv6';

export interface EnvironmentCheckItem {
  id: EnvironmentCheckId;
  name: string;
  status: 'normal' | 'notice' | 'severe' | 'unknown';
  weight: number;
  detectedValue: string;
  expectedValue?: string | null;
  evidence: string;
  suggestion?: string | null;
  source: string;
}

export type ActionGuideBadgeTone = 'on' | 'off' | 'change' | 'check';

export interface ActionGuideStep {
  /** 步骤短标题 */
  title: string;
  /** 可视化设置路径面包屑，如 ['设置', '隐私和安全', '安全', '使用安全 DNS'] */
  path?: string[];
  /** 可一键复制的浏览器直达地址、设置键或示例值 */
  code?: string;
  /** 口语化详细说明 */
  detail: string;
  /** 明确动作标签（开启 / 关闭 / 改选 / 停用 等） */
  actionBadge?: {
    label: string;
    tone: ActionGuideBadgeTone;
  };
}

export interface ActionGuideBranch {
  /** 分支唯一 ID */
  id: string;
  /** 分段标签名 */
  label: string;
  /** 自动匹配当前设备的提示，便于前端默认选中 */
  matchDevice?: {
    browsers?: Array<'chrome' | 'edge' | 'firefox' | 'safari'>;
    oses?: Array<'macos' | 'windows' | 'linux' | 'ios' | 'android'>;
  };
  /** 适用人群/场景一句话说明 */
  when: string;
  /** 明确方向徽标（例如「开启 + 选自定义」或「设为关闭」） */
  verdictBadge?: {
    label: string;
    tone: ActionGuideBadgeTone;
  };
  steps: ActionGuideStep[];
  /** 防踩坑补充提示 */
  tip?: string;
}

export interface ActionGuide {
  /** 一句话人话摘要（告诉小白这是什么、需不需要改浏览器） */
  plainSummary: string;
  /** 耗时与类型标签，如「约 1 分钟 · 浏览器设置」 */
  effort?: string;
  /** 按情况或按浏览器/系统拆分的保姆级步骤 */
  branches: ActionGuideBranch[];
  /** 明确的验收标准（怎么算修好） */
  doneWhen: string;
  /** 改完仍未变绿时的兜底说明 */
  stillRedNote?: string;
}

export interface FixSuggestion {
  id: string;
  priority: 1 | 2 | 3 | 4;
  severity: 'critical' | 'high' | 'medium';
  /** 一句话清晰标题 */
  title: string;
  /** 一句话具体排查/核对方向（只讲诊断不教绕过） */
  action: string;
  /** 展开可看原理解释 */
  detail: string;
  /** 结构化三段式：测到了什么 */
  observed?: string;
  /** 结构化三段式：什么情况下值得管 */
  whenToCare?: string;
  /** 结构化三段式：怎么复测 / 浏览器纯环境设置入口 */
  howToVerify?: string;
  /** 保姆级分步骤操作指引（供 UI 渲染为精致交互操作卡） */
  guide?: ActionGuide | null;
  category: 'ip' | 'environment' | 'routing' | 'platform';
}

/** 别名：供 AI 环境风控评估与 UI 统一引用 */
export type PrioritySuggestion = FixSuggestion;

/** 网页可读中文环境信号的三档探测状态（绝不把未读到和未发现混写为“无”） */
export type BrowserSignalProbeState = 'unavailable' | 'not_matched' | 'matched';

export interface ChineseBrowserSignalItem {
  id: 'chinese_fonts' | 'speech_voices' | 'currency_format' | 'flag_emoji';
  label: string;
  state: BrowserSignalProbeState;
  summary: string;
  detail: string;
  method: string;
}

export interface EnvironmentReport {
  status: ProbeStatus;
  consistencyScore: number;
  chineseTraceLevel: 'none' | 'low' | 'medium' | 'high';
  headline: string;
  items: EnvironmentCheckItem[];
  suggestions: FixSuggestion[];
  timezoneAlignment?: TimezoneAlignmentResult | null;
  languageAlignment?: LanguageAlignmentResult | null;
  /** 网页通过标准浏览器接口推测出的本机中文环境信号（仅展示、不计分） */
  chineseBrowserSignals?: ChineseBrowserSignalItem[];
  latencyMs: number;
}

// ============================================================================
// AI 平台综合环境与风控评估模型（Claude / ChatGPT / Gemini）
// ============================================================================

export type AiPlatformKey = PlatformId;

export interface TimezoneAlignmentResult {
  status: 'aligned' | 'offset-match' | 'mismatch' | 'unknown';
  browserTimezone: string | null;
  exitTimezone: string | null;
  browserOffsetMinutes: number | null;
  exitOffsetMinutes: number | null;
  offsetDiffMinutes: number | null;
  isChinaMainlandTimezone: boolean;
  summary: string;
  recommendation: string | null;
}

export interface LanguageAlignmentResult {
  status: 'aligned' | 'mismatch' | 'unknown';
  primaryLanguage: string | null;
  expectedLanguages: string[];
  exitCountry: string | null;
  isChinesePrimary: boolean;
  summary: string;
  recommendation: string | null;
}

export interface WebGpuBasicInfo {
  supported: boolean;
  vendor: string | null;
  architecture: string | null;
  isFallbackAdapter: boolean | null;
}

export interface BrowserAuthenticitySignals {
  geolocationPermission: 'denied' | 'prompt' | 'granted' | 'unsupported';
  webdriver: boolean;
  headlessHints: string[];
  platformConsistency: 'consistent' | 'mismatch' | 'unknown';
  platformMismatchDetail: string | null;
  osLabel: string;
  browserLabel: string;
  cookieEnabled: boolean;
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
  webglRenderer: string | null;
  canvasHash: string | null;
  webglHash: string | null;
  canvasConsistent?: boolean | null;
  audioConsistent?: boolean | null;
  webgpuInfo?: WebGpuBasicInfo | null;
}

export interface PlatformExitRecord {
  ip: string;
  countryCode: string | null;
  countryName: string | null;
  ipType: string | null;
  asn: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
  hits: number;
}

export interface PlatformStabilitySummary {
  platform: AiPlatformKey;
  records: PlatformExitRecord[];
  uniqueIps7d: number;
  uniqueCountries7d: number;
  hoppingRisk: 'none' | 'moderate' | 'high';
  summary: string;
}

export type CliEgressRelation =
  | 'exact'
  | 'dual_stack_same_asn'
  | 'different'
  | 'unknown';

/** 终端只读深度核对回传（仅含出口、TUN 与允许列表内的变量名，绝不含变量值或凭证） */
export interface CliDeepReport {
  anthropicIp?: string | null;
  anthropicLoc?: string | null;
  anthropicColo?: string | null;
  noproxyIp?: string | null;
  noproxyCountryCode?: string | null;
  noproxyCountryName?: string | null;
  cliIpv6?: string | null;
  proxyEnvNames?: string[];
  noProxyHasLocalhost?: boolean | null;
  baseUrlIsOfficial?: boolean | null;
  reportedAt: string;
}

/** 手机端扫码同步回传（仅含手机浏览器出口与可选 Claude trace 出口） */
export interface MobileSyncReport {
  mobileIp: string | null;
  mobileCountry?: string | null;
  mobileCountryCode?: string | null;
  mobileIpType?: string | null;
  mobileAsn?: string | null;
  mobileClaudeIp?: string | null;
  mobileClaudeCountry?: string | null;
  mobileClaudeColo?: string | null;
  mobileHitAt: string;
}

export interface CliLinkageFeedback {
  status: 'idle' | 'matched' | 'mismatch';
  browserIp: string | null;
  cliIp: string | null;
  egressRelation?: CliEgressRelation;
  checkedAt?: number;
  deep?: CliDeepReport | null;
}

export type AiRiskTier = 'minimal' | 'low' | 'elevated' | 'high' | 'critical';

export interface AiRiskFactor {
  id: string;
  category: 'region' | 'ip' | 'routing' | 'leak' | 'environment' | 'stability';
  label: string;
  impact: number;
  hardCap?: number;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'positive';
  detail: string;
}

export type AiEnvCheckKey =
  | 'region'
  | 'ip_reputation'
  | 'routing_parity'
  | 'dns_leak'
  | 'webrtc_leak'
  | 'ipv6_stack'
  | 'locale_timezone'
  | 'browser_integrity'
  | 'ip_stability';

export interface AiEnvCheckItem {
  key: AiEnvCheckKey;
  title: string;
  status: 'pass' | 'notice' | 'warn' | 'fail' | 'unknown';
  currentValue: string;
  recommendedValue: string;
  /** 展开区参考行标签，缺省显示“建议”；时区与语言卡改为“比对依据” */
  recommendedLabel?: string;
  /** 可选：展开详情中指向本页 FAQ 锚点的链接（如 Claude Code 与时区报道） */
  faqAnchor?: { id: string; label: string } | null;
  detail: string;
}

/** Claude 官方服务状态（仅 /claude 客户端挂载后请求本站 /api/claude-status，不进 SSR/评分） */
export interface ClaudeStatusComponent {
  id: string;
  name: string;
  status: string;
  statusLabel: string;
  knownStatus: boolean;
  updatedAt: string | null;
  group: boolean;
}

export interface ClaudeStatusIncident {
  id: string;
  name: string | null;
  status: string;
  impact: string;
  shortlink: string | null;
  updatedAt: string | null;
  startedAt: string | null;
}

export interface ClaudeStatusMaintenance {
  id: string;
  name: string | null;
  status: string;
  shortlink: string | null;
  scheduledFor: string | null;
  scheduledUntil: string | null;
  updatedAt: string | null;
}

export interface ClaudeServiceStatusPayload {
  ok: boolean;
  sourceUrl: string;
  fetchedAt: string;
  officialUpdatedAt: string | null;
  indicator: string | null;
  description: string | null;
  components: ClaudeStatusComponent[];
  incidents: ClaudeStatusIncident[];
  maintenances: ClaudeStatusMaintenance[];
  cached: boolean;
  error?: string | null;
}

export interface AiEnvironmentAssessment {
  platform: AiPlatformKey;
  score: number;
  riskIndex: number;
  tier: AiRiskTier;
  tierLabel: string;
  banLikelihoodLabel: string;
  summary: string;
  disclaimer: string;
  hardCapApplied: { cap: number; reason: string } | null;
  factors: AiRiskFactor[];
  checks: AiEnvCheckItem[];
  priorityActions: PrioritySuggestion[];
  evaluatedIp: string | null;
  mode: 'self' | 'lookup';
  isPartial: boolean;
}

// ============================================================================
// 本地历史记录与前后对比
// ============================================================================

export interface HistoryEntry {
  id: string;
  /** 仅在本机保存可比的信号摘要，旧记录可能没有这些字段。 */
  comparisonProfile?: 'home' | 'ai';
  homeSignals?: {
    ipv6?: boolean;
    dnsProviders?: string;
    rtcExtra?: string;
    split?: boolean;
  };
  timestamp: string;
  ip: string;
  score: number | null;
  grade: ScoreGrade;
  ipType: IpType;
  ipTypeLabel: IpTypeLabel;
  countryCode: string | null;
  countryName: string | null;
  asn: number | null;
  asnOrg: string | null;
  modelVersion?: string;
  envStatus?: ProbeStatus;
  claudeStatus?: PlatformStatus;
  /** 是否观察到 WebRTC 额外公网地址（供换节点对比真实维度变化） */
  webrtcHasExtraIp?: boolean;
  /** 是否观察到多站出口分流差异 */
  hasSplitEgress?: boolean;
}

export interface HistoryDiff {
  previous: HistoryEntry;
  scoreDelta: number | null;
  ipChanged: boolean;
  countryChanged: boolean;
  typeChanged: boolean;
  modelVersionChanged?: boolean;
  previousModelVersion?: string;
  currentModelVersion?: string;
  /** 如："对比上一个不同出口" */
  baselineLabel?: string;
  /** 1-2 项真实可证的维度变化 */
  dimensionChanges?: string[];
  /** 如："上次 62 分 → 本次 94 分 (+32)" */
  summary: string;
  daysSinceLast: number;
}

// ============================================================================
// 网页 vs 终端出口联动会话（/api/cli-session & /cli?t=xxxx）
// ============================================================================

export type CliSessionStatus = 'waiting' | 'matched' | 'expired';

export interface CliSession {
  token: string;
  createdAt: string;
  expiresAt: string;
  status: CliSessionStatus;
  browserIp: string | null;
  browserCountry?: string | null;
  browserAsn?: number | null;
  browserCountryCode?: string | null;
  cliIp: string | null;
  cliCountry?: string | null;
  cliAsn?: string | null;
  cliAsnNumber?: number | null;
  cliCountryCode?: string | null;
  cliScore?: number | null;
  cliIpType?: string | null;
  cliUserAgent?: string | null;
  cliHitAt?: string | null;
  isSameEgress: boolean | null;
  egressRelation?: CliEgressRelation;
  /** 访问本站终端对比的 curl 命令 */
  command: string;
  /** 在本机直接透明探测 api.anthropic.com 状态码的命令（绝不使用 curl | bash） */
  anthropicCommand: string;
  /** 终端深度只读核对扩展字段（回传后存在） */
  cliDeep?: CliDeepReport | null;
  /** 手机端扫码同步回传结果（独立于终端字段） */
  mobileSync?: MobileSyncReport | null;
}

// ============================================================================
// 使用回报与数据纠错（POST /api/feedback）
// ============================================================================

export type FeedbackOutcome = 'blocked' | 'normal' | 'challenge';

export type FeedbackKind = 'normal' | 'challenge' | 'blocked' | 'correction';

export type FeedbackPlatform = 'claude' | 'chatgpt' | 'gemini' | 'general';

export interface FeedbackPayload {
  ip: string;
  /** 扩展回报类型：正常 / 遇到人机验证 / 账号受限或被封 / 数据纠错 */
  kind?: FeedbackKind;
  /** 兼容旧字段：来自 IpReport.feedbackToken（kind !== 'correction' 时必填） */
  feedbackToken?: string;
  /** 兼容旧字段 */
  outcome?: FeedbackOutcome;
  /** 兼容别名字段 */
  status?: FeedbackOutcome;
  platform?: FeedbackPlatform;
  /** 备注或纠错说明（如“实际为新加坡家宽”），最多 200 字 */
  note?: string;
  /** 纠错可选字段：期望的网络类型 */
  suggestedType?: string;
  /** 纠错可选字段：期望的国家/地区 */
  suggestedCountry?: string;
}

export interface FeedbackResponse {
  ok: boolean;
  id?: string;
  kind?: FeedbackKind;
  message: string;
}

// ============================================================================
// 版本与离线库状态（GET /api/version）
// ============================================================================

export interface DatasetSourceMeta {
  usage?: 'reference';
  revision?: string;
  retrievedAt?: string;
  reused?: boolean;
  records: number;
  updatedAt?: string;
  license: string;
  url?: string;
}

export interface CardAggregateMetrics {
  startedAt: string;
  requests: number;
  rateLimited: number;
  rateLimitedBy: {
    ip: number;
    referer: number;
    global: number;
  };
}

export interface VersionInfo {
  name: string;
  version: string;
  commit: string;
  builtAt: string;
  datasets: {
    loaded: boolean;
    builtAt: string | null;
    sources: Record<string, DatasetSourceMeta>;
    unavailableReferences?: string[];
  };
  /** /api/card 进程内零隐私纯聚合计数（不含任何 IP / Referer / 明细） */
  cardMetrics?: CardAggregateMetrics;
}

// ============================================================================
// 全量流式检测编排状态（供 orchestrator 与前端共用）
// ============================================================================

export type ScanMode = 'self' | 'lookup';

export type ScanPhase = 'idle' | 'initializing' | 'probing' | 'complete' | 'error';

/** 上一次检测时该平台的出口（在本次写入之前读出，用于首屏「与上次对比」） */
export interface PlatformPrevExit {
  ip: string;
  countryCode: string | null;
  countryName: string | null;
  ipType: string | null;
  asn: number | null;
  /** 上次检测时间（写入前那条记录的 lastSeenAt） */
  seenAt: number;
}

/** 单次全检各并发探测单元标识（用于记录最晚收口单元 scan_timing） */
export type ScanUnitId =
  | 'whoami'
  | 'ip_report'
  | 'environment'
  | 'browser_signals'
  | 'egress'
  | 'webrtc'
  | 'dns'
  | 'claude'
  | 'chatgpt'
  | 'gemini'
  | 'extra_egress';

export interface ScanTimingSummary {
  totalMs: number;
  reportMs: number | null;
  lastUnit: ScanUnitId;
}

export interface FullScanState {
  /** 真实自检完成时的本机留档回执。页面不能从“检测完成”推断写盘成功。 */
  localRecord?: { status: 'saved'; id: string; first?: true } | { status: 'paused' | 'unavailable' | 'incomplete' };
  mode: ScanMode;
  targetIp: string | null;
  phase: ScanPhase;
  /** 0-100 整体进度 */
  progress: number;
  whoami: WhoamiResponse | null;
  ipReport: IpReport | null;
  egress: ProbeResult<EgressReport> | null;
  webrtc: ProbeResult<WebRtcReport> | null;
  dns: ProbeResult<DnsLeakReport> | null;
  environment: ProbeResult<EnvironmentReport> | null;
  platforms: Record<PlatformId, PlatformVerdict | null>;
  /** 合并 IP 与环境后的最多 3 条优先改造建议 */
  suggestions: FixSuggestion[];
  /** 一句大白话总评 */
  headline: string;
  historyDiff: HistoryDiff | null;
  feedbackToken: string | null;
  /** 浏览器真实性与指纹自洽信号（仅 self 模式采集） */
  browserSignals?: BrowserAuthenticitySignals | null;
  /** 分平台综合环境与风控评估结果（Claude / ChatGPT / Gemini） */
  aiAssessments?: Partial<Record<AiPlatformKey, AiEnvironmentAssessment>>;
  /** 分平台 7 日本地出口 IP 稳定性摘要 */
  platformStability?: Partial<Record<AiPlatformKey, PlatformStabilitySummary>>;
  /** 本次写入前读出的上一次各平台出口（供「与上次对比」使用） */
  platformPrevExit?: Partial<Record<AiPlatformKey, PlatformPrevExit | null>>;
  /** 各平台最近一次终端联动回传结果（持久化于 state，缓存恢复时保持一致） */
  cliLinkage?: Partial<Record<AiPlatformKey, CliLinkageFeedback>>;
  /** 本次自检收口耗时与最晚完成单元（纯性能观测，不含任何 IP） */
  scanTiming?: ScanTimingSummary | null;
  /** Coarse cause only. No request paths, addresses or exception messages. */
  reportFailure?: 'invalid_input' | 'no_exit' | 'rate_limited' | 'timeout' | 'http' | 'network' | 'invalid_response';
  /** 跨平台独立出口 IP 轻量核验缓存（以规范化 IP 为键，供 UI 与评估复用） */
  extraEgressReports?: Record<string, IpReport | null>;
  /** 本轮自检开始时距上次自检完成的天数；没有有效历史时为 null */
  selfRevisitDays?: number | null;
  startedAt: string | null;
  completedAt: string | null;
  error?: string | null;
}

/** 别名：兼容 ScanState 引用 */
export type ScanState = FullScanState;

// ============================================================================
// 浏览器 / 工具箱共用注册局派生结果与工具接口契约
// ============================================================================

export type KnownRegistryId =
  | 'arin'
  | 'ripe'
  | 'apnic'
  | 'lacnic'
  | 'afrinic'
  | 'registro_br';

export type RegistryId = KnownRegistryId | 'unknown';

export type RegistryLookupStatus = 'ok' | 'unavailable' | 'unsupported';

export interface RegistryDirectRegistrant {
  name: string;
  handle: string;
  source: string;
}

export interface RegistryCuratedMatch {
  list: 'cloud_hosting' | 'ip_leasing';
  entry: string;
  source: string;
}

export interface RegistryKeywordTags {
  hosting: string[];
  access: string[];
  static: string[];
  /** RDAP 关键词清洗版本（用于平滑淘汰旧脏缓存） */
  sanitizerVersion?: number;
}

export interface RegistryLookupResult {
  registry: RegistryId;
  status: RegistryLookupStatus;
  handle: string | null;
  name: string | null;
  /** 注册局原始分配类型，与 rdapStatus 分开保存、不做语义合并 */
  rawType: string | null;
  /** 注册局原始 status 字段，与 rawType 分开保存 */
  rdapStatus: string[];
  range: { start: string; end: string } | null;
  directRegistrant: RegistryDirectRegistrant | null;
  curatedMatch: RegistryCuratedMatch | null;
  keywordTags: RegistryKeywordTags;
  /** 仅从结构化网段名（payload.name）命中的受控机房词 */
  nameHostingKeywords?: string[];
  /** 解析器清洗版本号 */
  sanitizerVersion?: number;
  rwhoisHint: boolean;
  officialUrl: string;
  reason?: string;
}

export type ResidentialGateStatus = 'pass' | 'fail' | 'unknown';

export type ResidentialVerdict = '真住宅' | '不是住宅' | '无法确认';

export type ResidentialGateKey =
  | 'network_attribution'
  | 'prefix_attribution'
  | 'registry_content'
  | 'reverse_dns';

export interface ResidentialGateResult {
  gate: ResidentialGateKey;
  gateNumber: 1 | 2 | 3 | 4;
  name: string;
  status: ResidentialGateStatus;
  reasonCode: string;
  summary: string;
  evidence: string[];
}

export interface ResidentialEvaluationResult {
  ruleBundleVersion: string;
  verdict: ResidentialVerdict;
  gates: {
    networkAttribution: ResidentialGateResult;
    prefixAttribution: ResidentialGateResult;
    registryContent: ResidentialGateResult;
    reverseDns: ResidentialGateResult;
  };
  failedGates: ResidentialGateKey[];
  unknownGates: ResidentialGateKey[];
  passedGates: ResidentialGateKey[];
  summary: string;
}

export interface ToolResidentialResponse {
  ok: boolean;
  ip: string;
  version: IpVersion;
  isPrivate: boolean;
  queriedAt: string;
  ruleBundleVersion: string;
  modelVersion: string;
  ipType: IpType;
  ipTypeLabel: IpTypeLabel;
  ipTypeReasonCode: IpTypeReasonCode;
  asn: {
    asn: number | null;
    org: string | null;
    country: string | null;
    category?: string | null;
    networkRole?: string | null;
  };
  asnScale?: AsnScaleInfo;
  ptr?: PtrInfo;
  neighborPtr?: NeighborPtrSummary;
  flags: {
    isTor: boolean;
    isVpn: boolean;
    isProxy: boolean;
    isDatacenter: boolean;
    isMobile: boolean;
    isRelay: boolean;
    isBogon: boolean;
  };
  gates: {
    networkAttribution: ResidentialGateResult;
    reverseDns: ResidentialGateResult;
  };
  officialRegistryUrls: Record<KnownRegistryId, string>;
  reportUrl: string;
  disclaimer?: string;
}

export interface ToolPurityResponse {
  ok: boolean;
  ip: string;
  version: IpVersion;
  isPrivate: boolean;
  queriedAt: string;
  modelVersion: string;
  score: ScoreSummary;
  ipType: IpType;
  ipTypeLabel: IpTypeLabel;
  ipTypeReasonCode?: IpTypeReasonCode;
  ipTypeEvidence?: string;
  asn: AsnInfo;
  geo: GeoComparison;
  nativeCheck: NativeCheck;
  neighbor: NeighborPollution;
  flags: RiskFlags;
  anonymousNetwork?: AnonymousNetworkSummary | null;
  reportUrl: string;
  disclaimer?: string;
}

export interface ToolBlacklistResponse {
  ok: boolean;
  ip: string;
  version: IpVersion;
  isPrivate: boolean;
  queriedAt: string;
  modelVersion: string;
  dnsblParserVersion: number;
  stats: DnsblSummaryStats;
  zones: DnsblZoneResult[];
  grouped: Record<DnsblCategory, DnsblZoneResult[]>;
  offlineLists: {
    ipsumHits: number;
    inBitwire: boolean;
    inBitwireInbound: boolean;
    inSpamhausDrop: boolean;
    inAsnDrop: boolean;
    isTorExit: boolean;
    isBotProxy: boolean;
  };
  blacklistHitCount: number;
  blacklistSummary: string;
  reportUrl: string;
  disclaimer?: string;
}
