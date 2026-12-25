import { parseIp } from '@/lib/datasets/ip-utils';
import { resolveFastPublicIpv4 } from '@/lib/probes/egress';
import { fetchWithTimeout, isPublicIp } from '@/lib/probes/utils';
import { evaluateFourGates } from '@/lib/residential/rules';
import { resolveDnsblZoneRules } from '@/lib/scoring/rules-metadata';
import type {
  DnsblZoneResult,
  IpReport,
  RegistryLookupResult,
  WhoamiResponse,
} from '@/types/ipqc';

export function publicAddress(raw: string) {
  const value = raw.trim();
  if (!/^[a-f0-9.:]{2,45}$/i.test(value)) return null;
  const ip = parseIp(value);
  return ip && !ip.isPrivate && !ip.isBogon && isPublicIp(ip.normalized) ? ip.normalized : null;
}

export async function currentAddress(signal: AbortSignal) {
  try {
    const { response } = await fetchWithTimeout('/api/whoami', { signal, timeoutMs: 3500 });
    if (response.ok) {
      const who: WhoamiResponse = await response.json();
      const ip = !who.isPrivate && publicAddress(who.ip);
      if (ip) return { ip, country: who.cfCountry, source: 'site' as const };
    }
  } catch {
    if (signal.aborted) return null;
  }
  const fallback = await resolveFastPublicIpv4({ signal });
  return fallback && publicAddress(fallback.ip)
    ? { ip: fallback.ip, country: fallback.country, source: 'echo' as const }
    : null;
}

export async function addressReport(
  target: string | null,
  refresh: boolean,
  signal: AbortSignal,
  en: boolean,
) {
  const self = target === null ? await currentAddress(signal) : null;
  const ip = publicAddress(target ?? self?.ip ?? '');
  if (!ip)
    throw new Error(
      en
        ? 'No public address detected. Enter a public IP to check.'
        : '未取得公网出口。可输入要查询的公网 IP，或稍后重新检测。',
    );
  const query = new URLSearchParams();
  if (!target) query.set('mode', 'self');
  if (refresh) query.set('refresh', '1');
  const { response } = await fetchWithTimeout('/api/ip/' + encodeURIComponent(ip) + '?' + query, {
    signal,
    timeoutMs: 15000,
  });
  if (response.status === 429) {
    const retry = Number(response.headers.get('Retry-After'));
    throw new Error(
      en
        ? `Too many requests. Try again ${retry > 0 ? 'in ' + retry + ' seconds' : 'later'}.`
        : `查询过于频繁，请${retry > 0 ? retry + ' 秒后' : '稍后'}再试。`,
    );
  }
  if (!response.ok) throw new Error();
  const report: IpReport = await response.json();
  if (report.isPrivate || publicAddress(report.ip) !== ip) throw new Error();
  return { report, origin: self?.source ?? ('lookup' as const) };
}

export function checkResidential(report: IpReport, registry?: RegistryLookupResult) {
  return evaluateFourGates({
    ipType: report.ipType,
    ipTypeReasonCode: report.ipTypeReasonCode,
    flags: report.flags,
    asn: report.asn,
    ptr: report.ptr,
    neighborPtr: report.neighborPtr,
    subleaseStatus: report.subleaseInfo?.status,
    isPrivate: report.isPrivate,
    registry: registry ?? report.registry,
  });
}

export type OfflineListStatus = 'listed' | 'clean' | 'unsupported' | 'unavailable';

export interface OfflineListEntry {
  name: 'IPsum' | 'Bitwire' | 'Spamhaus DROP' | 'Spamhaus ASN-DROP';
  status: OfflineListStatus;
}

function classifyOfflineBoolean(value: boolean | null | undefined): OfflineListStatus {
  if (value === true) return 'listed';
  if (value === false) return 'clean';
  return 'unavailable';
}

function isOfflineDatasetsAvailable(report: IpReport): boolean {
  const ownListRow = report.anonymousNetwork?.rows.find(
    (row) => row.sourceId === 'own_list',
  );
  if (ownListRow) {
    return ownListRow.state !== 'unavailable' && ownListRow.state !== 'skipped';
  }
  const blacklistSignal = report.signals?.find((sig) => sig.id === 'sig-blacklist');
  if (blacklistSignal?.status === 'unknown') {
    return false;
  }
  return Boolean(report.dataFreshness?.offlineBuiltAt);
}

export type ListedDnsblClassification = 'abuse' | 'policy_notice';
export type ExemptNoticeKind =
  | 'pbl'
  | 'residential_mail'
  | 'shared_mobile'
  | 'infrastructure'
  | 'other';

function extractZoneCodes(zone: DnsblZoneResult): string[] {
  if (Array.isArray(zone.codes) && zone.codes.length > 0) {
    return zone.codes.map((c) => c.trim()).filter(Boolean);
  }
  return zone.code ? [zone.code.trim()].filter(Boolean) : [];
}

function isSpamhausZenZone(zone: DnsblZoneResult, resolvedZoneId?: string | null): boolean {
  const zoneIdLower = zone.zoneId.trim().toLowerCase();
  const zoneNameLower = zone.name.trim().toLowerCase();
  return (
    resolvedZoneId === 'spamhaus_zen' ||
    zoneIdLower === 'spamhaus_zen' ||
    zoneIdLower === 'zen.spamhaus.org' ||
    zoneNameLower.includes('spamhaus')
  );
}

/**
 * 精准区分未计分（policy_notice）DNSBL 项的豁免/降级来源，避免把 Anycast / 移动 CGNAT 豁免
 * 或混合未知码误解释为邮件策略（SMTP）或纯 Spamhaus PBL。
 */
export function resolveExemptNoticeKind(
  zone: DnsblZoneResult,
  report: IpReport,
): ExemptNoticeKind {
  const codes = extractZoneCodes(zone);
  const resolved = resolveDnsblZoneRules(
    zone.zoneId || zone.name,
    codes.length > 0 ? codes : undefined,
  );
  const resolvedZoneId = resolved.zoneId?.toLowerCase() ?? null;

  // 1) 仅当 Spamhaus ZEN 返回码全部属于 PBL (127.0.0.10 / 127.0.0.11) 且无任何其他风险码或未知码时才是纯 PBL
  if (
    isSpamhausZenZone(zone, resolvedZoneId) &&
    codes.length > 0 &&
    codes.every((c) => c === '127.0.0.10' || c === '127.0.0.11')
  ) {
    return 'pbl';
  }

  // 2) Anycast / 公共 DNS / CDN 等共享基础设施豁免
  const isInfra =
    Boolean(report.flags.infrastructureKind) ||
    Boolean((report.flags as { isAnycast?: boolean }).isAnycast) ||
    Boolean(report.nativeCheck?.source?.toLowerCase().includes('anycast'));
  if (isInfra) {
    return 'infrastructure';
  }

  // 3) 住宅 / 移动宽带接入网段单项 mail_policy 豁免（非 Anycast，逐行与 engine.ts 账单对齐）
  const hasResidentialMailNotice = Boolean(
    report.score?.breakdown?.some((b) => b.id === 'realtime_dnsbl_residential_notice'),
  );
  if (
    zone.category === 'mail_policy' &&
    (report.ipType === 'residential' ||
      report.ipType === 'mobile' ||
      report.ipType === 'isp_unverified' ||
      hasResidentialMailNotice)
  ) {
    return 'residential_mail';
  }

  // 4) 移动蜂窝或 CGNAT 共享出口豁免（仅非 mail_policy 且非降级 policy_info 项，如 DroneBL .8）
  const hasMobileDroneblNotice = Boolean(
    report.score?.breakdown?.some((b) => b.id === 'realtime_dnsbl_mobile_dronebl_notice'),
  );
  if (
    zone.category !== 'mail_policy' &&
    resolved.category !== 'policy_info' &&
    (report.ipType === 'mobile' || hasMobileDroneblNotice)
  ) {
    return 'shared_mobile';
  }

  return 'other';
}

/**
 * 唯一共享的实时 DNSBL 命中分类器（供 address.ts、AddressTool.tsx、purity-en-view.ts 共同消费）。
 * - 若 report.flags.effectiveDnsblHits 为数组（真实 engine.ts 输出）：
 *   凡在 effectiveDnsblHits 中命中（按小写 name / zoneId / 规范 zoneId 匹配），
 *   或为生效的 Tor 出口（flags.isTor）或生效的 Spamhaus ZEN 127.0.0.9 DROP（flags.inSpamhausDrop）→ 'abuse'；
 *   其余未生效的 listed 项（纯 PBL .10/.11、住宅单中 mail_policy 豁免、移动 CGNAT DroneBL 豁免等）→ 'policy_notice'。
 * - 若老夹具缺 effectiveDnsblHits：回退 resolveDnsblZoneRules(zoneId, codes)，仅 policy_info 归 'policy_notice'，其余归 'abuse'。
 */
export function classifyListedDnsblZone(
  zone: DnsblZoneResult,
  report: IpReport,
): ListedDnsblClassification {
  const codes = extractZoneCodes(zone);
  const zoneIdLower = zone.zoneId.trim().toLowerCase();
  const zoneNameLower = zone.name.trim().toLowerCase();
  const resolved = resolveDnsblZoneRules(
    zone.zoneId || zone.name,
    codes.length > 0 ? codes : undefined,
  );
  const resolvedZoneId = resolved.zoneId?.toLowerCase() ?? null;
  const resolvedNameLower = resolved.name.trim().toLowerCase();
  const isSpamhausZen = isSpamhausZenZone(zone, resolvedZoneId);

  if (Array.isArray(report.flags.effectiveDnsblHits)) {
    const effectiveNames = new Set<string>();
    const effectiveZoneIds = new Set<string>();
    for (const hit of report.flags.effectiveDnsblHits) {
      const trimmed = hit.trim();
      if (!trimmed) continue;
      effectiveNames.add(trimmed.toLowerCase());
      const hitResolved = resolveDnsblZoneRules(trimmed);
      if (hitResolved.zoneId) {
        effectiveZoneIds.add(hitResolved.zoneId.toLowerCase());
      }
    }
    if (
      effectiveNames.has(zoneNameLower) ||
      effectiveNames.has(zoneIdLower) ||
      effectiveNames.has(resolvedNameLower) ||
      (resolvedZoneId !== null && effectiveZoneIds.has(resolvedZoneId))
    ) {
      return 'abuse';
    }
    if ((zone.category === 'tor_exit' || resolved.category === 'tor_exit') && report.flags.isTor) {
      return 'abuse';
    }
    if (isSpamhausZen && codes.includes('127.0.0.9') && report.flags.inSpamhausDrop) {
      return 'abuse';
    }
    return 'policy_notice';
  }

  return resolved.category === 'policy_info' ? 'policy_notice' : 'abuse';
}

export function summarizeLists(report: IpReport, en = false) {
  const zones = report.dnsblResults ?? [];
  const listedZones = zones.filter((z) => z.status === 'listed');
  const listed = listedZones.length;
  const policyNoticeCount = listedZones.filter(
    (z) => classifyListedDnsblZone(z, report) === 'policy_notice',
  ).length;
  const abuseListed = listedZones.filter(
    (z) => classifyListedDnsblZone(z, report) === 'abuse',
  ).length;
  const answered = zones.filter((z) => z.status === 'listed' || z.status === 'clean').length;
  const failed = zones.filter((z) => z.status === 'error' || z.status === 'refused').length;
  const f = report.flags;
  const isV6 = report.version === 6;
  const offlineAvailable = isOfflineDatasetsAvailable(report);
  const hasLiveZenDrop = zones.some((z) => {
    if (z.status !== 'listed') return false;
    const isZen =
      z.zoneId === 'spamhaus_zen' ||
      z.zoneId === 'zen.spamhaus.org' ||
      z.name.toLowerCase().includes('spamhaus');
    if (!isZen) return false;
    const codes = z.codes && z.codes.length > 0 ? z.codes : z.code ? [z.code] : [];
    return codes.includes('127.0.0.9');
  });
  const dropBreakdown = report.score?.breakdown?.find(
    (item) => item.id === 'spamhaus_drop',
  );
  const hasExplicitOfflineDropEvidence = Boolean(
    dropBreakdown?.source
      ?.split('+')
      .map((part) => part.trim())
      .includes('Spamhaus DROP'),
  );
  const spamhausDropStatus: OfflineListStatus =
    typeof f.inSpamhausDropOffline === 'boolean'
      ? f.inSpamhausDropOffline
        ? 'listed'
        : !offlineAvailable
          ? 'unavailable'
          : 'clean'
      : hasLiveZenDrop
        ? hasExplicitOfflineDropEvidence
          ? 'listed'
          : f.inSpamhausDrop === false && offlineAvailable
            ? 'clean'
            : 'unavailable'
        : f.inSpamhausDrop === true
          ? 'listed'
          : !offlineAvailable
            ? 'unavailable'
            : classifyOfflineBoolean(f.inSpamhausDrop);
  const offline: readonly OfflineListEntry[] = [
    {
      name: 'IPsum',
      status: isV6
        ? 'unsupported'
        : typeof f.ipsumHits === 'number' && f.ipsumHits > 0
          ? 'listed'
          : !offlineAvailable || typeof f.ipsumHits !== 'number'
            ? 'unavailable'
            : 'clean',
    },
    {
      name: 'Bitwire',
      status: isV6
        ? 'unsupported'
        : f.inBitwire === true
          ? 'listed'
          : !offlineAvailable
            ? 'unavailable'
            : classifyOfflineBoolean(f.inBitwire),
    },
    {
      name: 'Spamhaus DROP',
      status: spamhausDropStatus,
    },
    {
      name: 'Spamhaus ASN-DROP',
      status:
        f.inAsnDrop === true
          ? 'listed'
          : !offlineAvailable
            ? 'unavailable'
            : classifyOfflineBoolean(f.inAsnDrop),
    },
  ];
  const offlineHits = offline.filter((item) => item.status === 'listed').length;
  const offlineClean = offline.filter((item) => item.status === 'clean').length;
  const offlineUnsupported = offline.filter((item) => item.status === 'unsupported').length;
  const offlineUnavailable = offline.filter((item) => item.status === 'unavailable').length;
  const text = en
    ? `Live DNSBL replies: ${answered} (${listed} listed). Offline threat lists: ${offlineHits} listed.`
    : `实时 DNSBL 有效回复 ${answered} 项，命中 ${listed} 项。离线名单命中 ${offlineHits} 项。`;
  return {
    zones,
    listed,
    abuseListed,
    policyNoticeCount,
    answered,
    failed,
    offline,
    offlineAvailable,
    offlineHits,
    offlineClean,
    offlineUnsupported,
    offlineUnavailable,
    text,
  };
}

export function countryResult(report: IpReport) {
  const check = report.nativeCheck;
  if (!check.locatedCountry || !check.registeredCountry || check.status === 'unknown')
    return '暂时无法核对登记与定位';
  if (report.geo.discrepancyLevel === 'country') return '不同定位库的国家记录有分歧';
  return check.registeredCountry === check.locatedCountry
    ? '登记国与定位国一致'
    : '登记国与定位国不同';
}
