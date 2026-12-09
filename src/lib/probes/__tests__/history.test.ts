import { describe, expect, it } from 'vitest';
import type { IpReport } from '@/types/ipqc';
import {
  HISTORY_STORAGE_KEY,
  clearHistory,
  computeHistoryDiff,
  createHistoryEntry,
  findComparisonBaseline,
  getRevisitMetrics,
  loadHistory,
  saveHistoryEntry,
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

    clearHistory(storage);
    expect(loadHistory(storage)).toHaveLength(0);
  });

  it('computes baselineLabel, score delta, real dimensionChanges and skips missing legacy fields', () => {
    const storage = createMemoryStorage();
    expect(getRevisitMetrics(storage)).toEqual({
      has_history: false,
      days_since_last: null,
      total_scans: 0,
    });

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

    const metrics = getRevisitMetrics(storage, Date.parse('2026-12-09T12:00:00.000Z'));
    expect(metrics.has_history).toBe(true);
    expect(metrics.days_since_last).toBe(2);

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

  it('handles corrupted storage JSON gracefully', () => {
    const storage = createMemoryStorage();
    storage.setItem(HISTORY_STORAGE_KEY, '{invalid-json');
    expect(loadHistory(storage)).toEqual([]);
  });
});
