import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_PLATFORM_RECORDS,
  PLATFORM_HISTORY_STORAGE_KEY,
  clearPlatformHistory,
  evaluatePlatformStability,
  readPlatformStability,
  recordPlatformExit,
  type PlatformExitRecord,
  type StorageLike,
} from '../platform-history';

const DAY_MS = 86400_000;
const BASE_NOW = Date.parse('2026-12-09T12:00:00Z');
const FORBIDDEN_COPY_RE = /能用|露馅|真实出口|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box/i;

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeRecord(overrides: Partial<PlatformExitRecord> & { ip: string }): PlatformExitRecord {
  return {
    countryCode: 'US',
    countryName: '美国',
    ipType: 'residential',
    asn: 7922,
    firstSeenAt: BASE_NOW - DAY_MS,
    lastSeenAt: BASE_NOW - DAY_MS,
    hits: 1,
    ...overrides,
  };
}

describe('platform-history', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('recordPlatformExit & localStorage persistence', () => {
    it('records public IPs, merges consecutive same IP hits, caps at 8 records, and isolates platforms', () => {
      const storage = createMemoryStorage();
      vi.stubGlobal('window', { localStorage: storage });

      const r1 = recordPlatformExit(
        'claude',
        { ip: '73.158.20.5', countryCode: 'us', countryName: '美国', ipType: 'residential', asn: 7922 },
        BASE_NOW - 2 * DAY_MS,
      );
      expect(r1).toHaveLength(1);
      expect(r1[0]).toMatchObject({
        ip: '73.158.20.5',
        countryCode: 'US',
        hits: 1,
      });

      // Same IP on top merges and increments hits
      const r2 = recordPlatformExit(
        'claude',
        { ip: '73.158.20.5', countryCode: 'US' },
        BASE_NOW - DAY_MS,
      );
      expect(r2).toHaveLength(1);
      expect(r2[0].hits).toBe(2);
      expect(r2[0].firstSeenAt).toBe(BASE_NOW - 2 * DAY_MS);
      expect(r2[0].lastSeenAt).toBe(BASE_NOW - DAY_MS);
      expect(r2[0].asn).toBe(7922);

      // Different platform does not collide
      recordPlatformExit('chatgpt', { ip: '1.1.1.1', countryCode: 'US' }, BASE_NOW);
      expect(readPlatformStability('chatgpt', false, BASE_NOW).records).toHaveLength(1);
      expect(readPlatformStability('claude', false, BASE_NOW).records).toHaveLength(1);

      // Push 10 distinct public IPs -> capped to MAX_PLATFORM_RECORDS (8)
      for (let i = 1; i <= 10; i += 1) {
        recordPlatformExit('claude', { ip: `203.0.113.${i}`, countryCode: 'US' }, BASE_NOW + i * 1000);
      }
      const claudeSummary = readPlatformStability('claude', false, BASE_NOW + 20_000);
      expect(claudeSummary.records).toHaveLength(MAX_PLATFORM_RECORDS);
      expect(claudeSummary.records[0].ip).toBe('203.0.113.10');

      // Clearing single platform keeps others intact
      clearPlatformHistory('claude');
      expect(readPlatformStability('claude', false, BASE_NOW).records).toHaveLength(0);
      expect(readPlatformStability('chatgpt', false, BASE_NOW).records).toHaveLength(1);

      // Clearing all removes key
      clearPlatformHistory();
      expect(storage.getItem(PLATFORM_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('rejects private, loopback, CGNAT, and invalid IPs without touching storage', () => {
      const storage = createMemoryStorage();
      vi.stubGlobal('window', { localStorage: storage });

      const invalidIps = [
        '127.0.0.1',
        '10.0.0.1',
        '192.168.1.1',
        '172.16.0.5',
        '100.64.0.1',
        '198.18.0.1',
        '::1',
        'fe80::1',
        'fc00::1',
        'not-an-ip',
        '',
      ];
      for (const ip of invalidIps) {
        const result = recordPlatformExit('gemini', { ip, countryCode: 'US' }, BASE_NOW);
        expect(result).toEqual([]);
      }
      expect(storage.getItem(PLATFORM_HISTORY_STORAGE_KEY)).toBeNull();
    });

    it('gracefully degrades when localStorage is unavailable, throws, or has corrupted JSON', () => {
      vi.stubGlobal('window', undefined);
      expect(recordPlatformExit('claude', { ip: '8.8.8.8', countryCode: 'US' }, BASE_NOW)).toHaveLength(1);
      expect(readPlatformStability('claude', false, BASE_NOW).records).toEqual([]);
      expect(() => clearPlatformHistory()).not.toThrow();

      const brokenStorage: StorageLike = {
        getItem: () => '{corrupted',
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => {
          throw new Error('SecurityError');
        },
      };
      vi.stubGlobal('window', { localStorage: brokenStorage });
      expect(readPlatformStability('claude', false, BASE_NOW).records).toEqual([]);
      expect(recordPlatformExit('claude', { ip: '8.8.8.8', countryCode: 'US' }, BASE_NOW)).toHaveLength(1);
      expect(() => clearPlatformHistory('claude')).not.toThrow();
    });
  });

  describe('evaluatePlatformStability', () => {
    it('marks residential 2-3 IPs in same country as none with explicit normal-rotation note', () => {
      const records: PlatformExitRecord[] = [
        makeRecord({ ip: '73.158.20.5', countryCode: 'US', lastSeenAt: BASE_NOW - DAY_MS }),
        makeRecord({ ip: '73.158.20.88', countryCode: 'US', lastSeenAt: BASE_NOW - 2 * DAY_MS }),
        makeRecord({ ip: '73.158.21.14', countryCode: 'US', lastSeenAt: BASE_NOW - 3 * DAY_MS }),
      ];

      const summary = evaluatePlatformStability('claude', records, false, BASE_NOW);
      expect(summary.uniqueIps7d).toBe(3);
      expect(summary.uniqueCountries7d).toBe(1);
      expect(summary.hoppingRisk).toBe('none');
      expect(summary.summary).toContain('住宅宽带同地区动态轮换属正常现象');
      expect(summary.summary).not.toMatch(FORBIDDEN_COPY_RE);
    });

    it('flags datacenter IP hopping (2 IPs -> moderate, >=3 IPs -> high)', () => {
      const twoDc = [
        makeRecord({ ip: '203.0.113.1', countryCode: 'US', ipType: 'datacenter', lastSeenAt: BASE_NOW - DAY_MS }),
        makeRecord({ ip: '203.0.113.2', countryCode: 'US', ipType: 'datacenter', lastSeenAt: BASE_NOW - 2 * DAY_MS }),
      ];
      const modSummary = evaluatePlatformStability('claude', twoDc, true, BASE_NOW);
      expect(modSummary.hoppingRisk).toBe('moderate');
      expect(modSummary.summary).not.toMatch(FORBIDDEN_COPY_RE);

      const threeDc = [
        ...twoDc,
        makeRecord({ ip: '203.0.113.3', countryCode: 'US', ipType: 'datacenter', lastSeenAt: BASE_NOW - 3 * DAY_MS }),
      ];
      const highSummary = evaluatePlatformStability('claude', threeDc, true, BASE_NOW);
      expect(highSummary.hoppingRisk).toBe('high');
      expect(highSummary.summary).not.toMatch(FORBIDDEN_COPY_RE);
    });

    it('flags cross-country hopping (2 countries -> moderate, >=3 countries -> high) and >=4 IPs -> moderate', () => {
      const twoCountries = [
        makeRecord({ ip: '73.158.20.5', countryCode: 'US', lastSeenAt: BASE_NOW - DAY_MS }),
        makeRecord({ ip: '133.242.10.1', countryCode: 'JP', lastSeenAt: BASE_NOW - 2 * DAY_MS }),
      ];
      expect(evaluatePlatformStability('chatgpt', twoCountries, false, BASE_NOW)).toMatchObject({
        uniqueIps7d: 2,
        uniqueCountries7d: 2,
        hoppingRisk: 'moderate',
      });

      const threeCountries = [
        ...twoCountries,
        makeRecord({ ip: '103.21.244.5', countryCode: 'SG', lastSeenAt: BASE_NOW - 3 * DAY_MS }),
      ];
      const highRes = evaluatePlatformStability('gemini', threeCountries, false, BASE_NOW);
      expect(highRes).toMatchObject({
        uniqueIps7d: 3,
        uniqueCountries7d: 3,
        hoppingRisk: 'high',
      });
      expect(highRes.summary).not.toMatch(FORBIDDEN_COPY_RE);

      const fourSameCountry = [
        makeRecord({ ip: '73.158.20.1', countryCode: 'US', lastSeenAt: BASE_NOW - DAY_MS }),
        makeRecord({ ip: '73.158.20.2', countryCode: 'US', lastSeenAt: BASE_NOW - 2 * DAY_MS }),
        makeRecord({ ip: '73.158.20.3', countryCode: 'US', lastSeenAt: BASE_NOW - 3 * DAY_MS }),
        makeRecord({ ip: '73.158.20.4', countryCode: 'US', lastSeenAt: BASE_NOW - 4 * DAY_MS }),
      ];
      expect(evaluatePlatformStability('claude', fourSameCountry, false, BASE_NOW).hoppingRisk).toBe('moderate');
    });

    it('ignores records older than the rolling 7-day window', () => {
      const records: PlatformExitRecord[] = [
        makeRecord({ ip: '73.158.20.5', countryCode: 'US', lastSeenAt: BASE_NOW - DAY_MS }),
        makeRecord({ ip: '133.242.10.1', countryCode: 'JP', lastSeenAt: BASE_NOW - 8 * DAY_MS }),
        makeRecord({ ip: '103.21.244.5', countryCode: 'SG', lastSeenAt: BASE_NOW - 10 * DAY_MS }),
      ];

      const summary = evaluatePlatformStability('claude', records, false, BASE_NOW);
      expect(summary.uniqueIps7d).toBe(1);
      expect(summary.uniqueCountries7d).toBe(1);
      expect(summary.hoppingRisk).toBe('none');
      expect(summary.records).toHaveLength(3);
    });
  });
});
