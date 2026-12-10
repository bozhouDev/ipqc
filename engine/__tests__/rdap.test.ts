import { describe, expect, it, vi } from 'vitest';
import { EngineStorage } from '../src/db';
import { parseIp } from '../src/ip-utils';
import {
  isAllowedRirRdapUrl,
  lookupServerRdap,
  sanitizeRdapPayloadForEngine,
} from '../src/rdap';

describe('engine RDAP penetrator & sanitizer', () => {
  it('enforces strict RIR URL allowlist against SSRF', () => {
    expect(isAllowedRirRdapUrl('https://rdap.arin.net/registry/ip/73.158.20.5')).toBe(true);
    expect(isAllowedRirRdapUrl('https://rdap.registro.br/ip/200.160.2.3')).toBe(true);
    expect(isAllowedRirRdapUrl('http://rdap.arin.net/registry/ip/73.158.20.5')).toBe(false);
    expect(isAllowedRirRdapUrl('https://user:pass@rdap.arin.net/registry/ip/1.1.1.1')).toBe(false);
    expect(isAllowedRirRdapUrl('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedRirRdapUrl('https://evil.example.com/rdap.arin.net')).toBe(false);
    expect(isAllowedRirRdapUrl('https://rdap.arin.net:8443/ip/1.1.1.1')).toBe(false);
  });

  it('blocks non-RIR redirect hop (SSRF), strips PII/remarks, and reconstructs officialUrl dynamically on cache hit', async () => {
    const storage = new EngineStorage('');

    // 1. SSRF 重定向拦截
    const ssrfFetch = vi.fn<typeof fetch>(async () => {
      return new Response(null, {
        status: 307,
        headers: { location: 'http://127.0.0.1:8080/secret' },
      });
    });
    const ssrfRes = await lookupServerRdap(parseIp('73.158.20.5')!, storage, {
      fetchImpl: ssrfFetch,
    });
    expect(ssrfRes.status).toBe('unavailable');
    expect(ssrfRes.reason).toContain('校验');

    // 2. 正常 RDAP + PII 脱敏 + 同 /24 命中缓存后动态重建 officialUrl
    let fetchCount = 0;
    const validFetch = vi.fn<typeof fetch>(async (input) => {
      fetchCount += 1;
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('rdap.lacnic.net')) {
        return new Response(null, {
          status: 307,
          headers: { location: 'https://rdap.registro.br/ip/200.160.2.3' },
        });
      }
      return new Response(
        JSON.stringify({
          handle: 'NET-200-160-0-0-20',
          name: 'NIC-BR-BROADBAND-POOL',
          type: 'ASSIGNED',
          status: ['active'],
          startAddress: '200.160.2.0',
          endAddress: '200.160.2.255',
          remarks: [{ description: ['Broadband residential pool, contact admin@secret.invalid'] }],
          entities: [
            {
              handle: 'INDIV-SECRET',
              roles: ['registrant'],
              vcardArray: [
                'vcard',
                [
                  ['kind', {}, 'text', 'individual'],
                  ['fn', {}, 'text', 'John Secret Person'],
                  ['email', {}, 'text', 'john@secret.invalid'],
                ],
              ],
            },
            {
              handle: 'ORG-NICBR',
              roles: ['registrant'],
              vcardArray: [
                'vcard',
                [
                  ['kind', {}, 'text', 'org'],
                  ['fn', {}, 'text', 'NIC.BR Telecom'],
                  ['tel', {}, 'text', '+55-11-9999-9999'],
                  ['email', {}, 'text', 'noc@secret.invalid'],
                ],
              ],
            },
          ],
        }),
        { status: 200 },
      );
    });

    const first = await lookupServerRdap(parseIp('200.160.2.3')!, storage, {
      fetchImpl: validFetch,
    });
    expect(first.status).toBe('ok');
    expect(first.registry).toBe('registro_br');
    expect(first.officialUrl).toBe('https://rdap.registro.br/ip/200.160.2.3');
    expect(first.directRegistrant?.name).toBe('NIC.BR Telecom');
    expect(first.keywordTags.access).toContain('BROADBAND');
    expect(JSON.stringify(first)).not.toContain('John Secret Person');
    expect(JSON.stringify(first)).not.toContain('secret.invalid');
    expect(JSON.stringify(first)).not.toContain('+55-11-9999-9999');

    // 第二次查同 /24 不同 IP：命中缓存且 officialUrl 必须动态重建为 200.160.2.99
    const callsBeforeSecond = fetchCount;
    const second = await lookupServerRdap(parseIp('200.160.2.99')!, storage, {
      fetchImpl: validFetch,
    });
    expect(fetchCount).toBe(callsBeforeSecond);
    expect(second.status).toBe('ok');
    expect(second.officialUrl).toBe('https://rdap.registro.br/ip/200.160.2.99');
  });

  it('enforces total timeout across response.text() reading, 512KB max size, per-registry concurrency <= 3, and 429 Retry-After short cache', async () => {
    const storage = new EngineStorage('');

    // 1. 超过 512KB 响应体直接截断报错
    const hugeBody = JSON.stringify({ handle: 'HUGE', pad: 'x'.repeat(600 * 1024) });
    const hugeFetch = vi.fn<typeof fetch>(async () => new Response(hugeBody, { status: 200 }));
    const hugeRes = await lookupServerRdap(parseIp('8.8.8.8')!, storage, {
      fetchImpl: hugeFetch,
    });
    expect(hugeRes.status).toBe('unavailable');
    expect(hugeRes.reason).toContain('512KB');

    // 2. response.text() 读取阶段的慢速流超时受总超时保护
    const slowStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"handle":"SLOW"'));
        // 永不 close，依赖总超时触发 abort
      },
    });
    const slowFetch = vi.fn<typeof fetch>(async () => new Response(slowStream, { status: 200 }));
    const slowRes = await lookupServerRdap(parseIp('8.8.4.4')!, storage, {
      fetchImpl: slowFetch,
      timeoutMs: 60,
    });
    expect(slowRes.status).toBe('unavailable');
    expect(slowRes.reason).toContain('超时');

    // 3. HTTP 429 按 Retry-After 短缓存 60~300s
    let calls429 = 0;
    const rateLimitedFetch = vi.fn<typeof fetch>(async () => {
      calls429 += 1;
      return new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '90' },
      });
    });
    const r1 = await lookupServerRdap(parseIp('9.9.9.9')!, storage, {
      fetchImpl: rateLimitedFetch,
    });
    expect(r1.status).toBe('unavailable');
    expect(r1.reason).toContain('90');
    const r2 = await lookupServerRdap(parseIp('9.9.9.10')!, storage, {
      fetchImpl: rateLimitedFetch,
    });
    expect(r2.status).toBe('unavailable');
    expect(calls429).toBe(1);

    // 4. 每注册局最多 3 并发 + 同 /24 请求合并
    let activeArin = 0;
    let maxObservedArin = 0;
    let arinCalls = 0;
    const concFetch = vi.fn<typeof fetch>(async (input) => {
      arinCalls += 1;
      activeArin += 1;
      maxObservedArin = Math.max(maxObservedArin, activeArin);
      await new Promise((r) => setTimeout(r, 40));
      activeArin -= 1;
      const ip = decodeURIComponent(String(input).split('/ip/')[1] || '12.0.0.1');
      return new Response(
        JSON.stringify({
          handle: `NET-${ip}`,
          name: 'TEST-NET',
          startAddress: ip.replace(/\.\d+$/, '.0'),
          endAddress: ip.replace(/\.\d+$/, '.255'),
        }),
        { status: 200 },
      );
    });

    await Promise.all([
      lookupServerRdap(parseIp('12.1.1.1')!, storage, { fetchImpl: concFetch }),
      lookupServerRdap(parseIp('12.1.1.2')!, storage, { fetchImpl: concFetch }), // 与上一条同 /24 合并
      lookupServerRdap(parseIp('12.2.1.1')!, storage, { fetchImpl: concFetch }),
      lookupServerRdap(parseIp('12.3.1.1')!, storage, { fetchImpl: concFetch }),
      lookupServerRdap(parseIp('12.4.1.1')!, storage, { fetchImpl: concFetch }),
      lookupServerRdap(parseIp('12.5.1.1')!, storage, { fetchImpl: concFetch }),
    ]);
    expect(maxObservedArin).toBeLessThanOrEqual(3);
    expect(arinCalls).toBe(5);
  });

  it('matches curated proxy/hosting organizations (Oxylabs/Evoxt) safely', () => {
    const res = sanitizeRdapPayloadForEngine(
      {
        handle: 'NET-23-226-40-0',
        name: 'OXYLABS-BLOCK',
        entities: [
          {
            roles: ['registrant'],
            vcardArray: [
              'vcard',
              [
                ['kind', {}, 'text', 'org'],
                ['fn', {}, 'text', 'Oxylabs UAB'],
              ],
            ],
          },
        ],
      },
      { ip: '23.226.40.10', initialRegistry: 'arin' },
    );
    expect(res?.curatedMatch?.list).toBe('cloud_hosting');
    expect(res?.curatedMatch?.entry).toBe('Oxylabs');

    // 3.4 租赁主体补录：Internet Utilities NA LLC（ARIN 16.221.x block verified 2026-12-10）
    const leasing = sanitizeRdapPayloadForEngine(
      {
        handle: 'NET-198-51-100-0-1',
        name: 'LEASED-BLOCK',
        entities: [
          {
            roles: ['registrant'],
            vcardArray: [
              'vcard',
              [
                ['kind', {}, 'text', 'org'],
                ['fn', {}, 'text', 'Internet Utilities NA LLC'],
              ],
            ],
          },
        ],
      },
      { ip: '198.51.100.10', initialRegistry: 'arin' },
    );
    expect(leasing?.curatedMatch).toEqual({
      list: 'ip_leasing',
      entry: 'Internet Utilities NA LLC',
      source: 'ARIN RDAP (16.221.x block verified 2026-12-10)',
    });
  });

  it('filters TWNIC whois server boilerplate & negations in remarks while preserving structured netname keywords and sanitizerVersion=2', () => {
    const hinet = sanitizeRdapPayloadForEngine(
      {
        handle: '114.32.0.0 - 114.32.255.255',
        name: 'HINET-NET',
        objectClassName: 'ip network',
        startAddress: '114.32.0.0',
        endAddress: '114.32.255.255',
        remarks: [
          {
            description: [
              'Residential ADSL/FTTB',
              'This information has been partially mirrored by APNIC from',
              'TWNIC. To obtain more specific information, please use the',
              'TWNIC whois server at whois.twnic.net.',
              'Policy: not for hosting or commercial proxy',
            ],
          },
        ],
      },
      { ip: '114.32.20.5', initialRegistry: 'apnic' },
    );
    expect(hinet?.sanitizerVersion).toBe(2);
    expect(hinet?.keywordTags.hosting).toEqual([]);
    expect(hinet?.nameHostingKeywords).toEqual([]);
    expect(hinet?.keywordTags.access).toEqual(expect.arrayContaining(['ADSL', 'RESIDENTIAL']));

    const dc = sanitizeRdapPayloadForEngine(
      {
        handle: 'NET-5-9-0-0',
        name: 'HETZNER-DEDICATED-SERVERS',
        startAddress: '5.9.0.0',
        endAddress: '5.9.255.255',
      },
      { ip: '5.9.1.1', initialRegistry: 'ripe' },
    );
    expect(dc?.nameHostingKeywords).toEqual(expect.arrayContaining(['DEDICATED']));
    expect(dc?.keywordTags.hosting).toEqual(expect.arrayContaining(['DEDICATED', 'SERVERS']));
  });

  it('falls back to ARIN on fast 404 from AFRINIC (154.17.18.5), splits mismatched concurrent /24 sub-allocations, and invalidates v1 caches', async () => {
    const storage = new EngineStorage('');
    const requestedUrls: string[] = [];

    const fallbackFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('rdap.afrinic.net')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('rdap.arin.net/registry/ip/154.17.18.5')) {
        return new Response(
          JSON.stringify({
            handle: 'NET-154-17-18-0-1',
            name: 'DMIT-CUSTOMER-US-CA-90012',
            objectClassName: 'ip network',
            type: 'ASSIGNMENT',
            startAddress: '154.17.18.0',
            endAddress: '154.17.18.255',
            entities: [
              {
                roles: ['registrant'],
                vcardArray: [
                  'vcard',
                  [
                    ['kind', {}, 'text', 'org'],
                    ['fn', {}, 'text', 'Private Customer'],
                  ],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const dmit = await lookupServerRdap(parseIp('154.17.18.5')!, storage, {
      fetchImpl: fallbackFetch,
      timeoutMs: 2200,
    });
    expect(dmit.status).toBe('ok');
    expect(dmit.registry).toBe('arin');
    expect(dmit.name).toBe('DMIT-CUSTOMER-US-CA-90012');
    expect(dmit.officialUrl).toBe('https://search.arin.net/rdap/?query=154.17.18.5');
    expect(requestedUrls.some((u) => u.includes('rdap.afrinic.net'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('rdap.arin.net'))).toBe(true);

    // 验证同 /24 内两个并发查询落入不同子前缀时绝不串用同一对象
    let splitFetchCalls = 0;
    const splitFetch = vi.fn<typeof fetch>(async (input) => {
      splitFetchCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      const url = String(input);
      if (url.endsWith('/ip/66.166.33.5')) {
        return new Response(
          JSON.stringify({
            handle: 'NET-LOWER-HALF',
            name: 'LOWER-HALF',
            startAddress: '66.166.33.0',
            endAddress: '66.166.33.127',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          handle: 'NET-UPPER-HALF',
          name: 'UPPER-HALF',
          startAddress: '66.166.33.128',
          endAddress: '66.166.33.255',
        }),
        { status: 200 },
      );
    });

    const [lowRes, highRes] = await Promise.all([
      lookupServerRdap(parseIp('66.166.33.5')!, storage, { fetchImpl: splitFetch }),
      lookupServerRdap(parseIp('66.166.33.200')!, storage, { fetchImpl: splitFetch }),
    ]);
    expect(lowRes.status).toBe('ok');
    expect(highRes.status).toBe('ok');
    expect(lowRes.handle).toBe('NET-LOWER-HALF');
    expect(highRes.handle).toBe('NET-UPPER-HALF');
    expect(splitFetchCalls).toBe(2);

    // 验证旧 sanitizerVersion=1 缓存会被自动淘汰刷新
    await storage.setRdapObject({
      handle: 'OLD-HINET-V1',
      registry: 'apnic',
      start_addr: '114.33.0.0',
      end_addr: '114.33.255.255',
      name: 'HINET-NET',
      raw_type: 'ASSIGNED NON-PORTABLE',
      rdap_status: ['active'],
      direct_registrant: null,
      curated_match: null,
      keyword_tags: { hosting: ['SERVER'], access: ['ADSL'], static: [] },
      rwhois_hint: false,
      fetched_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await storage.setRdapSubnetLookup({
      subnet_key: 'v4:114.33.20.0/24',
      handle: 'OLD-HINET-V1',
      status: 'ok',
      reason: null,
      registry: 'apnic',
      queried_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const refreshFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          handle: 'FRESH-HINET-V2',
          name: 'HINET-NET',
          startAddress: '114.33.0.0',
          endAddress: '114.33.255.255',
          remarks: [{ description: ['TWNIC whois server at whois.twnic.net. Residential ADSL'] }],
        }),
        { status: 200 },
      ),
    );
    const refreshed = await lookupServerRdap(parseIp('114.33.20.5')!, storage, {
      fetchImpl: refreshFetch,
    });
    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(refreshed.handle).toBe('FRESH-HINET-V2');
    expect(refreshed.keywordTags.hosting).toEqual([]);

    // 验证 AFRINIC 快速网络/握手失败 (fetch failed) 时回退 ARIN 查到 DMIT；并对原生 AFRINIC IP (ARIN 303 -> AFRINIC) 绝不回环重打 AFRINIC
    const dmitNetErrFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('rdap.afrinic.net')) {
        throw new TypeError('fetch failed');
      }
      if (url.includes('rdap.arin.net/registry/ip/154.17.18.6')) {
        return new Response(
          JSON.stringify({
            handle: 'NET-154-17-18-0-1',
            name: 'DMIT-CUSTOMER-US-CA-90012',
            startAddress: '154.17.18.0',
            endAddress: '154.17.18.255',
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    const dmitFallback = await lookupServerRdap(parseIp('154.17.18.6')!, storage, {
      fetchImpl: dmitNetErrFetch,
    });
    expect(dmitFallback.status).toBe('ok');
    expect(dmitFallback.registry).toBe('arin');
    expect(dmitFallback.name).toBe('DMIT-CUSTOMER-US-CA-90012');

    let afrinicCalls41 = 0;
    const nativeAfrinicFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('rdap.afrinic.net')) {
        afrinicCalls41 += 1;
        throw new TypeError('fetch failed');
      }
      if (url.includes('rdap.arin.net/registry/ip/41.188.1.5')) {
        return new Response(null, {
          status: 303,
          headers: { Location: 'https://rdap.afrinic.net/rdap/ip/41.188.1.5' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });
    const native41 = await lookupServerRdap(parseIp('41.188.1.5')!, storage, {
      fetchImpl: nativeAfrinicFetch,
    });
    expect(native41.status).toBe('unavailable');
    expect(afrinicCalls41).toBe(1);
  });
});
