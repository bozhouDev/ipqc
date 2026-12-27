import { afterEach, expect, it, vi } from 'vitest';
import { trackFeature } from '../client';
import { featureFields, RETEST_ORIGINS } from '../feature-data';
import { isFirstHomeReceipt, observeHistorySave } from '../history-observation';
import { observeFeatureView } from '../feature-visibility';
import { cleanUmamiBody } from '../payload';
import { handleUmamiProxyRequest } from '../proxy-handler';
import { createScanObservation } from '../use-scan-observation';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import type { FullScanState } from '@/types/ipqc';
import { sanitizeCachedPropValue, sanitizeEventForCache } from '../../../../scripts/lib/ab/cache.mjs';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('only sends short feature enums through the first-party relay and honors withdrawal', async () => {
  const fields = { surface: 'drawer', state: 'unchanged', context: 'live' } as const;
  const data = { ...fields, note: 'private arbitrary text', id: 'local-only' };
  const relay = vi.fn(async (_path: string, _init: RequestInit) => new Response(null, { status: 204 }));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('window', {
    location: { pathname: '/compare', hostname: 'ipqc.cc', search: '?ip=203.0.113.1&t=private' },
    screen: { width: 390, height: 844 },
    localStorage: { getItem: () => null },
  });
  vi.stubGlobal('fetch', relay);
  trackFeature('comparison_view', data);
  expect(relay).not.toHaveBeenCalled();
  trackFeature('comparison_view', fields);
  expect(relay).toHaveBeenCalledTimes(1);
  const [url, init] = relay.mock.calls[0];
  const raw = JSON.parse(String(init.body));
  expect(url).toBe('/api/e');
  expect(raw).toMatchObject({ name: 'comparison_view', url: '/compare', data: fields });
  expect(init.body).not.toMatch(/private|203\.0|sessionId|experiment|local-only/);
  document.cookie = 'aoff=1';
  trackFeature('history_setting_change', { source: 'drawer', action: 'pause' });
  expect(relay).toHaveBeenCalledTimes(1);

  const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ cache: 'cache-token' }));
  const send = (data: unknown) => handleUmamiProxyRequest(
    new Request('https://local.invalid/api/e', { method: 'POST', body: JSON.stringify({ ...raw, data }) }),
    { base: 'https://local.invalid', website: 'fixture' }, upstream as unknown as typeof fetch,
  );
  for (const invalid of [null, data, { ...fields, state: 'arbitrary' }, { ...fields, ip: '203.0.113.1' }, { surface: 'drawer' }]) {
    expect((await send(invalid)).status).toBe(400);
  }
  expect(upstream).not.toHaveBeenCalled();
  await send(fields);
  expect(upstream).toHaveBeenCalledOnce();
  expect(JSON.parse(String(upstream.mock.calls[0][1].body)).payload.data).toEqual(fields);
});

function viewport() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false, querySelector: vi.fn((): Element | null => null) });
  const element = { isConnected: true, closest: () => null } as unknown as Element;
  let report: (entries: Partial<IntersectionObserverEntry>[]) => void;
  const disconnect = vi.fn();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report) { report = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const onVisible = vi.fn();
  const cleanup = observeFeatureView(element, onVisible);
  return { doc, onVisible, cleanup, disconnect, ratio: (value: number) =>
    report([{ isIntersecting: value > 0, intersectionRatio: value }]) };
}

it('requires a full continuous second with half the measured element in the foreground', () => {
  const v = viewport();
  v.ratio(0.49);
  vi.advanceTimersByTime(1200);
  v.ratio(0.7);
  vi.advanceTimersByTime(850);
  v.ratio(0.1);
  v.ratio(0.5);
  vi.advanceTimersByTime(500);
  v.doc.hidden = true;
  v.doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(1100);
  v.doc.hidden = false;
  v.doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(999);
  expect(v.onVisible).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  v.ratio(1);
  vi.advanceTimersByTime(2000);
  expect(v.onVisible).toHaveBeenCalledOnce();
  expect(v.disconnect).toHaveBeenCalledOnce();
});

it('does not count a covered or detached element, even if a callback arrives after unmount', () => {
  const v = viewport();
  v.doc.querySelector.mockReturnValue({ contains: () => false } as unknown as Element);
  v.ratio(1);
  vi.advanceTimersByTime(1200);
  v.doc.querySelector.mockReturnValue(null);
  v.doc.dispatchEvent(new Event('focusin'));
  vi.advanceTimersByTime(800);
  v.cleanup!();
  v.ratio(1);
  vi.advanceTimersByTime(1400);
  expect(v.onVisible).not.toHaveBeenCalled();
});

it.each(RETEST_ORIGINS)('ties %s to just the next live self scan and preserves the cached enum', (from) => {
  const send = vi.fn();
  const tracker = createScanObservation('home', send);
  const s = makeSplitState(makeReport());
  const state = (n: number) => ({ ...s, startedAt: new Date(n).toISOString() });
  tracker.observe(state(1), false);
  tracker.markRetest(from);
  tracker.observe(state(2), false);
  tracker.observe(state(2), false);
  tracker.observe(state(3), false);
  tracker.markRetest(from);
  tracker.observe(state(4), true);
  tracker.observe(state(5), false);
  tracker.markRetest(from);
  tracker.observe({ ...state(6), mode: 'lookup' }, false);
  tracker.observe(state(7), false);
  expect(send.mock.calls.filter(([, d]) => d.retest_from).map(([name, d]) => [name, d.retest_from]))
    .toEqual([['scan_start', from], ['scan_result', from]]);
  expect(sanitizeCachedPropValue(from, 'retest_from')).toBe(from);
  expect(sanitizeCachedPropValue('arbitrary', 'retest_from')).toBe('[redacted]');
  expect(cleanUmamiBody({ name: 'scan_result', data: { retest_from: 'arbitrary' } }, 'site')?.payload.data).toBeUndefined();
});

it('freezes the first-home baseline at live completion, excluding invite landings and background tabs', () => {
  const sample = (): FullScanState => ({
    ...makeSplitState(makeReport()),
    localRecord: { status: 'saved', id: 'only-local', first: true } as const,
  });
  const location = { pathname: '/', hash: '', search: '' };
  const doc = { visibilityState: 'visible' };
  vi.stubGlobal('window', { location });
  vi.stubGlobal('document', doc);
  const first = sample();
  observeHistorySave(first);
  expect(isFirstHomeReceipt(first.localRecord)).toBe(true);
  for (const item of ['invite', 'hidden', 'compare', 'no_score', 'existing']) {
    const next = sample();
    location.pathname = item === 'compare' ? '/compare' : '/';
    location.hash = item === 'invite' ? '#self-check' : '';
    doc.visibilityState = item === 'hidden' ? 'hidden' : 'visible';
    if (item === 'no_score') next.ipReport!.score.insufficientEvidence = true;
    if (item === 'existing') next.localRecord = { status: 'saved', id: 'only-local' };
    observeHistorySave(next);
    expect(isFirstHomeReceipt(next.localRecord)).toBe(false);
  }
});

it('every short feature enum survives the real report cache, arbitrary values do not', () => {
  for (const [name, fields] of Object.entries(featureFields)) {
    for (const [key, values] of Object.entries(fields)) {
      for (const value of values) {
        const cached = sanitizeEventForCache({ eventName: name, props: { [key]: value, raw_report: 'private' },
          urlPath: '/', sessionKey: 'local-test' }, 'test-only', 'site', 'test');
        expect(cached.props).toEqual({ [key]: value });
      }
      expect(sanitizeCachedPropValue('arbitrary', key)).toBe('[redacted]');
    }
  }
});
