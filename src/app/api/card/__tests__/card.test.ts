import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, HEAD, POST } from '@/app/api/card/route';
import { GET as getVersion } from '@/app/api/version/route';
import { buildHeaderRules } from '@/config/security-headers';
import { resetCardAggregateMetrics } from '@/lib/card/card-metrics';
import {
  escapeXml,
  formatCardIp,
  getFallbackCardSvg,
  renderVisitorCardSvg,
  truncateCardText,
} from '@/lib/card/render-card-svg';
import { parseIp } from '@/lib/datasets/ip-utils';
import { evaluateIpReport } from '@/lib/scoring';
import {
  clearRateLimitBuckets,
  getRateLimitBucketCount,
} from '@/lib/server/security';
import * as storageModule from '@/lib/server/storage';
import type { VersionInfo } from '@/types/ipqc';

describe('/api/card stateless visitor SVG card', () => {
  beforeEach(() => {
    clearRateLimitBuckets('card-');
    resetCardAggregateMetrics();
  });

  it('static & runtime zero-storage guarantee: never imports or calls StorageService', async () => {
    const routeSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'api', 'card', 'route.ts'),
      'utf8',
    );
    const rendererSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'lib', 'card', 'render-card-svg.ts'),
      'utf8',
    );
    const metricsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'lib', 'card', 'card-metrics.ts'),
      'utf8',
    );
    expect(routeSrc).not.toMatch(/\/server\/storage|getStorage\b/);
    expect(rendererSrc).not.toMatch(/\/server\/storage|getStorage\b/);
    expect(metricsSrc).not.toMatch(/\/server\/storage|getStorage\b/);

    const getStorageSpy = vi.spyOn(storageModule, 'getStorage');
    const res = await GET(
      new Request('https://ipqc.cc/api/card', {
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    expect(res.status).toBe(200);
    expect(getStorageSpy).not.toHaveBeenCalled();
    getStorageSpy.mockRestore();
  });

  it('sets anti-shared-cache, private cache, CORP, CSP sandbox, and noindex headers without Set-Cookie or ETag', async () => {
    const res = await GET(
      new Request('https://ipqc.cc/api/card', {
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers.get('cdn-cache-control')).toBe('no-store');
    expect(res.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
    const cc = res.headers.get('cache-control') || '';
    expect(cc).toContain('private');
    expect(cc).toContain('max-age=60');
    expect(cc).toContain('must-revalidate');
    expect(cc).not.toContain('public');
    expect(cc).not.toContain('s-maxage');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('etag')).toBeNull();

    const body = await res.text();
    expect(body).toContain('<svg ');
    expect(body).toContain('73.158.x.x');
    expect(body).not.toContain('73.158.20.5');
    expect(body).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(body).not.toContain('<script');
    expect(body).not.toContain('<foreignObject');

    const headRes = await HEAD(
      new Request('https://ipqc.cc/api/card', {
        method: 'HEAD',
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cdn-cache-control')).toBe('no-store');
    expect(await headRes.text()).toBe('');

    const postRes = POST();
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
    expect(postRes.headers.get('cache-control')).toBe('no-store');
    expect(postRes.headers.get('cdn-cache-control')).toBe('no-store');
    expect(postRes.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');

    // 确认 next.config 静态头规则不对 /api/card 硬写 Cache-Control（避免覆写 405 为 private, max-age=60）
    const cardRule = buildHeaderRules().find((r) => r.source === '/api/card');
    expect(cardRule?.headers.some((h) => h.key.toLowerCase() === 'cache-control')).toBe(false);
  });

  it('ignores ?ip= and unknown parameters, enforces mask/theme/size allowlist, and guards URL length <= 256', async () => {
    // 明确忽略 ?ip= 指定任意 IP
    const spoofedRes = await GET(
      new Request('https://ipqc.cc/api/card?ip=8.8.8.8&mask=0&foo=bar', {
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    const spoofedSvg = await spoofedRes.text();
    expect(spoofedSvg).toContain('73.158.20.5');
    expect(spoofedSvg).not.toContain('8.8.8.8');

    // IPv6 默认脱敏前两组 + ::xxxx
    const v6Res = await GET(
      new Request('https://ipqc.cc/api/card?theme=dark&size=compact', {
        headers: { 'cf-connecting-ip': '2606:4700:4700::1111' },
      }),
    );
    const v6Svg = await v6Res.text();
    expect(v6Svg).toContain('width="320" height="72"');
    expect(v6Svg).toContain('2606:4700::xxxx');
    expect(v6Svg).not.toContain('2606:4700:4700::1111');
    expect(v6Svg).not.toContain('prefers-color-scheme:dark');

    // auto 主题包含系统深色媒体查询
    const autoRes = await GET(
      new Request('https://ipqc.cc/api/card?theme=auto&size=standard', {
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    const autoSvg = await autoRes.text();
    expect(autoSvg).toContain('width="420" height="120"');
    expect(autoSvg).toContain('@media(prefers-color-scheme:dark)');

    // URL 总长 > 256 字节优雅降级，不裂图
    const longUrl = `https://ipqc.cc/api/card?padding=${'a'.repeat(260)}`;
    const longRes = await GET(
      new Request(longUrl, {
        headers: { 'cf-connecting-ip': '73.158.20.5' },
      }),
    );
    expect(longRes.status).toBe(200);
    expect(longRes.headers.get('x-ipqc-card-fallback')).toBe('url-too-long');
    expect(await longRes.text()).toContain('ipqc.cc');
  });

  it('renders private/local IP fallback cleanly and handles null/insufficient score without "null"', async () => {
    const privateRes = await GET(
      new Request('https://ipqc.cc/api/card', {
        headers: { 'x-forwarded-for': '192.168.1.25' },
      }),
    );
    expect(privateRes.status).toBe(200);
    const privateSvg = await privateRes.text();
    expect(privateSvg).toContain('本地/内网地址');
    expect(privateSvg).toContain('点击访问 ipqc.cc 查看公网报告');
    expect(privateSvg).not.toContain('null');

    // 证据不足（score.value === null）时必须显示「—」与「证据不足」，严禁出现 "null"
    const parsed = parseIp('198.18.0.1')!;
    const insufficientReport = evaluateIpReport({
      parsed,
      offline: {
        datasetsLoaded: false,
        builtAt: null,
        asn: {
          asn: null,
          org: null,
          country: null,
          category: null,
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: null,
          flaggedIps: 0,
          totalIpv4: 0,
          inAsnDrop: false,
        },
        geo: { countryCode: null, region: null, city: null, source: null },
        secondaryGeoCountry: null,
        registeredCountry: null,
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        neighbor24: { cidr24: null, flaggedCount: 0, highConfidenceCount: 0 },
        cloud: {
          matched: false,
          provider: null,
          isDatacenter: false,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      },
    });
    expect(insufficientReport.score.value).toBeNull();
    const insufficientSvg = renderVisitorCardSvg(insufficientReport, parsed, {
      theme: 'light',
      size: 'standard',
      mask: '1',
    });
    expect(insufficientSvg).toContain('>—<');
    expect(insufficientSvg).toContain('证据不足');
    expect(insufficientSvg).not.toMatch(/\bnull\b|NaN/);
  });

  it('escapes XML special characters strictly, truncates long org names <= 28 chars, and keeps fallback SVGs < 1KB', () => {
    expect(escapeXml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
    expect(truncateCardText('A'.repeat(40), 28).length).toBeLessThanOrEqual(28);
    expect(formatCardIp(parseIp('203.0.113.42')!, '1')).toBe('203.0.x.x');
    expect(formatCardIp(parseIp('2001:4860:4860::8888')!, '1')).toBe('2001:4860::xxxx');

    const parsed = parseIp('73.158.20.5')!;
    const xssReport = evaluateIpReport({
      parsed,
      offline: {
        datasetsLoaded: true,
        builtAt: '2026-12-09T00:00:00Z',
        asn: {
          asn: 7922,
          org: `<script>alert("xss")</script> & Very Long Provider Name Corp`,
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
        geo: { countryCode: 'US', region: null, city: null, source: 'DB-IP Lite' },
        secondaryGeoCountry: 'US',
        registeredCountry: 'US',
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        neighbor24: { cidr24: '73.158.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        cloud: {
          matched: false,
          provider: null,
          isDatacenter: false,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      },
    });
    const svg = renderVisitorCardSvg(xssReport, parsed, {
      theme: 'auto',
      size: 'standard',
      mask: '1',
    });
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');

    for (const size of ['standard', 'compact'] as const) {
      for (const theme of ['auto', 'light', 'dark'] as const) {
        const fb = getFallbackCardSvg(size, theme);
        expect(Buffer.byteLength(fb, 'utf8'), `fallback ${size}/${theme} < 1KB`).toBeLessThan(
          1024,
        );
        expect(fb).toContain('ipqc.cc');
      }
    }
  });

  it('enforces tier-1 per-IP / IPv6 /64 rate limit (30 req/min) with HTTP 200 static fallback SVG', async () => {
    for (let i = 0; i < 30; i += 1) {
      const ip = i % 2 === 0 ? '2606:4700:4700:1::1' : '2606:4700:4700:1::2';
      const res = await GET(
        new Request('https://ipqc.cc/api/card', {
          headers: { 'cf-connecting-ip': ip },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ipqc-card-fallback')).toBeNull();
    }

    // 第 31 次（同一 IPv6 /64）触发静态占位 SVG 降级
    const limited = await GET(
      new Request('https://ipqc.cc/api/card?size=compact', {
        headers: { 'cf-connecting-ip': '2606:4700:4700:1::3' },
      }),
    );
    expect(limited.status).toBe(200);
    expect(limited.headers.get('x-ipqc-card-fallback')).toBe('rate-limited');
    expect(limited.headers.get('cdn-cache-control')).toBe('no-store');
    expect(limited.headers.get('cache-control')).toContain('private');
    const body = await limited.text();
    expect(body).toContain('width="320" height="72"');
    expect(body).toContain('点击查看当前出口完整报告');
  });

  it('enforces tier-2 external Referer domain rate limit (180 req/min) while exempting ipqc.cc first-party referer', async () => {
    for (let i = 0; i < 180; i += 1) {
      const a = 11 + Math.floor(i / 250);
      const b = 1 + (i % 250);
      const res = await GET(
        new Request('https://ipqc.cc/api/card', {
          headers: {
            'cf-connecting-ip': `${a}.20.${b}.10`,
            referer: 'https://hot-blog.example.org/post/1',
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ipqc-card-fallback')).toBeNull();
    }

    // 同外站第 181 次触发 Referer 限流降级
    const refBlocked = await GET(
      new Request('https://ipqc.cc/api/card', {
        headers: {
          'cf-connecting-ip': '15.20.30.40',
          referer: 'https://hot-blog.example.org/post/2',
        },
      }),
    );
    expect(refBlocked.status).toBe(200);
    expect(refBlocked.headers.get('x-ipqc-card-fallback')).toBe('rate-limited');

    // 同域 https://ipqc.cc/card 不受外站 Referer 桶影响
    const selfRef = await GET(
      new Request('https://ipqc.cc/api/card', {
        headers: {
          'cf-connecting-ip': '15.20.30.41',
          referer: 'https://ipqc.cc/card',
        },
      }),
    );
    expect(selfRef.status).toBe(200);
    expect(selfRef.headers.get('x-ipqc-card-fallback')).toBeNull();
  });

  it('enforces tier-3 global circuit breaker (600 req/min), prevents bucket amplification, and tracks zero-privacy aggregate metrics', async () => {
    clearRateLimitBuckets();
    for (let i = 0; i < 600; i += 1) {
      const b = 1 + Math.floor(i / 250);
      const c = 1 + (i % 250);
      const res = await GET(
        new Request('https://ipqc.cc/api/card', {
          headers: { 'cf-connecting-ip': `23.${b}.${c}.10` },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ipqc-card-fallback')).toBeNull();
    }

    const bucketCountAtCircuitBreak = getRateLimitBucketCount();

    // 全局熔断后，连续 30 个全新随机 IP + 全新外站 Referer 必须 O(1) 直接降级，绝不新增任何内存桶键
    for (let j = 0; j < 30; j += 1) {
      const globalBlocked = await GET(
        new Request('https://ipqc.cc/api/card', {
          headers: {
            'cf-connecting-ip': `24.10.20.${j + 1}`,
            referer: `https://spam-site-${j}.example.net/page`,
          },
        }),
      );
      expect(globalBlocked.status).toBe(200);
      expect(globalBlocked.headers.get('x-ipqc-card-fallback')).toBe('rate-limited');
      expect(await globalBlocked.text()).toContain('ipqc.cc');
    }
    expect(getRateLimitBucketCount()).toBe(bucketCountAtCircuitBreak);

    // 通过只读运维端点 /api/version 核验零隐私纯聚合计数
    const verRes = await getVersion();
    const ver = (await verRes.json()) as VersionInfo;
    expect(ver.cardMetrics?.requests).toBe(630);
    expect(ver.cardMetrics?.rateLimited).toBe(30);
    expect(ver.cardMetrics?.rateLimitedBy).toEqual({ ip: 0, referer: 0, global: 30 });
    const serializedMetrics = JSON.stringify(ver.cardMetrics);
    expect(serializedMetrics).not.toContain('24.10.20.');
    expect(serializedMetrics).not.toContain('spam-site-');
  });
});
