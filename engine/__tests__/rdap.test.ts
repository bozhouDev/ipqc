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
  });
});
