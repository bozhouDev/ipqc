import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runEgressProbe, type EgressProbeOptions } from '../egress';

const v4 = ['ipv4.icanhazip.com', 'api4.ipify.org', 'ipv4.seeip.org'];
const domestic = ['myip.ipip.net', 'www.qualcomm.cn', 'necaptcha.nosdn.127.net', 'perfops.byte-test.com'];

function reply(url: URL): Response {
  const host = url.hostname;
  if (host === v4[0]) return new Response('203.0.113.16');
  if (host === v4[1]) return Response.json({ ip: '203.0.113.17' });
  if (host === v4[2]) return Response.json({ ip: '203.0.113.18' });
  if (host === 'ipv6.icanhazip.com') return new Response('2001:db8::1');
  if (host === 'api6.ipify.org') return Response.json({ ip: '2001:db8::2' });
  if (host === 'myip.ipip.net') return Response.json({ data: { ip: '198.51.100.7' } });
  if (host === 'my.ip.cn') return new Response('198.51.100.8');
  if (host.endsWith('.ip138.com')) return new Response('198.51.100.9');
  if (host === 'www.cloudflare-cn.com') return new Response('ip=2408:8000::1\nloc=CN');
  if (host === 'api64.ipify.org' || host === 'get.geojs.io') return Response.json({ ip: '203.0.113.16' });
  if (url.pathname.endsWith('/trace')) {
    return new Response(host === 'gitlab.com' ? 'ip=203.0.113.50\nloc=JP' : 'ip=203.0.113.16\nloc=US');
  }
  return new Response('');
}

// All requests stay local. Slow fixtures wait for the real per-source AbortSignal.
function network(delays: Record<string, number> = {}, fallbackMs = 100, respond = reply) {
  const started = Date.now();
  const starts = new Map<string, number>();
  let pending = 0;
  let peak = 0;
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    const host = url.hostname;
    starts.set(host, Date.now() - started);
    peak = Math.max(peak, ++pending);
    return new Promise<Response>((resolve, reject) => {
      const handle = setTimeout(() => {
        init?.signal?.removeEventListener('abort', abort);
        pending--;
        resolve(respond(url));
      }, delays[host] ?? fallbackMs);
      function abort() {
        clearTimeout(handle);
        pending--;
        reject(new DOMException('Cancelled', 'AbortError'));
      }
      if (init?.signal?.aborted) abort();
      else init?.signal?.addEventListener('abort', abort, { once: true });
    });
  };
  return { starts, fetchImpl, pending: () => pending, peak: () => peak };
}

async function measure(net: ReturnType<typeof network>, options: EgressProbeOptions = {}) {
  const start = Date.now();
  const result = runEgressProbe({ egressProfile: 'home', fetchImpl: net.fetchImpl, ...options })
    .then((bundle) => ({ bundle, elapsed: Date.now() - start }));
  await vi.runAllTimersAsync();
  return result;
}

describe('mobile full home egress scheduling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { innerWidth: 390, navigator: {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shortens the queue without dropping, reordering or changing evidence', async () => {
    const control = network({}, 750);
    const mobile = network({}, 750);
    const old = await measure(control, { concurrency: 6 });
    const next = await measure(mobile);
    expect(next.elapsed).toBeLessThan(old.elapsed * 0.8);
    expect(mobile.peak()).toBeLessThanOrEqual(control.peak());
    expect([...mobile.starts.keys()].sort()).toEqual([...control.starts.keys()].sort());
    expect(next.bundle.probe.data).toEqual(old.bundle.probe.data);
    expect(next.bundle.probe.status).toBe(old.bundle.probe.status);
    expect(next.bundle.probe.conclusion).toBe(old.bundle.probe.conclusion);
    expect(next.bundle.probe.data?.splitRoutingDetected).toBe(true);
    expect(next.bundle.traces).toEqual(old.bundle.traces);
  });

  it('overlaps two stalled IPv4 sources and still validates the last fallback', async () => {
    const mobile = network({ [v4[0]]: 20000, [v4[1]]: 20000 });
    const { elapsed, bundle } = await measure(mobile);
    expect(elapsed).toBeLessThan(7000);
    expect(bundle.probe.data?.endpoints.find((ep) => ep.id === 'ipv4')).toMatchObject({
      ip: '203.0.113.18', source: v4[2], status: 'ok',
    });
  });

  it('keeps the original primary even when a valid conflicting backup finishes first', async () => {
    const mobile = network({ [v4[0]]: 4400 });
    const { elapsed, bundle } = await measure(mobile);
    expect(mobile.starts.get(v4[1])).toBeLessThan(4100);
    expect(mobile.starts.has(v4[2])).toBe(false);
    expect(elapsed).toBeGreaterThanOrEqual(4400);
    expect(bundle.probe.data?.ipv4).toBe('203.0.113.16');
  });

  it('waits for a last slow trace that is the only evidence of split routing', async () => {
    const { bundle } = await measure(network({ 'gitlab.com': 4450 }));
    expect(bundle.probe.data?.endpoints.find((e) => e.id === 'gitlab')).toMatchObject({
      reachable: true, ip: '203.0.113.50', country: 'JP',
    });
    expect(bundle.probe.data?.splitRoutingDetected).toBe(true);
  });

  it('preserves domestic source order, including a slow valid first fallback', async () => {
    const mobile = network({
      ...Object.fromEntries(domestic.map((host) => [host, 20000])),
      'my.ip.cn': 4200,
    });
    const { elapsed, bundle } = await measure(mobile);
    expect(elapsed).toBeLessThan(7000);
    expect(bundle.probe.data?.chinaIp).toBe('198.51.100.8');
    expect(bundle.domesticDirectIpv6).toBe('2408:8000::1');
  });

  it('accepts a late complete body while bytes are still arriving, even after a backup replies', async () => {
    const mobile = network({}, 100, (url) => {
      if (url.hostname !== v4[0]) return reply(url);
      return new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          setTimeout(() => controller.enqueue(encoder.encode('203.0.113.1')), 3500);
          setTimeout(() => {
            controller.enqueue(encoder.encode('6\n'));
            controller.close();
          }, 6800);
        },
      }));
    });
    const { bundle, elapsed } = await measure(mobile);
    expect(elapsed).toBeGreaterThanOrEqual(6900);
    expect(bundle.probe.data?.ipv4).toBe('203.0.113.16');
  });

  it('rejects a stalled body, even when the partial text already contains a valid IP', async () => {
    const cancelled = vi.fn();
    const mobile = network({}, 100, (url) => {
      if (url.hostname !== 'gitlab.com') return reply(url);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('ip=203.0.113.50\n'));
        },
        cancel: cancelled,
      }));
    });
    const { bundle } = await measure(mobile);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(bundle.probe.data?.endpoints.find((e) => e.id === 'gitlab')).toMatchObject({
      ip: null, status: 'unknown', reachable: false,
    });
    expect(bundle.probe.data?.uniqueIps).not.toContain('203.0.113.50');
  });

  it('rejects invalid primary and HTTP error payloads before immediately trying the last source', async () => {
    const mobile = network({}, 100, (url) => {
      if (url.hostname === v4[0]) return new Response('not an address');
      if (url.hostname === v4[1]) return new Response('203.0.113.12', { status: 503 });
      return reply(url);
    });
    const { bundle } = await measure(mobile);
    expect(mobile.starts.get(v4[2])).toBeLessThan(1500);
    expect(bundle.probe.data?.ipv4).toBe('203.0.113.18');
  });

  it('does not promote missing evidence to a clean result when every source times out', async () => {
    const mobile = network({}, 20000);
    const { bundle } = await measure(mobile);
    expect(mobile.peak()).toBeLessThanOrEqual(10);
    expect(bundle.probe.status).not.toBe('ok');
    expect(bundle.probe.data?.comparableIpv4Count).toBe(0);
    expect(bundle.probe.data?.comparableIpv6Count).toBe(0);
    expect(bundle.probe.data?.endpoints.every((e) => !e.reachable && !e.ip)).toBe(true);
  });

  it.each([
    { innerWidth: 768, connection: {} },
    { innerWidth: 390, connection: { saveData: true } },
    { innerWidth: 390, connection: { effectiveType: '2g' } },
    { innerWidth: 390, connection: { effectiveType: 'slow-2g' } },
  ])('keeps the conservative request policy for %o', async ({ innerWidth, connection }) => {
    vi.stubGlobal('window', { innerWidth, navigator: { connection } });
    const net = network({ [v4[0]]: 4200 });
    await measure(net);
    expect(net.starts.has(v4[1])).toBe(false);
    expect(net.starts.has(v4[2])).toBe(false);
  });

  it.each([{ stackOnly: true }, { egressProfile: 'ai' as const }, { concurrency: 2 }])(
    'does not enable speculative probes for %o',
    async (options) => {
      const net = network({ [v4[0]]: 4200 });
      await measure(net, options);
      expect(net.starts.has(v4[1])).toBe(false);
      expect(net.starts.has(v4[2])).toBe(false);
    },
  );

  it('cancels an unneeded backup that has already received headers', async () => {
    const cancelled = vi.fn();
    const net = network({ [v4[0]]: 2900 }, 100, (url) => {
      if (url.hostname !== v4[1]) return reply(url);
      return new Response(new ReadableStream({ cancel: cancelled }));
    });
    const { bundle } = await measure(net);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(net.starts.has(v4[2])).toBe(false);
    expect(bundle.probe.data?.ipv4).toBe('203.0.113.16');
  });

  it.each([300, 2000, 3500])('cancels active and queued probes on a rescan at %i ms', async (at) => {
    const net = network({}, 15000);
    const controller = new AbortController();
    const onProgress = vi.fn();
    const done = runEgressProbe({
      egressProfile: 'home',
      fetchImpl: net.fetchImpl,
      signal: controller.signal,
      onProgress,
    });
    await vi.advanceTimersByTimeAsync(at);
    const requests = net.starts.size;
    controller.abort();
    await done;
    expect(net.pending()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(20000);
    expect(net.starts.size).toBe(requests);
    expect(onProgress).not.toHaveBeenCalled();
  });
});
