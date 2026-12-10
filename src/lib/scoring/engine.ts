import {
  getBackboneTransitAsn,
  IP_TYPE_LABELS,
  KNOWN_ASNS,
  mapIpverseCategoryToType,
  matchAsnOrgKeywords,
  resolveIpTypeLabel,
} from '@/lib/datasets/asn-classify';
import { countryCodeToZh, type ParsedIp } from '@/lib/datasets/ip-utils';
import { evaluatePtrResidentialEvidence } from '@/lib/datasets/ptr-ownership';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import {
  resolveDnsblZoneRules,
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_MODEL_VERSION,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
} from '@/lib/scoring/rules-metadata';
import type {
  AsnInfo,
  AsnScaleInfo,
  BgpAdjacencyInfo,
  DnsblCategory,
  DnsblSummaryStats,
  DnsblZoneResult,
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
  RiskFlags,
  ScoreAppliedCap,
  ScoreBreakdownItem,
  ScoreGrade,
  ScoreGradeLabel,
  ScoreSummary,
  SignalItem,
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
  datacenterName?: string | null;
  /** 实时 DNSBL 命中列表（如 SpamCop / Barracuda / Blocklist.de / DroneBL / 0spam / dan.me.uk / JustSpam） */
  dnsblHits?: string[];
  dnsblChecked?: number;
  dnsblResults?: DnsblZoneResult[];
  dnsblStats?: DnsblSummaryStats;
  dnsblParserVersion?: number;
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
    case 'realtime_dnsbl':
      return { group: 'blacklist', tag: 'DNSBL 命中', specificity: 20 };
    case 'ipsum_low':
      return { group: 'blacklist', tag: '轻度黑名单', specificity: 15 };
    case 'bitwire_inbound':
      return { group: 'blacklist', tag: '入站扫描记录', specificity: 10 };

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
  const asnInfo: AsnInfo = {
    asn: asnNum,
    org: asnOrg,
    handle: offline.asn.handle,
    domain: offline.asn.domain,
    country: offline.asn.country,
    category: offline.asn.category,
    networkRole: offline.asn.networkRole,
    route: parsed.cidr24 ?? parsed.cidr48 ?? null,
    source: offline.asn.asn
      ? offline.asn.category
        ? 'origin-asn + ipverse/as-metadata'
        : 'origin-asn (PDDL)'
      : online?.asn
        ? online.source
        : '未命中',
  };

  // -------------------------------------------------------------------------
  // 2. 多库归属地融合与归一化分歧对比（DB-IP + sapics/user-country + ipwho.is）
  // -------------------------------------------------------------------------
  const geoSources: GeoLocation[] = [];

  if (offline.geo.countryCode) {
    geoSources.push({
      source: offline.geo.source || 'DB-IP Lite',
      countryCode: offline.geo.countryCode,
      countryName: countryCodeToZh(offline.geo.countryCode),
      region: offline.geo.region,
      city: offline.geo.city,
    });
  }

  if (offline.secondaryGeoCountry) {
    geoSources.push({
      source: 'sapics/user-country (PDDL)',
      countryCode: offline.secondaryGeoCountry,
      countryName: countryCodeToZh(offline.secondaryGeoCountry),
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

  const primaryGeo: GeoLocation = geoSources[0] ?? {
    source: '未知',
    countryCode: null,
    countryName: null,
    region: null,
    city: null,
  };

  const enrichedPrimary: GeoLocation = { ...primaryGeo };
  for (const s of geoSources.slice(1)) {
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

  // 归一化城市名比对，避免 "Los Angeles (Downtown Los Angeles)" vs "Los Angeles" 误报分歧
  const normalizedCitiesMap = new Map<string, string>();
  let citySourceCount = 0;
  for (const g of geoSources) {
    if (g.city && g.city.trim()) {
      citySourceCount++;
      const norm = normalizeCityName(g.city);
      if (norm && !normalizedCitiesMap.has(norm)) {
        normalizedCitiesMap.set(norm, g.city.trim());
      }
    }
  }
  const uniqueNormalizedCities = Array.from(normalizedCitiesMap.keys());

  const isAnycastInfra =
    PUBLIC_ANYCAST_DNS_IPS.has(parsed.normalized) ||
    knownAsn?.kind === 'cdn' ||
    (offline.cloud.isCdnEdge && knownAsn?.kind !== 'vps_dirty');

  const sourceCount = geoSources.length;
  const hasCountryDiscrepancy = sourceCount >= 2 && uniqueCountries.length > 1;
  const hasCityDiscrepancy =
    !hasCountryDiscrepancy &&
    citySourceCount >= 2 &&
    uniqueNormalizedCities.length > 1;
  const discrepancyLevel: GeoDiscrepancyLevel = hasCountryDiscrepancy
    ? 'country'
    : hasCityDiscrepancy
      ? 'city'
      : 'none';
  const hasDiscrepancy = discrepancyLevel !== 'none';

  let discrepancyNote: string | null = null;
  if (hasCountryDiscrepancy) {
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
  // 4. 风险旗标与 IP 类型综合判定（含 Apple Private Relay 豁免 + DNSBL 规则表解析）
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
  }

  const resolvedDnsblHits: ResolvedDnsblHit[] = [];
  const rawDnsblResults = online?.dnsblResults;
  if (Array.isArray(rawDnsblResults) && rawDnsblResults.length > 0) {
    for (const r of rawDnsblResults) {
      if (r.status !== 'listed') continue;
      const codes =
        Array.isArray(r.codes) && r.codes.length > 0
          ? r.codes
          : r.code
            ? [r.code]
            : undefined;
      const resolved = resolveDnsblZoneRules(r.zoneId || r.name, codes);
      resolvedDnsblHits.push({
        zoneId: resolved.zoneId ?? r.zoneId,
        name: r.name || resolved.name,
        category: resolved.category,
        deltaWeight: resolved.deltaWeight,
        canCap: resolved.canCap,
        exemptOnAccessSingle: resolved.exemptOnAccessSingle,
        includeInAiActiveBlacklist: resolved.includeInAiActiveBlacklist,
        meaning: r.meaning || resolved.meaning,
      });
    }
  } else if (Array.isArray(online?.dnsblHits) && online.dnsblHits.length > 0) {
    const seenHitNames = new Set<string>();
    for (const hitName of online.dnsblHits) {
      if (!hitName || seenHitNames.has(hitName)) continue;
      seenHitNames.add(hitName);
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
  const nonTorDnsblHits = resolvedDnsblHits.filter((h) => h.category !== 'tor_exit');
  const hasOnlineTorDnsbl = !isAnycastInfra && torDnsblHits.length > 0;

  const kw = matchAsnOrgKeywords(asnOrg);
  const isRelay = Boolean(offline.cloud.isRelay);
  const isTor = Boolean(
    offline.risk.isTorExit || (!isAnycastInfra && online?.isTor) || hasOnlineTorDnsbl,
  );
  const isOfflineVpn = Boolean(offline.cloud.isVpn);
  const isVpnBackboneAsn =
    !isAnycastInfra && !isRelay && (knownAsn?.kind === 'vpn' || kw.isVpnOrg);
  const isVpn = !isAnycastInfra && !isRelay && Boolean(isOfflineVpn || online?.isVpn);
  const isProxy =
    !isAnycastInfra && !isRelay && Boolean(online?.isProxy || offline.risk.isBotProxy);
  const dnsblHits = resolvedDnsblHits.map((h) => h.name);
  const hasOfflineMalicious =
    offline.risk.ipsumHits > 0 ||
    offline.risk.inBitwire ||
    offline.risk.inSpamhausDrop ||
    offline.asn.inAsnDrop ||
    offline.risk.isBotProxy ||
    isTor ||
    isVpn ||
    isProxy;
  const isBot = Boolean(online?.isBot || offline.risk.isBotProxy);
  const isBogon = Boolean(parsed.isBogon || online?.isBogon);

  const cloudProvider = isRelay
    ? 'Apple iCloud Private Relay'
    : knownAsn &&
        (knownAsn.kind === 'cloud' ||
          knownAsn.kind === 'vps_dirty' ||
          knownAsn.kind === 'cdn' ||
          knownAsn.kind === 'vpn')
      ? knownAsn.provider
      : normalizeProviderName(
          online?.datacenterName ??
            (offline.cloud.matched && !isOfflineVpn ? offline.cloud.provider : null)
        );

  const vpnProvider =
    online?.vpnService ??
    (isOfflineVpn ? offline.cloud.provider : null) ??
    (isRelay ? 'Apple iCloud Private Relay' : null) ??
    (knownAsn?.kind === 'vpn' ? knownAsn.provider : null);

  const ipverseCat = offline.asn.category?.trim().toLowerCase() ?? null;
  const ipverseRole = offline.asn.networkRole?.trim().toLowerCase() ?? null;
  const ipverseType = mapIpverseCategoryToType(offline.asn.category);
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

  let ipType: IpType = 'unknown';
  let ipTypeReasonCode: IpTypeReasonCode = 'unknown';
  let ipTypeSource = '综合推断';

  const isConfirmedMobile =
    !isRelay && (Boolean(online?.isMobile) || knownAsn?.kind === 'mobile');

  const isConfirmedDatacenter =
    !isRelay &&
    (Boolean(online?.isDatacenter) ||
      offline.cloud.isDatacenter ||
      isOfflineVpn ||
      ipverseType === 'datacenter' ||
      onlineCompanyType === 'datacenter' ||
      knownAsn?.kind === 'cloud' ||
      knownAsn?.kind === 'vps_dirty' ||
      knownAsn?.kind === 'cdn' ||
      knownAsn?.kind === 'vpn');

  if (isRelay) {
    ipType = 'business';
    ipTypeReasonCode = 'apple_private_relay';
    ipTypeSource = 'Apple Private Relay 官方出口段';
  } else if (isConfirmedMobile) {
    ipType = 'mobile';
    ipTypeReasonCode = 'known_mobile';
    ipTypeSource = online?.isMobile ? online.source : '已知移动运营商 ASN';
  } else if (isConfirmedDatacenter) {
    ipType = 'datacenter';
    ipTypeReasonCode =
      !online?.isDatacenter &&
      !offline.cloud.isDatacenter &&
      !isOfflineVpn &&
      !knownAsn &&
      (ipverseType === 'datacenter' || onlineCompanyType === 'datacenter')
        ? 'ipverse_category'
        : 'known_datacenter';
    ipTypeSource = online?.isDatacenter
      ? `${online.source}${offline.cloud.matched ? ' + 离线云段库' : ''}`
      : offline.cloud.matched
        ? '离线云厂商/机房库 (detect-radar / rezmoss)'
        : ipverseType === 'datacenter' || onlineCompanyType === 'datacenter'
          ? 'ipverse/as-metadata'
          : 'ASN 机房特征库';
  } else if (backboneTransit) {
    ipType = 'business';
    ipTypeReasonCode = 'backbone_transit';
    ipTypeSource = `骨干转接网络 ASN 库 (${backboneTransit.source})`;
  } else if (knownAsn?.kind === 'residential') {
    ipType = 'residential';
    ipTypeReasonCode = 'known_residential_whitelist';
    ipTypeSource = '已知宽带运营商 ASN';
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
  } else if (kw.isMobile && ipverseType !== 'datacenter' && !offline.cloud.isDatacenter) {
    ipType = 'mobile';
    ipTypeReasonCode = 'asn_keyword';
    ipTypeSource = 'ASN 机构特征';
  } else if (ipverseCat === 'isp' && ipverseRole === 'access_provider') {
    ipType = 'residential';
    ipTypeReasonCode = 'isp_access_provider';
    ipTypeSource = 'ipverse/as-metadata (access_provider)';
  } else if (ptrInfo.ownershipVerified) {
    ipType = 'residential';
    ipTypeReasonCode = 'ptr_verified_residential';
    ipTypeSource = 'Cloudflare DoH PTR + FCrDNS 归属验证';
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

  const ipTypeLabel = resolveIpTypeLabel(ipType, ipTypeReasonCode);
  const isBackboneTransit = ipTypeReasonCode === 'backbone_transit';
  const isDatacenter = ipType === 'datacenter';
  const isMobile = ipType === 'mobile';
  const isMobileOrCgnat =
    isMobile || offline.asn.networkRole?.trim().toLowerCase() === 'cgnat';
  const isAccessNetwork =
    ipType === 'residential' || ipType === 'mobile' || ipType === 'isp_unverified';
  const isDirtyVps = knownAsn?.kind === 'vps_dirty';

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
  const onlineExternalAbuser =
    Boolean(online?.isAbuser) && !online?.source?.includes('DNSBL');
  const isAbuser = Boolean(
    onlineExternalAbuser ||
      effectiveDnsblAbuse ||
      offline.risk.inSpamhausDrop ||
      offline.asn.inAsnDrop
  );

  // 统一黑名单摘要（覆盖 engine.ts 全部实际扣分的黑名单源，消除首屏与账单口径不一致）
  const blacklistLabels: string[] = [];
  if (offline.risk.ipsumHits > 0) {
    blacklistLabels.push(`IPsum ${offline.risk.ipsumHits} 源`);
  }
  if (offline.risk.inBitwire) {
    blacklistLabels.push('Bitwire 出站');
  }
  if (offline.risk.inSpamhausDrop) {
    blacklistLabels.push('Spamhaus DROP');
  }
  if (offline.asn.inAsnDrop) {
    blacklistLabels.push('Spamhaus ASN-DROP');
  }
  if (offline.risk.isBotProxy) {
    blacklistLabels.push('Avastel 代理 Bot');
  }
  if (effectiveDnsblHits.length > 0) {
    blacklistLabels.push(`DNSBL(${effectiveDnsblHits.join('/')})`);
  }

  const blacklistHitCount = blacklistLabels.length;
  const blacklistSummary =
    blacklistHitCount > 0
      ? `命中 ${blacklistLabels.join(' · ')}`
      : isResidentialSingleDnsblExempt && exemptMailPolicyHit
        ? `本次查询名单未见高危命中（仅邮件列表 ${exemptMailPolicyHit.name} 提示）`
        : mobileDroneblExemptHits.length > 0
          ? `本次查询名单未见高危命中（移动/CGNAT 共享出口 ${mobileDroneblExemptHits.map((h) => h.name).join('/')} 提示）`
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
    isTor,
    isVpn: isVpn || isVpnBackboneAsn,
    isProxy,
    isDatacenter,
    isMobile,
    isAbuser,
    isBot,
    isRelay,
    isBogon,
    ipsumHits: offline.risk.ipsumHits,
    inBitwire: offline.risk.inBitwire,
    inSpamhausDrop: offline.risk.inSpamhausDrop,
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
    evidenceCount++; // 离线黑名单 / Tor / 邻居库
    evidenceCount++; // 离线云 / 中继 / VPN 库
  }
  if (online?.geo) evidenceCount++;
  if ((online?.dnsblChecked ?? 0) > 0 || (online?.dnsblStats?.succeeded ?? 0) > 0) {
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
    // 6.1 Tor 出口（离线 Tor 名单与 dan.me.uk 实时列表去重，不重复扣分）
    if (isTor) {
      const torSources: string[] = [];
      if (offline.risk.isTorExit) torSources.push('SecOps Tor Exit List (MIT)');
      if (hasOnlineTorDnsbl) torSources.push('dan.me.uk Tor Exit (实时 DNSBL)');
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

    // 6.3 Spamhaus DROP / ASN-DROP / Bitwire / 实时 DNSBL
    if (offline.risk.inSpamhausDrop) {
      addItem({
        id: 'spamhaus_drop',
        label: 'Spamhaus DROP 极恶意网段',
        reason: '所属网段被列入 Spamhaus DROP（被盗用或纯恶意租用网段），属于最高级别黑名单。',
        delta: C.spamhausDrop.delta,
        cap: C.spamhausDrop.cap,
        source: 'Spamhaus DROP',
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
      const cap =
        cappableCount >= 2
          ? overlappedWithIpsum
            ? C.dnsbl.capMultiOverlapped
            : C.dnsbl.capMulti
          : cappableCount === 1
            ? overlappedWithIpsum
              ? C.dnsbl.capSingleOverlapped
              : C.dnsbl.capSingle
            : undefined;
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
        source: 'Cloudflare DoH 实时 DNSBL',
        severity: cappableCount >= 2 ? 'critical' : cappableCount === 1 ? 'high' : 'low',
        category: 'reputation',
      });
    }

    // 6.4 确认商业 VPN / 代理 / Bot 代理段
    if (isVpn) {
      addItem({
        id: 'vpn_confirmed',
        label: vpnProvider ? `确认商业 VPN 出口（${vpnProvider}）` : '确认商业 VPN 出口',
        reason: '该 IP 属于已知商业 VPN 共享出口节点，大量用户共用且极易被风控系统标记。',
        delta: C.vpnConfirmed.delta,
        cap: C.vpnConfirmed.cap,
        source: isOfflineVpn
          ? 'Joe12387 VPN Lists (CC0)'
          : online?.source || '在线风控源',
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

    if (isProxy) {
      addItem({
        id: 'proxy_confirmed',
        label: offline.risk.isBotProxy ? '高频代理 Bot 活跃段' : '确认代理 / 开放代理节点',
        reason: '命中公开代理 Bot 或开放代理情报库，账号注册与登录极易触发风控拦截。',
        delta: C.proxyConfirmed.delta,
        cap: C.proxyConfirmed.cap,
        source: offline.risk.isBotProxy
          ? 'avastel-bot-ips-lists (MIT)'
          : online?.source || '风控情报源',
        severity: 'high',
        category: 'anonymizer',
      });
    }

    // 6.5 IP 类型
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

      if (isDirtyVps && !isAnycastInfra) {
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
      addItem({
        id: 'isp_unverified',
        label: '运营商网络 · 未确认家宽',
        reason:
          '所属 ASN 登记为运营商（ISP），但暂缺家庭宽带接入段（access_provider）、白名单或有效反向解析归属证据，仅作轻微区分扣分。',
        delta: C.ispUnverified.delta,
        source: ipTypeSource,
        severity: 'info',
        category: 'type',
      });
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
  const ipTypeEvidence = `${evidenceNetworkLabel} · ${evidenceTypeDesc} · ${evidencePtrDesc}`;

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
        : isAnycastInfra
          ? `Anycast 基础设施 · ${cloudProvider ?? asnOrg ?? 'CDN/DNS'}`
          : isBackboneTransit
            ? '骨干网'
            : cloudProvider && isDatacenter
              ? `${ipTypeLabel} · ${cloudProvider}`
              : ipTypeLabel,
      reason: isRelay
        ? '命中 Apple 官方 iCloud Private Relay 出口段，属于合规隐私中继，已豁免机房/代理重扣。'
        : isBackboneTransit
          ? `归属于纯骨干转接/批发传输网络（${backboneTransit?.provider ?? asnOrg ?? `AS${asnNum}`}），不直接提供家庭宽带接入。`
          : ipType === 'residential'
            ? '归属于常规宽带运营商（ISP）并具备接入证据，属于自然用户出口类型。'
            : ipType === 'isp_unverified'
              ? '所属 ASN 登记为运营商（ISP），但暂缺家庭接入段、白名单或有效反向解析归属证据。'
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
        offline.risk.inSpamhausDrop ||
        offline.asn.inAsnDrop ||
        effectiveDnsblEntries.filter((h) => h.canCap).length >= 2 ||
        (offline.risk.ipsumHits >= 1 && offline.risk.inBitwire)
          ? 'critical'
          : blacklistHitCount > 0
            ? 'risk'
            : offline.risk.inBitwireInbound ||
                isResidentialSingleDnsblExempt ||
                mobileDroneblExemptHits.length > 0
              ? 'notice'
              : offline.datasetsLoaded
                ? 'clean'
                : 'unknown',
      value: blacklistSummary,
      reason:
        blacklistHitCount > 0
          ? '在公开恶意威胁情报库（IPsum / Bitwire / Spamhaus DROP / Avastel）或实时 DNSBL 中检索到该 IP，近期存在扫描、攻击或滥用记录。'
          : isResidentialSingleDnsblExempt && exemptMailPolicyHit
            ? `宽带动态地址仅被单家邮件黑名单（${exemptMailPolicyHit.name}）屏蔽直发 SMTP，不代表代理或滥用风险。`
            : mobileDroneblExemptHits.length > 0
              ? '移动蜂窝/CGNAT 共享出口命中 DroneBL，不归责给当前用户。'
              : '未在本次查询的公开黑名单（IPsum、Bitwire 出站、Spamhaus DROP / ASN-DROP、Avastel 与实时 DNSBL）中发现命中。',
      source: 'stamparm/ipsum + bitwire + Spamhaus DROP + Avastel + DoH DNSBL',
      category: 'reputation',
      severity:
        offline.risk.ipsumHits >= 3 ||
        offline.risk.inSpamhausDrop ||
        offline.asn.inAsnDrop
          ? 'critical'
          : blacklistHitCount > 0 && (effectiveDnsblEntries.some((h) => h.canCap) || offline.risk.ipsumHits > 0 || offline.risk.inBitwire || offline.risk.isBotProxy)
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
        : isVpn || isProxy
          ? 'risk'
          : isVpnBackboneAsn || isRelay
            ? 'notice'
            : 'clean',
      value: isTor
        ? 'Tor 出口节点'
        : isVpn
          ? vpnProvider
            ? `商业 VPN（${vpnProvider}）`
            : '商业 VPN'
          : isProxy
            ? '代理 / Bot 代理段'
            : isRelay
              ? 'Apple iCloud 私密转发'
              : isVpnBackboneAsn
                ? `高频 VPN 承载网（${knownAsn?.provider ?? ''}）`
                : '未发现匿名出口标记',
      reason: isTor
        ? '命中 Tor 出口节点库，属于最高级别风控拦截特征。'
        : isVpn || isProxy
          ? '命中公开商业 VPN 出口库或代理情报，属于高共享匿名出口。'
          : isRelay
            ? '命中 Apple Private Relay 官方出口段（合规隐私中继）。'
            : '离线 Tor / VPN / 中继库均未标记为匿名代理出口。',
      source: isTor
        ? offline.risk.isTorExit && hasOnlineTorDnsbl
          ? 'SecOps Tor Exit List + dan.me.uk Tor Exit'
          : hasOnlineTorDnsbl
            ? 'dan.me.uk Tor Exit (实时 DNSBL)'
            : 'SecOps Tor Exit List'
        : isOfflineVpn
          ? 'Joe12387 VPN Lists (CC0)'
          : isRelay
            ? 'Apple Private Relay CSV'
            : '离线匿名网络库',
      category: 'anonymizer',
      severity: isTor
        ? 'critical'
        : isVpn || isProxy
          ? 'high'
          : isVpnBackboneAsn || isRelay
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
          : hasCityDiscrepancy || (hasCountryDiscrepancy && isAnycastInfra)
            ? 'notice'
            : sourceCount >= 2
              ? 'clean'
              : sourceCount === 1
                ? 'notice'
                : 'unknown',
      value:
        sourceCount >= 2
          ? `${enrichedPrimary.countryName ?? enrichedPrimary.countryCode ?? '未知'}${enrichedPrimary.city ? ` · ${enrichedPrimary.city}` : ''}（${sourceCount} 源）`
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

  const dataFreshness: IpDataFreshness = {
    offlineBuiltAt: offline.builtAt,
    onlineFetchedAt: online?.fetchedAt ?? null,
    onlineSource: online?.source ?? null,
    degraded,
    degradeReason,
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
    asn: asnInfo,
    ...(passthroughAsnScale ? { asnScale: passthroughAsnScale } : {}),
    geo,
    nativeCheck,
    neighbor,
    flags,
    ...(online?.dnsblResults ? { dnsblResults: online.dnsblResults } : {}),
    ...(online?.dnsblStats ? { dnsblStats: online.dnsblStats } : {}),
    ...(passthroughBgpAdjacency ? { bgpAdjacency: passthroughBgpAdjacency } : {}),
    signals,
    latencyMs,
  };
}
