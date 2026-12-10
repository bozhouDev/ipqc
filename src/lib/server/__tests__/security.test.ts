import { describe, expect, it } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import { evaluateIpReport } from '@/lib/scoring';
import {
  ANTHROPIC_DIRECT_CHECK_CMD,
  formatCliMarkdownCard,
  formatCliReport,
} from '@/lib/server/ip-service';
import {
  MAX_RATE_BUCKETS,
  checkRateLimit,
  clearRateLimitBuckets,
  extractClientIp,
  getRateLimitBucketCount,
  isRateLimitExceeded,
  signFeedbackToken,
  verifyFeedbackToken,
} from '@/lib/server/security';

describe('server security helpers', () => {
  it('extracts client IP prioritizing cf-connecting-ip, x-forwarded-for, x-real-ip', () => {
    const h1 = new Headers({
      'cf-connecting-ip': '73.158.20.5',
      'cf-ipcountry': 'US',
      'cf-ray': 'abc123-SJC',
      'x-forwarded-for': '1.2.3.4',
    });
    const r1 = extractClientIp(h1);
    expect(r1.parsed.normalized).toBe('73.158.20.5');
    expect(r1.detectedVia).toBe('cf-connecting-ip');
    expect(r1.cfCountry).toBe('US');
    expect(r1.cfColo).toBe('SJC');

    const h2 = new Headers({
      'x-forwarded-for': '10.0.0.1, 45.76.1.1, 172.16.0.5',
    });
    const r2 = extractClientIp(h2);
    expect(r2.parsed.normalized).toBe('45.76.1.1');
    expect(r2.detectedVia).toBe('x-forwarded-for');

    const r3 = extractClientIp(new Headers());
    expect(r3.parsed.normalized).toBe('127.0.0.1');
    expect(r3.detectedVia).toBe('local-fallback');
    expect(r3.localDevHint).toBeTruthy();
  });

  it('signs and verifies IP-bound anti-poisoning feedback tokens', () => {
    const token = signFeedbackToken('45.76.1.1');
    expect(verifyFeedbackToken('45.76.1.1', token)).toBe(true);
    expect(verifyFeedbackToken('73.158.20.5', token)).toBe(false);
    expect(verifyFeedbackToken('45.76.1.1', `${token}x`)).toBe(false);
    expect(verifyFeedbackToken('45.76.1.1', '1000.abcdef')).toBe(false);
  });

  it('enforces sliding window rate limits, read-only pre-check, and hard eviction cap <= 10,000', () => {
    clearRateLimitBuckets('test-cap-');
    const key = `test-rate-${Date.now()}`;
    const beforeCount = getRateLimitBucketCount();
    // 只读预检不会新建桶键
    expect(isRateLimitExceeded(key, 2, 60_000)).toBe(false);
    expect(getRateLimitBucketCount()).toBe(beforeCount);

    expect(checkRateLimit(key, 2, 60_000).allowed).toBe(true);
    expect(isRateLimitExceeded(key, 2, 60_000)).toBe(false);
    expect(checkRateLimit(key, 2, 60_000).allowed).toBe(true);
    expect(isRateLimitExceeded(key, 2, 60_000)).toBe(true);

    const blocked = checkRateLimit(key, 2, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);

    // 硬上限淘汰：同一窗口内灌入超过 10,000 个活跃键，桶总数仍恒 <= 10,000
    clearRateLimitBuckets();
    for (let i = 0; i < MAX_RATE_BUCKETS + 250; i += 1) {
      checkRateLimit(`test-cap-${i}`, 10, 60_000);
    }
    expect(getRateLimitBucketCount()).toBeLessThanOrEqual(MAX_RATE_BUCKETS);
    // 最旧键已被淘汰，最新键保留
    expect(isRateLimitExceeded('test-cap-0', 1, 60_000)).toBe(false);
    expect(isRateLimitExceeded(`test-cap-${MAX_RATE_BUCKETS + 249}`, 1, 60_000)).toBe(true);
    clearRateLimitBuckets();
  });

  it('formats CLI text & markdown reports without curl|bash and with clear egress disclaimers', () => {
    const report = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: {
        datasetsLoaded: true,
        builtAt: '2026-12-08T00:00:00Z',
        asn: {
          asn: 7922,
          org: 'Comcast Cable',
          country: 'US',
          category: 'isp',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 50_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'US', region: 'CA', city: 'San Jose', source: 'DB-IP Lite' },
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

    const cli = formatCliReport(report, {
      siteOrigin: 'https://ipqc.cc',
      cliSessionLinked: { token: 'abcd1234', browserIp: '73.158.20.5', same: true },
    });
    expect(cli).toContain('访问本站');
    expect(cli).toContain('访问海外网站或不同服务时的实际出口可能与此处不同');
    expect(cli).not.toContain('api.anthropic.com');
    expect(cli).not.toMatch(/Claude|OpenAI|Anthropic/i);
    expect(ANTHROPIC_DIRECT_CHECK_CMD).toContain('api.anthropic.com/v1/models');
    expect(cli).toContain('DB-IP');
    expect(cli).not.toMatch(/curl.*\|\s*(ba)?sh/i);

    const md = formatCliMarkdownCard(report, 'https://ipqc.cc');
    expect(md).toContain('73.158.20.5');
    expect(md).toContain('100 / 100');
  });
});
