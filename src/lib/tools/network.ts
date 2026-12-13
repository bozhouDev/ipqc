import { parseIp } from '@/lib/datasets/ip-utils';
import { reevaluateWebRtcProbe, runWebRtcProbe } from '@/lib/probes/webrtc';
import { runDnsLeakProbe } from '@/lib/probes/dns';
import { runEgressProbe } from '@/lib/probes/egress';
import { fetchWithTimeout, isPublicIp } from '@/lib/probes/utils';
import type { DnsLeakReport, EgressReport, IpReport, WebRtcReport } from '@/types/ipqc';
import { currentAddress } from './address';
import type { ToolId } from './catalog';

export interface NetworkResult {
  address: string | null;
  country?: string | null;
  egress?: EgressReport;
  rtc?: WebRtcReport;
  dns?: DnsLeakReport;
}

export async function networkReport(
  id: ToolId,
  signal: AbortSignal,
  progress: (result: NetworkResult) => void,
): Promise<NetworkResult> {
  const who = await currentAddress(signal);
  signal.throwIfAborted();
  const result: NetworkResult = { address: who?.ip ?? null, country: who?.country };
  const update = (part: Partial<NetworkResult>) => {
    if (!signal.aborted) progress({ ...result, ...part });
  };
  update({});
  const withDns = id === 'dns-leak-test' || id === 'en/ip-leak-test';
  const withRtc = id === 'webrtc-leak-test' || id === 'en/ip-leak-test';
  async function dnsCheck() {
    if (!withDns) return;
    if (!result.country && who?.ip) {
      try {
        const { response } = await fetchWithTimeout(
          '/api/ip/' + encodeURIComponent(who.ip) + '?offline=1',
          { signal, timeoutMs: 2500 },
        );
        if (response.ok)
          result.country = ((await response.json()) as IpReport).geo.primary.countryCode;
      } catch {
        /* Resolver observations still work without geolocation. */
      }
    }
    signal.throwIfAborted();
    result.dns = (await runDnsLeakProbe({ signal, exitCountry: result.country })).data ?? undefined;
    update({});
  }
  const [, stack, rtc] = await Promise.all([
    dnsCheck(),
    id === 'dns-leak-test'
      ? null
      : runEgressProbe({
          egressProfile: 'home',
          stackOnly: id !== 'ip-outbound-test',
          signal,
          selfIp: who?.source === 'site' ? who.ip : null,
          selfCountry: who?.country,
          onProgress: (p) => update({ egress: p.data ?? undefined }),
        }).then((bundle) => {
          result.egress = bundle.probe.data ?? undefined;
          update({});
          return result.egress;
        }),
    withRtc ? runWebRtcProbe() : null,
  ]);
  signal.throwIfAborted();
  if (rtc) {
    const httpExitIps = [
      who?.ip,
      ...(stack?.endpoints ?? [])
        .filter((e) => e.category !== 'china' && e.reachable && e.echoesIp !== false)
        .map((e) => e.ip),
    ].filter((ip): ip is string => !!ip && isPublicIp(ip));
    result.rtc =
      reevaluateWebRtcProbe(rtc, {
        httpExitIps: [...new Set(httpExitIps)],
        primaryCountry: result.country,
        chinaIp: stack?.chinaIp,
      }).data ?? undefined;
  }
  return result;
}

// Only compare public echoes within their own address family. Connectivity-only
// requests and the absence of a second reference cannot count as a match.
export function groupExits(egress: EgressReport, splitExpected: boolean) {
  const groups = new Map<string, Set<string>>();
  const addresses = new Set<string>();
  const echo = egress.endpoints.filter(
    (e) => e.reachable && e.echoesIp !== false && e.ip && isPublicIp(e.ip),
  );
  for (const e of echo) {
    const ip = parseIp(e.ip!);
    if (!ip) continue;
    const key = (splitExpected && e.category === 'china' ? 'cn' : 'all') + ip.version;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key)!.add(ip.normalized);
    addresses.add(ip.normalized);
  }
  const different = [...groups.values()].some((ips) => ips.size > 1);
  return {
    count: addresses.size,
    measured: echo.length,
    different,
    comparable: echo.length > groups.size,
    hasDomestic: echo.some((e) => e.category === 'china'),
  };
}
