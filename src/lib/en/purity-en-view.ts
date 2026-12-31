import {
  countryCodeToEnName,
  formatDnsblCategoryEn,
  formatIpTypeEn,
  formatPurityGradeEn,
} from '@/lib/en/formatters';
import { getDirectBlacklistHitCount, isExternalAbuseOnly } from '@/lib/purity/blacklist-fact';
import {
  classifyListedDnsblZone,
  resolveExemptNoticeKind,
  type ExemptNoticeKind,
  type ListedDnsblClassification,
} from '@/lib/tools/address';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import { getObservedIpv6Detail } from '@/lib/probes/egress';
import { assessSplitRouting, type SplitRoutingAssessment } from '@/lib/probes/split-routing';
import type { ExtendedFullScanState } from '@/lib/probes/orchestrator';
import {
  formatDisplayIp,
  maskIpsInText,
  maskPtrHostname,
  maskPtrTemplate,
} from '@/components/ui/theme-tokens';
import type {
  AnonymousNetworkSourceRow,
  DnsResolverInfo,
  DnsblZoneResult,
  EgressEndpointGroup,
  EgressEndpointResult,
  FullScanState,
  IpReport,
  PtrInfo,
  ScoreBreakdownItem,
  SubleaseInfo,
} from '@/types/ipqc';

export type EnTone = 'ok' | 'warn' | 'bad' | 'neutral';

export interface EnFactItem {
  key: 'network' | 'native' | 'blacklist' | 'geo' | 'anonymizer' | 'neighbor';
  label: string;
  value: string;
  tone: EnTone;
}

export interface EnLedgerRow {
  id: string;
  label: string;
  reason: string;
  source: string;
  delta: number;
  cap?: number;
  tone: EnTone;
}

export interface EnDnsblRow {
  zoneId: string;
  name: string;
  category: string;
  statusLabel: string;
  tone: EnTone;
  codes: string | null;
  meaning: string | null;
}

export interface EnExitRow {
  key: 'main' | 'domestic' | 'ipv6' | 'secondary';
  label: string;
  ip: string | null;
  display: string | null;
  note: string;
  tone: 'normal' | 'bad' | 'pending';
}

export interface EnEndpointRow {
  id: string;
  groupKey: string;
  groupLabel: string;
  label: string;
  displayIpOrStatus: string;
  countryCode: string | null;
  countryName: string | null;
  colo: string | null;
  latencyMs: number;
  connectivityOnly: boolean;
  relationLabel: string;
  relationTone: EnTone;
}

export interface EnLeakCard {
  key: 'webrtc' | 'dns' | 'ipv6' | 'locale';
  label: string;
  statusLabel: string;
  value: string;
  detail: string;
  tone: EnTone | 'pending';
}

export interface EnGeoSourceRow {
  source: string;
  countryCode: string | null;
  countryName: string;
  region: string | null;
  city: string | null;
}

export interface EnPurityView {
  scoreValue: number | null;
  riskIndex: number | null;
  gradeLabel: string;
  riskLabel: string;
  gradeSummary: string;
  verdict: string | null;
  ipTypeLabel: string;
  ipTypeTone: EnTone;
  ipTypeRationale: string;
  ptrDisplay: string;
  ptrBadges: Array<{ label: string; tone: EnTone }>;
  ptrTemplate: string | null;
  nativeLabel: string;
  nativeTone: EnTone;
  nativeNote: string;
  subleaseLabel: string | null;
  subleaseTone: EnTone;
  subleaseDetail: string | null;
  neighborLabel: string;
  neighborTone: EnTone;
  neighborSummary: string;
  geoBadge: { label: string; tone: EnTone };
  geoSources: EnGeoSourceRow[];
  geoNote: string | null;
  facts: EnFactItem[];
  ledgerRows: EnLedgerRow[];
  appliedCap: { cap: number; reason: string; source: string } | null;
  dnsblRows: EnDnsblRow[];
  dnsblSummary: string;
  anonHeadline: string;
  anonTone: EnTone;
  anonRows: Array<{
    groupLabel: string;
    sourceLabel: string;
    summary: string;
    badgeLabel: string;
    tone: EnTone;
  }>;
  exits: EnExitRow[];
  endpointRows: EnEndpointRow[];
  leakCards: EnLeakCard[];
  leakSummary: { text: string; tone: EnTone | 'pending' };
  splitRouting: SplitRoutingAssessment | null;
  checkedCount: number;
  evidenceCount: number;
  mrz: string | null;
}

export const EN_FACT_LABELS: ReadonlyArray<{
  key: EnFactItem['key'];
  label: string;
}> = [
  { key: 'network', label: 'Network Type' },
  { key: 'native', label: 'RIR Registration' },
  { key: 'blacklist', label: 'Blacklists' },
  { key: 'geo', label: 'Multi-DB Geo' },
  { key: 'anonymizer', label: 'Proxy / VPN / Tor' },
  { key: 'neighbor', label: '/24 Neighbors' },
];

export function compactIpv6En(ip: string): string {
  if (!ip.includes(':')) return ip;
  const parts = ip.split(':');
  if (parts.length <= 4) return ip;
  return `${parts[0]}:${parts[1]}:...:${parts[parts.length - 1]}`;
}

function showIpEn(ip: string, maskIp: boolean): string {
  return maskIp ? formatDisplayIp(ip, true) : compactIpv6En(ip);
}

const HAN_OR_CJK_PUNCT_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

function sanitizeEnDynamic(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || HAN_OR_CJK_PUNCT_RE.test(trimmed)) return null;
  return trimmed;
}

function sanitizeReportForEnView(report: IpReport): IpReport {
  return {
    ...report,
    asn: {
      ...report.asn,
      org: sanitizeEnDynamic(report.asn.org) ?? '',
    },
    geo: {
      ...report.geo,
      primary: {
        ...report.geo.primary,
        region: sanitizeEnDynamic(report.geo.primary.region) ?? undefined,
        city: sanitizeEnDynamic(report.geo.primary.city) ?? undefined,
      },
      sources: report.geo.sources.map((src) => ({
        ...src,
        source: isPureAsciiOrKnownSource(src.source),
        region: sanitizeEnDynamic(src.region) ?? undefined,
        city: sanitizeEnDynamic(src.city) ?? undefined,
      })),
    },
    flags: {
      ...report.flags,
      cloudProvider: sanitizeEnDynamic(report.flags.cloudProvider) ?? undefined,
      vpnProvider: sanitizeEnDynamic(report.flags.vpnProvider) ?? undefined,
      curatedLeasingEntityName:
        sanitizeEnDynamic(report.flags.curatedLeasingEntityName) ?? undefined,
    },
    ...(report.subleaseInfo
      ? {
          subleaseInfo: {
            ...report.subleaseInfo,
            asnOrg: sanitizeEnDynamic(report.subleaseInfo.asnOrg),
            registrantOrg: sanitizeEnDynamic(report.subleaseInfo.registrantOrg),
          },
        }
      : {}),
  };
}

function shortOrgEn(org: string | null | undefined): string {
  const safe = sanitizeEnDynamic(org);
  if (!safe) return '';
  return safe
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\b(Inc\.?|LLC|Ltd\.?|Limited|Co\.?|Corporation|Corp\.?|GmbH|B\.V\.|S\.A\.)\b/gi, '')
    .replace(/[,.]+\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isPureAsciiOrKnownSource(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return 'Public Intelligence';
  const s = raw.trim();
  if (s === '综合推断' || s === '未知') return 'Multi-signal inference';
  if (s === '离线库') return 'Offline datasets';
  if (s === '未命中') return 'Not listed';
  if (HAN_OR_CJK_PUNCT_RE.test(s)) {
    if (s.includes('DNSBL')) return 'Cloudflare DoH + Unbound Live DNSBL';
    if (s.includes('Tor')) return 'Tor Exit Lists + Live DNSBL';
    if (s.includes('RIR')) return '5-RIR Delegated Registries';
    if (s.includes('RDAP')) return 'RDAP + FCrDNS PTR + Multi-Source Consensus';
    if (s.includes('WARP')) return 'Cloudflare WARP Egress Ranges';
    if (s.includes('Private Relay') || s.includes('私密转发')) return 'Apple Private Relay CSV';
    if (s.includes('ASN')) return 'IPQC ASN Classification & Pollution Index';
    if (s.includes('ipverse')) return 'ipverse/as-metadata + RDAP';
    if (s.includes('PTR') || s.includes('FCrDNS')) return 'Cloudflare DoH PTR + FCrDNS';
    if (s.includes('Blocklist.de')) return 'Blocklist.de Offline Feed';
    if (s.includes('ipsum') && s.includes('bitwire')) return 'stamparm/ipsum + bitwire + Tor /24';
    if (s.includes('Anycast')) return 'Anycast Infrastructure Rules + RIR';
    if (s.includes('Cloudflare Radar')) return 'Cloudflare Radar HTTP Bot Class';
    return 'IPQC Public Rulebook';
  }
  return s;
}

function translateDnsProviderEn(resolver: Pick<DnsResolverInfo, 'ip' | 'isp' | 'country'>): string {
  const raw = resolveDnsProviderName(resolver);
  const map: Record<string, string> = {
    '阿里公共 DNS': 'Alibaba Public DNS',
    '腾讯 DNSPod': 'Tencent DNSPod',
    '114 DNS': '114 DNS',
    '中国电信 DNS': 'China Telecom DNS',
    '中国联通 DNS': 'China Unicom DNS',
    '中国移动 DNS': 'China Mobile DNS',
    '中国教育网 DNS': 'CERNET DNS',
    '递归 DNS 解析服务器': 'Recursive DNS Resolver',
  };
  if (map[raw]) return map[raw];
  if (raw.endsWith('解析服务器') || HAN_OR_CJK_PUNCT_RE.test(raw)) {
    return resolver.country ? `${countryCodeToEnName(resolver.country)} DNS Resolver` : 'Recursive DNS Resolver';
  }
  return raw;
}

function translateIpv6ProviderHintEn(provider: string | null): string | null {
  if (!provider) return null;
  const map: Record<string, string> = {
    '中国联通': 'China Unicom',
    '中国移动': 'China Mobile',
    '中国电信': 'China Telecom',
    '中国广电': 'China Broadnet',
    '中国教育网 (CERNET)': 'CERNET',
    '阿里云': 'Alibaba Cloud',
    '腾讯云': 'Tencent Cloud',
  };
  return map[provider] ?? sanitizeEnDynamic(provider);
}

export function formatDnsblMeaningEn(
  zone: DnsblZoneResult,
  options?: { scored?: boolean; exemptKind?: ExemptNoticeKind | null } | null,
): string | null {
  const scored = options?.scored !== false;
  const exemptKind = options?.exemptKind ?? null;
  const unscoredNote =
    exemptKind === 'shared_mobile'
      ? 'not scored on shared mobile / CGNAT exit, +0 penalty'
      : exemptKind === 'infrastructure'
        ? 'not scored on Anycast / shared infrastructure, +0 penalty'
        : 'not scored, +0 penalty';
  const codes = zone.codes && zone.codes.length > 0 ? zone.codes : zone.code ? [zone.code] : [];
  const codeText = codes.join(', ');

  if (zone.zoneId === 'spamhaus_zen' || zone.zoneId === 'zen.spamhaus.org') {
    const dropCodes = codes.filter((c) => c === '127.0.0.9');
    const sblCodes = codes.filter((c) => c === '127.0.0.2');
    const xblCodes = codes.filter((c) => /^127\.0\.0\.[4-7]$/.test(c));
    const cssCodes = codes.filter((c) => c === '127.0.0.3');
    const pblCodes = codes.filter((c) => c === '127.0.0.10' || c === '127.0.0.11');
    const knownSet = new Set([
      ...dropCodes,
      ...sblCodes,
      ...xblCodes,
      ...cssCodes,
      ...pblCodes,
    ]);
    const unknownCodes = codes.filter((c) => !knownSet.has(c));

    const actionableParts: string[] = [];
    if (dropCodes.length > 0) {
      actionableParts.push(
        `Spamhaus DROP hijacked or malicious prefix (${dropCodes.join(', ')}${scored ? '' : `; ${unscoredNote}`})`,
      );
    }
    if (sblCodes.length > 0) {
      actionableParts.push(
        `Spamhaus SBL confirmed malicious sender/infrastructure (${sblCodes.join(', ')}${scored ? '' : `; ${unscoredNote}`})`,
      );
    }
    if (xblCodes.length > 0) {
      actionableParts.push(
        `Spamhaus XBL exploit / compromised host or commercial residential proxy listing (${xblCodes.join(', ')}; ${scored ? 'scored' : unscoredNote})`,
      );
    }
    if (cssCodes.length > 0) {
      actionableParts.push(
        `Spamhaus CSS snowshoe / automated low-reputation source (${cssCodes.join(', ')}${scored ? '' : `; ${unscoredNote}`})`,
      );
    }

    if (actionableParts.length > 0) {
      if (pblCodes.length > 0) {
        actionableParts.push(
          `dynamic mail-policy PBL notice also present (${pblCodes.join(', ')}; +0 penalty)`,
        );
      }
      if (unknownCodes.length > 0) {
        actionableParts.push(
          `unrecognized return code (${unknownCodes.join(', ')}; +0 penalty)`,
        );
      }
      return actionableParts.join('; ');
    }

    if (pblCodes.length > 0 && pblCodes.length === codes.length) {
      return `Spamhaus PBL dynamic/residential dial-up policy notice (${pblCodes.join(', ')}; zero penalty)`;
    }
    if (pblCodes.length > 0 && unknownCodes.length > 0) {
      return `Spamhaus ZEN mixed/unrecognized return code (${unknownCodes.join(', ')}; downgraded, +0 penalty); dynamic mail-policy PBL notice also present (${pblCodes.join(', ')}; +0 penalty)`;
    }
    if (unknownCodes.length > 0) {
      return `Spamhaus ZEN unrecognized return code (${unknownCodes.join(', ')}; downgraded, +0 penalty)`;
    }
  }

  if (zone.zoneId === 'dronebl') {
    const droneBase = codes.includes('127.0.0.8')
      ? 'Open SOCKS proxy node (DroneBL 127.0.0.8)'
      : codes.includes('127.0.0.9')
        ? 'Open HTTP proxy node (DroneBL 127.0.0.9)'
        : codes.includes('127.0.0.10')
          ? 'Proxy chain / open proxy node (DroneBL 127.0.0.10)'
          : codes.includes('127.0.0.11')
            ? 'Open web proxy / anonymous proxy (DroneBL 127.0.0.11)'
            : codes.includes('127.0.0.12')
              ? 'Open DNS resolver (DroneBL 127.0.0.12; no hard cap)'
              : codes.includes('127.0.0.14')
                ? 'Open Wingate proxy node (DroneBL 127.0.0.14)'
                : codes.includes('127.0.0.15')
                  ? 'Compromised gateway (DroneBL 127.0.0.15; no hard cap)'
                  : codes.includes('127.0.0.17')
                    ? 'Experimental botnet heuristic tag (DroneBL 127.0.0.17)'
                    : codes.includes('127.0.0.19')
                      ? 'Abused VPN / anonymous proxy exit (DroneBL 127.0.0.19)'
                      : zone.status === 'listed'
                        ? `Abuse / botnet signal (${codeText || 'DroneBL'})`
                        : null;
    if (droneBase) {
      return scored ? droneBase : `${droneBase} (${unscoredNote})`;
    }
  }

  const nonMailUnscoredSuffix = scored ? '' : ` (${unscoredNote})`;

  if (zone.zoneId === 'dan_torexit' && zone.status === 'listed') {
    return `Real-time Tor anonymous exit node (dan.me.uk 127.0.0.100)${nonMailUnscoredSuffix}`;
  }
  if (zone.zoneId === 'blocklist_de' && zone.status === 'listed') {
    return `Blocklist.de attack / brute-force source (${codeText || '127.0.0.2'})${nonMailUnscoredSuffix}`;
  }

  const mailExemptSuffix = scored
    ? ''
    : exemptKind === 'residential_mail'
      ? ' (exempt single mail-policy notice on ISP access range; +0 penalty)'
      : ` (${unscoredNote})`;

  if (zone.zoneId === 'spamcop' && zone.status === 'listed') {
    return `SpamCop mail spam blocklist (127.0.0.2)${mailExemptSuffix}`;
  }
  if (zone.zoneId === 'barracuda' && zone.status === 'listed') {
    return `Barracuda reputation blocklist (127.0.0.2)${mailExemptSuffix}`;
  }
  if (zone.zoneId === 'uceprotect' && zone.status === 'listed') {
    return `UCEPROTECT Level 1 mail policy blocklist (127.0.0.2)${mailExemptSuffix}`;
  }
  if (zone.zoneId === 's5h' && zone.status === 'listed') {
    return `S5H mail policy blocklist (127.0.0.2)${mailExemptSuffix}`;
  }
  if (zone.zoneId === 'zerospam' && zone.status === 'listed') {
    return `0spam mail policy blocklist (${codeText || '127.0.0.2'})${mailExemptSuffix}`;
  }
  if (zone.zoneId === 'justspam' && zone.status === 'listed') {
    return `JustSpam mail policy blocklist (127.0.0.2)${mailExemptSuffix}`;
  }
  if (zone.zoneId === 'spamrats_auth' && zone.status === 'listed') {
    return `SpamRATS Auth brute-force login attacker (127.0.0.43)${nonMailUnscoredSuffix}`;
  }

  if (zone.status === 'listed') {
    if (!scored) {
      return codeText
        ? `Non-scored notice with return code ${codeText} (${unscoredNote})`
        : `Non-scored notice in live DNSBL (${unscoredNote})`;
    }
    return codeText ? `Listed with return code ${codeText}` : 'Listed in live DNSBL';
  }
  return null;
}

function translateDnsblStatusEn(
  status: DnsblZoneResult['status'],
  classification: ListedDnsblClassification | null,
): { label: string; tone: EnTone } {
  if (status === 'listed') {
    if (classification === 'policy_notice') {
      return { label: 'Policy Notice', tone: 'neutral' };
    }
    return { label: 'Listed', tone: 'bad' };
  }
  switch (status) {
    case 'clean':
      return { label: 'Clean', tone: 'ok' };
    case 'refused':
      return { label: 'Refused', tone: 'neutral' };
    case 'error':
      return { label: 'Timeout / Error', tone: 'warn' };
    case 'unsupported':
    default:
      return { label: 'N/A', tone: 'neutral' };
  }
}

function translateBreakdownItemEn(item: ScoreBreakdownItem, report: IpReport): EnLedgerRow {
  const tone: EnTone =
    item.severity === 'critical' || item.severity === 'high'
      ? 'bad'
      : item.severity === 'medium' || item.severity === 'low'
        ? 'warn'
        : item.delta < 0
          ? 'neutral'
          : 'ok';

  const regCountry = countryCodeToEnName(report.nativeCheck.registeredCountry);
  const locCountry = countryCodeToEnName(report.nativeCheck.locatedCountry);
  const provider = shortOrgEn(report.flags.cloudProvider) || shortOrgEn(report.asn.org);
  const vpnProvider = sanitizeEnDynamic(report.flags.vpnProvider);

  let label = '';
  let reason = '';
  let source = isPureAsciiOrKnownSource(item.source);

  switch (item.id) {
    case 'bogon':
      label = 'Private or Reserved IP Range';
      reason = 'Address belongs to RFC private, loopback, CGNAT, or reserved space and cannot be scored for public purity.';
      source = 'RFC Reserved Subnet Rules';
      break;
    case 'insufficient_evidence':
      label = 'Insufficient Independent Signal Sources';
      reason = `Only ${report.score.evidenceCount} independent public source(s) returned data. Under neutral scoring rules, IPQC does not force a score from missing data.`;
      source = 'IPQC Public Rulebook';
      break;
    case 'all_clear':
      label = 'All Clear — No Negative Risk Signals';
      reason = 'No blacklist hits, Tor exits, commercial VPNs, /24 neighbor abuse, or hosting deductions were triggered across checked sources.';
      source = `${report.score.evidenceCount} Independent Sources`;
      break;
    case 'apple_private_relay':
      label = 'Apple iCloud Private Relay';
      reason = 'Compliant consumer privacy relay verified via Apple egress list; exempt from datacenter and commercial proxy hard caps.';
      source = 'Apple Private Relay Egress CSV';
      break;
    case 'tor_exit':
      label = 'Tor Anonymous Exit Node';
      reason = 'Confirmed public Tor exit node; mainstream services and APIs routinely block or challenge Tor exit traffic.';
      break;
    case 'ipsum_extreme':
    case 'ipsum_critical':
    case 'ipsum_high':
    case 'ipsum_low':
      label = `IPsum Multi-Source Blacklist (${report.flags.ipsumHits} feeds)`;
      reason = `Observed across ${report.flags.ipsumHits} independent public threat intelligence blocklists for recent scanning or abusive activity.`;
      source = 'stamparm/ipsum (Unlicense)';
      break;
    case 'spamhaus_drop':
      label = 'Spamhaus DROP Malicious Prefix';
      reason = 'Subnet is listed on Spamhaus DROP (hijacked or pure malicious space), triggering the highest-tier blacklist cap.';
      source = 'Spamhaus DROP';
      break;
    case 'spamhaus_asndrop':
      label = 'Spamhaus ASN-DROP Malicious AS';
      reason = 'Originating Autonomous System is listed on Spamhaus ASN-DROP; network-wide reputation is severely degraded.';
      source = 'Spamhaus ASN-DROP';
      break;
    case 'bitwire_outbound':
      label = 'Bitwire Outbound C2 / Abuse Blocklist';
      reason = report.flags.ipsumHits >= 3
        ? 'Listed in Bitwire outbound blocklist alongside IPsum >= 3; attenuated to avoid double-counting overlapping feeds.'
        : 'Listed in real-time Bitwire outbound / C2 blocklist, significantly raising network-layer risk.';
      source = 'bitwire-it/ipblocklist (MIT)';
      break;
    case 'bitwire_inbound':
      label = 'Bitwire Inbound Scanner Log';
      reason = 'Appeared in public Bitwire inbound scan logs without IPsum hits; minor deduction with no hard cap.';
      source = 'bitwire-it/ipblocklist (MIT)';
      break;
    case 'blocklist_de':
      label = 'Blocklist.de Live Attack Source';
      reason = 'Listed on Blocklist.de for SSH/Web/login brute-force or automated attacks (deduplicated against IPsum).';
      source = 'Blocklist.de Feed';
      break;
    case 'realtime_dnsbl_mobile_dronebl_notice':
      label = 'Mobile / CGNAT Shared Exit Notice (DroneBL)';
      reason = 'Mobile carrier CGNAT exits are shared across many subscribers; DroneBL hits are shown as informational with 0 penalty.';
      source = 'Cloudflare DoH Live DNSBL';
      break;
    case 'realtime_dnsbl_residential_notice':
      label = `Single Mail-Policy DNSBL Notice (${report.dnsblResults?.find((d) => d.status === 'listed' && d.category === 'mail_policy')?.name ?? 'DNSBL'})`;
      reason = 'Dynamic ISP access pools are often preemptively blocked from direct SMTP by single mail-policy lists; 0 purity deduction applied.';
      source = 'Cloudflare DoH Live DNSBL';
      break;
    case 'realtime_dnsbl_policy_notice':
      label = 'Dynamic / Policy DNSBL Notice (Zero Penalty)';
      reason = 'Matches Spamhaus PBL dynamic dial-up policy or non-actionable informational code; non-malicious and carries 0 deduction.';
      source = 'Unbound Live DNSBL';
      break;
    case 'realtime_dnsbl': {
      const safeHits = (report.flags.effectiveDnsblHits ?? [])
        .map((h) => sanitizeEnDynamic(h))
        .filter((h): h is string => Boolean(h));
      const hits = safeHits.join(' / ') || 'Live DNSBL';
      label = `Real-Time DNSBL Blocklist (${hits})`;
      reason = 'Listed on one or more actionable real-time DNSBL zones via Cloudflare DoH or Unbound recursive checks.';
      source = 'Cloudflare DoH + Unbound DNSBL';
      break;
    }
    case 'external_abuser':
      label = 'External Abuse Intelligence Flag';
      reason = 'Online threat consensus reported active abuse complaints against this IP address.';
      break;
    case 'cloudflare_warp':
      label = 'Cloudflare WARP Shared Tunnel Exit';
      reason = 'Consumer shared WARP egress subnet; excluded from regular CDN Anycast exemptions and scored as a shared tunnel.';
      source = 'Cloudflare WARP Egress Ranges';
      break;
    case 'vpn_confirmed':
      if (report.flags.vpnLabelKind === 'external_labeled') {
        label = vpnProvider ? `External-Labeled Commercial VPN (${vpnProvider})` : 'External-Labeled Commercial VPN';
        reason = 'External vendor-attributed intelligence flagged this IP as a commercial VPN endpoint.';
      } else if (report.flags.vpnLabelKind === 'server_entry') {
        label = vpnProvider ? `VPN Server Entry (${vpnProvider})` : 'VPN Server Entry';
        reason = 'Matches resolved public hostnames of commercial VPN servers.';
      } else {
        label = vpnProvider ? `Verified Commercial VPN Exit (${vpnProvider})` : 'Verified Commercial VPN Exit';
        reason = 'Confirmed commercial VPN shared exit node; high user concurrency triggers strict verification.';
      }
      break;
    case 'vpn_backbone_asn':
      label = `High-Frequency VPN Hosting ASN (${provider || `AS${report.asn.asn ?? '?'}`})`;
      reason = 'Originating ASN heavily carries commercial VPN and shared proxy infrastructure.';
      source = 'IPQC ASN Classification';
      break;
    case 'proxy_confirmed':
      if (report.flags.isResidentialProxy) {
        label = 'Residential Proxy Pool Signal';
        reason = 'Belongs to a real broadband ISP range but exhibits commercial residential proxy or XBL signals.';
      } else if (report.flags.isBotProxy) {
        label = 'High-Frequency Bot Proxy Range';
        reason = 'Matched against active public bot/proxy lists (avastel 5-day feed).';
      } else {
        label = 'Confirmed Proxy / Open Proxy Node';
        reason = 'Matched against commercial proxy ASNs, Spamhaus XBL, or verified open proxy feeds.';
      }
      break;
    case 'datacenter_type':
      label = /anycast/i.test(item.label)
        ? `Public Anycast / CDN Infrastructure (${provider || 'CDN'})`
        : provider
          ? `Datacenter / Cloud Hosting (${provider})`
          : 'Datacenter / Hosting Subnet';
      reason = /anycast/i.test(item.label)
        ? 'Global Anycast DNS or CDN edge infrastructure rather than consumer broadband.'
        : 'Assigned to a cloud or datacenter ASN; clean cloud IPs stay around 85/100 but are flagged as non-residential.';
      source = 'detect-radar + rezmoss + ipverse';
      break;
    case 'high_turnover_vps':
      label = `High-Turnover Public VPS Range (${provider || 'VPS'})`;
      reason = 'Public VPS provider range with elevated proxy reuse and historical automated-traffic density.';
      source = 'IPQC Datacenter Risk Signals';
      break;
    case 'subleased_hosting':
      label = 'Subleased ISP-to-Hosting Subnet (Pseudo-Residential)';
      reason = 'BGP ASN belongs to a telecom ISP, but RDAP direct registrant or FCrDNS PTR proves the subnet is subleased to a hosting provider.';
      source = 'RDAP + FCrDNS PTR + Multi-Source Consensus';
      break;
    case 'mobile_cgnat':
      label = 'Mobile Carrier Network (CGNAT)';
      reason = 'Carrier-grade NAT shared by mobile subscribers; generally high reputation with mild concurrency variance.';
      source = 'Mobile Carrier ASN Database';
      break;
    case 'backbone_transit':
      label = `Tier-1 / Wholesale Backbone Transit (${provider || `AS${report.asn.asn ?? '?'}`})`;
      reason = 'Pure backbone transit or IXP network that does not sell consumer home broadband; scored separately from residential ISPs.';
      source = 'PeeringDB / CAIDA / IPQC Backbone List';
      break;
    case 'isp_unverified':
      if (report.ipTypeReasonCode === 'curated_leasing_entity') {
        const safeLeasing = sanitizeEnDynamic(report.flags.curatedLeasingEntityName);
        label = 'ISP Network (Suspected IP Sublease)';
        reason = `RDAP direct registrant (${safeLeasing ?? 'IP leasing entity'}) matches verified IP leasing database.`;
      } else if (report.ipTypeReasonCode === 'asn_drop_unverified') {
        label = 'Unverified ISP (ASN-DROP Downgrade)';
        reason = 'Origin ASN appears on Spamhaus ASN-DROP; residential verification is withheld without reclassifying as datacenter.';
      } else {
        label = 'Unverified ISP Network';
        reason = 'ASN is registered as an ISP, but lacks residential access_provider metadata, whitelist, or FCrDNS PTR confirmation.';
      }
      source = 'ipverse/as-metadata + PTR + RDAP';
      break;
    case 'org_network':
      label = formatIpTypeEn(report.ipType, report.ipTypeLabel);
      reason = 'Organizational network (business, education, or government) shared across multiple users.';
      source = 'ipverse/as-metadata (CC0)';
      break;
    case 'neighbor_catastrophic':
    case 'neighbor_heavy':
    case 'neighbor_high':
    case 'neighbor_elevated':
    case 'neighbor_minor_dc':
      label = `/24 Subnet Neighbor Pollution (${report.neighbor.flaggedCount} flagged neighbors)`;
      reason = `${report.neighbor.flaggedCount} of 254 addresses in the same /24 subnet appear in public threat feeds (${report.neighbor.highConfidenceCount} high-confidence).`;
      source = 'stamparm/ipsum + bitwire + Tor /24';
      break;
    case 'asn_pollution_very_high':
    case 'asn_pollution_high':
    case 'asn_pollution_elevated': {
      const pct = typeof report.flags.abuserScore === 'number'
        ? `${(report.flags.abuserScore * 100).toFixed(2)}%`
        : 'elevated';
      label = `ASN Abuse Density (${pct})`;
      reason = `Originating hosting ASN AS${report.asn.asn ?? '?'} shows ${pct} flagged-IP density across announced IPv4 space.`;
      source = 'IPQC ASN Pollution Index';
      break;
    }
    case 'asn_high_bot_traffic': {
      const pct = report.asnTraffic?.botRatio !== null && report.asnTraffic?.botRatio !== undefined
        ? `${Math.round(report.asnTraffic.botRatio * 100)}%`
        : 'high';
      label = `Elevated ASN Bot Traffic (${pct})`;
      reason = `Cloudflare Radar 30-day HTTP telemetry indicates ${pct} automated traffic on AS${report.asn.asn ?? '?'}; verified residential & Anycast are exempt.`;
      source = 'Cloudflare Radar';
      break;
    }
    case 'broadcast_ip':
      label = `Broadcast IP (${report.nativeCheck.registeredCountry ?? '?'} -> ${report.nativeCheck.locatedCountry ?? '?'})`;
      reason = `RIR delegated registry country (${regCountry}) differs from GeoIP country (${locCountry}), indicating cross-region announcement.`;
      source = '5-RIR Delegated Registries';
      break;
    case 'geo_country_split':
      label = 'Multi-Database Country Discrepancy';
      reason = 'Independent GeoIP databases disagree on the country assignment for this IP address.';
      source = 'DB-IP Lite + sapics + ipwho.is';
      break;
    default:
      label = 'Network & Reputation Adjustment';
      reason = 'Rule applied under the transparent IPQC scoring specification.';
  }

  return {
    id: item.id,
    label,
    reason,
    source,
    delta: item.delta,
    ...(typeof item.cap === 'number' ? { cap: item.cap } : {}),
    tone,
  };
}

function formatIpTypeRationaleEn(report: IpReport): string {
  const safeAsnOrg = sanitizeEnDynamic(report.asn.org);
  const safeCloudProvider = sanitizeEnDynamic(report.flags.cloudProvider);
  const asnPart = report.asn.asn
    ? `AS${report.asn.asn}${safeAsnOrg ? ` (${safeAsnOrg})` : ''}`
    : safeCloudProvider || 'Unknown ASN';
  const ptrPart =
    report.ptr?.status === 'found'
      ? report.ptr.ownershipVerified
        ? 'FCrDNS PTR verified residential ownership'
        : report.ptr.forwardConfirmed
          ? 'FCrDNS forward-confirmed PTR present'
          : 'Unconfirmed PTR present'
      : report.ptr?.status === 'nxdomain'
        ? 'No PTR record (NXDOMAIN)'
        : 'PTR unqueried or timed out';

  let codeDesc = 'Limited institutional classification evidence';
  switch (report.ipTypeReasonCode) {
    case 'apple_private_relay':
      codeDesc = 'Apple iCloud Private Relay egress block';
      break;
    case 'backbone_transit':
      codeDesc = 'Tier-1 / wholesale backbone transit ASN';
      break;
    case 'known_mobile':
      codeDesc = 'Known mobile carrier ASN';
      break;
    case 'known_datacenter':
      codeDesc = 'Verified cloud / datacenter IP block';
      break;
    case 'known_residential_whitelist':
      codeDesc = 'Verified residential broadband ISP ASN';
      break;
    case 'isp_access_provider':
    case 'ptr_verified_residential':
      codeDesc = 'Broadband ISP access range';
      break;
    case 'isp_unverified':
      codeDesc = 'ISP ASN without confirmed residential access proof';
      break;
    case 'asn_drop_unverified':
      codeDesc = 'Origin ASN on Spamhaus ASN-DROP (residential badge withheld)';
      break;
    case 'curated_leasing_entity': {
      const safeLeasing = sanitizeEnDynamic(report.flags.curatedLeasingEntityName);
      codeDesc = `RDAP direct registrant matches IP leasing database (${safeLeasing ?? 'IP leasing entity'})`;
      break;
    }
    case 'curated_isp_proxy_asn':
      codeDesc = 'Curated ISP proxy range';
      break;
    case 'ipverse_category':
      codeDesc = `ipverse ASN category: ${report.ipType}`;
      break;
    case 'asn_keyword':
      codeDesc = `ASN organization keyword classification (${report.ipType})`;
      break;
  }

  return `${asnPart} · ${codeDesc} · ${ptrPart}`;
}

export function formatPtrStatusEn(
  ptr: PtrInfo | undefined,
  maskIp: boolean,
): {
  display: string;
  badges: Array<{ label: string; tone: EnTone }>;
  template: string | null;
} {
  if (!ptr || ptr.status === 'not_queried') {
    return {
      display: 'Not queried',
      badges: [{ label: 'Not Queried', tone: 'neutral' }],
      template: null,
    };
  }
  if (ptr.status === 'nxdomain') {
    return {
      display: 'No PTR record (NXDOMAIN)',
      badges: [{ label: 'No PTR', tone: 'neutral' }],
      template: null,
    };
  }
  if (ptr.status === 'error') {
    return {
      display: 'PTR lookup timed out / failed',
      badges: [{ label: 'Lookup Error', tone: 'warn' }],
      template: null,
    };
  }

  const host = ptr.hostname ? maskPtrHostname(ptr.hostname, maskIp) : 'PTR record present';
  const badges: Array<{ label: string; tone: EnTone }> = [];
  if (ptr.ownershipVerified && ptr.forwardConfirmed) {
    badges.push({ label: 'ISP Ownership Verified', tone: 'ok' });
    badges.push({ label: 'FCrDNS Confirmed', tone: 'ok' });
  } else if (ptr.ownershipVerified) {
    badges.push({ label: 'ISP Ownership Verified', tone: 'ok' });
  } else if (ptr.forwardConfirmed) {
    badges.push({ label: 'FCrDNS Confirmed', tone: 'neutral' });
  } else {
    badges.push({ label: 'Unconfirmed FCrDNS', tone: 'warn' });
  }

  return {
    display: host,
    badges,
    template: ptr.template ? maskPtrTemplate(ptr.template, maskIp) : null,
  };
}

function buildSubleaseEn(
  sub: SubleaseInfo | null | undefined,
  report: IpReport,
): {
  label: string | null;
  tone: EnTone;
  detail: string | null;
} {
  if (!sub) return { label: null, tone: 'neutral', detail: null };
  const safeAsnOrg = sanitizeEnDynamic(sub.asnOrg);
  const safeRegistrantOrg = sanitizeEnDynamic(sub.registrantOrg);
  const safeCloudProvider = sanitizeEnDynamic(report.flags.cloudProvider);
  switch (sub.status) {
    case 'subleased_hosting':
      return {
        label: 'Subleased Hosting Subnet',
        tone: 'bad',
        detail: `ASN (${safeAsnOrg ?? 'ISP'}) delegates this block to hosting registrant ${safeRegistrantOrg ?? safeCloudProvider ?? 'unknown'}.`,
      };
    case 'subleased_org':
      return {
        label: 'Cross-Org Reassigned Subnet',
        tone: 'warn',
        detail: `BGP ASN (${safeAsnOrg ?? '—'}) differs from RDAP direct registrant (${safeRegistrantOrg ?? '—'}).`,
      };
    case 'native_isp':
      return {
        label: 'Native ISP-Owned Subnet',
        tone: 'ok',
        detail: `RDAP direct registrant (${safeRegistrantOrg ?? '—'}) matches BGP ASN (${safeAsnOrg ?? '—'}).`,
      };
    case 'single_org':
      return {
        label: 'ASN & RDAP Org Consistent',
        tone: 'ok',
        detail: `BGP ASN (${safeAsnOrg ?? '—'}) aligns with RDAP direct registrant (${safeRegistrantOrg ?? '—'}).`,
      };
    case 'unknown':
    default:
      return {
        label: 'Unverified Ownership',
        tone: 'neutral',
        detail: 'Registry did not return a comparable direct organization entity.',
      };
  }
}

function buildNeighborEn(report: IpReport): {
  label: string;
  tone: EnTone;
  summary: string;
} {
  const nb = report.neighbor;
  if (report.version === 6 || nb.level === 'unknown' || !nb.cidr24) {
    return {
      label: report.version === 6 ? 'N/A (IPv6)' : 'Unavailable',
      tone: 'neutral',
      summary: report.version === 6
        ? 'IPv6 addresses are not aggregated by IPv4 /24 neighbor density.'
        : 'Offline /24 neighbor density dataset unavailable.',
    };
  }
  const label = `${nb.flaggedCount} / 254 flagged`;
  if (nb.level === 'heavy') {
    return {
      label,
      tone: 'bad',
      summary: `Heavy /24 pollution: ${nb.flaggedCount} flagged neighbors (${nb.highConfidenceCount} high-confidence), creating strong subnet collateral risk.`,
    };
  }
  if (nb.level === 'elevated') {
    return {
      label,
      tone: 'bad',
      summary: `Elevated /24 pollution: ${nb.flaggedCount} flagged neighbors (${nb.highConfidenceCount} high-confidence) in the same /24.`,
    };
  }
  if (nb.level === 'low') {
    return {
      label,
      tone: 'warn',
      summary: `Mild /24 noise: ${nb.flaggedCount} neighbor(s) appeared in public threat feeds.`,
    };
  }
  return {
    label: '0 / 254 flagged',
    tone: 'ok',
    summary: 'Zero flagged neighbors in the same /24 subnet across IPsum, Bitwire outbound, and Tor lists.',
  };
}

function translateAnonRowEn(row: AnonymousNetworkSourceRow): {
  groupLabel: string;
  sourceLabel: string;
  summary: string;
  badgeLabel: string;
  tone: EnTone;
} {
  const groupLabel = row.group === 'own_list' ? 'Local Lists' : 'External Feeds';
  const sourceLabel =
    row.sourceId === 'own_list'
      ? 'Offline & Curated Lists'
      : row.sourceId === 'avastel_1d'
        ? 'avastel 1-Day Proxy Feed'
        : row.sourceId === 'external_online'
          ? 'External Online Feeds'
          : isPureAsciiOrKnownSource(row.sourceLabel);

  let badgeLabel = 'Unavailable';
  let tone: EnTone = 'neutral';
  if (row.state === 'hit') {
    badgeLabel = row.scored ? 'Hit (Scored)' : 'Hint Only (0 pts)';
    tone = row.scored ? 'bad' : 'warn';
  } else if (row.state === 'cached') {
    badgeLabel = 'Cached Clean';
    tone = 'ok';
  } else if (row.state === 'clean') {
    badgeLabel = 'Clean';
    tone = 'ok';
  } else if (row.state === 'skipped') {
    badgeLabel = 'Skipped by Policy';
    tone = 'neutral';
  } else if (row.unavailableReason === 'quota_exhausted') {
    badgeLabel = 'Daily Quota Exhausted';
  }

  let summary = row.summary;
  if (row.state === 'clean') summary = 'No match across Tor, commercial VPN, proxy, or relay lists';
  else if (row.state === 'cached') summary = 'Cached lookup clean';
  else if (row.state === 'skipped') summary = 'Skipped by policy (already concluded or private IP)';
  else if (row.state === 'unavailable') {
    summary =
      row.unavailableReason === 'quota_exhausted'
        ? 'Unavailable (daily quota exhausted)'
        : row.unavailableReason === 'timeout'
          ? 'Unavailable (request timed out)'
          : 'Unavailable in this pass';
  } else if (HAN_OR_CJK_PUNCT_RE.test(summary)) {
    summary = row.scored ? 'Matched anonymizer or proxy signal' : 'Recent dynamic proxy observation (informational)';
  }

  return { groupLabel, sourceLabel, summary, badgeLabel, tone };
}

const ENDPOINT_GROUP_LABELS_EN: Record<EgressEndpointGroup | 'ai' | 'global', string> = {
  core: 'Dual-Stack & Reference Probes',
  ai: 'AI Platforms',
  social: 'Social & Publishing',
  ecommerce: 'E-Commerce',
  freelance: 'Freelance & Career',
  crypto: 'Crypto & Fintech',
  productivity: 'Productivity & Education',
  dev_cloud: 'Developer & Cloud',
  global: 'Global Websites',
  major_connectivity: 'Major Platform Reachability (Latency Only, No IP Echo)',
  china: 'China Mainland Reference',
};

function translateEndpointLabelEn(ep: EgressEndpointResult): string {
  switch (ep.id) {
    case 'ipv4':
      return 'Global IPv4 Exit';
    case 'ipv6':
      return 'Global IPv6 Exit';
    case 'ipify_dual':
      return 'ipify Dual-Stack';
    case 'china':
      return 'China Mainland Exit';
    case 'anthropic':
      return 'Anthropic';
    case 'github':
      return ep.echoesIp === false ? 'GitHub (Reachability)' : 'GitHub';
    default:
      return sanitizeEnDynamic(ep.label) ?? ep.id;
  }
}

function resolveEndpointGroupEn(ep: EgressEndpointResult): EgressEndpointGroup | 'ai' | 'global' {
  if (ep.group) return ep.group;
  if (ep.category === 'self' || ep.category === 'ipv4' || ep.category === 'ipv6') return 'core';
  if (ep.category === 'china') return 'china';
  if (ep.echoesIp === false) return 'major_connectivity';
  if (ep.category === 'ai') return 'ai';
  return 'global';
}

export function buildEnPurityView(
  state: FullScanState,
  rawReport: IpReport | null,
  options: { maskIp?: boolean; now?: Date } = {},
): EnPurityView {
  const report = rawReport ? sanitizeReportForEnView(rawReport) : null;
  const maskIp = Boolean(options.maskIp);
  const isSelf = state.mode === 'self';

  const split =
    isSelf && report
      ? assessSplitRouting({
          mainIp: report.ip,
          mainCountry: report.geo.primary.countryCode ?? null,
          webrtc: state.webrtc?.data ?? null,
          egress: state.egress?.data ?? null,
        })
      : null;

  const scoreValue = report?.score.value ?? null;
  const riskIndex = scoreValue !== null ? Math.max(0, Math.min(100, 100 - scoreValue)) : null;
  const gradeMeta = formatPurityGradeEn(report?.score.grade ?? 'insufficient');
  const ipTypeLabel = report ? formatIpTypeEn(report.ipType, report.ipTypeLabel) : 'Unknown Network Type';
  const ipTypeTone: EnTone = !report
    ? 'neutral'
    : report.ipTypeReasonCode === 'curated_leasing_entity' ||
        report.ipTypeReasonCode === 'curated_isp_proxy_asn' ||
        report.ipType === 'datacenter' ||
        report.ipTypeReasonCode === 'backbone_transit' ||
        report.flags.isSubleased
      ? 'warn'
      : report.ipType === 'residential' || report.ipType === 'mobile'
        ? 'ok'
        : 'neutral';

  const ptrFormatted = formatPtrStatusEn(report?.ptr, maskIp);
  const sublease = buildSubleaseEn(report?.subleaseInfo, report as IpReport);
  const neighbor = report
    ? buildNeighborEn(report)
    : { label: '—', tone: 'neutral' as EnTone, summary: '' };

  // Native vs Broadcast
  const isAnycast = Boolean(report?.nativeCheck.source?.toLowerCase().includes('anycast'));
  let nativeLabel = 'Undetermined';
  let nativeTone: EnTone = 'neutral';
  let nativeNote =
    'Missing RIR registry or GeoIP country data to compare registration against geolocation.';

  if (report) {
    const nc = report.nativeCheck;
    const regName = countryCodeToEnName(nc.registeredCountry);
    const locName = countryCodeToEnName(nc.locatedCountry);
    if (isAnycast) {
      nativeLabel = 'Anycast Global Routing';
      nativeTone = 'neutral';
      nativeNote =
        'Global Anycast infrastructure announces this prefix across many regions simultaneously; single-country native vs. broadcast checks do not apply.';
    } else if (nc.status === 'native') {
      nativeLabel = `Likely Native (${nc.registeredCountry ?? nc.locatedCountry ?? 'Match'})`;
      nativeTone = 'ok';
      nativeNote = `RIR delegated country (${regName}) matches GeoIP country (${locName}). Note: matching registration does not prove consumer residential access—cloud hosts also register local blocks.`;
    } else if (nc.status === 'broadcast') {
      nativeLabel = `Broadcast (${nc.registeredCountry ?? '?'} -> ${nc.locatedCountry ?? '?'})`;
      nativeTone = 'warn';
      nativeNote = `RIR registered in ${regName} (${nc.registeredCountry ?? '?'}), but geolocated in ${locName} (${nc.locatedCountry ?? '?'}), indicating cross-region announcement or leased IP space.`;
    }
  }

  // Geo sources
  const geoSources: EnGeoSourceRow[] = (report?.geo.sources ?? []).map((src) => ({
    source: isPureAsciiOrKnownSource(src.source),
    countryCode: src.countryCode,
    countryName: countryCodeToEnName(src.countryCode),
    region: sanitizeEnDynamic(src.region),
    city: sanitizeEnDynamic(src.city),
  }));

  const geoCount = report ? (report.geo.sourceCount ?? report.geo.sources.length) : 0;
  const geoLevel = report?.geo.discrepancyLevel ?? (report?.geo.hasDiscrepancy ? 'country' : 'none');
  const geoBadge: { label: string; tone: EnTone } = !report
    ? { label: 'Checking', tone: 'neutral' }
    : geoCount <= 1
      ? { label: 'Single Source', tone: 'neutral' }
      : geoLevel === 'country'
        ? { label: 'Country Split', tone: 'warn' }
        : geoLevel === 'city'
          ? { label: `${geoCount} DBs · City Variance`, tone: 'neutral' }
          : { label: `${geoCount} DBs Consistent`, tone: 'ok' };

  const geoNote = !report
    ? null
    : geoLevel === 'country'
      ? isAnycast
        ? 'Global Anycast edges resolve differently across regional GeoIP nodes.'
        : 'GeoIP databases disagree on the country assignment, common on broadcast or leased blocks.'
      : geoLevel === 'city'
        ? 'All databases agree on country; minor city-level granularity differences do not penalize purity.'
        : null;

  // Blacklists & Facts
  const directHits = getDirectBlacklistHitCount(report);
  const externalAbuseOnly = isExternalAbuseOnly(report);
  const dnsblZones = report?.dnsblResults ?? [];
  const stats = report?.dnsblStats;
  const hasSummaryCounts = Boolean(
    stats &&
      typeof stats.succeeded === 'number' &&
      typeof stats.failed === 'number' &&
      stats.succeeded + stats.failed > 0,
  );
  const dnsblSucceeded = hasSummaryCounts
    ? stats!.succeeded
    : dnsblZones.filter((z) => z.status === 'clean' || z.status === 'listed').length;
  const dnsblFailed = hasSummaryCounts
    ? stats!.failed
    : dnsblZones.filter((z) => z.status === 'error' || z.status === 'refused').length;
  const ownListRow = report?.anonymousNetwork?.rows.find((r) => r.sourceId === 'own_list');
  const offlineLoaded = Boolean(
    report &&
      (ownListRow
        ? ownListRow.state !== 'unavailable' && ownListRow.state !== 'skipped'
        : Boolean(report.dataFreshness?.offlineBuiltAt)),
  );
  const blacklistFactValue = !report
    ? '—'
    : report.flags.isTor
      ? directHits > 0
        ? `Tor Exit · ${directHits} hit(s)`
        : 'Tor Exit Listed'
      : directHits > 0
        ? dnsblSucceeded > 0
          ? `${dnsblSucceeded} checked · ${directHits} hit(s)`
          : `${directHits} feed hit(s)`
        : externalAbuseOnly
          ? dnsblSucceeded === 0 && dnsblFailed > 0
            ? 'External abuse flag (0 live replies)'
            : 'External abuse flag (0 blocklist hits)'
          : dnsblSucceeded > 0
            ? dnsblFailed > 0
              ? `${dnsblSucceeded} checked · 0 hits (${dnsblFailed} failed)`
              : `${dnsblSucceeded} checked · 0 hits`
            : dnsblFailed > 0
              ? `0 live replies (${dnsblFailed} failed)`
              : offlineLoaded
                ? 'Offline feeds · 0 hits'
                : 'No live replies';
  const blacklistTone: EnTone = !report
    ? 'neutral'
    : report.flags.isTor || directHits > 0
      ? 'bad'
      : externalAbuseOnly
        ? 'warn'
        : dnsblSucceeded >= 3 && dnsblFailed === 0
          ? 'ok'
          : 'neutral';

  const extSucceeded = report?.externalConsensus?.succeededSources ?? 0;
  const safeVpnProvider = sanitizeEnDynamic(report?.flags.vpnProvider);
  const anonHeadline = !report
    ? 'Checking...'
    : report.flags.isTor
      ? 'Tor Exit Node'
      : report.flags.isWarp
        ? 'Cloudflare WARP Shared Tunnel'
        : report.flags.isVpn
          ? safeVpnProvider
            ? `Commercial VPN (${safeVpnProvider})`
            : 'Commercial VPN'
          : report.flags.isResidentialProxy
            ? 'Residential Proxy Pool Signal'
            : report.flags.isProxy || report.flags.isBotProxy
              ? 'Proxy / Bot Proxy Flag'
              : report.flags.isRelay
                ? 'Apple Private Relay'
                : report.anonymousNetwork?.overallState === 'hint_only'
                  ? 'Recent Proxy Hint (0 pts)'
                  : report.anonymousNetwork?.overallState === 'partial_unavailable'
                    ? 'Partial External Sources Unavailable'
                    : 'No Tor / VPN / Proxy Detected';

  const anonTone: EnTone = !report
    ? 'neutral'
    : report.flags.isTor || report.flags.isProxy || report.flags.isBotProxy
      ? 'bad'
      : report.flags.isVpn ||
          report.flags.isWarp ||
          report.flags.isResidentialProxy ||
          report.anonymousNetwork?.overallState === 'hint_only'
        ? 'warn'
        : report.anonymousNetwork?.overallState === 'clean' && extSucceeded >= 2
          ? 'ok'
          : 'neutral';

  const facts: EnFactItem[] = report
    ? [
        {
          key: 'network',
          label: 'Network Type',
          value: ipTypeLabel,
          tone: ipTypeTone,
        },
        {
          key: 'native',
          label: 'RIR Registration',
          value: nativeLabel,
          tone: nativeTone,
        },
        {
          key: 'blacklist',
          label: 'Blacklists',
          value: blacklistFactValue,
          tone: blacklistTone,
        },
        {
          key: 'geo',
          label: 'Multi-DB Geo',
          value: geoBadge.label,
          tone: geoBadge.tone,
        },
        {
          key: 'anonymizer',
          label: 'Proxy / VPN / Tor',
          value: extSucceeded > 0 ? `${extSucceeded} ${extSucceeded === 1 ? 'source' : 'sources'} · ${anonHeadline}` : anonHeadline,
          tone: anonTone,
        },
        {
          key: 'neighbor',
          label: '/24 Neighbors',
          value: neighbor.label,
          tone: neighbor.tone,
        },
      ]
    : [];

  // Verdict sentence
  let verdict: string | null = null;
  if (report && !report.isPrivate) {
    if (scoreValue === null || report.score.insufficientEvidence) {
      verdict = 'Insufficient independent signals — no total score is forced for this address.';
    } else {
      const country = countryCodeToEnName(report.geo.primary.countryCode);
      const providerHint = shortOrgEn(report.flags.cloudProvider) || shortOrgEn(report.asn.org);
      const clauses: string[] = [];
      if (report.flags.isTor) {
        clauses.push(
          directHits > 0
            ? `listed on Tor exit & ${directHits} blacklist feed(s)`
            : 'listed as a Tor exit node',
        );
      } else if (directHits > 0) {
        clauses.push(`flagged by ${directHits} blacklist category(s)`);
      } else if (externalAbuseOnly) {
        clauses.push(
          dnsblSucceeded === 0 && dnsblFailed > 0
            ? 'external abuse intelligence flag (live blacklist checks unanswered)'
            : 'external abuse intelligence flag (0 public blocklist hits)',
        );
      } else if (dnsblSucceeded > 0 || offlineLoaded) {
        clauses.push(
          dnsblFailed > 0
            ? `0 hits across checked blacklists (${dnsblFailed} unanswered)`
            : '0 hits across checked blacklists',
        );
      } else {
        clauses.push('live blacklist checks unanswered');
      }
      if (report.neighbor.level === 'heavy' || report.neighbor.level === 'elevated') {
        clauses.push('heavy /24 neighbor pollution');
      }
      if (report.nativeCheck.status === 'broadcast' && report.nativeCheck.registeredCountry && report.nativeCheck.locatedCountry) {
        clauses.push(`registered in ${report.nativeCheck.registeredCountry}, geolocated in ${report.nativeCheck.locatedCountry}`);
      } else if (report.nativeCheck.status === 'native') {
        clauses.push('RIR country matches GeoIP');
      }
      verdict = `${country} ${ipTypeLabel}${providerHint ? ` (${providerHint})` : ''}: ${clauses.join(', ')}.`;
    }
  }

  // Ledger
  const ledgerRows: EnLedgerRow[] = report
    ? report.score.breakdown.map((item) => translateBreakdownItemEn(item, report))
    : [];

  const appliedCap =
    report?.score.appliedCap
      ? (() => {
          const capItem = ledgerRows.find((r) => r.cap === report.score.appliedCap?.cap);
          return {
            cap: report.score.appliedCap.cap,
            reason: capItem?.reason ?? 'Hard cap enforced by highest-severity risk signal.',
            source: capItem?.source ?? isPureAsciiOrKnownSource(report.score.appliedCap.source),
          };
        })()
      : null;

  // DNSBL rows (shared classifyListedDnsblZone + resolveExemptNoticeKind)
  const listedClassifications = new Map<DnsblZoneResult, ListedDnsblClassification>();
  const exemptKinds = new Map<DnsblZoneResult, ExemptNoticeKind>();
  if (report) {
    for (const zone of dnsblZones) {
      if (zone.status === 'listed') {
        const cls = classifyListedDnsblZone(zone, report);
        listedClassifications.set(zone, cls);
        if (cls === 'policy_notice') {
          exemptKinds.set(zone, resolveExemptNoticeKind(zone, report));
        }
      }
    }
  }
  const dnsblRows: EnDnsblRow[] = dnsblZones.map((zone) => {
    const classification = listedClassifications.get(zone) ?? null;
    const exemptKind = exemptKinds.get(zone) ?? null;
    const status = translateDnsblStatusEn(zone.status, classification);
    const codes =
      zone.codes && zone.codes.length > 0
        ? zone.codes.join(', ')
        : zone.code || null;
    return {
      zoneId: zone.zoneId,
      name: sanitizeEnDynamic(zone.name) ?? zone.zoneId,
      category: formatDnsblCategoryEn(zone.category),
      statusLabel: status.label,
      tone: status.tone,
      codes,
      meaning: formatDnsblMeaningEn(zone, {
        scored: classification !== 'policy_notice',
        exemptKind,
      }),
    };
  });

  const policyNoticeCount = dnsblZones.filter(
    (z) => listedClassifications.get(z) === 'policy_notice',
  ).length;
  const actionableListedFromZones = dnsblZones.filter(
    (z) => listedClassifications.get(z) === 'abuse',
  ).length;
  const applicableFromZones = dnsblZones.filter((z) => z.status !== 'unsupported').length;
  const liveActionableListed = report?.dnsblStats
    ? Math.max(0, report.dnsblStats.listed - policyNoticeCount)
    : actionableListedFromZones;
  const policySuffix =
    policyNoticeCount > 0
      ? ` · ${policyNoticeCount} policy ${policyNoticeCount === 1 ? 'notice' : 'notices'}`
      : '';
  const dnsblSummary = report?.dnsblStats
    ? `${report.dnsblStats.applicable} applicable · ${report.dnsblStats.succeeded} succeeded · ${liveActionableListed} listed${policySuffix} · ${report.dnsblStats.failed} failed`
    : dnsblRows.length > 0
      ? `${applicableFromZones} applicable · ${dnsblSucceeded} succeeded · ${actionableListedFromZones} listed${policySuffix} · ${dnsblFailed} failed`
      : directHits > 0
        ? `${directHits} blacklist category hit(s)${policySuffix}`
        : externalAbuseOnly
          ? `External abuse intelligence flag (0 public blocklist hits${policyNoticeCount > 0 ? `; ${policyNoticeCount} policy ${policyNoticeCount === 1 ? 'notice' : 'notices'}` : ''})`
          : policyNoticeCount > 0
            ? `0 listed · ${policyNoticeCount} policy ${policyNoticeCount === 1 ? 'notice' : 'notices'}`
            : 'No real-time DNSBL listings observed';

  // Anonymous network rows
  const anonRows = (report?.anonymousNetwork?.rows ?? []).map(translateAnonRowEn);

  // Exits strip (self mode)
  const exits: EnExitRow[] = [];
  if (isSelf && report) {
    const mainIp = report.ip;
    const egress = state.egress?.data ?? null;
    const egressDone = Boolean(state.egress && state.egress.status !== 'running' && state.egress.status !== 'idle');

    if (!egressDone || !split) {
      exits.push(
        { key: 'main', label: 'Global Sites', ip: mainIp, display: showIpEn(mainIp, maskIp), note: 'Primary Audit', tone: 'normal' },
        { key: 'domestic', label: 'Regional Split', ip: null, display: null, note: 'Probing...', tone: 'pending' },
        { key: 'ipv6', label: 'IPv6 Stack', ip: null, display: null, note: 'Probing...', tone: 'pending' },
      );
    } else {
      exits.push({
        key: 'main',
        label: split.domesticIpv4 ? 'Global Sites' : 'All Sites',
        ip: mainIp,
        display: showIpEn(mainIp, maskIp),
        note: split.domesticIpv4 ? 'Primary Audit' : 'Unified Exit',
        tone: 'normal',
      });
      if (split.domesticIpv4) {
        exits.push({
          key: 'domestic',
          label: 'CN Direct',
          ip: split.domesticIpv4,
          display: showIpEn(split.domesticIpv4, maskIp),
          note: 'Direct Split',
          tone: 'normal',
        });
      }
      const v6 = egress ? getObservedIpv6Detail(egress, report.geo.primary.countryCode ?? null) : null;
      if (v6?.ip && v6.ip !== mainIp) {
        exits.push({
          key: 'ipv6',
          label: split.ipv6 === 'cross_border' ? 'Global IPv6' : 'IPv6 Stack',
          ip: v6.ip,
          display: showIpEn(v6.ip, maskIp),
          note:
            split.ipv6 === 'cross_border'
              ? 'Cross-Region'
              : v6.scope === 'domestic_only'
                ? 'Regional Only'
                : 'Dual-Stack',
          tone: split.ipv6 === 'cross_border' ? 'bad' : 'normal',
        });
      }
      const sec = (state as ExtendedFullScanState).secondaryStack ?? null;
      if (sec?.ip && !exits.some((r) => r.ip === sec.ip)) {
        exits.push({
          key: 'secondary',
          label: `IPv${sec.version}`,
          ip: sec.ip,
          display: showIpEn(sec.ip, maskIp),
          note: sec.scope === 'domestic_only' ? 'Regional Only' : 'Alternate Stack',
          tone: 'normal',
        });
      }
    }
  }

  // Endpoint table rows
  const primaryVersion = report?.version ?? (report?.ip.includes(':') ? 6 : 4);
  const endpointRows: EnEndpointRow[] = (state.egress?.data?.endpoints ?? []).map((ep) => {
    const groupKey = resolveEndpointGroupEn(ep);
    const connectivityOnly = ep.echoesIp === false;
    const isChina = ep.category === 'china';
    const epIsV6 = ep.category === 'ipv6' || Boolean(ep.ip?.includes(':'));
    const sameFamily = Boolean(ep.ip && report?.ip && epIsV6 === (primaryVersion === 6));
    const isSame = Boolean(!connectivityOnly && sameFamily && ep.ip === report?.ip);
    const isSplit = Boolean(!connectivityOnly && sameFamily && ep.ip && report?.ip && ep.ip !== report.ip && !isChina);

    let relationLabel = 'Unreachable';
    let relationTone: EnTone = 'neutral';
    if (connectivityOnly) {
      relationLabel = ep.reachable ? 'Reachable (No IP Echo)' : 'Timed Out';
      relationTone = ep.reachable ? 'ok' : 'neutral';
    } else if (ep.ip) {
      if (isSame) {
        relationLabel = 'Matches Primary';
        relationTone = 'ok';
      } else if (isChina) {
        relationLabel = 'Regional Split';
        relationTone = 'neutral';
      } else if (!sameFamily && epIsV6) {
        relationLabel = 'IPv6 Stack';
        relationTone = 'warn';
      } else if (!sameFamily) {
        relationLabel = 'IPv4 Stack';
      } else if (isSplit) {
        relationLabel = 'Different Exit';
        relationTone = 'warn';
      } else {
        relationLabel = 'Observed';
      }
    }

    const displayIpOrStatus = connectivityOnly
      ? ep.reachable
        ? `OK · ${ep.latencyMs}ms`
        : 'Timed Out'
      : ep.ip
        ? formatDisplayIp(ep.ip, maskIp)
        : 'Unavailable';

    return {
      id: ep.id,
      groupKey,
      groupLabel: ENDPOINT_GROUP_LABELS_EN[groupKey],
      label: translateEndpointLabelEn(ep),
      displayIpOrStatus,
      countryCode: ep.country ?? null,
      countryName: ep.country ? countryCodeToEnName(ep.country) : null,
      colo: ep.colo ?? null,
      latencyMs: ep.latencyMs,
      connectivityOnly,
      relationLabel,
      relationTone,
    };
  });

  // Leak cards (WebRTC / DNS / IPv6 / Timezone & Language)
  const leakCards: EnLeakCard[] = [];
  const scanDone = state.phase === 'complete' || state.phase === 'error';
  if (isSelf) {
    // 1. WebRTC
    const wr = state.webrtc?.data ?? null;
    if (!state.webrtc || state.webrtc.status === 'running' || state.webrtc.status === 'idle') {
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: scanDone ? 'Not Run' : 'Probing...',
        value: scanDone ? 'Not tested in this run' : 'Probing global & regional STUN...',
        detail: 'Compares UDP ICE reflexive candidates against your primary HTTP exit.',
        tone: scanDone ? 'neutral' : 'pending',
      });
    } else if (!wr) {
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Unavailable',
        value: 'No STUN response returned',
        detail: 'Browser did not return WebRTC ICE candidates.',
        tone: 'neutral',
      });
    } else if (split?.webrtc === 'cross_border' || wr.status === 'critical') {
      const seenList = (
        wr.globalStunIps.filter((a) => a !== report?.ip).length > 0
          ? wr.globalStunIps.filter((a) => a !== report?.ip)
          : wr.leakedIps
      ).map((ip) => showIpEn(ip, maskIp));
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Cross-Border Leak',
        value: `Global STUN observed ${seenList.join(', ')}`,
        detail:
          'Global STUN servers saw a public IP different from your primary HTTP exit, meaning overseas sites can read an extra public address via WebRTC.',
        tone: 'bad',
      });
    } else if (wr.noticeReason === 'domestic_stun_with_global_match' || split?.webrtc === 'expected_split') {
      const cnList = wr.chinaStunIps.map((ip) => showIpEn(ip, maskIp)).join(', ');
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Expected Split (0 Penalty)',
        value: `Global STUN matched primary exit; regional STUN saw ${cnList || 'local ISP'}`,
        detail:
          'Global STUN matched your primary exit while domestic STUN saw your direct regional IP under expected split routing. Zero score penalty is applied.',
        tone: 'ok',
      });
    } else if (wr.noticeReason === 'domestic_stun_no_global_response' || split?.webrtc === 'unproven') {
      const cnList = wr.chinaStunIps.map((ip) => showIpEn(ip, maskIp)).join(', ');
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Regional STUN Only (0 Penalty)',
        value: `Regional STUN saw ${cnList || 'another IP'}; global STUN timed out`,
        detail:
          'Domestic STUN returned a regional IP while global STUN probes did not answer; 0 penalty is applied for domestic split STUN.',
        tone: 'warn',
      });
    } else if (wr.noticeReason === 'exit_in_cn_no_split_compare') {
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Same-Region',
        value: 'Exit is in China Mainland; split comparison skipped',
        detail: 'Cross-border split comparison is skipped when the primary HTTP exit is inside CN.',
        tone: 'neutral',
      });
    } else if (wr.status === 'unknown') {
      const map: Record<string, string> = {
        webrtc_disabled: 'WebRTC is disabled or unsupported in this browser',
        mdns_only: 'Only mDNS (.local) obfuscated candidates observed',
        private_only: 'Only local LAN / RFC1918 candidates observed',
        all_timeout: 'All STUN probes timed out (UDP may be blocked)',
        error: 'WebRTC probe encountered a browser error',
      };
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Undetermined',
        value: (wr.unknownReason && map[wr.unknownReason]) || 'No public STUN IP exposed',
        detail: 'WebRTC did not expose a public reflexive IP address.',
        tone: 'neutral',
      });
    } else {
      leakCards.push({
        key: 'webrtc',
        label: 'WebRTC STUN',
        statusLabel: 'Clean',
        value: wr.hasMdnsOnly ? 'mDNS-only (no public IP exposed)' : 'Matches primary HTTP exit',
        detail: 'Global and regional STUN probes exposed no mismatched public IP.',
        tone: 'ok',
      });
    }

    // 2. DNS
    const dns = state.dns?.data ?? null;
    if (!state.dns || state.dns.status === 'running' || state.dns.status === 'idle') {
      leakCards.push({
        key: 'dns',
        label: 'DNS Resolver',
        statusLabel: scanDone ? 'Not Run' : 'Probing...',
        value: scanDone ? 'Not tested in this run' : 'Querying randomized subdomains...',
        detail: 'Identifies the recursive DNS servers handling your lookups.',
        tone: scanDone ? 'neutral' : 'pending',
      });
    } else if (!dns || dns.resolvers.length === 0) {
      leakCards.push({
        key: 'dns',
        label: 'DNS Resolver',
        statusLabel: 'Unavailable',
        value: 'No recursive DNS resolver captured',
        detail: 'Random subdomain probes timed out or were blocked.',
        tone: 'neutral',
      });
    } else {
      const resolverSummary = dns.resolvers
        .slice(0, 2)
        .map((r) => {
          const provider = translateDnsProviderEn(r);
          const ctry = r.country ? ` (${countryCodeToEnName(r.country)})` : '';
          return `${provider}${ctry} · ${showIpEn(r.ip, maskIp)}`;
        })
        .join(' / ');
      const dnsTone: EnTone =
        dns.status === 'critical' || dns.status === 'risk'
          ? 'bad'
          : dns.status === 'notice'
            ? 'warn'
            : 'ok';
      leakCards.push({
        key: 'dns',
        label: 'DNS Resolver',
        statusLabel:
          dns.status === 'critical'
            ? 'Restricted DNS Leak'
            : dns.status === 'risk'
              ? 'Cross-Region ISP DNS'
              : 'Clean',
        value: resolverSummary,
        detail:
          dns.hasLeak
            ? 'Recursive DNS queries routed through a resolver outside your exit country (note: this is the resolver IP, not a second device IP).'
            : 'Recursive DNS routing aligns with your exit or uses global Anycast DNS resolvers.',
        tone: dnsTone,
      });
    }

    // 3. IPv6
    const egress = state.egress?.data ?? null;
    if (!state.egress || state.egress.status === 'running' || state.egress.status === 'idle') {
      leakCards.push({
        key: 'ipv6',
        label: 'IPv6 Dual-Stack',
        statusLabel: scanDone ? 'Not Run' : 'Probing...',
        value: scanDone ? 'Not tested in this run' : 'Checking AAAA dual-stack routing...',
        detail: 'Checks whether IPv6 traffic bypasses or diverges from your IPv4 exit.',
        tone: scanDone ? 'neutral' : 'pending',
      });
    } else {
      const v6 = getObservedIpv6Detail(egress, report?.geo.primary.countryCode ?? null);
      const hintEn = translateIpv6ProviderHintEn(v6.providerHint);
      if (split?.ipv6 === 'cross_border' && v6.ip) {
        leakCards.push({
          key: 'ipv6',
          label: 'IPv6 Dual-Stack',
          statusLabel: 'Cross-Region IPv6',
          value: `${showIpEn(v6.ip, maskIp)}${hintEn ? ` (${hintEn})` : ''}`,
          detail: `Global AAAA probe saw an IPv6 exit in ${countryCodeToEnName(v6.countryCode)}, differing from your IPv4 exit country.`,
          tone: 'bad',
        });
      } else if (split?.ipv6 === 'expected_split' && v6.ip) {
        leakCards.push({
          key: 'ipv6',
          label: 'IPv6 Dual-Stack',
          statusLabel: 'Regional Only',
          value: 'IPv6 used only on regional endpoints; global uses IPv4',
          detail: `Detected regional IPv6 (${showIpEn(v6.ip, maskIp)}) only on local dual-stack endpoints.`,
          tone: 'ok',
        });
      } else if (split?.ipv6 === 'unproven' && v6.ip) {
        leakCards.push({
          key: 'ipv6',
          label: 'IPv6 Dual-Stack',
          statusLabel: 'Regional IPv6 Detected',
          value: `${showIpEn(v6.ip, maskIp)}${hintEn ? ` (${hintEn})` : ''}`,
          detail: 'Regional dual-stack site saw IPv6 while global dual-stack comparison had no match.',
          tone: 'warn',
        });
      } else if (v6.ip) {
        leakCards.push({
          key: 'ipv6',
          label: 'IPv6 Dual-Stack',
          statusLabel: 'Aligned',
          value: `${showIpEn(v6.ip, maskIp)} (same region as IPv4)`,
          detail: 'Observed global IPv6 address aligns with your primary IPv4 exit country.',
          tone: 'ok',
        });
      } else {
        leakCards.push({
          key: 'ipv6',
          label: 'IPv6 Dual-Stack',
          statusLabel: 'Not Observed',
          value: 'No public IPv6 exit detected',
          detail: 'Neither global AAAA domains nor dual-stack endpoints returned a public IPv6 address.',
          tone: 'neutral',
        });
      }
    }

    // 4. Timezone & Language
    const envReport = state.environment?.data ?? null;
    if (!state.environment || state.environment.status === 'running' || state.environment.status === 'idle') {
      leakCards.push({
        key: 'locale',
        label: 'Timezone & Locale',
        statusLabel: scanDone ? 'Not Run' : 'Checking...',
        value: scanDone ? 'Not tested in this run' : 'Reading local browser Intl & Date...',
        detail: 'Computed 100% locally in your browser; never uploaded.',
        tone: scanDone ? 'neutral' : 'pending',
      });
    } else if (!envReport) {
      leakCards.push({
        key: 'locale',
        label: 'Timezone & Locale',
        statusLabel: 'Unavailable',
        value: 'Unable to read browser locale settings',
        detail: 'Browser restricted timezone or language APIs.',
        tone: 'neutral',
      });
    } else {
      const clock = envReport.items.find((i) => i.id === 'utc_offset');
      const tz = envReport.timezoneAlignment?.browserTimezone ?? envReport.items.find((i) => i.id === 'timezone')?.detectedValue ?? 'Unknown TZ';
      const lang = envReport.items.find((i) => i.id === 'language')?.detectedValue ?? 'Unknown Lang';
      const tzOk = envReport.timezoneAlignment?.status === 'aligned' || envReport.timezoneAlignment?.status === 'offset-match';
      const langOk = envReport.languageAlignment?.status === 'aligned';
      if (clock?.status === 'severe') {
        leakCards.push({
          key: 'locale',
          label: 'Timezone & Locale',
          statusLabel: 'Clock Mismatch',
          value: `${tz} · ${lang}`,
          detail: 'System Date UTC offset contradicts Intl.DateTimeFormat timezone.',
          tone: 'bad',
        });
      } else {
        leakCards.push({
          key: 'locale',
          label: 'Timezone & Locale',
          statusLabel: tzOk && langOk ? 'Aligned' : 'Differs (Info)',
          value: `${tz} · ${lang}`,
          detail: tzOk && langOk
            ? 'Browser timezone and primary language match the exit region.'
            : 'Browser timezone or language differs from exit region (informational only; normal for international travelers).',
          tone: tzOk && langOk ? 'ok' : 'neutral',
        });
      }
    }
  }

  const badLeakCount = leakCards.filter((c) => c.tone === 'bad').length;
  const pendingLeaks = leakCards.some((c) => c.tone === 'pending');
  const leakSummary: EnPurityView['leakSummary'] = !isSelf
    ? {
        text: 'IP lookup audits server-side reputation and registry records; switch to Self-Check for live WebRTC/DNS/split-routing probes.',
        tone: 'neutral',
      }
    : badLeakCount > 0
      ? { text: `${badLeakCount} cross-border transport leak(s) detected below.`, tone: 'bad' }
      : pendingLeaks
        ? { text: 'Probing browser transport channels & multi-site routing...', tone: 'pending' }
        : leakCards.every((c) => c.tone === 'ok')
          ? { text: 'All transport probes and browser environment checks align with your exit.', tone: 'ok' }
          : { text: 'No cross-border transport leaks detected.', tone: 'neutral' };

  // Checked count & MRZ
  let checkedCount = report?.signals.length ?? 0;
  checkedCount += dnsblSucceeded;
  if (isSelf) {
    checkedCount += [state.webrtc, state.dns, state.egress, state.environment].filter(
      (p) => Boolean(p && p.status !== 'running' && p.status !== 'idle'),
    ).length;
    checkedCount +=
      state.egress?.data?.endpoints.filter((e) => e.status !== 'unknown' || Boolean(e.ip)).length ?? 0;
  }

  let mrz: string | null = null;
  if (report && scoreValue !== null) {
    const mrzIp = maskIp ? formatDisplayIp(report.ip, true).replace(/\*/g, 'X') : report.ip;
    const cc = report.geo.primary.countryCode ?? 'XX';
    const asn = report.asn.asn ? `AS${report.asn.asn}` : 'AS0';
    const typeCode =
      report.ipTypeReasonCode === 'backbone_transit'
        ? 'BB'
        : (
            {
              residential: 'RES',
              isp_unverified: 'ISP',
              mobile: 'MOB',
              datacenter: 'DC',
              business: 'BIZ',
              education: 'EDU',
              government: 'GOV',
              unknown: 'UNK',
            }[report.ipType] ?? 'UNK'
          );
    const nativeCode =
      report.nativeCheck.status === 'native'
        ? 'NATIVE'
        : report.nativeCheck.status === 'broadcast'
          ? 'BCAST'
          : 'UNK';
    const reg = report.nativeCheck.registeredCountry ?? cc;
    const bl = `BL${directHits}/${dnsblSucceeded}${report.flags.isTor ? '<TOR' : ''}`;
    const iso = state.completedAt ?? state.startedAt;
    const d = iso ? new Date(iso) : (options.now ?? new Date());
    const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
    const ymd = `${validDate.getFullYear()}${String(validDate.getMonth() + 1).padStart(2, '0')}${String(validDate.getDate()).padStart(2, '0')}`;
    mrz = `IPQC<<${mrzIp}<<${cc}<<${asn}<<${typeCode}<${nativeCode}<${reg}<<${bl}<<${String(scoreValue).padStart(3, '0')}<<<<<<${ymd}`;
  }

  return {
    scoreValue,
    riskIndex,
    gradeLabel: gradeMeta.label,
    riskLabel: gradeMeta.riskLabel,
    gradeSummary: gradeMeta.summary,
    verdict,
    ipTypeLabel,
    ipTypeTone,
    ipTypeRationale: report ? formatIpTypeRationaleEn(report) : '',
    ptrDisplay: ptrFormatted.display,
    ptrBadges: ptrFormatted.badges,
    ptrTemplate: ptrFormatted.template,
    nativeLabel,
    nativeTone,
    nativeNote,
    subleaseLabel: sublease.label,
    subleaseTone: sublease.tone,
    subleaseDetail: sublease.detail,
    neighborLabel: neighbor.label,
    neighborTone: neighbor.tone,
    neighborSummary: neighbor.summary,
    geoBadge,
    geoSources,
    geoNote,
    facts,
    ledgerRows,
    appliedCap,
    dnsblRows,
    dnsblSummary,
    anonHeadline,
    anonTone,
    anonRows,
    exits,
    endpointRows,
    leakCards,
    leakSummary,
    splitRouting: split,
    checkedCount,
    evidenceCount: report?.score.evidenceCount ?? 0,
    mrz,
  };
}

export function buildEnMarkdownReport(
  view: EnPurityView,
  state: FullScanState,
  rawReport: IpReport,
): string {
  const report = sanitizeReportForEnView(rawReport);
  const maskedIp = formatDisplayIp(report.ip, true);
  const maskedPtr = formatPtrStatusEn(report.ptr, true).display;
  const iso = state.completedAt ?? state.startedAt ?? report.queriedAt;
  const d = iso ? new Date(iso) : new Date();
  const dateStr = Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
  const modeLabel = state.mode === 'lookup' ? 'IP Lookup' : 'Self-Check';
  const scoreText =
    view.scoreValue !== null
      ? `**${view.scoreValue} / 100** (${view.gradeLabel} · Risk Index ${view.riskIndex})`
      : `**${view.gradeLabel}**`;

  const geoCountry = countryCodeToEnName(report.geo.primary.countryCode);
  const safeCityOrRegion =
    sanitizeEnDynamic(report.geo.primary.city) || sanitizeEnDynamic(report.geo.primary.region);
  const geoLoc = [geoCountry, safeCityOrRegion].filter(Boolean).join(' · ');
  const safeAsnOrg = sanitizeEnDynamic(report.asn.org);
  const asnStr =
    [report.asn.asn ? `AS${report.asn.asn}` : null, safeAsnOrg].filter(Boolean).join(' ') ||
    'Unknown';

  const lines: string[] = [
    `### IP Purity Audit · \`${maskedIp}\` (${modeLabel} · ${dateStr})`,
    '',
    '| Dimension | Result |',
    '| :--- | :--- |',
    `| **IP Purity Score** | ${scoreText} |`,
    `| **Network Type** | ${view.ipTypeLabel} |`,
    `| **Type Rationale** | ${maskIpsInText(view.ipTypeRationale, true)} |`,
    ...(view.subleaseLabel ? [`| **Subnet Ownership** | ${view.subleaseLabel} |`] : []),
    `| **PTR Reverse DNS** | ${maskedPtr} |`,
    `| **RIR Registration** | ${view.nativeLabel} |`,
    `| **ASN / Organization** | ${asnStr} |`,
    `| **Geolocation** | ${geoLoc || 'Unknown'} (${view.geoBadge.label}) |`,
    `| **Anonymizer Signals** | ${view.anonHeadline} |`,
    `| **Blacklists** | ${view.dnsblSummary} |`,
    `| **/24 Neighbors** | ${view.neighborSummary} |`,
    ...(view.verdict ? ['', `> **Summary**: ${maskIpsInText(view.verdict, true)}`] : []),
    '',
    '> Audited by [IPQC Free IP Purity Check](https://ipqc.cc/en) (Public Rulebook · Geo by DB-IP · Instant Check)',
  ];

  return lines.join('\n');
}
