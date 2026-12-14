import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GET as safetyGet,
  dynamic as safetyDynamic,
  runtime as safetyRuntime,
} from '@/app/api/network-boost/safety/route';
import { containsIpLiteral } from '@/lib/analytics/payload';
import { getDatasetStore, type OfflineLookupResult } from '@/lib/datasets/store';
import { clearRateLimitBuckets, isRateLimitExceeded } from '@/lib/server/security';
import type { BoostSafetyApiResponse } from '@/lib/tools/network-boost-types';

function makeLookup(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  const base: OfflineLookupResult = {
    datasetsLoaded: true,
    builtAt: '2026-12-14T00:00:00Z',
    asn: {
      asn: 4134,
      org: 'Chinanet Backbone',
      country: 'CN',
      category: 'isp',
      networkRole: 'isp',
      handle: 'CHINANET',
      domain: 'chinatelecom.com.cn',
      pollutionRate: 0.001,
      flaggedIps: 10,
      totalIpv4: 100000,
      inAsnDrop: false,
      allocatedDate: '1995-01-01',
      isTier1: false,
    },
    geo: {
      countryCode: 'CN',
      region: 'Shanghai',
      city: 'Shanghai',
      source: 'DB-IP Lite',
    },
    secondaryGeoCountry: 'CN',
    registeredCountry: 'CN',
    risk: {
      ipsumHits: 0,
      inBitwire: false,
      inBitwireInbound: false,
      isTorExit: false,
      isBotProxy: false,
      inSpamhausDrop: false,
      inBlocklistDe: false,
      avastel1d: null,
    },
    ownLibrary: null,
    neighbor24: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
    },
    cloud: {
      matched: false,
      provider: null,
      isDatacenter: false,
      isCdnEdge: false,
      isRelay: false,
      isVpn: false,
      isWarp: false,
    },
  };

  return {
    ...base,
    ...overrides,
    asn: { ...base.asn, ...(overrides.asn ?? {}) },
    geo: { ...base.geo, ...(overrides.geo ?? {}) },
    risk: { ...base.risk, ...(overrides.risk ?? {}) },
    neighbor24: { ...base.neighbor24, ...(overrides.neighbor24 ?? {}) },
    cloud: { ...base.cloud, ...(overrides.cloud ?? {}) },
  };
}

describe('GET /api/network-boost/safety', () => {
  beforeEach(() => {
    clearRateLimitBuckets('safety:');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearRateLimitBuckets('safety:');
    vi.restoreAllMocks();
  });

  it('validates nonce strictly, rejects ?ip= abuse, and sets no-store security headers', async () => {
    expect(safetyRuntime).toBe('nodejs');
    expect(safetyDynamic).toBe('force-dynamic');

    for (const badUrl of [
      'https://ipqc.cc/api/network-boost/safety',
      'https://ipqc.cc/api/network-boost/safety?n=',
      'https://ipqc.cc/api/network-boost/safety?n=short7',
      `https://ipqc.cc/api/network-boost/safety?n=${'a'.repeat(49)}`,
      'https://ipqc.cc/api/network-boost/safety?n=bad$nonce123',
      'https://ipqc.cc/api/network-boost/safety?n=valid_nonce_123&ip=8.8.8.8',
    ]) {
      const res = await safetyGet(new Request(badUrl));
      expect(res.status, badUrl).toBe(400);
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(res.headers.get('cache-control')).toContain('private');
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('ignores own CDN/Nginx reverse-proxy headers and never leaks IPs, ASNs, cities, or raw header values', async () => {
    vi.spyOn(getDatasetStore(), 'lookup').mockReturnValue(makeLookup());

    const res = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_clean_123456', {
        headers: {
          'cf-connecting-ip': '73.158.20.42',
          'cf-ipcountry': 'CN',
          'cf-ray': '8abc1234-HKG',
          'cdn-loop': 'cloudflare',
          'true-client-ip': '73.158.20.42',
          'x-real-ip': '73.158.20.42',
          'x-forwarded-for': '73.158.20.42',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'ipqc.cc',
          'x-vercel-id': 'hkg1::abc',
          'fly-request-id': '01JTEST',
          'x-amzn-trace-id': 'Root=1-abc',
          'x-request-id': 'req-123',
          via: '1.1 cloudflare, 1.1 nginx, 1.1 google',
          forwarded: 'for=73.158.20.42;proto=https',
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const rawText = await res.text();
    expect(containsIpLiteral(rawText)).toBe(false);
    expect(rawText).not.toContain('73.158.20.42');
    expect(rawText).not.toContain('4134');
    expect(rawText).not.toContain('Shanghai');
    expect(rawText).not.toContain('Chinanet');
    expect(rawText).not.toContain('HKG');

    const body = JSON.parse(rawText) as BoostSafetyApiResponse;
    expect(body).toEqual({
      ok: true,
      nonce: 'nb_clean_123456',
      transport: {
        proxySignals: [],
      },
      exit: {
        level: 'ok',
        reason: 'clean',
        exitKind: 'isp',
        countryCode: 'CN',
      },
      datasetsLoaded: true,
    });
  });

  it('detects all 4 external intermediate proxy signal categories without echoing raw header values', async () => {
    vi.spyOn(getDatasetStore(), 'lookup').mockReturnValue(makeLookup());

    // 1. via_header（含 Squid / mitmproxy，同时混入 cloudflare 仍能识别）
    const viaRes = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_via_test_01', {
        headers: {
          'cf-connecting-ip': '203.0.113.11',
          via: '1.1 corporate-squid-01, 1.1 cloudflare',
        },
      }),
    );
    const viaRaw = await viaRes.text();
    expect(viaRaw).not.toContain('corporate-squid-01');
    expect((JSON.parse(viaRaw) as BoostSafetyApiResponse).transport.proxySignals).toEqual([
      'via_header',
    ]);

    // 2. forwarded_header（多跳或外部 by= 转发；单跳 loopback 必须忽略）
    const loopbackFwd = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_fwd_loopback', {
        headers: {
          'cf-connecting-ip': '203.0.113.12',
          forwarded: 'for=127.0.0.1;proto=https',
        },
      }),
    );
    expect(((await loopbackFwd.json()) as BoostSafetyApiResponse).transport.proxySignals).toEqual(
      [],
    );

    const multiFwd = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_fwd_multi_01', {
        headers: {
          'cf-connecting-ip': '203.0.113.13',
          forwarded: 'for=198.51.100.7;by=corp-gateway, for=203.0.113.13',
        },
      }),
    );
    const multiFwdRaw = await multiFwd.text();
    expect(containsIpLiteral(multiFwdRaw)).toBe(false);
    expect(multiFwdRaw).not.toContain('corp-gateway');
    expect((JSON.parse(multiFwdRaw) as BoostSafetyApiResponse).transport.proxySignals).toEqual([
      'forwarded_header',
    ]);

    // 3. enterprise_proxy_header（含前缀与精确头，严禁回传企业用户名）
    const entRes = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_ent_proxy_01', {
        headers: {
          'cf-connecting-ip': '203.0.113.14',
          'x-zscaler-user': 'alice.secret@corp.example',
          'x-bluecoat-via': 'secret-gateway',
        },
      }),
    );
    const entRaw = await entRes.text();
    expect(entRaw).not.toContain('alice.secret');
    expect(entRaw).not.toContain('secret-gateway');
    expect((JSON.parse(entRaw) as BoostSafetyApiResponse).transport.proxySignals).toEqual([
      'enterprise_proxy_header',
    ]);

    // 4. multi_hop_xff（>=2 个互异公网 IP 触发；1 公网 + 1 私网或重复同 IP 不触发）
    const xffSafe = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_xff_safe_01', {
        headers: {
          'x-forwarded-for': '73.158.20.15, 10.0.0.2, 73.158.20.15',
        },
      }),
    );
    expect(((await xffSafe.json()) as BoostSafetyApiResponse).transport.proxySignals).toEqual([]);

    const xffMulti = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_xff_multi_01', {
        headers: {
          'x-forwarded-for': '73.158.20.16, 8.8.4.4',
        },
      }),
    );
    const xffMultiRaw = await xffMulti.text();
    expect(containsIpLiteral(xffMultiRaw)).toBe(false);
    expect((JSON.parse(xffMultiRaw) as BoostSafetyApiResponse).transport.proxySignals).toEqual([
      'multi_hop_xff',
    ]);
  });

  it('classifies offline exit reputation across risk, warn, clean VPN/datacenter, private IP, and unloaded datasets', async () => {
    const lookupSpy = vi.spyOn(getDatasetStore(), 'lookup');

    const cases: Array<{
      name: string;
      ip: string;
      lookup: OfflineLookupResult;
      expected: Pick<BoostSafetyApiResponse['exit'], 'level' | 'reason' | 'exitKind'>;
    }> = [
      {
        name: 'spamhaus_drop -> risk',
        ip: '73.158.21.1',
        lookup: makeLookup({ risk: { ...makeLookup().risk, inSpamhausDrop: true } }),
        expected: { level: 'risk', reason: 'spamhaus_drop', exitKind: 'isp' },
      },
      {
        name: 'asn_drop -> risk',
        ip: '73.158.21.2',
        lookup: makeLookup({ asn: { ...makeLookup().asn, inAsnDrop: true } }),
        expected: { level: 'risk', reason: 'spamhaus_drop', exitKind: 'isp' },
      },
      {
        name: 'tor_exit -> risk',
        ip: '73.158.21.3',
        lookup: makeLookup({ risk: { ...makeLookup().risk, isTorExit: true } }),
        expected: { level: 'risk', reason: 'tor_exit', exitKind: 'isp' },
      },
      {
        name: 'open_proxy -> risk',
        ip: '73.158.21.4',
        lookup: makeLookup({
          ownLibrary: {
            openProxy: { matched: true, observedAt: '2026-12-14', source: 'own' },
          },
        }),
        expected: { level: 'risk', reason: 'open_proxy', exitKind: 'isp' },
      },
      {
        name: 'ipsumHits >= 3 -> risk/abuse_multi',
        ip: '73.158.21.5',
        lookup: makeLookup({ risk: { ...makeLookup().risk, ipsumHits: 3 } }),
        expected: { level: 'risk', reason: 'abuse_multi', exitKind: 'isp' },
      },
      {
        name: 'ipsumHits === 2 -> warn/abuse_mild',
        ip: '73.158.21.6',
        lookup: makeLookup({ risk: { ...makeLookup().risk, ipsumHits: 2 } }),
        expected: { level: 'warn', reason: 'abuse_mild', exitKind: 'isp' },
      },
      {
        name: 'inBlocklistDe -> warn/abuse_mild',
        ip: '73.158.21.7',
        lookup: makeLookup({ risk: { ...makeLookup().risk, inBlocklistDe: true } }),
        expected: { level: 'warn', reason: 'abuse_mild', exitKind: 'isp' },
      },
      {
        name: 'neighbor24 highConfidence >= 8 -> warn/shared_neighbor_noise',
        ip: '73.158.21.8',
        lookup: makeLookup({
          neighbor24: { cidr24: '73.158.21.0/24', flaggedCount: 15, highConfidenceCount: 8 },
        }),
        expected: { level: 'warn', reason: 'shared_neighbor_noise', exitKind: 'isp' },
      },
      {
        name: 'clean VPN/WARP/Relay -> ok (never penalized)',
        ip: '73.158.21.9',
        lookup: makeLookup({
          cloud: {
            matched: true,
            provider: 'Cloudflare WARP',
            isDatacenter: false,
            isCdnEdge: false,
            isRelay: true,
            isVpn: false,
            isWarp: true,
          },
        }),
        expected: { level: 'ok', reason: 'clean', exitKind: 'vpn_or_relay' },
      },
      {
        name: 'clean datacenter -> ok',
        ip: '73.158.21.10',
        lookup: makeLookup({
          cloud: {
            matched: true,
            provider: 'AWS',
            isDatacenter: true,
            isCdnEdge: false,
            isRelay: false,
            isVpn: false,
            isWarp: false,
          },
        }),
        expected: { level: 'ok', reason: 'clean', exitKind: 'datacenter' },
      },
      {
        name: 'private/local IP -> unknown/private_or_local',
        ip: '127.0.0.1',
        lookup: makeLookup(),
        expected: { level: 'unknown', reason: 'private_or_local', exitKind: 'unknown' },
      },
      {
        name: 'datasets not loaded -> unknown/datasets_unavailable',
        ip: '73.158.21.11',
        lookup: makeLookup({ datasetsLoaded: false }),
        expected: { level: 'unknown', reason: 'datasets_unavailable', exitKind: 'unknown' },
      },
    ];

    for (const tc of cases) {
      lookupSpy.mockReturnValueOnce(tc.lookup);
      const res = await safetyGet(
        new Request('https://ipqc.cc/api/network-boost/safety?n=nb_rep_check_01', {
          headers: { 'cf-connecting-ip': tc.ip, 'cf-ipcountry': 'US' },
        }),
      );
      expect(res.status, tc.name).toBe(200);
      const raw = await res.text();
      expect(containsIpLiteral(raw), `${tc.name} zero IP leak`).toBe(false);
      const body = JSON.parse(raw) as BoostSafetyApiResponse;
      expect(body.exit, tc.name).toMatchObject(tc.expected);
    }
  });

  it('enforces isolated per-caller rate limit (60/min) without touching heavy:* buckets', async () => {
    vi.spyOn(getDatasetStore(), 'lookup').mockReturnValue(makeLookup());
    const ip = '203.0.113.200';

    for (let i = 0; i < 60; i += 1) {
      const res = await safetyGet(
        new Request(`https://ipqc.cc/api/network-boost/safety?n=nb_rl_${String(i).padStart(4, '0')}`, {
          headers: { 'cf-connecting-ip': ip },
        }),
      );
      expect(res.status, `req ${i + 1}`).toBe(200);
    }

    const blocked = await safetyGet(
      new Request('https://ipqc.cc/api/network-boost/safety?n=nb_rl_over_limit', {
        headers: { 'cf-connecting-ip': ip },
      }),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(blocked.headers.get('cache-control')).toContain('no-store');

    // 与 heavy:* 桶完全隔离
    expect(isRateLimitExceeded(`heavy:caller:${ip}`, 1, 60_000)).toBe(false);
  });
});
