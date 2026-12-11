import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  StorageService,
  type IpRiskCacheRecord,
  type NetworkCacheRecord,
  type PtrCacheRecord,
  type StoredCliSession,
} from '@/lib/server/storage';

function makeNetworkRecord(fetchedAt = new Date().toISOString()): NetworkCacheRecord {
  return {
    countryCode: 'US',
    countryName: '美国',
    region: 'CA',
    city: 'Los Angeles',
    latitude: 34.05,
    longitude: -118.24,
    timezone: 'America/Los_Angeles',
    isp: 'Example ISP',
    asn: 7922,
    org: 'Example Org',
    companyType: 'isp',
    datacenterName: null,
    source: 'test',
    fetchedAt,
  };
}

function makeRiskRecord(overrides: Partial<IpRiskCacheRecord> = {}): IpRiskCacheRecord {
  return {
    isDatacenter: false,
    isVpn: false,
    isProxy: false,
    isTor: false,
    isMobile: false,
    isAbuser: false,
    isBot: false,
    isBogon: false,
    abuserScore: null,
    abuserLevel: null,
    riskScore: 0,
    vpnService: null,
    source: 'test',
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makePtrRecord(queriedAt = new Date().toISOString()): PtrCacheRecord {
  return {
    status: 'found',
    hostname: 'host.example.net',
    forwardConfirmed: true,
    forwardStatus: 'confirmed',
    queriedAt,
    ttlSec: 3600,
  };
}

function makeCliSession(token: string, expiresAt: number): StoredCliSession {
  return {
    token,
    createdAt: new Date(expiresAt - 120_000).toISOString(),
    expiresAt,
    browserIp: '73.158.20.5',
    browserCountry: '美国',
    cliIp: null,
    cliCountry: null,
    cliAsn: null,
    cliScore: null,
    cliIpType: null,
    cliUserAgent: null,
    cliHitAt: null,
    cliDeep: null,
    mobileSync: null,
  };
}

describe('StorageService physical expiration cleanup & retention hygiene', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prunes expired memory entries and omits expired records when flushing ipqc-store.json', async () => {
    vi.useFakeTimers();
    const baseMs = Date.parse('2026-12-11T10:00:00.000Z');
    vi.setSystemTime(baseMs);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-storage-retention-'));
    tempDirs.push(tmpDir);

    const storage = new StorageService({
      cacheDir: tmpDir,
      flushDelayMs: 50,
      enableJsonFlushInTest: true,
    });

    await storage.setNetworkCache('net4:73.158.20.0/24', makeNetworkRecord(), 1_000);
    await storage.setNetworkCache('net4:73.158.21.0/24', makeNetworkRecord(), 60_000);
    await storage.setIpRiskCache(
      'ip4:73.158.20.5',
      makeRiskRecord({
        upstreamObservedAt: new Date(baseMs).toISOString(),
        cacheExpiresAt: new Date(baseMs + 1_000).toISOString(),
      }),
      60_000,
    );
    await storage.setPtrCache('ptr4:73.158.20.5', makePtrRecord(), 1_000);
    await storage.saveCliSession(makeCliSession('expired1', baseMs + 1_000));
    await storage.saveCliSession(makeCliSession('active01', baseMs + 60_000));

    // 先把初始有效条目落盘
    await vi.advanceTimersByTimeAsync(100);
    const storeFile = path.join(tmpDir, 'ipqc-store.json');
    expect(fs.existsSync(storeFile)).toBe(true);
    const before = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as {
      networkCache: Record<string, unknown>;
      riskCache: Record<string, unknown>;
      ptrCache: Record<string, unknown>;
    };
    expect(Object.keys(before.networkCache)).toContain('net4:73.158.20.0/24');
    expect(Object.keys(before.riskCache)).toContain('ip4:73.158.20.5');
    expect(Object.keys(before.ptrCache)).toContain('ptr4:73.158.20.5');

    // 推进 5 秒使短 TTL 项全部过期，执行批量清理并等待 JSON 重写
    vi.setSystemTime(baseMs + 5_000);
    const removed = await storage.cleanupExpiredBatch(100, baseMs + 5_000);
    expect(removed).toBe(4); // 1 network + 1 risk + 1 ptr + 1 cliSession

    await vi.advanceTimersByTimeAsync(100);
    const after = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as {
      networkCache: Record<string, unknown>;
      riskCache: Record<string, unknown>;
      ptrCache: Record<string, unknown>;
    };

    expect(Object.keys(after.networkCache)).toEqual(['net4:73.158.21.0/24']);
    expect(Object.keys(after.riskCache)).toEqual([]);
    expect(Object.keys(after.ptrCache)).toEqual([]);

    expect(await storage.getCliSession('expired1')).toBeNull();
    expect(await storage.getCliSession('active01')).not.toBeNull();
    storage.stopCleanupSchedule();
  });

  it('physically deletes expired ipqc_cache and ipqc_cli_sessions rows in Postgres mode', async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://fake:fake@127.0.0.1:5432/ipqc_test';

    const executedSql: string[] = [];
    const mockSql = Object.assign(
      async (strings: TemplateStringsArray) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        executedSql.push(text);
        if (text.startsWith('DELETE FROM ipqc_cache')) {
          return Object.assign([], { count: 3 });
        }
        if (text.startsWith('DELETE FROM ipqc_cli_sessions')) {
          return Object.assign([], { count: 2 });
        }
        return Object.assign([], { count: 0 });
      },
      {
        json: (v: unknown) => v,
        end: async () => {},
      },
    );

    try {
      const storage = new StorageService({
        postgresFactory: () => mockSql as unknown as ReturnType<typeof import('postgres')>,
      });

      const removed = await storage.cleanupExpiredBatch(250);
      expect(removed).toBe(5);
      expect(
        executedSql.some((q) => q.includes('CREATE INDEX IF NOT EXISTS idx_ipqc_cache_expires')),
      ).toBe(true);
      expect(
        executedSql.some((q) =>
          q.includes('CREATE INDEX IF NOT EXISTS idx_ipqc_cli_sessions_expires'),
        ),
      ).toBe(true);
      expect(
        executedSql.some(
          (q) => q.includes('DELETE FROM ipqc_cache') && q.includes('expires_at <= NOW()'),
        ),
      ).toBe(true);
      expect(
        executedSql.some(
          (q) => q.includes('DELETE FROM ipqc_cli_sessions') && q.includes('expires_at <= NOW()'),
        ),
      ).toBe(true);
      storage.stopCleanupSchedule();
    } finally {
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });

  it('disables access_log on both server blocks in deploy/nginx-ipqc.conf without touching port 443', () => {
    const nginxConf = fs.readFileSync(
      path.join(process.cwd(), 'deploy/nginx-ipqc.conf'),
      'utf8',
    );
    expect(nginxConf).not.toMatch(/listen[^;]*443/);

    const serverBlocks = nginxConf.split(/\nserver\s*\{/).slice(1);
    expect(serverBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of serverBlocks) {
      expect(block).toMatch(/\baccess_log\s+off;/);
    }
  });
});
