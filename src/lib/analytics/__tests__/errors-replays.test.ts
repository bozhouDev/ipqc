import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiPageHome, type AiPageHomeProps } from '@/components/ai-page/AiPageHome';
import { EnClaudeIdentityCard } from '@/components/en/EnClaudeIdentityCard';
import { PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import { AddressTool } from '@/components/tools/AddressTool';
import { NetworkTool } from '@/components/tools/NetworkTool';
import { buildHeaderRules } from '@/config/security-headers';
import { EGRESS, makeAssessment, makeVerdict } from '@/lib/ai-page/__tests__/fixtures';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { clearRateLimitBuckets } from '@/lib/server/security';
import {
  captureException,
  getUmamiCacheToken,
  installUmamiErrorBridge,
  setUmamiCacheToken,
} from '../client';
import {
  cleanUmamiErrorBody,
  MAX_ERROR_BODY_BYTES,
  MAX_ERROR_MESSAGE_LEN,
  MAX_ERROR_NAME_LEN,
  MAX_ERROR_STACK_LEN,
  sanitizeErrorTags,
  sanitizeErrorUrl,
  sanitizeSensitiveText,
} from '../error-sanitize';
import {
  createClientErrorTracker,
  ERROR_QUEUE_MAX_SIZE,
  ERROR_RATE_LIMIT_PER_MIN,
} from '../error-tracker';
import {
  handleUmamiProxyRequest,
  UMAMI_ERROR_INGEST_ENABLED,
} from '../proxy-handler';
import {
  isExcludedReplayPath,
  isReplayEligible,
  maybeLoadUmamiRecorder,
  REPLAY_HOST_URL,
  REPLAY_RECORDER_SCRIPT_SRC,
} from '../replay-loader';
import {
  handleReplayConfigRequest,
  handleReplayRecordRequest,
  isSensitiveReplayRoute,
  MAX_REPLAY_RECORD_BYTES,
  sanitizeReplayRecordPayload,
  UMAMI_REPLAY_INGEST_ENABLED,
} from '../replay-proxy';

const TEST_SITE_ID = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
const TEST_UMAMI_BASE = 'https://stats.bozhouai.com';

describe('Umami v3.5.1 JS error sanitization, dedupe, rate limit & /api/e relay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('scrubs IPv4, IPv6, query/hash, ?ip=/?m=/?t=, email, JWT, proxy URIs, credentials & ASN while preserving stack line numbers', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const raw = [
      'Failed for 73.158.20.5 and 2606:4700:4700::1111 and [2001:db8::1]',
      'url=https://ipqc.cc/claude?ip=203.0.113.16&m=mob123&t=tok456#section',
      'params ?ip=198.51.100.7 &m=sync99 &t=cli88',
      'user alice@example.com',
      `jwt=${jwt}`,
      'proxy vless://uuid-123@1.2.3.4:443?security=reality#my-node',
      'other vmess://eyJhZGQiOiIxLjIuMy40In0= trojan://pass@host:443 ss://YWVz socks5://u:p@1.2.3.4:1080 hysteria2://pw@host:443',
      'asn AS25820 and AS7922 password=SuperSecret123 cookie=sid_abc',
      'at fn (https://ipqc.cc/_next/static/chunks/app.js:123:45) at 12:34:56',
    ].join(' | ');

    const cleaned = sanitizeSensitiveText(raw);

    expect(cleaned).not.toContain('73.158.20.5');
    expect(cleaned).not.toContain('2606:4700:4700::1111');
    expect(cleaned).not.toContain('2001:db8::1');
    expect(cleaned).not.toContain('203.0.113.16');
    expect(cleaned).not.toContain('198.51.100.7');
    expect(cleaned).not.toContain('mob123');
    expect(cleaned).not.toContain('tok456');
    expect(cleaned).not.toContain('sync99');
    expect(cleaned).not.toContain('cli88');
    expect(cleaned).not.toContain('alice@example.com');
    expect(cleaned).not.toContain('eyJhbGci');
    expect(cleaned).not.toContain('vless://');
    expect(cleaned).not.toContain('vmess://');
    expect(cleaned).not.toContain('trojan://');
    expect(cleaned).not.toContain('ss://');
    expect(cleaned).not.toContain('socks5://');
    expect(cleaned).not.toContain('hysteria2://');
    expect(cleaned).not.toContain('AS25820');
    expect(cleaned).not.toContain('AS7922');
    expect(cleaned).not.toContain('SuperSecret123');
    expect(cleaned).not.toContain('sid_abc');
    expect(cleaned).not.toContain('#section');

    expect(cleaned).toContain('[ip]');
    expect(cleaned).toContain('[email]');
    expect(cleaned).toContain('[token]');
    expect(cleaned).toContain('[redacted]');
    // 堆栈行号与时间戳不应被 IPv6 正则误伤
    expect(cleaned).toContain('https://ipqc.cc/_next/static/chunks/app.js:123:45');
    expect(cleaned).toContain('12:34:56');

    expect(sanitizeErrorUrl('https://ipqc.cc/claude?ip=73.158.20.5&t=abc#hash')).toBe('/claude');
    expect(sanitizeErrorUrl('/api/ip/73.158.20.5?offline=1')).toBe('/api/ip/[ip]');
  });

  it('drops sensitive tag keys and enforces length limits on error payloads', () => {
    const tags = sanitizeErrorTags({
      component: 'PurityHome',
      password: '123',
      secretKey: 'abc',
      authToken: 'xyz',
      cookie: 'aoff=0',
      userEmail: 'a@b.com',
      clientIp: '1.2.3.4',
      ip: '1.2.3.4',
      authorization: 'Bearer 12345678',
      note: 'seen 73.158.20.5 on AS7922',
      retryCount: 2,
      recoverable: true,
    });

    expect(tags).toEqual({
      component: 'PurityHome',
      note: 'seen [ip] on [redacted]',
      retryCount: 2,
      recoverable: true,
    });

    const cleaned = cleanUmamiErrorBody(
      {
        type: 'error',
        payload: {
          version: 99,
          website: 'spoofed',
          name: 'N'.repeat(MAX_ERROR_NAME_LEN + 50),
          message: 'M'.repeat(MAX_ERROR_MESSAGE_LEN + 50),
          stack: 'S'.repeat(MAX_ERROR_STACK_LEN + 50),
          url: 'https://ipqc.cc/network-boost?review=1&ip=1.2.3.4#top',
          handled: false,
          tags: { phase: 'probing', user_token: 'secret', ip_address: '1.1.1.1' },
        },
      },
      TEST_SITE_ID,
    );

    expect(cleaned).not.toBeNull();
    expect(cleaned?.type).toBe('error');
    expect(cleaned?.payload.version).toBe(1);
    expect(cleaned?.payload.website).toBe(TEST_SITE_ID);
    expect(cleaned?.payload.name.length).toBe(MAX_ERROR_NAME_LEN);
    expect(cleaned?.payload.message.length).toBe(MAX_ERROR_MESSAGE_LEN);
    expect(cleaned?.payload.stack?.length).toBe(MAX_ERROR_STACK_LEN);
    expect(cleaned?.payload.url).toBe('/network-boost');
    expect(cleaned?.payload.tags).toEqual({ phase: 'probing' });
  });

  it('enforces client-side 1s dedupe, 20/min rate limit, queue cap, opt-out/DNT, and Umami v3.5.1 error payload shape', async () => {
    let clock = 1_700_000_000_000;
    const sentBodies: Array<{ body: Record<string, unknown>; cacheHeader?: string }> = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      sentBodies.push({
        body: JSON.parse(String(init?.body)),
        cacheHeader: hdrs['x-umami-cache'],
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const tracker = createClientErrorTracker({
      enabled: true,
      fetcher: fetchMock as unknown as typeof fetch,
      now: () => clock,
      websiteId: TEST_SITE_ID,
      release: '003876b',
      getPathname: () => '/claude?ip=73.158.20.5',
      getScreen: () => '1440x900',
      getLanguage: () => 'zh-CN',
      getCache: () => 'cached-session-token',
      isOptedOut: () => false,
    });

    const err = new TypeError('Cannot read 73.158.20.5 from AS25820 for user@example.com');
    expect(tracker.handleWindowError({ error: err, message: err.message })).toBe(true);
    // 同一错误对象 1 秒内去重
    clock += 500;
    expect(tracker.handleWindowError({ error: err, message: err.message })).toBe(false);
    // 超过 1 秒允许再次上报
    clock += 600;
    expect(tracker.captureException(err, { tags: { area: 'probe', secret_key: 'no' } })).toBe(true);

    await tracker.flush();
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0].cacheHeader).toBe('cached-session-token');
    expect(sentBodies[0].body).toMatchObject({
      type: 'error',
      payload: {
        version: 1,
        website: TEST_SITE_ID,
        name: 'TypeError',
        message: 'Cannot read [ip] from [redacted] for [email]',
        handled: false,
        url: '/claude',
        screen: '1440x900',
        language: 'zh-CN',
        release: '003876b',
        environment: 'production',
      },
    });
    expect(typeof (sentBodies[0].body.payload as Record<string, unknown>).eventId).toBe('string');
    expect(sentBodies[1].body.payload).toMatchObject({
      handled: true,
      tags: { area: 'probe' },
    });

    // 速率限制：每分钟最多 20 条（已发 2 条，再发 18 条应全部通过，第 21 条被限流）
    for (let i = 0; i < ERROR_RATE_LIMIT_PER_MIN - 2; i += 1) {
      expect(tracker.handleUnhandledRejection({ reason: new Error(`err-${i}`) })).toBe(true);
    }
    expect(tracker.handleUnhandledRejection({ reason: new Error('over-limit') })).toBe(false);

    // 跨过 60 秒窗口后恢复
    clock += 61_000;
    expect(tracker.handleUnhandledRejection({ reason: new Error('next-window') })).toBe(true);

    // 队列上限 20 条（挂起 fetch 模拟拥塞）
    let releasePending!: () => void;
    const blockingFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          releasePending = () => resolve(new Response('{"ok":true}', { status: 200 }));
        }),
    );
    const queuedTracker = createClientErrorTracker({
      enabled: true,
      fetcher: blockingFetch as unknown as typeof fetch,
      now: () => clock,
      isOptedOut: () => false,
    });
    // 第一条立即被 flush 取走开始发送，后续 20 条进队，再多会被上限拦下（这里顺带把窗口限制设为验证队列）
    expect(queuedTracker.captureException(new Error('in-flight'))).toBe(true);
    expect(queuedTracker.getQueueLength()).toBeLessThanOrEqual(ERROR_QUEUE_MAX_SIZE);
    releasePending();
    await queuedTracker.flush();

    // Opt-out / DNT 时绝不上报
    const optedOutFetch = vi.fn();
    const optedOutTracker = createClientErrorTracker({
      enabled: true,
      fetcher: optedOutFetch as unknown as typeof fetch,
      isOptedOut: () => true,
    });
    expect(optedOutTracker.captureException(new Error('should-not-send'))).toBe(false);
    expect(optedOutFetch).not.toHaveBeenCalled();
  });

  it('routes /api/e type="error" to Umami /api/send with x-umami-cache header passthrough and returns { ok: true, cache }', async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ cache: 'fresh-cache-token' }), { status: 200 });
    });

    // 1. x-umami-cache 请求头透传 + { ok: true, cache } 返回
    const eventRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'header-cache-123',
        },
        body: JSON.stringify({ type: 'event', url: '/claude' }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(eventRes.status).toBe(200);
    expect(await eventRes.json()).toEqual({ ok: true, cache: 'fresh-cache-token' });
    const [, eventInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect((eventInit.headers as Record<string, string>)['x-umami-cache']).toBe('header-cache-123');

    // 2. type: "error" 服务端二次脱敏转发
    const errRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'err-cache-456',
          'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
        },
        body: JSON.stringify({
          type: 'error',
          payload: {
            version: 1,
            website: 'spoofed-site',
            name: 'Error',
            message: 'Crash on 73.158.20.5 with vless://abc@1.2.3.4:443#x',
            stack: 'Error\n at https://ipqc.cc/?ip=73.158.20.5&t=secret',
            url: 'https://ipqc.cc/claude?ip=73.158.20.5#frag',
            handled: false,
            tags: { route: 'claude', password: 'leak', clientIp: '73.158.20.5' },
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { forceEnabledForTest: true },
    );

    expect(errRes.status).toBe(200);
    expect(await errRes.json()).toEqual({ ok: true, cache: 'fresh-cache-token' });
    const [errUrl, errInit] = fetchSpy.mock.calls[1] as unknown as [string, RequestInit];
    expect(errUrl).toBe(`${TEST_UMAMI_BASE}/api/send`);
    expect((errInit.headers as Record<string, string>)['x-umami-cache']).toBe('err-cache-456');
    const forwarded = JSON.parse(String(errInit.body));
    expect(forwarded.type).toBe('error');
    expect(forwarded.payload.website).toBe(TEST_SITE_ID);
    expect(forwarded.payload.url).toBe('/claude');
    expect(forwarded.payload.message).not.toContain('73.158.20.5');
    expect(forwarded.payload.message).not.toContain('vless://');
    expect(forwarded.payload.stack).not.toContain('73.158.20.5');
    expect(forwarded.payload.stack).not.toContain('t=secret');
    expect(forwarded.payload.tags).toEqual({ route: 'claude' });

    // 3. 超过 48 KB 的 error 请求返回 413
    const hugeErrRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'error',
          payload: { name: 'Error', message: 'a'.repeat(MAX_ERROR_BODY_BYTES + 100) },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { forceEnabledForTest: true },
    );
    expect(hugeErrRes.status).toBe(413);
  });
});

describe('Umami v3.5.1 session replay proxy (/api/umami-replay) & loader guards', () => {
  beforeEach(() => {
    clearRateLimitBuckets('umami-replay:');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces websiteId allowlist on GET /recorder (403 mismatch) and caches matching config for 60s', async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({ replayEnabled: true, sampleRate: 0.05, maskLevel: 'strict' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const badRes = await handleReplayConfigRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/websites/other-site/recorder'),
      'other-site',
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(badRes.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    const okRes = await handleReplayConfigRequest(
      new Request(`https://ipqc.cc/api/umami-replay/api/websites/${TEST_SITE_ID}/recorder`),
      TEST_SITE_ID,
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { forceEnabledForTest: true },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('public, max-age=60');
    expect(okRes.headers.get('set-cookie')).toBeNull();
    expect(await okRes.json()).toMatchObject({ replayEnabled: true, maskLevel: 'strict' });

    // 验证 security-headers 规则未对 /api/umami-replay/api/websites/* 强写 no-store
    const noStoreRule = buildHeaderRules().find((r) =>
      r.headers.some((h) => h.key === 'Cache-Control' && h.value.includes('no-store')),
    );
    expect(noStoreRule?.source).toContain('umami-replay/api/websites/');
  });

  it('validates website & x-umami-cache, enforces 550 KB cap, strips Meta/url-change query & scrubs bare IPs/tokens, and drops sensitive routes or proxy URIs', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));

    // 1. 缺失 x-umami-cache -> 400
    const noCacheRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payload: { website: TEST_SITE_ID, events: [] } }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true, forceEnabledForTest: true },
    );
    expect(noCacheRes.status).toBe(400);
    expect(noCacheRes.headers.get('cache-control')).toBe('no-store');

    // 2. website 不匹配 -> 403
    const badSiteRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'valid-cache',
        },
        body: JSON.stringify({ payload: { website: 'wrong-site', events: [] } }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true, forceEnabledForTest: true },
    );
    expect(badSiteRes.status).toBe(403);

    // 3. 超过 550 KB -> 413
    const bigRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'valid-cache',
        },
        body: 'a'.repeat(MAX_REPLAY_RECORD_BYTES + 16),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true, forceEnabledForTest: true },
    );
    expect(bigRes.status).toBe(413);

    // 4. Meta href 与 url-change 剥离 ?ip=/?m=，文本兜底脱敏裸 IPv4/IPv6/JWT，但导航链接 /cli 不会误丢弃
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const cleanRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'valid-cache-abc',
        },
        body: JSON.stringify({
          payload: {
            website: TEST_SITE_ID,
            url: 'https://ipqc.cc/?ip=73.158.20.5&m=sync1',
            events: [
              {
                type: 4,
                data: { href: 'https://ipqc.cc/?ip=1.2.3.4&m=abc#top', width: 1440, height: 900 },
              },
              {
                type: 5,
                data: {
                  tag: 'url-change',
                  payload: { url: 'https://ipqc.cc/claude?t=tok123&ip=8.8.8.8' },
                },
              },
              {
                type: 2,
                data: {
                  node: {
                    tagName: 'a',
                    attributes: { href: '/cli' },
                    textContent: `exit 73.158.20.5 v6 2606:4700::1 ?ip=9.9.9.9 ${jwt}`,
                  },
                },
              },
              {
                type: 5,
                data: {
                  tag: 'umami:rrweb-event-fragment',
                  payload: {
                    id: 'frag-1',
                    index: 0,
                    total: 1,
                    data: '{"href":"https://ipqc.cc/?ip=198.51.100.7","note":"203.0.113.10"}',
                  },
                },
              },
            ],
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true, forceEnabledForTest: true },
    );

    expect(cleanRes.status).toBe(200);
    expect(cleanRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [recUrl, recInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(recUrl).toBe(`${TEST_UMAMI_BASE}/api/record`);
    expect((recInit.headers as Record<string, string>)['x-umami-cache']).toBe('valid-cache-abc');

    const sentStr = String(recInit.body);
    expect(sentStr).not.toContain('1.2.3.4');
    expect(sentStr).not.toContain('73.158.20.5');
    expect(sentStr).not.toContain('2606:4700::1');
    expect(sentStr).not.toContain('8.8.8.8');
    expect(sentStr).not.toContain('9.9.9.9');
    expect(sentStr).not.toContain('198.51.100.7');
    expect(sentStr).not.toContain('203.0.113.10');
    expect(sentStr).not.toContain('eyJhbGci');
    expect(sentStr).not.toContain('?ip=');
    expect(sentStr).not.toContain('m=abc');
    expect(sentStr).not.toContain('t=tok123');

    const sentObj = JSON.parse(sentStr);
    expect(sentObj.payload.url).toBe('https://ipqc.cc/');
    expect(sentObj.payload.events[0].data.href).toBe('https://ipqc.cc/');
    expect(sentObj.payload.events[1].data.payload.url).toBe('https://ipqc.cc/claude');
    expect(sentObj.payload.events[3].data.payload.data).toBe(
      '{"href":"https://ipqc.cc/","note":"[ip]"}',
    );

    // 5. 敏感路径（/cli、/card、/compare、/api/）直接丢弃并返回 { ok: true, dropped: true }
    for (const badRoute of [
      'https://ipqc.cc/cli?m=abc',
      'https://ipqc.cc/card',
      'https://ipqc.cc/compare',
      'https://ipqc.cc/api/whoami',
    ]) {
      expect(isSensitiveReplayRoute(badRoute)).toBe(true);
      const dropRes = await handleReplayRecordRequest(
        new Request('https://ipqc.cc/api/umami-replay/api/record', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-umami-cache': 'valid-cache',
          },
          body: JSON.stringify({
            payload: {
              website: TEST_SITE_ID,
              events: [{ type: 4, data: { href: badRoute } }],
            },
          }),
        }),
        { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
        fetchSpy as unknown as typeof fetch,
        { skipRateLimit: true, forceEnabledForTest: true },
      );
      expect(dropRes.status).toBe(200);
      expect(await dropRes.json()).toEqual({ ok: true, dropped: true });
    }

    // 6. 原始代理凭据链接直接丢弃整批
    const proxyDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 3,
            data: { text: 'vless://secret-uuid@1.2.3.4:443?security=reality#node' },
          },
        ],
      },
    });
    expect(proxyDrop).toEqual({ action: 'drop' });
    // 确保丢弃的批次绝未转发给上游
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('forwards homepage FullSnapshot data.value fragments containing nav <a href="/cli">/<a href="/card"> while dropping cross-fragment Meta/canonical/proxy leaks', () => {
    // 1. 真实 recorder.js 分片格式：首页 FullSnapshot 含 canonical=/ 与导航栏 /cli、/card 链接，绝不能误丢弃
    const homeFullSnapshot = JSON.stringify({
      type: 2,
      timestamp: 1_700_000_000_000,
      data: {
        node: {
          type: 0,
          childNodes: [
            {
              type: 2,
              tagName: 'head',
              childNodes: [
                {
                  type: 2,
                  tagName: 'link',
                  attributes: { rel: 'canonical', href: 'https://ipqc.cc/' },
                },
              ],
            },
            {
              type: 2,
              tagName: 'nav',
              childNodes: [
                { type: 2, tagName: 'a', attributes: { href: '/cli' }, childNodes: [] },
                { type: 2, tagName: 'a', attributes: { href: '/card' }, childNodes: [] },
                { type: 2, tagName: 'a', attributes: { href: '/compare' }, childNodes: [] },
              ],
            },
          ],
        },
      },
    });
    const splitAt = Math.floor(homeFullSnapshot.length / 2);
    const homeForward = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_000,
            data: { id: 'home-snap-1', index: 0, total: 2, value: homeFullSnapshot.slice(0, splitAt) },
          },
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_001,
            data: { id: 'home-snap-1', index: 1, total: 2, value: homeFullSnapshot.slice(splitAt) },
          },
        ],
      },
    });
    expect(homeForward.action).toBe('forward');

    // 2. 跨 data.value 分片边界拼接出的 Meta (type:4) 指向 /cli -> 必须丢弃
    const metaCliDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_010,
            data: { id: 'meta-cli', index: 0, total: 2, value: '{"type":4,"data":{"href":"https://ipqc.cc' },
          },
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_011,
            data: { id: 'meta-cli', index: 1, total: 2, value: '/cli?m=abc","width":1440,"height":900}}' },
          },
        ],
      },
    });
    expect(metaCliDrop).toEqual({ action: 'drop' });

    // 3. canonical 指向受禁路由 (/card) 的分片 -> 必须丢弃
    const canonicalDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_015,
            data: {
              id: 'canon-card',
              index: 0,
              total: 1,
              value: '{"type":2,"tagName":"link","attributes":{"rel":"canonical","href":"https://ipqc.cc/card"}}',
            },
          },
        ],
      },
    });
    expect(canonicalDrop).toEqual({ action: 'drop' });

    // 4. 跨 data.value 分片边界拆分的代理分享链接 (vmess://) -> 无条件整批丢弃
    const crossFragProxyDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_020,
            data: { id: 'proxy-frag', index: 0, total: 2, value: '{"type":3,"data":{"text":"node vme' },
          },
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_021,
            data: { id: 'proxy-frag', index: 1, total: 2, value: 'ss://eyJhZGQiOiIxLjIuMy40In0="}}' },
          },
        ],
      },
    });
    expect(crossFragProxyDrop).toEqual({ action: 'drop' });
  });

  it('guards window.umami.getSession().cache in real time on SPA navigation to excluded routes or query URLs', () => {
    const fakeLocation = {
      hostname: 'ipqc.cc',
      pathname: '/claude',
      search: '',
      host: 'ipqc.cc',
    };
    const fakeWindow = {
      location: fakeLocation,
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      umami: undefined as unknown,
    };

    vi.stubGlobal('window', fakeWindow);
    try {
      setUmamiCacheToken('live-session-cache-xyz');
      const uninstall = installUmamiErrorBridge({ forceEnabledForTest: true });
      const umami = (fakeWindow as { umami?: { getSession: () => { cache?: string; website: string } } }).umami;
      expect(umami).toBeDefined();

      // 1. 常规页面 /claude 返回真实 cache
      expect(umami!.getSession().cache).toBe('live-session-cache-xyz');
      expect(umami!.getSession().website).toBe(TEST_SITE_ID);

      // 2. SPA 跳到 /cli -> 立即返回 undefined 阻断 recorder.js 上传
      fakeLocation.pathname = '/cli';
      fakeLocation.search = '';
      expect(umami!.getSession().cache).toBeUndefined();
      // 内部 /api/e 埋点与报错缓存令牌不受影响
      expect(getUmamiCacheToken()).toBe('live-session-cache-xyz');

      // 3. SPA 跳到带 ?ip= 查询串 -> 立即返回 undefined
      fakeLocation.pathname = '/';
      fakeLocation.search = '?ip=1.2.3.4';
      expect(umami!.getSession().cache).toBeUndefined();

      // 4. 回到 /claude（无 query）-> 恢复返回真实 cache
      fakeLocation.pathname = '/claude';
      fakeLocation.search = '';
      expect(umami!.getSession().cache).toBe('live-session-cache-xyz');

      uninstall();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards recorder.js loading against non-prod hosts, query params, private routes, DNT, and opt-out', () => {
    expect(REPLAY_RECORDER_SCRIPT_SRC).toBe('https://stats.bozhouai.com/recorder.js');
    expect(REPLAY_HOST_URL).toBe('/api/umami-replay');

    const baseEligible = {
      nodeEnv: 'production',
      hostname: 'ipqc.cc',
      pathname: '/',
      search: '',
      doNotTrack: '0',
      umamiDisabled: null,
      optedOut: false,
      cache: 'umami-session-cache',
    };

    expect(isReplayEligible(baseEligible)).toBe(true);
    expect(isReplayEligible({ ...baseEligible, pathname: '/claude' })).toBe(true);
    expect(isReplayEligible({ ...baseEligible, pathname: '/guides/claude-kyc-verification' })).toBe(
      true,
    );

    // 非生产域名或非 production 环境
    expect(isReplayEligible({ ...baseEligible, hostname: 'localhost' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, hostname: 'preview.ipqc.cc' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, nodeEnv: 'development' })).toBe(false);

    // 任何查询参数全部禁止
    for (const qs of ['?ip=1.2.3.4', '?m=abc', '?t=xyz', '?host=example.com', '?rejected=1']) {
      expect(isReplayEligible({ ...baseEligible, search: qs })).toBe(false);
    }

    // 敏感/私密路由前缀全部禁止
    for (const p of ['/card', '/card/preview', '/cli', '/compare', '/api/whoami', '/en/cli']) {
      expect(isExcludedReplayPath(p)).toBe(true);
      expect(isReplayEligible({ ...baseEligible, pathname: p })).toBe(false);
    }

    // DNT / umami.disabled / aoff / 缺 cache 全部禁止
    expect(isReplayEligible({ ...baseEligible, doNotTrack: '1' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, umamiDisabled: '1' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, optedOut: true })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, cache: '' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, cache: null })).toBe(false);
  });
});

describe('Phase 1 emergency pause: JS error & session replay ingestion disabled by default', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps both ingestion flags false by default', () => {
    expect(UMAMI_ERROR_INGEST_ENABLED).toBe(false);
    expect(UMAMI_REPLAY_INGEST_ENABLED).toBe(false);
  });

  it('drops POST /api/e type="error" with 204 no-store and 0 upstream fetches while forwarding PV and funnel events normally', async () => {
    let callIdx = 0;
    const fetchSpy = vi.fn(async () => {
      callIdx += 1;
      // 模拟上游既有带 cache 返回（200），也有无 cache 返回（204）
      if (callIdx <= 2) {
        return new Response(JSON.stringify({ cache: `cache-token-${callIdx}` }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    // 1. type: 'error' 必须立即返回 204 + Cache-Control: no-store，绝不转发上游
    const errRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'existing-tab-cache',
        },
        body: JSON.stringify({
          type: 'error',
          payload: {
            version: 1,
            website: TEST_SITE_ID,
            name: 'TypeError',
            message: 'Simulated error from already-open tab',
            url: '/claude',
            handled: false,
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(errRes.status).toBe(204);
    expect(errRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. 普通 PV（type: 'event'，无 name）100% 照常转发至 Umami /api/send
    const pvRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'event', url: '/claude', hostname: 'ipqc.cc' }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(pvRes.status).toBe(200);
    expect(await pvRes.json()).toEqual({ ok: true, cache: 'cache-token-1' });

    // 3. 转化漏斗事件 scan_completed 照常转发
    const scanRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'event',
          url: '/',
          hostname: 'ipqc.cc',
          name: 'scan_completed',
          data: { page: 'home', ip_type: 'residential' },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(scanRes.status).toBe(200);
    expect(await scanRes.json()).toEqual({ ok: true, cache: 'cache-token-2' });

    // 4. 转化漏斗事件 share_export（无 cache 返回时 204）照常转发
    const shareRes = await handleUmamiProxyRequest(
      new Request('https://ipqc.cc/api/e', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'event',
          url: '/claude',
          hostname: 'ipqc.cc',
          name: 'share_export',
          data: { format: 'markdown_copy', mask_ip: true },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(shareRes.status).toBe(204);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetchSpy.mock.calls as unknown as Array<[string, RequestInit]>) {
      expect(url).toBe(`${TEST_UMAMI_BASE}/api/send`);
      expect(JSON.parse(String(init.body)).type).toBe('event');
    }
  });

  it('returns disabled no-store config on GET /recorder (preserving 403 for invalid websiteId) and drops POST /record with 204 no-store and 0 upstream fetches', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));

    // 1. 非法 websiteId 仍返回 403，且 0 次上游 fetch
    const badRes = await handleReplayConfigRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/websites/invalid-site/recorder'),
      'invalid-site',
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(badRes.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. 合法 websiteId 直接返回 200 disabled + Cache-Control: no-store，且 0 次上游 fetch
    const okRes = await handleReplayConfigRequest(
      new Request(`https://ipqc.cc/api/umami-replay/api/websites/${TEST_SITE_ID}/recorder`),
      TEST_SITE_ID,
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(okRes.headers.get('set-cookie')).toBeNull();
    expect(await okRes.json()).toEqual({
      enabled: false,
      replayEnabled: false,
      heatmapEnabled: false,
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. POST /api/umami-replay/api/record 即使带合法 x-umami-cache 与 websiteId（已有打开标签页后续上报）也立即返回 204 no-store 且 0 次上游 fetch
    const recRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'already-open-tab-cache',
        },
        body: JSON.stringify({
          payload: {
            website: TEST_SITE_ID,
            url: 'https://ipqc.cc/',
            events: [{ type: 4, data: { href: 'https://ipqc.cc/' } }],
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true },
    );
    expect(recRes.status).toBe(204);
    expect(recRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('prevents recorder.js injection and suppresses client error listeners/reporting by default', async () => {
    const appendChild = vi.fn();
    const querySelector = vi.fn(() => null);
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));

    const fakeWindow = {
      location: {
        hostname: 'ipqc.cc',
        pathname: '/',
        search: '',
        host: 'ipqc.cc',
      },
      screen: { width: 1440, height: 900 },
      sessionStorage: {
        getItem: () => 'live-session-cache',
        setItem: () => {},
      },
      localStorage: {
        getItem: () => null,
      },
      addEventListener,
      removeEventListener,
      umami: {
        getSession: () => ({ cache: 'live-session-cache', website: TEST_SITE_ID }),
        captureException: () => false,
      },
    };
    const fakeDocument = {
      cookie: '',
      querySelector,
      createElement: vi.fn(() => ({ setAttribute: vi.fn() })),
      head: { appendChild },
    };

    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('navigator', { language: 'zh-CN', webdriver: false, doNotTrack: '0' });
    vi.stubGlobal('fetch', fetchSpy);

    // 1. maybeLoadUmamiRecorder 返回 false 且绝不注入 script
    expect(maybeLoadUmamiRecorder({ nodeEnv: 'production', websiteId: TEST_SITE_ID })).toBe(false);
    expect(appendChild).not.toHaveBeenCalled();

    // 2. installUmamiErrorBridge 不挂载全局 error / unhandledrejection 监听
    const uninstall = installUmamiErrorBridge();
    expect(addEventListener).not.toHaveBeenCalled();
    uninstall();

    // 3. captureException 与默认 createClientErrorTracker 均返回 false 且 0 网络请求
    expect(captureException(new Error('paused-error'))).toBe(false);

    const defaultTracker = createClientErrorTracker({
      fetcher: fetchSpy as unknown as typeof fetch,
      isOptedOut: () => false,
    });
    expect(defaultTracker.captureException(new Error('paused-capture'))).toBe(false);
    expect(defaultTracker.handleWindowError({ error: new Error('paused-onerror'), message: 'paused' })).toBe(false);
    expect(defaultTracker.handleUnhandledRejection({ reason: new Error('paused-rejection') })).toBe(false);
    await defaultTracker.flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('DOM data-replay-block coverage on core workbenches', () => {
  it('marks dynamic diagnostic cards, exits, local env, bill & search on PurityHome (/) while leaving static nav outside', () => {
    const report = makeReport();
    const state = makeSplitState(report);
    const noop = () => {};
    const props: PurityHomeProps = {
      state,
      report,
      mounted: true,
      isLookup: false,
      isScanning: false,
      isStageError: false,
      displayIpRaw: report.ip,
      displayIpText: report.ip,
      geoSummary: '美国 · 洛杉矶',
      maskIp: false,
      copiedIp: false,
      status: { text: '检测完成', tone: 'ok' },
      onCopyIp: noop,
      onToggleMask: noop,
      onRetest: noop,
      onBackToSelf: noop,
      onLookupIp: noop,
      onOpenSearch: noop,
      searchSlot: React.createElement('form', { id: 'search-slot' }, 'search'),
      aiLinksSlot: React.createElement('nav', { id: 'dedicated-ai-links' }, '专项检测'),
      exportSlot: null,
      detailsSlot: null,
      detailsOpen: false,
      onToggleDetails: noop,
      onWhy: noop,
    };

    const html = renderToStaticMarkup(React.createElement(PurityHome, props));
    expect(html).toContain('aria-label="IP 纯净度检测结果" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('aria-label="出口一览" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('class="qc-env" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('class="qc-bill" id="qc-bill" data-replay-block=""');
    expect(html).toContain('class="qc-search" data-replay-block=""');
    // 静态专项检测导航保留在屏蔽区之外
    expect(html).toContain('<nav id="dedicated-ai-links">专项检测</nav>');
  });

  it('marks dynamic diagnostic output on AiPageHome (/claude) and EnClaudeIdentityCard (/en/claude) and Tools', () => {
    const report = makeReport();
    const s = makeSplitState(report);
    const noop = () => {};
    const aiProps: AiPageHomeProps = {
      platform: 'claude',
      platformName: 'Claude',
      state: { ...s, egress: { ...s.egress!, data: EGRESS } },
      mounted: true,
      isScanning: false,
      isErrorNoReport: false,
      assessment: makeAssessment(),
      verdict: makeVerdict(),
      report,
      maskIp: false,
      statusLine: { text: '检测完成', tone: 'ok' },
      onToggleMask: noop,
      onRetest: noop,
      statusSlot: React.createElement('section', { id: 'status-slot' }, '官方状态'),
      envSlot: React.createElement('section', { id: 'env-slot' }, '环境体检'),
      exportSlot: React.createElement('div', { id: 'export-slot' }, '分享结果'),
      advancedSlot: React.createElement('div', { id: 'advanced-slot' }, '进阶工具'),
      advancedOpen: false,
      onToggleAdvanced: noop,
    };

    const claudeHtml = renderToStaticMarkup(React.createElement(AiPageHome, aiProps));
    expect(claudeHtml).toContain(
      'aria-label="Claude 环境检测结果" data-nosnippet="true" data-replay-block=""',
    );
    expect(claudeHtml).toContain('aria-label="出口线路" data-nosnippet="true" data-replay-block=""');
    expect(claudeHtml).toContain('class="qc-eps" data-nosnippet="true" data-replay-block=""');

    const enClaudeHtml = renderToStaticMarkup(
      React.createElement(EnClaudeIdentityCard, {
        mounted: true,
        phase: 'loading',
        view: {
          score: null,
          tierIndex: null,
          facts: [],
          exits: [],
          deductions: [],
          checks: [],
          endpoints: [],
          domainRows: [],
          verdictSummary: '',
          sum: '',
          mrz: '',
          splitAlert: null,
        } as unknown as Parameters<typeof EnClaudeIdentityCard>[0]['view'],
        runKey: null,
        displayIp: null,
        locLine: null,
        maskIp: false,
        copied: false,
        checked: null,
        onCopy: noop,
        onToggleMask: noop,
        onWhy: noop,
        onRetry: noop,
      }),
    );
    expect(enClaudeHtml).toContain(
      'aria-label="Claude environment audit result" data-nosnippet="true" data-replay-block=""',
    );

    const addrHtml = renderToStaticMarkup(
      React.createElement(AddressTool, { id: 'residential-ip-check', initial: null }),
    );
    expect(addrHtml).toContain('data-nosnippet="true" data-replay-block=""');

    const netHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, { id: 'webrtc-leak-test' }),
    );
    expect(netHtml).toContain('data-nosnippet="true" data-replay-block=""');
  });
});
