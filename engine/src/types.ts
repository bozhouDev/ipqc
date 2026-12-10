/**
 * 独立评估引擎对外契约与内部数据结构（与主仓 src/types/ipqc.ts 及 OnlineEnrichment 严格对齐）。
 * 保持完全自包含，确保在 Dokploy Docker 独立上下文中无跨目录依赖即可编译运行。
 */

export type IpVersion = 4 | 6;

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
  /** RDAP 关键词清洗版本（用于平滑淘汰旧脏缓存，如 TWNIC remarks 误命中 SERVER） */
  sanitizerVersion?: number;
}

export interface RegistryLookupResult {
  registry: RegistryId;
  status: RegistryLookupStatus;
  handle: string | null;
  name: string | null;
  rawType: string | null;
  rdapStatus: string[];
  range: { start: string; end: string } | null;
  directRegistrant: RegistryDirectRegistrant | null;
  curatedMatch: RegistryCuratedMatch | null;
  keywordTags: RegistryKeywordTags;
  /** 仅从结构化网段名（payload.name）命中的受控机房词 */
  nameHostingKeywords?: string[];
  /** 解析器清洗版本号（2 = 分离 netname 与 remarks 并过滤 RIR/WHOIS 转介套话） */
  sanitizerVersion?: number;
  rwhoisHint: boolean;
  officialUrl: string;
  reason?: string;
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

/** 外部源判为代理（SOCKS/HTTP/被控服务器等）的独立提示字段（首月不计分） */
export interface ExternalProxyHint {
  source: string;
  type: string;
  observedAt: string;
}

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

export interface ExternalConsensusInfo {
  checkedSources: number;
  succeededSources: number;
  proxyVotes: number;
  vpnVotes: number;
  torVotes: number;
  hostingVotes: number;
  abuserVotes: number;
  skippedSources: number;
  sources: ExternalSourceVote[];
}

export interface AsnTrafficInfo {
  humanRatio: number | null;
  botRatio: number | null;
  windowDays: number;
  source: string;
}

export interface ExposedServicesInfo {
  ports: number[];
  tags: string[];
  cpes: string[];
  observedAt: string;
  source: string;
}

export interface EngineInspectRequest {
  ip: string;
  asn?: number | null;
  needGeo?: boolean;
  needRisk?: boolean;
  needRegistry?: boolean;
  /** 调用类别：本机自查 > 指定 IP 查询 > 工具接口 */
  callClass?: InspectCallClass;
  /** 主站离线自有名单是否已可直接下结论（Tor / 名单内带厂商名 VPN / Apple 中继 / WARP / 私网等） */
  ownListConcluded?: boolean;
}

export interface EngineInspectResponse {
  ok: true;
  source: string;
  fetchedAt: string;
  geo: GeoLocation | null;
  secondaryGeo?: GeoLocation | null;
  asn: number | null;
  org: string | null;
  companyType: string | null;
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
  riskScore: number | null;
  vpnService: string | null;
  /** VPN 厂商名来源（如 proxycheck） */
  vpnServiceSource: string | null;
  /** VPN 标注语义类别（如 external_labeled） */
  vpnRole: VpnLabelKind | null;
  /** 外部源代理提示（SOCKS/HTTP/Compromised Server，首月只提示不计分） */
  proxyHint: ExternalProxyHint | null;
  /** 上游商业源观测时间（ISO 8601，用于两层共享 <=72h 缓存到期时间） */
  upstreamObservedAt: string | null;
  /** 两层共享的绝对缓存过期时间（ISO 8601，由 upstreamObservedAt + 72h 得出） */
  cacheExpiresAt: string | null;
  datacenterName: string | null;
  dnsblHits: string[];
  dnsblChecked: number;
  dnsblResults: DnsblZoneResult[];
  dnsblStats: DnsblSummaryStats;
  dnsblParserVersion: number;
  registry: RegistryLookupResult | null;
  externalConsensus: ExternalConsensusInfo | null;
  asnTraffic: AsnTrafficInfo | null;
  exposedServices: ExposedServicesInfo | null;
}
