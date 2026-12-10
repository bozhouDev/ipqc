import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { IntelAdapters } from '../src/adapters';
import { loadEngineConfig } from '../src/config';
import { buildIntelCacheKey, EngineStorage } from '../src/db';
import { UnboundDnsblService, type DnsResolve4Like } from '../src/dnsbl';
import { parseIp } from '../src/ip-utils';
import { createEngineServer, runEngineInspect, verifyBearerSecret } from '../src/server';

describe('engine adapters, /64 isolation, circuit breaker, budgets & HTTP endpoints', () => {
  it('enforces exact /32 or /128 intel_cache keys and isolates IPv6 /64 peers', async () => {
    expect(() => buildIntelCacheKey('ipapi_is', 'ip', '2606:4700:1:2::/64')).toThrow();

    const cfg = loadEngineConfig({
      IPAPI_IS_DAILY_LIMIT: '1',
      CF_RADAR_API_TOKEN: 'radar-test-token',
      ABUSEIPDB_API_KEY: 'abuse-test-key',
      PROXYCHECK_API_KEY: 'proxycheck-test-key',
    });

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('api.ipapi.is')) {
        return new Response(
          JSON.stringify({
            is_datacenter: false,
            is_vpn: false,
            is_proxy: false,
            is_tor: false,
            is_mobile: false,
            is_abuser: true,
            is_crawler: false,
            is_bogon: false,
            asn: { asn: 7922, org: 'Comcast Cable' },
            company: { name: 'Comcast Cable', type: 'isp', abuser_score: '0.12 (High)' },
            location: { country_code: 'US', country: 'United States', city: 'San Jose' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.cloudflare.com/client/v4/radar')) {
        return new Response(
          JSON.stringify({ success: true, result: { summary_0: { BOT: '12.5', HUMAN: '87.5' } } }),
          { status: 200 },
        );
      }
      if (url.includes('internetdb.shodan.io')) {
        return new Response(
          JSON.stringify({
            ip: '73.158.20.5',
            ports: [80, 443],
            tags: ['nas'],
            cpes: ['cpe:/a:nginx:nginx'],
            hostnames: ['should-not-store.example.com'],
            vulns: ['CVE-2024-0001'],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.abuseipdb.com')) {
        return new Response(
          JSON.stringify({
            data: { abuseConfidenceScore: 80, usageType: 'Commercial', isTor: false },
          }),
          { status: 200 },
        );
      }
      if (url.includes('proxycheck.io')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            '2606:4700:1:2::1': { proxy: 'yes', type: 'VPN', risk: 75 },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const storage = new EngineStorage('');
    const adapters = new IntelAdapters(cfg, fetchMock);

    // 1. 首个 IPv6 /128 命中 ipapi.is is_abuser=true（消耗每日限额 1/1）
    const v6a = await adapters.queryIpapiIs(parseIp('2606:4700:1:2::1')!, storage);
    expect(v6a.result?.isAbuser).toBe(true);
    expect(v6a.vote.flags).toContain('abuser');

    // 2. 同 /64 第二个 IPv6 /128 触发每日预算上限后降级网络元数据：绝不能继承 ::1 的 isAbuser！
    const v6b = await adapters.queryIpapiIs(parseIp('2606:4700:1:2::2')!, storage);
    expect(v6b.result?.isAbuser).toBeNull();
    expect(v6b.result?.isProxy).toBeNull();
    expect(v6b.vote.flags).not.toContain('abuser');

    // 3. Shodan InternetDB 仅采集 ports/tags/cpes（绝不采集 hostnames/vulns），且跳过 IPv6
    const shodanV6 = await adapters.queryShodanInternetDb(parseIp('2606:4700:1:2::1')!, storage);
    expect(shodanV6).toBeNull();
    const shodanV4 = await adapters.queryShodanInternetDb(parseIp('73.158.20.5')!, storage);
    expect(shodanV4?.ports).toEqual([80, 443]);
    expect(shodanV4?.tags).toEqual(['nas']);
    expect(shodanV4?.cpes).toEqual(['cpe:/a:nginx:nginx']);
    expect(JSON.stringify(shodanV4)).not.toContain('should-not-store');
    expect(JSON.stringify(shodanV4)).not.toContain('CVE-2024-0001');

    // 4. Cloudflare Radar 7d ASN 缓存
    const radar1 = await adapters.queryCloudflareRadar(7922, storage);
    expect(radar1?.humanRatio).toBeCloseTo(0.875);
    expect(radar1?.botRatio).toBeCloseTo(0.125);
    expect(radar1?.windowDays).toBe(30);
  });

  it('opens circuit breaker on 429 and verifies /health, /v1/inspect (timing-safe auth), and /v1/whoami CORS', async () => {
    const cfg = loadEngineConfig({
      ENGINE_SHARED_SECRET: 'super-secret-engine-token',
      CORS_ALLOWED_ORIGIN: 'https://ipqc.cc',
    });

    expect(verifyBearerSecret('Bearer super-secret-engine-token', cfg.sharedSecret)).toBe(true);
    expect(verifyBearerSecret('Bearer wrong', cfg.sharedSecret)).toBe(false);
    expect(verifyBearerSecret(undefined, cfg.sharedSecret)).toBe(false);
    expect(verifyBearerSecret('Bearer super-secret-engine-token', '')).toBe(false);

    const mockResolver: DnsResolve4Like = {
      async resolve4(hostname) {
        if (hostname.startsWith('2.0.0.127.')) return ['127.0.0.2'];
        const err = new Error('ENOTFOUND') as Error & { code: string };
        err.code = 'ENOTFOUND';
        throw err;
      },
    };
    const storage = new EngineStorage('');
    const dnsbl = new UnboundDnsblService('127.0.0.1', 5335, () => mockResolver);
    await dnsbl.runRfc5782SelfCheck();

    let ipapiCalls = 0;
    const fetch429 = vi.fn<typeof fetch>(async () => {
      ipapiCalls += 1;
      return new Response('too many', { status: 429, headers: { 'retry-after': '120' } });
    });
    const adapters = new IntelAdapters(cfg, fetch429);

    // 触发 429 -> 熔断器立即 open，第二次不再打外部 fetch
    await adapters.queryIpapiIs(parseIp('8.8.8.8')!, storage);
    await adapters.queryIpapiIs(parseIp('8.8.4.4')!, storage);
    expect(ipapiCalls).toBe(1);
    expect(adapters.breaker.getState('ipapi_is')).toBe('open');

    const inspectOut = await runEngineInspect(
      { ip: '73.158.20.5', asn: 7922 },
      {
        config: cfg,
        storage,
        dnsbl,
        adapters,
        rdapLookup: async (parsed) => ({
          registry: 'arin',
          status: 'ok',
          handle: 'NET-73-158-0-0-1',
          name: 'COMCAST-CABLE',
          rawType: 'ASSIGNMENT',
          rdapStatus: ['active'],
          range: { start: '73.158.0.0', end: '73.158.255.255' },
          directRegistrant: { name: 'Comcast Cable', handle: 'CC', source: 'ARIN RDAP' },
          curatedMatch: null,
          keywordTags: { hosting: [], access: ['CABLE'], static: [] },
          rwhoisHint: false,
          officialUrl: `https://search.arin.net/rdap/?query=${parsed.normalized}`,
        }),
      },
    );
    expect('ok' in inspectOut && inspectOut.ok).toBe(true);
    if ('ok' in inspectOut) {
      expect(inspectOut.registry?.handle).toBe('NET-73-158-0-0-1');
      expect(inspectOut.dnsblStats.succeeded).toBeGreaterThanOrEqual(10);
      expect(inspectOut.externalConsensus?.sources.length).toBeGreaterThanOrEqual(1);
    }

    // 真实监听随机端口测试 /health, /v1/inspect 鉴权, /v1/whoami CORS
    const server = createEngineServer({
      config: cfg,
      storage,
      dnsbl,
      adapters,
      rdapLookup: async (parsed) => ({
        registry: 'arin',
        status: 'ok',
        handle: 'NET-TEST',
        name: 'TEST',
        rawType: null,
        rdapStatus: [],
        range: null,
        directRegistrant: null,
        curatedMatch: null,
        keywordTags: { hosting: [], access: [], static: [] },
        rwhoisHint: false,
        officialUrl: `https://search.arin.net/rdap/?query=${parsed.normalized}`,
      }),
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;

      const healthRes = await fetch(`${base}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { ok: boolean; unbound: { healthyCount: number } };
      expect(healthBody.ok).toBe(true);
      expect(healthBody.unbound.healthyCount).toBeGreaterThanOrEqual(10);
      expect(JSON.stringify(healthBody)).not.toContain('super-secret-engine-token');

      const unauthRes = await fetch(`${base}/v1/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: '73.158.20.5' }),
      });
      expect(unauthRes.status).toBe(401);

      const okRes = await fetch(`${base}/v1/inspect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer super-secret-engine-token',
        },
        body: JSON.stringify({ ip: '73.158.20.5', asn: 7922 }),
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('cache-control')).toContain('no-store');

      const whoamiRes = await fetch(`${base}/v1/whoami`, {
        headers: { 'x-forwarded-for': '73.158.20.5' },
      });
      expect(whoamiRes.status).toBe(200);
      expect(whoamiRes.headers.get('access-control-allow-origin')).toBe('https://ipqc.cc');
      expect(whoamiRes.headers.get('cache-control')).toContain('no-store');
      const whoamiBody = (await whoamiRes.json()) as { ip: string; version: number };
      expect(whoamiBody.ip).toBe('73.158.20.5');
      expect(whoamiBody.version).toBe(4);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('validates engine/docker-compose.yml and engine/unbound/unbound.conf security invariants', () => {
    const compose = fs.readFileSync(path.resolve(__dirname, '../docker-compose.yml'), 'utf8');
    const unboundConf = fs.readFileSync(path.resolve(__dirname, '../unbound/unbound.conf'), 'utf8');

    // unbound 绝不能有宿主机端口映射 ports:
    expect(compose).toContain('5335');
    expect(compose).toContain('dokploy-network');
    expect(compose).not.toMatch(/^\s*ports\s*:/m);

    for (const domain of [
      'zen.spamhaus.org',
      'bl.blocklist.de',
      'dnsbl.dronebl.org',
      'bl.spamcop.net',
      'b.barracudacentral.org',
      'bl.0spam.org',
      'dnsbl.justspam.org',
      'torexit.dan.me.uk',
      'auth.spamrats.com',
    ]) {
      expect(unboundConf).toContain(`private-domain: "${domain}"`);
    }
    expect(unboundConf).toContain('do-tcp: yes');
    expect(unboundConf).toContain('private-address: 127.0.0.0/8');
  });
});
