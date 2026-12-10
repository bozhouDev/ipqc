import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getCliText } from '@/app/api/cli-text/route';
import { GET as getIpByParam } from '@/app/api/ip/[ip]/route';
import { GET as getNeighborPtr } from '@/app/api/ip/neighbors/route';
import { GET as getIp } from '@/app/api/ip/route';
import { GET as getWhoami } from '@/app/api/whoami/route';
import {
  getIpRiskCacheKey,
  getPtrCacheKey,
  parseIp,
} from '@/lib/datasets/ip-utils';
import {
  HEAVY_CALLER_LIMIT_PER_MIN,
  HEAVY_MAX_CONCURRENT,
  HEAVY_REFRESH_LIMIT_PER_MIN,
  getHeavyGuardStats,
  resetHeavyGuardForTest,
  runWithHeavyGuard,
} from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import { resetDnsblBackoffState } from '@/lib/server/online-sources';
import { clearRateLimitBuckets } from '@/lib/server/security';
import { getStorage } from '@/lib/server/storage';

describe('heavy-guard semaphore, in-flight coalescing, timeout fallback & shared rate limits', () => {
  let tmpCacheDir = '';
  let prevCacheDir: string | undefined;

  beforeAll(() => {
    tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-heavy-guard-cache-'));
    prevCacheDir = process.env.IPQC_CACHE_DIR;
    process.env.IPQC_CACHE_DIR = tmpCacheDir;
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
  });

  afterAll(() => {
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
    if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
    else process.env.IPQC_CACHE_DIR = prevCacheDir;
    if (tmpCacheDir) {
      fs.rmSync(tmpCacheDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  it('enforces global semaphore max concurrency (12) and immediately degrades 13th request without queueing', async () => {
    expect(HEAVY_MAX_CONCURRENT).toBe(12);
    const resolvers: Array<() => void> = [];
    const pending: Array<ReturnType<typeof runWithHeavyGuard<number>>> = [];

    for (let i = 0; i < HEAVY_MAX_CONCURRENT; i += 1) {
      pending.push(
        runWithHeavyGuard({ coalesceKey: `task-${i}` }, () => {
          return new Promise<number>((resolve) => {
            resolvers.push(() => resolve(i));
          });
        }),
      );
    }

    expect(getHeavyGuardStats().activeCount).toBe(12);

    // 第 13 个并发重查询立刻降级，不阻塞
    const thirteenth = await runWithHeavyGuard({ coalesceKey: 'task-13' }, async () => 999);
    expect(thirteenth).toEqual({ ok: false, reason: 'overloaded', coalesced: false });
    expect(getHeavyGuardStats().activeCount).toBe(12);

    // 释放 1 个槽位后立即可接新请求
    resolvers[0]();
    expect(await pending[0]).toEqual({ ok: true, value: 0, coalesced: false });
    expect(getHeavyGuardStats().activeCount).toBe(11);

    const fourteenth = await runWithHeavyGuard({ coalesceKey: 'task-14' }, async () => 14);
    expect(fourteenth).toEqual({ ok: true, value: 14, coalesced: false });

    for (const r of resolvers.slice(1)) r();
    await Promise.all(pending.slice(1));
    expect(getHeavyGuardStats().activeCount).toBe(0);
    expect(getHeavyGuardStats().inFlightCount).toBe(0);
  });

  it('coalesces concurrent in-flight promises with the same key and consumes only 1 semaphore slot', async () => {
    resetHeavyGuardForTest({ maxConcurrent: 1 });
    let execCount = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const p1 = runWithHeavyGuard({ coalesceKey: 'same-ip:198.51.100.1' }, async () => {
      execCount += 1;
      await gate;
      return 'ok-result';
    });
    const p2 = runWithHeavyGuard({ coalesceKey: 'same-ip:198.51.100.1' }, async () => {
      execCount += 1;
      return 'should-not-run';
    });
    const p3 = runWithHeavyGuard({ coalesceKey: 'same-ip:198.51.100.1' }, async () => {
      execCount += 1;
      return 'should-not-run';
    });

    // 不同键在 maxConcurrent=1 时立即降级，而同键 3 个请求共享唯一槽位
    const other = await runWithHeavyGuard(
      { coalesceKey: 'other-ip:198.51.100.2' },
      async () => 'other',
    );
    expect(other).toEqual({ ok: false, reason: 'overloaded', coalesced: false });
    expect(getHeavyGuardStats().activeCount).toBe(1);

    release();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(execCount).toBe(1);
    expect(r1).toEqual({ ok: true, value: 'ok-result', coalesced: false });
    expect(r2).toEqual({ ok: true, value: 'ok-result', coalesced: true });
    expect(r3).toEqual({ ok: true, value: 'ok-result', coalesced: true });
    expect(getHeavyGuardStats().activeCount).toBe(0);
  });

  it('triggers timeout fallback and releases semaphore slot immediately even if underlying promise hangs', async () => {
    resetHeavyGuardForTest({ maxConcurrent: 1 });
    let aborted = false;

    const timedOut = await runWithHeavyGuard(
      { coalesceKey: 'hang-task', timeoutMs: 25 },
      (signal) =>
        new Promise<string>(() => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
        }),
    );

    expect(timedOut).toEqual({ ok: false, reason: 'timeout', coalesced: false });
    expect(aborted).toBe(true);
    expect(getHeavyGuardStats().activeCount).toBe(0);
    expect(getHeavyGuardStats().inFlightCount).toBe(0);

    // 槽位已释放，下一请求正常执行
    const next = await runWithHeavyGuard({ coalesceKey: 'healthy' }, async () => 'recovered');
    expect(next).toEqual({ ok: true, value: 'recovered', coalesced: false });
  });

  it('coalesces concurrent queryIpReport requests and degrades cleanly when semaphore is saturated', async () => {
    const storage = getStorage();
    const ip1 = '86.140.10.201';
    const ip2 = '86.140.10.202';
    const p1 = parseIp(ip1)!;
    const p2 = parseIp(ip2)!;

    await storage.deleteIpRiskCache(getIpRiskCacheKey(p1));
    await storage.deleteIpRiskCache(getIpRiskCacheKey(p2));
    await storage.deletePtrCache(getPtrCacheKey(p1));
    await storage.deletePtrCache(getPtrCacheKey(p2));

    let geoCalls = 0;
    let dnsblCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('ipwho.is') || url.includes('geojs.io')) {
        geoCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return new Response(
          JSON.stringify({
            success: true,
            country_code: 'US',
            country: 'United States',
            region: 'California',
            city: 'Los Angeles',
            connection: { asn: 7922, org: 'Comcast Cable' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('cloudflare-dns.com')) {
        dnsblCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 同单 IP 并发：全部合并为 1 组请求
    const [a, b, c] = await Promise.all([
      queryIpReport(ip1, { onlineTimeoutMs: 500 }),
      queryIpReport(ip1, { onlineTimeoutMs: 500 }),
      queryIpReport(ip1, { onlineTimeoutMs: 500 }),
    ]);
    expect(a?.ip).toBe(ip1);
    expect(b?.ip).toBe(ip1);
    expect(c?.ip).toBe(ip1);
    expect(geoCalls).toBe(1);
    // 1 次 PTR + 9 次 DNSBL = 10
    expect(dnsblCalls).toBe(10);

    // 占满槽位后，queryIpReport 对未缓存的新 IP 立刻降级为离线评估
    resetHeavyGuardForTest({ maxConcurrent: 1 });
    let releaseBlocker!: () => void;
    const blocker = runWithHeavyGuard(
      { coalesceKey: 'hold-slot' },
      () =>
        new Promise<void>((r) => {
          releaseBlocker = r;
        }),
    );

    const degradedReport = await queryIpReport(ip2, { onlineTimeoutMs: 500 });
    expect(degradedReport).not.toBeNull();
    expect(degradedReport!.dataFreshness.degraded).toBe(true);
    expect(degradedReport!.dataFreshness.degradeReason).toContain('并发');

    releaseBlocker();
    await blocker;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(p1));
    await storage.deleteIpRiskCache(getIpRiskCacheKey(p2));
    await storage.deletePtrCache(getPtrCacheKey(p1));
    await storage.deletePtrCache(getPtrCacheKey(p2));
  });

  it('shares rate limits across /api/ip, /api/ip/[ip], /api/ip/neighbors, /api/cli-text & refresh=1 while keeping /api/whoami lightweight', async () => {
    const callerHeaders = { 'cf-connecting-ip': '203.0.113.88' };

    // 1. refresh=1 跨 /api/ip 与 /api/ip/[ip] 共享 5 次/分钟限额
    for (let i = 0; i < HEAVY_REFRESH_LIMIT_PER_MIN; i += 1) {
      const res =
        i % 2 === 0
          ? await getIp(
              new Request('http://localhost:3000/api/ip?ip=73.158.20.5&offline=1&refresh=1', {
                headers: callerHeaders,
              }),
            )
          : await getIpByParam(
              new Request('http://localhost:3000/api/ip/73.158.20.5?offline=1&refresh=1', {
                headers: callerHeaders,
              }),
              { params: Promise.resolve({ ip: '73.158.20.5' }) },
            );
      expect(res.status).toBe(200);
    }
    const refreshBlocked = await getIp(
      new Request('http://localhost:3000/api/ip?ip=73.158.20.5&offline=1&refresh=1', {
        headers: callerHeaders,
      }),
    );
    expect(refreshBlocked.status).toBe(429);
    expect(Number(refreshBlocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // 2. 跨重查询接口共享调用方分钟上限 (120 次/分钟)
    clearRateLimitBuckets();
    const sharedHeaders = { 'cf-connecting-ip': '203.0.113.99' };
    for (let i = 0; i < HEAVY_CALLER_LIMIT_PER_MIN; i += 1) {
      const r = await getIp(
        new Request('http://localhost:3000/api/ip?ip=73.158.20.5&offline=1', {
          headers: sharedHeaders,
        }),
      );
      expect(r.status).toBe(200);
    }

    const cliBlocked = await getCliText(
      new Request('http://localhost:3000/api/cli-text?ip=73.158.20.5', {
        headers: sharedHeaders,
      }),
    );
    expect(cliBlocked.status).toBe(429);
    expect(Number(cliBlocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    const neighborsBlocked = await getNeighborPtr(
      new Request('http://localhost:3000/api/ip/neighbors?ip=73.158.20.5', {
        headers: sharedHeaders,
      }),
    );
    expect(neighborsBlocked.status).toBe(429);
    expect(Number(neighborsBlocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // 3. /api/whoami 保持完全轻量不受重查询限流阻塞
    const whoamiRes = await getWhoami(
      new Request('http://localhost:3000/api/whoami', { headers: sharedHeaders }),
    );
    expect(whoamiRes.status).toBe(200);
    const whoamiBody = (await whoamiRes.json()) as { ip: string };
    expect(whoamiBody.ip).toBe('203.0.113.99');
  });
});
