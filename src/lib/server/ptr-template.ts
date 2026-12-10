/**
 * PTR 反向域名关键词提取与命名模板规范化引擎。
 *
 * 严格遵循《纯净度页整改方案》批次 5：
 * 1. 复用 ptr-ownership.ts 完整 DNS 标签边界匹配，拒绝子串欺骗；
 * 2. 仅当能可靠规范化嵌入的十进制 IP（正序/反序分隔十进制）时输出带 {ip} 模板；
 * 3. 遇到十六进制（如 p54840a05.dip0.t-ipconnect.de）、定长无分隔数字（如
 *    KD114020001001.ppp.prin.ne.jp、wtsak005005.netvigator.com）或不透明主机标签时，
 *    仅在命中已核验域名后缀时输出 `*.<verifiedSuffix>`，否则返回 null，绝不编造假模板；
 * 4. 本模块仅产出展示/邻居比对字段，不修改 ipType 或 score。
 */

import { parseIp } from '@/lib/datasets/ip-utils';
import {
  ASN_PTR_OWNERSHIP_RULES,
  matchesDnsLabelSuffix,
} from '@/lib/datasets/ptr-ownership';
import { matchCuratedHostingPtrSuffix } from '@/lib/residential/curated-lists';
import type { PtrKeywordHits } from '@/types/ipqc';

const DNS_LABEL_RE = /^[a-z0-9-]+$/;
const RAW_IPV4_RE =
  /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:[.-](?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/;

const HOSTING_PTR_KEYWORDS: ReadonlySet<string> = new Set([
  'hosting',
  'datacenter',
  'data-center',
  'cloud',
  'vps',
  'vds',
  'dedicated',
  'dedi',
  'colo',
  'colocation',
  'server',
  'servers',
  'proxy',
  'vpn',
  'tor',
  'relay',
  'idc',
  'kvm',
  'baremetal',
  'bare-metal',
  'ec2',
  'droplet',
  'vm',
  'ns',
  'dns',
  'mx',
  'mail',
  'smtp',
  'imap',
  'pop',
  'gw',
  'gateway',
  'router',
  'core',
  'cr',
  'er',
  'br',
  'pe',
  'ce',
]);

const STATIC_BUSINESS_PTR_KEYWORDS: ReadonlySet<string> = new Set([
  'static',
  'host',
  'biz',
  'business',
  'corp',
  'corporate',
  'enterprise',
  'office',
  'commercial',
  'leased',
]);

const ACCESS_PTR_KEYWORDS: ReadonlySet<string> = new Set([
  'cpe',
  'broadband',
  'dyn',
  'dynamic',
  'pool',
  'dhcp',
  'dsl',
  'adsl',
  'vdsl',
  'xdsl',
  'ftth',
  'fttp',
  'fiber',
  'fibre',
  'res',
  'residential',
  'cable',
  'dial',
  'dialup',
  'dial-up',
  'home',
  'gpon',
  'pppoe',
  'hsd',
  'hsi',
  'bb',
  'fios',
]);

function normalizeDnsName(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (!clean || clean.length > 253 || /\s/.test(clean)) return null;
  const labels = clean.split('.');
  if (labels.length < 2) return null;
  if (labels.some((l) => !l || !DNS_LABEL_RE.test(l))) return null;
  return clean;
}

function collectTokenCandidates(labels: string[]): string[] {
  const candidates: string[] = [];
  // 跳过最末级 TLD 标签，避免对 TLD 做词元匹配
  const bodyLabels = labels.length > 1 ? labels.slice(0, -1) : labels;
  for (const lbl of bodyLabels) {
    candidates.push(lbl);
    const parts = lbl.split('-').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      candidates.push(part);
      // 支持带数字后缀的明确接入/设施前缀，如 hsd1 / host86 / bb116 / vps10 / ns1
      const stem = /^([a-z]+)\d+$/.exec(part);
      if (stem && stem[1]) {
        candidates.push(stem[1]);
      }
      if (i + 1 < parts.length) {
        candidates.push(`${part}-${parts[i + 1]}`);
      }
    }
  }
  return candidates;
}

/**
 * 基于完整 DNS 标签边界与连字符词元边界提取 PTR 关键词标签，拒绝子串欺骗。
 */
export function extractPtrKeywordHits(
  hostname: string | null | undefined,
): PtrKeywordHits {
  const normalized = normalizeDnsName(hostname);
  if (!normalized) {
    return { hosting: [], staticBusiness: [], access: [] };
  }

  const labels = normalized.split('.');
  const tokens = collectTokenCandidates(labels);
  const hosting: string[] = [];
  const staticBusiness: string[] = [];
  const access: string[] = [];

  for (const tok of tokens) {
    if (HOSTING_PTR_KEYWORDS.has(tok) && !hosting.includes(tok)) {
      hosting.push(tok);
    }
    if (STATIC_BUSINESS_PTR_KEYWORDS.has(tok) && !staticBusiness.includes(tok)) {
      staticBusiness.push(tok);
    }
    if (ACCESS_PTR_KEYWORDS.has(tok) && !access.includes(tok)) {
      access.push(tok);
    }
  }

  return { hosting, staticBusiness, access };
}

export interface ExtractPtrTemplateInput {
  ip?: string | null;
  version?: 4 | 6;
  hostname: string | null | undefined;
  asn?: number | null;
  forwardConfirmed?: boolean;
  ownershipVerified?: boolean;
  /** 邻居抽样场景下已确定该网段属于同一 ASN 时，可放行对应受控后缀识别 */
  allowVerifiedSuffixWithoutForward?: boolean;
}

function resolveVerifiedDomainSuffix(
  normalizedHost: string,
  opts: ExtractPtrTemplateInput,
): string | null {
  const canTrustSuffix = Boolean(
    opts.ownershipVerified ||
      opts.forwardConfirmed ||
      opts.allowVerifiedSuffixWithoutForward,
  );
  if (!canTrustSuffix) return null;

  let bestSuffix: string | null = null;
  const pickMoreSpecific = (candidate: string) => {
    const clean = candidate.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!clean || normalizedHost === clean) return;
    if (!matchesDnsLabelSuffix(normalizedHost, clean)) return;
    if (!bestSuffix || clean.length > bestSuffix.length) {
      bestSuffix = clean;
    }
  };

  if (typeof opts.asn === 'number' && Number.isFinite(opts.asn)) {
    const rule = ASN_PTR_OWNERSHIP_RULES[opts.asn];
    if (rule) {
      for (const s of rule.allowedSuffixes) {
        pickMoreSpecific(s);
      }
    }
  }

  const hostingSuffix = matchCuratedHostingPtrSuffix(normalizedHost);
  if (hostingSuffix) {
    pickMoreSpecific(hostingSuffix.suffix);
  }

  return bestSuffix;
}

function parseDecimalOctet(raw: string): number | null {
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : null;
}

function octetsMatchIp(
  quad: [number, number, number, number],
  ipOctets: [number, number, number, number],
): boolean {
  const forwardMatch =
    quad[0] === ipOctets[0] &&
    quad[1] === ipOctets[1] &&
    quad[2] === ipOctets[2] &&
    quad[3] === ipOctets[3];
  if (forwardMatch) return true;
  return (
    quad[0] === ipOctets[3] &&
    quad[1] === ipOctets[2] &&
    quad[2] === ipOctets[1] &&
    quad[3] === ipOctets[0]
  );
}

const EMBEDDED_HYPHEN_QUAD_RE =
  /(^|[a-z]|-)(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})(?=$|-)/g;

function normalizeRangeLabel(
  label: string,
  ipOctets: [number, number, number, number],
): string {
  const m2 = /^range(\d{1,3})-(\d{1,3})$/.exec(label);
  if (m2) {
    const a = parseDecimalOctet(m2[1]);
    const b = parseDecimalOctet(m2[2]);
    if (a === ipOctets[0] && b === ipOctets[1]) {
      return 'range';
    }
  }
  const m3 = /^range(\d{1,3})-(\d{1,3})-(\d{1,3})$/.exec(label);
  if (m3) {
    const a = parseDecimalOctet(m3[1]);
    const b = parseDecimalOctet(m3[2]);
    const c = parseDecimalOctet(m3[3]);
    if (a === ipOctets[0] && b === ipOctets[1] && c === ipOctets[2]) {
      return 'range';
    }
  }
  return label;
}

function tryNormalizeIpv4Template(
  labels: string[],
  ipOctets: [number, number, number, number],
): string | null {
  if (labels.length < 3) return null;
  const maxHostLabelIdx = labels.length - 3;

  // 1. 单标签内嵌分隔十进制四段 IP（如 c-73-158-20-5.hsd1.ca.comcast.net / host86-140-10-5.range86-140.btcentralplus.com）
  for (let i = 0; i <= maxHostLabelIdx; i++) {
    const lbl = labels[i];
    EMBEDDED_HYPHEN_QUAD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EMBEDDED_HYPHEN_QUAD_RE.exec(lbl)) !== null) {
      const a = parseDecimalOctet(m[2]);
      const b = parseDecimalOctet(m[3]);
      const c = parseDecimalOctet(m[4]);
      const d = parseDecimalOctet(m[5]);
      if (a === null || b === null || c === null || d === null) continue;
      if (!octetsMatchIp([a, b, c, d], ipOctets)) continue;

      const prefixKind = m[1];
      const replacement =
        prefixKind && /^[a-z]$/.test(prefixKind)
          ? `${prefixKind}-{ip}`
          : `${prefixKind}{ip}`;
      const matchStart = m.index;
      const matchEnd = matchStart + m[0].length;
      const nextLabel = `${lbl.slice(0, matchStart)}${replacement}${lbl.slice(matchEnd)}`;

      const nextLabels = [...labels];
      nextLabels[i] = nextLabel;
      for (let j = i + 1; j <= maxHostLabelIdx; j++) {
        nextLabels[j] = normalizeRangeLabel(nextLabels[j], ipOctets);
      }
      const candidate = nextLabels.join('.');
      if (!RAW_IPV4_RE.test(candidate)) {
        return candidate;
      }
    }
  }

  // 2. 跨 4 个连续点分标签（如 5.20.158.73.dsl.example.com），保留至少末尾 2 个域标签
  if (labels.length >= 6) {
    for (let i = 0; i <= labels.length - 6; i++) {
      const a = parseDecimalOctet(labels[i]);
      const b = parseDecimalOctet(labels[i + 1]);
      const c = parseDecimalOctet(labels[i + 2]);
      const d = parseDecimalOctet(labels[i + 3]);
      if (a === null || b === null || c === null || d === null) continue;
      if (!octetsMatchIp([a, b, c, d], ipOctets)) continue;

      const nextLabels = [
        ...labels.slice(0, i),
        '{ip}',
        ...labels.slice(i + 4).map((l, idx) =>
          i + 4 + idx <= maxHostLabelIdx ? normalizeRangeLabel(l, ipOctets) : l,
        ),
      ];
      const candidate = nextLabels.join('.');
      if (!RAW_IPV4_RE.test(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * 识别并规范化 PTR 模板；无法可靠规范化时仅回退至已核验域名后缀 `*.suffix` 或 null。
 */
export function extractPtrTemplate(input: ExtractPtrTemplateInput): string | null {
  const normalizedHost = normalizeDnsName(input.hostname);
  if (!normalizedHost) return null;

  const labels = normalizedHost.split('.');
  const parsedIp = input.ip ? parseIp(input.ip) : null;

  if (parsedIp && parsedIp.version === 4 && !parsedIp.isPrivate) {
    const octets = parsedIp.normalized.split('.').map(Number) as [
      number,
      number,
      number,
      number,
    ];
    const template = tryNormalizeIpv4Template(labels, octets);
    if (template) {
      return template;
    }
  }

  // 无法可靠规范化（十六进制、定长无分隔数字、不透明编号或 IPv6）：
  // 只给已核验域名后缀（如 *.dip0.t-ipconnect.de）或 null，绝不编造假模板。
  const verifiedSuffix = resolveVerifiedDomainSuffix(normalizedHost, input);
  if (!verifiedSuffix) return null;

  if (labels.length >= 3) {
    const tail = labels.slice(1).join('.');
    if (
      matchesDnsLabelSuffix(tail, verifiedSuffix) &&
      !RAW_IPV4_RE.test(tail)
    ) {
      return `*.${tail}`;
    }
  }
  return `*.${verifiedSuffix}`;
}
