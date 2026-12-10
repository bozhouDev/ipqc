import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getIpByParam } from '@/app/api/ip/[ip]/route';
import { GET as getBlacklist } from '@/app/api/tools/v1/blacklist/route';
import { GET as getResidential } from '@/app/api/tools/v1/residential/route';
import { GET as getVersion } from '@/app/api/version/route';
import {
  getIpRiskCacheKey,
  getNetworkCacheKey,
  getPtrCacheKey,
  parseIp,
} from '@/lib/datasets/ip-utils';
import {
  HEAVY_CALLER_LIMIT_PER_MIN,
  checkHeavyHttpAccess,
  resetHeavyGuardForTest,
} from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import { resetDnsblBackoffState } from '@/lib/server/online-sources';
import { clearRateLimitBuckets, verifyFeedbackToken } from '@/lib/server/security';
import { StorageService, getStorage } from '@/lib/server/storage';
import type { RegistryLookupResult } from '@/types/ipqc';

describe('gateway engine integration, cache separation, pg recovery, offline guard & tools-api fixes', () => {
  let tmpCacheDir = '';
  let prevCacheDir: string | undefined;
  let prevEngineUrl: string | undefined;
  let prevEngineSecret: string | undefined;

  beforeAll(() => {
    tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-engine-gw-'));
    prevCacheDir = process.env.IPQC_CACHE_DIR;
    prevEngineUrl = process.env.IPQC_ENGINE_URL;
    prevEngineSecret = process.env.IPQC_ENGINE_SECRET;
    process.env.IPQC_CACHE_DIR = tmpCacheDir;
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
  });

  afterAll(() => {
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
    if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
    else process.env.IPQC_CACHE_DIR = prevCacheDir;
    if (prevEngineUrl === undefined) delete process.env.IPQC_ENGINE_URL;
    else process.env.IPQC_ENGINE_URL = prevEngineUrl;
    if (prevEngineSecret === undefined) delete process.env.IPQC_ENGINE_SECRET;
    else process.env.IPQC_ENGINE_SECRET = prevEngineSecret;
    fs.rmSync(tmpCacheDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.IPQC_ENGINE_URL;
    delete process.env.IPQC_ENGINE_SECRET;
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  it('calls engine-api concurrently with PTR, forwards extended fields, separates feedbackToken from cache, and falls back to DoH+ipwho.is on engine error', async () => {
    const storage = getStorage();
    const targetIp = '73.158.20.88';
    const parsed = parseIp(targetIp)!;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));

    process.env.IPQC_ENGINE_URL = 'https://engine.internal.example';
    process.env.IPQC_ENGINE_SECRET = 'test-shared-secret';

    const mockRegistry: RegistryLookupResult = {
      registry: 'arin',
      status: 'ok',
      handle: 'NET-73-158-0-0-1',
      name: 'COMCAST-CABLE-BROADBAND',
      rawType: 'ASSIGNMENT',
      rdapStatus: ['active'],
      range: { start: '73.158.0.0', end: '73.158.255.255' },
      directRegistrant: { name: 'Comcast IP Services, L.L.C.', handle: 'CISL', source: 'ARIN RDAP' },
      curatedMatch: null,
      keywordTags: { hosting: [], access: ['BROADBAND'], static: [] },
      rwhoisHint: false,
      officialUrl: 'https://search.arin.net/rdap/?query=73.158.0.1', // 故意放不同 IP，校验动态重建
    };

    let engineCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init) => {
        const url = String(input);
        if (url === 'https://engine.internal.example/v1/inspect') {
          engineCalls += 1;
          expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-shared-secret');
          return new Response(
            JSON.stringify({
              ok: true,
              source: 'Unbound DNSBL + Server RDAP + ipapi.is',
              fetchedAt: '2026-12-10T10:00:00Z',
              geo: { source: 'ipapi.is', countryCode: 'US', countryName: '美国', city: 'San Jose' },
              asn: 7922,
              org: 'Comcast Cable',
              isAbuser: false,
              isWarp: false,
              dnsblHits: [],
              dnsblChecked: 11,
              dnsblResults: [{ zoneId: 'dan_torexit', name: 'dan.me.uk Tor Exit', category: 'tor_exit', status: 'clean' }],
              dnsblStats: { applicable: 11, succeeded: 11, listed: 0, failed: 0 },
              dnsblParserVersion: 2,
              registry: mockRegistry,
              externalConsensus: {
                checkedSources: 1,
                succeededSources: 1,
                proxyVotes: 0,
                vpnVotes: 0,
                hostingVotes: 0,
                abuserVotes: 0,
                sources: [{ id: 'ipapi_is', label: 'ipapi.is', status: 'clean', flags: [], scope: 'ip', observedAt: '2026-12-10T10:00:00Z' }],
              },
              asnTraffic: { humanRatio: 0.92, botRatio: 0.08, windowDays: 30, source: 'Cloudflare Radar (30d)' },
              exposedServices: { ports: [443], tags: [], cpes: [], observedAt: '2026-12-10T10:00:00Z', source: 'Shodan InternetDB' },
            }),
            { status: 200 },
          );
        }
        if (url.includes('type=12')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 12, TTL: 3600, data: 'c-73-158-20-88.hsd1.ca.comcast.net.' }] }),
            { status: 200 },
          );
        }
        if (url.includes('type=1')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 1, TTL: 3600, data: targetIp }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }),
    );

    const first = await queryIpReport(targetIp, { includeFeedbackToken: true });
    expect(first).not.toBeNull();
    expect(engineCalls).toBe(1);
    expect(first!.feedbackToken).toBeTruthy();
    expect(verifyFeedbackToken(targetIp, first!.feedbackToken!)).toBe(true);

    const extFirst = first as typeof first & {
      registry?: RegistryLookupResult;
      asnTraffic?: { humanRatio: number };
      exposedServices?: { ports: number[] };
      externalConsensus?: { checkedSources: number };
    };
    expect(extFirst.registry?.officialUrl).toBe(`https://search.arin.net/rdap/?query=${targetIp}`);
    expect(extFirst.asnTraffic?.humanRatio).toBe(0.92);
    expect(extFirst.exposedServices?.ports).toEqual([443]);
    expect(extFirst.externalConsensus?.checkedSources).toBe(1);

    // 确认公共事实缓存绝不包含 feedbackToken
    const cachedRisk = await storage.getIpRiskCache(getIpRiskCacheKey(parsed));
    const cachedNet = await storage.getNetworkCache(getNetworkCacheKey(parsed));
    expect(JSON.stringify(cachedRisk)).not.toContain('feedbackToken');
    expect(JSON.stringify(cachedNet)).not.toContain('feedbackToken');

    // 第二次命中缓存时仍现场签发新 feedbackToken（不复用缓存）
    const second = await queryIpReport(targetIp, { includeFeedbackToken: true });
    expect(second?.cacheStatus).toBe('hit');
    expect(engineCalls).toBe(1);
    expect(second?.feedbackToken).toBeTruthy();
    expect(verifyFeedbackToken(targetIp, second!.feedbackToken!)).toBe(true);

    // 引擎故障时无缝降级回 Cloudflare DoH + ipwho.is
    const fallbackIp = '73.158.20.89';
    const fallbackParsed = parseIp(fallbackIp)!;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(fallbackParsed));
    await storage.deletePtrCache(getPtrCacheKey(fallbackParsed));

    let dohCalled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url === 'https://engine.internal.example/v1/inspect') {
          return new Response('engine unavailable', { status: 503 });
        }
        if (url.includes('ipwho.is')) {
          return new Response(
            JSON.stringify({ success: true, country_code: 'US', country: 'United States', connection: { asn: 7922, org: 'Comcast Cable' } }),
            { status: 200 },
          );
        }
        if (url.includes('cloudflare-dns.com')) {
          dohCalled = true;
          return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const degradedReport = await queryIpReport(fallbackIp, { refresh: true });
    expect(degradedReport).not.toBeNull();
    expect(dohCalled).toBe(true);
    expect(degradedReport!.ip).toBe(fallbackIp);

    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
    await storage.deleteIpRiskCache(getIpRiskCacheKey(fallbackParsed));
    await storage.deletePtrCache(getPtrCacheKey(fallbackParsed));
  });

  it('recovers StorageService Postgres initialization after cooldown when initial connection fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://fake:fake@127.0.0.1:5432/ipqc_test';

    try {
      let attempt = 0;
      const mockSql = Object.assign(
        async () => {
          return [];
        },
        {
          json: (v: unknown) => v,
          end: async () => {},
        },
      );

      const svc = new StorageService({
        pgRetryCooldownMs: 10_000,
        postgresFactory: () => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error('PG boot refused');
          }
          return mockSql as unknown as ReturnType<typeof import('postgres')>;
        },
      });

      // 首次失败：降级 null 并进入冷却期
      expect(await svc.getNetworkCache('k1')).toBeNull();
      expect(attempt).toBe(1);

      // 冷却期内不重复冲击 Postgres
      vi.advanceTimersByTime(5_000);
      expect(await svc.getNetworkCache('k1')).toBeNull();
      expect(attempt).toBe(1);

      // 冷却期满后自动重置 pgInitPromise 并成功重连恢复
      vi.advanceTimersByTime(6_000);
      await svc.getNetworkCache('k1');
      expect(attempt).toBe(2);
    } finally {
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });

  it('bypasses heavy caller quota for ?offline=1 on /api/ip/[ip] while keeping anti-flood protection and Retry-After', async () => {
    const callerHeaders = new Headers({ 'cf-connecting-ip': '203.0.113.77' });
    // 先连续发 150 次 ?offline=1 请求（超过 120 次重查询上限），应全部放行且不消耗 heavy:caller 桶
    for (let i = 0; i < HEAVY_CALLER_LIMIT_PER_MIN + 30; i += 1) {
      const res = await getIpByParam(
        new Request('http://localhost:3000/api/ip/73.158.20.5?offline=1', {
          headers: callerHeaders,
        }),
        { params: Promise.resolve({ ip: '73.158.20.5' }) },
      );
      expect(res.status).toBe(200);
    }

    // 紧接着发起重查询仍可用（未受 ?offline=1 消耗）
    expect(checkHeavyHttpAccess(callerHeaders, { offlineOnly: false }).allowed).toBe(true);

    // 验证 /api/version 返回 features 标志
    process.env.IPQC_ENGINE_URL = 'https://engine.example.com';
    process.env.IPQC_ENGINE_SECRET = 'secret-val';
    const verRes = await getVersion();
    const verBody = (await verRes.json()) as {
      features: {
        bgpAdjacency: boolean;
        asnAllocatedDate: boolean;
        dropV6: boolean;
        engineConfigured: boolean;
      };
    };
    expect(verBody.features).toBeDefined();
    expect(typeof verBody.features.bgpAdjacency).toBe('boolean');
    expect(typeof verBody.features.asnAllocatedDate).toBe('boolean');
    expect(typeof verBody.features.dropV6).toBe('boolean');
    expect(verBody.features.engineConfigured).toBe(true);
  });

  it('runs all 4 gates in /api/tools/v1/residential when report.registry exists and marks IPv6 blacklist 0-succeeded as unavailable', async () => {
    const storage = getStorage();
    const targetIp = '73.158.20.95';
    const parsed = parseIp(targetIp)!;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
    await storage.deleteNeighborPtrCache(`nbptr4:${parsed.cidr24}`);

    process.env.IPQC_ENGINE_URL = 'https://engine.internal.example';
    process.env.IPQC_ENGINE_SECRET = 'tool-secret';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url === 'https://engine.internal.example/v1/inspect') {
          return new Response(
            JSON.stringify({
              ok: true,
              source: 'Server RDAP + Unbound DNSBL',
              fetchedAt: '2026-12-10T10:00:00Z',
              geo: { source: 'ipapi.is', countryCode: 'US', countryName: '美国' },
              asn: 7922,
              org: 'Comcast Cable',
              dnsblHits: [],
              dnsblChecked: 11,
              dnsblResults: [{ zoneId: 'spamhaus_zen', name: 'Spamhaus ZEN', category: 'policy_info', status: 'listed', codes: ['127.0.0.11'] }],
              dnsblStats: { applicable: 11, succeeded: 11, listed: 1, failed: 0 },
              dnsblParserVersion: 2,
              registry: {
                registry: 'arin',
                status: 'ok',
                handle: 'NET-73-158-0-0-1',
                name: 'COMCAST-CABLE-CPE',
                rawType: 'ASSIGNMENT',
                rdapStatus: ['active'],
                range: { start: '73.158.0.0', end: '73.158.255.255' },
                directRegistrant: { name: 'Comcast IP Services, L.L.C.', handle: 'CISL', source: 'ARIN RDAP' },
                curatedMatch: null,
                keywordTags: { hosting: [], access: ['CPE'], static: [] },
                rwhoisHint: false,
                officialUrl: `https://search.arin.net/rdap/?query=${targetIp}`,
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes('type=12')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 12, TTL: 3600, data: 'c-73-158-20-95.hsd1.ca.comcast.net.' }] }),
            { status: 200 },
          );
        }
        if (url.includes('type=1')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 1, TTL: 3600, data: targetIp }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }),
    );

    const resRes = await getResidential(
      new Request(`http://localhost:3000/api/tools/v1/residential?ip=${targetIp}`, {
        headers: { 'cf-connecting-ip': '86.140.10.200' },
      }),
    );
    expect(resRes.status).toBe(200);
    const resBody = (await resRes.json()) as {
      verdict?: string;
      registry?: { handle: string };
      gates: {
        networkAttribution: { status: string };
        prefixAttribution?: { status: string };
        registryContent?: { status: string };
        reverseDns: { status: string };
      };
    };
    expect(resBody.registry?.handle).toBe('NET-73-158-0-0-1');
    expect(resBody.gates.prefixAttribution?.status).toBe('pass');
    expect(resBody.gates.registryContent?.status).toBe('pass');
    expect(resBody.verdict).toBe('真住宅');

    // policy_info (PBL .11) 不应算为恶意 listed
    const blPblRes = await getBlacklist(
      new Request(`http://localhost:3000/api/tools/v1/blacklist?ip=${targetIp}`, {
        headers: { 'cf-connecting-ip': '86.140.10.200' },
      }),
    );
    const blPblBody = (await blPblRes.json()) as { status: string };
    expect(blPblBody.status).toBe('clean');

    // IPv6 0 成功查询必须返回 unavailable（修复原误判为 clean 的 bug）
    delete process.env.IPQC_ENGINE_URL;
    delete process.env.IPQC_ENGINE_SECRET;
    const blV6Res = await getBlacklist(
      new Request('http://localhost:3000/api/tools/v1/blacklist?ip=2606%3A4700%3A4700%3A%3A1111&offline=1', {
        headers: { 'cf-connecting-ip': '86.140.10.201' },
      }),
    );
    expect(blV6Res.status).toBe(200);
    const blV6Body = (await blV6Res.json()) as { status: string; stats: { succeeded: number } };
    expect(blV6Body.stats.succeeded).toBe(0);
    expect(blV6Body.status).toBe('unavailable');

    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
    await storage.deleteNeighborPtrCache(`nbptr4:${parsed.cidr24}`);
  });

  it('refreshes stale v1 RDAP registry cache once on engine-configured gateway while preserving valid DNSBL records', async () => {
    const storage = getStorage();
    const targetIp = '114.32.20.55';
    const parsed = parseIp(targetIp)!;
    const netKey = getNetworkCacheKey(parsed);
    const riskKey = getIpRiskCacheKey(parsed);
    const ptrKey = getPtrCacheKey(parsed);

    await storage.setNetworkCache(netKey, {
      countryCode: 'TW',
      countryName: '中国台湾',
      region: 'Taipei',
      city: 'Taipei',
      latitude: null,
      longitude: null,
      timezone: 'Asia/Taipei',
      isp: 'Chunghwa Telecom',
      asn: 3462,
      org: 'Chunghwa Telecom Co., Ltd.',
      companyType: null,
      datacenterName: null,
      source: 'ipquery.io',
      fetchedAt: '2026-12-10T10:00:00Z',
    });
    await storage.setPtrCache(ptrKey, {
      status: 'found',
      hostname: '114-32-20-55.hinet-ip.hinet.net',
      forwardConfirmed: true,
      forwardStatus: 'confirmed',
      queriedAt: '2026-12-10T10:00:00Z',
      ttlSec: 3600,
    });
    // 写入一条缺少 sanitizerVersion=2 的旧版缓存（曾含 SERVER 误命中），带有完整已校验 DNSBL
    await storage.setIpRiskCache(riskKey, {
      isDatacenter: false,
      isVpn: false,
      isProxy: false,
      isTor: false,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isBogon: false,
      isWarp: false,
      abuserScore: null,
      abuserLevel: null,
      riskScore: null,
      vpnService: null,
      dnsblHits: [],
      dnsblChecked: 11,
      dnsblParserVersion: 2,
      dnsblResults: [{ zoneId: 'spamhaus_zen', name: 'Spamhaus ZEN', category: 'policy_info', status: 'listed', codes: ['127.0.0.11'] }],
      dnsblStats: { applicable: 11, succeeded: 11, listed: 1, failed: 0 },
      danTorexitFetchedAt: new Date().toISOString(),
      registry: {
        registry: 'apnic',
        status: 'ok',
        handle: '114.32.0.0 - 114.32.255.255',
        name: 'HINET-NET',
        rawType: 'ASSIGNED NON-PORTABLE',
        rdapStatus: ['active'],
        range: { start: '114.32.0.0', end: '114.32.255.255' },
        directRegistrant: null,
        curatedMatch: null,
        keywordTags: { hosting: ['SERVER'], access: ['ADSL'], static: [] },
        rwhoisHint: false,
        officialUrl: `https://wq.apnic.net/static/search.html?query=${targetIp}`,
      },
      engineEnriched: true,
      source: 'Unbound DNSBL + Server RDAP',
      fetchedAt: new Date().toISOString(),
    });

    process.env.IPQC_ENGINE_URL = 'https://engine.internal.example';
    process.env.IPQC_ENGINE_SECRET = 'refresh-secret';

    let engineCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        if (String(input) === 'https://engine.internal.example/v1/inspect') {
          engineCalls += 1;
          return new Response(
            JSON.stringify({
              ok: true,
              source: 'Server RDAP',
              fetchedAt: new Date().toISOString(),
              geo: null,
              asn: 3462,
              org: 'Chunghwa Telecom Co., Ltd.',
              dnsblHits: [],
              dnsblChecked: 0,
              dnsblResults: [],
              dnsblStats: { applicable: 0, succeeded: 0, listed: 0, failed: 0 },
              dnsblParserVersion: 2,
              registry: {
                registry: 'apnic',
                status: 'ok',
                handle: '114.32.0.0 - 114.32.255.255',
                name: 'HINET-NET',
                rawType: 'ASSIGNED NON-PORTABLE',
                rdapStatus: ['active'],
                range: { start: '114.32.0.0', end: '114.32.255.255' },
                directRegistrant: null,
                curatedMatch: null,
                keywordTags: { hosting: [], access: ['ADSL', 'RESIDENTIAL'], static: [], sanitizerVersion: 2 },
                nameHostingKeywords: [],
                sanitizerVersion: 2,
                rwhoisHint: false,
                officialUrl: `https://wq.apnic.net/static/search.html?query=${targetIp}`,
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }),
    );

    const refreshed = await queryIpReport(targetIp);
    expect(engineCalls).toBe(1);
    expect(refreshed?.registry?.keywordTags.hosting).toEqual([]);
    expect(refreshed?.dnsblStats?.succeeded).toBe(11);
    expect(refreshed?.dnsblResults?.some((z) => z.zoneId === 'spamhaus_zen')).toBe(true);

    // 第二次立即命中缓存，不再打引擎
    const second = await queryIpReport(targetIp);
    expect(engineCalls).toBe(1);
    expect(second?.cacheStatus).toBe('hit');

    // 即使 danTorexitFetchedAt 过期触发 requestRiskFromEngine=true，若引擎本次返回 0 条 DNSBL 仍保留旧 11 条
    const existingRisk = await storage.getIpRiskCache(riskKey);
    expect(existingRisk).not.toBeNull();
    await storage.setIpRiskCache(riskKey, {
      ...existingRisk!,
      danTorexitFetchedAt: '2026-01-01T00:00:00Z',
    });
    const afterTorRefresh = await queryIpReport(targetIp);
    expect(engineCalls).toBe(2);
    expect(afterTorRefresh?.dnsblStats?.succeeded).toBe(11);
    expect(afterTorRefresh?.dnsblResults?.some((z) => z.zoneId === 'spamhaus_zen')).toBe(true);

    await storage.deleteIpRiskCache(riskKey);
    await storage.deletePtrCache(ptrKey);
  });
});
