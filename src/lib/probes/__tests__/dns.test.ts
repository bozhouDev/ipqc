import { describe, expect, it } from 'vitest';
import {
  evaluateDnsResolvers,
  parseBrowserLeaksDnsPayload,
  parseFastlyResolverPayload,
  resolveDnsProviderName,
  runDnsLeakProbe,
} from '../dns';

describe('dns', () => {
  it('translates common public and Chinese DNS resolvers into human-readable provider names', () => {
    expect(
      resolveDnsProviderName({ ip: '104.22.194.73', isp: null, country: 'US' }),
    ).toBe('Cloudflare DNS');
    expect(
      resolveDnsProviderName({ ip: '74.125.181.144', isp: null, country: 'US' }),
    ).toBe('Google Public DNS');
    expect(
      resolveDnsProviderName({ ip: '223.5.5.5', isp: null, country: 'CN' }),
    ).toBe('阿里公共 DNS');
    expect(
      resolveDnsProviderName({ ip: '119.29.29.29', isp: null, country: 'CN' }),
    ).toBe('腾讯 DNSPod');
    expect(
      resolveDnsProviderName({ ip: '221.12.1.227', isp: 'China Unicom Zhejiang', country: 'CN' }),
    ).toBe('中国联通 DNS');
  });

  it('parses browserleaks.net and Fastly debug_resolver payloads correctly', () => {
    const bl = parseBrowserLeaksDnsPayload(
      {
        '114.114.114.114': ['CN', 'China, Nanjing', 'China Unicom'],
        '172.253.200.1': ['US', 'United States', 'Google LLC'],
      },
      'browserleaks.net (v4)',
    );
    expect(bl).toHaveLength(2);
    expect(bl[0]).toMatchObject({
      ip: '114.114.114.114',
      country: 'CN',
      isp: 'China Unicom',
    });

    const fastly = parseFastlyResolverPayload({
      dns_resolver_info: {
        ip: '172.253.10.2',
        as_number: 15169,
        cc: 'US',
        as_name: 'GOOGLE',
      },
    });
    expect(fastly).toEqual([
      {
        ip: '172.253.10.2',
        country: 'US',
        isp: 'GOOGLE AS15169',
        source: 'fastly-analytics',
      },
    ]);
  });

  it('flags critical leak when all resolvers are Chinese ISP DNS on overseas exit, and downgrades mixed overseas+CN resolvers to notice (mixed_split)', () => {
    const allCnReport = evaluateDnsResolvers(
      [
        { ip: '221.12.1.227', country: 'CN', isp: 'China Unicom Zhejiang', source: 'browserleaks.net (v4)' },
        { ip: '202.96.209.5', country: 'CN', isp: 'China Telecom', source: 'IPQC DNS' },
      ],
      { exitCountry: 'US' },
    );

    expect(allCnReport.status).toBe('critical');
    expect(allCnReport.hasLeak).toBe(true);
    expect(allCnReport.cnLeakScope).toBe('all_cn');
    expect(allCnReport.conclusion).toContain('中国联通 DNS');
    expect(allCnReport.evidence).toContain('而非你设备的第二个 IP');

    const mixedReport = evaluateDnsResolvers(
      [
        { ip: '172.253.10.2', country: 'US', isp: 'Google LLC', source: 'fastly' },
        { ip: '221.12.1.227', country: 'CN', isp: 'China Unicom Zhejiang', source: 'browserleaks.net (v4)' },
      ],
      { exitCountry: 'US' },
    );

    expect(mixedReport.status).toBe('notice');
    expect(mixedReport.hasLeak).toBe(false);
    expect(mixedReport.cnLeakScope).toBe('mixed_split');
    expect(mixedReport.conclusion).toContain('Google Public DNS');
    expect(mixedReport.conclusion).toContain('中国联通 DNS');
    expect(mixedReport.evidence).toContain('按域名分流');
  });

  it('does not falsely flag global public Anycast DNS (Google/Cloudflare) as leak', () => {
    const report = evaluateDnsResolvers(
      [
        { ip: '172.253.219.1', country: 'HK', isp: 'Google LLC', source: 'browserleaks.net (v4)' },
        { ip: '104.22.194.73', country: 'SG', isp: null, source: 'fastly' },
      ],
      { exitCountry: 'US' },
    );

    expect(report.status).toBe('ok');
    expect(report.hasLeak).toBe(false);
    expect(report.conclusion).toContain('Google Public DNS');
    expect(report.conclusion).toContain('Cloudflare DNS');
  });

  it('uses .net (never .org) and gracefully falls back to Surfshark or unknown on total failure', async () => {
    const seenUrls: string[] = [];

    const fallbackFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.push(url);
      if (url.includes('surfsharkdns.com')) {
        return new Response(
          JSON.stringify({
            '1.1.1.1': {
              IP: '1.1.1.1',
              CountryCode: 'US',
              ISP: 'Cloudflare, Inc.',
            },
          }),
          { status: 200 },
        );
      }
      throw new Error('timeout');
    };

    const res = await runDnsLeakProbe({
      exitCountry: 'US',
      timeoutMs: 1000,
      counts: { browserleaksV4: 1, browserleaksV6: 1, fastly: 1, surfsharkFallback: 1 },
      fetchImpl: fallbackFetch,
    });

    expect(seenUrls.some((u) => u.includes('browserleaks.org'))).toBe(false);
    expect(seenUrls.some((u) => u.includes('dns4.browserleaks.net'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('dns6.browserleaks.net'))).toBe(true);
    expect(res.data?.beta).toBe(true);
    expect(res.status).toBe('ok');

    const allFail = await runDnsLeakProbe({
      exitCountry: 'US',
      timeoutMs: 500,
      counts: { browserleaksV4: 1, browserleaksV6: 0, fastly: 1, surfsharkFallback: 1 },
      fetchImpl: async () => {
        throw new Error('network error');
      },
    });
    expect(allFail.status).toBe('unknown');
    expect(allFail.data?.hasLeak).toBeNull();
  });
});
