/**
 * 已知云厂商、机房、商业 VPN、移动运营商与知名家宽 ASN 分类辅助规则。
 * 结合 MIT 开源项目 harrisonwang/detect-radar 的公开 ASN 清单与关键字逻辑扩展整理。
 */

import type { IpType, IpTypeLabel, IpTypeReasonCode } from '@/types/ipqc';

export interface BackboneTransitAsnInfo {
  provider: string;
  source: string;
  note: string;
}

/**
 * 逐个核实的 16 个纯骨干转接 / 批发传输 / IXP ASN 名单：
 * - 这些 ASN 在 ipverse 中常标注为 cat='isp' 且机构名含电信/运营商字样，但不面向个人住宅用户提供家庭宽带接入。
 * - 已刻意移出 AS6830（Liberty Global，含大量欧洲家宽）、AS9304（HGC，含香港住宅宽带）与 AS20055（Wholesail/Ziply，含美国住宅光纤）。
 * - 混合型 Tier-1 运营商 AS701（Verizon Business/FiOS）、AS3320（Deutsche Telekom）、AS7018（AT&T）与 AS2856（BT）
 *   承载海量真实家宽接入，仍保留在下方 KNOWN_ASNS 住宅白名单中，仅对其具体云/VPN 出口网段按 IP 识别。
 */
export const BACKBONE_TRANSIT_ASNS: Record<number, BackboneTransitAsnInfo> = {
  174: { provider: 'Cogent Communications', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  1299: { provider: 'Arelion (Telia Carrier)', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  2914: { provider: 'NTT America (GIN)', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  3257: { provider: 'GTT Communications', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  3356: { provider: 'Lumen / Level 3', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  3491: { provider: 'PCCW Global', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯国际骨干网络（不同于接入网 HKT AS4760）' },
  3549: { provider: 'Level 3 (Global Crossing)', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  5511: { provider: 'Orange OpenTransit', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 国际纯骨干（不同于法国接入网 Orange AS3215）' },
  6453: { provider: 'Tata Communications', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  6461: { provider: 'Zayo Bandwidth', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  6762: { provider: 'Telecom Italia Sparkle (Seabone)', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  12956: { provider: 'Telxius (Telefonica Global)', source: 'PeeringDB / CAIDA / ipverse', note: 'Tier-1 纯骨干转接网络' },
  23764: { provider: 'China Telecom Global (CTGNet)', source: 'PeeringDB / CAIDA / ipverse', note: '国际批发骨干网络（不同于国内接入 AS4134）' },
  1828: { provider: 'Unitas Global', source: 'PeeringDB / CAIDA / ipverse', note: '批发骨干与企业传输网络' },
  30844: { provider: 'Liquid Intelligent Technologies', source: 'PeeringDB / CAIDA / ipverse', note: '跨区批发骨干传输网络' },
  37704: { provider: 'TESPOK (KIXP Nairobi)', source: 'PeeringDB / CAIDA / ipverse', note: '互联网交换中心与纯骨干互联段' },
};

export function getBackboneTransitAsn(
  asn: number | null | undefined,
): BackboneTransitAsnInfo | null {
  if (typeof asn !== 'number' || !Number.isFinite(asn)) return null;
  return BACKBONE_TRANSIT_ASNS[asn] ?? null;
}

export function resolveIpTypeLabel(
  ipType: IpType,
  reasonCode?: IpTypeReasonCode | null,
): IpTypeLabel {
  if (reasonCode === 'backbone_transit') {
    return '骨干网';
  }
  if (reasonCode === 'curated_leasing_entity') {
    return '运营商网络 · 疑似转租';
  }
  if (reasonCode === 'curated_isp_proxy_asn') {
    return 'ISP 代理段';
  }
  return IP_TYPE_LABELS[ipType];
}

export interface KnownAsnInfo {
  provider: string;
  kind: 'cloud' | 'vps_dirty' | 'cdn' | 'vpn' | 'proxy' | 'mobile' | 'residential';
}

/**
 * 知名云/VPS/CDN/VPN/商业代理/运营商 ASN 精确映射
 * - vps_dirty: 高频率用作代理/机场/批量建站的 VPS 厂商（并非直接判恶意，但配合滥用/邻居污染或作机房提示更精准）
 * - cloud: 大型公有云
 * - cdn: 共享 CDN / Anycast DNS
 * - vpn: 商业 VPN 常用骨干/出口 ASN
 * - proxy: 商业住宅/数据中心代理商专属 ASN（如 Oxylabs / IPRoyal）
 * - mobile: 移动蜂窝运营商
 * - residential: 典型宽带/家宽 ISP
 */
export const KNOWN_ASNS: Record<number, KnownAsnInfo> = {
  // 公有云巨头
  16509: { provider: 'AWS', kind: 'cloud' },
  14618: { provider: 'AWS', kind: 'cloud' },
  15169: { provider: 'Google', kind: 'cloud' },
  396982: { provider: 'Google Cloud', kind: 'cloud' },
  8075: { provider: 'Microsoft Azure', kind: 'cloud' },
  31898: { provider: 'Oracle Cloud', kind: 'cloud' },
  45102: { provider: 'Alibaba Cloud', kind: 'cloud' },
  37963: { provider: 'Alibaba Cloud', kind: 'cloud' },
  132203: { provider: 'Tencent Cloud', kind: 'cloud' },
  45090: { provider: 'Tencent Cloud', kind: 'cloud' },
  136907: { provider: 'Huawei Cloud', kind: 'cloud' },
  55990: { provider: 'Huawei Cloud', kind: 'cloud' },
  36351: { provider: 'IBM Cloud (SoftLayer)', kind: 'cloud' },

  // CDN / Anycast
  13335: { provider: 'Cloudflare', kind: 'cdn' },
  209242: { provider: 'Cloudflare', kind: 'cdn' },
  54113: { provider: 'Fastly', kind: 'cdn' },
  20940: { provider: 'Akamai', kind: 'cdn' },
  16625: { provider: 'Akamai', kind: 'cdn' },
  19281: { provider: 'Quad9', kind: 'cdn' },

  // 高频 VPS / 机房 / 机场常用段
  20473: { provider: 'Vultr (The Constant Company)', kind: 'vps_dirty' },
  14061: { provider: 'DigitalOcean', kind: 'vps_dirty' },
  63949: { provider: 'Akamai / Linode', kind: 'vps_dirty' },
  25820: { provider: 'IT7 Networks (BandwagonHost)', kind: 'vps_dirty' },
  24940: { provider: 'Hetzner', kind: 'cloud' },
  213230: { provider: 'Hetzner', kind: 'cloud' },
  212317: { provider: 'Hetzner', kind: 'cloud' },
  16276: { provider: 'OVH', kind: 'cloud' },
  51167: { provider: 'Contabo', kind: 'vps_dirty' },
  60781: { provider: 'LeaseWeb', kind: 'vps_dirty' },
  30633: { provider: 'LeaseWeb', kind: 'vps_dirty' },
  199524: { provider: 'G-Core', kind: 'vps_dirty' },
  12876: { provider: 'Scaleway', kind: 'cloud' },
  197540: { provider: 'netcup', kind: 'cloud' },
  53667: { provider: 'FranTech / BuyVM', kind: 'vps_dirty' },
  63473: { provider: 'HostHatch', kind: 'vps_dirty' },
  26496: { provider: 'GoDaddy', kind: 'cloud' },
  22612: { provider: 'Namecheap', kind: 'cloud' },
  49505: { provider: 'Selectel', kind: 'vps_dirty' },
  9370: { provider: 'Sakura Internet', kind: 'cloud' },
  7684: { provider: 'Sakura Internet', kind: 'cloud' },
  40509: { provider: 'Fly.io', kind: 'cloud' },
  36007: { provider: 'Kamatera', kind: 'vps_dirty' },
  210644: { provider: 'Aeza', kind: 'vps_dirty' },
  9123: { provider: 'TimeWeb', kind: 'vps_dirty' },
  46562: { provider: 'Performive / Total Server', kind: 'vps_dirty' },
  36352: { provider: 'ColoCrossing', kind: 'vps_dirty' },
  8100: { provider: 'QuadraNet', kind: 'vps_dirty' },
  23033: { provider: 'Wowrack', kind: 'vps_dirty' },
  62567: { provider: 'DigitalOcean', kind: 'vps_dirty' },
  54290: { provider: 'Hostwinds', kind: 'vps_dirty' },
  40676: { provider: 'Psychz Networks', kind: 'vps_dirty' },
  53808: { provider: 'MoeDove', kind: 'vps_dirty' },
  149440: { provider: 'Evoxt', kind: 'vps_dirty' },
  212083: { provider: 'Evoxt', kind: 'vps_dirty' },
  202602: { provider: 'GreenCloud', kind: 'vps_dirty' },
  149132: { provider: 'GreenCloud', kind: 'vps_dirty' },
  396856: { provider: 'Sharon Networks', kind: 'vps_dirty' },
  61112: { provider: 'AkileCloud', kind: 'vps_dirty' },
  63150: { provider: 'Bage Cloud', kind: 'vps_dirty' },
  152913: { provider: 'Bage Cloud', kind: 'vps_dirty' },
  906: { provider: 'DMIT', kind: 'vps_dirty' },
  54574: { provider: 'DMIT', kind: 'vps_dirty' },
  32519: { provider: 'DMIT', kind: 'vps_dirty' },
  917: { provider: 'Misaka Network', kind: 'vps_dirty' },
  969: { provider: 'Misaka Network', kind: 'vps_dirty' },
  23961: { provider: 'Misaka Network', kind: 'vps_dirty' },
  35487: { provider: 'Misaka Network', kind: 'vps_dirty' },
  40065: { provider: 'CNSERVERS', kind: 'vps_dirty' },
  206804: { provider: 'Realcloud / EstNOC', kind: 'vps_dirty' },
  399077: { provider: 'Tcloudnet', kind: 'vps_dirty' },
  11878: { provider: 'Tzulo', kind: 'vps_dirty' },
  1322030: { provider: 'Cloud', kind: 'cloud' },

  // 商业 VPN 与代理基础设施专用/高频出口 ASN
  9009: { provider: 'M247 (VPN/Hosting)', kind: 'vpn' },
  60068: { provider: 'Datacamp / CDN77 (VPN/Hosting)', kind: 'vpn' },
  212238: { provider: 'Datacamp Limited (VPN)', kind: 'vpn' },
  39351: { provider: '31173 Services (Mullvad)', kind: 'vpn' },
  198093: { provider: 'Mullvad / 31173', kind: 'vpn' },
  62044: { provider: 'ZSCALER / VPN', kind: 'vpn' },
  209103: { provider: 'NordVPN / PacketHub', kind: 'vpn' },
  136787: { provider: 'PacketHub / TEFINCOM (NordVPN)', kind: 'vpn' },
  141039: { provider: 'PacketHub (NordVPN)', kind: 'vpn' },
  147049: { provider: 'PacketHub (NordVPN)', kind: 'vpn' },
  207137: { provider: 'PacketHub (NordVPN)', kind: 'vpn' },
  396319: { provider: 'Oxylabs (Cloud Internet Services)', kind: 'proxy' },
  209043: { provider: 'IPRoyal', kind: 'proxy' },
  395925: { provider: 'IPRoyal', kind: 'proxy' },
  58546: { provider: 'Astrill VPN', kind: 'vpn' },
  1367870: { provider: 'VPN', kind: 'vpn' },
  57858: { provider: 'Inter Connects (Mullvad)', kind: 'vpn' },
  206092: { provider: 'IPXO / VPN Hosting', kind: 'vps_dirty' },
  399629: { provider: 'BL Networks (Mullvad)', kind: 'vpn' },
  396356: { provider: 'Maxihost / Latitude', kind: 'vps_dirty' },

  // 移动蜂窝运营商
  21928: { provider: 'T-Mobile USA', kind: 'mobile' },
  22394: { provider: 'Verizon Wireless', kind: 'mobile' },
  20057: { provider: 'AT&T Mobility', kind: 'mobile' },
  9605: { provider: 'NTT DOCOMO Mobile', kind: 'mobile' },
  17676: { provider: 'SoftBank BB / Mobile', kind: 'residential' },
  2516: { provider: 'KDDI', kind: 'residential' },

  // 典型住宅家宽 ISP
  7922: { provider: 'Comcast Cable', kind: 'residential' },
  20115: { provider: 'Charter Communications', kind: 'residential' },
  7018: { provider: 'AT&T Services', kind: 'residential' },
  701: { provider: 'Verizon Business / FiOS', kind: 'residential' },
  22773: { provider: 'Cox Communications', kind: 'residential' },
  5650: { provider: 'Frontier Communications', kind: 'residential' },
  4713: { provider: 'NTT Communications / OCN', kind: 'residential' },
  4760: { provider: 'HKT Limited', kind: 'residential' },
  4134: { provider: 'China Telecom', kind: 'residential' },
  4837: { provider: 'China Unicom', kind: 'residential' },
  9808: { provider: 'China Mobile', kind: 'mobile' },
  3216: { provider: 'VEON / Beeline', kind: 'residential' },
  3320: { provider: 'Deutsche Telekom', kind: 'residential' },
  2856: { provider: 'BT Group', kind: 'residential' },
  5089: { provider: 'Virgin Media', kind: 'residential' },
  3215: { provider: 'Orange S.A.', kind: 'residential' },
  12322: { provider: 'Free SAS', kind: 'residential' },
  3462: { provider: 'Chunghwa Telecom', kind: 'residential' },
  4766: { provider: 'Korea Telecom', kind: 'residential' },
  9318: { provider: 'SK Broadband', kind: 'residential' },
};

const HOSTING_KEYWORDS = [
  'HOSTING',
  'HOST ',
  'VPS',
  'VDS',
  'CLOUD',
  'SERVER',
  'DATACENTER',
  'DATA CENTER',
  'DATA-CENTER',
  'DEDICATED',
  'COLOCATION',
  'COLOC',
  'HEBERG',
  'DIGITALOCEAN',
  'VULTR',
  'CHOOPA',
  'CONSTANT COMPANY',
  'LINODE',
  'HETZNER',
  'OVH',
  'CONTABO',
  'LEASEWEB',
  'M247',
  'DATACAMP',
  'IT7 NETWORKS',
  'BANDWAGON',
  'SCALEWAY',
  'BUYVM',
  'FRANTECH',
  'QUADRA',
  'COLOCROSSING',
  'CLOUDFLARE',
  'FASTLY',
  'AKAMAI',
  'AMAZON',
  'MICROSOFT',
  'ORACLE',
  'MOEDOVE',
  'EVOXT',
  'GREENCLOUD',
  'SHARON NETWORKS',
  'AKILE',
  'CNSERVERS',
  'ESTNOC',
  'TZULO',
];

const MOBILE_KEYWORDS = [
  'MOBILE',
  'WIRELESS',
  'CELLULAR',
  'MOBILITY',
  'T-MOBILE',
  'DOCOMO',
  'VODAFONE',
  'CHINA MOBILE',
];

const VPN_ORG_KEYWORDS = [
  'MULLVAD',
  'NORDVPN',
  'PROTON',
  'SURFSHARK',
  'EXPRESSVPN',
  'CYBERGHOST',
  'PRIVATE INTERNET ACCESS',
  '31173 SERVICES',
  'PACKETHUB',
  'TEFINCOM',
  'ASTRILL',
  'VPN',
];

const PROXY_ORG_KEYWORDS = [
  'OXYLABS',
  'IPROYAL',
  'BRIGHT DATA',
  'LUMINATI',
];

const RESIDENTIAL_ISP_KEYWORDS = [
  'COMCAST',
  'CHARTER',
  'SPECTRUM',
  'AT&T',
  'VERIZON',
  'COX COMM',
  'XFINITY',
  'KDDI',
  'SOFTBANK',
  'CHINANET',
  'CHINA TELECOM',
  'CHINA UNICOM',
  'HKT ',
  'DEUTSCHE TELEKOM',
  'ORANGE',
  'BRITISH TELECOM',
  'VIRGIN MEDIA',
  'CHUNGHWA',
  'BEELINE',
  'ROSTELECOM',
];

export function matchAsnOrgKeywords(org: string | null | undefined): {
  isHosting: boolean;
  isMobile: boolean;
  isVpnOrg: boolean;
  isProxyOrg: boolean;
  isResidentialIsp: boolean;
} {
  if (!org) {
    return {
      isHosting: false,
      isMobile: false,
      isVpnOrg: false,
      isProxyOrg: false,
      isResidentialIsp: false,
    };
  }
  const u = org.toUpperCase();
  const isVpnOrg = VPN_ORG_KEYWORDS.some((kw) => u.includes(kw));
  const isProxyOrg = PROXY_ORG_KEYWORDS.some((kw) => u.includes(kw));
  const isMobile = MOBILE_KEYWORDS.some((kw) => u.includes(kw));
  const isResidentialIsp = RESIDENTIAL_ISP_KEYWORDS.some((kw) => u.includes(kw));

  // Avoid misclassifying "China Telecom" / "NTT" when "IDC" isn't standalone token
  const tokens = u.split(/[^A-Z0-9]+/).filter(Boolean);
  const hasIdcToken = tokens.includes('IDC') || tokens.includes('HOST') || tokens.includes('DC');
  const isHosting =
    hasIdcToken ||
    HOSTING_KEYWORDS.some((kw) => u.includes(kw));

  return { isHosting, isMobile, isVpnOrg, isProxyOrg, isResidentialIsp };
}

export function mapIpverseCategoryToType(category: string | null | undefined): IpType | null {
  if (!category) return null;
  const c = category.toLowerCase();
  if (
    c === 'hosting' ||
    c === 'datacenter' ||
    c === 'cloud' ||
    c === 'content' ||
    c === 'cdn'
  ) {
    return 'datacenter';
  }
  if (c === 'isp' || c === 'residential') return 'residential';
  if (c === 'mobile') return 'mobile';
  if (c === 'business' || c === 'enterprise' || c === 'commercial') return 'business';
  if (c === 'education' || c === 'education_research' || c === 'academic') {
    return 'education';
  }
  if (c === 'government' || c === 'government_admin') return 'government';
  return null;
}

export interface AsnCategoryOverride {
  category: string;
  reason: string;
}

/**
 * 针对 ipverse/as-metadata 粗粒度误标 ASN 类别的定点纠偏表。
 * 仅纠偏离线 ASN category，不绕过具体 IP 的 RDAP/PTR/离线云库强机房反证，也不自动升级为住宅家宽。
 */
export const IPVERSE_CATEGORY_OVERRIDES: Record<number, AsnCategoryOverride> = {
  // True International Gateway (trueinternet.co.th) 为泰国 True 电信国际网关与运营商接入主体，
  // APNIC RDAP 登记为 TRUE INTERNET CO.,LTD.，ipverse 将其粗粒度标为 hosting；
  // 纠偏为 isp 后因 networkRole=midsize_transit 默认归为「运营商网络 · 未确认家宽」。
  38082: {
    category: 'isp',
    reason:
      'True International Gateway (trueinternet.co.th) is a Thai True Corp telecom ISP entity mislabeled as hosting in ipverse',
  },
};

export function resolveEffectiveAsnCategory(
  asn: number | null | undefined,
  rawCategory: string | null | undefined,
): string | null {
  if (typeof asn === 'number' && Number.isFinite(asn)) {
    const override = IPVERSE_CATEGORY_OVERRIDES[asn];
    if (override) return override.category;
  }
  return rawCategory ?? null;
}

export const IP_TYPE_LABELS: Record<IpType, IpTypeLabel> = {
  residential: '住宅家宽',
  isp_unverified: '运营商网络 · 未确认家宽',
  mobile: '移动蜂窝',
  datacenter: '数据中心/机房',
  business: '商业宽带',
  education: '教育机构',
  government: '政府机构',
  unknown: '未知类型',
};
