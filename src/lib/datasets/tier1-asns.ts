/**
 * 已知 Tier 1 国际无 transit 费对等骨干网络（Settlement-Free Peering）静态名单。
 *
 * 事实出处：
 * - Wikipedia "Tier 1 network" (List of Tier 1 networks): https://en.wikipedia.org/wiki/Tier_1_network
 * - PeeringDB ASN 数据库: https://www.peeringdb.com/
 *
 * 仅作骨干属性展示标识，不单独决定住宅判定或直接改变纯净度分数。
 */

export interface Tier1AsnInfo {
  asn: number;
  name: string;
  /** Wikipedia "Tier 1 network" 条目事实来源 */
  wikipediaSource: string;
  /** PeeringDB ASN 官方档案页 */
  peeringDbSource: string;
  note: string;
}

const WIKIPEDIA_TIER1_URL = 'https://en.wikipedia.org/wiki/Tier_1_network';

export const TIER1_ASNS: Readonly<Record<number, Tier1AsnInfo>> = {
  174: {
    asn: 174,
    name: 'Cogent Communications',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/174',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  209: {
    asn: 209,
    name: 'Lumen Technologies (CenturyLink / Qwest)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/209',
    note: 'US legacy Qwest/CenturyLink backbone under Lumen',
  },
  701: {
    asn: 701,
    name: 'Verizon Enterprise Solutions (UUNET)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/701',
    note: 'Global settlement-free backbone (with legacy access ranges)',
  },
  1299: {
    asn: 1299,
    name: 'Arelion (formerly Telia Carrier)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/1299',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  2914: {
    asn: 2914,
    name: 'NTT Communications (GIN)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/2914',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  3257: {
    asn: 3257,
    name: 'GTT Communications (Tinet)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/3257',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  3320: {
    asn: 3320,
    name: 'Deutsche Telekom AG (DTAG)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/3320',
    note: 'European Tier 1 backbone (also operates residential broadband)',
  },
  3356: {
    asn: 3356,
    name: 'Lumen Technologies (Level 3)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/3356',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  3491: {
    asn: 3491,
    name: 'PCCW Global',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/3491',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  3549: {
    asn: 3549,
    name: 'Lumen Technologies (Global Crossing / Level 3)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/3549',
    note: 'Legacy Global Crossing Tier 1 ASN integrated into Lumen/Level 3',
  },
  5511: {
    asn: 5511,
    name: 'Orange Wholesale International (OpenTransit)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/5511',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  6453: {
    asn: 6453,
    name: 'Tata Communications (Teleglobe)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/6453',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  6461: {
    asn: 6461,
    name: 'Zayo Group (AboveNet)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/6461',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  6762: {
    asn: 6762,
    name: 'Telecom Italia Sparkle (Seabone)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/6762',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
  6830: {
    asn: 6830,
    name: 'Liberty Global',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/6830',
    note: 'European Tier 1 backbone (also operates cable residential broadband)',
  },
  7018: {
    asn: 7018,
    name: 'AT&T Services',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/7018',
    note: 'US Tier 1 backbone (also operates residential broadband)',
  },
  12956: {
    asn: 12956,
    name: 'Telxius (Telefonica Global Solutions)',
    wikipediaSource: WIKIPEDIA_TIER1_URL,
    peeringDbSource: 'https://www.peeringdb.com/asn/12956',
    note: 'Global settlement-free IPv4/IPv6 transit-free backbone',
  },
};

const TIER1_ASN_SET = new Set<number>(
  Object.keys(TIER1_ASNS).map((k) => Number(k))
);

export function isTier1Asn(asn: number | null | undefined): boolean {
  if (typeof asn !== 'number' || !Number.isInteger(asn) || asn <= 0) {
    return false;
  }
  return TIER1_ASN_SET.has(asn);
}

export function getTier1AsnInfo(
  asn: number | null | undefined
): Tier1AsnInfo | null {
  if (typeof asn !== 'number' || !Number.isInteger(asn) || asn <= 0) {
    return null;
  }
  return TIER1_ASNS[asn] ?? null;
}
