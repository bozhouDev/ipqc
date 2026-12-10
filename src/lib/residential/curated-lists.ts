/**
 * 真住宅 IP 四关判定受控名单与词边界关键词库（单一真源）。
 *
 * 所有云厂商、机房、IP 租赁商、家宽运营商别名与 PTR 机房后缀均附带公开出处（source），
 * 并严格采用完整词边界或完整 DNS 标签边界匹配，拒绝子串欺骗。
 */

import { matchesDnsLabelSuffix } from '@/lib/datasets/ptr-ownership';
import type { RegistryCuratedMatch, RegistryKeywordTags } from '@/types/ipqc';

export const RULE_BUNDLE_VERSION = '2026.12.10-v1';

export interface CuratedOrgEntry {
  id: string;
  canonicalName: string;
  patterns: readonly string[];
  excludePatterns?: readonly string[];
  source: string;
}

export interface CuratedIspAliasGroup {
  id: string;
  canonicalName: string;
  aliases: readonly string[];
  source: string;
}

export interface CuratedKeywordSpec {
  keyword: string;
  source: string;
}

export interface CuratedHostingPtrSuffix {
  suffix: string;
  provider: string;
  source: string;
}

// ============================================================================
// 1. 受控云厂商 / 机房直接登记机构名单
// ============================================================================

export const CURATED_CLOUD_HOSTING_ORGS: readonly CuratedOrgEntry[] = [
  {
    id: 'aws',
    canonicalName: 'Amazon Web Services (AWS)',
    patterns: ['AMAZON', 'AMAZON WEB SERVICES', 'AMAZON DATA SERVICES', 'AMAZON TECHNOLOGIES', 'AWS'],
    source: 'AWS IP Ranges / ARIN & RIPE RDAP',
  },
  {
    id: 'gcp',
    canonicalName: 'Google Cloud (GCP)',
    patterns: ['GOOGLE LLC', 'GOOGLE CLOUD', 'GOOGLE IRELAND', 'GOOGLE'],
    excludePatterns: ['GOOGLE FIBER'],
    source: 'Google Cloud IP Ranges / ARIN & RIPE RDAP',
  },
  {
    id: 'azure',
    canonicalName: 'Microsoft Azure',
    patterns: ['MICROSOFT CORPORATION', 'MICROSOFT AZURE', 'MICROSOFT LIMITED'],
    source: 'Azure IP Ranges / ARIN RDAP',
  },
  {
    id: 'oracle',
    canonicalName: 'Oracle Cloud',
    patterns: ['ORACLE CORPORATION', 'ORACLE CLOUD', 'ORACLE AMERICA'],
    source: 'Oracle Cloud Infrastructure IP Ranges / ARIN RDAP',
  },
  {
    id: 'alibaba',
    canonicalName: 'Alibaba Cloud',
    patterns: ['ALIBABA', 'ALIBABA CLOUD', 'ALIYUN', 'ALIBABA.COM'],
    source: 'Alibaba Cloud / APNIC & ARIN RDAP',
  },
  {
    id: 'tencent',
    canonicalName: 'Tencent Cloud',
    patterns: ['TENCENT', 'TENCENT CLOUD', 'SHENZHEN TENCENT'],
    source: 'Tencent Cloud / APNIC & ARIN RDAP',
  },
  {
    id: 'huawei',
    canonicalName: 'Huawei Cloud',
    patterns: ['HUAWEI CLOUD', 'HUAWEI INTERNATIONAL', 'HUAWEI SOFTWARE TECHNOLOGIES'],
    source: 'Huawei Cloud / APNIC & RIPE RDAP',
  },
  {
    id: 'vultr',
    canonicalName: 'Vultr (The Constant Company)',
    patterns: ['VULTR', 'VULTR HOLDINGS', 'THE CONSTANT COMPANY', 'CHOOPA'],
    source: 'PeeringDB / ARIN RDAP (Vultr Holdings)',
  },
  {
    id: 'digitalocean',
    canonicalName: 'DigitalOcean',
    patterns: ['DIGITALOCEAN'],
    source: 'DigitalOcean GeoFeed / ARIN RDAP',
  },
  {
    id: 'hetzner',
    canonicalName: 'Hetzner Online',
    patterns: ['HETZNER', 'HETZNER ONLINE'],
    source: 'PeeringDB / RIPE RDAP (Hetzner Online GmbH)',
  },
  {
    id: 'ovh',
    canonicalName: 'OVHcloud',
    patterns: ['OVH', 'OVH SAS', 'OVHCLOUD', 'OVH HOSTING', 'OVH US'],
    source: 'PeeringDB / RIPE & ARIN RDAP (OVH)',
  },
  {
    id: 'linode',
    canonicalName: 'Linode / Akamai Connected Cloud',
    patterns: ['LINODE', 'AKAMAI CONNECTED CLOUD', 'AKAMAI TECHNOLOGIES'],
    source: 'Linode GeoFeed / Akamai ARIN RDAP',
  },
  {
    id: 'contabo',
    canonicalName: 'Contabo',
    patterns: ['CONTABO'],
    source: 'PeeringDB / RIPE & ARIN RDAP (Contabo)',
  },
  {
    id: 'leaseweb',
    canonicalName: 'Leaseweb',
    patterns: ['LEASEWEB'],
    source: 'PeeringDB / RIPE & ARIN RDAP (Leaseweb)',
  },
  {
    id: 'scaleway',
    canonicalName: 'Scaleway / Online SAS',
    patterns: ['SCALEWAY', 'ONLINE SAS', 'ONLINE S.A.S.'],
    source: 'PeeringDB / RIPE RDAP (Scaleway)',
  },
  {
    id: 'm247',
    canonicalName: 'M247',
    patterns: ['M247'],
    source: 'PeeringDB / RIPE RDAP (M247)',
  },
  {
    id: 'datacamp',
    canonicalName: 'Datacamp / CDN77',
    patterns: ['DATACAMP', 'DATACAMP LIMITED', 'CDN77'],
    source: 'PeeringDB / RIPE RDAP (Datacamp Limited)',
  },
  {
    id: 'cloudflare',
    canonicalName: 'Cloudflare',
    patterns: ['CLOUDFLARE'],
    source: 'Cloudflare IP Ranges / ARIN RDAP',
  },
  {
    id: 'fastly',
    canonicalName: 'Fastly',
    patterns: ['FASTLY'],
    source: 'Fastly Public IP List / ARIN RDAP',
  },
  {
    id: 'ibm_softlayer',
    canonicalName: 'IBM Cloud / SoftLayer',
    patterns: ['SOFTLAYER', 'IBM CLOUD'],
    source: 'detect-radar (MIT) / ARIN RDAP',
  },
  {
    id: 'it7_bwh',
    canonicalName: 'IT7 Networks (BandwagonHost)',
    patterns: ['IT7 NETWORKS', 'BANDWAGONHOST'],
    source: 'detect-radar (MIT) / ARIN RDAP',
  },
  {
    id: 'gcore',
    canonicalName: 'G-Core Labs',
    patterns: ['G-CORE', 'GCORE'],
    source: 'PeeringDB / RIPE RDAP',
  },
  {
    id: 'netcup',
    canonicalName: 'netcup',
    patterns: ['NETCUP'],
    source: 'PeeringDB / RIPE RDAP',
  },
  {
    id: 'hosthatch',
    canonicalName: 'HostHatch',
    patterns: ['HOSTHATCH'],
    source: 'PeeringDB / RIPE & ARIN RDAP',
  },
  {
    id: 'frantech_buyvm',
    canonicalName: 'FranTech / BuyVM',
    patterns: ['FRANTECH', 'BUYVM'],
    source: 'PeeringDB / ARIN RDAP',
  },
  {
    id: 'colocrossing',
    canonicalName: 'ColoCrossing',
    patterns: ['COLOCROSSING'],
    source: 'ARIN RDAP',
  },
  {
    id: 'quadranet',
    canonicalName: 'QuadraNet',
    patterns: ['QUADRANET'],
    source: 'ARIN RDAP',
  },
  {
    id: 'hostwinds',
    canonicalName: 'Hostwinds',
    patterns: ['HOSTWINDS'],
    source: 'ARIN RDAP',
  },
  {
    id: 'psychz',
    canonicalName: 'Psychz Networks',
    patterns: ['PSYCHZ'],
    source: 'ARIN RDAP',
  },
  {
    id: 'kamatera',
    canonicalName: 'Kamatera',
    patterns: ['KAMATERA'],
    source: 'PeeringDB / ARIN & RIPE RDAP',
  },
  {
    id: 'selectel',
    canonicalName: 'Selectel',
    patterns: ['SELECTEL'],
    source: 'PeeringDB / RIPE RDAP',
  },
  {
    id: 'timeweb',
    canonicalName: 'TimeWeb',
    patterns: ['TIMEWEB'],
    source: 'RIPE RDAP',
  },
  {
    id: 'aeza',
    canonicalName: 'Aeza Group',
    patterns: ['AEZA'],
    source: 'RIPE RDAP',
  },
  {
    id: 'flyio',
    canonicalName: 'Fly.io',
    patterns: ['FLY.IO'],
    source: 'ARIN RDAP',
  },
  // 商业住宅代理 / 隧道 / 高频 VPS 托管扩展（Codex P0/P1 实测校准）
  {
    id: 'oxylabs',
    canonicalName: 'Oxylabs (Cloud Internet Services)',
    patterns: ['OXYLABS', 'CLOUD-INTERNET-SERVICES', 'CLOUD INTERNET SERVICES'],
    source: 'ARIN & RIPE RDAP / Oxylabs Infrastructure Records (AS396319)',
  },
  {
    id: 'iproyal',
    canonicalName: 'IPRoyal',
    patterns: ['IPROYAL'],
    source: 'RIPE & ARIN RDAP (AS209043 / AS395925)',
  },
  {
    id: 'packethub',
    canonicalName: 'PacketHub',
    patterns: ['PACKETHUB', 'PACKET HUB'],
    source: 'PeeringDB / RIPE & ARIN RDAP (PacketHub S.A.)',
  },
  {
    id: 'eleven_holdings',
    canonicalName: 'Eleven Holdings',
    patterns: ['ELEVEN HOLDINGS', 'HK-ELEVEN'],
    source: 'RIPE & APNIC RDAP (Eleven Holdings Limited / HK-ELEVEN)',
  },
  {
    id: 'bright_data',
    canonicalName: 'Bright Data (Luminati)',
    patterns: ['BRIGHT DATA', 'BRIGHTDATA', 'LUMINATI'],
    source: 'ARIN & RIPE RDAP / Bright Data Public Network Disclosures',
  },
  {
    id: 'evoxt',
    canonicalName: 'Evoxt',
    patterns: ['EVOXT'],
    source: 'APNIC & RIPE RDAP (AS149440 / AS212083 Evoxt)',
  },
  {
    id: 'sharon_networks',
    canonicalName: 'Sharon Networks',
    patterns: ['SHARON NETWORKS', 'SHARONNET'],
    source: 'ARIN & APNIC RDAP (AS396856 Sharon Networks)',
  },
  {
    id: 'moedove',
    canonicalName: 'MoeDove',
    patterns: ['MOEDOVE'],
    source: 'ARIN RDAP (AS53808 MoeDove LLC)',
  },
  {
    id: 'akile',
    canonicalName: 'Akile',
    patterns: ['AKILE', 'AKILECLOUD'],
    source: 'APNIC RDAP (AS61112 Akile Cloud)',
  },
  {
    id: 'bage_cloud',
    canonicalName: 'Bage Cloud',
    patterns: ['BAGE CLOUD', 'BAGECLOUD', 'BAGE'],
    source: 'RIPE & APNIC RDAP (AS63150 / AS152913 Bage Cloud)',
  },
  {
    id: 'dmit',
    canonicalName: 'DMIT',
    patterns: ['DMIT', 'DMIT CLOUD'],
    source: 'PeeringDB / ARIN RDAP (AS906 / AS54574 / AS32519 DMIT)',
  },
  {
    id: 'misaka',
    canonicalName: 'Misaka Network',
    patterns: ['MISAKA', 'MISAKA NETWORK'],
    source: 'PeeringDB / ARIN & RIPE RDAP (AS917 / AS969 / AS23961 / AS35487)',
  },
  {
    id: 'cnservers',
    canonicalName: 'CNSERVERS',
    patterns: ['CNSERVERS'],
    source: 'ARIN RDAP (AS40065 CNSERVERS LLC)',
  },
  {
    id: 'hostsymbol',
    canonicalName: 'Hostsymbol',
    patterns: ['HOSTSYMBOL'],
    source: 'RIPE & ARIN RDAP (Hostsymbol)',
  },
  {
    id: 'estnoc',
    canonicalName: 'EstNOC',
    patterns: ['ESTNOC'],
    source: 'RIPE RDAP (AS206804 EstNOC)',
  },
  {
    id: 'realcloud',
    canonicalName: 'Realcloud',
    patterns: ['REALCLOUD'],
    source: 'RIPE RDAP (Realcloud)',
  },
  {
    id: 'tzulo',
    canonicalName: 'Tzulo',
    patterns: ['TZULO'],
    source: 'ARIN RDAP (AS11878 tzulo, inc.)',
  },
];

// ============================================================================
// 2. 受控 IP 租赁机构名单（命中仅作 unknown 提示，不直接判定失败）
// ============================================================================

export const CURATED_IP_LEASING_ORGS: readonly CuratedOrgEntry[] = [
  {
    id: 'ipxo',
    canonicalName: 'IPXO',
    patterns: ['IPXO', 'IPXO LLC', 'IPXO LIMITED'],
    source: 'IPXO Marketplace / ARIN & RIPE RDAP',
  },
  {
    id: 'ipv4_global',
    canonicalName: 'IPv4.Global (Hilco Streambank)',
    patterns: ['IPV4.GLOBAL', 'IPV4 GLOBAL', 'HILCO STREAMBANK'],
    source: 'IPv4.Global / ARIN & RIPE RDAP',
  },
  {
    id: 'interlir',
    canonicalName: 'InterLIR',
    patterns: ['INTERLIR', 'INTERLIR GMBH'],
    source: 'InterLIR / RIPE NCC LIR Registry',
  },
  {
    id: 'logicweb',
    canonicalName: 'LogicWeb',
    patterns: ['LOGICWEB', 'LOGICWEB INC'],
    source: 'LogicWeb / ARIN & RIPE RDAP',
  },
  {
    id: 'ipnetzone',
    canonicalName: 'IPNetZone',
    patterns: ['IPNETZONE'],
    source: 'ARIN RDAP (IPNetZone Leasing)',
  },
  {
    id: 'veloxmedia',
    canonicalName: 'VeloxMedia',
    patterns: ['VELOXMEDIA'],
    source: 'APNIC & ARIN RDAP (VeloxMedia)',
  },
  {
    id: 'internet_utilities_na',
    canonicalName: 'Internet Utilities NA LLC',
    patterns: ['INTERNET UTILITIES NA LLC', 'INTERNET UTILITIES NA'],
    source: 'ARIN RDAP (16.221.x block verified 2026-12-10)',
  },
];

// ============================================================================
// 3. 受控家宽运营商别名映射表（用于第二关对齐 ASN 机构与 RDAP 直接登记机构）
// ============================================================================

export const CURATED_ISP_ORG_ALIASES: readonly CuratedIspAliasGroup[] = [
  {
    id: 'comcast',
    canonicalName: 'Comcast Cable / Comcast IP Services',
    aliases: [
      'Comcast Cable',
      'Comcast Cable Communications',
      'Comcast IP Services',
      'Comcast Business',
      'Comcast',
    ],
    source: 'ARIN RDAP (AS7922 / BAYAREA-CPE-48 实测对比)',
  },
  {
    id: 'charter_spectrum',
    canonicalName: 'Charter Communications / Spectrum',
    aliases: [
      'Charter Communications',
      'Spectrum',
      'Time Warner Cable',
      'Time Warner Cable Internet',
      'Bright House Networks',
    ],
    source: 'ARIN RDAP / PeeringDB (AS20115 / AS11426 / AS11427 / AS10796 / AS20001)',
  },
  {
    id: 'att',
    canonicalName: 'AT&T Services / AT&T Internet',
    aliases: [
      'AT&T',
      'AT&T Services',
      'AT&T Internet Services',
      'AT&T Corp',
      'AT&T Enterprises',
      'SBC Internet Services',
      'BellSouth.net',
    ],
    source: 'ARIN RDAP / PeeringDB (AS7018)',
  },
  {
    id: 'verizon',
    canonicalName: 'Verizon / Verizon Online',
    aliases: [
      'Verizon',
      'Verizon Business',
      'Verizon Online',
      'Verizon Fios',
      'MCI Communications',
    ],
    source: 'ARIN RDAP / PeeringDB (AS701)',
  },
  {
    id: 'cox',
    canonicalName: 'Cox Communications',
    aliases: ['Cox Communications', 'Cox'],
    source: 'ARIN RDAP / PeeringDB (AS22773)',
  },
  {
    id: 'frontier',
    canonicalName: 'Frontier Communications',
    aliases: ['Frontier Communications', 'Frontier'],
    source: 'ARIN RDAP / PeeringDB (AS5650)',
  },
  {
    id: 'deutsche_telekom',
    canonicalName: 'Deutsche Telekom AG',
    aliases: ['Deutsche Telekom', 'Deutsche Telekom AG', 'DTAG'],
    source: 'RIPE RDAP / PeeringDB (AS3320)',
  },
  {
    id: 'bt',
    canonicalName: 'BT Group / British Telecommunications',
    aliases: [
      'BT',
      'BT Group',
      'British Telecom',
      'British Telecommunications',
      'BT Public Internet Service',
    ],
    source: 'RIPE RDAP / PeeringDB (AS2856)',
  },
  {
    id: 'virgin_media',
    canonicalName: 'Virgin Media',
    aliases: ['Virgin Media', 'Virgin Media Limited', 'NTL'],
    source: 'RIPE RDAP / PeeringDB (AS5089)',
  },
  {
    id: 'orange_fr',
    canonicalName: 'Orange S.A.',
    aliases: ['Orange', 'Orange S.A.', 'Orange France', 'France Telecom'],
    source: 'RIPE RDAP / PeeringDB (AS3215)',
  },
  {
    id: 'vodafone_de',
    canonicalName: 'Vodafone Germany',
    aliases: [
      'Vodafone',
      'Vodafone GmbH',
      'Vodafone Deutschland',
      'Vodafone Kabel Deutschland',
      'Arcor',
      'Arcor AG',
      'Unitymedia',
    ],
    source: 'RIPE RDAP / PeeringDB (AS3209)',
  },
  {
    id: 'astound_rcn',
    canonicalName: 'Astound Broadband / RCN',
    aliases: [
      'RCN',
      'RCN Corporation',
      'Astound Broadband',
      'Wave Division Holdings',
      'Grande Communications',
    ],
    source: 'ARIN RDAP / PeeringDB (AS6079)',
  },
  {
    id: 'free_sas',
    canonicalName: 'Free SAS / Proxad',
    aliases: ['Free SAS', 'Proxad', 'Iliad'],
    source: 'RIPE RDAP / PeeringDB (AS12322)',
  },
  {
    id: 'swisscom',
    canonicalName: 'Swisscom',
    aliases: ['Swisscom', 'Swisscom (Schweiz) AG'],
    source: 'RIPE RDAP / PeeringDB (AS3303)',
  },
  {
    id: 'kpn',
    canonicalName: 'KPN B.V.',
    aliases: ['KPN', 'KPN B.V.'],
    source: 'RIPE RDAP / PeeringDB (AS1136)',
  },
  {
    id: 'liberty_global',
    canonicalName: 'Liberty Global / Ziggo',
    aliases: [
      'Liberty Global',
      'Liberty Global Europe Holding',
      'VodafoneZiggo',
      'Ziggo',
    ],
    source: 'RIPE RDAP / PeeringDB (AS6830)',
  },
  {
    id: 'telstra',
    canonicalName: 'Telstra',
    aliases: ['Telstra', 'Telstra Limited', 'Telstra Corporation'],
    source: 'APNIC RDAP / PeeringDB (AS1221)',
  },
  {
    id: 'china_telecom',
    canonicalName: 'China Telecom',
    aliases: [
      'China Telecom',
      'China Telecom Group',
      'CHINANET',
      'CHINANET-BACKBONE',
    ],
    source: 'APNIC RDAP / PeeringDB (AS4134)',
  },
  {
    id: 'china_unicom',
    canonicalName: 'China Unicom',
    aliases: [
      'China Unicom',
      'China Unicom Group',
      'CNC Group',
      'China Netcom',
    ],
    source: 'APNIC RDAP / PeeringDB (AS4837)',
  },
  {
    id: 'hkt',
    canonicalName: 'HKT / Netvigator',
    aliases: [
      'HKT',
      'HKT Limited',
      'Hong Kong Telecommunications',
      'PCCW-HKT',
      'Netvigator',
    ],
    source: 'APNIC RDAP / PeeringDB (AS4760)',
  },
  {
    id: 'singtel',
    canonicalName: 'Singtel / SingNet',
    aliases: ['Singtel', 'SingNet', 'Singapore Telecommunications'],
    source: 'APNIC RDAP / PeeringDB (AS9506)',
  },
  {
    id: 'chunghwa',
    canonicalName: 'Chunghwa Telecom (HiNet)',
    aliases: [
      'Chunghwa Telecom',
      'Chunghwa Telecom Co., Ltd.',
      'HiNet',
      'HINET-NET',
    ],
    source: 'APNIC & TWNIC RDAP / PeeringDB (AS3462)',
  },
  {
    id: 'ntt_ocn',
    canonicalName: 'NTT Communications / OCN',
    aliases: ['NTT Communications', 'NTT DOCOMO BUSINESS', 'NTT Resonant', 'OCN'],
    source: 'APNIC RDAP / PeeringDB (AS4713)',
  },
  {
    id: 'kddi',
    canonicalName: 'KDDI',
    aliases: ['KDDI', 'KDDI CORPORATION'],
    source: 'APNIC RDAP / PeeringDB (AS2516)',
  },
  {
    id: 'softbank',
    canonicalName: 'SoftBank',
    aliases: ['SoftBank', 'SoftBank Corp', 'SoftBank BB'],
    source: 'APNIC RDAP / PeeringDB (AS17676)',
  },
  {
    id: 'kt',
    canonicalName: 'Korea Telecom (KT)',
    aliases: ['Korea Telecom', 'KT', 'KT Corporation'],
    source: 'APNIC RDAP / PeeringDB (AS4766)',
  },
  {
    id: 'sk_broadband',
    canonicalName: 'SK Broadband',
    aliases: ['SK Broadband', 'Hanaro Telecom'],
    source: 'APNIC RDAP / PeeringDB (AS9318)',
  },
  {
    id: 'lg_uplus',
    canonicalName: 'LG Uplus / LG HelloVision',
    aliases: ['LG Uplus', 'LG HelloVision', 'LG Dacom'],
    source: 'APNIC RDAP / PeeringDB (AS38091)',
  },
  {
    id: 'veon_beeline',
    canonicalName: 'VEON / Beeline / VimpelCom',
    aliases: ['VEON', 'Beeline', 'VimpelCom', 'PJSC VimpelCom'],
    source: 'RIPE RDAP / PeeringDB (AS3216)',
  },
  {
    id: 'rostelecom',
    canonicalName: 'Rostelecom',
    aliases: ['Rostelecom', 'PJSC Rostelecom'],
    source: 'RIPE RDAP / PeeringDB',
  },
  {
    id: 'ctm',
    canonicalName: 'CTM Macau',
    aliases: ['CTM', 'Companhia de Telecomunicacoes de Macau'],
    source: 'APNIC RDAP / PeeringDB (AS4609)',
  },
];

// ============================================================================
// 4. 完整词边界关键词表（第三关登记内容）
// ============================================================================

export const CURATED_HOSTING_KEYWORDS: readonly CuratedKeywordSpec[] = [
  'DATACENTER',
  'DATA-CENTER',
  'DATA CENTER',
  'HOSTING',
  'CLOUD',
  'VPS',
  'VDS',
  'DEDICATED',
  'COLOCATION',
  'COLO',
  'SERVER',
  'SERVERS',
  'PROXY',
  'VPN',
  'TOR',
  'RELAY',
  'IDC',
  'KVM',
  'BAREMETAL',
  'BARE-METAL',
  'EC2',
  'DROPLET',
].map((keyword) => ({
  keyword,
  source: 'IPQC 受控机房与匿名出口词表（完整词边界匹配）',
}));

export const CURATED_ACCESS_KEYWORDS: readonly CuratedKeywordSpec[] = [
  'CPE',
  'BROADBAND',
  'DYNAMIC',
  'POOL',
  'DSL',
  'ADSL',
  'VDSL',
  'FTTH',
  'FTTP',
  'FIBER',
  'FIBRE',
  'RESIDENTIAL',
  'CABLE',
  'DIALUP',
  'DIAL-UP',
  'HOME',
  'GPON',
  'PPPOE',
  'XDSL',
  'HSD',
].map((keyword) => ({
  keyword,
  source: 'IPQC 受控宽带接入词表（完整词边界匹配）',
}));

export const CURATED_STATIC_KEYWORDS: readonly CuratedKeywordSpec[] = [
  'STATIC',
].map((keyword) => ({
  keyword,
  source: 'IPQC 静态宽带标记词表（完整词边界匹配）',
}));

// ============================================================================
// 5. 受控云厂商 / 机房 PTR 后缀表（完整 DNS 标签边界匹配）
// ============================================================================

export const CURATED_HOSTING_PTR_SUFFIXES: readonly CuratedHostingPtrSuffix[] = [
  { suffix: 'compute.amazonaws.com', provider: 'AWS EC2', source: 'AWS Public Documentation' },
  { suffix: 'amazonaws.com', provider: 'AWS', source: 'AWS Public Documentation' },
  { suffix: 'googleusercontent.com', provider: 'Google Cloud', source: 'Google Cloud Documentation' },
  { suffix: 'cloudapp.azure.com', provider: 'Microsoft Azure', source: 'Microsoft Azure Documentation' },
  { suffix: 'cloudapp.net', provider: 'Microsoft Azure', source: 'Microsoft Azure Documentation' },
  { suffix: 'azurewebsites.net', provider: 'Microsoft Azure', source: 'Microsoft Azure Documentation' },
  { suffix: 'vultr.com', provider: 'Vultr', source: 'Vultr PTR Convention' },
  { suffix: 'vultrusercontent.com', provider: 'Vultr', source: 'Vultr PTR Convention' },
  { suffix: 'choopa.net', provider: 'Vultr / Choopa', source: 'ARIN / PTR Convention' },
  { suffix: 'digitaloceandroplets.com', provider: 'DigitalOcean', source: 'DigitalOcean PTR Convention' },
  { suffix: 'digitalocean.com', provider: 'DigitalOcean', source: 'DigitalOcean PTR Convention' },
  { suffix: 'hetzner.com', provider: 'Hetzner', source: 'Hetzner Online PTR Convention' },
  { suffix: 'hetzner.de', provider: 'Hetzner', source: 'Hetzner Online PTR Convention' },
  { suffix: 'your-server.de', provider: 'Hetzner', source: 'Hetzner Online PTR Convention' },
  { suffix: 'ovh.net', provider: 'OVHcloud', source: 'OVH PTR Convention' },
  { suffix: 'ovh.ca', provider: 'OVHcloud', source: 'OVH PTR Convention' },
  { suffix: 'ovh.com', provider: 'OVHcloud', source: 'OVH PTR Convention' },
  { suffix: 'kimsufi.com', provider: 'OVH / Kimsufi', source: 'OVH PTR Convention' },
  { suffix: 'soyoustart.com', provider: 'OVH / So you Start', source: 'OVH PTR Convention' },
  { suffix: 'linodeusercontent.com', provider: 'Linode / Akamai Connected Cloud', source: 'Linode Documentation' },
  { suffix: 'members.linode.com', provider: 'Linode / Akamai Connected Cloud', source: 'Linode Documentation' },
  { suffix: 'linode.com', provider: 'Linode / Akamai Connected Cloud', source: 'Linode Documentation' },
  { suffix: 'contaboserver.net', provider: 'Contabo', source: 'Contabo PTR Convention' },
  { suffix: 'contabo.host', provider: 'Contabo', source: 'Contabo PTR Convention' },
  { suffix: 'leaseweb.com', provider: 'Leaseweb', source: 'Leaseweb PTR Convention' },
  { suffix: 'leaseweb.net', provider: 'Leaseweb', source: 'Leaseweb PTR Convention' },
  { suffix: 'scaleway.com', provider: 'Scaleway', source: 'Scaleway PTR Convention' },
  { suffix: 'online.net', provider: 'Scaleway / Online', source: 'Scaleway PTR Convention' },
  { suffix: 'rev.poneytelecom.eu', provider: 'Scaleway / Online', source: 'Scaleway PTR Convention' },
  { suffix: 'oraclecloud.com', provider: 'Oracle Cloud', source: 'Oracle Cloud PTR Convention' },
  { suffix: 'oraclevcn.com', provider: 'Oracle Cloud', source: 'Oracle Cloud PTR Convention' },
  { suffix: 'alibabacloud.com', provider: 'Alibaba Cloud', source: 'Alibaba Cloud PTR Convention' },
  { suffix: 'm247.com', provider: 'M247', source: 'M247 PTR Convention' },
  { suffix: 'm247.ro', provider: 'M247', source: 'M247 PTR Convention' },
  { suffix: 'cdn77.com', provider: 'Datacamp / CDN77', source: 'Datacamp PTR Convention' },
  { suffix: 'datacamp.co.uk', provider: 'Datacamp', source: 'Datacamp PTR Convention' },
  { suffix: 'netcup.net', provider: 'netcup', source: 'netcup PTR Convention' },
  { suffix: 'psychz.net', provider: 'Psychz Networks', source: 'Psychz PTR Convention' },
  { suffix: 'colocrossing.com', provider: 'ColoCrossing', source: 'ColoCrossing PTR Convention' },
  { suffix: 'quadranet.com', provider: 'QuadraNet', source: 'QuadraNet PTR Convention' },
  { suffix: 'hostwinds.com', provider: 'Hostwinds', source: 'Hostwinds PTR Convention' },
  { suffix: 'buyvm.net', provider: 'BuyVM / FranTech', source: 'FranTech PTR Convention' },
  { suffix: 'frantech.ca', provider: 'BuyVM / FranTech', source: 'FranTech PTR Convention' },
  { suffix: 'ip.evoxt.io', provider: 'Evoxt', source: 'Evoxt PTR Convention' },
  { suffix: 'evoxt.io', provider: 'Evoxt', source: 'Evoxt PTR Convention' },
  { suffix: 'cust.tzulo.com', provider: 'Tzulo', source: 'Tzulo PTR Convention' },
  { suffix: 'tzulo.com', provider: 'Tzulo', source: 'Tzulo PTR Convention' },
  { suffix: 'dmit.io', provider: 'DMIT', source: 'DMIT PTR Convention' },
  { suffix: 'misaka.io', provider: 'Misaka Network', source: 'Misaka PTR Convention' },
  { suffix: 'estnoc.ee', provider: 'EstNOC', source: 'EstNOC PTR Convention' },
  { suffix: 'estnoc.com', provider: 'EstNOC', source: 'EstNOC PTR Convention' },
  { suffix: 'akile.io', provider: 'Akile', source: 'Akile PTR Convention' },
  { suffix: 'bagecloud.com', provider: 'Bage Cloud', source: 'Bage Cloud PTR Convention' },
  { suffix: 'moedove.com', provider: 'MoeDove', source: 'MoeDove PTR Convention' },
  { suffix: 'sharon.io', provider: 'Sharon Networks', source: 'Sharon Networks PTR Convention' },
  { suffix: 'cnservers.com', provider: 'CNSERVERS', source: 'CNSERVERS PTR Convention' },
  { suffix: 'hostsymbol.com', provider: 'Hostsymbol', source: 'Hostsymbol PTR Convention' },
  { suffix: 'packethub.net', provider: 'PacketHub', source: 'PacketHub PTR Convention' },
  { suffix: 'oxylabs.io', provider: 'Oxylabs', source: 'Oxylabs PTR Convention' },
];

// ============================================================================
// 匹配与归一化工具函数
// ============================================================================

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeUpperText(raw: string): string {
  return raw.toUpperCase().replace(/\s+/g, ' ').trim();
}

function matchesWholeBoundaryPhrase(text: string, phrase: string): boolean {
  const haystack = normalizeUpperText(text);
  const needle = normalizeUpperText(phrase);
  if (!haystack || !needle) return false;
  const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRegex(needle)}(?:$|[^A-Z0-9])`);
  return re.test(haystack);
}

function matchCuratedOrgList(
  orgName: string | null | undefined,
  listType: 'cloud_hosting' | 'ip_leasing',
  entries: readonly CuratedOrgEntry[],
): RegistryCuratedMatch | null {
  if (!orgName || !orgName.trim()) return null;
  for (const entry of entries) {
    if (
      entry.excludePatterns?.some((ex) => matchesWholeBoundaryPhrase(orgName, ex))
    ) {
      continue;
    }
    if (entry.patterns.some((pat) => matchesWholeBoundaryPhrase(orgName, pat))) {
      return {
        list: listType,
        entry: entry.canonicalName,
        source: entry.source,
      };
    }
  }
  return null;
}

export function matchCuratedCloudHostingOrg(
  orgName: string | null | undefined,
): RegistryCuratedMatch | null {
  return matchCuratedOrgList(orgName, 'cloud_hosting', CURATED_CLOUD_HOSTING_ORGS);
}

export function matchCuratedIpLeasingOrg(
  orgName: string | null | undefined,
): RegistryCuratedMatch | null {
  return matchCuratedOrgList(orgName, 'ip_leasing', CURATED_IP_LEASING_ORGS);
}

export function matchCuratedRegistryOrg(
  orgName: string | null | undefined,
): RegistryCuratedMatch | null {
  return matchCuratedCloudHostingOrg(orgName) ?? matchCuratedIpLeasingOrg(orgName);
}

const LEGAL_SUFFIX_RE =
  /(?:^|\s)(?:incorporated|corporation|communications|telecomunicaciones|limited|company|pjsc|gmbh|corp|inc|llc|l l c|ltd|plc|sas|pte|jsc|ag|sa|s a|bv|b v|nv|co|lp|llp|ab|oy|as|a s|kk)$/;

/**
 * 归一化机构名称（剔除标点与常见公司法律后缀），用于受控别名比对。
 */
export function normalizeOrgNameForComparison(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' & ')
    .replace(/[.,/\\()[\]{}"'`\-_:;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (let i = 0; i < 4; i++) {
    const next = s.replace(LEGAL_SUFFIX_RE, '').trim();
    if (next === s || !next) break;
    s = next;
  }
  return s;
}

const NORMALIZED_ALIAS_GROUPS = CURATED_ISP_ORG_ALIASES.map((group) => ({
  group,
  normalizedAliases: Array.from(
    new Set(
      group.aliases
        .map((a) => normalizeOrgNameForComparison(a))
        .filter(Boolean),
    ),
  ),
}));

function matchAliasGroup(normOrg: string): CuratedIspAliasGroup | null {
  if (!normOrg) return null;
  for (const item of NORMALIZED_ALIAS_GROUPS) {
    if (item.normalizedAliases.includes(normOrg)) {
      return item.group;
    }
  }
  return null;
}

export interface SameIspOrgResult {
  matched: boolean;
  via: 'alias_table' | 'normalized_exact' | null;
  canonicalName?: string;
  source?: string;
}

/**
 * 判断注册局直接登记机构与 ASN 机构是否经受控别名表（或法律后缀归一化后相等）确认为同一家运营商。
 */
export function areSameIspOrg(
  asnOrg: string | null | undefined,
  registrantOrg: string | null | undefined,
): SameIspOrgResult {
  const normAsn = normalizeOrgNameForComparison(asnOrg);
  const normReg = normalizeOrgNameForComparison(registrantOrg);
  if (!normAsn || !normReg) {
    return { matched: false, via: null };
  }

  const asnGroup = matchAliasGroup(normAsn);
  const regGroup = matchAliasGroup(normReg);
  if (asnGroup && regGroup && asnGroup.id === regGroup.id) {
    return {
      matched: true,
      via: 'alias_table',
      canonicalName: asnGroup.canonicalName,
      source: asnGroup.source,
    };
  }

  if (normAsn === normReg) {
    return {
      matched: true,
      via: 'normalized_exact',
    };
  }

  return { matched: false, via: null };
}

export const RDAP_SANITIZER_VERSION = 2;

/** 仅允许在结构化网段名中匹配、禁止在自由文本 remarks 中匹配的高歧义单词 */
const REMARKS_DISALLOWED_HOSTING_KEYWORDS = new Set(['SERVER', 'SERVERS', 'RELAY']);

/** 移除 remarks 行中的注册局转介/查询服务器固定套话片段（保留同一行中的有效用途文本） */
const REMARK_BOILERPLATE_PHRASE_RE =
  /\b(?:https?:\/\/\S+|whois\.[a-z0-9.-]+|rdap\.[a-z0-9.-]+|(?:whois|rwhois|rdap|nameserver|name|dns|mail|smtp|time|ntp|ldap)[-\s]+servers?)\b/gi;

/** 否定修饰前缀/后缀：防止 "no hosting" / "not a datacenter" / "proxy prohibited" 类文本误命中机房词 */
const CLAUSE_NEGATION_PREFIX_RE =
  /(?:^|\b)(?:no|not|never|neither|nor|prohibit(?:ed)?|forbid(?:den)?|without)\s+(?:[a-z0-9-]+\s+){0,5}$/i;
const CLAUSE_NEGATION_SUFFIX_RE =
  /^\s+(?:is\s+|are\s+)?(?:prohibited|forbidden|not\s+allowed|not\s+permitted)(?:\b|$)/i;

function sanitizeRemarkLineForKeywords(line: string): string {
  return line.replace(REMARK_BOILERPLATE_PHRASE_RE, ' ').replace(/\s+/g, ' ').trim();
}

function isPhraseNegatedInClause(clause: string, phrase: string): boolean {
  const haystack = normalizeUpperText(clause);
  const needle = normalizeUpperText(phrase);
  if (!haystack || !needle) return false;
  const re = new RegExp(`(?:^|[^A-Z0-9])(${escapeRegex(needle)})(?:$|[^A-Z0-9])`, 'g');
  let m: RegExpExecArray | null;
  let foundAny = false;
  let hasPositive = false;
  while ((m = re.exec(haystack)) !== null) {
    foundAny = true;
    const innerOffset = m[0].indexOf(m[1]);
    const idx = m.index + (innerOffset >= 0 ? innerOffset : 0);
    const prefix = haystack.slice(Math.max(0, idx - 48), idx);
    const suffix = haystack.slice(idx + m[1].length, idx + m[1].length + 32);
    if (!CLAUSE_NEGATION_PREFIX_RE.test(prefix) && !CLAUSE_NEGATION_SUFFIX_RE.test(suffix)) {
      hasPositive = true;
      break;
    }
  }
  return foundAny && !hasPositive;
}

function collectKeywordHits(
  text: string,
  specs: readonly CuratedKeywordSpec[],
  options: { excludeKeywords?: ReadonlySet<string>; skipNegated?: boolean } = {},
): string[] {
  const hits: string[] = [];
  const clauses = options.skipNegated
    ? text.split(/[.;,!?\n/]+/).map((c) => c.trim()).filter(Boolean)
    : [text];
  for (const spec of specs) {
    if (options.excludeKeywords?.has(spec.keyword)) continue;
    let matched = false;
    for (const clause of clauses) {
      if (!matchesWholeBoundaryPhrase(clause, spec.keyword)) continue;
      if (options.skipNegated && isPhraseNegatedInClause(clause, spec.keyword)) continue;
      matched = true;
      break;
    }
    if (matched && !hits.includes(spec.keyword)) {
      hits.push(spec.keyword);
    }
  }
  return hits;
}

export interface RdapKeywordBreakdown {
  keywordTags: RegistryKeywordTags;
  nameHostingKeywords: string[];
  remarkHostingKeywords: string[];
  sanitizerVersion: number;
}

/**
 * 分层提取 RDAP 关键词：
 * - 结构化 netname 保留完整受控词表（过滤 WHOIS/DNS SERVER 套话组合）；
 * - 自由文本 remarks 逐行提取，跳过查询服务器套话片段并禁用 SERVER/SERVERS/RELAY 与否定句误命中。
 */
export function extractRdapKeywordBreakdown(
  netname: string | null | undefined,
  remarkLines: readonly (string | null | undefined)[] = [],
): RdapKeywordBreakdown {
  const hosting = new Set<string>();
  const access = new Set<string>();
  const staticSet = new Set<string>();
  const nameHostingSet = new Set<string>();
  const remarkHostingSet = new Set<string>();

  if (typeof netname === 'string' && netname.trim()) {
    const cleanedNetname = sanitizeRemarkLineForKeywords(netname);
    for (const k of collectKeywordHits(cleanedNetname, CURATED_HOSTING_KEYWORDS)) {
      hosting.add(k);
      nameHostingSet.add(k);
    }
    for (const k of collectKeywordHits(netname, CURATED_ACCESS_KEYWORDS)) {
      access.add(k);
    }
    for (const k of collectKeywordHits(netname, CURATED_STATIC_KEYWORDS)) {
      staticSet.add(k);
    }
  }

  for (const rawLine of remarkLines) {
    if (typeof rawLine !== 'string' || !rawLine.trim()) continue;
    const cleanedLine = sanitizeRemarkLineForKeywords(rawLine);
    if (!cleanedLine) continue;
    for (const k of collectKeywordHits(cleanedLine, CURATED_HOSTING_KEYWORDS, {
      excludeKeywords: REMARKS_DISALLOWED_HOSTING_KEYWORDS,
      skipNegated: true,
    })) {
      hosting.add(k);
      remarkHostingSet.add(k);
    }
    for (const k of collectKeywordHits(cleanedLine, CURATED_ACCESS_KEYWORDS)) {
      access.add(k);
    }
    for (const k of collectKeywordHits(cleanedLine, CURATED_STATIC_KEYWORDS)) {
      staticSet.add(k);
    }
  }

  return {
    keywordTags: {
      hosting: [...hosting],
      access: [...access],
      static: [...staticSet],
      sanitizerVersion: RDAP_SANITIZER_VERSION,
    },
    nameHostingKeywords: [...nameHostingSet],
    remarkHostingKeywords: [...remarkHostingSet],
    sanitizerVersion: RDAP_SANITIZER_VERSION,
  };
}

/**
 * 按完整词边界从单行或文本数组逐条派生关键词标签（不跨条目拼接成伪短语）。
 */
export function extractRegistryKeywordTags(
  ...texts: Array<string | null | undefined>
): RegistryKeywordTags {
  const hosting = new Set<string>();
  const access = new Set<string>();
  const staticSet = new Set<string>();
  for (const text of texts) {
    if (typeof text !== 'string' || !text.trim()) continue;
    const cleaned = sanitizeRemarkLineForKeywords(text);
    for (const k of collectKeywordHits(cleaned, CURATED_HOSTING_KEYWORDS, { skipNegated: true })) {
      hosting.add(k);
    }
    for (const k of collectKeywordHits(text, CURATED_ACCESS_KEYWORDS)) {
      access.add(k);
    }
    for (const k of collectKeywordHits(text, CURATED_STATIC_KEYWORDS)) {
      staticSet.add(k);
    }
  }
  return {
    hosting: [...hosting],
    access: [...access],
    static: [...staticSet],
  };
}

export function mergeRegistryKeywordTags(
  ...tagSets: Array<Partial<RegistryKeywordTags> | null | undefined>
): RegistryKeywordTags {
  const hosting = new Set<string>();
  const access = new Set<string>();
  const staticSet = new Set<string>();
  for (const t of tagSets) {
    if (!t) continue;
    for (const k of t.hosting ?? []) if (k) hosting.add(k);
    for (const k of t.access ?? []) if (k) access.add(k);
    for (const k of t.static ?? []) if (k) staticSet.add(k);
  }
  return {
    hosting: [...hosting],
    access: [...access],
    static: [...staticSet],
  };
}

/**
 * 按完整 DNS 标签边界匹配受控云厂商 / 机房 PTR 后缀表。
 */
export function matchCuratedHostingPtrSuffix(
  hostname: string | null | undefined,
): CuratedHostingPtrSuffix | null {
  if (!hostname || !hostname.trim()) return null;
  for (const item of CURATED_HOSTING_PTR_SUFFIXES) {
    if (matchesDnsLabelSuffix(hostname, item.suffix)) {
      return item;
    }
  }
  return null;
}
