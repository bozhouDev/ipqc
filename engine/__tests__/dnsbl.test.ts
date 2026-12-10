import { describe, expect, it } from 'vitest';
import { EngineStorage } from '../src/db';
import {
  buildDnsblQueryName,
  UNBOUND_DNSBL_ZONES,
  UnboundDnsblService,
  type DnsResolve4Like,
} from '../src/dnsbl';
import { parseIp } from '../src/ip-utils';

function dnsErr(code: string): Error & { code: string } {
  const err = new Error(code) as Error & { code: string };
  err.code = code;
  return err;
}

describe('engine Unbound DNSBL & RFC 5782 self-check', () => {
  it('configures 11 zones including zen.spamhaus.org and auth.spamrats.com without SORBS, and builds full 32-nibble IPv6 queries', () => {
    const zones = UNBOUND_DNSBL_ZONES.map((z) => z.zone);
    expect(zones.length).toBeGreaterThanOrEqual(10);
    expect(zones).toContain('zen.spamhaus.org');
    expect(zones).toContain('auth.spamrats.com');
    expect(zones).toContain('bl.blocklist.de');
    expect(zones).toContain('dnsbl.dronebl.org');
    expect(zones).toContain('bl.spamcop.net');
    expect(zones).toContain('b.barracudacentral.org');
    expect(zones).toContain('bl.0spam.org');
    expect(zones).toContain('dnsbl.justspam.org');
    expect(zones).toContain('torexit.dan.me.uk');
    expect(zones).toContain('all.s5h.net');
    expect(zones.some((z) => z.includes('sorbs'))).toBe(false);

    const v4 = parseIp('1.2.3.4')!;
    expect(buildDnsblQueryName(v4, 'zen.spamhaus.org')).toBe('4.3.2.1.zen.spamhaus.org');

    const v6 = parseIp('2001:db8::1')!;
    expect(buildDnsblQueryName(v6, 'zen.spamhaus.org')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.zen.spamhaus.org',
    );
  });

  it('marks hijacked, 127.255.255.* refused, or timed-out zones unhealthy during RFC 5782 self-check and excludes them from effective denominator', async () => {
    const queriedHostnames: string[] = [];
    const mockResolver: DnsResolve4Like = {
      async resolve4(hostname: string) {
        queriedHostnames.push(hostname);
        // RFC 5782 探活：
        if (hostname.startsWith('2.0.0.127.')) {
          if (hostname.endsWith('zen.spamhaus.org')) return ['127.255.255.254']; // 受限码
          if (hostname.endsWith('bl.spamcop.net')) throw dnsErr('ETIMEOUT'); // 超时
          return ['127.0.0.2'];
        }
        if (hostname.startsWith('1.0.0.127.')) {
          if (hostname.endsWith('b.barracudacentral.org')) return ['127.0.0.2']; // 全阳性劫持！
          throw dnsErr('ENOTFOUND');
        }
        // 正常被查公网 IP：86.140.10.55
        if (hostname === '55.10.140.86.bl.blocklist.de') return ['127.0.0.3'];
        throw dnsErr('ENOTFOUND');
      },
    };

    const service = new UnboundDnsblService('127.0.0.1', 5335, () => mockResolver);
    const health = await service.runRfc5782SelfCheck();

    expect(health.find((h) => h.zoneId === 'spamhaus_zen')?.healthy).toBe(false);
    expect(health.find((h) => h.zoneId === 'spamcop')?.healthy).toBe(false);
    expect(health.find((h) => h.zoneId === 'barracuda')?.healthy).toBe(false);
    expect(health.find((h) => h.zoneId === 'blocklist_de')?.healthy).toBe(true);

    queriedHostnames.length = 0;
    const res = await service.queryIp(parseIp('86.140.10.55')!);

    // 不健康 zone 已被移出有效分母，不再发起实时查询
    expect(queriedHostnames.some((q) => q.endsWith('zen.spamhaus.org'))).toBe(false);
    expect(queriedHostnames.some((q) => q.endsWith('bl.spamcop.net'))).toBe(false);
    expect(queriedHostnames.some((q) => q.endsWith('b.barracudacentral.org'))).toBe(false);

    expect(res.stats.applicable).toBe(UNBOUND_DNSBL_ZONES.length);
    expect(res.stats.failed).toBe(3);
    expect(res.stats.succeeded).toBe(UNBOUND_DNSBL_ZONES.length - 3);
    expect(res.stats.listed).toBe(1);
    expect(res.hits).toEqual(['Blocklist.de']);
  });

  it('distinguishes Spamhaus ZEN PBL (.10/.11 policy_info) vs XBL (.4+.11) and isolates two /128 IPv6 addresses in same /64', async () => {
    const mockResolver: DnsResolve4Like = {
      async resolve4(hostname: string) {
        if (hostname.startsWith('2.0.0.127.')) return ['127.0.0.2'];
        if (hostname.startsWith('1.0.0.127.')) throw dnsErr('ENOTFOUND');
        // 73.158.20.5 仅返回 PBL 127.0.0.11
        if (hostname === '5.20.158.73.zen.spamhaus.org') return ['127.0.0.11'];
        // 86.140.10.77 同时返回 XBL 127.0.0.4 与 PBL 127.0.0.11
        if (hostname === '77.10.140.86.zen.spamhaus.org') return ['127.0.0.4', '127.0.0.11'];
        throw dnsErr('ENOTFOUND');
      },
    };

    const storage = new EngineStorage('');
    const service = new UnboundDnsblService('127.0.0.1', 5335, () => mockResolver);
    await service.runRfc5782SelfCheck();

    const pblOnly = await service.queryIp(parseIp('73.158.20.5')!, storage);
    const zenPbl = pblOnly.results.find((r) => r.zoneId === 'spamhaus_zen');
    expect(zenPbl?.status).toBe('listed');
    expect(zenPbl?.category).toBe('policy_info');
    expect(zenPbl?.codes).toEqual(['127.0.0.11']);

    const xblPlusPbl = await service.queryIp(parseIp('86.140.10.77')!, storage);
    const zenXbl = xblPlusPbl.results.find((r) => r.zoneId === 'spamhaus_zen');
    expect(zenXbl?.status).toBe('listed');
    expect(zenXbl?.category).toBe('proxy_abuse');
    expect(zenXbl?.codes).toEqual(['127.0.0.4', '127.0.0.11']);

    // 同 /64 隔离验证（使用保留文档前缀以外的公网段测试非保留 IPv6，例如 2606:4700:1:2::1 vs ::2）
    const mockV6Resolver: DnsResolve4Like = {
      async resolve4(hostname: string) {
        if (hostname.startsWith('2.0.0.127.')) return ['127.0.0.2'];
        if (hostname.startsWith('1.0.0.127.')) throw dnsErr('ENOTFOUND');
        if (
          hostname ===
          '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.2.0.0.0.1.0.0.0.0.0.7.4.6.0.6.2.zen.spamhaus.org'
        ) {
          return ['127.0.0.4'];
        }
        throw dnsErr('ENOTFOUND');
      },
    };
    const v6Service = new UnboundDnsblService('127.0.0.1', 5335, () => mockV6Resolver);
    await v6Service.runRfc5782SelfCheck();
    const v6Storage = new EngineStorage('');

    const badV6 = await v6Service.queryIp(parseIp('2606:4700:1:2::1')!, v6Storage);
    const cleanV6 = await v6Service.queryIp(parseIp('2606:4700:1:2::2')!, v6Storage);

    expect(badV6.results.find((r) => r.zoneId === 'spamhaus_zen')?.status).toBe('listed');
    expect(cleanV6.results.find((r) => r.zoneId === 'spamhaus_zen')?.status).toBe('clean');
    expect(cleanV6.stats.listed).toBe(0);
  });
});
