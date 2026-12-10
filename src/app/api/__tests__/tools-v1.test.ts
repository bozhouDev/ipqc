import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getBlacklist } from '@/app/api/tools/v1/blacklist/route';
import { GET as getPurity } from '@/app/api/tools/v1/purity/route';
import { GET as getResidential } from '@/app/api/tools/v1/residential/route';
import {
  getIpRiskCacheKey,
  getPtrCacheKey,
  parseIp,
} from '@/lib/datasets/ip-utils';
import { SCORING_MODEL_VERSION } from '@/lib/scoring/rules-metadata';
import { resetHeavyGuardForTest } from '@/lib/server/heavy-guard';
import { resetDnsblBackoffState } from '@/lib/server/online-sources';
import { clearRateLimitBuckets } from '@/lib/server/security';
import { getStorage } from '@/lib/server/storage';
import {
  TOOLS_RATE_LIMIT_PER_DAY,
  TOOLS_RATE_LIMIT_PER_MIN,
  checkToolsAccess,
  emitToolCallEvent,
  parseToolkitUserAgent,
} from '@/lib/server/tools-api';
import type {
  ToolBlacklistResponse,
  ToolPurityResponse,
  ToolResidentialResponse,
} from '@/types/ipqc';

describe('/api/tools/v1/* endpoints, rate limits & tool_call telemetry', () => {
  let tmpCacheDir = '';
  let prevCacheDir: string | undefined;

  beforeAll(() => {
    tmpCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-tools-v1-cache-'));
    prevCacheDir = process.env.IPQC_CACHE_DIR;
    process.env.IPQC_CACHE_DIR = tmpCacheDir;
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
  });

  afterAll(() => {
    (globalThis as { __ipqcStorage?: unknown }).__ipqcStorage = undefined;
    if (prevCacheDir === undefined) delete process.env.IPQC_CACHE_DIR;
    else process.env.IPQC_CACHE_DIR = prevCacheDir;
    if (tmpCacheDir) {
      fs.rmSync(tmpCacheDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearRateLimitBuckets();
    resetHeavyGuardForTest();
    resetDnsblBackoffState();
  });

  it('serves /api/tools/v1/residential with Gates 1 & 4, neighborPtr, RIR URLs, noindex/no-store & zero raw neighbor hostnames', async () => {
    const storage = getStorage();
    const targetIp = '73.158.20.5';
    const parsed = parseIp(targetIp)!;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
    await storage.deleteNeighborPtrCache(`nbptr4:${parsed.cidr24}`);

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('ipwho.is')) {
        return new Response(
          JSON.stringify({
            success: true,
            country_code: 'US',
            country: 'United States',
            connection: { asn: 7922, org: 'Comcast Cable' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('type=12')) {
        const qname = new URL(url).searchParams.get('name') ?? '';
        const m = /^(\d+)\.20\.158\.73\.in-addr\.arpa$/i.exec(qname);
        const oct = m ? Number(m[1]) : 5;
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [
              {
                type: 12,
                TTL: 3600,
                data: `c-73-158-20-${oct}.hsd1.ca.comcast.net.`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('type=1') && url.includes('comcast.net')) {
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ type: 1, TTL: 3600, data: targetIp }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. 缺省 ?ip= 时自动使用调用方出口 IP，reportUrl 不回填 ?ip= 以便打开网页自检
    const selfRes = await getResidential(
      new Request('http://localhost:3000/api/tools/v1/residential', {
        headers: {
          host: 'ipqc.cc',
          'cf-connecting-ip': targetIp,
          'user-agent': 'ipqc-toolkit/0.1.0 (tool=residential; agent=claude-code)',
        },
      }),
    );
    expect(selfRes.status).toBe(200);
    expect(selfRes.headers.get('cache-control')).toContain('no-store');
    expect(selfRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const selfBody = (await selfRes.json()) as ToolResidentialResponse;
    expect(selfBody.ok).toBe(true);
    expect(selfBody.ip).toBe(targetIp);
    expect(selfBody.ruleBundleVersion).toBe('2026.12.10-v1');
    expect(selfBody.gates.networkAttribution.status).toBe('pass');
    expect(selfBody.gates.reverseDns.status).toBe('pass');
    expect(selfBody.neighborPtr?.applicable).toBe(true);
    expect(selfBody.neighborPtr?.sampled).toBe(8);
    expect(selfBody.neighborPtr?.sameTemplate).toBe(8);
    expect(selfBody.officialRegistryUrls.arin).toContain('search.arin.net');
    expect(selfBody.officialRegistryUrls.registro_br).toContain('rdap.registro.br');
    expect(selfBody.reportUrl).toBe('https://ipqc.cc/?ref=ipqc-toolkit&agent=claude-code');
    // 绝不泄露任何邻居原始主机名
    expect(JSON.stringify(selfBody)).not.toContain('c-73-158-20-10.hsd1.ca.comcast.net');
    expect(JSON.stringify(selfBody)).not.toContain('c-73-158-20-250.hsd1.ca.comcast.net');

    // 2. 显式 ?ip= 时 reportUrl 带 ?ip=...&ref=ipqc-toolkit&agent=...
    const explicitRes = await getResidential(
      new Request('http://localhost:3000/api/tools/v1/residential?ip=73.158.20.5', {
        headers: {
          host: 'ipqc.cc',
          'cf-connecting-ip': '86.140.10.1',
          'user-agent': 'ipqc-toolkit/0.1.0 (tool=residential; agent=codex)',
        },
      }),
    );
    const explicitBody = (await explicitRes.json()) as ToolResidentialResponse;
    expect(explicitBody.reportUrl).toBe(
      'https://ipqc.cc/?ip=73.158.20.5&ref=ipqc-toolkit&agent=codex',
    );

    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
    await storage.deleteNeighborPtrCache(`nbptr4:${parsed.cidr24}`);
  });

  it('serves /api/tools/v1/purity and /api/tools/v1/blacklist with grouped 9-zone DNSBL & offline flags', async () => {
    const storage = getStorage();
    const targetIp = '86.140.10.55';
    const parsed = parseIp(targetIp)!;
    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('ipwho.is')) {
          return new Response(
            JSON.stringify({
              success: true,
              country_code: 'US',
              country: 'United States',
              connection: { asn: 7922, org: 'Comcast Cable' },
            }),
            { status: 200 },
          );
        }
        if (url.includes('bl.blocklist.de')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '127.0.0.3' }] }),
            { status: 200 },
          );
        }
        if (url.includes('dnsbl.dronebl.org')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '127.0.0.8' }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
      }),
    );

    const purityRes = await getPurity(
      new Request(`http://localhost:3000/api/tools/v1/purity?ip=${targetIp}`, {
        headers: {
          host: 'ipqc.cc',
          'user-agent': 'ipqc-toolkit/0.1.0 (tool=purity; agent=cursor)',
        },
      }),
    );
    expect(purityRes.status).toBe(200);
    expect(purityRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const purityBody = (await purityRes.json()) as ToolPurityResponse;
    expect(purityBody.ok).toBe(true);
    expect(purityBody.modelVersion).toBe(SCORING_MODEL_VERSION);
    expect(purityBody.score.breakdown.length).toBeGreaterThan(0);
    expect(purityBody.reportUrl).toBe(
      `https://ipqc.cc/?ip=${targetIp}&ref=ipqc-toolkit&agent=cursor`,
    );

    const blRes = await getBlacklist(
      new Request(`http://localhost:3000/api/tools/v1/blacklist?ip=${targetIp}`, {
        headers: {
          host: 'ipqc.cc',
          'user-agent': 'ipqc-toolkit/0.1.0 (tool=blacklist; agent=gemini-cli)',
        },
      }),
    );
    expect(blRes.status).toBe(200);
    expect(blRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const blBody = (await blRes.json()) as ToolBlacklistResponse;
    expect(blBody.ok).toBe(true);
    expect(blBody.dnsblParserVersion).toBe(2);
    expect(blBody.stats).toEqual({
      applicable: 9,
      succeeded: 9,
      listed: 2,
      failed: 0,
    });
    expect(blBody.zones).toHaveLength(9);
    expect(blBody.grouped.attack.some((z) => z.zoneId === 'blocklist_de')).toBe(true);
    expect(blBody.grouped.proxy_abuse.some((z) => z.zoneId === 'dronebl')).toBe(true);
    expect(blBody.grouped.mail_policy.length).toBeGreaterThan(0);
    expect(blBody.grouped.tor_exit.some((z) => z.zoneId === 'dan_torexit')).toBe(true);
    expect(blBody.reportUrl).toBe(
      `https://ipqc.cc/?ip=${targetIp}&ref=ipqc-toolkit&agent=gemini-cli`,
    );

    await storage.deleteIpRiskCache(getIpRiskCacheKey(parsed));
    await storage.deletePtrCache(getPtrCacheKey(parsed));
  });

  it('enforces per-caller sliding window rate limit (10/min -> HTTP 429 + Retry-After) and sanitizes UA & tool_call telemetry without clientIp', async () => {
    // UA 解析白名单与 IP 注入防护
    expect(
      parseToolkitUserAgent(
        'ipqc-toolkit/0.1.0 (tool=residential; agent=claude-code)',
        'residential',
      ),
    ).toEqual({ tool: 'residential', agent: 'claude-code', version: '0.1.0' });

    expect(
      parseToolkitUserAgent(
        'ipqc-toolkit/1.0 (tool=purity; agent=192.168.1.1)',
        'purity',
      ),
    ).toEqual({ tool: 'purity', agent: 'unknown', version: '1.0' });

    expect(parseToolkitUserAgent('curl/8.7.1', 'blacklist')).toEqual({
      tool: 'blacklist',
      agent: 'unknown',
      version: 'unknown',
    });

    // tool_call 埋点上报：无 clientIp、使用 FALLBACK_BROWSER_UA
    const umamiSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    const sent = await emitToolCallEvent(
      {
        tool: 'purity',
        agent: 'antigravity',
        version: '0.1.0',
        tier: 'extremely_clean',
        userAgent: 'ipqc-toolkit/0.1.0 (tool=purity; agent=antigravity)',
      },
      { base: 'https://stats.bozhouai.com', website: 'site-123' },
      umamiSpy as unknown as typeof fetch,
    );
    expect(sent).toBe(true);
    const [, init] = umamiSpy.mock.calls[0] as unknown as [string, RequestInit];
    const hdrs = init.headers as Record<string, string>;
    expect(hdrs['x-pw-client-ip']).toBeUndefined();
    expect(hdrs['user-agent']).toContain('Mozilla/5.0');
    const payload = JSON.parse(String(init.body)).payload;
    expect(payload).toMatchObject({
      website: 'site-123',
      url: '/api/tools/v1/purity',
      name: 'tool_call',
      data: {
        tool: 'purity',
        agent: 'antigravity',
        version: '0.1.0',
        tier: 'extremely_clean',
      },
    });

    // 10 次/分钟独立限流：第 11 次返回 HTTP 429 + Retry-After
    const callerHeaders = { 'cf-connecting-ip': '86.140.10.123' };
    for (let i = 0; i < TOOLS_RATE_LIMIT_PER_MIN; i += 1) {
      const okRes = await getPurity(
        new Request('http://localhost:3000/api/tools/v1/purity?ip=73.158.20.5&offline=1', {
          headers: callerHeaders,
        }),
      );
      expect(okRes.status).toBe(200);
    }

    const blockedRes = await getBlacklist(
      new Request('http://localhost:3000/api/tools/v1/blacklist?ip=73.158.20.5&offline=1', {
        headers: callerHeaders,
      }),
    );
    expect(blockedRes.status).toBe(429);
    expect(Number(blockedRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(blockedRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // 无效 IP -> 400；IPv6 -> 200 且 neighborPtr.applicable=false / DNSBL 全 unsupported
    const badRes = await getResidential(
      new Request('http://localhost:3000/api/tools/v1/residential?ip=invalid-ip'),
    );
    expect(badRes.status).toBe(400);

    const v6Res = await getResidential(
      new Request(
        'http://localhost:3000/api/tools/v1/residential?ip=2606%3A4700%3A4700%3A%3A1111&offline=1',
      ),
    );
    expect(v6Res.status).toBe(200);
    const v6Body = (await v6Res.json()) as ToolResidentialResponse;
    expect(v6Body.version).toBe(6);
    expect(v6Body.neighborPtr?.applicable).toBe(false);

    // 每日上限 300 次校验（跨分钟推进窗口累计到 300 次后，第 301 次被 429 拦截）
    clearRateLimitBuckets();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
    const dailyHeaders = new Headers({ 'cf-connecting-ip': '86.140.10.222' });
    for (let i = 0; i < TOOLS_RATE_LIMIT_PER_DAY; i += 1) {
      if (i > 0 && i % TOOLS_RATE_LIMIT_PER_MIN === 0) {
        vi.advanceTimersByTime(61_000);
      }
      expect(checkToolsAccess(dailyHeaders).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61_000);
    const dailyBlocked = checkToolsAccess(dailyHeaders);
    expect(dailyBlocked.allowed).toBe(false);
    if (!dailyBlocked.allowed) {
      expect(dailyBlocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    }
  });
});
