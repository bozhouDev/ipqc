import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKBONE_TRANSIT_ASNS,
} from '@/lib/datasets/asn-classify';
import {
  getIpRiskCacheKey,
  getPtrCacheKey,
  ipToReverseArpaName,
  parseIp,
  type ParsedIp,
} from '@/lib/datasets/ip-utils';
import {
  ASN_PTR_OWNERSHIP_RULES,
  evaluatePtrResidentialEvidence,
  matchesDnsLabelSuffix,
} from '@/lib/datasets/ptr-ownership';
import { queryIpReport } from '@/lib/server/ip-service';
import { resetDnsblBackoffState } from '@/lib/server/online-sources';
import { lookupPtrWithCache, queryPtrViaDoh } from '@/lib/server/ptr';
import { DNSBL_ZONES_META } from '@/lib/scoring/rules-metadata';
import { getStorage, StorageService, type PtrCacheRecord } from '@/lib/server/storage';

describe('ip-utils PTR helpers', () => {
  it('converts IPv4 and IPv6 addresses to reverse ARPA names and rejects invalid inputs', () => {
    const v4 = parseIp('73.158.20.5')!;
    expect(ipToReverseArpaName(v4)).toBe('5.20.158.73.in-addr.arpa');

    const mapped = parseIp('::ffff:73.158.20.5')!;
    expect(ipToReverseArpaName(mapped)).toBe('5.20.158.73.in-addr.arpa');

    const v6 = parseIp('2606:4700:4700::1111')!;
    expect(ipToReverseArpaName(v6)).toBe(
      '1.1.1.1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.7.4.0.0.7.4.6.0.6.2.ip6.arpa',
    );

    const invalidParsed: ParsedIp = {
      normalized: 'invalid',
      version: 4,
      ipv4Int: null,
      ipv6Hi: null,
      ipv6Lo: null,
      isPrivate: false,
      isBogon: false,
      cidr24: null,
      cidr48: null,
      cidr64: null,
    };
    expect(ipToReverseArpaName(invalidParsed)).toBeNull();

    const invalidV6: ParsedIp = {
      normalized: '::',
      version: 6,
      ipv4Int: null,
      ipv6Hi: null,
      ipv6Lo: null,
      isPrivate: true,
      isBogon: true,
      cidr24: null,
      cidr48: null,
      cidr64: null,
    };
    expect(ipToReverseArpaName(invalidV6)).toBeNull();
  });

  it('uses full 128-bit normalized IP for IPv6 PTR cache keys instead of /64 prefix', () => {
    const a = parseIp('2606:4700:4700::1111')!;
    const b = parseIp('2606:4700:4700::1001')!;
    // Risk cache shares /64 for IPv6, whereas PTR cache MUST stay distinct per host
    expect(getIpRiskCacheKey(a)).toBe(getIpRiskCacheKey(b));
    expect(getPtrCacheKey(a)).toBe('ptr6:2606:4700:4700::1111');
    expect(getPtrCacheKey(b)).toBe('ptr6:2606:4700:4700::1001');
    expect(getPtrCacheKey(a)).not.toBe(getPtrCacheKey(b));

    const v4 = parseIp('67.223.196.10')!;
    expect(getPtrCacheKey(v4)).toBe('ptr4:67.223.196.10');
  });
});

describe('ASN PTR ownership table & label/fragment validation', () => {
  it('enforces strict DNS label boundaries and rejects substring spoofs', () => {
    expect(matchesDnsLabelSuffix('c-73-158-20-5.hsd1.ca.comcast.net', 'comcast.net')).toBe(true);
    expect(matchesDnsLabelSuffix('C-73-158-20-5.HSD1.CA.COMCAST.NET.', 'comcast.net')).toBe(true);
    expect(matchesDnsLabelSuffix('evilcomcast.net', 'comcast.net')).toBe(false);
    expect(matchesDnsLabelSuffix('host.evilcomcast.net', 'comcast.net')).toBe(false);
    expect(matchesDnsLabelSuffix('comcast.net.evil.org', 'comcast.net')).toBe(false);
  });

  it('excludes every BACKBONE_TRANSIT_ASNS entry and never upgrades backbone ASNs', () => {
    for (const backboneAsnStr of Object.keys(BACKBONE_TRANSIT_ASNS)) {
      const asn = Number(backboneAsnStr);
      expect(ASN_PTR_OWNERSHIP_RULES[asn]).toBeUndefined();
      const res = evaluatePtrResidentialEvidence(asn, 'c-73-158-20-5.hsd1.ca.comcast.net', true);
      expect(res.ownershipVerified).toBe(false);
    }
  });

  it('requires forwardConfirmed=true and rejects infrastructure/router/mail/server tokens', () => {
    expect(
      evaluatePtrResidentialEvidence(11339, '67-223-196-10.haxtuntel.net', false).ownershipVerified,
    ).toBe(false);

    expect(
      evaluatePtrResidentialEvidence(11339, '67-223-196-10.haxtuntel.net', true).ownershipVerified,
    ).toBe(true);
    expect(
      evaluatePtrResidentialEvidence(12322, 'c5850-a2-1-62-147-0-10.dial.proxad.net', true)
        .ownershipVerified,
    ).toBe(true);
    expect(
      evaluatePtrResidentialEvidence(4713, 'i27-114-0-5.s41.a013.ap.plala.or.jp', true)
        .ownershipVerified,
    ).toBe(true);

    const infraHosts = [
      'ns1.haxtuntel.net',
      'dns.haxtuntel.net',
      'mx01.proxad.net',
      'mail.haxtuntel.net',
      'smtp-out.comcast.net',
      'imap.comcast.net',
      'pop3.proxad.net',
      'cr1.comcast.net',
      'er2.proxad.net',
      'core-1.haxtuntel.net',
      'gw1.haxtuntel.net',
      'gateway.comcast.net',
      'router.haxtuntel.net',
      'br1.comcast.net',
      'pe1.proxad.net',
      'ce2.comcast.net',
      'vassun.comcast.net',
      'colo.haxtuntel.net',
      'vps-10.haxtuntel.net',
      'kvm1.proxad.net',
      'dedi.proxad.net',
      'server1.haxtuntel.net',
      'cloud.comcast.net',
    ];
    for (const host of infraHosts) {
      const asn = host.endsWith('proxad.net')
        ? 12322
        : host.endsWith('comcast.net')
          ? 7922
          : 11339;
      expect(
        evaluatePtrResidentialEvidence(asn, host, true).ownershipVerified,
        `expected infra host ${host} to be rejected`,
      ).toBe(false);
    }
  });

  it('rejects isolated bb/res/host/static fragments unless matching concrete subscriber patterns', () => {
    const bareFragments = [
      { asn: 11339, host: 'static-1-2.haxtuntel.net' },
      { asn: 7922, host: 'static.comcast.net' },
      { asn: 11339, host: 'bb.haxtuntel.net' },
      { asn: 7922, host: 'bb-1-2.comcast.net' },
      { asn: 11339, host: 'host.haxtuntel.net' },
      { asn: 7922, host: 'host-1-2.comcast.net' },
      { asn: 20115, host: 'res.rr.com' },
      { asn: 20115, host: 'res-1-2.charter.com' },
      { asn: 9506, host: 'bb.singnet.com.sg' },
      { asn: 2856, host: 'host.btcentralplus.com' },
    ];
    for (const { asn, host } of bareFragments) {
      expect(
        evaluatePtrResidentialEvidence(asn, host, true).ownershipVerified,
        `expected bare fragment ${host} to be rejected`,
      ).toBe(false);
    }

    // Concrete subscriber residential patterns from verified ISPs MUST pass
    expect(
      evaluatePtrResidentialEvidence(20115, 'syn-071-080-040-007.res.spectrum.com', true)
        .ownershipVerified,
    ).toBe(true);
    expect(
      evaluatePtrResidentialEvidence(20115, 'cpe-71-80-40-7.socal.res.rr.com', true)
        .ownershipVerified,
    ).toBe(true);
    expect(
      evaluatePtrResidentialEvidence(2856, 'host86-140-10-5.range86-140.btcentralplus.com', true)
        .ownershipVerified,
    ).toBe(true);
    expect(
      evaluatePtrResidentialEvidence(9506, 'bb116-14-10-5.singnet.com.sg', true)
        .ownershipVerified,
    ).toBe(true);
  });
});

describe('Cloudflare DoH PTR/FCrDNS resolver & full-IP cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('distinguishes all 4 PTR statuses and verifies forward A/AAAA FCrDNS canonically', async () => {
    // 1. not_queried for private IP (no network calls)
    const privFetch = vi.fn<typeof fetch>();
    const privRes = await queryPtrViaDoh(parseIp('192.168.1.1')!, { fetchImpl: privFetch });
    expect(privRes.status).toBe('not_queried');
    expect(privRes.hostname).toBeNull();
    expect(privRes.forwardConfirmed).toBe(false);
    expect(privFetch).not.toHaveBeenCalled();

    // 2. found + FCrDNS pass (IPv4)
    const foundPassFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('type=12')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 12, TTL: 3600, data: '67-223-196-10.HAXTUNTEL.NET.' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('type=1') && url.includes('67-223-196-10.haxtuntel.net')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, TTL: 3600, data: '67.223.196.10' }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
    const foundPass = await queryPtrViaDoh(parseIp('67.223.196.10')!, {
      fetchImpl: foundPassFetch,
    });
    expect(foundPass.status).toBe('found');
    expect(foundPass.hostname).toBe('67-223-196-10.haxtuntel.net');
    expect(foundPass.forwardConfirmed).toBe(true);

    // 3. found + FCrDNS spoof failure (PTR points to victim domain whose A record points elsewhere)
    const spoofFetch: typeof fetch = async (input) => {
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
      return new Response(
        JSON.stringify({
          Status: 0,
          Answer: [{ type: 1, TTL: 3600, data: '73.158.20.99' }],
        }),
        { status: 200 },
      );
    };
    const spoofRes = await queryPtrViaDoh(parseIp('45.76.1.1')!, { fetchImpl: spoofFetch });
    expect(spoofRes.status).toBe('found');
    expect(spoofRes.hostname).toBe('c-73-158-20-5.hsd1.ca.comcast.net');
    expect(spoofRes.forwardConfirmed).toBe(false);

    // 4. found + IPv6 canonical AAAA comparison
    const v6Fetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('type=12')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 12, TTL: 1800, data: 'one.one.one.one.' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('type=28')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 28, TTL: 1800, data: '2606:4700:4700:0:0:0:0:1111' }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
    const v6Res = await queryPtrViaDoh(parseIp('2606:4700:4700::1111')!, {
      fetchImpl: v6Fetch,
    });
    expect(v6Res.status).toBe('found');
    expect(v6Res.hostname).toBe('one.one.one.one');
    expect(v6Res.forwardConfirmed).toBe(true);

    // 5. nxdomain (Status=3)
    const nxRes = await queryPtrViaDoh(parseIp('1.11.20.10')!, {
      fetchImpl: async () => new Response(JSON.stringify({ Status: 3 }), { status: 200 }),
    });
    expect(nxRes.status).toBe('nxdomain');
    expect(nxRes.hostname).toBeNull();
    expect(nxRes.forwardConfirmed).toBe(false);

    // 6. error (SERVFAIL Status=2 or network failure)
    const servfailRes = await queryPtrViaDoh(parseIp('1.11.20.10')!, {
      fetchImpl: async () => new Response(JSON.stringify({ Status: 2 }), { status: 200 }),
    });
    expect(servfailRes.status).toBe('error');

    const netErrRes = await queryPtrViaDoh(parseIp('1.11.20.10')!, {
      fetchImpl: async () => {
        throw new Error('timeout');
      },
    });
    expect(netErrRes.status).toBe('error');
  });

  it('caches distinct /64 IPv6 hosts separately, rejects legacy incomplete records without queriedAt, and never long-caches errors', async () => {
    const storage = getStorage();
    const v6a = parseIp('2606:4700:4700::1111')!;
    const v6b = parseIp('2606:4700:4700::1001')!;
    const keyA = getPtrCacheKey(v6a);
    const keyB = getPtrCacheKey(v6b);

    await storage.deletePtrCache(keyA);
    await storage.deletePtrCache(keyB);

    await storage.setPtrCache(keyA, {
      status: 'found',
      hostname: 'one.one.one.one',
      forwardConfirmed: true,
      queriedAt: '2026-12-09T00:00:00.000Z',
      ttlSec: 3600,
    });
    await storage.setPtrCache(keyB, {
      status: 'found',
      hostname: 'dns.cloudflare.com',
      forwardConfirmed: true,
      queriedAt: '2026-12-09T00:00:00.000Z',
      ttlSec: 3600,
    });

    const gotA = await storage.getPtrCache(keyA);
    const gotB = await storage.getPtrCache(keyB);
    expect(gotA?.hostname).toBe('one.one.one.one');
    expect(gotB?.hostname).toBe('dns.cloudflare.com');

    // Incomplete legacy cache record missing queriedAt MUST be treated as cache miss
    const legacyKey = getPtrCacheKey(parseIp('67.223.196.10')!);
    const legacyBadRecord = {
      status: 'found',
      hostname: '67-223-196-10.haxtuntel.net',
      forwardConfirmed: true,
      ttlSec: 3600,
    } as unknown as PtrCacheRecord;
    (
      storage as unknown as {
        ptrMem: Map<string, { value: PtrCacheRecord; expiresAt: number }>;
      }
    ).ptrMem.set(legacyKey, {
      value: legacyBadRecord,
      expiresAt: Date.now() + 3600_000,
    });
    expect(await storage.getPtrCache(legacyKey)).toBeNull();

    // Error status MUST NOT be cached
    const errIp = parseIp('1.11.20.99')!;
    const errKey = getPtrCacheKey(errIp);
    await storage.deletePtrCache(errKey);
    await storage.setPtrCache(errKey, {
      status: 'error',
      hostname: null,
      forwardConfirmed: false,
      queriedAt: '2026-12-09T00:00:00.000Z',
      ttlSec: 3600,
    });
    expect(await storage.getPtrCache(errKey)).toBeNull();

    // lookupPtrWithCache retries after an error instead of returning a stale cached error
    let callCount = 0;
    const retryFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ Status: 2 }), { status: 200 });
      }
      if (url.includes('type=12')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 12, TTL: 3600, data: '1-11-20-99.haxtuntel.net.' }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          Status: 0,
          Answer: [{ type: 1, TTL: 3600, data: '1.11.20.99' }],
        }),
        { status: 200 },
      );
    };

    const first = await lookupPtrWithCache(errIp, { fetchImpl: retryFetch, storage });
    expect(first.ptr.status).toBe('error');
    expect(first.cacheHit).toBe(false);

    const second = await lookupPtrWithCache(errIp, { fetchImpl: retryFetch, storage });
    expect(second.ptr.status).toBe('found');
    expect(second.ptr.forwardConfirmed).toBe(true);
    expect(second.cacheHit).toBe(false);

    const third = await lookupPtrWithCache(errIp, { fetchImpl: retryFetch, storage });
    expect(third.ptr.status).toBe('found');
    expect(third.cacheHit).toBe(true);

    await storage.deletePtrCache(keyA);
    await storage.deletePtrCache(keyB);
    await storage.deletePtrCache(errKey);

    // Persisted JSON file legacy PTR entry missing queriedAt MUST be rejected on load
    const tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-ptr-json-'));
    const prevCacheDir = process.env.IPQC_CACHE_DIR;
    process.env.IPQC_CACHE_DIR = tmpCacheDir;
    try {
      const storeFile = path.join(tmpCacheDir, 'ipqc-store.json');
      fs.writeFileSync(
        storeFile,
        JSON.stringify({
          networkCache: {},
          riskCache: {},
          ptrCache: {
            'ptr4:67.223.196.10': {
              value: {
                status: 'found',
                hostname: '67-223-196-10.haxtuntel.net',
                forwardConfirmed: true,
                ttlSec: 3600,
              },
              expiresAt: Date.now() + 3600_000,
            },
            'ptr4:73.158.20.5': {
              value: {
                status: 'found',
                hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
                forwardConfirmed: true,
                queriedAt: '2026-12-09T00:00:00.000Z',
                ttlSec: 3600,
              },
              expiresAt: Date.now() + 3600_000,
            },
          },
          feedback: [],
        }),
      );
      const isolatedStorage = new StorageService();
      expect(await isolatedStorage.getPtrCache('ptr4:67.223.196.10')).toBeNull();
      expect((await isolatedStorage.getPtrCache('ptr4:73.158.20.5'))?.hostname).toBe(
        'c-73-158-20-5.hsd1.ca.comcast.net',
      );
    } finally {
      if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
      else process.env.IPQC_CACHE_DIR = prevCacheDir;
      fs.rmSync(tmpCacheDir, { recursive: true, force: true });
    }
  });

  it('skips PTR when offlineOnly=true in queryIpReport and keeps offline fallback when PTR fails', async () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-ptr-cache-'));
    const prevCacheDir = process.env.IPQC_CACHE_DIR;
    process.env.IPQC_CACHE_DIR = tmpCache;

    try {
      const fetchSpy = vi.fn<typeof fetch>(async () => {
        throw new Error('network disabled');
      });
      vi.stubGlobal('fetch', fetchSpy);

      const offlineReport = await queryIpReport('73.158.20.5', { offlineOnly: true });
      expect(offlineReport).not.toBeNull();
      expect(offlineReport?.ptr?.status).toBe('not_queried');
      expect(fetchSpy).not.toHaveBeenCalled();

      const onlineFallbackReport = await queryIpReport('73.158.20.5', {
        refresh: true,
        onlineTimeoutMs: 50,
      });
      expect(onlineFallbackReport).not.toBeNull();
      expect(onlineFallbackReport?.ptr?.status).toBe('error');
    } finally {
      if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
      else process.env.IPQC_CACHE_DIR = prevCacheDir;
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  });

  it('never backfills dnsblResults from legacy v1 cache and refreshes dan_torexit independently after 30 minutes', async () => {
    resetDnsblBackoffState();
    const storage = getStorage();
    const testIp = '73.158.20.77';
    const parsed = parseIp(testIp)!;
    const netKey = `net4:${parsed.cidr24}`;
    const riskKey = getIpRiskCacheKey(parsed);
    const ptrKey = getPtrCacheKey(parsed);

    await storage.deleteIpRiskCache(riskKey);
    await storage.deletePtrCache(ptrKey);

    try {
      const nowIso = new Date().toISOString();
      await storage.setNetworkCache(netKey, {
        countryCode: 'US',
        countryName: '美国',
        region: 'CA',
        city: 'Los Angeles',
        latitude: 34.05,
        longitude: -118.24,
        timezone: 'America/Los_Angeles',
        isp: 'Test ISP',
        asn: 7922,
        org: 'Comcast Cable',
        companyType: null,
        datacenterName: null,
        source: 'ipwho.is',
        fetchedAt: nowIso,
      });
      await storage.setPtrCache(ptrKey, {
        status: 'found',
        hostname: 'c-73-158-20-77.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        queriedAt: nowIso,
        ttlSec: 3600,
      });

      // 1. 旧版缓存（无 dnsblParserVersion，仅有 dnsblHits / dnsblChecked）-> 严禁反推，必须重查 9 家
      await storage.setIpRiskCache(riskKey, {
        isDatacenter: null,
        isVpn: null,
        isProxy: null,
        isTor: null,
        isMobile: null,
        isAbuser: null,
        isBot: null,
        isBogon: null,
        abuserScore: null,
        abuserLevel: null,
        riskScore: null,
        vpnService: null,
        dnsblHits: ['SpamCop'],
        dnsblChecked: 5,
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: nowIso,
      });

      const queriedZones: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input.toString();
          const u = new URL(url);
          const qname = u.searchParams.get('name') ?? '';
          queriedZones.push(qname);
          if (qname.endsWith('.bl.blocklist.de')) {
            return new Response(
              JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '127.0.0.3' }] }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
        }),
      );

      const upgraded = await queryIpReport(testIp);
      expect(upgraded).not.toBeNull();
      expect(queriedZones).toHaveLength(9);
      expect(upgraded!.dnsblResults).toHaveLength(9);
      expect(upgraded!.dnsblStats).toEqual({
        applicable: 9,
        succeeded: 9,
        listed: 1,
        failed: 0,
      });
      // 不应沿用旧缓存的 SpamCop 命中
      expect(upgraded!.flags.dnsblHits).toEqual(['Blocklist.de']);

      const cachedAfterUpgrade = await storage.getIpRiskCache(riskKey);
      expect(cachedAfterUpgrade?.dnsblParserVersion).toBe(2);
      expect(cachedAfterUpgrade?.danTorexitFetchedAt).toBeTruthy();

      // 2. dan_torexit 未超过 30 分钟 -> 全缓存命中，零 DoH 请求
      queriedZones.length = 0;
      const warmHit = await queryIpReport(testIp);
      expect(warmHit?.cacheStatus).toBe('hit');
      expect(queriedZones).toHaveLength(0);

      // 3. 将 danTorexitFetchedAt 拨回 31 分钟前 -> 仅单独刷新 torexit.dan.me.uk（1 次请求，不刷其余 8 家）
      const staleTorIso = new Date(Date.now() - 31 * 60 * 1000).toISOString();
      await storage.setIpRiskCache(riskKey, {
        ...cachedAfterUpgrade!,
        danTorexitFetchedAt: staleTorIso,
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = typeof input === 'string' ? input : input.toString();
          const u = new URL(url);
          const qname = u.searchParams.get('name') ?? '';
          queriedZones.push(qname);
          if (qname.endsWith('.torexit.dan.me.uk')) {
            return new Response(
              JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '127.0.0.100' }] }),
              { status: 200 },
            );
          }
          throw new Error(`Should not query non-torexit zone: ${qname}`);
        }),
      );

      const torRefreshedReport = await queryIpReport(testIp);
      expect(queriedZones).toEqual(['77.20.158.73.torexit.dan.me.uk']);
      expect(torRefreshedReport?.flags.isTor).toBe(true);
      expect(torRefreshedReport?.dnsblStats?.listed).toBe(2);
      const danZone = torRefreshedReport?.dnsblResults?.find(
        (r) => r.zoneId === 'dan_torexit',
      );
      expect(danZone?.status).toBe('listed');
      expect(danZone?.code).toBe('127.0.0.100');

      const refreshedCache = await storage.getIpRiskCache(riskKey);
      expect(Date.parse(refreshedCache!.danTorexitFetchedAt!)).toBeGreaterThan(
        Date.parse(staleTorIso),
      );
      expect(DNSBL_ZONES_META).toHaveLength(9);
    } finally {
      await storage.deleteIpRiskCache(riskKey);
      await storage.deletePtrCache(ptrKey);
      resetDnsblBackoffState();
    }
  });
});
