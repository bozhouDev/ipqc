import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getNeighborPtr } from '@/app/api/ip/neighbors/route';
import { GET as getIp } from '@/app/api/ip/route';
import type { RangeIndexV4 } from '@/lib/datasets/binary-format';
import { ipv4ToInt, parseIp } from '@/lib/datasets/ip-utils';
import { resetHeavyGuardForTest } from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  FIXED_NEIGHBOR_SAMPLE_OCTETS,
  pickFixedSampleOctets,
  resolveNeighborAllocationBounds,
  sampleNeighborPtr,
} from '@/lib/server/neighbor-ptr';
import {
  extractPtrKeywordHits,
  extractPtrTemplate,
} from '@/lib/server/ptr-template';
import { clearRateLimitBuckets } from '@/lib/server/security';
import { StorageService } from '@/lib/server/storage';
import type { IpReport, NeighborPtrSummary } from '@/types/ipqc';

function makeRangeIndex(
  entries: Array<{ startIp: string; endIp: string; value: number }>,
): RangeIndexV4 {
  return {
    count: entries.length,
    starts: Uint32Array.from(entries.map((e) => ipv4ToInt(e.startIp)!)),
    ends: Uint32Array.from(entries.map((e) => ipv4ToInt(e.endIp)!)),
    values: Uint32Array.from(entries.map((e) => e.value)),
  };
}

describe('PTR template normalization & keyword boundary extraction', () => {
  it('normalizes reliably embedded decimal IPv4 templates without fabricating hex or unseparated digits', () => {
    expect(
      extractPtrTemplate({
        ip: '73.158.20.5',
        version: 4,
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        asn: 7922,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('c-{ip}.hsd1.ca.comcast.net');

    expect(
      extractPtrTemplate({
        ip: '86.140.10.5',
        version: 4,
        hostname: 'host86-140-10-5.range86-140.btcentralplus.com',
        asn: 2856,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('host-{ip}.range.btcentralplus.com');

    expect(
      extractPtrTemplate({
        ip: '71.80.40.7',
        version: 4,
        hostname: 'syn-071-080-040-007.res.spectrum.com',
        asn: 20115,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('syn-{ip}.res.spectrum.com');

    expect(
      extractPtrTemplate({
        ip: '73.158.20.5',
        version: 4,
        hostname: '5.20.158.73.dsl.example.com',
        forwardConfirmed: true,
      }),
    ).toBe('{ip}.dsl.example.com');

    // 十六进制与定长无分隔数字：仅在已核验域名后缀下返回 *.suffix，未核验则返回 null
    expect(
      extractPtrTemplate({
        ip: '84.132.10.5',
        version: 4,
        hostname: 'p54840a05.dip0.t-ipconnect.de',
        asn: 3320,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('*.dip0.t-ipconnect.de');

    expect(
      extractPtrTemplate({
        ip: '84.132.10.5',
        version: 4,
        hostname: 'p54840a05.dip0.t-ipconnect.de',
        asn: 3320,
        forwardConfirmed: false,
      }),
    ).toBeNull();

    expect(
      extractPtrTemplate({
        ip: '114.20.1.1',
        version: 4,
        hostname: 'KD114020001001.ppp.prin.ne.jp',
        asn: 2516,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('*.ppp.prin.ne.jp');

    expect(
      extractPtrTemplate({
        ip: '203.0.5.5',
        version: 4,
        hostname: 'wtsak005005.netvigator.com',
        asn: 4760,
        forwardConfirmed: true,
        ownershipVerified: true,
      }),
    ).toBe('*.netvigator.com');

    expect(
      extractPtrTemplate({
        ip: '84.132.10.5',
        version: 4,
        hostname: 'p54840a05.unknown-isp.example',
        forwardConfirmed: true,
      }),
    ).toBeNull();

    // 伪造 PTR（内嵌他人 IP）不匹配目标 IP 且未核验域名 -> null
    expect(
      extractPtrTemplate({
        ip: '45.76.1.1',
        version: 4,
        hostname: 'p54840a05.evilcomcast.net',
        asn: 7922,
        forwardConfirmed: true,
      }),
    ).toBeNull();
  });

  it('extracts keywordHits on strict DNS label / hyphen boundaries and rejects substring spoofs', () => {
    expect(extractPtrKeywordHits('c-73-158-20-5.hsd1.ca.comcast.net')).toEqual({
      hosting: [],
      staticBusiness: [],
      access: ['hsd'],
    });

    expect(extractPtrKeywordHits('adsl-99-50-20-9.dsl.pltn13.sbcglobal.net')).toEqual({
      hosting: [],
      staticBusiness: [],
      access: ['adsl', 'dsl'],
    });

    expect(extractPtrKeywordHits('vps10.colo.your-server.de')).toEqual({
      hosting: ['vps', 'colo', 'server'],
      staticBusiness: [],
      access: [],
    });

    expect(extractPtrKeywordHits('static-1-2-3-4.biz.example.com')).toEqual({
      hosting: [],
      staticBusiness: ['static', 'biz'],
      access: [],
    });

    // 子串欺骗拒绝：cloudless / homestead / staticly / residental / dslab 均不得误命中
    expect(extractPtrKeywordHits('mycloudless.homestead.staticly.dslab.example.com')).toEqual({
      hosting: [],
      staticBusiness: [],
      access: [],
    });
  });

  it('populates PtrInfo.template and keywordHits without changing ipType or score, and omits neighborPtr on /api/ip', async () => {
    clearRateLimitBuckets();
    resetHeavyGuardForTest();

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('type=12')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 12, TTL: 3600, data: 'c-73-158-20-5.hsd1.ca.comcast.net.' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('type=1') && url.includes('comcast.net')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, TTL: 3600, data: '73.158.20.5' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('ipwho.is')) {
        return new Response(
          JSON.stringify({
            success: true,
            country_code: 'US',
            country: 'United States',
            connection: { asn: 7922, org: 'Comcast Cable' },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await getIp(
      new Request('http://localhost:3000/api/ip?ip=73.158.20.5&refresh=1'),
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as IpReport;
    expect(report.ipType).toBe('residential');
    expect(report.score.value).toBe(100);
    expect(report.ptr?.template).toBe('c-{ip}.hsd1.ca.comcast.net');
    expect(report.ptr?.keywordHits).toEqual({
      hosting: [],
      staticBusiness: [],
      access: ['hsd'],
    });
    // 普通 /api/ip 首屏绝不自动跑邻居 PTR 抽样
    expect(report.neighborPtr).toBeUndefined();
    void queryIpReport;
  });
});

describe('Neighbor PTR on-demand sampling, sub-/24 boundaries & zero-hostname caching', () => {
  let tmpDir: string;
  let prevCacheDir: string | undefined;

  beforeEach(() => {
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-nbptr-'));
    prevCacheDir = process.env.IPQC_CACHE_DIR;
    process.env.IPQC_CACHE_DIR = tmpDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
    else process.env.IPQC_CACHE_DIR = prevCacheDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns applicable=false for IPv6 without issuing DoH requests', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);

    const res = await getNeighborPtr(
      new Request('http://localhost:3000/api/ip/neighbors?ip=2606:4700:4700::1111'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const body = (await res.json()) as NeighborPtrSummary;
    expect(body).toMatchObject({
      applicable: false,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('respects sub-/24 asn-v4 / reg-v4 boundaries and excludes network & broadcast addresses', async () => {
    // 分配段 95.31.18.64/26 (.64..127)，reg 范围 .0..255 -> 有效主机仅 .65..126
    const asnIndex = makeRangeIndex([
      { startIp: '95.31.18.64', endIp: '95.31.18.127', value: 7922 },
    ]);
    const regIndex = makeRangeIndex([
      { startIp: '95.31.18.0', endIp: '95.31.18.255', value: 1 },
    ]);

    const parsed = parseIp('95.31.18.80')!;
    const bounds = resolveNeighborAllocationBounds(parsed, asnIndex, regIndex)!;
    expect(bounds.usableStartOctet).toBe(65);
    expect(bounds.usableEndOctet).toBe(126);
    expect(bounds.hasUsableNeighbors).toBe(true);

    const sampleOctets = pickFixedSampleOctets(
      bounds.usableStartOctet,
      bounds.usableEndOctet,
    );
    expect(sampleOctets.length).toBe(8);
    for (const o of sampleOctets) {
      expect(o).toBeGreaterThanOrEqual(65);
      expect(o).toBeLessThanOrEqual(126);
    }
    expect(sampleOctets).not.toContain(64);
    expect(sampleOctets).not.toContain(127);

    // /31 或 /32 分配段：排除网络/广播后无可用邻居主机位
    const tinyAsn = makeRangeIndex([
      { startIp: '95.31.18.10', endIp: '95.31.18.11', value: 7922 },
    ]);
    const tinyStorage = new StorageService();
    const tinySummary = await sampleNeighborPtr(parseIp('95.31.18.10')!, {
      asnIndex: tinyAsn,
      regIndex,
      storage: tinyStorage,
      targetPtr: {
        status: 'nxdomain',
        hostname: null,
        forwardConfirmed: false,
        ownershipVerified: false,
      },
    });
    expect(tinySummary.applicable).toBe(false);
    expect(tinySummary.sampled).toBe(0);
  });

  it('caches normalized template distribution by /24 without raw hostnames and dynamically excludes target IP when in fixed sample points', async () => {
    const storage = new StorageService();
    const asnIndex = makeRangeIndex([
      { startIp: '73.158.0.0', endIp: '73.158.255.255', value: 7922 },
    ]);
    const regIndex = makeRangeIndex([
      { startIp: '73.0.0.0', endIp: '73.255.255.255', value: 1 },
    ]);

    const queriedOctets: number[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const qname = new URL(url).searchParams.get('name') ?? '';
      const m = /^(\d+)\.20\.158\.73\.in-addr\.arpa$/i.exec(qname);
      if (!m) {
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }
      const octet = Number(m[1]);
      queriedOctets.push(octet);
      if (octet === 250) {
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          Status: 0,
          Answer: [
            {
              type: 12,
              TTL: 3600,
              data: `c-73-158-20-${octet}.hsd1.ca.comcast.net.`,
            },
          ],
        }),
        { status: 200 },
      );
    };

    // 目标 1：73.158.20.5（不在固定抽样点 [1,10,25,50,100,150,200,250] 内）
    const summary5 = await sampleNeighborPtr('73.158.20.5', {
      asnIndex,
      regIndex,
      storage,
      fetchImpl: fetchMock,
      targetPtr: {
        status: 'found',
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
        template: 'c-{ip}.hsd1.ca.comcast.net',
      },
    });
    expect(queriedOctets.sort((a, b) => a - b)).toEqual([...FIXED_NEIGHBOR_SAMPLE_OCTETS]);
    expect(summary5).toEqual({
      applicable: true,
      sampled: 8,
      found: 7,
      sameTemplate: 7,
      template: 'c-{ip}.hsd1.ca.comcast.net',
      cidr24: '73.158.20.0/24',
      cached: false,
    });

    // 目标 2：73.158.20.10（恰好落在固定抽样点位 10 内）-> 命中 7 天缓存且自动剔除自身
    queriedOctets.length = 0;
    const summary10 = await sampleNeighborPtr('73.158.20.10', {
      asnIndex,
      regIndex,
      storage,
      fetchImpl: fetchMock,
      targetPtr: {
        status: 'found',
        hostname: 'c-73-158-20-10.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
        template: 'c-{ip}.hsd1.ca.comcast.net',
      },
    });
    expect(queriedOctets).toEqual([]);
    expect(summary10).toEqual({
      applicable: true,
      sampled: 7,
      found: 6,
      sameTemplate: 6,
      template: 'c-{ip}.hsd1.ca.comcast.net',
      cidr24: '73.158.20.0/24',
      cached: true,
    });

    // 验证缓存绝不存任何原始邻居主机名，且拒绝带原始主机名的脏记录
    const cachedRec = await storage.getNeighborPtrCache('nbptr4:73.158.20.0/24');
    expect(cachedRec).not.toBeNull();
    const serialized = JSON.stringify(cachedRec);
    expect(serialized).not.toContain('73-158-20-1');
    expect(serialized).not.toContain('73-158-20-10');
    expect(serialized).not.toContain('hostname');

    await storage.setNeighborPtrCache('nbptr4:73.158.99.0/24', {
      cidr24: '73.158.99.0/24',
      usableStartOctet: 1,
      usableEndOctet: 254,
      sampledCount: 1,
      foundCount: 1,
      templateCounts: { 'c-73-158-99-1.hsd1.ca.comcast.net': 1 },
      points: [{ octet: 1, status: 'found', template: 'c-73-158-99-1.hsd1.ca.comcast.net' }],
      queriedAt: new Date().toISOString(),
    });
    expect(await storage.getNeighborPtrCache('nbptr4:73.158.99.0/24')).toBeNull();

    // 验证 7 天 TTL 与 LRU 淘汰（>5000 条淘汰最旧条目）
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
    const ttlStorage = new StorageService();
    await ttlStorage.setNeighborPtrCache('nbptr4:73.158.1.0/24', {
      cidr24: '73.158.1.0/24',
      usableStartOctet: 1,
      usableEndOctet: 254,
      sampledCount: 1,
      foundCount: 1,
      templateCounts: { 'c-{ip}.hsd1.ca.comcast.net': 1 },
      points: [{ octet: 1, status: 'found', template: 'c-{ip}.hsd1.ca.comcast.net' }],
      queriedAt: '2026-12-10T00:00:00.000Z',
    });
    vi.advanceTimersByTime(6 * 24 * 60 * 60 * 1000);
    expect(await ttlStorage.getNeighborPtrCache('nbptr4:73.158.1.0/24')).not.toBeNull();
    vi.advanceTimersByTime(2 * 24 * 60 * 60 * 1000);
    expect(await ttlStorage.getNeighborPtrCache('nbptr4:73.158.1.0/24')).toBeNull();
    vi.useRealTimers();

    const lruStorage = new StorageService();
    for (let i = 0; i < 5010; i += 1) {
      const b = Math.floor(i / 256);
      const c = i % 256;
      await lruStorage.setNeighborPtrCache(`nbptr4:11.${b}.${c}.0/24`, {
        cidr24: `11.${b}.${c}.0/24`,
        usableStartOctet: 1,
        usableEndOctet: 254,
        sampledCount: 1,
        foundCount: 0,
        templateCounts: {},
        points: [{ octet: 1, status: 'nxdomain', template: null }],
        queriedAt: new Date().toISOString(),
      });
    }
    expect(await lruStorage.getNeighborPtrCache('nbptr4:11.0.0.0/24')).toBeNull();
    expect(await lruStorage.getNeighborPtrCache('nbptr4:11.19.145.0/24')).not.toBeNull();
  });
});
