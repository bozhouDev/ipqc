import {
  getBackboneTransitAsn,
  IP_TYPE_LABELS,
  KNOWN_ASNS,
  mapIpverseCategoryToType,
  matchAsnOrgKeywords,
  resolveEffectiveAsnCategory,
  resolveIpTypeLabel,
} from '@/lib/datasets/asn-classify';
import { countryCodeToZh, type ParsedIp } from '@/lib/datasets/ip-utils';
import { matchCuratedLeasingEntity } from '@/lib/datasets/own-library';
import { evaluatePtrResidentialEvidence } from '@/lib/datasets/ptr-ownership';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import {
  areSameIspOrg,
  extractRdapKeywordBreakdown,
  matchCuratedCloudHostingOrg,
  matchCuratedHostingPtrSuffix,
  matchCuratedIpLeasingOrg,
  mergeRegistryKeywordTags,
} from '@/lib/residential/curated-lists';
import {
  resolveDnsblZoneRules,
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_MODEL_VERSION,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
} from '@/lib/scoring/rules-metadata';

const FIXED_BROADBAND_ACCESS_TAGS = new Set([
  'CPE',
  'BROADBAND',
  'DSL',
  'ADSL',
  'VDSL',
  'FTTH',
  'FTTP',
  'FIBER',
  'FIBRE',
  'RESIDENTIAL',
  'CABLE',
  'GPON',
  'PPPOE',
  'XDSL',
  'HSD',
]);
import type {
  AnonymousNetworkSourceRow,
  AnonymousNetworkSummary,
  AsnInfo,
  AsnScaleInfo,
  AsnTrafficInfo,
  Avastel1dHint,
  BgpAdjacencyInfo,
  DnsblCategory,
  DnsblSummaryStats,
  DnsblZoneResult,
  ExposedServicesInfo,
  ExternalConsensusInfo,
  ExternalProxyHint,
  ExternalSourceUnavailableReason,
  ExternalSourceVote,
  GeoComparison,
  GeoDiscrepancyLevel,
  GeoLocation,
  IpDataFreshness,
  IpReport,
  IpType,
  IpTypeReasonCode,
  NativeCheck,
  NeighborPollution,
  NeighborPtrSummary,
  PtrInfo,
  RegistryLookupResult,
  RiskFlags,
  ScoreAppliedCap,
  ScoreBreakdownItem,
  ScoreGrade,
  ScoreGradeLabel,
  ScoreSummary,
  SignalItem,
  SubleaseInfo,
  VpnLabelKind,
} from '@/types/ipqc';

export {
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_MODEL_VERSION,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
};

export interface OnlineEnrichment {
  source: string;
  fetchedAt: string;
  geo?: GeoLocation | null;
  secondaryGeo?: GeoLocation | null;
  asn?: number | null;
  org?: string | null;
  companyType?: string | null;
  isDatacenter?: boolean | null;
  isVpn?: boolean | null;
  isProxy?: boolean | null;
  isTor?: boolean | null;
  isMobile?: boolean | null;
  isAbuser?: boolean | null;
  isBot?: boolean | null;
  isBogon?: boolean | null;
  abuserScore?: number | null;
  abuserLevel?: string | null;
  riskScore?: number | null;
  vpnService?: string | null;
  vpnServiceSource?: string | null;
  vpnRole?: VpnLabelKind | null;
  proxyHint?: ExternalProxyHint | null;
  upstreamObservedAt?: string | null;
  cacheExpiresAt?: string | null;
  datacenterName?: string | null;
  /** 实时 DNSBL 命中列表（如 SpamCop / Barracuda / Blocklist.de / DroneBL / 0spam / dan.me.uk / JustSpam / Spamhaus ZEN / SpamRATS） */
  dnsblHits?: string[];
  dnsblChecked?: number;
  dnsblResults?: DnsblZoneResult[];
  dnsblStats?: DnsblSummaryStats;
  dnsblParserVersion?: number;
  /** 是否命中 Cloudflare WARP 消费级出口（需剥离 Anycast 豁免） */
  isWarp?: boolean | null;
  /** 服务端直出的注册局 RDAP 网段登记对象 */
  registry?: RegistryLookupResult | null;
  /** 外部多源交叉投票共识 */
  externalConsensus?: ExternalConsensusInfo | null;
  /** ASN 近 N 天人类/机器流量比 */
  asnTraffic?: AsnTrafficInfo | null;
  /** 对外开放端口与服务指纹（中性信号，不改类型且不单独扣分） */
  exposedServices?: ExposedServicesInfo | null;
}

export interface ScoringInput {
  parsed: ParsedIp;
  offline: OfflineLookupResult;
  online?: OnlineEnrichment | null;
  ptr?: PtrInfo | null;
  neighborPtr?: NeighborPtrSummary | null;
  cacheStatus?: IpReport['cacheStatus'];
  degraded?: boolean;
  degradeReason?: string | null;
  latencyMs?: number;
}

/** 全球著名公共 Anycast DNS 基础设施地址（不适用单点原生/广播判定，也不轻信单源 VPN 误报） */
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

/**
 * 归一化多地理库城市名称，避免同城因括号子区或行政后缀写法差异被误判为「各库有分歧」。
 * 示例：
 * - "Los Angeles (Downtown Los Angeles)" -> "los angeles"
 * - "Chiyoda City" / "Chiyoda-ku" -> "chiyoda"
 * - "Moscow (Tsentralny)" -> "moscow"
 */
export function normalizeCityName(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    // 去掉括号及其中的子区/行政细目，如 (Downtown Los Angeles)、（市中心）
    .replace(/\s*[(\uff08][^)\uff09]*[)\uff09]/g, '')
    .toLowerCase()
    .trim();

  // 若含逗号，仅保留首段主城名
  const commaIdx = s.indexOf(',');
  if (commaIdx !== -1) {
    s = s.slice(0, commaIdx).trim();
  }

  // 去除末尾常见英文/拼音行政区后缀（多轮剥离以处理复合后缀）
  const suffixRe =
    /(?:[-\s]+(?:metropolitan\s+area|special\s+ward|city|district|prefecture|municipality|borough|county|ward|township|province|shi|ku|qu))$/;
  for (let i = 0; i < 3; i++) {
    const next = s.replace(suffixRe, '').trim();
    if (next === s || !next) break;
    s = next;
  }

  return s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function gradeFromScore(score: number | null): {
  grade: ScoreGrade;
  label: ScoreGradeLabel;
  verdict: string;
  riskScore: number | null;
  riskLabel: string;
  rangeLabel: string;
} {
  if (score === null) {
    return {
      grade: 'insufficient',
      label: '证据不足',
      verdict: '证据不足',
      riskScore: null,
      riskLabel: '暂不评估',
      rangeLabel: '—',
    };
  }
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const riskScore = 100 - clamped;
  for (const tier of SCORING_TIERS) {
    if (clamped >= tier.min) {
      return {
        grade: tier.grade,
        label: tier.label,
        verdict: tier.verdict,
        riskScore,
        riskLabel: tier.riskLabel,
        rangeLabel: tier.range,
      };
    }
  }
  const fallback = SCORING_TIERS[SCORING_TIERS.length - 1];
  return {
    grade: fallback.grade,
    label: fallback.label,
    verdict: fallback.verdict,
    riskScore,
    riskLabel: fallback.riskLabel,
    rangeLabel: fallback.range,
  };
}

interface ConciseTagMapping {
  group: string;
  tag: string;
  specificity: number;
}

function shortIpTypeTag(ipType: IpType): string {
  switch (ipType) {
    case 'residential':
      return '住宅家宽';
    case 'isp_unverified':
      return '未确认家宽';
    case 'mobile':
      return '移动蜂窝';
    case 'datacenter':
      return '数据中心机房';
    case 'business':
      return '商业宽带';
    case 'education':
      return '教育机构';
    case 'government':
      return '政府机构';
    default:
      return '常规公网';
  }
}

function mapBreakdownItemToConciseTag(
  item: ScoreBreakdownItem,
  ipType: IpType,
): ConciseTagMapping {
  switch (item.id) {
    case 'tor_exit':
      return { group: 'anonymizer', tag: 'Tor 出口', specificity: 40 };
    case 'proxy_confirmed':
      return { group: 'anonymizer', tag: '开放代理', specificity: 30 };
    case 'cloudflare_warp':
      return { group: 'anonymizer', tag: 'WARP 隧道', specificity: 28 };
    case 'vpn_confirmed':
      return { group: 'anonymizer', tag: '商业 VPN', specificity: 20 };
    case 'vpn_backbone_asn':
      return { group: 'anonymizer', tag: 'VPN 承载网', specificity: 10 };

    case 'spamhaus_drop':
      return { group: 'blacklist', tag: 'DROP 黑名单', specificity: 45 };
    case 'spamhaus_asndrop':
      return { group: 'blacklist', tag: '恶意 ASN 段', specificity: 42 };
    case 'ipsum_extreme':
    case 'ipsum_critical':
    case 'ipsum_high':
      return { group: 'blacklist', tag: '多源黑名单', specificity: 35 };
    case 'bitwire_outbound':
      return { group: 'blacklist', tag: '恶意出站名单', specificity: 25 };
    case 'blocklist_de':
      return { group: 'blacklist', tag: '攻击黑名单', specificity: 22 };
    case 'realtime_dnsbl':
      return { group: 'blacklist', tag: 'DNSBL 命中', specificity: 20 };
    case 'external_abuser':
      return { group: 'blacklist', tag: '外部滥用库', specificity: 18 };
    case 'ipsum_low':
      return { group: 'blacklist', tag: '轻度黑名单', specificity: 15 };
    case 'bitwire_inbound':
      return { group: 'blacklist', tag: '入站扫描记录', specificity: 10 };

    case 'asn_high_bot_traffic':
      return { group: 'asn_traffic', tag: 'ASN 机流偏高', specificity: 8 };

    case 'neighbor_catastrophic':
    case 'neighbor_heavy':
      return { group: 'neighbor', tag: '同段重度污染', specificity: 30 };
    case 'neighbor_high':
      return { group: 'neighbor', tag: '同段显著污染', specificity: 20 };
    case 'neighbor_elevated':
      return { group: 'neighbor', tag: '同段异常邻居', specificity: 15 };
    case 'neighbor_minor_dc':
      return { group: 'neighbor', tag: '同段零星污染', specificity: 10 };

    case 'asn_pollution_very_high':
    case 'asn_pollution_high':
      return { group: 'asn_pollution', tag: 'ASN 污染偏高', specificity: 20 };
    case 'asn_pollution_elevated':
      return { group: 'asn_pollution', tag: 'ASN 轻度污染', specificity: 10 };

    case 'high_turnover_vps':
      return { group: 'network_type', tag: '公共 VPS 机房', specificity: 30 };
    case 'subleased_hosting':
      return { group: 'sublease', tag: '外租托管段', specificity: 25 };
    case 'datacenter_type':
      return {
        group: 'network_type',
        tag: /anycast/i.test(item.label) ? 'Anycast 节点' : '数据中心机房',
        specificity: 10,
      };
    case 'apple_private_relay':
      return { group: 'network_type', tag: '苹果私密转发', specificity: 25 };
    case 'mobile_cgnat':
      return { group: 'network_type', tag: '移动蜂窝共享', specificity: 20 };
    case 'backbone_transit':
      return { group: 'network_type', tag: '骨干网', specificity: 22 };
    case 'isp_unverified':
      return { group: 'network_type', tag: '未确认家宽', specificity: 18 };
    case 'org_network':
      return { group: 'network_type', tag: shortIpTypeTag(ipType), specificity: 15 };

    case 'broadcast_ip':
      return { group: 'origin', tag: '跨区广播', specificity: 20 };
    case 'geo_country_split':
      return { group: 'geo', tag: '归属地分歧', specificity: 20 };

    default: {
      const stripped = item.label
        .replace(/\s*[(\uff08][^)\uff09]*[)\uff09]/g, '')
        .trim();
      const compact = stripped.length > 10 ? stripped.slice(0, 10) : stripped;
      return {
        group: item.category || item.id,
        tag: compact || '风险信号',
        specificity: 5,
      };
    }
  }
}

/**
 * 为首屏评分卡片提取去重、精炼的短要点标签（最多 2 个，每个不超过 10 个字）。
 * 将重叠规则（如「数据中心机房」与「高频公共 VPS 机房段」、多源黑名单叠加）合并为最精准的短语，
 * 避免供应商名称重复拼接导致折行；完整逐项依据保留在「扣分明细账单」中。
 */
export function extractConciseScoreTags(
  report: Pick<IpReport, 'score' | 'ipType' | 'flags'> & { isPrivate?: boolean },
): string[] {
  if (
    report.isPrivate ||
    report.flags.isBogon ||
    report.score.breakdown.some((b) => b.id === 'bogon')
  ) {
    return ['内网/保留地址'];
  }
  if (report.score.insufficientEvidence || report.score.value === null) {
    return ['信号源不足'];
  }

  const deductions = report.score.breakdown.filter(
    (b) => b.delta < 0 || typeof b.cap === 'number',
  );

  if (deductions.length === 0) {
    return [shortIpTypeTag(report.ipType), '未见黑名单'];
  }

  const grouped = new Map<
    string,
    { tag: string; specificity: number; impact: number }
  >();

  for (const item of deductions) {
    const mapped = mapBreakdownItemToConciseTag(item, report.ipType);
    const capBonus =
      typeof item.cap === 'number'
        ? item.cap <= 30
          ? 40
          : item.cap <= 50
            ? 20
            : item.cap <= 70
              ? 8
              : 2
        : 0;
    const itemImpact = Math.abs(item.delta) + capBonus;
    const existing = grouped.get(mapped.group);
    if (!existing) {
      grouped.set(mapped.group, {
        tag: mapped.tag,
        specificity: mapped.specificity,
        impact: itemImpact,
      });
    } else {
      existing.impact += itemImpact;
      if (mapped.specificity > existing.specificity) {
        existing.tag = mapped.tag;
        existing.specificity = mapped.specificity;
      }
    }
  }

  const ranked = Array.from(grouped.entries()).sort((a, b) => {
    if (b[1].impact !== a[1].impact) return b[1].impact - a[1].impact;
    return b[1].specificity - a[1].specificity;
  });

  const tags: string[] = [];
  for (const [, entry] of ranked) {
    const clean = entry.tag.trim().slice(0, 10);
    if (clean && !tags.includes(clean)) {
      tags.push(clean);
    }
    if (tags.length >= 2) break;
  }

  // 若仅有 1 项纯网络类型提示且未命中任何黑名单或匿名代理，补一条「未见黑名单」给出清晰心安反馈
  const hasNoBlacklistOrAnonymizer =
    (report.flags.blacklistHitCount ?? 0) === 0 &&
    report.flags.ipsumHits === 0 &&
    !report.flags.inBitwire &&
    !report.flags.isTor &&
    !report.flags.isVpn &&
    !report.flags.isProxy;
  if (
    tags.length === 1 &&
    ranked[0]?.[0] === 'network_type' &&
    hasNoBlacklistOrAnonymizer
  ) {
    tags.push('未见黑名单');
  }

  return tags.slice(0, 2);
}

function normalizeProviderName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'digitalocean') return 'DigitalOcean';
  if (lower === 'googleservices' || lower === 'googlecloud') return 'Google Cloud';
  if (lower === 'cloudflare') return 'Cloudflare';
  if (lower === 'hetzner') return 'Hetzner';
  if (lower === 'vultr') return 'Vultr';
  if (lower === 'linode') return 'Linode / Akamai';
  if (lower === 'aws') return 'AWS';
  if (lower === 'gcp') return 'GCP';
  if (lower === 'azure') return 'Microsoft Azure';
  if (lower === 'oracle') return 'Oracle Cloud';
  return trimmed;
}

function isProxycheckVote(src: ExternalSourceVote): boolean {
  const id = src.id.trim().toLowerCase();
  const label = src.label.trim().toLowerCase();
  return id === 'proxycheck' || label.includes('proxycheck');
}

function formatObservedShort(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return '未知时间';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return trimmed;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function formatUnavailableReasonSummary(
  reason?: ExternalSourceUnavailableReason,
): string {
  switch (reason) {
    case 'quota_exhausted':
      return '本次不可用（今日额度已用完）';
    case 'timeout':
      return '本次不可用（查询超时）';
    case 'circuit_open':
      return '本次不可用（熔断保护中）';
    case 'http_error':
      return '本次不可用（上游接口异常）';
    case 'invalid_response':
      return '本次不可用（响应结构无效）';
    case 'not_configured':
      return '本次不可用（未配置）';
    default:
      return '本次不可用';
  }
}

function formatSkipReasonSummary(
  skipReason?: string | null,
  detail?: string | null,
): string {
  switch (skipReason) {
    case 'own_list_concluded':
      return '按策略跳过（自有名单已下结论）';
    case 'private_ip':
      return '按策略跳过（内网/保留地址）';
    case 'shadow_mode':
      return '按策略跳过（当前处于计数观测模式）';
    case 'quota_priority':
    case 'call_class_throttled':
      return '按策略跳过（低优先级额度保护）';
    default:
      return detail?.trim() || '按策略跳过';
  }
}

function formatVpnLabelByKind(
  kind: VpnLabelKind | null,
  provider: string | null,
  providerSource: string | null,
): string {
  if (kind === 'external_labeled') {
    const src = providerSource?.trim() || '外部来源';
    return provider
      ? `外部来源标注的 VPN（${src}：${provider}）`
      : `外部来源标注的 VPN（${src}）`;
  }
  if (kind === 'server_entry') {
    return provider ? `VPN 服务器入口（${provider}）` : 'VPN 服务器入口';
  }
  if (kind === 'verified_exit') {
    return provider ? `已验证的 VPN 出口（${provider}）` : '已验证的 VPN 出口';
  }
  return provider ? `商业 VPN（${provider}）` : '商业 VPN';
}

export function evaluateIpReport(input: ScoringInput): IpReport {
  const {
    parsed,
    offline,
    online = null,
    cacheStatus = 'miss',
    degraded = false,
    degradeReason = null,
    latencyMs = 0,
  } = input;

  const C = SCORING_CONSTANTS;
  const queriedAt = new Date().toISOString();

  // -------------------------------------------------------------------------
  // 1. ASN 与机构融合
  // -------------------------------------------------------------------------
  const asnNum = offline.asn.asn ?? online?.asn ?? null;
  const knownAsn = asnNum !== null ? KNOWN_ASNS[asnNum] : undefined;
  const asnOrg = offline.asn.org ?? online?.org ?? knownAsn?.provider ?? null;
  const effectiveAsnCategory = resolveEffectiveAsnCategory(
    asnNum,
    offline.asn.category,
  );
  const asnInfo: AsnInfo = {
    asn: asnNum,
    org: asnOrg,
    handle: offline.asn.handle,
    domain: offline.asn.domain,
    country: offline.asn.country,
    category: effectiveAsnCategory,
    networkRole: offline.asn.networkRole,
    route: parsed.cidr24 ?? parsed.cidr48 ?? null,
    source: offline.asn.asn
      ? effectiveAsnCategory
        ? 'origin-asn + ipverse/as-metadata'
        : 'origin-asn (PDDL)'
      : online?.asn
        ? online.source
        : '未命中',
  };

  // -------------------------------------------------------------------------
  // 2. 多库归属地融合与投票（DB-IP Lite、sapics、在线源，兼容 v2 中已启用的 GeoLite2）
  // -------------------------------------------------------------------------
  const geoSources: GeoLocation[] = [];

  if (offline.geoLite2?.countryCode) {
    const cc = offline.geoLite2.countryCode.toUpperCase();
    geoSources.push({
      source: offline.geoLite2.source || 'MaxMind GeoLite2',
      countryCode: cc,
      countryName: countryCodeToZh(cc),
      region: offline.geoLite2.region,
      city: offline.geoLite2.city,
    });
  }

  if (offline.geo.countryCode) {
    const cc = offline.geo.countryCode.toUpperCase();
    geoSources.push({
      source: offline.geo.source || 'DB-IP Lite',
      countryCode: cc,
      countryName: countryCodeToZh(cc),
      region: offline.geo.region,
      city: offline.geo.city,
    });
  }

  if (offline.secondaryGeoCountry) {
    const cc = offline.secondaryGeoCountry.toUpperCase();
    geoSources.push({
      source: 'sapics/user-country (PDDL)',
      countryCode: cc,
      countryName: countryCodeToZh(cc),
    });
  }

  if (online?.geo?.countryCode) {
    geoSources.push({
      ...online.geo,
      countryCode: online.geo.countryCode.toUpperCase(),
      countryName:
        countryCodeToZh(online.geo.countryCode) ?? online.geo.countryName,
    });
  }

  if (online?.secondaryGeo?.countryCode) {
    geoSources.push({
      ...online.secondaryGeo,
      countryCode: online.secondaryGeo.countryCode.toUpperCase(),
      countryName:
        countryCodeToZh(online.secondaryGeo.countryCode) ??
        online.secondaryGeo.countryName,
    });
  }

  const getGeoSourcePriority = (sourceName: string): number => {
    const lower = sourceName.toLowerCase();
    if (lower.includes('maxmind') || lower.includes('geolite')) return 4;
    if (lower.includes('db-ip') || lower.includes('dbip')) return 1;
    if (lower.includes('sapics') || lower.includes('user-country')) return 2;
    return 3; // 在线实时源
  };

  // 按国家票数多数决选出主国家；平票时按主流源权威度打破平局（MaxMind GeoLite2 优先，避免 DB-IP Lite 单库滞后抢占主位）
  const countryVotes = new Map<
    string,
    { count: number; maxPriority: number; firstIndex: number }
  >();
  geoSources.forEach((s, idx) => {
    const cc = s.countryCode?.toUpperCase();
    if (!cc) return;
    const prio = getGeoSourcePriority(s.source);
    const prev = countryVotes.get(cc);
    if (!prev) {
      countryVotes.set(cc, { count: 1, maxPriority: prio, firstIndex: idx });
    } else {
      prev.count += 1;
      if (prio > prev.maxPriority) prev.maxPriority = prio;
    }
  });

  let winningCountry: string | null = null;
  let winningStats: { count: number; maxPriority: number; firstIndex: number } | null = null;
  for (const [cc, stats] of countryVotes.entries()) {
    if (
      !winningStats ||
      stats.count > winningStats.count ||
      (stats.count === winningStats.count &&
        (stats.maxPriority > winningStats.maxPriority ||
          (stats.maxPriority === winningStats.maxPriority &&
            stats.firstIndex < winningStats.firstIndex)))
    ) {
      winningCountry = cc;
      winningStats = stats;
    }
  }

  const matchingPrimaryCandidates = winningCountry
    ? geoSources.filter((s) => s.countryCode?.toUpperCase() === winningCountry)
    : geoSources;

  const sortedPrimaryCandidates = [...matchingPrimaryCandidates].sort((a, b) => {
    const prioDiff = getGeoSourcePriority(b.source) - getGeoSourcePriority(a.source);
    if (prioDiff !== 0) return prioDiff;
    const aDetail = (a.city ? 2 : 0) + (a.region ? 1 : 0);
    const bDetail = (b.city ? 2 : 0) + (b.region ? 1 : 0);
    return bDetail - aDetail;
  });

  const primaryGeo: GeoLocation = sortedPrimaryCandidates[0] ?? {
    source: '未知',
    countryCode: null,
    countryName: null,
    region: null,
    city: null,
  };

  // 仅从国家与主国家一致的源中补全城市/州/时区/经纬度，避免把滞后免费库的错误城市拼到主流国家上
  const enrichedPrimary: GeoLocation = { ...primaryGeo };
  for (const s of sortedPrimaryCandidates.slice(1)) {
    if (!enrichedPrimary.timezone && s.timezone) enrichedPrimary.timezone = s.timezone;
    if (!enrichedPrimary.city && s.city) enrichedPrimary.city = s.city;
    if (!enrichedPrimary.region && s.region) enrichedPrimary.region = s.region;
    if (enrichedPrimary.latitude == null && s.latitude != null) {
      enrichedPrimary.latitude = s.latitude;
      enrichedPrimary.longitude = s.longitude;
    }
    if (!enrichedPrimary.isp && s.isp) enrichedPrimary.isp = s.isp;
  }

  const uniqueCountries = Array.from(
    new Set(
      geoSources
        .map((g) => g.countryCode?.toUpperCase())
        .filter((x): x is string => Boolean(x))
    )
  );

  // 归一化城市名比对（仅比较与主国家一致的源），避免 "Los Angeles (Downtown Los Angeles)" vs "Los Angeles" 误报分歧
  const normalizedCitiesMap = new Map<string, string>();
  let citySourceCount = 0;
  for (const g of matchingPrimaryCandidates) {
    if (g.city && g.city.trim()) {
      citySourceCount++;
      const norm = normalizeCityName(g.city);
      if (norm && !normalizedCitiesMap.has(norm)) {
        normalizedCitiesMap.set(norm, g.city.trim());
      }
    }
  }
  const uniqueNormalizedCities = Array.from(normalizedCitiesMap.keys());

  // 安全读取并行工作区 datasets-ipv6 扩展的可选离线属性（确保独立 worktree 零类型报错）
  const offlineCloud = offline.cloud as OfflineLookupResult['cloud'] & {
    isWarp?: boolean;
  };
  const offlineRisk = offline.risk as OfflineLookupResult['risk'] & {
    inBlocklistDe?: boolean;
  };

  const isPublicAnycastDns = PUBLIC_ANYCAST_DNS_IPS.has(parsed.normalized);
  const isRelay = Boolean(offlineCloud.isRelay);
  // Cloudflare WARP 出口必须从普通 CDN Anycast 豁免中彻底剥离
  const isWarp =
    !isPublicAnycastDns &&
    !isRelay &&
    Boolean(offlineCloud.isWarp || online?.isWarp);
  const isAnycastInfra =
    isPublicAnycastDns ||
    (!isWarp &&
      (knownAsn?.kind === 'cdn' ||
        (offlineCloud.isCdnEdge && knownAsn?.kind !== 'vps_dirty')));

  const sourceCount = geoSources.length;
  const outlierSources = winningCountry
    ? geoSources.filter((s) => s.countryCode?.toUpperCase() !== winningCountry)
    : [];
  // 当 >=3 源中主流共识占多数（>=2 票）且仅单个低权重免费库（DB-IP Lite）滞后偏离时，视为单库更新滞后，不按严重跨区广播扣分
  const isSingleFreeDbLag =
    sourceCount >= 3 &&
    Boolean(winningStats && winningStats.count >= 2) &&
    outlierSources.length === 1 &&
    getGeoSourcePriority(outlierSources[0].source) <= 1;

  const hasCountryDiscrepancy =
    sourceCount >= 2 && uniqueCountries.length > 1 && !isSingleFreeDbLag;
  const hasCityDiscrepancy =
    !hasCountryDiscrepancy &&
    !isSingleFreeDbLag &&
    citySourceCount >= 2 &&
    uniqueNormalizedCities.length > 1;
  const discrepancyLevel: GeoDiscrepancyLevel = hasCountryDiscrepancy
    ? 'country'
    : hasCityDiscrepancy
      ? 'city'
      : 'none';
  const hasDiscrepancy = discrepancyLevel !== 'none';

  let discrepancyNote: string | null = null;
  if (isSingleFreeDbLag && winningCountry) {
    const outlier = outlierSources[0];
    const outCc = outlier.countryCode?.toUpperCase() ?? '';
    discrepancyNote = `主流地理库一致指向 ${countryCodeToZh(winningCountry) ?? winningCountry}(${winningCountry})，仅 ${outlier.source} 显示为 ${countryCodeToZh(outCc) ?? outCc}(${outCc})（常见于免费库更新滞后，不计跨区扣分）`;
  } else if (hasCountryDiscrepancy) {
    discrepancyNote = isAnycastInfra
      ? `该 IP 为全球 Anycast 共享基础设施，各库定位到不同节点（${uniqueCountries
          .map((c) => `${countryCodeToZh(c) ?? c}(${c})`)
          .join(' / ')}）属正常现象`
      : `不同地理库对国家定位存在分歧（${uniqueCountries
          .map((c) => `${countryCodeToZh(c) ?? c}(${c})`)
          .join(' vs ')}），常见于跨区广播或租赁网段`;
  } else if (hasCityDiscrepancy) {
    const cityDisplay = Array.from(normalizedCitiesMap.values())
      .map((c) => c.replace(/\s*[(\uff08][^)\uff09]*[)\uff09]/g, '').trim())
      .join(' vs ');
    discrepancyNote = `各库国家一致（${
      enrichedPrimary.countryName ?? enrichedPrimary.countryCode
    }），仅城市细粒度定位存在差异（${cityDisplay}），属正常现象，不影响纯净度分`;
  }

  const geo: GeoComparison = {
    primary: enrichedPrimary,
    sources: geoSources,
    sourceCount,
    citySourceCount,
    discrepancyLevel,
    hasDiscrepancy,
    discrepancyNote,
  };

  // -------------------------------------------------------------------------
  // 3. 原生 vs 广播判定（Anycast 基础设施明确豁免单点判定）
  // -------------------------------------------------------------------------
  const registeredCountry =
    offline.registeredCountry?.toUpperCase() ??
    offline.asn.country?.toUpperCase() ??
    null;
  const locatedCountry = enrichedPrimary.countryCode?.toUpperCase() ?? null;
  let nativeCheck: NativeCheck;

  if (isAnycastInfra) {
    nativeCheck = {
      status: 'unknown',
      label: '无法判定',
      registeredCountry,
      locatedCountry,
      note: '该 IP 属于全球 Anycast 共享基础设施（公共 DNS/CDN 边缘），在全球多地同时宣告，不适用单坐标原生/广播判定。',
      source: 'Anycast 基础设施规则 + RIR 登记库',
    };
  } else if (registeredCountry && locatedCountry) {
    if (registeredCountry === locatedCountry) {
      nativeCheck = {
        status: 'native',
        label: '疑似原生',
        registeredCountry,
        locatedCountry,
        note: `RIR 登记国（${countryCodeToZh(registeredCountry) ?? registeredCountry}）与地理定位国一致。注意：一致不等于一定原生，部分跨国云/租赁段也可能在当地注册。`,
        source: offline.registeredCountry
          ? 'RIR Delegated 离线登记库'
          : 'ipverse ASN 登记国',
      };
    } else {
      nativeCheck = {
        status: 'broadcast',
        label: '广播 IP',
        registeredCountry,
        locatedCountry,
        note: `RIR 登记国为 ${countryCodeToZh(registeredCountry) ?? registeredCountry}（${registeredCountry}），实际定位在 ${countryCodeToZh(locatedCountry) ?? locatedCountry}（${locatedCountry}），属于跨区广播/租赁 IP。`,
        source: offline.registeredCountry
          ? 'RIR Delegated 离线登记库'
          : 'ipverse ASN 登记国',
      };
    }
  } else {
    nativeCheck = {
      status: 'unknown',
      label: '无法判定',
      registeredCountry,
      locatedCountry,
      note: '缺少登记国或定位国数据，无法比较原生/广播状态（注：即使一致也不等于一定原生）。',
      source: 'RIR Delegated 离线登记库',
    };
  }

  // -------------------------------------------------------------------------
  // 4. 风险旗标、DNSBL 精确码表解析与正交判型（WARP 剥离 / 伪家宽一票否决 / 住宅代理池隔离）
  // -------------------------------------------------------------------------
  interface ResolvedDnsblHit {
    zoneId: string | null;
    name: string;
    category: DnsblCategory;
    deltaWeight: number;
    canCap: boolean;
    exemptOnAccessSingle: boolean;
    includeInAiActiveBlacklist: boolean;
    meaning: string;
    hasZenXbl?: boolean;
  }

  const resolvedDnsblHits: ResolvedDnsblHit[] = [];
  const rawDnsblResults = online?.dnsblResults;
  const rawListedDnsblNames: string[] = [];
  let hasZenDrop = false;

  if (Array.isArray(rawDnsblResults) && rawDnsblResults.length > 0) {
    for (const r of rawDnsblResults) {
      if (r.status !== 'listed') continue;
      const rawCodes =
        Array.isArray(r.codes) && r.codes.length > 0
          ? r.codes.map((c) => c.trim()).filter(Boolean)
          : r.code
            ? [r.code.trim()]
            : undefined;
      const isSpamhausZen =
        r.zoneId === 'spamhaus_zen' ||
        r.zoneId === 'zen.spamhaus.org' ||
        r.name.toLowerCase().includes('spamhaus');
      const hitDisplayName = r.name || (isSpamhausZen ? 'Spamhaus ZEN' : r.zoneId);
      if (hitDisplayName && !rawListedDnsblNames.includes(hitDisplayName)) {
        rawListedDnsblNames.push(hitDisplayName);
      }

      // Spamhaus ZEN 127.0.0.9 (DROP) 剥离并入 spamhaus_drop 去重通道，避免与离线 DROP 重复扣分
      let codesForResolution = rawCodes;
      if (isSpamhausZen && rawCodes && rawCodes.includes('127.0.0.9')) {
        hasZenDrop = true;
        codesForResolution = rawCodes.filter((c) => c !== '127.0.0.9');
        if (codesForResolution.length === 0) {
          continue;
        }
      }

      const resolved = resolveDnsblZoneRules(
        r.zoneId || r.name,
        codesForResolution,
      );
      const hasZenXbl = Boolean(
        resolved.zoneId === 'spamhaus_zen' &&
          resolved.matchedRules.some((m) => /^127\.0\.0\.[4-7]$/.test(m.code)),
      );
      resolvedDnsblHits.push({
        zoneId: resolved.zoneId ?? r.zoneId,
        name: r.name || resolved.name,
        category: resolved.category,
        deltaWeight: resolved.deltaWeight,
        canCap: resolved.canCap,
        exemptOnAccessSingle: resolved.exemptOnAccessSingle,
        includeInAiActiveBlacklist: resolved.includeInAiActiveBlacklist,
        meaning: isSpamhausZen
          ? resolved.meaning
          : r.meaning || resolved.meaning,
        hasZenXbl,
      });
    }
  } else if (Array.isArray(online?.dnsblHits) && online.dnsblHits.length > 0) {
    const seenHitNames = new Set<string>();
    for (const hitName of online.dnsblHits) {
      if (!hitName || seenHitNames.has(hitName)) continue;
      seenHitNames.add(hitName);
      rawListedDnsblNames.push(hitName);
      const resolved = resolveDnsblZoneRules(hitName);
      resolvedDnsblHits.push({
        zoneId: resolved.zoneId,
        name: hitName,
        category: resolved.category,
        deltaWeight: resolved.deltaWeight,
        canCap: resolved.canCap,
        exemptOnAccessSingle: resolved.exemptOnAccessSingle,
        includeInAiActiveBlacklist: resolved.includeInAiActiveBlacklist,
        meaning: resolved.meaning,
      });
    }
  }

  const torDnsblHits = resolvedDnsblHits.filter((h) => h.category === 'tor_exit');
  const policyInfoDnsblHits = resolvedDnsblHits.filter(
    (h) => h.category === 'policy_info',
  );
  // 彻底过滤 policy_info（如 Spamhaus PBL .10/.11 及降级未知码）：永不扣分、不置滥用、不阻断单邮件策略豁免
  const nonTorDnsblHits = resolvedDnsblHits.filter(
    (h) => h.category !== 'tor_exit' && h.category !== 'policy_info',
  );
  const hasOnlineTorDnsbl = !isAnycastInfra && torDnsblHits.length > 0;
  const effectiveInSpamhausDrop = Boolean(
    offline.risk.inSpamhausDrop || (!isAnycastInfra && hasZenDrop),
  );
  const effectiveInBlocklistDe = Boolean(offlineRisk.inBlocklistDe);
  const hasZenXbl =
    !isAnycastInfra && !isRelay && nonTorDnsblHits.some((h) => h.hasZenXbl);

  const kw = matchAsnOrgKeywords(asnOrg);
  const externalSources = online?.externalConsensus?.sources ?? [];

  // 1) Tor 链路（打通外部源 torVotes / flags.includes('tor')，保留 Anycast 保护）
  const externalTorVotes = externalSources.filter(
    (s) => s.status === 'hit' && s.flags.includes('tor'),
  );
  const hasExternalTorVote =
    (online?.externalConsensus?.torVotes ?? 0) >= 1 || externalTorVotes.length > 0;
  const isTor = Boolean(
    offline.risk.isTorExit ||
      (!isAnycastInfra && (online?.isTor || hasExternalTorVote)) ||
      hasOnlineTorDnsbl,
  );

  // 2) VPN 链路：对 proxycheck 严格要求带厂商名，防泛标 VPN/66 经任何途径进入判型/计分
  const isOfflineVpn = Boolean(offlineCloud.isVpn);
  const ownVpnEntry = offline.ownLibrary?.vpnEntry?.matched
    ? offline.ownLibrary.vpnEntry
    : null;
  const isOwnVpnEntry = Boolean(ownVpnEntry);

  const validExternalVpnVotes = externalSources.filter((s) => {
    if (s.status !== 'hit' || !s.flags.includes('vpn')) return false;
    if (isProxycheckVote(s)) {
      return Boolean(s.vpnService?.trim() || online?.vpnService?.trim());
    }
    return true;
  });
  const hasExternalVpnVote =
    externalSources.length > 0
      ? validExternalVpnVotes.length > 0
      : (online?.externalConsensus?.vpnVotes ?? 0) >= 1;

  // 若 online.isVpn 仅来自无厂商名的 proxycheck 泛标，主站侧同样防御屏蔽
  const onlyProxycheckWithoutVendor =
    externalSources.length > 0 &&
    externalSources.every((s) => isProxycheckVote(s) || s.status !== 'hit') &&
    validExternalVpnVotes.length === 0 &&
    !online?.vpnService?.trim();
  const effectiveOnlineVpn = Boolean(online?.isVpn && !onlyProxycheckWithoutVendor);

  // 3) 外部代理提示（SOCKS / HTTP / Compromised Server）：首月只提示不计分，绝不进入 isProxy / proxyVotes
  const voteProxyHintSource = externalSources.find(
    (s) => typeof s.proxyHintType === 'string' && s.proxyHintType.trim().length > 0,
  );
  const proxyHint: ExternalProxyHint | null = online?.proxyHint
    ? {
        source: online.proxyHint.source,
        type: online.proxyHint.type,
        observedAt: online.proxyHint.observedAt,
      }
    : voteProxyHintSource
      ? {
          source: voteProxyHintSource.id || voteProxyHintSource.label,
          type: voteProxyHintSource.proxyHintType!.trim(),
          observedAt: voteProxyHintSource.observedAt,
        }
      : null;

  const validExternalProxyVotes = externalSources.filter((s) => {
    if (s.status !== 'hit' || !s.flags.includes('proxy')) return false;
    // proxycheck 代理标记首月不进计分 proxyVotes
    if (isProxycheckVote(s) || Boolean(s.proxyHintType?.trim())) return false;
    return true;
  });
  const hasExternalProxyVote =
    externalSources.length > 0
      ? validExternalProxyVotes.length > 0
      : (online?.externalConsensus?.proxyVotes ?? 0) >= 1;

  const onlyProxycheckProxyHint =
    Boolean(proxyHint) &&
    proxyHint!.source.toLowerCase().includes('proxycheck') &&
    validExternalProxyVotes.length === 0 &&
    (externalSources.length > 0 ||
      Boolean(online?.source?.toLowerCase().includes('proxycheck')));
  const effectiveOnlineProxy = Boolean(online?.isProxy && !onlyProxycheckProxyHint);

  const hasExternalAbuserVote = (online?.externalConsensus?.abuserVotes ?? 0) >= 2;

  // 4) avastel 1 天名单：独立非计分提示字段，绝不复用 isBotProxy / isProxy
  const avastel1d: Avastel1dHint | null =
    offline.risk.avastel1d && offline.risk.avastel1d.matched
      ? {
          matched: true,
          source: 'avastel_1d',
          lastObserved: offline.risk.avastel1d.lastObserved,
        }
      : null;

  const isCommercialProxyAsn =
    !isAnycastInfra &&
    !isRelay &&
    !isWarp &&
    (knownAsn?.kind === 'proxy' || kw.isProxyOrg);
  const isVpnBackboneAsn =
    !isAnycastInfra &&
    !isRelay &&
    !isWarp &&
    !isCommercialProxyAsn &&
    (knownAsn?.kind === 'vpn' || kw.isVpnOrg);
  const isVpn =
    !isAnycastInfra &&
    !isRelay &&
    Boolean(
      isOfflineVpn ||
        isOwnVpnEntry ||
        (!isWarp && (effectiveOnlineVpn || hasExternalVpnVote)),
    );
  const hasNonWarpNonXblProxySignal =
    !isAnycastInfra &&
    !isRelay &&
    !isWarp &&
    Boolean(
      isCommercialProxyAsn ||
        effectiveOnlineProxy ||
        offline.risk.isBotProxy ||
        hasExternalProxyVote,
    );
  const isProxy =
    !isAnycastInfra &&
    !isRelay &&
    Boolean(isWarp || hasZenXbl || hasNonWarpNonXblProxySignal);
  const dnsblHits =
    rawListedDnsblNames.length > 0
      ? rawListedDnsblNames
      : resolvedDnsblHits.map((h) => h.name);
  const hasOfflineMalicious =
    offline.risk.ipsumHits > 0 ||
    offline.risk.inBitwire ||
    effectiveInBlocklistDe ||
    effectiveInSpamhausDrop ||
    offline.asn.inAsnDrop ||
    offline.risk.isBotProxy ||
    isTor ||
    isVpn ||
    isProxy;
  const isBot = Boolean(online?.isBot || offline.risk.isBotProxy);
  const isBogon = Boolean(parsed.isBogon || online?.isBogon);

  const ipverseCat = effectiveAsnCategory?.trim().toLowerCase() ?? null;
  const ipverseRole = offline.asn.networkRole?.trim().toLowerCase() ?? null;
  const ipverseType = mapIpverseCategoryToType(effectiveAsnCategory);
  const onlineCompanyType = mapIpverseCategoryToType(online?.companyType);
  const backboneTransit = getBackboneTransitAsn(asnNum);

  const ptrRaw = input.ptr ?? null;
  const ptrEval =
    ptrRaw && ptrRaw.status === 'found'
      ? evaluatePtrResidentialEvidence(asnNum, ptrRaw.hostname, ptrRaw.forwardConfirmed)
      : { ownershipVerified: false, reason: '' };
  const ptrInfo: PtrInfo = ptrRaw
    ? {
        status: ptrRaw.status,
        hostname: ptrRaw.hostname,
        forwardConfirmed: ptrRaw.forwardConfirmed,
        ownershipVerified: ptrEval.ownershipVerified,
        ...(ptrRaw.queriedAt ? { queriedAt: ptrRaw.queriedAt } : {}),
        ...(ptrRaw.source ? { source: ptrRaw.source } : {}),
        ...(ptrRaw.template !== undefined ? { template: ptrRaw.template } : {}),
        ...(ptrRaw.keywordHits !== undefined ? { keywordHits: ptrRaw.keywordHits } : {}),
      }
    : {
        status: 'not_queried',
        hostname: null,
        forwardConfirmed: false,
        ownershipVerified: false,
      };

  // 正交识别：强托管反证（一票否决伪家宽）、已核验租赁主体（D3 ②）与子段外租（subleaseInfo）
  const registry = online?.registry ?? null;
  const regDirectName = registry?.directRegistrant?.name ?? null;
  const regCloudMatch =
    registry?.status === 'ok'
      ? registry.curatedMatch?.list === 'cloud_hosting'
        ? registry.curatedMatch
        : matchCuratedCloudHostingOrg(regDirectName)
      : null;
  const ownCuratedLeasing =
    registry?.status === 'ok' ? matchCuratedLeasingEntity(regDirectName) : null;
  const regLeasingMatch =
    registry?.status === 'ok'
      ? ownCuratedLeasing
        ? {
            list: 'ip_leasing' as const,
            entry: ownCuratedLeasing.target,
            source: `自有库已核验租赁名单 (${ownCuratedLeasing.license})`,
          }
        : registry.curatedMatch?.list === 'ip_leasing'
          ? registry.curatedMatch
          : matchCuratedIpLeasingOrg(regDirectName)
      : null;
  const inCuratedLeasingEntity = Boolean(regLeasingMatch);
  const curatedLeasingEntityName = regLeasingMatch?.entry ?? null;
  const netnameBreakdown =
    registry?.status === 'ok'
      ? extractRdapKeywordBreakdown(registry.name, [])
      : null;
  const mergedRegistryTags =
    registry?.status === 'ok' && netnameBreakdown
      ? mergeRegistryKeywordTags(registry.keywordTags, netnameBreakdown.keywordTags)
      : null;
  const nameHostingKeywords = Array.from(
    new Set([
      ...(registry?.status === 'ok'
        ? (registry.nameHostingKeywords ?? [])
        : []),
      ...(netnameBreakdown?.nameHostingKeywords ?? []),
    ]),
  );
  const hasFixedBroadbandAccessTag = Boolean(
    mergedRegistryTags?.access.some((tag) =>
      FIXED_BROADBAND_ACCESS_TAGS.has(tag),
    ),
  );
  // 网段名(netname)本身含机房词时可直接认定机房；
  // 仅备注(remarks)含机房词时，若命中 STATIC 或已通过宽带 PTR FCrDNS 归属验证则不单独反翻为机房
  const hasNameHostingKeywords = nameHostingKeywords.length > 0;
  const hasRemarkOnlyHostingKeywords = Boolean(
    mergedRegistryTags &&
      mergedRegistryTags.hosting.length > 0 &&
      !hasNameHostingKeywords &&
      mergedRegistryTags.static.length === 0 &&
      !ptrInfo.ownershipVerified,
  );
  const hasRegistryHostingKeywords =
    hasNameHostingKeywords || hasRemarkOnlyHostingKeywords;
  // 仅允许目标自身 FCrDNS 已正向回验的 PTR 触发机房后缀一票否决（严禁用邻居或未回验 PTR 否决目标）
  const hostingPtrMatch =
    ptrInfo.status === 'found' && ptrInfo.forwardConfirmed && ptrInfo.hostname
      ? matchCuratedHostingPtrSuffix(ptrInfo.hostname)
      : null;
  const externalDatacenterEvidence =
    (online?.isDatacenter === true ||
      (online?.externalConsensus?.hostingVotes ?? 0) >= 2) &&
    !ptrInfo.ownershipVerified;

  // 宽泛云词（如 CLOUD）在宽带运营商子段转租公司名中非常常见（例如 WISDOM-CLOUD），
  // 若作为唯一反证不直接把宽带运营商强翻成机房；而明确机房/VPS/匿名出口词仍属于强反证。
  const WEAK_BROADBAND_HOSTING_KEYWORDS = new Set(['CLOUD']);
  const strongRegistryHostingKeywords =
    hasRegistryHostingKeywords && mergedRegistryTags
      ? mergedRegistryTags.hosting.filter(
          (kwToken) => !WEAK_BROADBAND_HOSTING_KEYWORDS.has(kwToken.toUpperCase()),
        )
      : [];
  const hasStrongRegistryHostingKeywords = strongRegistryHostingKeywords.length > 0;
  const hasWeakOnlyRegistryHostingKeywords =
    hasRegistryHostingKeywords && !hasStrongRegistryHostingKeywords;

  const asnCuratedHostingMatch =
    !backboneTransit && !isRelay ? matchCuratedCloudHostingOrg(asnOrg) : null;

  const isBroadbandBgpAsn =
    !backboneTransit &&
    !isRelay &&
    !asnCuratedHostingMatch &&
    (knownAsn?.kind === 'residential' ||
      (knownAsn?.kind !== 'cloud' &&
        knownAsn?.kind !== 'vps_dirty' &&
        knownAsn?.kind !== 'cdn' &&
        knownAsn?.kind !== 'vpn' &&
        knownAsn?.kind !== 'proxy' &&
        knownAsn?.kind !== 'mobile' &&
        (ipverseCat === 'isp' ||
          ipverseCat === 'residential' ||
          kw.isResidentialIsp)));

  // 汇总除“弱 RDAP 关键词(CLOUD)”外的全部强机房/托管反证，确保离线云库、
  // companyType=datacenter、强机房关键词(VPS/DATACENTER/HOSTING 等) 均不丢失 75 封顶。
  const hasOtherDatacenterEvidence = Boolean(
    isWarp ||
      offlineCloud.isDatacenter ||
      isOfflineVpn ||
      ipverseType === 'datacenter' ||
      onlineCompanyType === 'datacenter',
  );

  // 当 BGP ASN 属于宽带运营商，且仅凭 RDAP 网段名/备注命中宽泛词（如 CLOUD），
  // 并无已知托管商名单、强机房关键词、机房 PTR、外部机房共识或离线云库反证时，
  // 不直接强翻为数据中心，而是归入运营商网络（isp_unverified），温和轻扣并明确标注。
  const hasKeywordOnlyBroadbandSublease = Boolean(
    !isRelay &&
      isBroadbandBgpAsn &&
      hasWeakOnlyRegistryHostingKeywords &&
      !regCloudMatch &&
      !hostingPtrMatch &&
      !externalDatacenterEvidence &&
      !hasOtherDatacenterEvidence,
  );

  const hasStrongHostingCounterEvidence =
    !isRelay &&
    Boolean(
      regCloudMatch ||
        hasStrongRegistryHostingKeywords ||
        (!isBroadbandBgpAsn && hasRegistryHostingKeywords) ||
        hostingPtrMatch ||
        externalDatacenterEvidence ||
        (isBroadbandBgpAsn && hasOtherDatacenterEvidence),
    );

  const rdapSameIsp =
    registry?.status === 'ok' && regDirectName && asnOrg
      ? areSameIspOrg(asnOrg, regDirectName)
      : { matched: false, via: null };
  const rdapNativeIspVerified = Boolean(
    isBroadbandBgpAsn &&
      registry?.status === 'ok' &&
      !registry.rwhoisHint &&
      !hasStrongHostingCounterEvidence &&
      !hasKeywordOnlyBroadbandSublease &&
      rdapSameIsp.matched,
  );

  const regDirectCloudMatch =
    registry?.status === 'ok' ? matchCuratedCloudHostingOrg(regDirectName) : null;
  const sameByCuratedCloud = Boolean(
    !isBroadbandBgpAsn &&
      asnCuratedHostingMatch &&
      (regDirectCloudMatch || regCloudMatch) &&
      asnCuratedHostingMatch.entry === (regDirectCloudMatch?.entry ?? regCloudMatch?.entry),
  );
  const rdapSameOrg = rdapSameIsp.matched || sameByCuratedCloud;

  let subleaseInfo: SubleaseInfo | null = null;
  let isSubleased = false;
  if (hasStrongHostingCounterEvidence && isBroadbandBgpAsn) {
    const evidenceParts: string[] = [];
    if (regCloudMatch) {
      evidenceParts.push(`RDAP 直接登记机构命中托管名单：${regCloudMatch.entry}`);
    } else if (hasStrongRegistryHostingKeywords) {
      evidenceParts.push(
        `RDAP 网段名/备注命中机房关键词：${strongRegistryHostingKeywords.join(', ')}`,
      );
    } else if (hasRegistryHostingKeywords && mergedRegistryTags) {
      evidenceParts.push(
        `RDAP 网段名/备注命中机房关键词：${mergedRegistryTags.hosting.join(', ')}`,
      );
    }
    if (hostingPtrMatch) {
      evidenceParts.push(
        `FCrDNS 已回验 PTR 命中机房后缀 .${hostingPtrMatch.suffix}（${hostingPtrMatch.provider}）`,
      );
    }
    if (externalDatacenterEvidence) {
      evidenceParts.push(
        `外部情报确认机房属性（${online?.source || '多源共识'}）且未通过宽带 PTR 验证`,
      );
    }
    if (offlineCloud.isDatacenter) {
      evidenceParts.push('离线云厂商/机房段库命中');
    } else if (onlineCompanyType === 'datacenter' || ipverseType === 'datacenter') {
      evidenceParts.push('外部/AS 元数据公司类型标记为机房 (hosting)');
    }
    subleaseInfo = {
      status: 'subleased_hosting',
      label: '运营商子段外租托管（伪双 ISP）',
      asnOrg,
      registrantOrg: regDirectName,
      evidence: evidenceParts.join('；'),
    };
    isSubleased = true;
  } else if (hasKeywordOnlyBroadbandSublease) {
    const kwList = mergedRegistryTags?.hosting.join(', ') || 'CLOUD';
    if (regDirectName && asnOrg && !rdapSameOrg) {
      subleaseInfo = {
        status: 'subleased_org',
        label: '运营商网络 · 子段外租（异机构登记）',
        asnOrg,
        registrantOrg: regDirectName,
        evidence: `BGP 归属宽带运营商（${asnOrg}），子段登记在 ${regDirectName}（网段名/备注含 ${kwList}），仍属运营商网络体系`,
      };
      isSubleased = true;
    } else if (regDirectName && rdapSameOrg) {
      subleaseInfo = {
        status: 'single_org',
        label: '运营商自营网段（含云/扩展标识）',
        asnOrg,
        registrantOrg: regDirectName,
        evidence: `RDAP 直接登记机构与宽带运营商（${asnOrg ?? 'ISP'}）一致，网段名/备注含 ${kwList}，暂按运营商网络轻度区分`,
      };
    } else {
      subleaseInfo = {
        status: 'unknown',
        label: regDirectName
          ? '运营商网段（含云/扩展标识，ASN 机构缺失）'
          : '运营商网段（含云/扩展标识，登记主体缺失）',
        asnOrg,
        registrantOrg: regDirectName,
        evidence: regDirectName
          ? `BGP 归属宽带运营商（ASN 机构名缺失），子段登记在 ${regDirectName}（网段名/备注含 ${kwList}），按运营商网络轻度区分`
          : `BGP 归属宽带运营商（${asnOrg ?? 'ISP'}），网段名/备注含 ${kwList} 且未返回独立登记主体，按运营商网络轻度区分`,
      };
    }
  } else if (rdapNativeIspVerified) {
    subleaseInfo = {
      status: 'native_isp',
      label: '原生宽带运营商自营网段',
      asnOrg,
      registrantOrg: regDirectName,
      evidence: rdapSameIsp.canonicalName
        ? `RDAP 直接登记机构与 ASN 同属 ${rdapSameIsp.canonicalName}`
        : 'RDAP 直接登记机构与 ASN 机构名称一致',
    };
  } else if (registry?.status === 'ok' && regDirectName && asnOrg) {
    if (!rdapSameOrg) {
      subleaseInfo = {
        status: 'subleased_org',
        label: '网段登记机构与 ASN 主体不一致（异机构转租/分配）',
        asnOrg,
        registrantOrg: regDirectName,
        evidence: `ASN 机构与 RDAP 直接登记机构（${regDirectName}）不同`,
      };
      isSubleased = true;
    } else {
      subleaseInfo = {
        status: 'single_org',
        label: 'ASN 与网段登记归属同一机构',
        asnOrg,
        registrantOrg: regDirectName,
        evidence: sameByCuratedCloud && asnCuratedHostingMatch
          ? `ASN 与 RDAP 直接登记机构均归属 ${asnCuratedHostingMatch.entry}`
          : 'RDAP 直接登记机构与 ASN 机构一致',
      };
    }
  } else if (registry) {
    subleaseInfo = {
      status: 'unknown',
      label: '网段归属暂无法核实',
      asnOrg,
      registrantOrg: regDirectName,
      evidence: registry.reason || '注册局未返回可比对的直接登记机构',
    };
  }

  const cloudProvider = isRelay
    ? 'Apple iCloud Private Relay'
    : isWarp
      ? 'Cloudflare WARP'
      : knownAsn &&
          (knownAsn.kind === 'cloud' ||
            knownAsn.kind === 'vps_dirty' ||
            knownAsn.kind === 'cdn' ||
            knownAsn.kind === 'vpn' ||
            knownAsn.kind === 'proxy')
        ? knownAsn.provider
        : normalizeProviderName(
            regCloudMatch?.entry ??
              hostingPtrMatch?.provider ??
              asnCuratedHostingMatch?.entry ??
              online?.datacenterName ??
              (offlineCloud.matched && !isOfflineVpn ? offlineCloud.provider : null),
          );

  const primaryExternalVpnVote = validExternalVpnVotes[0] ?? null;
  let vpnLabelKind: VpnLabelKind | null = null;
  let vpnProviderSource: string | null = null;
  let vpnProvider: string | null = null;

  if (isOfflineVpn) {
    vpnLabelKind = 'verified_exit';
    vpnProviderSource = 'own_list';
    vpnProvider = offlineCloud.provider ?? online?.vpnService ?? null;
  } else if (isOwnVpnEntry) {
    vpnLabelKind = 'server_entry';
    vpnProviderSource = 'own_library';
    vpnProvider = ownVpnEntry?.provider ?? online?.vpnService ?? null;
  } else if (isVpn) {
    vpnLabelKind =
      primaryExternalVpnVote?.vpnRole ?? online?.vpnRole ?? 'external_labeled';
    vpnProvider =
      primaryExternalVpnVote?.vpnService?.trim() ||
      online?.vpnService?.trim() ||
      null;
    vpnProviderSource =
      online?.vpnServiceSource?.trim() ||
      primaryExternalVpnVote?.id ||
      (online?.source || 'external');
  } else if (isRelay) {
    vpnProvider = 'Apple iCloud Private Relay';
  } else if (knownAsn?.kind === 'vpn') {
    vpnProvider = knownAsn.provider;
  }

  let ipType: IpType = 'unknown';
  let ipTypeReasonCode: IpTypeReasonCode = 'unknown';
  let ipTypeSource = '综合推断';

  const isConfirmedMobile =
    !isRelay &&
    !isWarp &&
    !hasStrongHostingCounterEvidence &&
    (Boolean(online?.isMobile) || knownAsn?.kind === 'mobile');

  const isConfirmedDatacenter =
    !isRelay &&
    (isWarp ||
      hasStrongHostingCounterEvidence ||
      Boolean(asnCuratedHostingMatch) ||
      (Boolean(online?.isDatacenter) && !ptrInfo.ownershipVerified) ||
      offlineCloud.isDatacenter ||
      isOfflineVpn ||
      ipverseType === 'datacenter' ||
      onlineCompanyType === 'datacenter' ||
      knownAsn?.kind === 'cloud' ||
      knownAsn?.kind === 'vps_dirty' ||
      knownAsn?.kind === 'cdn' ||
      knownAsn?.kind === 'vpn' ||
      knownAsn?.kind === 'proxy');

  if (isRelay) {
    ipType = 'business';
    ipTypeReasonCode = 'apple_private_relay';
    ipTypeSource = 'Apple Private Relay 官方出口段';
  } else if (isWarp) {
    ipType = 'datacenter';
    ipTypeReasonCode = 'known_datacenter';
    ipTypeSource = offlineCloud.isWarp
      ? 'Cloudflare WARP 出口段库'
      : online?.source || 'Cloudflare WARP 在线识别';
  } else if (isConfirmedMobile) {
    ipType = 'mobile';
    ipTypeReasonCode = 'known_mobile';
    ipTypeSource = online?.isMobile ? online.source : '已知移动运营商 ASN';
  } else if (isConfirmedDatacenter) {
    ipType = 'datacenter';
    ipTypeReasonCode =
      !hasStrongHostingCounterEvidence &&
      !asnCuratedHostingMatch &&
      !online?.isDatacenter &&
      !offlineCloud.isDatacenter &&
      !isOfflineVpn &&
      !knownAsn &&
      (ipverseType === 'datacenter' || onlineCompanyType === 'datacenter')
        ? 'ipverse_category'
        : 'known_datacenter';
    ipTypeSource = regCloudMatch
      ? `RDAP 直接登记机构 (${regCloudMatch.entry})`
      : hasRegistryHostingKeywords
        ? 'RDAP 网段机房关键词'
        : hostingPtrMatch
          ? `FCrDNS 机房 PTR (${hostingPtrMatch.provider})`
          : asnCuratedHostingMatch
            ? `受控机房/代理商名单 (${asnCuratedHostingMatch.entry})`
            : online?.isDatacenter
              ? `${online.source}${offlineCloud.matched ? ' + 离线云段库' : ''}`
              : offlineCloud.matched
                ? '离线云厂商/机房库 (detect-radar / rezmoss)'
                : ipverseType === 'datacenter' || onlineCompanyType === 'datacenter'
                  ? 'ipverse/as-metadata'
                  : 'ASN 机房特征库';
  } else if (backboneTransit) {
    ipType = 'business';
    ipTypeReasonCode = 'backbone_transit';
    ipTypeSource = `骨干转接网络 ASN 库 (${backboneTransit.source})`;
  } else if (knownAsn?.kind === 'residential') {
    if (
      hasKeywordOnlyBroadbandSublease ||
      ((subleaseInfo?.status === 'subleased_org' ||
        registry?.curatedMatch?.list === 'ip_leasing') &&
        !ptrInfo.ownershipVerified &&
        !hasFixedBroadbandAccessTag)
    ) {
      ipType = 'isp_unverified';
      ipTypeReasonCode = 'isp_unverified';
      ipTypeSource = hasKeywordOnlyBroadbandSublease
        ? `${knownAsn.provider} · 运营商网段（含云/外租标识）`
        : `${knownAsn.provider} · 疑似转租/未验证子段`;
    } else {
      ipType = 'residential';
      ipTypeReasonCode = 'known_residential_whitelist';
      ipTypeSource = '已知宽带运营商 ASN';
    }
  } else if (ipverseType === 'education' || onlineCompanyType === 'education') {
    ipType = 'education';
    ipTypeReasonCode = 'ipverse_category';
    ipTypeSource = 'ipverse/as-metadata';
  } else if (ipverseType === 'government' || onlineCompanyType === 'government') {
    ipType = 'government';
    ipTypeReasonCode = 'ipverse_category';
    ipTypeSource = 'ipverse/as-metadata';
  } else if (ipverseType === 'mobile' || onlineCompanyType === 'mobile') {
    ipType = 'mobile';
    ipTypeReasonCode = 'ipverse_category';
    ipTypeSource = ipverseType === 'mobile' ? 'ipverse/as-metadata' : online?.source || '在线源';
  } else if (
    kw.isMobile &&
    ipverseType !== 'datacenter' &&
    !offlineCloud.isDatacenter &&
    !ptrInfo.ownershipVerified &&
    !hasFixedBroadbandAccessTag
  ) {
    ipType = 'mobile';
    ipTypeReasonCode = 'asn_keyword';
    ipTypeSource = 'ASN 机构特征';
  } else if (ptrInfo.ownershipVerified) {
    ipType = 'residential';
    ipTypeReasonCode = 'ptr_verified_residential';
    ipTypeSource = 'Cloudflare DoH PTR + FCrDNS 归属验证';
  } else if (
    ipverseCat === 'isp' &&
    ipverseRole === 'access_provider' &&
    rdapNativeIspVerified
  ) {
    // 严格收紧：仅当 RDAP 同步验证为同主体 native_isp 时才放行 access_provider 直通家宽
    ipType = 'residential';
    ipTypeReasonCode = 'isp_access_provider';
    ipTypeSource = 'ipverse/as-metadata + RDAP 原生归属验证';
  } else if (
    ipverseCat === 'isp' ||
    ipverseCat === 'residential' ||
    onlineCompanyType === 'residential'
  ) {
    ipType = 'isp_unverified';
    ipTypeReasonCode = 'isp_unverified';
    ipTypeSource =
      ipverseCat === 'isp' || ipverseCat === 'residential'
        ? 'ipverse/as-metadata (ISP · 未确认家庭接入)'
        : online?.source || '在线源';
  } else if (kw.isHosting && !kw.isResidentialIsp) {
    ipType = 'datacenter';
    ipTypeReasonCode = 'asn_keyword';
    ipTypeSource = 'ASN 机房特征库';
  } else if (ipverseType === 'business' || onlineCompanyType === 'business') {
    ipType = 'business';
    ipTypeReasonCode = 'ipverse_category';
    ipTypeSource = 'ipverse/as-metadata';
  } else if (kw.isResidentialIsp) {
    ipType = 'isp_unverified';
    ipTypeReasonCode = 'isp_unverified';
    ipTypeSource = 'ASN 机构特征（未确认家庭接入）';
  }

  // 记录进入 D3 判型微调前的原始类型，确保“首月不额外扣分”在所有路径上严格成立
  const ipTypeBeforeD3 = ipType;

  // 自有库人工确认 ISP 代理段（仅在明确入库时触发）
  if (
    offline.ownLibrary?.curatedIspProxyAsn?.matched &&
    (ipType === 'residential' || ipType === 'isp_unverified')
  ) {
    ipType = 'isp_unverified';
    ipTypeReasonCode = 'curated_isp_proxy_asn';
    ipTypeSource = `自有库人工确认 ISP 代理段 (${offline.ownLibrary.curatedIspProxyAsn.source})`;
  }

  // D3 ②：RDAP 直属登记主体命中已核验 IP 租赁名单 -> 运营商网络 · 疑似转租（首月不额外扣分）
  if (
    inCuratedLeasingEntity &&
    (ipType === 'residential' || ipType === 'isp_unverified')
  ) {
    ipType = 'isp_unverified';
    ipTypeReasonCode = 'curated_leasing_entity';
    ipTypeSource = `RDAP 直属登记主体命中已核验租赁名单（${curatedLeasingEntityName ?? 'IP 租赁商'}）`;
  }

  // D3 ①：本应判为住宅家宽但命中 Spamhaus ASN-DROP -> 降为运营商网络 · 未确认家宽（不改判机房或代理）
  if (ipType === 'residential' && offline.asn.inAsnDrop) {
    ipType = 'isp_unverified';
    ipTypeReasonCode = 'asn_drop_unverified';
    ipTypeSource = '所属 ASN 在 Spamhaus 高风险名单上（降为未确认家宽）';
  }

  const ipTypeLabel = resolveIpTypeLabel(ipType, ipTypeReasonCode);
  const isBackboneTransit = ipTypeReasonCode === 'backbone_transit';
  const isDatacenter = ipType === 'datacenter';
  const isMobile = ipType === 'mobile';
  const isMobileOrCgnat =
    isMobile || offline.asn.networkRole?.trim().toLowerCase() === 'cgnat';
  const isAccessNetwork =
    ipType === 'residential' || ipType === 'mobile' || ipType === 'isp_unverified';
  const isDirtyVps = knownAsn?.kind === 'vps_dirty';
  const isResidentialProxy = Boolean(ipType === 'residential' && isProxy);

  // 移动蜂窝与 CGNAT 共享出口命中 DroneBL 不归责给当前用户（计 0 分提示）
  const mobileDroneblExemptHits: ResolvedDnsblHit[] =
    !isAnycastInfra && isMobileOrCgnat
      ? nonTorDnsblHits.filter((h) => h.zoneId === 'dronebl')
      : [];
  const remainingNonTorDnsblHits: ResolvedDnsblHit[] =
    !isAnycastInfra && isMobileOrCgnat
      ? nonTorDnsblHits.filter((h) => h.zoneId !== 'dronebl')
      : nonTorDnsblHits;

  // 仅住宅/移动接入网段单命中 1 家邮件策略类 DNSBL（含 SpamCop / Barracuda / UCEPROTECT L1 / S5H / 0spam / JustSpam）且离线全清白时免扣分
  const isResidentialSingleDnsblExempt =
    remainingNonTorDnsblHits.length === 1 &&
    remainingNonTorDnsblHits[0].exemptOnAccessSingle &&
    isAccessNetwork &&
    !hasOfflineMalicious;
  const exemptMailPolicyHit = isResidentialSingleDnsblExempt
    ? remainingNonTorDnsblHits[0]
    : null;
  const effectiveDnsblEntries: ResolvedDnsblHit[] =
    !isAnycastInfra && !isResidentialSingleDnsblExempt
      ? remainingNonTorDnsblHits
      : [];
  const effectiveDnsblHits = effectiveDnsblEntries.map((h) => h.name);
  const effectiveDnsblAbuse = effectiveDnsblEntries.some(
    (h) => h.includeInAiActiveBlacklist,
  );
  // 显式尊重 online?.isAbuser === true（不再依赖易脆弱的 !online?.source?.includes('DNSBL') 字符串推断）
  const onlineExternalAbuser =
    online?.isAbuser === true || hasExternalAbuserVote;
  const isAbuser = Boolean(
    onlineExternalAbuser ||
      effectiveDnsblAbuse ||
      effectiveInSpamhausDrop ||
      offline.asn.inAsnDrop ||
      effectiveInBlocklistDe,
  );

  // 统一黑名单摘要（覆盖 engine.ts 全部实际扣分的黑名单源，消除首屏与账单口径不一致）
  const hasOnlineBlocklistDe = effectiveDnsblEntries.some(
    (h) => h.zoneId === 'blocklist_de',
  );
  const blacklistLabels: string[] = [];
  if (offline.risk.ipsumHits > 0) {
    blacklistLabels.push(`IPsum ${offline.risk.ipsumHits} 源`);
  }
  if (offline.risk.inBitwire) {
    blacklistLabels.push('Bitwire 出站');
  }
  if (effectiveInSpamhausDrop) {
    blacklistLabels.push('Spamhaus DROP');
  }
  if (offline.asn.inAsnDrop) {
    blacklistLabels.push('Spamhaus ASN-DROP');
  }
  if (offline.risk.isBotProxy) {
    blacklistLabels.push('Avastel 代理 Bot');
  }
  if (
    effectiveInBlocklistDe &&
    offline.risk.ipsumHits === 0 &&
    !hasOnlineBlocklistDe &&
    !isAnycastInfra
  ) {
    blacklistLabels.push('Blocklist.de 攻击源');
  }
  if (effectiveDnsblHits.length > 0) {
    blacklistLabels.push(`DNSBL(${effectiveDnsblHits.join('/')})`);
  }
  if (
    onlineExternalAbuser &&
    !isAnycastInfra &&
    !isProxy &&
    blacklistLabels.length === 0
  ) {
    blacklistLabels.push('外部滥用情报');
  }

  const blacklistHitCount = blacklistLabels.length;
  const blacklistSummary =
    blacklistHitCount > 0
      ? `命中 ${blacklistLabels.join(' · ')}`
      : isResidentialSingleDnsblExempt && exemptMailPolicyHit
        ? `本次查询名单未见高危命中（仅邮件列表 ${exemptMailPolicyHit.name} 提示）`
        : mobileDroneblExemptHits.length > 0
          ? `本次查询名单未见高危命中（移动/CGNAT 共享出口 ${mobileDroneblExemptHits.map((h) => h.name).join('/')} 提示）`
          : policyInfoDnsblHits.length > 0
            ? `本次查询名单未见恶意命中（仅策略提示 ${policyInfoDnsblHits.map((h) => h.name).join('/')}，不扣分）`
            : offline.risk.inBitwireInbound && !isAnycastInfra
              ? '命中 Bitwire 入站扫描记录'
              : '本次查询名单未见命中';

  const asnPollutionRate = offline.asn.pollutionRate;
  const effectiveAbuserScore = online?.abuserScore ?? asnPollutionRate;
  const effectiveAbuserLevel =
    online?.abuserLevel ??
    (asnPollutionRate !== null
      ? asnPollutionRate >= C.asnPollution.veryHigh.minRate
        ? 'Very High'
        : asnPollutionRate >= C.asnPollution.high.minRate
          ? 'High'
          : asnPollutionRate >= C.asnPollution.elevated.minRate
            ? 'Elevated'
            : asnPollutionRate >= 0.001
              ? 'Low'
              : 'Very Low'
      : null);

  const flags: RiskFlags = {
    ...(isAnycastInfra ? { infrastructureKind: isPublicAnycastDns ? 'public_dns' : 'anycast_cdn' } : {}),
    isTor,
    isVpn: isVpn || isVpnBackboneAsn,
    isProxy,
    isDatacenter,
    isMobile,
    isAbuser,
    isBot,
    isRelay,
    isBogon,
    isWarp,
    isSubleased,
    isResidentialProxy,
    ipsumHits: offline.risk.ipsumHits,
    inBitwire: offline.risk.inBitwire,
    inSpamhausDrop: effectiveInSpamhausDrop,
    inSpamhausDropOffline: Boolean(offline.risk.inSpamhausDrop),
    inAsnDrop: offline.asn.inAsnDrop,
    isBotProxy: offline.risk.isBotProxy,
    dnsblHits,
    effectiveDnsblHits,
    blacklistHitCount,
    blacklistSummary,
    abuserScore: effectiveAbuserScore,
    abuserLevel: effectiveAbuserLevel,
    cloudProvider,
    vpnProvider,
    vpnProviderSource,
    vpnLabelKind,
    avastel1d,
    proxyHint,
    inCuratedLeasingEntity,
    curatedLeasingEntityName,
  };

  // -------------------------------------------------------------------------
  // 5. 同 /24 邻居污染度（仅统计 ipsum + bitwire/outbound + Tor 高精准威胁）
  // -------------------------------------------------------------------------
  const nbFlagged = offline.neighbor24.flaggedCount;
  const nbHigh = offline.neighbor24.highConfidenceCount;
  const nbRatio = parsed.version === 4 ? Math.min(1, nbFlagged / 254) : 0;

  let nbLevel: NeighborPollution['level'] = 'unknown';
  let nbSummary = 'IPv6 暂不按 /24 统计邻居污染';
  if (parsed.version === 4 && offline.datasetsLoaded) {
    if (nbFlagged >= C.neighbor24.heavy.minFlagged || nbHigh >= C.neighbor24.heavy.minHigh) {
      nbLevel = 'heavy';
      nbSummary = `同 /24 网段污染极重：共 ${nbFlagged} 个邻居命中高置信黑名单（严重 ${nbHigh} 个），极易连坐风控`;
    } else if (nbFlagged >= 12 || nbHigh >= 6) {
      nbLevel = 'elevated';
      nbSummary = `同 /24 网段存在较多异常邻居：${nbFlagged} 个命中黑名单（高置信 ${nbHigh} 个）`;
    } else if (nbFlagged >= 1) {
      nbLevel = 'low';
      nbSummary = `同 /24 网段有 ${nbFlagged} 个邻居命中黑名单，整体可控`;
    } else {
      nbLevel = 'clean';
      nbSummary = '同 /24 网段内未发现命中公开高置信黑名单的异常邻居';
    }
  }

  const neighbor: NeighborPollution = {
    cidr24: parsed.cidr24,
    flaggedCount: nbFlagged,
    highConfidenceCount: nbHigh,
    ratio: Number(nbRatio.toFixed(4)),
    level: nbLevel,
    summary: nbSummary,
    source: 'stamparm/ipsum + bitwire outbound + Tor /24 聚合',
  };

  // -------------------------------------------------------------------------
  // 6. 透明公开纯净度评分（所有常量直接引用 SCORING_CONSTANTS）
  // -------------------------------------------------------------------------
  let evidenceCount = 0;
  if (offline.datasetsLoaded) {
    if (offline.asn.asn !== null) evidenceCount++;
    if (offline.geo.countryCode !== null) evidenceCount++;
    if (offline.secondaryGeoCountry !== null) evidenceCount++;
    if (parsed.version === 4) {
      evidenceCount++; // 离线黑名单 / Tor / 邻居库
      evidenceCount++; // 离线云 / 中继 / VPN 库
    } else {
      // IPv6 暂缺 IPsum / Bitwire / /24 邻居离线覆盖：仅在确有可用 IPv6 风控或云/WARP 命中时计入，严禁虚增证据计数
      if (
        offline.risk.isTorExit ||
        effectiveInSpamhausDrop ||
        effectiveInBlocklistDe ||
        offline.asn.inAsnDrop
      ) {
        evidenceCount++;
      }
      if (offlineCloud.matched || offlineCloud.isWarp) {
        evidenceCount++;
      }
    }
  }
  if (online?.geo) evidenceCount++;
  if ((online?.dnsblChecked ?? 0) > 0 || (online?.dnsblStats?.succeeded ?? 0) > 0) {
    evidenceCount++;
  }
  if ((online?.externalConsensus?.succeededSources ?? 0) > 0) {
    evidenceCount++;
  }

  const breakdown: ScoreBreakdownItem[] = [];
  const caps: ScoreAppliedCap[] = [];

  const addItem = (item: ScoreBreakdownItem) => {
    breakdown.push(item);
    if (typeof item.cap === 'number') {
      caps.push({ cap: item.cap, reason: item.reason, source: item.source });
    }
  };

  const hasStrongHit =
    isTor ||
    isVpn ||
    isProxy ||
    isAbuser ||
    blacklistHitCount > 0;

  let scoreSummary: ScoreSummary;

  if (parsed.isPrivate || isBogon) {
    scoreSummary = {
      value: null,
      grade: 'insufficient',
      label: '证据不足',
      riskScore: null,
      riskLabel: '暂不评估',
      rangeLabel: '—',
      verdict: '内网/保留地址',
      insufficientEvidence: true,
      evidenceCount,
      baseScore: C.baseScore,
      appliedCap: null,
      modelVersion: SCORING_MODEL_VERSION,
      breakdown: [
        {
          id: 'bogon',
          label: '内网或保留地址',
          reason: '该 IP 属于局域网、回环、CGNAT 或未分配保留段，无法评估公网纯净度。',
          delta: 0,
          source: 'RFC 保留网段规则',
          severity: 'info',
          category: 'network',
        },
      ],
    };
  } else if (evidenceCount < C.minEvidenceCount && !hasStrongHit) {
    scoreSummary = {
      value: null,
      grade: 'insufficient',
      label: '证据不足',
      riskScore: null,
      riskLabel: '暂不评估',
      rangeLabel: '—',
      verdict: '证据不足',
      insufficientEvidence: true,
      evidenceCount,
      baseScore: C.baseScore,
      appliedCap: null,
      modelVersion: SCORING_MODEL_VERSION,
      breakdown: [
        {
          id: 'insufficient_evidence',
          label: '有效信号源不足',
          reason: `当前仅有 ${evidenceCount} 个信号源返回有效数据，按公开规则不强行打分，避免把未知当成安全。`,
          delta: 0,
          source: 'IPQC 评分规则',
          severity: 'info',
          category: 'network',
        },
      ],
    };
  } else if (isRelay && !isTor && offline.risk.ipsumHits === 0) {
    addItem({
      id: 'apple_private_relay',
      label: 'Apple iCloud 私密转发出口',
      reason:
        '该 IP 命中苹果官方 Private Relay 出口段，属于合规隐私中继而非恶意代理或脏机房，仅作轻度共享扣分，豁免机房与代理重扣。',
      delta: C.applePrivateRelay.delta,
      source: 'Apple Private Relay Egress CSV',
      severity: 'low',
      category: 'anonymizer',
    });
    const finalScore = C.applePrivateRelay.fixedScore;
    const tier = gradeFromScore(finalScore);
    scoreSummary = {
      value: finalScore,
      grade: tier.grade,
      label: tier.label,
      riskScore: tier.riskScore,
      riskLabel: tier.riskLabel,
      rangeLabel: tier.rangeLabel,
      verdict: tier.verdict,
      insufficientEvidence: false,
      evidenceCount,
      baseScore: C.baseScore,
      appliedCap: null,
      modelVersion: SCORING_MODEL_VERSION,
      breakdown,
    };
  } else {
    // 6.1 Tor 出口（离线 Tor 名单、dan.me.uk 实时列表与外部合规源去重，不重复扣分）
    if (isTor) {
      const torSources: string[] = [];
      if (offline.risk.isTorExit) torSources.push('SecOps Tor Exit List (MIT)');
      if (hasOnlineTorDnsbl) torSources.push('dan.me.uk Tor Exit (实时 DNSBL)');
      for (const tv of externalTorVotes) {
        if (tv.label && !torSources.includes(tv.label)) {
          torSources.push(tv.label);
        }
      }
      if (torSources.length === 0 && online?.isTor) {
        torSources.push(online.source || '风控情报源');
      }
      addItem({
        id: 'tor_exit',
        label: 'Tor 匿名出口节点',
        reason: '该 IP 被确认为 Tor 出口节点，几乎所有主流 AI 与风控平台都会直接拦截或触发高强度验证。',
        delta: C.torExit.delta,
        cap: C.torExit.cap,
        source: torSources.join(' + ') || '风控情报源',
        severity: 'critical',
        category: 'anonymizer',
      });
    }

    // 6.2 IPsum 黑名单命中
    if (offline.risk.ipsumHits >= C.ipsum.extreme.minHits) {
      addItem({
        id: 'ipsum_extreme',
        label: `IPsum 极高危黑名单命中（${offline.risk.ipsumHits} 个情报源）`,
        reason: `该 IP 同时出现在 ${offline.risk.ipsumHits} 个独立恶意威胁黑名单中，属于高危恶意扫描或攻击源。`,
        delta: C.ipsum.extreme.delta,
        cap: C.ipsum.extreme.cap,
        source: 'stamparm/ipsum (Unlicense)',
        severity: 'critical',
        category: 'reputation',
      });
    } else if (offline.risk.ipsumHits >= C.ipsum.critical.minHits) {
      addItem({
        id: 'ipsum_critical',
        label: `IPsum 黑名单高危命中（${offline.risk.ipsumHits} 个情报源）`,
        reason: `该 IP 同时出现在 ${offline.risk.ipsumHits} 个独立恶意威胁黑名单中，存在高频扫描/攻击/滥用历史。`,
        delta: C.ipsum.critical.delta,
        cap: C.ipsum.critical.cap,
        source: 'stamparm/ipsum (Unlicense)',
        severity: 'critical',
        category: 'reputation',
      });
    } else if (offline.risk.ipsumHits >= C.ipsum.high.minHits) {
      addItem({
        id: 'ipsum_high',
        label: `IPsum 黑名单命中（${offline.risk.ipsumHits} 个情报源）`,
        reason: `该 IP 被 ${offline.risk.ipsumHits} 个公开威胁黑名单同时收录，恶意/滥用置信度高。`,
        delta: C.ipsum.high.delta,
        cap: C.ipsum.high.cap,
        source: 'stamparm/ipsum (Unlicense)',
        severity: 'critical',
        category: 'reputation',
      });
    } else if (offline.risk.ipsumHits >= C.ipsum.low.minHits) {
      addItem({
        id: 'ipsum_low',
        label: `IPsum 黑名单命中（${offline.risk.ipsumHits} 个情报源）`,
        reason: `该 IP 命中 ${offline.risk.ipsumHits} 个公开黑名单源，存在近期异常或扫描记录。`,
        delta: C.ipsum.low.delta,
        cap: C.ipsum.low.cap,
        source: 'stamparm/ipsum (Unlicense)',
        severity: 'high',
        category: 'reputation',
      });
    }

    // 6.3 Spamhaus DROP / ASN-DROP / Bitwire / Blocklist.de / 实时 DNSBL
    if (effectiveInSpamhausDrop) {
      const dropSources: string[] = [];
      if (offline.risk.inSpamhausDrop) dropSources.push('Spamhaus DROP');
      if (!isAnycastInfra && hasZenDrop) dropSources.push('Spamhaus ZEN (127.0.0.9)');
      addItem({
        id: 'spamhaus_drop',
        label: 'Spamhaus DROP 极恶意网段',
        reason: '所属网段被列入 Spamhaus DROP（被盗用或纯恶意租用网段），属于最高级别黑名单（离线与实时 ZEN 去重）。',
        delta: C.spamhausDrop.delta,
        cap: C.spamhausDrop.cap,
        source: dropSources.join(' + ') || 'Spamhaus DROP',
        severity: 'critical',
        category: 'reputation',
      });
    }

    if (offline.asn.inAsnDrop) {
      addItem({
        id: 'spamhaus_asndrop',
        label: 'Spamhaus ASN-DROP 恶意自治系统',
        reason: '所属 ASN 被 Spamhaus ASN-DROP 收录，整网信誉极差。',
        delta: C.spamhausAsnDrop.delta,
        cap: C.spamhausAsnDrop.cap,
        source: 'Spamhaus ASN-DROP',
        severity: 'critical',
        category: 'reputation',
      });
    }

    if (offline.risk.inBitwire) {
      const overlappedWithIpsum = offline.risk.ipsumHits >= C.ipsum.high.minHits;
      const bwDelta = overlappedWithIpsum
        ? C.bitwireOutbound.overlappedDelta
        : C.bitwireOutbound.delta;
      const combinedCap =
        offline.risk.ipsumHits >= C.ipsum.critical.minHits
          ? C.bitwireOutbound.capWithIpsumHigh
          : offline.risk.ipsumHits >= 1
            ? C.bitwireOutbound.capWithIpsum
            : C.bitwireOutbound.capSolo;
      addItem({
        id: 'bitwire_outbound',
        label: 'Bitwire 高置信恶意出站名单命中',
        reason: overlappedWithIpsum
          ? '该 IP 同时命中 Bitwire 恶意出站封禁名单；因 IPsum 已计入聚合扣分，此处按相关源做边际确认扣分。'
          : '该 IP 收录于实时更新的 Bitwire 恶意出站/C2 封禁名单，风控风险显著升高。',
        delta: bwDelta,
        cap: combinedCap,
        source: 'bitwire-it/ipblocklist (MIT)',
        severity: 'high',
        category: 'reputation',
      });
    } else if (
      offline.risk.inBitwireInbound &&
      offline.risk.ipsumHits === 0 &&
      !isAnycastInfra
    ) {
      addItem({
        id: 'bitwire_inbound',
        label: 'Bitwire 入站扫描记录命中',
        reason: '该 IP 近期出现在 Bitwire 公开入站扫描日志中，存在轻度滥用痕迹。',
        delta: C.bitwireInbound.delta,
        source: 'bitwire-it/ipblocklist (MIT)',
        severity: 'low',
        category: 'reputation',
      });
    }

    if (
      effectiveInBlocklistDe &&
      offline.risk.ipsumHits === 0 &&
      !hasOnlineBlocklistDe &&
      !isAnycastInfra
    ) {
      addItem({
        id: 'blocklist_de',
        label: 'Blocklist.de 实时攻击源命中',
        reason: '该 IP 命中 Blocklist.de 全量恶意攻击源（SSH/Web/暴力破解等），未命中 IPsum 时独立入账。',
        delta: C.blocklistDe.delta,
        cap: C.blocklistDe.cap,
        source: 'Blocklist.de 离线全量库',
        severity: 'high',
        category: 'reputation',
      });
    }

    if (!isAnycastInfra && mobileDroneblExemptHits.length > 0) {
      addItem({
        id: 'realtime_dnsbl_mobile_dronebl_notice',
        label: `移动蜂窝/CGNAT 共享出口提示（${mobileDroneblExemptHits.map((h) => h.name).join(' / ')}）`,
        reason: `移动蜂窝或 CGNAT 出口由多位用户共享，命中 ${mobileDroneblExemptHits.map((h) => h.name).join(' / ')}（${mobileDroneblExemptHits.map((h) => h.meaning).join('；')}）不归责给当前用户，计 0 分不扣纯净度分。`,
        delta: 0,
        source: 'Cloudflare DoH 实时 DNSBL',
        severity: 'info',
        category: 'reputation',
      });
    }

    if (!isAnycastInfra && isResidentialSingleDnsblExempt && exemptMailPolicyHit) {
      addItem({
        id: 'realtime_dnsbl_residential_notice',
        label: `${ipType === 'isp_unverified' ? '运营商接入网邮件黑名单提示' : ipType === 'mobile' ? '移动宽带邮件黑名单提示' : '住宅宽带邮件黑名单提示'}（${exemptMailPolicyHit.name}）`,
        reason: `仅命中单家邮件反垃圾列表（${exemptMailPolicyHit.name}），宽带运营商动态拨号段常被邮件列表默认屏蔽以防直发垃圾邮件，不代表代理或滥用风险，不扣纯净度分。`,
        delta: 0,
        source: 'Cloudflare DoH 实时 DNSBL',
        severity: 'info',
        category: 'reputation',
      });
    } else if (!isAnycastInfra && effectiveDnsblEntries.length > 0) {
      const overlappedWithIpsum = offline.risk.ipsumHits >= C.ipsum.high.minHits;
      const totalWeight = effectiveDnsblEntries.reduce(
        (sum, h) => sum + h.deltaWeight,
        0,
      );
      const pts = overlappedWithIpsum
        ? Math.min(
            C.dnsbl.overlappedMaxDelta,
            Math.round(totalWeight * C.dnsbl.overlappedPerHit),
          )
        : Math.min(
            C.dnsbl.maxDelta,
            Math.round(totalWeight * C.dnsbl.perHit),
          );
      const cappableCount = effectiveDnsblEntries.filter((h) => h.canCap).length;
      const baseCap =
        cappableCount >= 2
          ? overlappedWithIpsum
            ? C.dnsbl.capMultiOverlapped
            : C.dnsbl.capMulti
          : cappableCount === 1
            ? overlappedWithIpsum
              ? C.dnsbl.capSingleOverlapped
              : C.dnsbl.capSingle
            : undefined;
      const cap = hasZenXbl
        ? typeof baseCap === 'number'
          ? Math.min(baseCap, C.dnsbl.capXbl)
          : C.dnsbl.capXbl
        : baseCap;
      const meaningDetails = effectiveDnsblEntries
        .map((h) => h.meaning)
        .filter(Boolean)
        .join('；');
      addItem({
        id: 'realtime_dnsbl',
        label: `实时 DNSBL 黑名单命中（${effectiveDnsblHits.join(' / ')}）`,
        reason: overlappedWithIpsum
          ? `经实时 DNSBL 命中 ${effectiveDnsblEntries.length} 家公开黑名单（${meaningDetails}）；因 IPsum 已包含部分同类情报，此处按相关源做边际扣分。`
          : cappableCount === 0
            ? `经实时 DNSBL 命中轻度提示信号（${meaningDetails}），作轻微扣分且不触发重度封顶。`
            : `经实时 DNSBL 校验命中 ${effectiveDnsblEntries.length} 家公开黑名单（${meaningDetails}）。`,
        delta: -pts,
        ...(typeof cap === 'number' ? { cap } : {}),
        source: online?.source || '实时 DNSBL',
        severity:
          hasZenXbl || cappableCount >= 2
            ? 'critical'
            : cappableCount === 1
              ? 'high'
              : 'low',
        category: 'reputation',
      });
    } else if (!isAnycastInfra && policyInfoDnsblHits.length > 0) {
      addItem({
        id: 'realtime_dnsbl_policy_notice',
        label: `动态/策略类 DNSBL 提示（${policyInfoDnsblHits.map((h) => h.name).join(' / ')}）`,
        reason: `仅命中直发邮件策略或待核实信号（${policyInfoDnsblHits.map((h) => h.meaning).join('；')}），非恶意黑名单且不单独作为家宽确认依据，计 0 分不扣分。`,
        delta: 0,
        source: online?.source || '实时 DNSBL',
        severity: 'info',
        category: 'reputation',
      });
    }

    if (
      onlineExternalAbuser &&
      !isAnycastInfra &&
      !isProxy &&
      blacklistLabels.includes('外部滥用情报')
    ) {
      addItem({
        id: 'external_abuser',
        label: '外部情报源标记存在滥用记录',
        reason: '在线风控情报显式返回 isAbuser=true，当前 IP 存在近期滥用或高风险投诉历史。',
        delta: C.externalAbuser.delta,
        cap: C.externalAbuser.cap,
        source: online?.source || '在线风控情报',
        severity: 'high',
        category: 'reputation',
      });
    }

    // 6.4 确认商业 VPN / Cloudflare WARP / 代理 / Bot 代理段
    if (isWarp) {
      addItem({
        id: 'cloudflare_warp',
        label: 'Cloudflare WARP 共享隧道出口',
        reason: '该 IP 属于 Cloudflare WARP 消费级共享隧道出口，已从常规 CDN Anycast 豁免中剥离并按隧道代理口径扣分封顶。',
        delta: C.cloudflareWarp.delta,
        cap: C.cloudflareWarp.cap,
        source: offlineCloud.isWarp
          ? 'Cloudflare WARP 出口段库'
          : online?.source || 'Cloudflare WARP 特征',
        severity: 'high',
        category: 'anonymizer',
      });
    }

    if (isVpn) {
      const vpnLabel = formatVpnLabelByKind(
        vpnLabelKind,
        vpnProvider,
        vpnProviderSource,
      );
      const vpnReason =
        vpnLabelKind === 'external_labeled'
          ? '外部情报源将该 IP 标注为商业 VPN 节点，按站方规则计入共享匿名网络扣分与封顶（厂商名来自外部来源标注）。'
          : vpnLabelKind === 'server_entry'
            ? '该 IP 由 VPN 厂商公开服务器主机名解析收录，属于 VPN 服务器入口地址。'
            : '该 IP 属于已验证的商业 VPN 共享出口节点，大量用户共用且极易被风控系统标记。';
      const vpnSource =
        vpnLabelKind === 'verified_exit'
          ? 'Joe12387 VPN Lists (CC0)'
          : vpnLabelKind === 'server_entry'
            ? '本站自有库（VPN 主机名解析）'
            : vpnProviderSource === 'proxycheck'
              ? 'proxycheck'
              : online?.source || '外部风控源';
      addItem({
        id: 'vpn_confirmed',
        label: vpnLabel,
        reason: vpnReason,
        delta: C.vpnConfirmed.delta,
        cap: C.vpnConfirmed.cap,
        source: vpnSource,
        severity: 'high',
        category: 'anonymizer',
      });
    } else if (isVpnBackboneAsn) {
      addItem({
        id: 'vpn_backbone_asn',
        label: `高频 VPN/机场承载网络（${knownAsn?.provider ?? asnOrg ?? `AS${asnNum}`}）`,
        reason: '所属 ASN 大量承载商业 VPN 与公共代理落地，平台风控敏感度显著偏高。',
        delta: C.vpnBackboneAsn.delta,
        cap: C.vpnBackboneAsn.cap,
        source: 'ASN 特征分类库',
        severity: 'medium',
        category: 'anonymizer',
      });
    }

    if (hasNonWarpNonXblProxySignal) {
      addItem({
        id: 'proxy_confirmed',
        label: isResidentialProxy
          ? '商业住宅代理池信号'
          : isCommercialProxyAsn
            ? `商业代理专属网络（${knownAsn?.provider ?? asnOrg ?? `AS${asnNum}`}）`
            : offline.risk.isBotProxy
              ? '高频代理 Bot 活跃段'
              : '确认代理 / 开放代理节点',
        reason: isResidentialProxy
          ? '该 IP 属于真实宽带运营商接入段，但近期命中商业住宅代理或开放代理信号；保留其住宅物理属性并对代理用途作单次扣分封顶。'
          : isCommercialProxyAsn
            ? '所属 ASN 为知名商业代理基础设施（如 Oxylabs / IPRoyal 等），高度共享用于代理转发与自动化采集，极易被风控拦截。'
            : '命中公开代理 Bot 或开放代理情报库，账号注册与登录极易触发风控拦截。',
        delta: C.proxyConfirmed.delta,
        cap: C.proxyConfirmed.cap,
        source: offline.risk.isBotProxy
          ? 'avastel-bot-ips-lists (MIT)'
          : isCommercialProxyAsn
            ? online?.isProxy || hasExternalProxyVote
              ? `商业代理 ASN 特征库 + ${online?.source || '外源共识'}`
              : '商业代理 ASN 特征库'
            : online?.source || '风控情报源',
        severity: 'high',
        category: 'anonymizer',
      });
    } else if (hasZenXbl) {
      addItem({
        id: 'proxy_confirmed',
        label: isResidentialProxy
          ? 'Spamhaus XBL 住宅代理池/肉鸡信号'
          : 'Spamhaus XBL 代理滥用节点',
        reason: '已命中 Spamhaus XBL（127.0.0.4–7）代理/肉鸡节点并在实时 DNSBL 计入 ≤ 35 封顶，此处仅同步代理封顶标签不重复叠扣分数。',
        delta: 0,
        cap: C.proxyConfirmed.cap,
        source: 'Spamhaus ZEN (XBL)',
        severity: 'high',
        category: 'anonymizer',
      });
    }

    // 6.5 IP 类型与子段外租封顶
    if (isDatacenter) {
      addItem({
        id: 'datacenter_type',
        label: isAnycastInfra
          ? `公共 Anycast / CDN 基础设施（${cloudProvider ?? asnOrg ?? 'CDN'}）`
          : cloudProvider
            ? `数据中心 / 云机房段（${cloudProvider}）`
            : '数据中心 / 机房 IP',
        reason: isAnycastInfra
          ? '该 IP 属于公共 Anycast DNS 或 CDN 边缘共享基础设施，非个人住宅宽带。'
          : '该 IP 归属于云厂商或机房网段。纯净机房不会暴力扣成低分，但在 AI 平台风控中会标为风险信号。',
        delta: C.datacenter.delta,
        source: ipTypeSource,
        severity: 'medium',
        category: 'type',
      });

      if (isDirtyVps && !isAnycastInfra && !isWarp) {
        addItem({
          id: 'high_turnover_vps',
          label: `高频公共 VPS 机房段（${knownAsn?.provider}）`,
          reason:
            '该 VPS 厂商网段被广泛用于搭建共享代理与自动化节点，网段复用率与历史风控触发率显著高于常规企业云。',
          delta: C.dirtyVps.delta,
          cap: C.dirtyVps.cap,
          source: 'IPQC 机房风控特征库',
          severity: 'medium',
          category: 'type',
        });
      }

      if (subleaseInfo?.status === 'subleased_hosting' && !isAnycastInfra) {
        addItem({
          id: 'subleased_hosting',
          label: subleaseInfo.label,
          reason: `原 BGP ASN 属于宽带运营商，但当前子段存在强托管反证（${subleaseInfo.evidence}），已撤回住宅属性并封顶 ≤ ${C.subleasedHosting.cap}。`,
          delta: C.subleasedHosting.delta,
          cap: C.subleasedHosting.cap,
          source: 'RDAP 直接登记 / FCrDNS PTR / 多源交叉验证',
          severity: 'medium',
          category: 'type',
        });
      }
    } else if (isMobile) {
      addItem({
        id: 'mobile_cgnat',
        label: '移动蜂窝网络（CGNAT）',
        reason: '移动运营商出口常由多位用户共享同一公网 IP（CGNAT），纯净度高但偶有波动，仅作轻微扣分。',
        delta: C.mobileCgnat.delta,
        source: ipTypeSource,
        severity: 'info',
        category: 'type',
      });
    } else if (isBackboneTransit) {
      addItem({
        id: 'backbone_transit',
        label: `骨干转接 / 批发网络（${backboneTransit?.provider ?? asnOrg ?? `AS${asnNum}`}）`,
        reason:
          '所属 ASN 属于纯骨干转接或互联网交换中心，不直接提供家庭宽带接入，按骨干网络属性扣分并替代常规商业宽带扣分。',
        delta: C.backboneTransit.delta,
        source: ipTypeSource,
        severity: 'low',
        category: 'type',
      });
    } else if (ipType === 'isp_unverified') {
      if (ipTypeReasonCode === 'curated_leasing_entity') {
        // D3 ②：首月不额外扣分——若原本已是未确认家宽保留原有 -4，原本是家宽则计 0 分信息项
        const wasAlreadyUnverified = ipTypeBeforeD3 === 'isp_unverified';
        addItem({
          id: 'isp_unverified',
          label: '运营商网络 · 疑似转租',
          reason: wasAlreadyUnverified
            ? `RDAP 直属登记主体（${curatedLeasingEntityName ?? 'IP 租赁商'}）命中已核验租赁名单，显示为疑似转租；首月不额外扣分，仅保留未确认家宽基础区分。`
            : `RDAP 直属登记主体（${curatedLeasingEntityName ?? 'IP 租赁商'}）命中已核验租赁名单，显示为疑似转租；首月仅提示展示，不额外扣分。`,
          delta: wasAlreadyUnverified ? C.ispUnverified.delta : 0,
          source: ipTypeSource,
          severity: 'info',
          category: 'type',
        });
      } else if (ipTypeReasonCode === 'asn_drop_unverified') {
        // D3 ①：ASN-DROP 自身已扣 -25 并封顶 <=40，此处降为未确认家宽不再重复加扣类型分
        addItem({
          id: 'isp_unverified',
          label: '运营商网络 · 未确认家宽',
          reason:
            '所属 ASN 在 Spamhaus 高风险名单上，不单独确认家宽属性，已降为运营商网络 · 未确认家宽（不改判成机房或代理）。',
          delta: 0,
          source: ipTypeSource,
          severity: 'info',
          category: 'type',
        });
      } else if (hasKeywordOnlyBroadbandSublease) {
        const isDifferentOrg = subleaseInfo?.status === 'subleased_org';
        addItem({
          id: 'isp_unverified',
          label: isDifferentOrg
            ? '运营商网络 · 子段外租'
            : '运营商网络 · 未确认家宽',
          reason: isDifferentOrg
            ? '所属 BGP ASN 属于宽带运营商网络（ISP），当前子段登记在其他机构名下（子段外租），整体仍属运营商网络体系，仅作轻微区分扣分。'
            : '所属 BGP ASN 属于宽带运营商网络（ISP），网段名/备注含云或扩展标识（CLOUD），暂未确认家庭宽带接入属性，按运营商网络轻度区分扣分。',
          delta: C.ispUnverified.delta,
          source: ipTypeSource,
          severity: 'info',
          category: 'type',
        });
      } else {
        addItem({
          id: 'isp_unverified',
          label: ipTypeLabel,
          reason:
            '所属 ASN 登记为运营商（ISP），但暂缺家庭宽带接入段（access_provider）、白名单或有效反向解析归属证据，仅作轻微区分扣分。',
          delta: C.ispUnverified.delta,
          source: ipTypeSource,
          severity: 'info',
          category: 'type',
        });
      }
    } else if (ipType === 'business' || ipType === 'education' || ipType === 'government') {
      addItem({
        id: 'org_network',
        label: IP_TYPE_LABELS[ipType],
        reason: `所属网络归类为${IP_TYPE_LABELS[ipType]}，通常为机构多人共用出口。`,
        delta: C.orgNetwork.delta,
        source: ipTypeSource,
        severity: 'info',
        category: 'type',
      });
    }

    // 6.6 同 /24 邻居污染度
    if (parsed.version === 4 && offline.datasetsLoaded && !isAnycastInfra) {
      const nbScale =
        offline.risk.ipsumHits >= C.ipsum.critical.minHits
          ? C.neighbor24.ipsumHighAttenuation
          : 1;
      if (nbFlagged >= C.neighbor24.catastrophic.minFlagged) {
        addItem({
          id: 'neighbor_catastrophic',
          label: `同 /24 网段过半沦陷（同 /24 有 ${nbFlagged} 个地址被标记）`,
          reason: `同 /24 网段超过半数地址命中公开恶意黑名单（高置信 ${nbHigh} 个），网段连坐风险极高。`,
          delta: Math.round(C.neighbor24.catastrophic.delta * nbScale),
          cap: C.neighbor24.catastrophic.cap,
          source: neighbor.source,
          severity: 'critical',
          category: 'neighbor',
        });
      } else if (
        nbFlagged >= C.neighbor24.heavy.minFlagged ||
        nbHigh >= C.neighbor24.heavy.minHigh
      ) {
        addItem({
          id: 'neighbor_heavy',
          label: `同 /24 网段重度污染（同 /24 有 ${nbFlagged} 个地址被标记）`,
          reason: `同 /24 段内有 ${nbFlagged} 个 IP 命中公开黑名单（高置信 ${nbHigh} 个），极易触发整段连坐风控。`,
          delta: Math.round(C.neighbor24.heavy.delta * nbScale),
          cap: C.neighbor24.heavy.cap,
          source: neighbor.source,
          severity: 'critical',
          category: 'neighbor',
        });
      } else if (
        nbFlagged >= C.neighbor24.high.minFlagged ||
        nbHigh >= C.neighbor24.high.minHigh
      ) {
        addItem({
          id: 'neighbor_high',
          label: `同 /24 网段显著污染（${nbFlagged} 个异常邻居）`,
          reason: `同 /24 段内 ${nbFlagged} 个邻居命中黑名单（高置信 ${nbHigh} 个），该网段整体信誉较差。`,
          delta: Math.round(C.neighbor24.high.delta * nbScale),
          cap: C.neighbor24.high.cap,
          source: neighbor.source,
          severity: 'high',
          category: 'neighbor',
        });
      } else if (
        nbFlagged >= C.neighbor24.elevated.minFlagged ||
        nbHigh >= C.neighbor24.elevated.minHigh
      ) {
        addItem({
          id: 'neighbor_elevated',
          label: `同 /24 网段存在多个异常邻居（${nbFlagged} 个）`,
          reason: `同 /24 段内发现 ${nbFlagged} 个邻居命中黑名单，存在一定网段连坐风险。`,
          delta: Math.round(C.neighbor24.elevated.delta * nbScale),
          cap: C.neighbor24.elevated.cap,
          source: neighbor.source,
          severity: 'medium',
          category: 'neighbor',
        });
      } else if (nbFlagged >= C.neighbor24.minorDc.minFlagged && isDatacenter) {
        addItem({
          id: 'neighbor_minor_dc',
          label: `机房同 /24 存在异常邻居（${nbFlagged} 个）`,
          reason: `机房同 /24 段内出现 ${nbFlagged} 个高置信黑名单记录，反映共享段存在近期滥用。`,
          delta: Math.round(C.neighbor24.minorDc.delta * nbScale),
          source: neighbor.source,
          severity: 'low',
          category: 'neighbor',
        });
      }
    }

    // 6.7 自研免费 ASN 污染密度
    if (
      !isAnycastInfra &&
      asnPollutionRate !== null &&
      isDatacenter &&
      offline.asn.flaggedIps >= C.asnPollution.minFlaggedIps
    ) {
      const pct = `${(asnPollutionRate * 100).toFixed(2)}%`;
      if (asnPollutionRate >= C.asnPollution.veryHigh.minRate) {
        addItem({
          id: 'asn_pollution_very_high',
          label: `所属 ASN 污染密度极高（${pct}）`,
          reason: `AS${asnNum} 在公开黑名单与商业 VPN 库中的污染密度达 ${pct}（${offline.asn.flaggedIps} 命中），属于高滥用托管网络。`,
          delta: C.asnPollution.veryHigh.delta,
          cap: C.asnPollution.veryHigh.cap,
          source: 'IPQC 自研 ASN 污染指数 (ipsum+bitwire+VPN)',
          severity: 'high',
          category: 'reputation',
        });
      } else if (asnPollutionRate >= C.asnPollution.high.minRate) {
        addItem({
          id: 'asn_pollution_high',
          label: `所属 ASN 污染密度偏高（${pct}）`,
          reason: `AS${asnNum} 的公开恶意/VPN 污染密度为 ${pct}（${offline.asn.flaggedIps} 命中），高于常规干净云厂商。`,
          delta: C.asnPollution.high.delta,
          cap: C.asnPollution.high.cap,
          source: 'IPQC 自研 ASN 污染指数 (ipsum+bitwire+VPN)',
          severity: 'medium',
          category: 'reputation',
        });
      } else if (asnPollutionRate >= C.asnPollution.elevated.minRate) {
        addItem({
          id: 'asn_pollution_elevated',
          label: `所属 ASN 存在一定污染密度（${pct}）`,
          reason: `AS${asnNum} 录得 ${pct} 的恶意/VPN 命中密度（${offline.asn.flaggedIps} 命中），作轻度扣分。`,
          delta: C.asnPollution.elevated.delta,
          source: 'IPQC 自研 ASN 污染指数 (ipsum+bitwire+VPN)',
          severity: 'low',
          category: 'reputation',
        });
      }
    }

    // 6.7B ASN 机器流量比背景观察（已验证真家宽与 Anycast 免疫，不设封顶且不置单 IP 滥用）
    const asnBotRatio = online?.asnTraffic?.botRatio;
    const isVerifiedTrueResidential = ipType === 'residential';
    if (
      !isAnycastInfra &&
      !isVerifiedTrueResidential &&
      typeof asnBotRatio === 'number' &&
      Number.isFinite(asnBotRatio) &&
      asnBotRatio >= C.asnHighBotTraffic.minBotRatio
    ) {
      addItem({
        id: 'asn_high_bot_traffic',
        label: `所属 ASN 机器请求占比偏高（${Math.round(asnBotRatio * 100)}%）`,
        reason: `${online?.asnTraffic?.source || 'ASN 流量观测'}显示 AS${asnNum ?? '?'} 近 ${online?.asnTraffic?.windowDays ?? 30} 天自动化流量占比较高，仅作轻度背景扣分，不设封顶且不置单 IP 滥用。`,
        delta: C.asnHighBotTraffic.delta,
        source: online?.asnTraffic?.source || 'Cloudflare Radar',
        severity: 'low',
        category: 'network',
      });
    }

    // 6.8 广播 IP 与多地理库国家分歧（Anycast 基础设施不扣这两项）
    if (nativeCheck.status === 'broadcast' && !isAnycastInfra) {
      addItem({
        id: 'broadcast_ip',
        label: `广播 IP（登记 ${registeredCountry} → 定位 ${locatedCountry}）`,
        reason:
          'IP 登记国与实际定位国不一致（跨区广播/租赁），部分按注册国校验的流媒体或风控系统可能降权。',
        delta: C.broadcastIp.delta,
        source: nativeCheck.source,
        severity: 'low',
        category: 'origin',
      });
    }

    if (hasCountryDiscrepancy && !isAnycastInfra) {
      addItem({
        id: 'geo_country_split',
        label: '多地理库国家定位分歧',
        reason: discrepancyNote || '不同地理库对该 IP 的国家定位不一致。',
        delta: C.geoCountrySplit.delta,
        source: geoSources.map((s) => s.source).join(' / '),
        severity: 'low',
        category: 'network',
      });
    }

    const rawSum = breakdown.reduce<number>(
      (acc, item) => acc + item.delta,
      C.baseScore
    );
    let finalScore = Math.max(0, Math.min(100, Math.round(rawSum)));

    let appliedCap: ScoreAppliedCap | null = null;
    if (caps.length > 0) {
      caps.sort((a, b) => a.cap - b.cap);
      const strictest = caps[0];
      if (finalScore > strictest.cap) {
        finalScore = strictest.cap;
        appliedCap = strictest;
      }
    }

    if (breakdown.length === 0) {
      breakdown.push({
        id: 'all_clear',
        label: '未命中任何负面风险信号',
        reason: '经离线黑名单、Tor 出口、商业 VPN、/24 邻居污染、ASN 污染密度及网络类型交叉校验，均未发现异常扣分项。',
        delta: 0,
        source: `综合 ${evidenceCount} 路信号源`,
        severity: 'info',
        category: 'reputation',
      });
    }

    const tier = gradeFromScore(finalScore);
    scoreSummary = {
      value: finalScore,
      grade: tier.grade,
      label: tier.label,
      riskScore: tier.riskScore,
      riskLabel: tier.riskLabel,
      rangeLabel: tier.rangeLabel,
      verdict: tier.verdict,
      insufficientEvidence: false,
      evidenceCount,
      baseScore: C.baseScore,
      appliedCap,
      modelVersion: SCORING_MODEL_VERSION,
      breakdown,
    };
  }

  // -------------------------------------------------------------------------
  // 7. 网络类型判定依据摘要（严禁泄露原始 IP 或 PTR 主机名）与结构化前台信号卡片
  // -------------------------------------------------------------------------
  const evidenceNetworkLabel =
    asnNum !== null
      ? `AS${asnNum}${asnOrg ? ` ${asnOrg}` : backboneTransit?.provider ? ` ${backboneTransit.provider}` : ''}`
      : cloudProvider || '未知 ASN';
  let evidenceTypeDesc: string;
  switch (ipTypeReasonCode) {
    case 'apple_private_relay':
      evidenceTypeDesc = '苹果私密转发出口';
      break;
    case 'backbone_transit':
      evidenceTypeDesc = '骨干转接网络';
      break;
    case 'known_mobile':
      evidenceTypeDesc = '已知移动蜂窝网络';
      break;
    case 'known_datacenter':
      evidenceTypeDesc = '已知云厂商/数据中心网段';
      break;
    case 'known_residential_whitelist':
      evidenceTypeDesc = '已知住宅宽带白名单';
      break;
    case 'isp_access_provider':
    case 'ptr_verified_residential':
      evidenceTypeDesc = '运营商接入段';
      break;
    case 'isp_unverified':
      evidenceTypeDesc = '运营商未确认家庭接入';
      break;
    case 'asn_drop_unverified':
      evidenceTypeDesc = '所属 ASN 在 Spamhaus 高风险名单上（降为未确认家宽）';
      break;
    case 'curated_leasing_entity':
      evidenceTypeDesc = `直属登记主体命中已核验租赁名单（${curatedLeasingEntityName ?? 'IP 租赁商'}）`;
      break;
    case 'curated_isp_proxy_asn':
      evidenceTypeDesc = '人工确认 ISP 代理段';
      break;
    case 'ipverse_category':
      evidenceTypeDesc =
        ipType === 'datacenter'
          ? '机构分类为托管/数据中心'
          : ipType === 'mobile'
            ? '机构分类为移动网络'
            : ipType === 'education'
              ? '机构分类为教育网络'
              : ipType === 'government'
                ? '机构分类为政府网络'
                : '机构分类为商业网络';
      break;
    case 'asn_keyword':
      evidenceTypeDesc =
        ipType === 'datacenter'
          ? '机构名称命中托管特征'
          : ipType === 'mobile'
            ? '机构名称命中移动特征'
            : '机构名称特征';
      break;
    default:
      evidenceTypeDesc = '暂无足够机构分类依据';
  }
  const evidencePtrDesc =
    ptrInfo.status === 'found'
      ? ptrInfo.ownershipVerified
        ? '反向解析已验证归属'
        : ptrInfo.forwardConfirmed
          ? '有双向验证反向解析（未命中家宽归属表）'
          : '有反向解析（未通过正向回验）'
      : ptrInfo.status === 'nxdomain'
        ? '无反向解析'
        : ptrInfo.status === 'error'
          ? '反向解析查询超时/失败'
          : '未查反向解析';
  const asnDropEvidenceSuffix =
    offline.asn.inAsnDrop && !evidenceTypeDesc.includes('Spamhaus 高风险名单')
      ? ' · 所属 ASN 在 Spamhaus 高风险名单上'
      : '';
  const ipTypeEvidence = `${evidenceNetworkLabel} · ${evidenceTypeDesc}${asnDropEvidenceSuffix} · ${evidencePtrDesc}`;

  // -------------------------------------------------------------------------
  // 7B. 匿名网络按来源分行统一模型（Plan B 1.1：本站名单 + 外部来源，不含暂缓的“本站观测”）
  // -------------------------------------------------------------------------
  const anonymousRows: AnonymousNetworkSourceRow[] = [];

  // 行 1：本站名单（现有离线名单 + 自有库 VPN 入口 / 公开代理）
  if (parsed.isPrivate || isBogon) {
    anonymousRows.push({
      group: 'own_list',
      groupLabel: '本站名单',
      sourceId: 'own_list',
      sourceLabel: '离线与自有名单',
      state: 'skipped',
      summary: '内网或保留地址，按策略跳过',
      scored: false,
    });
  } else if (!offline.datasetsLoaded) {
    anonymousRows.push({
      group: 'own_list',
      groupLabel: '本站名单',
      sourceId: 'own_list',
      sourceLabel: '离线与自有名单',
      state: 'unavailable',
      summary: '本站离线名单未加载',
      scored: false,
    });
  } else {
    const ownHits: string[] = [];
    let ownScored = false;
    if (offline.risk.isTorExit || hasOnlineTorDnsbl) {
      ownHits.push('Tor 出口');
      ownScored = true;
    }
    if (isWarp) {
      ownHits.push('Cloudflare WARP 共享隧道');
      ownScored = true;
    }
    if (isOfflineVpn) {
      ownHits.push(
        formatVpnLabelByKind('verified_exit', offlineCloud.provider, 'own_list'),
      );
      ownScored = true;
    }
    if (isOwnVpnEntry && !isOfflineVpn) {
      ownHits.push(
        formatVpnLabelByKind('server_entry', ownVpnEntry?.provider ?? null, 'own_library'),
      );
      ownScored = true;
    }
    if (offline.risk.isBotProxy) {
      ownHits.push('高频代理 Bot 网段（avastel 5 天名单）');
      ownScored = true;
    }
    if (isCommercialProxyAsn) {
      ownHits.push(`商业代理网络（${knownAsn?.provider ?? asnOrg ?? `AS${asnNum}`}）`);
      ownScored = true;
    }
    if (offline.ownLibrary?.openProxy?.matched) {
      ownHits.push(
        `公开代理（自有库已验证，最后观测 ${formatObservedShort(offline.ownLibrary.openProxy.observedAt)}）`,
      );
    }
    if (isRelay) {
      ownHits.push('Apple iCloud 私密转发');
      ownScored = true;
    }
    if (isVpnBackboneAsn && !isOfflineVpn && !isOwnVpnEntry) {
      ownHits.push(`高频 VPN 承载网（${knownAsn?.provider ?? asnOrg ?? `AS${asnNum}`}）`);
      ownScored = true;
    }

    if (ownHits.length > 0) {
      anonymousRows.push({
        group: 'own_list',
        groupLabel: '本站名单',
        sourceId: 'own_list',
        sourceLabel: '离线与自有名单',
        state: 'hit',
        summary: ownHits.join(' / '),
        observedAt: offline.builtAt,
        scored: ownScored,
      });
    } else {
      anonymousRows.push({
        group: 'own_list',
        groupLabel: '本站名单',
        sourceId: 'own_list',
        sourceLabel: '离线与自有名单',
        state: 'clean',
        summary: '未命中',
        detail: 'Tor / 商业 VPN / 公开代理 / 中继离线名单均未命中',
        observedAt: offline.builtAt,
        scored: false,
      });
    }
  }

  // 行 2..N：外部来源（proxycheck / ipquery 等实时多源投票 + avastel 1 天名单）
  const representedProxyHintSources = new Set<string>();
  for (const src of externalSources) {
    if (src.status === 'skipped') {
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'skipped',
        summary: formatSkipReasonSummary(src.skipReason, src.detail),
        detail: src.detail ?? null,
        observedAt: src.observedAt,
        scored: false,
      });
      continue;
    }

    if (src.status === 'unavailable') {
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'unavailable',
        summary: formatUnavailableReasonSummary(src.unavailableReason),
        detail: src.detail ?? null,
        observedAt: src.observedAt,
        unavailableReason: src.unavailableReason,
        scored: false,
      });
      continue;
    }

    const cacheNote = src.cached
      ? `使用了缓存（${formatObservedShort(src.cachedAt ?? src.observedAt)}）`
      : null;

    if (src.status === 'hit' && src.flags.includes('tor')) {
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'hit',
        summary: `${src.label} 标为 Tor 出口`,
        detail: [src.detail, cacheNote].filter(Boolean).join(' · ') || null,
        observedAt: src.observedAt,
        cachedAt: src.cached ? (src.cachedAt ?? src.observedAt) : null,
        scored: !isAnycastInfra,
      });
      continue;
    }

    const isValidVpnForRow =
      src.status === 'hit' &&
      src.flags.includes('vpn') &&
      (!isProxycheckVote(src) || Boolean(src.vpnService?.trim() || online?.vpnService?.trim()));

    if (isValidVpnForRow) {
      const vendor = src.vpnService?.trim() || online?.vpnService?.trim() || null;
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'hit',
        summary: vendor ? `${src.label} 标为 VPN（${vendor}）` : `${src.label} 标为 VPN`,
        detail: [src.detail, cacheNote].filter(Boolean).join(' · ') || null,
        observedAt: src.observedAt,
        cachedAt: src.cached ? (src.cachedAt ?? src.observedAt) : null,
        scored: !isAnycastInfra && !isRelay && !isWarp,
      });
      continue;
    }

    if (src.proxyHintType && src.proxyHintType.trim()) {
      representedProxyHintSources.add(src.id.toLowerCase());
      representedProxyHintSources.add(src.label.toLowerCase());
      const obsLabel = formatObservedShort(src.observedAt);
      const dynamicNote = isAccessNetwork
        ? `最后观测 ${obsLabel}；住宅代理的出口可能同时有正常家庭用户（首月不计分）`
        : `最后观测 ${obsLabel}（首月仅提示，不计分）`;
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'hit',
        summary: `${src.label} 标为代理（${src.proxyHintType.trim()}，仅提示）`,
        detail: [dynamicNote, cacheNote].filter(Boolean).join(' · '),
        observedAt: src.observedAt,
        cachedAt: src.cached ? (src.cachedAt ?? src.observedAt) : null,
        isDynamicHint: isAccessNetwork,
        scored: false,
      });
      continue;
    }

    if (
      src.status === 'hit' &&
      src.flags.includes('proxy') &&
      !isProxycheckVote(src)
    ) {
      anonymousRows.push({
        group: 'external',
        groupLabel: '外部来源',
        sourceId: src.id,
        sourceLabel: src.label,
        state: 'hit',
        summary: `${src.label} 标为代理`,
        detail: [src.detail, cacheNote].filter(Boolean).join(' · ') || null,
        observedAt: src.observedAt,
        cachedAt: src.cached ? (src.cachedAt ?? src.observedAt) : null,
        scored: !isAnycastInfra && !isRelay && !isWarp,
      });
      continue;
    }

    // 查完未命中 / 使用缓存未命中（含无厂商名 VPN/66 泛标、WireGuard/OpenVPN/未知 type）
    const neutralDetail =
      src.detail?.trim() ||
      (src.rawType?.trim()
        ? `${src.label}：原始类型 ${src.rawType.trim()}（不参与判型与计分）`
        : null);
    anonymousRows.push({
      group: 'external',
      groupLabel: '外部来源',
      sourceId: src.id,
      sourceLabel: src.label,
      state: src.cached ? 'cached' : 'clean',
      summary: src.cached
        ? `用了缓存（${formatObservedShort(src.cachedAt ?? src.observedAt)}）· 未命中`
        : '查完未命中',
      detail: neutralDetail,
      observedAt: src.observedAt,
      cachedAt: src.cached ? (src.cachedAt ?? src.observedAt) : null,
      scored: false,
    });
  }

  if (
    proxyHint &&
    !representedProxyHintSources.has(proxyHint.source.toLowerCase())
  ) {
    const obsLabel = formatObservedShort(proxyHint.observedAt);
    anonymousRows.push({
      group: 'external',
      groupLabel: '外部来源',
      sourceId: proxyHint.source,
      sourceLabel: proxyHint.source,
      state: 'hit',
      summary: `${proxyHint.source} 标为代理（${proxyHint.type}，仅提示）`,
      detail: isAccessNetwork
        ? `最后观测 ${obsLabel}；住宅代理的出口可能同时有正常家庭用户（首月不计分）`
        : `最后观测 ${obsLabel}（首月仅提示，不计分）`,
      observedAt: proxyHint.observedAt,
      isDynamicHint: isAccessNetwork,
      scored: false,
    });
  }

  if (avastel1d?.matched) {
    anonymousRows.push({
      group: 'external',
      groupLabel: '外部来源',
      sourceId: 'avastel_1d',
      sourceLabel: 'avastel 1 天代理名单',
      state: 'hit',
      summary: `公开代理名单：近期出现过（avastel，最后观测 ${avastel1d.lastObserved}）`,
      detail: '住宅代理的出口可能同时有正常家庭用户；仅作提示，不计入纯净度与 AI 评分。',
      observedAt: avastel1d.lastObserved,
      isDynamicHint: true,
      scored: false,
    });
  }

  if (degraded && externalSources.length === 0 && !parsed.isPrivate && !isBogon) {
    anonymousRows.push({
      group: 'external',
      groupLabel: '外部来源',
      sourceId: 'external_online',
      sourceLabel: '外部在线情报源',
      state: 'unavailable',
      summary: '本次不可用（离线模式或查询超时）',
      scored: false,
    });
  }

  const hasScoredAnonHit = anonymousRows.some((r) => r.state === 'hit' && r.scored);
  const hasHintOnlyAnon = anonymousRows.some((r) => r.state === 'hit' && !r.scored);
  const hasUnavailableAnon = anonymousRows.some((r) => r.state === 'unavailable');
  const applicableAnonRows = anonymousRows.filter((r) => r.state !== 'skipped');
  const allApplicableCheckedClean =
    applicableAnonRows.length > 0 &&
    !hasScoredAnonHit &&
    !hasHintOnlyAnon &&
    !hasUnavailableAnon &&
    applicableAnonRows.every((r) => r.state === 'clean' || r.state === 'cached');

  let anonOverallState: AnonymousNetworkSummary['overallState'];
  let anonHeadline: string;
  if (hasScoredAnonHit) {
    anonOverallState = 'hit';
    const hitSummaries = Array.from(
      new Set(
        anonymousRows
          .filter((r) => r.state === 'hit' && r.scored)
          .map((r) => r.summary),
      ),
    );
    anonHeadline = hitSummaries.join(' / ');
  } else if (hasHintOnlyAnon) {
    anonOverallState = 'hint_only';
    const hintSummaries = Array.from(
      new Set(
        anonymousRows
          .filter((r) => r.state === 'hit' && !r.scored)
          .map((r) => r.summary),
      ),
    );
    anonHeadline = hintSummaries.join(' / ');
  } else if (hasUnavailableAnon || !allApplicableCheckedClean) {
    anonOverallState = 'partial_unavailable';
    anonHeadline =
      parsed.isPrivate || isBogon
        ? '内网或保留地址，未适用查询'
        : '部分来源本次未查询';
  } else {
    anonOverallState = 'clean';
    anonHeadline = '未发现 Tor / VPN / 代理';
  }

  const anonymousNetwork: AnonymousNetworkSummary = {
    overallState: anonOverallState,
    headline: anonHeadline,
    rows: anonymousRows,
    allApplicableCheckedClean,
  };

  const signals: SignalItem[] = [
    {
      id: 'sig-type',
      name: 'IP 网络类型',
      status:
        isRelay || isBackboneTransit || ipType === 'isp_unverified'
          ? 'notice'
          : ipType === 'residential' || ipType === 'mobile'
            ? 'clean'
            : ipType === 'datacenter'
              ? isDirtyVps
                ? 'risk'
                : 'notice'
              : 'unknown',
      value: isRelay
        ? '隐私中继 · Apple iCloud Private Relay'
        : isWarp
          ? '共享隧道 · Cloudflare WARP'
          : isAnycastInfra
            ? `Anycast 基础设施 · ${cloudProvider ?? asnOrg ?? 'CDN/DNS'}`
            : isBackboneTransit
              ? '骨干网'
              : subleaseInfo?.status === 'subleased_hosting'
                ? `${ipTypeLabel} · 外租托管（${cloudProvider ?? regCloudMatch?.entry ?? '伪双 ISP'}）`
                : cloudProvider && isDatacenter
                  ? `${ipTypeLabel} · ${cloudProvider}`
                  : ipTypeLabel,
      reason: isRelay
        ? '命中 Apple 官方 iCloud Private Relay 出口段，属于合规隐私中继，已豁免机房/代理重扣。'
        : isWarp
          ? '属于 Cloudflare WARP 消费级共享隧道出口，已从常规 CDN Anycast 豁免中剥离。'
          : isBackboneTransit
            ? `归属于纯骨干转接/批发传输网络（${backboneTransit?.provider ?? asnOrg ?? `AS${asnNum}`}），不直接提供家庭宽带接入。`
            : subleaseInfo?.status === 'subleased_hosting'
              ? `原 BGP ASN 属于宽带运营商，但检测到强托管反证（${subleaseInfo.evidence}），已撤回宽带白名单并改判为数据中心/机房。`
              : ipType === 'residential'
                ? '归属于常规宽带运营商（ISP）并具备接入证据，属于自然用户出口类型。'
                : ipType === 'isp_unverified'
                  ? ipTypeReasonCode === 'asn_drop_unverified'
                    ? '所属 ASN 在 Spamhaus 高风险名单上，不单独确认家宽属性，已降为运营商网络 · 未确认家宽（不改判成机房或代理）。'
                    : ipTypeReasonCode === 'curated_leasing_entity'
                      ? `RDAP 直属登记主体（${curatedLeasingEntityName ?? 'IP 租赁商'}）命中已核验租赁名单，显示为运营商网络 · 疑似转租（首月不额外扣分）。`
                      : '所属 ASN 登记为运营商（ISP），但暂缺家庭接入段、白名单或有效反向解析归属证据。'
                  : ipType === 'mobile'
                    ? '归属于移动蜂窝运营商，常见为 CGNAT 多人共享出口。'
                    : ipType === 'datacenter'
                      ? isDirtyVps
                        ? `属于高频 VPS/公共代理机房段（${cloudProvider ?? asnOrg ?? 'Datacenter'}），风控敏感度高。`
                        : `属于云服务或数据中心网段（${cloudProvider ?? asnOrg ?? 'Datacenter'}），非住宅宽带。`
                      : `当前归类为${ipTypeLabel}。`,
      source: ipTypeSource,
      category: 'type',
      severity:
        ipType === 'datacenter'
          ? isDirtyVps
            ? 'medium'
            : 'low'
          : isBackboneTransit
            ? 'low'
            : 'info',
    },
    {
      id: 'sig-native',
      name: '原生 / 广播',
      status:
        nativeCheck.status === 'native'
          ? 'clean'
          : nativeCheck.status === 'broadcast'
            ? 'notice'
            : 'unknown',
      value: isAnycastInfra
        ? 'Anycast 全球路由（不适用单点判定）'
        : registeredCountry && locatedCountry
          ? `${nativeCheck.label}（登记 ${registeredCountry} / 定位 ${locatedCountry}）`
          : nativeCheck.label,
      reason: nativeCheck.note,
      source: nativeCheck.source,
      category: 'origin',
      severity: nativeCheck.status === 'broadcast' ? 'low' : 'info',
    },
    {
      id: 'sig-blacklist',
      name: '黑名单信誉',
      status:
        offline.risk.ipsumHits >= 3 ||
        effectiveInSpamhausDrop ||
        offline.asn.inAsnDrop ||
        effectiveDnsblEntries.filter((h) => h.canCap).length >= 2 ||
        hasZenXbl ||
        (offline.risk.ipsumHits >= 1 && offline.risk.inBitwire)
          ? 'critical'
          : blacklistHitCount > 0
            ? 'risk'
            : offline.risk.inBitwireInbound ||
                isResidentialSingleDnsblExempt ||
                mobileDroneblExemptHits.length > 0 ||
                policyInfoDnsblHits.length > 0
              ? 'notice'
              : offline.datasetsLoaded
                ? 'clean'
                : 'unknown',
      value: blacklistSummary,
      reason:
        blacklistHitCount > 0
          ? '在公开恶意威胁情报库（IPsum / Bitwire / Spamhaus DROP / Blocklist.de / Avastel）或实时 DNSBL 中检索到该 IP，近期存在扫描、攻击或滥用记录。'
          : isResidentialSingleDnsblExempt && exemptMailPolicyHit
            ? `宽带动态地址仅被单家邮件黑名单（${exemptMailPolicyHit.name}）屏蔽直发 SMTP，不代表代理或滥用风险。`
            : mobileDroneblExemptHits.length > 0
              ? '移动蜂窝/CGNAT 共享出口命中 DroneBL，不归责给当前用户。'
              : policyInfoDnsblHits.length > 0
                ? '仅命中动态/直发策略提示（如 Spamhaus PBL），非恶意黑名单且不扣分。'
                : '未在本次查询的公开黑名单（IPsum、Bitwire 出站、Spamhaus DROP / ASN-DROP、Blocklist.de、Avastel 与实时 DNSBL）中发现命中。',
      source: 'stamparm/ipsum + bitwire + Spamhaus DROP + Blocklist.de + Avastel + DNSBL',
      category: 'reputation',
      severity:
        offline.risk.ipsumHits >= 3 ||
        effectiveInSpamhausDrop ||
        offline.asn.inAsnDrop
          ? 'critical'
          : blacklistHitCount > 0 &&
              (effectiveDnsblEntries.some((h) => h.canCap) ||
                offline.risk.ipsumHits > 0 ||
                offline.risk.inBitwire ||
                effectiveInBlocklistDe ||
                offline.risk.isBotProxy ||
                onlineExternalAbuser)
            ? 'high'
            : blacklistHitCount > 0
              ? 'low'
              : 'info',
    },
    {
      id: 'sig-anonymizer',
      name: 'Tor / VPN / 代理',
      status: isTor
        ? 'critical'
        : isVpn || isProxy || isWarp
          ? 'risk'
          : isVpnBackboneAsn || isRelay || anonymousNetwork.overallState === 'hint_only'
            ? 'notice'
            : anonymousNetwork.overallState === 'partial_unavailable'
              ? 'unknown'
              : 'clean',
      value: isTor
        ? 'Tor 出口节点'
        : isWarp
          ? 'Cloudflare WARP 共享隧道'
          : isVpn
            ? formatVpnLabelByKind(vpnLabelKind, vpnProvider, vpnProviderSource)
            : isResidentialProxy
              ? '商业住宅代理池信号'
              : isProxy
                ? '代理 / Bot 代理段'
                : isRelay
                  ? 'Apple iCloud 私密转发'
                  : isVpnBackboneAsn
                    ? `高频 VPN 承载网（${knownAsn?.provider ?? ''}）`
                    : anonymousNetwork.headline,
      reason: isTor
        ? '命中 Tor 出口节点库或外部合规情报源确认，属于最高级别风控拦截特征。'
        : isWarp
          ? '命中 Cloudflare WARP 共享隧道出口段，高复用匿名隧道特征明显。'
          : isResidentialProxy
            ? '属于真实宽带接入段但命中代理池信号，存在多人共享代理复用风险。'
            : isVpn || isProxy
              ? vpnLabelKind === 'external_labeled'
                ? '外部情报源将该 IP 标注为商业 VPN，按站方规则计入匿名网络扣分与封顶。'
                : vpnLabelKind === 'server_entry'
                  ? '命中本站自有库 VPN 服务器主机名解析入口记录。'
                  : '命中已验证的商业 VPN 出口库或代理情报，属于高共享匿名出口。'
              : isRelay
                ? '命中 Apple Private Relay 官方出口段（合规隐私中继）。'
                : anonymousNetwork.overallState === 'hint_only'
                  ? '外部来源存在代理提示或近期公开代理名单记录（首月仅提示不计分；住宅代理出口可能同时存在正常家庭用户）。'
                  : anonymousNetwork.overallState === 'partial_unavailable'
                    ? '部分启用且适用的匿名网络情报源本次未查询成功，按透明口径不下“未发现”结论。'
                    : '本次所有已启用且适用的匿名网络来源均查完未命中。',
      source: isTor
        ? [
            offline.risk.isTorExit ? 'SecOps Tor Exit List' : null,
            hasOnlineTorDnsbl ? 'dan.me.uk Tor Exit (实时 DNSBL)' : null,
            ...externalTorVotes.map((v) => v.label),
          ]
            .filter((x, i, arr): x is string => Boolean(x) && arr.indexOf(x) === i)
            .join(' + ') || 'Tor 情报源'
        : isOfflineVpn
          ? 'Joe12387 VPN Lists (CC0)'
          : isOwnVpnEntry
            ? '本站自有库（VPN 主机名解析）'
            : isVpn && vpnProviderSource
              ? vpnProviderSource
              : isRelay
                ? 'Apple Private Relay CSV'
                : '本站名单 + 外部来源',
      category: 'anonymizer',
      severity: isTor
        ? 'critical'
        : isVpn || isProxy
          ? 'high'
          : isVpnBackboneAsn || isRelay || anonymousNetwork.overallState === 'hint_only'
            ? 'low'
            : 'info',
    },
    {
      id: 'sig-neighbor',
      name: '同 /24 邻居污染',
      status:
        nbLevel === 'heavy'
          ? 'critical'
          : nbLevel === 'elevated'
            ? 'risk'
            : nbLevel === 'low'
              ? 'notice'
              : nbLevel === 'clean'
                ? 'clean'
                : 'unknown',
      value:
        parsed.version === 4
          ? `同 /24 有 ${nbFlagged} 个地址被标记`
          : 'IPv6 暂不适用',
      reason: nbSummary,
      source: neighbor.source,
      category: 'neighbor',
      severity:
        nbLevel === 'heavy'
          ? 'critical'
          : nbLevel === 'elevated'
            ? 'medium'
            : nbLevel === 'low'
              ? 'low'
              : 'info',
    },
    {
      id: 'sig-geo',
      name: '多库归属地校验',
      status:
        hasCountryDiscrepancy && !isAnycastInfra
          ? 'risk'
          : isSingleFreeDbLag ||
              hasCityDiscrepancy ||
              (hasCountryDiscrepancy && isAnycastInfra)
            ? 'notice'
            : sourceCount >= 2
              ? 'clean'
              : sourceCount === 1
                ? 'notice'
                : 'unknown',
      value:
        sourceCount >= 2
          ? `${enrichedPrimary.countryName ?? enrichedPrimary.countryCode ?? '未知'}${enrichedPrimary.city ? ` · ${enrichedPrimary.city}` : ''}（${sourceCount} 源${isSingleFreeDbLag ? ' · 主流一致' : ''}）`
          : sourceCount === 1
            ? `${enrichedPrimary.countryName ?? enrichedPrimary.countryCode ?? '未知'}${enrichedPrimary.city ? ` · ${enrichedPrimary.city}` : ''}（仅 1 个来源）`
            : '暂无归属地数据',
      reason:
        discrepancyNote ??
        (sourceCount >= 2
          ? `共 ${sourceCount} 个独立地理库国家定位一致。`
          : sourceCount === 1
            ? `当前仅 1 个地理库（${geoSources[0].source}）返回有效结果，暂无法进行多库交叉比对。`
            : '暂未从地理库获取到位置信息。'),
      source: geoSources.map((s) => s.source).join(' + ') || '离线库',
      category: 'geo',
      severity: hasCountryDiscrepancy && !isAnycastInfra ? 'medium' : 'info',
    },
  ];

  // 家宽 NAS 与常规服务端口仅添加中性提示信号，绝不改变 ipType 且绝不单独扣分
  if (
    online?.exposedServices &&
    (online.exposedServices.ports.length > 0 ||
      online.exposedServices.tags.length > 0)
  ) {
    signals.push({
      id: 'sig-exposed-services',
      name: '对外开放端口观测',
      status: 'notice',
      value:
        online.exposedServices.ports.length > 0
          ? `近期观测端口：${online.exposedServices.ports.slice(0, 8).join(', ')}`
          : `近期服务标签：${online.exposedServices.tags.slice(0, 5).join(', ')}`,
      reason:
        '近期被动扫描观测到对外开放端口或服务指纹（常见于家宽 NAS、个人站点或常规服务器，仅作中性参考，不改变网络类型且不单独扣分）。',
      source: online.exposedServices.source || 'Shodan InternetDB',
      category: 'reputation',
      severity: 'info',
    });
  }

  const dataFreshness: IpDataFreshness = {
    offlineBuiltAt: offline.builtAt,
    onlineFetchedAt: online?.fetchedAt ?? null,
    onlineSource: online?.source ?? null,
    degraded,
    degradeReason,
    ...(online?.upstreamObservedAt !== undefined
      ? { upstreamObservedAt: online.upstreamObservedAt }
      : {}),
    ...(online?.cacheExpiresAt !== undefined
      ? { cacheExpiresAt: online.cacheExpiresAt }
      : {}),
  };

  const offlineNeighborPtr = (
    offline as OfflineLookupResult & { neighborPtr?: NeighborPtrSummary }
  ).neighborPtr;
  const rawNeighborPtr = input.neighborPtr ?? offlineNeighborPtr;
  const passthroughAsnScale: AsnScaleInfo | undefined =
    offline.asnScale && typeof offline.asnScale === 'object'
      ? offline.asnScale
      : undefined;
  const passthroughBgpAdjacency: BgpAdjacencyInfo | undefined =
    offline.bgpAdjacency && typeof offline.bgpAdjacency === 'object'
      ? offline.bgpAdjacency
      : undefined;
  const passthroughNeighborPtr: NeighborPtrSummary | undefined =
    rawNeighborPtr && typeof rawNeighborPtr === 'object'
      ? rawNeighborPtr
      : undefined;

  return {
    ip: parsed.normalized,
    version: parsed.version,
    isPrivate: parsed.isPrivate,
    queriedAt,
    cacheStatus,
    dataFreshness,
    score: scoreSummary,
    ipType,
    ipTypeLabel,
    ipTypeReasonCode,
    ipTypeSource,
    ipTypeEvidence,
    ptr: ptrInfo,
    ...(passthroughNeighborPtr ? { neighborPtr: passthroughNeighborPtr } : {}),
    // Reference fields are added only after verdicts, scores and signals are complete.
    asn: !asnInfo.domain && offline.ipLocateDomain
      ? { ...asnInfo, domain: offline.ipLocateDomain, domainSource: 'IPLocate' }
      : asnInfo,
    ...(passthroughAsnScale ? { asnScale: passthroughAsnScale } : {}),
    geo: offline.geoReferences?.length ? { ...geo, references: offline.geoReferences } : geo,
    nativeCheck,
    neighbor,
    flags,
    ...(online?.dnsblResults ? { dnsblResults: online.dnsblResults } : {}),
    ...(online?.dnsblStats ? { dnsblStats: online.dnsblStats } : {}),
    ...(passthroughBgpAdjacency ? { bgpAdjacency: passthroughBgpAdjacency } : {}),
    ...(registry ? { registry } : {}),
    ...(subleaseInfo ? { subleaseInfo } : {}),
    ...(online?.externalConsensus ? { externalConsensus: online.externalConsensus } : {}),
    ...(online?.asnTraffic ? { asnTraffic: online.asnTraffic } : {}),
    ...(online?.exposedServices ? { exposedServices: online.exposedServices } : {}),
    anonymousNetwork,
    signals,
    latencyMs,
  };
}
