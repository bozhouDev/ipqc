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

export interface ExternalSourceVote {
  id: string;
  label: string;
  status: 'hit' | 'clean' | 'unavailable';
  flags: string[];
  scope: 'ip' | 'prefix' | 'asn';
  observedAt: string;
}

export interface ExternalConsensusInfo {
  checkedSources: number;
  succeededSources: number;
  proxyVotes: number;
  vpnVotes: number;
  hostingVotes: number;
  abuserVotes: number;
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
