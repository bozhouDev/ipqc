import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as getCliText } from '@/app/api/cli-text/route';
import { GET as getIpParam } from '@/app/api/ip/[ip]/route';
import { GET as getIpRoot } from '@/app/api/ip/route';
import { GET as getToolPurity } from '@/app/api/tools/v1/purity/route';
import { getIpRiskCacheKey, parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { resetHeavyGuardForTest } from '@/lib/server/heavy-guard';
import { isOwnListConcluded, queryIpReport } from '@/lib/server/ip-service';
import { resetDnsblBackoffState } from '@/lib/server/online-sources';
import { clearRateLimitBuckets } from '@/lib/server/security';
import {
  computeEffectiveRiskCacheTtlMs,
  getStorage,
  isSharedRiskCacheExpired,
  resolveSharedCacheExpiration,
  SHARED_UPSTREAM_MAX_AGE_MS,
  StorageService,
  type IpRiskCacheRecord,
} from '@/lib/server/storage';
import type { ToolPurityResponse } from '@/types/ipqc';

function resetStorageSingleton(): void {
  (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-shared-cache-test-'));
}

function makeOfflineStub(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  return {
    datasetsLoaded: true,
    builtAt: '2026-12-10T00:00:00.000Z',
    geo: { countryCode: null, region: null, city: null, source: null },
    secondaryGeoCountry: null,
    registeredCountry: null,
    asn: {
      asn: 7922,
      org: 'Comcast Cable Communications, LLC',
      country: 'US',
      category: 'isp',
      networkRole: 'access_provider',
      handle: null,
      domain: null,
      pollutionRate: 0,
      flaggedIps: 0,
      totalIpv4: 1_000_000,
      inAsnDrop: false,
    },
    risk: {
      isTorExit: false,
      inSpamhausDrop: false,
      inBlocklistDe: false,
      isBotProxy: false,
      inBitwire: false,
      inBitwireInbound: false,
      ipsumHits: 0,
      avastel1d: null,
    },
    ownLibrary: null,
    neighbor24: { cidr24: null, flaggedCount: 0, highConfidenceCount: 0 },
    cloud: {
      matched: false,
      provider: null,
      isDatacenter: false,
      isCdnEdge: false,
      isRelay: false,
      isVpn: false,
      isWarp: false,
    },
    ...overrides,
  };
}

describe('Plan B 2.1 / 2.5: shared 72h cache expiration, callClass propagation & ownListConcluded', () => {
  const originalFetch = globalThis.fetch;
  const originalEngineUrl = process.env.IPQC_ENGINE_URL;
  const originalEngineSecret = process.env.IPQC_ENGINE_SECRET;
  const originalCacheDir = process.env.IPQC_CACHE_DIR;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempDirs: string[] = [];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEngineUrl === undefined) delete process.env.IPQC_ENGINE_URL;
    else process.env.IPQC_ENGINE_URL = originalEngineUrl;
    if (originalEngineSecret === undefined) delete process.env.IPQC_ENGINE_SECRET;
    else process.env.IPQC_ENGINE_SECRET = originalEngineSecret;
    if (originalCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
    else process.env.IPQC_CACHE_DIR = originalCacheDir;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
    resetStorageSingleton();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });

  it('clamps shared risk cache TTL to min(default 36h, cacheExpiresAt - now) and never exceeds upstreamObservedAt + 72h', async () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const hour = 3600_000;
    const default36h = 36 * hour;

    // 1. Remaining 20h < 36h -> clamped to 20h
    const ttl20h = computeEffectiveRiskCacheTtlMs(
      default36h,
      {
        upstreamObservedAt: new Date(now - 52 * hour).toISOString(),
        cacheExpiresAt: new Date(now + 20 * hour).toISOString(),
      },
      now,
    );
    expect(ttl20h).toBe(20 * hour);

    // 2. Remaining 60h > 36h -> clamped to 36h
    const ttl36h = computeEffectiveRiskCacheTtlMs(
      default36h,
      {
        upstreamObservedAt: new Date(now - 12 * hour).toISOString(),
        cacheExpiresAt: new Date(now + 60 * hour).toISOString(),
      },
      now,
    );
    expect(ttl36h).toBe(default36h);

    // 3. Even if cacheExpiresAt is mistakenly beyond upstreamObservedAt + 72h, strictly capped at +72h
    const observed65hAgo = new Date(now - 65 * hour).toISOString();
    const inflatedExpiresAt = new Date(now + 50 * hour).toISOString();
    const resolvedCap = resolveSharedCacheExpiration({
      upstreamObservedAt: observed65hAgo,
      cacheExpiresAt: inflatedExpiresAt,
    });
    expect(resolvedCap.expiresAtMs).toBe(Date.parse(observed65hAgo) + SHARED_UPSTREAM_MAX_AGE_MS);
    expect(
      computeEffectiveRiskCacheTtlMs(
        default36h,
        { upstreamObservedAt: observed65hAgo, cacheExpiresAt: inflatedExpiresAt },
        now,
      ),
    ).toBe(7 * hour);

    // 4. Already expired cacheExpiresAt returns 0 TTL & isSharedRiskCacheExpired = true
    const expiredRec: IpRiskCacheRecord = {
      isDatacenter: false,
      isProxy: false,
      isVpn: false,
      isTor: false,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isBogon: false,
      abuserScore: null,
      abuserLevel: null,
      riskScore: null,
      vpnService: null,
      dnsblHits: [],
      dnsblChecked: 0,
      dnsblResults: [],
      dnsblParserVersion: 4,
      source: 'Engine API',
      fetchedAt: new Date(now - 10 * hour).toISOString(),
      upstreamObservedAt: new Date(now - 73 * hour).toISOString(),
      cacheExpiresAt: new Date(now - 1 * hour).toISOString(),
    };
    expect(isSharedRiskCacheExpired(expiredRec, now)).toBe(true);
    expect(computeEffectiveRiskCacheTtlMs(default36h, expiredRec, now)).toBe(0);

    // 5. StorageService automatically drops expired shared records on read and refuses writing already-expired records
    const dir = makeTempDir();
    tempDirs.push(dir);
    process.env.IPQC_CACHE_DIR = dir;
    delete process.env.DATABASE_URL;
    const storage = new StorageService();
    await storage.setIpRiskCache('ip:203.0.113.50', expiredRec, default36h);
    expect(await storage.getIpRiskCache('ip:203.0.113.50')).toBeNull();
  });

  it('determines ownListConcluded accurately for Tor, vendor VPN, Apple Relay, WARP, private IP vs regular IPs', () => {
    const publicIp = parseIp('73.158.20.5')!;
    const privateIp = parseIp('192.168.1.10')!;

    expect(isOwnListConcluded(privateIp, makeOfflineStub())).toBe(true);
    expect(isOwnListConcluded(publicIp, makeOfflineStub())).toBe(false);
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({ risk: { ...makeOfflineStub().risk, isTorExit: true } }),
      ),
    ).toBe(true);
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({
          cloud: { ...makeOfflineStub().cloud, matched: true, isVpn: true, provider: 'Mullvad' },
        }),
      ),
    ).toBe(true);
    // 无厂商名 VPN 不能跳过 proxycheck
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({
          cloud: { ...makeOfflineStub().cloud, matched: true, isVpn: true, provider: null },
        }),
      ),
    ).toBe(false);
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({
          ownLibrary: {
            vpnEntry: {
              matched: true,
              provider: 'NordVPN',
              observedAt: '2026-12-10',
            },
            openProxy: null,
            curatedIspProxyAsn: null,
          },
        }),
      ),
    ).toBe(true);
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({
          cloud: { ...makeOfflineStub().cloud, matched: true, isRelay: true },
        }),
      ),
    ).toBe(true);
    expect(
      isOwnListConcluded(
        publicIp,
        makeOfflineStub({
          cloud: { ...makeOfflineStub().cloud, matched: true, isWarp: true },
        }),
      ),
    ).toBe(true);
  });

  it('propagates callClass (self_check / ip_lookup / tools_api), ownListConcluded, and invalidates expired cacheExpiresAt end-to-end', async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    process.env.IPQC_CACHE_DIR = dir;
    delete process.env.DATABASE_URL;
    process.env.IPQC_ENGINE_URL = 'http://engine.local';
    process.env.IPQC_ENGINE_SECRET = 'secret-test-token';
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
    resetStorageSingleton();

    const enginePayloads: Array<Record<string, unknown>> = [];
    const nowIso = new Date().toISOString();
    const expiresSoonIso = new Date(Date.now() + 2 * 3600_000).toISOString();

    globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('engine.local/v1/inspect')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        enginePayloads.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            ip: body.ip,
            version: 4,
            source: 'Engine API',
            fetchedAt: nowIso,
            upstreamObservedAt: nowIso,
            cacheExpiresAt: expiresSoonIso,
            geo: {
              source: 'ipquery.io',
              countryCode: 'US',
              countryName: 'United States',
              city: 'Los Angeles',
            },
            isProxy: false,
            isVpn: false,
            isTor: false,
            isAbuser: false,
            isBot: false,
            proxyHint: {
              source: 'proxycheck',
              type: 'SOCKS5',
              observedAt: nowIso,
            },
            externalConsensus: {
              checkedSources: 2,
              succeededSources: 2,
              proxyVotes: 0,
              vpnVotes: 0,
              torVotes: 0,
              hostingVotes: 0,
              abuserVotes: 0,
              skippedSources: 0,
              sources: [
                {
                  id: 'proxycheck',
                  label: 'proxycheck',
                  status: 'hit',
                  flags: [],
                  scope: 'ip',
                  observedAt: nowIso,
                  proxyHintType: 'SOCKS5',
                  detail: 'proxycheck 标为代理（SOCKS5）',
                },
                {
                  id: 'ipquery',
                  label: 'ipquery.io',
                  status: 'clean',
                  flags: [],
                  scope: 'ip',
                  observedAt: nowIso,
                },
              ],
            },
            dnsblHits: [],
            dnsblChecked: 1,
            dnsblResults: [
              {
                zoneId: 'dan_torexit',
                name: 'dan.me.uk Tor Exit',
                category: 'tor_exit',
                status: 'clean',
              },
            ],
            dnsblStats: { applicable: 1, succeeded: 1, listed: 0, failed: 0 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Cloudflare DoH PTR stub (NXDOMAIN)
      return new Response(JSON.stringify({ Status: 3, Answer: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 1. GET /api/ip (self visitor) -> self_check (use real non-bogon public IPs!)
    const selfRes = await getIpRoot(
      new Request('https://ipqc.cc/api/ip', {
        headers: { 'x-forwarded-for': '73.158.20.101' },
      }),
    );
    expect(selfRes.status).toBe(200);
    expect(enginePayloads[0]).toMatchObject({
      ip: '73.158.20.101',
      callClass: 'self_check',
      ownListConcluded: false,
    });

    // 2. GET /api/ip/[ip] for DIFFERENT IP (even with spoofed ?mode=self from public IP!) -> ip_lookup
    const lookupRes = await getIpParam(
      new Request('https://ipqc.cc/api/ip/73.158.20.102?mode=self', {
        headers: { 'x-forwarded-for': '45.76.9.5' },
      }),
      { params: Promise.resolve({ ip: '73.158.20.102' }) },
    );
    expect(lookupRes.status).toBe(200);
    expect(enginePayloads[1]).toMatchObject({
      ip: '73.158.20.102',
      callClass: 'ip_lookup',
    });

    // 3. GET /api/cli-text (self) -> self_check
    const cliRes = await getCliText(
      new Request('https://ipqc.cc/api/cli-text', {
        headers: { 'x-forwarded-for': '73.158.20.103' },
      }),
    );
    expect(cliRes.status).toBe(200);
    expect(enginePayloads[2]).toMatchObject({
      ip: '73.158.20.103',
      callClass: 'self_check',
    });

    // 4. GET /api/tools/v1/purity -> tools_api AND returns anonymousNetwork
    const toolHttpRes = await getToolPurity(
      new Request('https://ipqc.cc/api/tools/v1/purity?ip=73.158.20.104', {
        headers: {
          'x-forwarded-for': '45.76.9.20',
          'user-agent': 'ipqc-toolkit/1.0.0 (tool=purity; agent=test)',
        },
      }),
    );
    expect(toolHttpRes.status).toBe(200);
    const toolRes = (await toolHttpRes.json()) as ToolPurityResponse;
    expect(enginePayloads[3]).toMatchObject({
      ip: '73.158.20.104',
      callClass: 'tools_api',
    });
    expect(toolRes.anonymousNetwork?.overallState).toBe('hint_only');
    expect(toolRes.anonymousNetwork?.headline).toContain('SOCKS5');

    // 5. Verify cached record preserves proxyHint & cacheExpiresAt, and expires immediately once past cacheExpiresAt
    const storage = getStorage();
    const riskKey = getIpRiskCacheKey(parseIp('73.158.20.101')!);
    const cachedRec = await storage.getIpRiskCache(riskKey);
    expect(cachedRec?.proxyHint?.type).toBe('SOCKS5');
    expect(cachedRec?.cacheExpiresAt).toBe(expiresSoonIso);

    // Overwrite with an expired cacheExpiresAt and verify queryIpReport re-queries engine
    const callsBefore = enginePayloads.length;
    await storage.setIpRiskCache(
      riskKey,
      {
        ...cachedRec!,
        upstreamObservedAt: new Date(Date.now() - 74 * 3600_000).toISOString(),
        cacheExpiresAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      },
      36 * 3600_000,
    );
    const refreshed = await queryIpReport('73.158.20.101', { callClass: 'self_check' });
    expect(refreshed).not.toBeNull();
    expect(enginePayloads.length).toBe(callsBefore + 1);
    expect(refreshed?.dataFreshness.cacheExpiresAt).toBe(expiresSoonIso);
  });
});
