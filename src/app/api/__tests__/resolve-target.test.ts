import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getResolveTarget } from '@/app/api/resolve-target/route';
import {
  clearRateLimitBuckets,
  validatePublicHostname,
} from '@/lib/server/security';

describe('/api/resolve-target hostname validation, DoH resolution, private filtering & rate limit', () => {
  beforeEach(() => {
    clearRateLimitBuckets();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearRateLimitBuckets();
  });

  it('strictly validates pure public hostnames (including IDNA) and rejects IPs, URIs, and reserved local suffixes', () => {
    expect(validatePublicHostname('cloudflare.com')).toEqual({
      valid: true,
      asciiHost: 'cloudflare.com',
    });
    expect(validatePublicHostname('bücher.de')).toEqual({
      valid: true,
      asciiHost: 'xn--bcher-kva.de',
    });

    // 拒绝纯 IP、整数/十六进制 IP 变体
    expect(validatePublicHostname('73.158.20.5').valid).toBe(false);
    expect(validatePublicHostname('2606:4700:4700::1111').valid).toBe(false);
    expect(validatePublicHostname('2130706433').valid).toBe(false);
    expect(validatePublicHostname('0x7f000001').valid).toBe(false);

    // 拒绝协议、凭据、路径、端口、空格
    expect(validatePublicHostname('https://example.com').valid).toBe(false);
    expect(validatePublicHostname('user@example.com').valid).toBe(false);
    expect(validatePublicHostname('example.com/path').valid).toBe(false);
    expect(validatePublicHostname('example.com:443').valid).toBe(false);
    expect(validatePublicHostname('example .com').valid).toBe(false);

    // 拒绝本机与内网保留域
    expect(validatePublicHostname('localhost').valid).toBe(false);
    expect(validatePublicHostname('sub.localhost').valid).toBe(false);
    expect(validatePublicHostname('printer.local').valid).toBe(false);
    expect(validatePublicHostname('db.internal').valid).toBe(false);
    expect(validatePublicHostname('router.lan').valid).toBe(false);
    expect(validatePublicHostname('nas.home.arpa').valid).toBe(false);
  });

  it('resolves A + AAAA via Cloudflare DoH, filters all private/bogon IPs, caps at 4+4, and enforces 20/min rate limit with Retry-After', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input));
        expect(url.hostname).toBe('cloudflare-dns.com');
        const qtype = url.searchParams.get('type');
        if (qtype === '1') {
          return new Response(
            JSON.stringify({
              Status: 0,
              Answer: [
                { type: 1, data: '127.0.0.1' }, // 私网回环 -> 剔除
                { type: 1, data: '10.0.0.5' }, // 私网 -> 剔除
                { type: 1, data: '104.16.132.229' },
                { type: 1, data: '104.16.133.229' },
                { type: 1, data: '104.16.134.229' },
                { type: 1, data: '104.16.135.229' },
                { type: 1, data: '104.16.136.229' }, // 超出 4 个上限 -> 截断
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              { type: 28, data: '::1' }, // 私网 -> 剔除
              { type: 28, data: 'fc00::1' }, // ULA -> 剔除
              { type: 28, data: '2606:4700::6810:84e5' },
              { type: 28, data: '2606:4700::6810:85e5' },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    const res = await getResolveTarget(
      new Request('http://localhost:3000/api/resolve-target?host=cloudflare.com', {
        headers: { 'cf-connecting-ip': '86.140.10.1' },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = (await res.json()) as {
      ok: boolean;
      hostname: string;
      primaryIp: string;
      ipv4: string[];
      ipv6: string[];
      ips: string[];
    };
    expect(body.ok).toBe(true);
    expect(body.hostname).toBe('cloudflare.com');
    expect(body.ipv4).toHaveLength(4);
    expect(body.ipv6).toHaveLength(2);
    expect(body.primaryIp).toBe('104.16.132.229');
    expect(body.ips).not.toContain('127.0.0.1');
    expect(body.ips).not.toContain('10.0.0.5');
    expect(body.ips).not.toContain('::1');
    expect(body.ips).not.toContain('fc00::1');

    // 仅解析到私网 IP 时返回 422 拦截
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '192.168.1.1' }] }),
          { status: 200 },
        );
      }),
    );
    const privRes = await getResolveTarget(
      new Request('http://localhost:3000/api/resolve-target?host=internal-only.example.com', {
        headers: { 'cf-connecting-ip': '86.140.10.2' },
      }),
    );
    expect(privRes.status).toBe(422);

    // 独立限流：每 IP 每分钟 20 次 -> 第 21 次返回 429 + Retry-After
    const limitHeaders = { 'cf-connecting-ip': '86.140.10.99' };
    for (let i = 0; i < 20; i += 1) {
      const r = await getResolveTarget(
        new Request('http://localhost:3000/api/resolve-target?host=127.0.0.1', {
          headers: limitHeaders,
        }),
      );
      expect(r.status).toBe(400);
    }
    const blocked = await getResolveTarget(
      new Request('http://localhost:3000/api/resolve-target?host=cloudflare.com', {
        headers: limitHeaders,
      }),
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
