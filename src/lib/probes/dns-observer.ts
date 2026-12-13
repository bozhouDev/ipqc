import type { DnsResolverInfo } from '@/types/ipqc';
import { fetchWithTimeout, isPublicIp } from './utils';

/** A unique label is a DNS-only observation. NODATA is intentional: no HTTP request reaches the probe host. */
export async function observeDns(
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<DnsResolverInfo[]> {
  const pending = new AbortController();
  const abort = () => pending.abort();
  if (signal?.aborted) return [];
  signal?.addEventListener('abort', abort, { once: true });
  const exchange = async (token?: string) => {
    const { response } = await fetchWithTimeout(
      '/api/dns-observe',
      {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: token
          ? { 'X-IPQC-DNS': 'result', 'X-Probe-Token': token }
          : { 'X-IPQC-DNS': 'start' },
        signal: pending.signal,
        timeoutMs: token ? 3400 : 1900,
      },
      fetcher,
    );
    if (!response.ok) return null;
    return response.json();
  };
  try {
    const result = await exchange();
    if (
      typeof result?.token !== 'string' ||
      !/^[a-f0-9]{48}$/.test(result.token) ||
      typeof result.label !== 'string' ||
      !/^[a-f0-9]{32}$/.test(result.label) ||
      pending.signal.aborted
    )
      return [];
    for (let i = 0; i < 4; i++) {
      // Only send a hash-derived label. The private result ticket never appears in a URL.
      void fetchWithTimeout(
        'https://' + i + '-' + result.label + '.d.ipqc.cc/',
        {
          method: 'HEAD',
          mode: 'cors',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          credentials: 'omit',
          signal: pending.signal,
          timeoutMs: 2600,
        },
        fetcher,
      ).catch(() => {});
    }
    const reply = await exchange(result.token);
    if (!Array.isArray(reply?.resolvers) || reply.resolvers.length > 24) return [];
    return reply.resolvers.filter(
      (r: DnsResolverInfo) =>
        typeof r?.ip === 'string' && isPublicIp(r.ip) && r.source === 'IPQC DNS',
    );
  } catch {
    return [];
  } finally {
    abort();
    signal?.removeEventListener('abort', abort);
  }
}
