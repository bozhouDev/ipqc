import { describe, expect, it } from 'vitest';
import { bucketRevisitDays } from '@/lib/analytics/client';
import type { IpReport } from '@/types/ipqc';
import {
  HISTORY_STORAGE_KEY,
  clearHistory,
  computeHistoryDiff,
  createHistoryEntry,
  findComparisonBaseline,
  getHistoryEntryEnvBadges,
  getRevisitDays,
  loadHistory,
  readBaseline,
  saveHistoryEntry,
  setBaseline,
  type StorageLike,
} from '../history';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

function makeIpReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '73.158.20.5',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-09T01:00:00.000Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-09T00:00:00.000Z',
      onlineFetchedAt: null,
      onlineSource: null,
      degraded: false,
    },
    score: {
      value: 94,
      grade: 'extremely_clean',
      label: '极度纯净',
      verdict: '干净',
      insufficientEvidence: false,
      evidenceCount: 5,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
    },
    ipType: 'residential',
    ipTypeLabel: '住宅家宽',
    ipTypeSource: 'ipverse',
    asn: {
      asn: 7922,
      org: 'Comcast Cable Communications',
      source: 'iptoasn',
    },
    geo: {
      primary: {
        source: 'dbip',
        countryCode: 'US',
        countryName: '美国',
        city: 'San Jose',
        timezone: 'America/Los_Angeles',
      },
      sources: [],
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: '登记国与定位国一致不等于一定原生',
      source: 'ipverse',
    },
    neighbor: {
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '同 /24 未发现命中黑名单邻居',
      source: 'ipsum',
    },
    flags: {
      isTor: false,
      isVpn: false,
      isProxy: false,
      isDatacenter: false,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isRelay: false,
      isBogon: false,
      ipsumHits: 0,
      inBitwire: false,
    },
    signals: [],
    latencyMs: 120,
    ...overrides,
  };
}

describe('history', () => {
  it('saves, loads, deduplicates burst scans and clears local history', () => {
    const storage = createMemoryStorage();
    const first = createHistoryEntry(
      makeIpReport({
        ip: '45.76.1.1',
        score: {
          ...makeIpReport().score,
          value: 62,
          grade: 'moderate',
          label: '一般',
        },
        ipType: 'datacenter',
        ipTypeLabel: '数据中心/机房',
      }),
      {
        timestamp: '2026-12-07T00:00:00.000Z',
        id: 'scan_1',
        webrtcHasExtraIp: true,
        hasSplitEgress: true,
      },
    );
    saveHistoryEntry(first, storage);

    const duplicate = createHistoryEntry(
      makeIpReport({
        ip: '45.76.1.1',
        score: {
          ...makeIpReport().score,
          value: 62,
          grade: 'moderate',
          label: '一般',
        },
        ipType: 'datacenter',
        ipTypeLabel: '数据中心/机房',
      }),
      { timestamp: '2026-12-07T00:01:00.000Z', id: 'scan_1_dup' },
    );
    saveHistoryEntry(duplicate, storage);
    expect(loadHistory(storage)).toHaveLength(1);

    const second = createHistoryEntry(makeIpReport(), {
      timestamp: '2026-12-09T00:00:00.000Z',
      id: 'scan_2',
      webrtcHasExtraIp: false,
      hasSplitEgress: false,
    });
    const list = saveHistoryEntry(second, storage);
    expect(list).toHaveLength(2);
    expect(list[0].webrtcHasExtraIp).toBe(false);
    expect(list[1].webrtcHasExtraIp).toBe(true);

    expect(setBaseline(first, storage)).toBe(true);
    expect(readBaseline(storage)?.id).toBe('scan_1');

    expect(clearHistory(storage)).toBe(true);
    expect(loadHistory(storage)).toHaveLength(0);
    expect(readBaseline(storage)).toBeNull();

    expect(clearHistory(null)).toBe(false);
    const throwingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {
        throw new Error('quota/security error');
      },
    };
    expect(clearHistory(throwingStorage)).toBe(false);
  });

  it('uses elapsed days from the latest valid pre-scan record without rounding across bucket boundaries', () => {
    const startedMs = Date.parse('2026-12-09T12:00:00.000Z');
    const record = (timestamp: string) => createHistoryEntry(makeIpReport(), { timestamp });
    const older = record('2026-12-01T12:00:00.000Z');
    const malformed = record('invalid');
    const future = record('2026-12-10T12:00:00.000Z');

    expect(bucketRevisitDays(getRevisitDays([], startedMs))).toBe('first');
    expect(bucketRevisitDays(getRevisitDays([future, malformed], startedMs))).toBe('first');
    expect(bucketRevisitDays(getRevisitDays([
      future, older, malformed, record('2026-12-08T12:00:00.001Z'),
    ], startedMs))).toBe('<1d');
    expect(bucketRevisitDays(getRevisitDays([
      record('2026-12-08T12:00:00.000Z'),
    ], startedMs))).toBe('1-7d');
    expect(bucketRevisitDays(getRevisitDays([older], startedMs))).toBe('7d+');
  });

  it('computes baselineLabel, score delta, real dimensionChanges and skips missing legacy fields', () => {
    const storage = createMemoryStorage();
    const prevWithDims = createHistoryEntry(
      makeIpReport({
        ip: '45.76.1.1',
        score: { ...makeIpReport().score, value: 62, grade: 'moderate', label: '一般' },
        ipType: 'datacenter',
        ipTypeLabel: '数据中心/机房',
      }),
      {
        timestamp: '2026-12-07T12:00:00.000Z',
        id: 'prev',
        webrtcHasExtraIp: true,
        hasSplitEgress: true,
      },
    );
    saveHistoryEntry(prevWithDims, storage);

    const curr = createHistoryEntry(makeIpReport(), {
      timestamp: '2026-12-09T12:00:00.000Z',
      id: 'curr',
      webrtcHasExtraIp: false,
      hasSplitEgress: false,
    });
    const baseline = findComparisonBaseline(loadHistory(storage), curr.ip);
    const diff = computeHistoryDiff(curr, baseline);
    expect(diff).not.toBeNull();
    expect(diff?.baselineLabel).toBe('对比上一个不同出口');
    expect(diff?.scoreDelta).toBe(32);
    expect(diff?.dimensionChanges).toContain('类型：数据中心/机房 → 住宅家宽');
    expect(diff?.dimensionChanges).toContain('WebRTC 额外公网地址已消失');
    expect(diff?.dimensionChanges?.length).toBeLessThanOrEqual(2);

    // 旧记录缺少 webrtcHasExtraIp 字段时，绝不臆测 WebRTC 变化
    const legacyPrev = createHistoryEntry(
      makeIpReport({
        ip: '1.2.3.4',
        score: { ...makeIpReport().score, value: 80, grade: 'clean', label: '纯净' },
      }),
      { timestamp: '2026-12-06T00:00:00.000Z', id: 'legacy' },
    );
    const legacyDiff = computeHistoryDiff(curr, legacyPrev);
    expect(legacyDiff?.dimensionChanges?.join(' ')).not.toContain('WebRTC');
  });

  it('tracks modelVersion and flags cross-version comparisons (legacy missing modelVersion defaults to v1.3)', () => {
    const storage = createMemoryStorage();
    // 模拟旧版 localStorage 存储：无 modelVersion 字段
    const legacyRawEntry = {
      id: 'legacy_v13',
      timestamp: '2026-12-08T10:00:00.000Z',
      ip: '129.250.35.250',
      score: 100,
      grade: 'extremely_clean',
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      countryCode: 'US',
      countryName: '美国',
      asn: 2914,
      asnOrg: 'NTT America Inc.',
    };
    storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify([legacyRawEntry]));

    const loaded = loadHistory(storage);
    expect(loaded).toHaveLength(1);

    const curr = createHistoryEntry(
      makeIpReport({
        ip: '129.250.35.250',
        score: {
          ...makeIpReport().score,
          value: 85,
          grade: 'clean',
          label: '纯净',
          modelVersion: 'v1.4',
        },
        ipType: 'business',
        ipTypeLabel: '骨干网',
      }),
      { timestamp: '2026-12-09T10:00:00.000Z', id: 'curr_v14' },
    );
    expect((curr as { modelVersion?: string }).modelVersion).toBe('v1.4');

    const crossVersionDiff = computeHistoryDiff(curr, loaded[0]) as ReturnType<
      typeof computeHistoryDiff
    > & {
      modelVersionChanged?: boolean;
      previousModelVersion?: string;
      currentModelVersion?: string;
    };
    expect(crossVersionDiff).not.toBeNull();
    expect(crossVersionDiff?.modelVersionChanged).toBe(true);
    expect(crossVersionDiff?.previousModelVersion).toBe('v1.3');
    expect(crossVersionDiff?.currentModelVersion).toBe('v1.4');
    expect(crossVersionDiff?.summary).toContain('评分规则已更新');
    expect(crossVersionDiff?.summary).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);

    const drawerBadges = getHistoryEntryEnvBadges(loaded[0], true, 'v1.4');
    expect(drawerBadges).toContain('评分规则已更新（分差可能来自规则调整）');
    expect(drawerBadges.join(' ')).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);
    expect(getHistoryEntryEnvBadges(curr, false, 'v1.4')).toEqual([]);

    const unverifiedEntry = createHistoryEntry(
      makeIpReport({
        ip: '1.11.20.10',
        score: { ...makeIpReport().score, value: 96, modelVersion: 'v1.4' },
        ipType: 'isp_unverified',
        ipTypeLabel: '运营商网络 · 未确认家宽',
      }),
      { timestamp: '2026-12-09T11:00:00.000Z', id: 'curr_unverified' },
    );
    expect(unverifiedEntry.ipType).toBe('isp_unverified');
    expect(unverifiedEntry.ipTypeLabel).toBe('运营商网络 · 未确认家宽');

    const sameVersionPrev = createHistoryEntry(
      makeIpReport({
        ip: '73.158.20.5',
        score: { ...makeIpReport().score, modelVersion: 'v1.4' },
      }),
      { timestamp: '2026-12-09T09:00:00.000Z', id: 'prev_v14' },
    );
    const sameVersionDiff = computeHistoryDiff(curr, sameVersionPrev) as ReturnType<
      typeof computeHistoryDiff
    > & {
      modelVersionChanged?: boolean;
    };
    expect(sameVersionDiff?.modelVersionChanged).toBe(false);
    expect(sameVersionDiff?.summary).not.toContain('评分规则已更新');

    const legacyBackboneStorage = createMemoryStorage();
    legacyBackboneStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'legacy_backbone',
          timestamp: '2026-12-09T08:00:00.000Z',
          ip: '129.250.35.250',
          score: 85,
          grade: 'clean',
          ipType: 'business',
          ipTypeLabel: '骨干网 · 非家宽',
          countryCode: 'US',
          countryName: '美国',
          asn: 2914,
          asnOrg: 'NTT America Inc.',
        },
      ]),
    );
    expect(loadHistory(legacyBackboneStorage)[0]?.ipTypeLabel).toBe('骨干网');
  });

  it('handles corrupted storage JSON gracefully', () => {
    const storage = createMemoryStorage();
    storage.setItem(HISTORY_STORAGE_KEY, '{invalid-json');
    expect(loadHistory(storage)).toEqual([]);
  });
});
