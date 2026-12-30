import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EgressTiming } from '@/lib/probes/egress';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { beginHomeEgressTiming, probeBucket } from '../home-egress-timing';
import { createScanObservation } from '../use-scan-observation';
import { handleUmamiProxyRequest } from '../proxy-handler';
import { cleanUmamiBody } from '../payload';
import { sanitizeEventForCache } from '../../../../scripts/lib/ab/cache.mjs';

function phone() {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', cookie: '' });
  const win = {
    innerWidth: 390, screen: { width: 390, height: 844 },
    location: { hostname: 'ipqc.cc', pathname: '/', search: '?ip=203.0.113.24&t=secret' },
    localStorage: { getItem: () => null },
  };
  const relay = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('fetch', relay);
  return { win, doc, relay };
}

const timing: EgressTiming = {
  pooled: true,
  sample: { id: 'ipv4', queueMs: 0, elapsedMs: 4500, timeouts: 1, reachable: true },
  last: { id: 'paypal', queueMs: 4000, elapsedMs: 4500, timeouts: 1, reachable: false },
  gapMs: 3500,
};
const summary = { totalMs: 8500, reportMs: 1200, lastUnit: 'egress' as const };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('mobile home egress measurements', () => {
  it('has unambiguous half-open duration bands and rejects invalid clocks', () => {
    expect([0, 249.9, 250, 500, 1000, 2000, 3000, 4000, 5000, 8000, 12000].map(probeBucket))
      .toEqual(['<250ms', '<250ms', '250-500ms', '500ms-1s', '1-2s', '2-3s', '3-4s', '4-5s', '5-8s', '8-12s', '12s+']);
    for (const n of [-1, NaN, Infinity]) expect(probeBucket(n)).toBeUndefined();
  });

  it('relays exactly one validated event and preserves the 12 closed fields through the report cache', async () => {
    const { relay } = phone();
    const finish = beginHomeEgressTiming(new AbortController().signal)!;
    finish(timing, summary);
    finish(timing, summary);
    expect(relay).toHaveBeenCalledTimes(1);
    const [path, init] = relay.mock.calls[0];
    expect(path).toBe('/api/e');
    expect(init.body).not.toMatch(/secret|203\.0|https?:|timestamp|startedAt|experiment|sessionId|elapsedMs|query|4500/);
    const raw = JSON.parse(String(init.body));
    expect(raw).toMatchObject({ name: 'home_egress_timing', url: '/' });
    expect(cleanUmamiBody({ ...raw, url: '/compare' }, 'site')).toBeNull();
    expect(cleanUmamiBody({ ...raw, url: '/?ip=203.0.113.5' }, 'site')).toBeNull();
    expect(raw.data).toEqual({
      queue_mode: 'pooled', scan_tail: 'egress', scan_bucket: '8-12s',
      probe_id: 'ipv4', probe_wait: '<250ms', probe_run: '4-5s', probe_end: 'ok_t1',
      tail_id: 'paypal', tail_wait: '4-5s', tail_run: '4-5s', tail_end: 'missing_t1', tail_gap: '3-4s',
    });
    const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ cache: 'test' }));
    const send = (data: unknown) => handleUmamiProxyRequest(
      new Request('https://local.invalid/api/e', { method: 'POST', body: JSON.stringify({ ...raw, data }) }),
      { base: 'https://local.invalid', website: 'fixture' }, upstream as typeof fetch,
    );
    for (const tamper of [
      { probe_id: 'chatgpt' }, { probe_wait: 245 }, { tail_id: '203.0.113.8' }, { tail_run: 'secret' },
      { probe_end: 'ok_t99' }, { url: 'https://example.org' }, { tail_gap: undefined },
    ]) expect((await send({ ...raw.data, ...tamper })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    expect((await send(raw.data)).status).toBe(200);
    const saved = JSON.parse(String(upstream.mock.calls[0][1].body)).payload;
    expect(saved.data).toEqual(raw.data);
    const cached = sanitizeEventForCache({ eventName: saved.name, props: saved.data,
      urlPath: '/', sessionKey: 'local-test' }, 'test-only', 'site', 'test');
    expect(cached.props).toEqual(raw.data);
  });

  it('requires foreground consent at both ends, the correct route, and a complete measurement', () => {
    const { doc, win, relay } = phone();
    const begin = () => beginHomeEgressTiming(new AbortController().signal);
    for (const pathname of ['/compare', '/browser-fingerprint-test', '/en', '/claude']) {
      win.location.pathname = pathname;
      expect(begin()).toBeUndefined();
    }
    win.location.pathname = '/';
    win.innerWidth = 768;
    expect(begin()).toBeUndefined();
    win.innerWidth = 767;
    doc.visibilityState = 'hidden';
    expect(begin()).toBeUndefined();
    doc.visibilityState = 'visible';
    const interrupted = begin()!;
    doc.dispatchEvent(new Event('visibilitychange'));
    interrupted(timing, summary);
    const withdrawn = begin()!;
    doc.cookie = 'aoff=1';
    expect(begin()).toBeUndefined();
    withdrawn(timing, summary);
    doc.cookie = '';
    const ctl = new AbortController();
    const stopped = beginHomeEgressTiming(ctl.signal)!;
    ctl.abort();
    stopped(timing, summary);
    begin()!(undefined, summary);
    begin()!(timing, null);
    begin()!({ ...timing, gapMs: NaN }, summary);
    begin()!({ ...timing, sample: { ...timing.sample, id: 'arbitrary' } }, summary);
    const moved = begin()!;
    win.location.pathname = '/tools';
    moved(timing, summary);
    expect(relay).not.toHaveBeenCalled();
    win.location.pathname = '/';
    begin()!({ ...timing, pooled: false }, { ...summary, lastUnit: 'dns' });
    expect(JSON.parse(String(relay.mock.calls[0][1].body)).data)
      .toMatchObject({ queue_mode: 'conservative', scan_tail: 'other' });
  });

  it('separates elapsed time since first report for completed and interrupted live self scans', () => {
    phone();
    vi.useFakeTimers();
    vi.setSystemTime(10000);
    const send = vi.fn();
    const observer = createScanObservation('home', send);
    const state = makeSplitState(makeReport());
    const at = (ms: number) => ({ ...state, startedAt: new Date(ms).toISOString() });
    observer.observe({ ...at(1), scanTiming: summary }, false);
    observer.observe({ ...at(2), phase: 'probing' }, false);
    vi.advanceTimersByTime(1000);
    observer.observe({ ...at(2), phase: 'probing' }, false);
    vi.advanceTimersByTime(1200);
    observer.finish('pagehide');
    observer.finish('navigation');
    observer.observe({ ...at(3), ipReport: null, phase: 'probing' }, false);
    observer.markRetest('toolbar');
    observer.observe(at(4), true);
    observer.observe({ ...at(5), mode: 'lookup' }, false);
    const results = send.mock.calls.filter(([name]) => name === 'scan_result').map(([, data]) => data);
    expect(results.map(row => [row.result, row.after_report_bucket])).toEqual([
      ['complete', '5-8s'], ['pagehide', '2-3s'], ['retest', undefined], ['display', undefined], ['complete', undefined],
    ]);
    expect(cleanUmamiBody({ name: 'scan_result', data: { after_report_bucket: 'secret' } }, 'site')?.payload.data).toBeUndefined();
    expect(sanitizeEventForCache({ eventName: 'scan_result', props: results[0], urlPath: '/',
      sessionKey: 'local-test' }, 'test-only', 'site', 'test').props)
      .toMatchObject({ last_unit: 'egress', after_report_bucket: '5-8s' });
  });
});
