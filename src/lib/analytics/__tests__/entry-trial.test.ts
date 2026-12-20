import { afterEach, expect, it, vi } from 'vitest';
import { assignEntry, readAssignment, trialFields } from '../entry-trial';
import { createScanObservation } from '../use-scan-observation';
import { createInitialScanState } from '@/lib/probes/orchestrator';

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    clear: () => map.clear(),
    removeItem: (key: string) => map.delete(key),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps a single arm and freshens it when the phase or expiry changes', () => {
  const db = memory();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'off');
  expect(assignEntry('home_mobile', db)).toBeNull();
  expect(db.length).toBe(0);
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'aa');
  vi.stubEnv('NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL', 'ab');
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.7).mockReturnValue(0.2);
  const enrollment = assignEntry('home_mobile', db)!;
  expect(enrollment.arm).toBe('variant');
  expect(assignEntry('home_mobile', db)).toEqual(enrollment);
  expect(assignEntry('claude_desktop', db)).toBeNull();
  expect(readAssignment(db, enrollment.expires)).toBeNull();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'ab');
  expect(readAssignment(db, Date.now())).toBeNull();
  expect(assignEntry('home_mobile', db)?.arm).toBe('control');
  vi.stubGlobal('window', { localStorage: db });
  expect(trialFields('scan_result')).toEqual({ experiment: 'home_mobile_ab', arm: 'control' });
  expect(trialFields('scan_completed')).toBeNull();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'off');
  expect(trialFields('scan_result')).toBeNull();
});

it('separates live, cache and interrupted rounds without identifiers or raw failures', () => {
  const send = vi.fn();
  const obs = createScanObservation('home', send);
  const state = createInitialScanState('self', null);
  const first = { ...state, phase: 'probing' as const, startedAt: '2026-12-20T00:00:00Z' };
  obs.observe(state, false);
  obs.observe(first, false);
  obs.observe(first, false);
  obs.finish('retest');
  const second = { ...first, startedAt: '2026-12-20T00:00:01Z' };
  obs.observe(second, false);
  obs.observe({ ...second, phase: 'error', reportFailure: 'rate_limited', error: 'PRIVATE' }, false);
  obs.observe({ ...first, phase: 'complete' }, true);
  obs.observe({ ...first, phase: 'complete' }, true);
  obs.finish('navigation');
  expect(send.mock.calls.map(([name, data]) => data.result ?? name))
    .toEqual(['scan_start', 'retest', 'scan_start', 'failed', 'display']);
  expect(send.mock.calls[3][1].failure).toBe('rate_limited');
  expect(send.mock.calls[4][1].source).toBe('cache');
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/PRIVATE|2026-12/);
});

it('reports completion once even when the live report is enriched later', () => {
  const send = vi.fn();
  const obs = createScanObservation('claude', send);
  const scan = { ...createInitialScanState('self', null), phase: 'complete' as const,
    startedAt: '2026-12-20T00:00:00Z',
    scanTiming: { totalMs: 6500, reportMs: 670, lastUnit: 'dns' as const } };
  obs.observe(scan, false);
  obs.observe(scan, false);
  obs.finish('pagehide');
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toMatchObject({
    source: 'live', result: 'complete', total_bucket: '5-8s', last_unit: 'dns',
  });
});
