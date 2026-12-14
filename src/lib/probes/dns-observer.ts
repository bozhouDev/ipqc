import type { DnsResolverInfo } from '@/types/ipqc';
import { fetchWithTimeout, isPublicIp } from './utils';

export interface ObserveDnsDetailedResult {
  resolvers: DnsResolverInfo[];
  probeRan: boolean;
  /** 无 A/AAAA 记录的 *.d.ipqc.cc 测试域名竟 resolve 收到 HTTP 响应（DNS 劫持或可信根证书代理代答） */
  unexpectedHttpResponse: boolean;
}

async function runObserveDns(
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
  detectUnexpectedHttp: boolean,
): Promise<ObserveDnsDetailedResult> {
  const pending = new AbortController();
  const abort = () => pending.abort();
  if (signal?.aborted) {
    return { resolvers: [], probeRan: false, unexpectedHttpResponse: false };
  }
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
    ) {
      return { resolvers: [], probeRan: false, unexpectedHttpResponse: false };
    }
    let unexpectedHttpResponse = false;
    for (let i = 0; i < 4; i++) {
      // Only send a hash-derived label. The private result ticket never appears in a URL.
      // Detailed mode uses mode:'no-cors' + redirect:'manual' so hijacked 200/3xx replies resolve instead of failing CORS.
      const probePromise = fetchWithTimeout(
        'https://' + i + '-' + result.label + '.d.ipqc.cc/',
        {
          method: 'HEAD',
          mode: detectUnexpectedHttp ? 'no-cors' : 'cors',
          redirect: detectUnexpectedHttp ? 'manual' : 'error',
          referrerPolicy: 'no-referrer',
          credentials: 'omit',
          signal: pending.signal,
          timeoutMs: 2600,
        },
        fetcher,
      );
      if (detectUnexpectedHttp) {
        void probePromise
          .then((res) => {
            if (!pending.signal.aborted && res?.response) {
              unexpectedHttpResponse = true;
            }
          })
          .catch(() => {});
      } else {
        void probePromise.catch(() => {});
      }
    }
    const reply = await exchange(result.token);
    if (detectUnexpectedHttp) {
      // 让已落定的微任务记录 unexpectedHttpResponse，不引入额外网络等待
      await Promise.resolve();
    }
    const resolvers =
      Array.isArray(reply?.resolvers) && reply.resolvers.length <= 24
        ? reply.resolvers.filter(
            (r: DnsResolverInfo) =>
              typeof r?.ip === 'string' && isPublicIp(r.ip) && r.source === 'IPQC DNS',
          )
        : [];
    return {
      resolvers,
      probeRan: true,
      unexpectedHttpResponse,
    };
  } catch {
    return { resolvers: [], probeRan: false, unexpectedHttpResponse: false };
  } finally {
    abort();
    signal?.removeEventListener('abort', abort);
  }
}

/** A unique label is a DNS-only observation. NODATA is intentional: no HTTP request reaches the probe host. */
export async function observeDns(
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<DnsResolverInfo[]> {
  const result = await runObserveDns(fetcher, signal, false);
  return result.resolvers;
}

/** 带异常代答观测元数据的权威 DNS 探测（0 新增请求，复用 0..3-<label>.d.ipqc.cc）。 */
export async function observeDnsDetailed(
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<ObserveDnsDetailedResult> {
  return runObserveDns(fetcher, signal, true);
}
