/**
 * 受控维护的 ASN → PTR 反向域名归属与家庭宽带命名规则表。
 *
 * 原则：
 * 1. ipverse 的 `d`（domain）字段当前全为空，因此必须维护有明确出处的受控映射表。
 * 2. 严格排除 `BACKBONE_TRANSIT_ASNS` 中所有纯骨干/批发/IXP ASN（永不通过 PTR 升级为住宅家宽）。
 * 3. 按完整 DNS 标签边界匹配后缀，拒绝子串欺骗（如 `evilcomcast.net`）。
 * 4. 拒绝基础设施/路由/DNS/邮件/服务器关键词，且孤立片段（`bb`/`res`/`host`/`static`）
 *    除非命中该 ASN 明确收录的具体用户接入命名模式，否则一律拒绝。
 */

import { getBackboneTransitAsn } from '@/lib/datasets/asn-classify';

export interface PtrOwnershipRule {
  asn: number;
  provider: string;
  allowedSuffixes: readonly string[];
  subscriberPatterns?: readonly RegExp[];
  source: string;
}

const CHARTER_SPECTRUM_PATTERNS: readonly RegExp[] = [
  /^(?:(?:cpe|syn|dhcp|dyn|pool|nat|ip|wsip|client|user|hsi|cust|sub)-)?\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}(?:\.[a-z0-9-]+)*\.res\.(?:rr|spectrum)\.com$/,
];

const CHARTER_SPECTRUM_SUFFIXES = [
  'res.rr.com',
  'rr.com',
  'charter.com',
  'res.spectrum.com',
  'spectrum.com',
] as const;

export const ASN_PTR_OWNERSHIP_RULES: Record<number, PtrOwnershipRule> = {
  11339: {
    asn: 11339,
    provider: 'Haxtun Telephone Company',
    allowedSuffixes: ['haxtuntel.net'],
    source: 'ipverse / live DoH PTR check 2026-12-09 (67-223-196-10.haxtuntel.net)',
  },
  12322: {
    asn: 12322,
    provider: 'Free SAS',
    allowedSuffixes: ['proxad.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (c5850-a2-1-62-147-0-10.dial.proxad.net)',
  },
  7922: {
    asn: 7922,
    provider: 'Comcast Cable Communications',
    allowedSuffixes: ['comcast.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (c-73-158-20-5.hsd1.ca.comcast.net)',
  },
  20115: {
    asn: 20115,
    provider: 'Charter Communications / Spectrum',
    allowedSuffixes: CHARTER_SPECTRUM_SUFFIXES,
    subscriberPatterns: CHARTER_SPECTRUM_PATTERNS,
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (syn-071-080-040-007.res.spectrum.com)',
  },
  11426: {
    asn: 11426,
    provider: 'Charter Communications / Spectrum',
    allowedSuffixes: CHARTER_SPECTRUM_SUFFIXES,
    subscriberPatterns: CHARTER_SPECTRUM_PATTERNS,
    source: 'PeeringDB / ARIN RDAP Charter residential PTR zones (2026-12-09)',
  },
  11427: {
    asn: 11427,
    provider: 'Charter Communications / Spectrum',
    allowedSuffixes: CHARTER_SPECTRUM_SUFFIXES,
    subscriberPatterns: CHARTER_SPECTRUM_PATTERNS,
    source: 'PeeringDB / ARIN RDAP Charter residential PTR zones (2026-12-09)',
  },
  10796: {
    asn: 10796,
    provider: 'Charter Communications / Spectrum',
    allowedSuffixes: CHARTER_SPECTRUM_SUFFIXES,
    subscriberPatterns: CHARTER_SPECTRUM_PATTERNS,
    source: 'PeeringDB / ARIN RDAP Charter residential PTR zones (2026-12-09)',
  },
  20001: {
    asn: 20001,
    provider: 'Charter Communications / Spectrum',
    allowedSuffixes: CHARTER_SPECTRUM_SUFFIXES,
    subscriberPatterns: CHARTER_SPECTRUM_PATTERNS,
    source: 'PeeringDB / ARIN RDAP Charter residential PTR zones (2026-12-09)',
  },
  7018: {
    asn: 7018,
    provider: 'AT&T Services',
    allowedSuffixes: ['sbcglobal.net', 'att.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (adsl-99-50-20-9.dsl.pltn13.sbcglobal.net)',
  },
  2856: {
    asn: 2856,
    provider: 'BT Group',
    allowedSuffixes: ['btcentralplus.com', 'btopenworld.com', 'btinternet.com'],
    subscriberPatterns: [
      /^host\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\.range\d{1,3}-\d{1,3}\.(?:btcentralplus\.com|btopenworld\.com|btinternet\.com)$/,
    ],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (host86-140-10-5.range86-140.btcentralplus.com)',
  },
  3320: {
    asn: 3320,
    provider: 'Deutsche Telekom AG',
    allowedSuffixes: ['t-ipconnect.de', 't-dialin.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (p54840a05.dip0.t-ipconnect.de)',
  },
  3215: {
    asn: 3215,
    provider: 'Orange S.A. (France)',
    allowedSuffixes: ['wanadoo.fr', 'orange.fr'],
    source: 'PeeringDB / RIPE RDAP Orange residential access PTR zones (2026-12-09)',
  },
  3303: {
    asn: 3303,
    provider: 'Swisscom (Schweiz) AG',
    allowedSuffixes: ['bluewin.ch'],
    source: 'PeeringDB / RIPE RDAP Swisscom residential access PTR zone (2026-12-09)',
  },
  1136: {
    asn: 1136,
    provider: 'KPN B.V.',
    allowedSuffixes: ['kpn.net', 'direct-adsl.nl'],
    source: 'PeeringDB / RIPE RDAP KPN Netherlands residential PTR zones (2026-12-09)',
  },
  1221: {
    asn: 1221,
    provider: 'Telstra Limited',
    allowedSuffixes: ['telstra.net'],
    source: 'PeeringDB / APNIC RDAP Telstra residential access PTR zone (2026-12-09)',
  },
  4713: {
    asn: 4713,
    provider: 'NTT Communications (OCN / Plala)',
    allowedSuffixes: ['ocn.ne.jp', 'plala.or.jp'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (i27-114-0-5.s41.a013.ap.plala.or.jp)',
  },
  2516: {
    asn: 2516,
    provider: 'KDDI CORPORATION',
    allowedSuffixes: ['dion.ne.jp', 'ppp.prin.ne.jp', 'prin.ne.jp'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (KD114020001001.ppp.prin.ne.jp)',
  },
  17676: {
    asn: 17676,
    provider: 'SoftBank Corp.',
    allowedSuffixes: ['bbtec.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (softbank126001001001.bbtec.net)',
  },
  3462: {
    asn: 3462,
    provider: 'Chunghwa Telecom (HiNet)',
    allowedSuffixes: ['hinet.net'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (114-32-10-5.hinet-ip.hinet.net)',
  },
  9506: {
    asn: 9506,
    provider: 'Singtel (SingNet)',
    allowedSuffixes: ['singnet.com.sg'],
    subscriberPatterns: [/^bb\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\.singnet\.com\.sg$/],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (bb116-14-10-5.singnet.com.sg)',
  },
  4760: {
    asn: 4760,
    provider: 'HKT Limited (Netvigator)',
    allowedSuffixes: ['netvigator.com'],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (wtsak005005.netvigator.com)',
  },
  4609: {
    asn: 4609,
    provider: 'Companhia de Telecomunicacoes de Macau (CTM)',
    allowedSuffixes: ['ctm.net'],
    subscriberPatterns: [/^[a-z0-9-]+\.bb\d+\.ctm\.net$/],
    source: 'PeeringDB / live DoH PTR check 2026-12-09 (nz0l5.bb60246.ctm.net)',
  },
};

export const PTR_INFRA_TOKENS: ReadonlySet<string> = new Set([
  'ns',
  'dns',
  'mx',
  'mail',
  'smtp',
  'imap',
  'pop',
  'cr',
  'er',
  'core',
  'gw',
  'gateway',
  'router',
  'br',
  'pe',
  'ce',
  'vassun',
  'colo',
  'vps',
  'kvm',
  'dedi',
  'server',
  'cloud',
]);

const INFRA_TOKENS = PTR_INFRA_TOKENS;

const INFRA_PREFIX_NUM_RE =
  /^(?:ns|dns|mx|mail|smtp|imap|pop|cr|er|core|gw|gateway|router|br|pe|ce|vassun|colo|vps|kvm|dedi|server|cloud)\d+$/;

const ISOLATED_FRAGMENT_RE = /^(?:bb|res|host|static)\d*$/;
const DNS_LABEL_RE = /^[a-z0-9-]+$/;

function normalizeDnsName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, '');
}

/**
 * 严格按完整 DNS 标签边界匹配域名后缀，拒绝子串欺骗（如 `evilcomcast.net`）。
 */
export function matchesDnsLabelSuffix(hostname: string, suffix: string): boolean {
  const h = normalizeDnsName(hostname);
  const s = normalizeDnsName(suffix).replace(/^\.+/, '');
  if (!h || !s || /\s/.test(h) || /\s/.test(s)) return false;
  return h === s || h.endsWith(`.${s}`);
}

export interface PtrResidentialEvidenceResult {
  ownershipVerified: boolean;
  matchedRule?: PtrOwnershipRule;
  reason: string;
}

/**
 * 结合 ASN、反向解析主机名与正向 A/AAAA 回验结果，判定 PTR 是否构成有效家庭宽带归属证据。
 */
export function evaluatePtrResidentialEvidence(
  asn: number | null,
  hostname: string | null,
  forwardConfirmed: boolean,
): PtrResidentialEvidenceResult {
  if (!asn || !Number.isFinite(asn) || !hostname || !forwardConfirmed) {
    return {
      ownershipVerified: false,
      reason: '缺少 ASN、PTR 主机名或未通过正向 A/AAAA 回验',
    };
  }

  if (getBackboneTransitAsn(asn)) {
    return {
      ownershipVerified: false,
      reason: '纯骨干转接 ASN 永不通过 PTR 升级为住宅家宽',
    };
  }

  const rule = ASN_PTR_OWNERSHIP_RULES[asn];
  if (!rule) {
    return {
      ownershipVerified: false,
      reason: `AS${asn} 未收录于受控 PTR 归属表`,
    };
  }

  const normalizedHost = normalizeDnsName(hostname);
  const labels = normalizedHost.split('.');
  if (
    !normalizedHost ||
    labels.length < 2 ||
    labels.some((lbl) => !lbl || !DNS_LABEL_RE.test(lbl))
  ) {
    return {
      ownershipVerified: false,
      matchedRule: rule,
      reason: 'PTR 主机名格式非法',
    };
  }

  const matchedSuffix = rule.allowedSuffixes.find((suffix) =>
    matchesDnsLabelSuffix(normalizedHost, suffix),
  );
  if (!matchedSuffix) {
    return {
      ownershipVerified: false,
      matchedRule: rule,
      reason: `PTR 主机名后缀不属于 ${rule.provider} 授权域`,
    };
  }

  if (normalizedHost === normalizeDnsName(matchedSuffix)) {
    return {
      ownershipVerified: false,
      matchedRule: rule,
      reason: 'PTR 主机名仅为主域本身，缺少终端主机标签',
    };
  }

  // 检查基础设施/路由器/DNS/邮件/服务器标签及前缀标识
  const tokens: string[] = [];
  for (const lbl of labels) {
    tokens.push(lbl);
    for (const part of lbl.split('-')) {
      if (part) tokens.push(part);
    }
  }

  for (const tok of tokens) {
    if (INFRA_TOKENS.has(tok) || INFRA_PREFIX_NUM_RE.test(tok)) {
      return {
        ownershipVerified: false,
        matchedRule: rule,
        reason: `PTR 命中基础设施/服务端标识 (${tok})`,
      };
    }
  }

  // 检查孤立片段（bb / res / host / static），除非命中该 ASN 明确收录的住宅用户模式
  const hasFragment = tokens.some((tok) => ISOLATED_FRAGMENT_RE.test(tok));
  if (hasFragment) {
    const matchesSubscriberPattern = Boolean(
      rule.subscriberPatterns?.some((re) => re.test(normalizedHost)),
    );
    if (!matchesSubscriberPattern) {
      return {
        ownershipVerified: false,
        matchedRule: rule,
        reason: 'PTR 含孤立模糊片段（bb/res/host/static），不足以确认家庭宽带接入',
      };
    }
  }

  return {
    ownershipVerified: true,
    matchedRule: rule,
    reason: `PTR 归属 ${rule.provider} 且已通过正向回验`,
  };
}
