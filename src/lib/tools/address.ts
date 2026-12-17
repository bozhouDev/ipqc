import { parseIp } from '@/lib/datasets/ip-utils';
import { resolveFastPublicIpv4 } from '@/lib/probes/egress';
import { fetchWithTimeout, isPublicIp } from '@/lib/probes/utils';
import { evaluateFourGates } from '@/lib/residential/rules';
import type { IpReport, RegistryLookupResult, WhoamiResponse } from '@/types/ipqc';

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

export function summarizeLists(report: IpReport, en = false) {
  const zones = report.dnsblResults ?? [];
  const listed = zones.filter((z) => z.status === 'listed').length;
  const answered = zones.filter((z) => z.status === 'listed' || z.status === 'clean').length;
  const failed = zones.filter((z) => z.status === 'error' || z.status === 'refused').length;
  const f = report.flags;
  const offline = [
    ['IPsum', f.ipsumHits > 0],
    ['Bitwire', f.inBitwire],
    ['Spamhaus DROP', f.inSpamhausDrop],
    ['Spamhaus ASN-DROP', f.inAsnDrop],
  ] as const;
  const offlineHits = offline.filter(([, v]) => v).length;
  const text = en
    ? `Live DNSBL replies: ${answered} (${listed} listed). Offline threat lists: ${offlineHits} listed.`
    : `实时 DNSBL 有效回复 ${answered} 项，命中 ${listed} 项。离线名单命中 ${offlineHits} 项。`;
  return { zones, listed, answered, failed, offline, offlineHits, text };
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
