import { describe, expect, it, vi } from 'vitest';
import { observeDns, observeDnsDetailed } from '../dns-observer';
import { evaluateDnsResolvers, runDnsLeakProbe } from '../dns';

const token = 'd'.repeat(48);
const label = 'a'.repeat(32);
const own = { ip: '8.8.8.8', isp: 'Google', country: 'US', source: 'IPQC DNS' };

describe('authoritative DNS observation', () => {
  it('uses only issued labels for DNS and keeps one-time read credentials off the wire to probe hosts', async () => {
    const sent: { url: string; init?: RequestInit }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), init });
      if (String(url).includes('.d.ipqc.cc')) throw new TypeError('NODATA');
      if (new Headers(init?.headers).get('x-ipqc-dns') === 'start')
        return Response.json({ token, label });
      return Response.json({ resolvers: [own, { ...own, ip: '127.0.0.1' }] });
    };
    const data = await observeDns(fetcher);
    expect(data).toEqual([own]);
    const probes = sent.slice(1, -1);
    expect(probes).toHaveLength(4);
    for (const [i, p] of probes.entries()) {
      expect(p.url).toBe('https://' + i + '-' + label + '.d.ipqc.cc/');
      expect(p.init).toMatchObject({
        method: 'HEAD',
        mode: 'cors',
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      expect(JSON.stringify(p)).not.toContain(token);
    }
    expect(new Headers(sent.at(-1)?.init?.headers).get('x-probe-token')).toBe(token);
  });
  it('rejects invalid labels and aborts without issuing more probes', async () => {
    const fetcher = vi.fn(async () => Response.json({ label: 'remote.invalid/', token }));
    expect(await observeDns(fetcher)).toEqual([]);
    expect(await observeDns(fetcher, AbortSignal.abort())).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('merges duplicate observations with attribution and falls back if the observer is unavailable', async () => {
    for (const active of [true, false]) {
      const result = await runDnsLeakProbe({
        useObserver: true,
        exitCountry: 'US',
        counts: { browserleaksV4: 1, browserleaksV6: 0, fastly: 0, surfsharkFallback: 0 },
        fetchImpl: async (raw, init) => {
          const url = String(raw);
          if (url.includes('browserleaks.net'))
            return Response.json({ '8.8.8.8': ['US', 'USA', 'Google'] });
          if (!active || url.includes('.d.ipqc.cc')) throw new Error('unavailable');
          return Response.json(
            new Headers(init?.headers).get('x-ipqc-dns') === 'start'
              ? { label, token }
              : { resolvers: [own] },
          );
        },
      });
      expect(result.data?.resolvers).toHaveLength(1);
      expect(result.data?.resolvers[0].source).toContain('browserleaks.net');
      expect(result.data?.resolvers[0].source.includes('IPQC DNS')).toBe(active);
      expect(result.data?.beta).toBe(!active);
    }
  });
  it('does not infer a country match from absent location data', () => {
    expect(evaluateDnsResolvers([own]).hasLeak).toBeNull();
    expect(
      evaluateDnsResolvers([{ ...own, country: null }], { exitCountry: 'US' }).hasLeak,
    ).toBeNull();
  });

  it('observeDnsDetailed reports probeRan and flags unexpected HTTP responses on *.d.ipqc.cc with mode no-cors + redirect manual', async () => {
    const probeInits: Array<RequestInit | undefined> = [];
    const normalFetcher: typeof fetch = async (url, init) => {
      if (String(url).includes('.d.ipqc.cc')) {
        probeInits.push(init);
        throw new TypeError('NODATA');
      }
      if (new Headers(init?.headers).get('x-ipqc-dns') === 'start') {
        return Response.json({ token, label });
      }
      return Response.json({ resolvers: [own] });
    };
    const normal = await observeDnsDetailed(normalFetcher);
    expect(normal).toEqual({
      resolvers: [own],
      probeRan: true,
      unexpectedHttpResponse: false,
    });
    expect(probeInits).toHaveLength(4);
    expect(probeInits[0]).toMatchObject({ mode: 'no-cors', redirect: 'manual' });

    const hijackedFetcher: typeof fetch = async (url, init) => {
      if (String(url).includes('.d.ipqc.cc')) {
        return new Response('', { status: 200 });
      }
      if (new Headers(init?.headers).get('x-ipqc-dns') === 'start') {
        return Response.json({ token, label });
      }
      return Response.json({ resolvers: [own] });
    };
    const hijacked = await observeDnsDetailed(hijackedFetcher);
    expect(hijacked.probeRan).toBe(true);
    expect(hijacked.unexpectedHttpResponse).toBe(true);

    const unavailableFetcher: typeof fetch = async () => new Response('', { status: 503 });
    expect(await observeDnsDetailed(unavailableFetcher)).toEqual({
      resolvers: [],
      probeRan: false,
      unexpectedHttpResponse: false,
    });
  });
});
