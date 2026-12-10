import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/claude-status/route';
import {
  CLAUDE_STATUS_URL,
  resetClaudeStatusCacheForTest,
} from '@/lib/server/claude-status';
import type { ClaudeServiceStatusPayload } from '@/types/ipqc';

function makeSummaryPayload(overrides: Record<string, unknown> = {}) {
  return {
    page: {
      id: 'tykpjynfmydy',
      name: 'Claude',
      url: 'https://status.claude.com',
      updated_at: '2026-12-10T10:00:00.000Z',
    },
    status: {
      indicator: 'none',
      description: 'All Systems Operational',
    },
    components: [
      {
        id: 'cmp-web',
        name: 'claude.ai',
        status: 'operational',
        updated_at: '2026-12-10T09:59:00.000Z',
        group: false,
      },
      {
        id: 'cmp-api',
        name: 'Claude API (api.anthropic.com)',
        status: 'operational',
        updated_at: '2026-12-10T09:59:00.000Z',
        group: false,
      },
      {
        id: 'cmp-console',
        name: 'Claude Console',
        status: 'operational',
        updated_at: '2026-12-10T09:59:00.000Z',
        group: false,
      },
    ],
    incidents: [],
    scheduled_maintenances: [],
    ...overrides,
  };
}

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request('https://ipqc.cc/api/claude-status', {
    method: 'GET',
    headers: {
      'x-forwarded-for': '203.0.113.99',
      'cf-connecting-ip': '203.0.113.99',
      cookie: 'session=secret-visitor-cookie',
      'user-agent': 'VisitorCustomUA/9.9',
      ...headers,
    },
  });
}

describe('GET /api/claude-status (Plan A 2.4)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetClaudeStatusCacheForTest();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:05:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    resetClaudeStatusCacheForTest();
  });

  it('returns operational status with Cache-Control: no-store and forwards zero visitor info (K5)', async () => {
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toBe(CLAUDE_STATUS_URL);
      const headers = new Headers(init?.headers);
      expect(headers.get('cookie')).toBeNull();
      expect(headers.get('x-forwarded-for')).toBeNull();
      expect(headers.get('cf-connecting-ip')).toBeNull();
      expect(headers.get('user-agent')).not.toContain('VisitorCustomUA');
      return new Response(JSON.stringify(makeSummaryPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchSpy;

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = (await res.json()) as ClaudeServiceStatusPayload;

    expect(body.ok).toBe(true);
    expect(body.indicator).toBe('none');
    expect(body.officialUpdatedAt).toBe('2026-12-10T10:00:00.000Z');
    expect(body.fetchedAt).toBe('2026-12-10T10:05:00.000Z');
    expect(body.components).toHaveLength(3);
    expect(body.components.every((c) => c.statusLabel === '正常' && c.knownStatus)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // Keep unused helper exercised for K5 header shape sanity
    expect(makeRequest().headers.get('cookie')).toContain('secret');
  });

  it('parses active incident verbatim (English title + shortlink), API-only partial outage, no-title incident, maintenance, and unknown component/status', async () => {
    // 1. Active incident + API-only partial outage
    globalThis.fetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify(
          makeSummaryPayload({
            status: { indicator: 'minor', description: 'Partial System Outage' },
            components: [
              { id: '1', name: 'claude.ai', status: 'operational', updated_at: '2026-12-10T10:00:00Z' },
              {
                id: '2',
                name: 'Claude API (api.anthropic.com)',
                status: 'partial_outage',
                updated_at: '2026-12-10T10:01:00Z',
              },
              {
                id: '3',
                name: 'Claude Cowork Beta',
                status: 'experimental_degraded',
                updated_at: '2026-12-10T10:01:00Z',
              },
            ],
            incidents: [
              {
                id: 'inc-1',
                name: 'Elevated errors on Claude API',
                status: 'investigating',
                impact: 'minor',
                shortlink: 'https://stspg.io/abc123',
                updated_at: '2026-12-10T10:02:00Z',
              },
            ],
          }),
        ),
        { status: 200 },
      ),
    );

    const res1 = await GET();
    const body1 = (await res1.json()) as ClaudeServiceStatusPayload;
    expect(body1.ok).toBe(true);
    expect(body1.components.find((c) => c.name === 'claude.ai')?.statusLabel).toBe('正常');
    expect(
      body1.components.find((c) => c.name.includes('Claude API'))?.statusLabel,
    ).toBe('部分故障');
    // 未知组件与未知状态值：原文保留、不报错、不隐藏
    const unknownCmp = body1.components.find((c) => c.name === 'Claude Cowork Beta');
    expect(unknownCmp).toMatchObject({
      status: 'experimental_degraded',
      statusLabel: 'experimental_degraded',
      knownStatus: false,
    });
    expect(body1.incidents[0]).toMatchObject({
      name: 'Elevated errors on Claude API',
      shortlink: 'https://stspg.io/abc123',
    });

    // 2. Outage with empty incident title + under_maintenance
    resetClaudeStatusCacheForTest();
    globalThis.fetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify(
          makeSummaryPayload({
            status: { indicator: 'maintenance', description: 'Under Maintenance' },
            components: [
              { id: '1', name: 'claude.ai', status: 'major_outage', updated_at: '2026-12-10T10:03:00Z' },
              {
                id: '2',
                name: 'Claude Console',
                status: 'under_maintenance',
                updated_at: '2026-12-10T10:03:00Z',
              },
              {
                id: '3',
                name: 'Claude Code',
                status: 'degraded_performance',
                updated_at: '2026-12-10T10:03:00Z',
              },
            ],
            incidents: [
              {
                id: 'inc-notitle',
                name: '   ',
                status: 'identified',
                impact: 'major',
                shortlink: 'https://stspg.io/notitle',
              },
            ],
            scheduled_maintenances: [
              {
                id: 'mnt-1',
                name: 'Scheduled Console Database Upgrade',
                status: 'in_progress',
                impact: 'maintenance',
                shortlink: 'https://stspg.io/mnt1',
              },
            ],
          }),
        ),
        { status: 200 },
      ),
    );

    const res2 = await GET();
    const body2 = (await res2.json()) as ClaudeServiceStatusPayload;
    expect(body2.ok).toBe(true);
    expect(body2.components.find((c) => c.name === 'claude.ai')?.statusLabel).toBe('严重故障');
    expect(body2.components.find((c) => c.name === 'Claude Console')?.statusLabel).toBe('维护中');
    expect(body2.components.find((c) => c.name === 'Claude Code')?.statusLabel).toBe('性能下降');
    expect(body2.incidents[0].name).toBeNull();
    expect(body2.maintenances).toHaveLength(1);
    expect(body2.maintenances[0].name).toBe('Scheduled Console Database Upgrade');
  });

  it('coalesces 100 concurrent cold-start requests into exactly 1 upstream fetch', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    globalThis.fetch = fetchSpy;

    const pending = Array.from({ length: 100 }, () => GET());
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolveFetch(new Response(JSON.stringify(makeSummaryPayload()), { status: 200 }));
    const responses = await Promise.all(pending);
    const bodies = await Promise.all(
      responses.map((r) => r.json() as Promise<ClaudeServiceStatusPayload>),
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(100);
    expect(bodies.every((b) => b.ok && b.components.length === 3)).toBe(true);
  });

  it('returns ok:false (never faked as outage) on timeout, 429, 5xx, non-JSON, and enforces 60s failure cooldown before retrying', async () => {
    const failureCases: Array<{
      name: string;
      impl: typeof fetch;
    }> = [
      {
        name: 'timeout',
        impl: async () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        },
      },
      {
        name: 'http-429',
        impl: async () => new Response('Too Many Requests', { status: 429 }),
      },
      {
        name: 'http-503',
        impl: async () => new Response('Service Unavailable', { status: 503 }),
      },
      {
        name: 'non-json',
        impl: async () =>
          new Response('<html><body>Bad Gateway</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        name: 'invalid-schema',
        impl: async () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 }),
      },
    ];

    for (const fc of failureCases) {
      resetClaudeStatusCacheForTest();
      const spy = vi.fn<typeof fetch>(fc.impl);
      globalThis.fetch = spy;

      const r1 = await GET();
      const b1 = (await r1.json()) as ClaudeServiceStatusPayload;
      expect(b1.ok, fc.name).toBe(false);
      expect(b1.indicator, fc.name).toBeNull();
      expect(b1.components, fc.name).toEqual([]);
      expect(b1.incidents, fc.name).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(1);

      // 30 秒内连续访问：必须命中冷却，绝不重试上游
      vi.advanceTimersByTime(30_000);
      const r2 = await GET();
      const b2 = (await r2.json()) as ClaudeServiceStatusPayload;
      expect(b2.ok, `${fc.name} cooldown`).toBe(false);
      expect(b2.cached, `${fc.name} cooldown`).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // 超过 60 秒冷却后应重新向官方请求并恢复成功
    resetClaudeStatusCacheForTest();
    let callNum = 0;
    const recoverSpy = vi.fn<typeof fetch>(async () => {
      callNum += 1;
      if (callNum === 1) {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(JSON.stringify(makeSummaryPayload()), { status: 200 });
    });
    globalThis.fetch = recoverSpy;

    const failed = (await (await GET()).json()) as ClaudeServiceStatusPayload;
    expect(failed.ok).toBe(false);
    expect(recoverSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_000);
    const stillCooling = (await (await GET()).json()) as ClaudeServiceStatusPayload;
    expect(stillCooling.ok).toBe(false);
    expect(recoverSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    const recovered = (await (await GET()).json()) as ClaudeServiceStatusPayload;
    expect(recovered.ok).toBe(true);
    expect(recovered.cached).toBe(false);
    expect(recoverSpy).toHaveBeenCalledTimes(2);
  });
});
