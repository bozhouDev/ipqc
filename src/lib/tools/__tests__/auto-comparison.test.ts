import { describe, expect, it } from 'vitest';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import {
  BASELINE_STORAGE_KEY, HISTORY_STORAGE_KEY, clearHistory, loadHistory, readBaseline,
  readHistoryState, resolveComparisonReference, setAutoBaselineDisabled, setBaseline,
  type StorageLike,
} from '@/lib/probes/history';
import { compareSnapshots, earlierChecks, recordCompletedScan, snapshot } from '../comparison';

function memory(): StorageLike {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
  };
}
function check(index: number, ip = '203.0.113.16') {
  const state = makeSplitState(makeReport({ ip }));
  state.startedAt = new Date(Date.UTC(2026, 11, 25, 3, 0, index * 3)).toISOString();
  state.completedAt = new Date(Date.parse(state.startedAt) + 1000).toISOString();
  return state;
}

describe('rolling local snapshots', () => {
  it('compares B a second time against B, with A available as an explicit choice', () => {
    const storage = memory();
    const a = check(1);
    const b = check(2, '198.51.100.24');
    const b2 = check(3, '198.51.100.24');
    b2.dns!.data!.resolvers = [{ ip: '1.1.1.1', isp: 'Cloudflare', source: 'x', country: 'US' }];
    for (const item of [a, b, b2]) item.localRecord = recordCompletedScan(item, 'home', storage);
    const historyList = loadHistory(storage);
    const current = snapshot(b2)!;
    expect(historyList).toHaveLength(3);
    expect(earlierChecks(historyList, current)).toEqual(historyList.slice(1));
    const last = resolveComparisonReference({
      current, effectiveBaseline: { kind: 'none', entry: null }, historyList,
    });
    expect(last.entry?.timestamp).toBe(b.completedAt);
    const rows = compareSnapshots(last.entry!, current);
    expect(rows.find((row) => row.label === 'DNS 服务商')?.changed).toBe(true);
    expect(rows.find((row) => row.label === '公网出口')?.changed).toBe(false);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).not.toMatch(/1\.1\.1\.1|172\.253\.1\.21|198\.51\.100\.240|feedbackToken|leakedIps|endpoints/);
  });

  it('keeps the last 30 independent rounds, deduplicates duplicate callbacks, and never moves a pin', () => {
    const storage = memory();
    recordCompletedScan(check(1), 'home', storage);
    const first = loadHistory(storage)[0];
    setBaseline(first, storage);
    for (let i = 2; i <= 36; i++) recordCompletedScan(check(i), 'home', storage);
    const again = recordCompletedScan(check(36), 'home', storage);
    expect(again).toEqual({ status: 'saved', id: loadHistory(storage)[0].id });
    expect(loadHistory(storage)).toHaveLength(30);
    expect(loadHistory(storage).at(-1)?.timestamp).toBe(check(7).completedAt);
    expect(readBaseline(storage)).toEqual(first);
    expect(storage.getItem(BASELINE_STORAGE_KEY)).not.toBeNull();
  });

  it('keeps different probe profiles and missing legacy fields from producing false changes', () => {
    const storage = memory();
    recordCompletedScan(check(1), 'home', storage);
    recordCompletedScan(check(2), 'ai', storage);
    const current = snapshot(check(3))!;
    const history = loadHistory(storage);
    expect(earlierChecks(history, current)).toEqual([history[1]]);
    const legacy = { ...history[1], homeSignals: undefined, comparisonProfile: undefined };
    expect(compareSnapshots(legacy, current).slice(5).every((row) => row.changed === null)).toBe(true);
  });

  it('does not turn an unresponsive IPv6 source into a confirmed loss of IPv6', () => {
    const positive = snapshot(check(1))!;
    expect(positive.homeSignals?.ipv6).toBe(true);
    const unresponsive = check(2);
    const data = unresponsive.egress!.data!;
    data.hasIpv6 = false;
    data.endpoints = [{ ...data.endpoints[0], id: 'ipv6', reachable: false, ip: null, status: 'unknown' }];
    const row = compareSnapshots(positive, snapshot(unresponsive)!).find((r) => r.label === 'IPv6 回显');
    expect(row?.changed).toBeNull();
  });

  it('does not confirm a silent pin, delete or purge failure', () => {
    const storage = memory();
    recordCompletedScan(check(1), 'home', storage);
    const current = loadHistory(storage)[0];
    expect(setBaseline(current, { ...storage, setItem: () => {} })).toBe(false);
    expect(setBaseline(current, storage)).toBe(true);
    const silent = { ...storage, removeItem: () => {} };
    expect(setBaseline(null, silent)).toBe(false);
    expect(clearHistory(silent)).toBe(false);
    expect(readBaseline(storage)).toEqual(current);
  });

  it('does not change previous evidence on lookup, failure, incomplete, private or degraded results', () => {
    const storage = memory();
    recordCompletedScan(check(1), 'home', storage);
    const before = storage.getItem(HISTORY_STORAGE_KEY);
    const degraded = check(2);
    degraded.ipReport!.dataFreshness.degraded = true;
    const bad = check(3);
    for (const scan of [
      degraded, { ...bad, mode: 'lookup' as const }, { ...bad, phase: 'error' as const },
      { ...bad, phase: 'probing' as const }, { ...bad, completedAt: null },
      { ...bad, error: 'offline' }, check(4, '127.0.0.1'),
    ]) {
      expect(recordCompletedScan(scan, 'home', storage).status).toBe('incomplete');
      expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(before);
    }
  });

  it('honors pause across clear and restart, and refuses to claim silent or blocked writes', () => {
    const storage = memory();
    recordCompletedScan(check(1), 'home', storage);
    setBaseline(loadHistory(storage)[0], storage);
    expect(setAutoBaselineDisabled(true, storage)).toBe(true);
    expect(recordCompletedScan(check(2), 'home', storage).status).toBe('paused');
    expect(loadHistory(storage)).toHaveLength(1);
    expect(clearHistory(storage)).toBe(true);
    expect(readHistoryState(storage)).toEqual({ status: 'paused', entries: [] });
    expect(readBaseline(storage)).toBeNull();
    setAutoBaselineDisabled(false, storage);
    expect(recordCompletedScan(check(3), 'home', storage).status).toBe('saved');
    for (const blocked of [
      null,
      { ...storage, setItem: () => {} },
      { ...storage, setItem: () => { throw Error('quota'); } },
      { ...storage, getItem: () => { throw Error('denied'); } },
    ]) {
      expect(recordCompletedScan(check(4), 'home', blocked).status).toBe('unavailable');
    }
    expect(loadHistory(storage)).toHaveLength(1);
  });
});

it('only flags an empty browser after a successful, verified first save', () => {
  const storage = memory();
  const first = recordCompletedScan(check(1), 'home', storage);
  expect(first).toMatchObject({ status: 'saved', first: true });
  expect(recordCompletedScan(check(1), 'home', storage)).not.toHaveProperty('first');
  expect(recordCompletedScan(check(2), 'home', storage)).not.toHaveProperty('first');
  expect(storage.getItem(HISTORY_STORAGE_KEY)).not.toContain('"first"');
  for (const [key, value] of [[BASELINE_STORAGE_KEY, '{}'], [HISTORY_STORAGE_KEY, '[{}]'], [HISTORY_STORAGE_KEY, '{']]) {
    const legacy = memory();
    legacy.setItem(key, value);
    expect(recordCompletedScan(check(3), 'home', legacy)).not.toHaveProperty('first');
  }
  expect(recordCompletedScan({ ...check(4), selfRevisitDays: 2 }, 'home', memory())).not.toHaveProperty('first');
  expect(recordCompletedScan(check(5), 'home', { ...memory(), setItem() {} })).toEqual({ status: 'unavailable' });
});
