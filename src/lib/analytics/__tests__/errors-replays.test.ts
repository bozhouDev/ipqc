import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiPageHome, type AiPageHomeProps } from '@/components/ai-page/AiPageHome';
import { EnClaudeIdentityCard } from '@/components/en/EnClaudeIdentityCard';
import { PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import { AddressTool } from '@/components/tools/AddressTool';
import { NetworkTool } from '@/components/tools/NetworkTool';
import { ChecklistSection } from '@/components/ui/ChecklistSection';
import { PlatformStatusRow } from '@/components/ui/PlatformStatusRow';
import { buildHeaderRules } from '@/config/security-headers';
import { EGRESS, makeAssessment, makeVerdict } from '@/lib/ai-page/__tests__/fixtures';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { clearRateLimitBuckets } from '@/lib/server/security';
import {
  captureException,
  getUmamiCacheToken,
  installUmamiErrorBridge,
  isReplayTerminatedForDocument,
  setUmamiCacheToken,
  terminateReplayForDocument,
  trackEvent,
} from '../client';
import {
  ALLOWED_ERROR_CODES,
  ALLOWED_ERROR_NAMES,
  cleanUmamiErrorBody,
  FIRST_PARTY_CHUNK_LINE_RE,
  MAX_ERROR_BODY_BYTES,
  MAX_SAFE_STACK_LINES,
  resolveControlledErrorPath,
  resolveErrorPageFromControlledPath,
  sanitizeErrorTags,
  sanitizeErrorUrl,
  sanitizeSafeErrorStack,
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
  __resetReplayLatchForTest,
  isExcludedReplayPath,
  isReplayEligible,
  maybeLoadUmamiRecorder,
  REPLAY_HOST_URL,
  REPLAY_RECORDER_SCRIPT_SRC,
} from '../replay-loader';
import {
  handleReplayConfigRequest,
  handleReplayRecordRequest,
  hasNonEmptyUrlQuery,
  isSensitiveReplayRoute,
  MAX_REPLAY_RECORD_BYTES,
  sanitizeReplayRecordPayload,
  UMAMI_REPLAY_INGEST_ENABLED,
} from '../replay-proxy';

const TEST_SITE_ID = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
const TEST_UMAMI_BASE = 'https://stats.bozhouai.com';

// 全量隔离虚构测试数据（绝不触碰任何真实用户或生产数据）
const MOCK_IPV4 = '203.0.113.42';
const MOCK_IPV6 = '2001:db8::99';
const MOCK_ISP = 'MockISP-ExampleNet';
const MOCK_ASN = 'AS64512';
const MOCK_PTR = 'ptr-fake.example.test';
const MOCK_CITY = 'TestCity';
const MOCK_PROXY_URI = 'vless://fake-uuid@203.0.113.42:443#fake';
const MOCK_JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.FakeSignatureValue1234567890';
const MOCK_SENSITIVE_TOKENS = [
  MOCK_IPV4,
  MOCK_IPV6,
  MOCK_ISP,
  MOCK_ASN,
  MOCK_PTR,
  MOCK_CITY,
  'vless://',
  'fake-uuid',
  'eyJhbGci',
  't=secret',
  '?ip=',
  'chrome-extension://',
  'evil.example',
];

describe('Phase 2 JS error closed-set whitelist sanitization, dedupe, rate limit & /api/e relay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps generic sanitizeSensitiveText working for fallback text scrubbing', () => {
    const raw = [
      `Failed for ${MOCK_IPV4} and ${MOCK_IPV6} and [${MOCK_IPV6}]`,
      `url=https://ipqc.cc/claude?ip=${MOCK_IPV4}&m=mob123&t=secret#section`,
      `jwt=${MOCK_JWT}`,
      `proxy ${MOCK_PROXY_URI}`,
      `asn ${MOCK_ASN} password=SuperSecret123 cookie=sid_abc`,
      'at fn (https://ipqc.cc/_next/static/chunks/app.js:123:45) at 12:34:56',
    ].join(' | ');

    const cleaned = sanitizeSensitiveText(raw);
    expect(cleaned).not.toContain(MOCK_IPV4);
    expect(cleaned).not.toContain(MOCK_IPV6);
    expect(cleaned).not.toContain('mob123');
    expect(cleaned).not.toContain('t=secret');
    expect(cleaned).not.toContain('eyJhbGci');
    expect(cleaned).not.toContain('vless://');
    expect(cleaned).not.toContain(MOCK_ASN);
    expect(cleaned).not.toContain('SuperSecret123');
    expect(cleaned).not.toContain('sid_abc');
    expect(cleaned).not.toContain('#section');
    expect(cleaned).toContain('https://ipqc.cc/_next/static/chunks/app.js:123:45');
    expect(cleaned).toContain('12:34:56');
  });

  it('resolves controlled error paths strictly (static allowlist, /guides/[slug], /other) and filters first-party chunk stacks only', () => {
    expect(resolveControlledErrorPath(`https://ipqc.cc/claude?ip=${MOCK_IPV4}&t=secret#frag`)).toBe(
      '/claude',
    );
    expect(resolveControlledErrorPath('/en/claude/')).toBe('/en/claude');
    expect(resolveControlledErrorPath('/residential-ip-check?foo=bar')).toBe(
      '/residential-ip-check',
    );
    expect(resolveControlledErrorPath(`/en/ip-blacklist-check?ip=${MOCK_IPV4}`)).toBe(
      '/en/ip-blacklist-check',
    );
    expect(resolveErrorPageFromControlledPath('/en/ip-blacklist-check')).toBe(
      'en_ip_blacklist_check',
    );
    expect(sanitizeErrorTags({ page: 'en_ip_blacklist_check' })).toEqual({
      page: 'en_ip_blacklist_check',
    });
    expect(resolveControlledErrorPath(`/en/ip-fraud-score?ip=${MOCK_IPV4}`)).toBe(
      '/en/ip-fraud-score',
    );
    expect(resolveErrorPageFromControlledPath('/en/ip-fraud-score')).toBe(
      'en_ip_fraud_score',
    );
    expect(sanitizeErrorTags({ page: 'en_ip_fraud_score' })).toEqual({
      page: 'en_ip_fraud_score',
    });
    expect(resolveControlledErrorPath('/guides/claude-kyc-verification?ip=203.0.113.42')).toBe(
      '/guides/[slug]',
    );
    expect(resolveControlledErrorPath(`/codex?ip=${MOCK_IPV4}&rejected=1`)).toBe('/codex');
    expect(resolveErrorPageFromControlledPath('/codex')).toBe('codex');
    expect(sanitizeErrorTags({ page: 'codex' })).toEqual({ page: 'codex' });
    expect(resolveControlledErrorPath(`/muse?ip=${MOCK_IPV4}`)).toBe('/muse');
    expect(resolveErrorPageFromControlledPath('/muse')).toBe('muse');
    expect(sanitizeErrorTags({ page: 'muse' })).toEqual({ page: 'muse' });
    expect(resolveControlledErrorPath(`/api/ip/${MOCK_IPV4}?offline=1`)).toBe('/other');
    expect(resolveControlledErrorPath(`/unknown/${MOCK_CITY}/${MOCK_ISP}`)).toBe('/other');
    expect(sanitizeErrorUrl('/network-boost?review=1&ip=203.0.113.42#top')).toBe('/network-boost');

    // 仅保留本站第一方静态分片坐标，最多 5 行；彻底过滤扩展、第三方 URL、查询串、异常原文
    const mixedStack = [
      `TypeError: Failed for ${MOCK_IPV4} ${MOCK_ISP} ${MOCK_ASN} ${MOCK_PTR} ${MOCK_CITY}`,
      `    at extFn (chrome-extension://fakeid/content.js:12:34)`,
      `    at thirdParty (https://evil.example/_next/static/chunks/spoof.js:1:2)`,
      `    at a (https://ipqc.cc/_next/static/chunks/app-111.js?ip=${MOCK_IPV4}&t=secret:10:20)`,
      `    at b (https://www.ipqc.cc/_next/static/chunks/main_222.js:30:40)`,
      `    at c (/_next/static/chunks/vendor.333.js:50:60)`,
      `    at d (https://ipqc.cc/_next/static/chunks/chunk-4.js:70:80)`,
      `    at e (https://ipqc.cc/_next/static/chunks/chunk-5.js:90:100)`,
      `    at f (https://ipqc.cc/_next/static/chunks/chunk-6.js:110:120)`,
    ].join('\n');

    const safeStack = sanitizeSafeErrorStack(mixedStack);
    expect(safeStack).toBeDefined();
    const lines = safeStack!.split('\n');
    expect(lines).toHaveLength(MAX_SAFE_STACK_LINES);
    for (const line of lines) {
      expect(FIRST_PARTY_CHUNK_LINE_RE.test(line)).toBe(true);
    }
    expect(lines).toEqual([
      '/_next/static/chunks/app-111.js:10:20',
      '/_next/static/chunks/main_222.js:30:40',
      '/_next/static/chunks/vendor.333.js:50:60',
      '/_next/static/chunks/chunk-4.js:70:80',
      '/_next/static/chunks/chunk-5.js:90:100',
    ]);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(safeStack).not.toContain(tok);
    }

    // 纯第三方/扩展堆栈无匹配时直接省略
    const thirdPartyOnlyStack = [
      `Error: ${MOCK_ISP} ${MOCK_CITY}`,
      '    at inject (chrome-extension://fakeid/inject.js:10:5)',
      '    at widget (https://evil.example/widget.js:2:3)',
    ].join('\n');
    expect(sanitizeSafeErrorStack(thirdPartyOnlyStack)).toBeUndefined();
  });

  it('enforces closed-set tags whitelist and strips all arbitrary free-text on both client and server', async () => {
    // 1. tags 闭集白名单校验
    const tags = sanitizeErrorTags({
      page: 'claude',
      source: 'window_error',
      category: 'script_runtime_error',
      isp: MOCK_ISP,
      asn: MOCK_ASN,
      city: MOCK_CITY,
      area: 'probe',
      route: 'claude',
      clientIp: MOCK_IPV4,
      note: `seen ${MOCK_PTR}`,
    });
    expect(tags).toEqual({
      page: 'claude',
      source: 'window_error',
      category: 'script_runtime_error',
    });

    // 非枚举值全部丢弃
    expect(
      sanitizeErrorTags({
        page: MOCK_CITY,
        source: 'forged_source',
        category: MOCK_ISP,
      }),
    ).toBeUndefined();

    // 2. 客户端报错采集器：注入全套虚构敏感词，断言输出零残留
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
      release: '2b99816',
      getPathname: () => `/claude?ip=${MOCK_IPV4}&t=secret`,
      getScreen: () => '1440x900',
      getLanguage: () => 'zh-CN',
      getCache: () => 'cached-session-token',
      isOptedOut: () => false,
    });

    const richErr = new TypeError(
      `Probe crashed ip=${MOCK_IPV4} ipv6=${MOCK_IPV6} isp=${MOCK_ISP} asn=${MOCK_ASN} ptr=${MOCK_PTR} city=${MOCK_CITY} jwt=${MOCK_JWT} proxy=${MOCK_PROXY_URI} ?ip=${MOCK_IPV4}&t=secret`,
    );
    richErr.stack = [
      `TypeError: ${richErr.message}`,
      '    at ext (chrome-extension://fakeid/inject.js:11:22)',
      `    at third (https://evil.example/app.js?ip=${MOCK_IPV4}:9:1)`,
      `    at run (https://ipqc.cc/_next/static/chunks/app-2b99816.js?t=secret:123:45)`,
    ].join('\n');

    expect(
      tracker.handleWindowError({
        error: richErr,
        message: richErr.message,
        filename: `chrome-extension://fakeid/inject.js?ip=${MOCK_IPV4}`,
        lineno: 11,
        colno: 22,
      }),
    ).toBe(true);

    // 同一错误对象 1 秒内去重
    clock += 500;
    expect(tracker.handleWindowError({ error: richErr, message: richErr.message })).toBe(false);

    // 超过 1 秒触发手动 captureException（附带非法自定义 tags，应全部丢弃）
    clock += 600;
    const thirdPartyErr = new Error(
      `Extension broke for ${MOCK_ISP} ${MOCK_CITY} ${MOCK_PTR} ${MOCK_IPV4}`,
    );
    thirdPartyErr.stack = 'Error\n at fn (chrome-extension://fakeid/ext.js:4:5)';
    expect(
      tracker.captureException(thirdPartyErr, {
        url: `/guides/claude-kyc-verification?ip=${MOCK_IPV4}&t=secret`,
        tags: {
          page: 'guide',
          customIsp: MOCK_ISP,
          rawIp: MOCK_IPV4,
          area: 'probe',
        },
      }),
    ).toBe(true);

    await tracker.flush();
    expect(sentBodies).toHaveLength(2);

    for (const entry of sentBodies) {
      const rawJson = JSON.stringify(entry.body);
      for (const tok of MOCK_SENSITIVE_TOKENS) {
        expect(rawJson).not.toContain(tok);
      }
      const p = entry.body.payload as Record<string, unknown>;
      expect(ALLOWED_ERROR_NAMES).toContain(p.name);
      expect(ALLOWED_ERROR_CODES).toContain(p.message);
    }

    expect(sentBodies[0].cacheHeader).toBe('cached-session-token');
    expect(sentBodies[0].body).toMatchObject({
      type: 'error',
      payload: {
        version: 1,
        website: TEST_SITE_ID,
        name: 'TypeError',
        message: 'script_runtime_error',
        stack: '/_next/static/chunks/app-2b99816.js:123:45',
        handled: false,
        url: '/claude',
        screen: '1440x900',
        language: 'zh-CN',
        release: '2b99816',
        environment: 'production',
        tags: {
          page: 'claude',
          source: 'window_error',
          category: 'script_runtime_error',
        },
      },
    });

    expect(sentBodies[1].body).toMatchObject({
      type: 'error',
      payload: {
        name: 'UnknownError',
        message: 'third_party_script_error',
        handled: true,
        url: '/guides/[slug]',
        tags: {
          page: 'guide',
          source: 'manual',
          category: 'third_party_script_error',
        },
      },
    });
    expect((sentBodies[1].body.payload as Record<string, unknown>).stack).toBeUndefined();

    // 3. 服务端硬校验：模拟旧客户端或恶意请求直接发原文，绝不放行任何自由文本
    const cleanedServer = cleanUmamiErrorBody(
      {
        type: 'error',
        payload: {
          version: 99,
          website: 'spoofed',
          name: `CustomError:${MOCK_IPV4}:${MOCK_ISP}`,
          message: `Raw crash ${MOCK_IPV4} ${MOCK_IPV6} ${MOCK_ISP} ${MOCK_ASN} ${MOCK_PTR} ${MOCK_CITY} ${MOCK_JWT} ${MOCK_PROXY_URI} ?ip=${MOCK_IPV4}&t=secret`,
          stack: [
            `Error: ${MOCK_ISP} ${MOCK_CITY}`,
            '    at ext (chrome-extension://fakeid/inject.js:1:2)',
            `    at evil (https://evil.example/a.js?ip=${MOCK_IPV4}:3:4)`,
            `    at ok (https://ipqc.cc/_next/static/chunks/framework-abc.js?t=secret:88:9)`,
          ].join('\n'),
          url: `https://ipqc.cc/api/ip/${MOCK_IPV4}?ip=${MOCK_IPV4}&t=secret#frag`,
          handled: false,
          release: `bad-${MOCK_IPV4}`,
          environment: `evil-${MOCK_ISP}`,
          tags: {
            page: 'claude',
            source: 'manual',
            category: 'chunk_load_failed',
            isp: MOCK_ISP,
            ptr: MOCK_PTR,
            city: MOCK_CITY,
            extra: 'must-drop',
          },
        },
      },
      TEST_SITE_ID,
    );

    expect(cleanedServer).not.toBeNull();
    const cleanedServerJson = JSON.stringify(cleanedServer);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(cleanedServerJson).not.toContain(tok);
    }
    expect(cleanedServer).toMatchObject({
      type: 'error',
      payload: {
        version: 1,
        website: TEST_SITE_ID,
        name: 'UnknownError',
        message: 'unknown_client_error',
        stack: '/_next/static/chunks/framework-abc.js:88:9',
        url: '/other',
        environment: 'production',
        tags: {
          page: 'claude',
          source: 'manual',
          category: 'chunk_load_failed',
        },
      },
    });
    expect(cleanedServer?.payload.release).toBeUndefined();
  });

  it('enforces client-side 1s dedupe, 20/min rate limit, queue cap, and opt-out/DNT', async () => {
    let clock = 1_700_000_000_000;
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));

    const tracker = createClientErrorTracker({
      enabled: true,
      fetcher: fetchMock as unknown as typeof fetch,
      now: () => clock,
      websiteId: TEST_SITE_ID,
      isOptedOut: () => false,
    });

    // 每分钟最多 20 条（每次间隔 1.1s 绕过 1s 去重，总跨度 22s < 60s）
    for (let i = 0; i < ERROR_RATE_LIMIT_PER_MIN; i += 1) {
      clock += 1_100;
      expect(tracker.handleUnhandledRejection({ reason: new Error(`err-${i}`) })).toBe(true);
    }
    clock += 1_100;
    expect(tracker.handleUnhandledRejection({ reason: new Error('over-limit') })).toBe(false);

    // 跨过 60 秒窗口后恢复
    clock += 61_000;
    expect(tracker.handleUnhandledRejection({ reason: new Error('next-window') })).toBe(true);

    // 队列上限 20 条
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

  it('routes /api/e type="error" to Umami /api/send with strict server whitelist remap and 48KB cap', async () => {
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

    // 2. type: "error" 服务端强闭集白名单重映射，零残留虚构敏感词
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
            name: 'TypeError',
            message: `Crash on ${MOCK_IPV4} ${MOCK_IPV6} ${MOCK_ISP} ${MOCK_ASN} ${MOCK_PTR} ${MOCK_CITY} ${MOCK_JWT} ${MOCK_PROXY_URI}`,
            stack: [
              `TypeError: ${MOCK_ISP}`,
              `    at ext (chrome-extension://fakeid/a.js:1:2)`,
              `    at fn (https://ipqc.cc/_next/static/chunks/page-abc.js?ip=${MOCK_IPV4}&t=secret:42:7)`,
            ].join('\n'),
            url: `https://ipqc.cc/claude?ip=${MOCK_IPV4}&t=secret#frag`,
            handled: false,
            tags: {
              page: 'claude',
              source: 'window_error',
              category: 'script_runtime_error',
              route: 'claude',
              isp: MOCK_ISP,
              password: 'leak',
              clientIp: MOCK_IPV4,
            },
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
    const forwardedStr = String(errInit.body);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(forwardedStr).not.toContain(tok);
    }
    const forwarded = JSON.parse(forwardedStr);
    expect(forwarded).toMatchObject({
      type: 'error',
      payload: {
        version: 1,
        website: TEST_SITE_ID,
        name: 'TypeError',
        message: 'script_runtime_error',
        stack: '/_next/static/chunks/page-abc.js:42:7',
        url: '/claude',
        tags: {
          page: 'claude',
          source: 'window_error',
          category: 'script_runtime_error',
        },
      },
    });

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

describe('Phase 2 session replay proxy (/api/umami-replay), attribute stripping & irreversible document latch', () => {
  beforeEach(() => {
    clearRateLimitBuckets('umami-replay:');
    __resetReplayLatchForTest();
  });

  afterEach(() => {
    __resetReplayLatchForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

    const noStoreRule = buildHeaderRules().find((r) =>
      r.headers.some((h) => h.key === 'Cache-Control' && h.value.includes('no-store')),
    );
    expect(noStoreRule?.source).toContain('umami-replay/api/websites/');
  });

  it('strips non-structural text & custom data-* attributes in rrweb type:2/type:3 events and fragments while preserving layout/style attributes', () => {
    const res = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        url: 'https://ipqc.cc/claude',
        events: [
          {
            type: 2,
            timestamp: 1_700_000_000_000,
            data: {
              node: {
                type: 0,
                childNodes: [
                  {
                    type: 2,
                    tagName: 'div',
                    attributes: {
                      class: 'qc-card',
                      id: 'hero-1',
                      style: 'display:flex;gap:8px',
                      role: 'region',
                      lang: 'zh-CN',
                      dir: 'ltr',
                      'data-replay-block': '',
                      'data-theme': 'dark',
                      'data-open': 'true',
                      title: `${MOCK_IPV4} · ${MOCK_ISP} · ${MOCK_ASN}`,
                      'aria-label': `Exit ${MOCK_CITY} ${MOCK_PTR}`,
                      'aria-description': `Diagnosis ${MOCK_ISP}`,
                      'aria-valuetext': `Score 88 ${MOCK_CITY}`,
                      alt: `Preview ${MOCK_ISP}`,
                      placeholder: `Enter ${MOCK_IPV4}`,
                      value: `${MOCK_PTR}`,
                      srcdoc: `<p>${MOCK_ISP}</p>`,
                      'data-isp': MOCK_ISP,
                      'data-asn': MOCK_ASN,
                      'data-city': MOCK_CITY,
                      'data-ptr': MOCK_PTR,
                    },
                    childNodes: [
                      {
                        type: 2,
                        tagName: 'svg',
                        attributes: {
                          width: '24',
                          height: '24',
                          viewBox: '0 0 24 24',
                          fill: 'none',
                          stroke: 'currentColor',
                          xmlns: 'http://www.w3.org/2000/svg',
                        },
                        childNodes: [
                          {
                            type: 2,
                            tagName: 'path',
                            attributes: {
                              d: 'M12 2L2 22h20L12 2z',
                              title: `svg-${MOCK_CITY}`,
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
          {
            type: 3,
            timestamp: 1_700_000_000_050,
            data: {
              source: 0,
              attributes: [
                {
                  id: 42,
                  attributes: {
                    class: 'qc-badge is-ok',
                    title: `${MOCK_ISP} (${MOCK_ASN})`,
                    'aria-label': `${MOCK_CITY} ${MOCK_PTR}`,
                    'data-isp': MOCK_ISP,
                    'data-tone': 'ok',
                    value: MOCK_IPV4,
                  },
                },
              ],
              adds: [
                {
                  parentId: 1,
                  nextId: null,
                  node: {
                    type: 2,
                    tagName: 'input',
                    attributes: {
                      type: 'text',
                      class: 'qc-input',
                      placeholder: `Lookup ${MOCK_ISP}`,
                      value: `${MOCK_IPV6}`,
                      'data-verdict': `residential-${MOCK_CITY}`,
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    });

    expect(res.action).toBe('forward');
    if (res.action !== 'forward') return;

    const serialized = JSON.stringify(res.body);
    for (const leaked of [MOCK_IPV4, MOCK_IPV6, MOCK_ISP, MOCK_ASN, MOCK_PTR, MOCK_CITY]) {
      expect(serialized).not.toContain(leaked);
    }

    const events = (res.body.payload as { events: Array<Record<string, unknown>> }).events;
    // type:2 attributes 保留结构与样式，剥离全部文本与非白名单 data-* 属性
    const divNode = (
      (events[0].data as { node: { childNodes: Array<Record<string, unknown>> } }).node.childNodes[0]
    );
    expect(divNode.attributes).toEqual({
      class: 'qc-card',
      id: 'hero-1',
      style: 'display:flex;gap:8px',
      role: 'region',
      lang: 'zh-CN',
      dir: 'ltr',
      'data-replay-block': '',
      'data-theme': 'dark',
      'data-open': 'true',
    });

    const svgNode = (divNode.childNodes as Array<Record<string, unknown>>)[0];
    expect(svgNode.attributes).toEqual({
      width: '24',
      height: '24',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      xmlns: 'http://www.w3.org/2000/svg',
    });
    const pathNode = (svgNode.childNodes as Array<Record<string, unknown>>)[0];
    expect(pathNode.attributes).toEqual({ d: 'M12 2L2 22h20L12 2z' });

    // type:3 mutation attributes 与 adds 均完成剥离并保留结构/样式
    const mutData = events[1].data as {
      attributes: Array<{ id: number; attributes: Record<string, unknown> }>;
      adds: Array<{ node: { attributes: Record<string, unknown> } }>;
    };
    expect(mutData.attributes[0].attributes).toEqual({
      class: 'qc-badge is-ok',
      'data-tone': 'ok',
    });
    expect(mutData.adds[0].node.attributes).toEqual({
      type: 'text',
      class: 'qc-input',
    });

    // 若被剥离属性中暗藏代理分享 URI，仍必须触发整批丢弃
    const proxyInAttrDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 3,
            data: {
              source: 0,
              attributes: [{ id: 7, attributes: { title: MOCK_PROXY_URI } }],
            },
          },
        ],
      },
    });
    expect(proxyInAttrDrop).toEqual({ action: 'drop' });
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

    // 4. Meta href 与 url-change 剥离 ?ip=/?m=，文本兜底脱敏裸 IPv4/IPv6/JWT，导航链接 /cli 不误丢弃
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
            url: `https://ipqc.cc/?ip=${MOCK_IPV4}&m=sync1`,
            events: [
              {
                type: 4,
                data: { href: `https://ipqc.cc/?ip=${MOCK_IPV4}&m=abc#top`, width: 1440, height: 900 },
              },
              {
                type: 5,
                data: {
                  tag: 'url-change',
                  payload: { url: `https://ipqc.cc/claude?t=tok123&ip=${MOCK_IPV4}` },
                },
              },
              {
                type: 2,
                data: {
                  node: {
                    tagName: 'a',
                    attributes: { href: '/cli', title: `${MOCK_ISP} ${MOCK_CITY}` },
                    textContent: `exit ${MOCK_IPV4} v6 ${MOCK_IPV6} ?ip=${MOCK_IPV4} ${MOCK_JWT}`,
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
                    data: `{"href":"https://ipqc.cc/?ip=${MOCK_IPV4}","note":"${MOCK_IPV4}"}`,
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
    expect(sentStr).not.toContain(MOCK_IPV4);
    expect(sentStr).not.toContain(MOCK_IPV6);
    expect(sentStr).not.toContain(MOCK_ISP);
    expect(sentStr).not.toContain(MOCK_CITY);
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
            data: { text: MOCK_PROXY_URI },
          },
        ],
      },
    });
    expect(proxyDrop).toEqual({ action: 'drop' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('forwards homepage FullSnapshot data.value fragments with attribute stripping while dropping cross-fragment Meta/canonical/proxy leaks', () => {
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
                {
                  type: 2,
                  tagName: 'span',
                  attributes: {
                    class: 'qc-tag',
                    title: `${MOCK_ISP} ${MOCK_CITY}`,
                    'data-isp': MOCK_ISP,
                  },
                  childNodes: [],
                },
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
    if (homeForward.action === 'forward') {
      const str = JSON.stringify(homeForward.body);
      expect(str).not.toContain(MOCK_ISP);
      expect(str).not.toContain(MOCK_CITY);
      expect(str).not.toContain('data-isp');
      expect(str).toContain('qc-tag');
    }

    // 跨分片 Meta -> /cli 必须丢弃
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

    // canonical 指向 /card -> 必须丢弃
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

    // 跨分片拆分代理链接 -> 无条件丢弃
    const crossFragProxyDrop = sanitizeReplayRecordPayload({
      payload: {
        website: TEST_SITE_ID,
        events: [
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_020,
            data: { id: 'proxy-frag', index: 0, total: 2, value: '{"type":3,"data":{"text":"node vle' },
          },
          {
            type: 'umami:rrweb-event-fragment',
            timestamp: 1_700_000_000_021,
            data: { id: 'proxy-frag', index: 1, total: 2, value: 'ss://fake-uuid@203.0.113.42:443#fake"}}' },
          },
        ],
      },
    });
    expect(crossFragProxyDrop).toEqual({ action: 'drop' });
  });

  it('latches replay irreversibly on <100ms SPA round-trip (/ -> /cli -> /, / -> /?ip= -> /) and on ip_lookup_submit with zero buffer carry-back', () => {
    const makeSpaEnv = (initialPath = '/', initialSearch = '') => {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      const fakeLocation = {
        hostname: 'ipqc.cc',
        host: 'ipqc.cc',
        pathname: initialPath,
        search: initialSearch,
        get href() {
          return `https://${this.hostname}${this.pathname}${this.search}`;
        },
      };
      const applyUrl = (url?: string | URL | null) => {
        if (!url) return;
        const parsed = new URL(String(url), fakeLocation.href);
        fakeLocation.pathname = parsed.pathname;
        fakeLocation.search = parsed.search;
      };
      const fakeHistory = {
        pushState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
          applyUrl(url);
        }),
        replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
          applyUrl(url);
        }),
      };
      const appendChild = vi.fn();
      const fakeDocument = {
        cookie: '',
        querySelector: vi.fn(() => null),
        createElement: vi.fn(() => ({ setAttribute: vi.fn() })),
        head: { appendChild },
      };
      const fakeWindow = {
        location: fakeLocation,
        history: fakeHistory,
        screen: { width: 1440, height: 900 },
        sessionStorage: {
          getItem: () => 'live-session-cache-xyz',
          setItem: () => {},
        },
        localStorage: {
          getItem: () => null,
        },
        addEventListener: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
          const set = listeners.get(ev) ?? new Set();
          set.add(fn);
          listeners.set(ev, set);
        }),
        removeEventListener: vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
          listeners.get(ev)?.delete(fn);
        }),
        dispatchEvent: (ev: string) => {
          for (const fn of listeners.get(ev) ?? []) fn();
        },
        umami: undefined as
          | { getSession: () => { cache?: string; website: string }; captureException: () => boolean }
          | undefined,
      };
      vi.stubGlobal('window', fakeWindow);
      vi.stubGlobal('document', fakeDocument);
      vi.stubGlobal('navigator', { language: 'zh-CN', webdriver: false, doNotTrack: '0' });
      return { fakeWindow, fakeLocation, fakeHistory, appendChild };
    };

    // Case 1: / -> /cli -> / 快速往返 (<100ms，模拟小于 recorder.js 2 秒刷出周期)
    {
      __resetReplayLatchForTest();
      const { fakeWindow, fakeLocation, fakeHistory, appendChild } = makeSpaEnv('/', '');
      setUmamiCacheToken('live-session-cache-xyz');
      const uninstall = installUmamiErrorBridge({ forceEnabledForTest: true });

      expect(isReplayTerminatedForDocument()).toBe(false);
      expect(fakeWindow.umami!.getSession().cache).toBe('live-session-cache-xyz');

      // t=0ms: SPA 进入 /cli
      fakeHistory.pushState({}, '', '/cli');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();

      // t=50ms: 访客极速返回 /（即使 pathname 恢复为 '/' 且 search 为 ''，熔断绝不复位！）
      fakeLocation.pathname = '/';
      fakeLocation.search = '';
      fakeWindow.dispatchEvent('popstate');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();

      // 熔断后 maybeLoadUmamiRecorder 永不再加载 recorder.js
      expect(
        maybeLoadUmamiRecorder({
          nodeEnv: 'production',
          websiteId: TEST_SITE_ID,
          forceEnabledForTest: true,
        }),
      ).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();

      // 内部 /api/e 普通 PV 与漏斗事件缓存令牌完全不受影响
      expect(getUmamiCacheToken()).toBe('live-session-cache-xyz');
      uninstall();
    }

    // Case 2: / -> /?ip=203.0.113.42 -> / 快速往返 (<100ms)
    {
      __resetReplayLatchForTest();
      const { fakeWindow, fakeHistory, appendChild } = makeSpaEnv('/', '');
      setUmamiCacheToken('live-session-cache-xyz');
      const uninstall = installUmamiErrorBridge({ forceEnabledForTest: true });

      expect(fakeWindow.umami!.getSession().cache).toBe('live-session-cache-xyz');

      // t=0ms: 进入带 ?ip= 查询串
      fakeHistory.pushState({}, '', `/?ip=${MOCK_IPV4}`);
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();

      // t=50ms: replaceState 清洗回无参 /，依然永久熔断
      fakeHistory.replaceState({}, '', '/');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();
      expect(
        maybeLoadUmamiRecorder({
          nodeEnv: 'production',
          websiteId: TEST_SITE_ID,
          forceEnabledForTest: true,
        }),
      ).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();
      uninstall();
    }

    // Case 3: 停留在 /（URL 无变化）触发主动查 IP 事件 ip_lookup_submit -> 立即不可逆熔断
    {
      __resetReplayLatchForTest();
      const { fakeWindow, appendChild } = makeSpaEnv('/', '');
      setUmamiCacheToken('live-session-cache-xyz');
      const uninstall = installUmamiErrorBridge({ forceEnabledForTest: true });

      expect(isReplayTerminatedForDocument()).toBe(false);
      expect(fakeWindow.umami!.getSession().cache).toBe('live-session-cache-xyz');

      trackEvent('ip_lookup_submit', { page: 'home', source: 'search_bar' });
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();
      expect(
        maybeLoadUmamiRecorder({
          nodeEnv: 'production',
          websiteId: TEST_SITE_ID,
          forceEnabledForTest: true,
        }),
      ).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();
      uninstall();
    }

    // Case 4: 直接调用 terminateReplayForDocument() 后 isReplayEligible / getSession 均永久阻断
    {
      __resetReplayLatchForTest();
      terminateReplayForDocument();
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(
        isReplayEligible({
          nodeEnv: 'production',
          hostname: 'ipqc.cc',
          pathname: '/',
          search: '',
          doNotTrack: '0',
          optedOut: false,
          cache: 'live-session-cache-xyz',
          terminated: isReplayTerminatedForDocument(),
        }),
      ).toBe(false);
    }
  });

  it('guards recorder.js loading against non-prod hosts, query params, private routes, DNT, opt-out, and document termination', () => {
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
      terminated: false,
    };

    expect(isReplayEligible(baseEligible)).toBe(true);
    expect(isReplayEligible({ ...baseEligible, pathname: '/claude' })).toBe(true);
    expect(isReplayEligible({ ...baseEligible, pathname: '/guides/claude-kyc-verification' })).toBe(
      true,
    );

    expect(isReplayEligible({ ...baseEligible, hostname: 'localhost' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, hostname: 'preview.ipqc.cc' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, nodeEnv: 'development' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, terminated: true })).toBe(false);

    for (const qs of [`?ip=${MOCK_IPV4}`, '?m=abc', '?t=xyz', '?host=example.test', '?rejected=1']) {
      expect(isReplayEligible({ ...baseEligible, search: qs })).toBe(false);
    }

    for (const p of ['/card', '/card/preview', '/cli', '/compare', '/api/whoami', '/en/cli', '/en/card', '/en/compare', '/en/api/whoami']) {
      expect(isExcludedReplayPath(p)).toBe(true);
      expect(isReplayEligible({ ...baseEligible, pathname: p })).toBe(false);
    }

    expect(isReplayEligible({ ...baseEligible, doNotTrack: '1' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, umamiDisabled: '1' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, optedOut: true })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, cache: '' })).toBe(false);
    expect(isReplayEligible({ ...baseEligible, cache: null })).toBe(false);
  });

  it('enforces heatmap server allowlist, drops sensitive routes/queries/proxy URIs/unknown types, and forwards clean public click/scroll batches', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

    // 0. hasNonEmptyUrlQuery 辅助检查
    expect(hasNonEmptyUrlQuery('https://ipqc.cc/')).toBe(false);
    expect(hasNonEmptyUrlQuery('https://ipqc.cc/claude#faq')).toBe(false);
    expect(hasNonEmptyUrlQuery(`https://ipqc.cc/?ip=${MOCK_IPV4}`)).toBe(true);
    expect(hasNonEmptyUrlQuery('/claude?m=secret')).toBe(true);
    expect(hasNonEmptyUrlQuery('/en?t=tok#top')).toBe(true);

    // 1. 合法公开页 click + scroll 批次：透传白名单字段、剥离 #hash、剥离顶层与事件级未知字段
    const validRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'heatmap-cache-1',
        },
        body: JSON.stringify({
          type: 'heatmap',
          extraTop: `${MOCK_ISP} ${MOCK_IPV4}`,
          payload: {
            website: TEST_SITE_ID,
            timestamp: 1_700_000_000,
            extraPayloadField: `${MOCK_CITY} ${MOCK_PTR}`,
            events: [
              {
                type: 'click',
                url: 'https://ipqc.cc/claude#details',
                x: 320,
                y: 480,
                pageX: 320,
                pageY: 640,
                pageW: 1440,
                pageH: 2400,
                viewportW: 1440,
                viewportH: 900,
                timestamp: 1_700_000_000_123,
                // 伪造非白名单敏感字段应全部剥离
                target: `div.result ${MOCK_IPV4}`,
                selector: `#ip-${MOCK_ASN}`,
                text: `${MOCK_ISP} ${MOCK_CITY}`,
                title: MOCK_PTR,
                ariaLabel: `Exit ${MOCK_IPV6}`,
                attributes: { 'data-isp': MOCK_ISP, value: MOCK_IPV4 },
                snapshot: { html: `<p>${MOCK_CITY}</p>` },
                value: MOCK_IPV4,
                html: `<span>${MOCK_ISP}</span>`,
                data: { note: MOCK_PTR },
              },
              {
                type: 'scroll',
                url: 'https://ipqc.cc/en/claude#top',
                scrollPct: 65,
                viewportW: 1440,
                viewportH: 900,
                pageW: 1440,
                pageH: 2200,
                timestamp: 1_700_000_000_456,
                // click 专属字段及未知字段在 scroll 中均不保留
                x: 100,
                y: 200,
                target: 'window',
                text: `${MOCK_ISP} ${MOCK_CITY}`,
              },
            ],
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true, forceEnabledForTest: true },
    );

    expect(validRes.status).toBe(200);
    expect(await validRes.json()).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [, forwardedInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const forwardedRaw = String(forwardedInit.body);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(forwardedRaw).not.toContain(tok);
    }
    const forwarded = JSON.parse(forwardedRaw);
    expect(forwarded).toEqual({
      type: 'heatmap',
      payload: {
        website: TEST_SITE_ID,
        timestamp: 1_700_000_000,
        events: [
          {
            type: 'click',
            url: 'https://ipqc.cc/claude',
            x: 320,
            y: 480,
            pageX: 320,
            pageY: 640,
            pageW: 1440,
            pageH: 2400,
            viewportW: 1440,
            viewportH: 900,
            timestamp: 1_700_000_000_123,
          },
          {
            type: 'scroll',
            url: 'https://ipqc.cc/en/claude',
            scrollPct: 65,
            viewportW: 1440,
            viewportH: 900,
            pageW: 1440,
            pageH: 2200,
            timestamp: 1_700_000_000_456,
          },
        ],
      },
    });

    // 2. 敏感路由（事件级 + 顶层）全部整批丢弃，0 上游转发
    for (const badRoute of [
      'https://ipqc.cc/cli',
      'https://ipqc.cc/card',
      'https://ipqc.cc/compare',
      'https://ipqc.cc/api/whoami',
      'https://ipqc.cc/en/cli',
      'https://ipqc.cc/en/card',
      'https://ipqc.cc/en/compare',
      'https://ipqc.cc/en/api/whoami',
    ]) {
      const dropRes = await handleReplayRecordRequest(
        new Request('https://ipqc.cc/api/umami-replay/api/record', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-umami-cache': 'heatmap-cache-1',
          },
          body: JSON.stringify({
            type: 'heatmap',
            payload: {
              website: TEST_SITE_ID,
              timestamp: 1_700_000_001,
              events: [
                {
                  type: 'click',
                  url: badRoute,
                  x: 10,
                  y: 20,
                  pageX: 10,
                  pageY: 20,
                  pageW: 1440,
                  pageH: 900,
                  viewportW: 1440,
                  viewportH: 900,
                  timestamp: 1_700_000_001_000,
                },
              ],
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

    // 顶层 payload.url / payload.href 命中敏感路由同样整批丢弃
    expect(
      sanitizeReplayRecordPayload({
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          url: 'https://ipqc.cc/cli',
          events: [{ type: 'scroll', url: 'https://ipqc.cc/', scrollPct: 50, timestamp: 1 }],
        },
      }),
    ).toEqual({ action: 'drop' });

    // 3. 带非空查询串 / 令牌参数的 URL 全部整批丢弃，0 上游转发
    for (const queryUrl of [
      `https://ipqc.cc/?ip=${MOCK_IPV4}`,
      'https://ipqc.cc/claude?m=secret',
      'https://ipqc.cc/en?t=tok',
      'https://ipqc.cc/?host=example.test',
      'https://ipqc.cc/en/claude?token=abc',
      `/?ip=${MOCK_IPV4}&t=secret`,
    ]) {
      const dropRes = await handleReplayRecordRequest(
        new Request('https://ipqc.cc/api/umami-replay/api/record', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-umami-cache': 'heatmap-cache-1',
          },
          body: JSON.stringify({
            type: 'heatmap',
            payload: {
              website: TEST_SITE_ID,
              timestamp: 1_700_000_002,
              events: [
                {
                  type: 'scroll',
                  url: queryUrl,
                  scrollPct: 40,
                  viewportW: 1440,
                  viewportH: 900,
                  pageW: 1440,
                  pageH: 1800,
                  timestamp: 1_700_000_002_000,
                },
              ],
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

    // 顶层 payload.href 带查询串同样整批丢弃
    expect(
      sanitizeReplayRecordPayload({
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          href: 'https://ipqc.cc/?t=secret',
          events: [{ type: 'click', url: 'https://ipqc.cc/', x: 1, y: 2, timestamp: 1 }],
        },
      }),
    ).toEqual({ action: 'drop' });

    // 4. 代理分享 URI 藏于 URL 或待剥离未知字段中 -> 剥离前即触发整批丢弃
    for (const proxyBatch of [
      {
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          events: [{ type: 'click', url: `https://ipqc.cc/#${MOCK_PROXY_URI}`, x: 1, y: 2, timestamp: 1 }],
        },
      },
      {
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          events: [
            {
              type: 'click',
              url: 'https://ipqc.cc/',
              x: 1,
              y: 2,
              timestamp: 1,
              attributes: { title: MOCK_PROXY_URI },
            },
          ],
        },
      },
      {
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          extra: { leaked: MOCK_PROXY_URI },
          events: [{ type: 'scroll', url: 'https://ipqc.cc/', scrollPct: 20, timestamp: 1 }],
        },
      },
    ]) {
      expect(sanitizeReplayRecordPayload(proxyBatch)).toEqual({ action: 'drop' });
    }

    // 5. 非 click/scroll 事件混入热图批次、伪造 type: "record" 混入 click、或非法非数值字段 -> 整批丢弃
    expect(
      sanitizeReplayRecordPayload({
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          events: [
            { type: 'click', url: 'https://ipqc.cc/', x: 1, y: 2, timestamp: 1 },
            { type: 2, data: { node: {} } },
          ],
        },
      }),
    ).toEqual({ action: 'drop' });

    expect(
      sanitizeReplayRecordPayload({
        type: 'record',
        payload: {
          website: TEST_SITE_ID,
          events: [
            { type: 'click', url: 'https://ipqc.cc/cli', x: 1, y: 2, timestamp: 1 },
          ],
        },
      }),
    ).toEqual({ action: 'drop' });

    expect(
      sanitizeReplayRecordPayload({
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          events: [
            {
              type: 'click',
              url: 'https://ipqc.cc/',
              x: Number.NaN,
              y: 2,
              timestamp: 1,
            },
          ],
        },
      }),
    ).toEqual({ action: 'drop' });

    expect(
      sanitizeReplayRecordPayload({
        type: 'heatmap',
        payload: {
          website: TEST_SITE_ID,
          events: [
            {
              type: 'click',
              url: 'https://ipqc.cc/',
              x: MOCK_IPV4,
              y: 2,
              timestamp: 1,
            },
          ],
        },
      }),
    ).toEqual({ action: 'drop' });

    // 上述所有丢弃用例均绝不触发上游转发
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('Phase 2 verified rollout: allowlisted JS error & hardened session replay enabled by default with all guards active', () => {
  beforeEach(() => {
    clearRateLimitBuckets('umami-replay:');
    __resetReplayLatchForTest();
  });

  afterEach(() => {
    __resetReplayLatchForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps both UMAMI_ERROR_INGEST_ENABLED=true and UMAMI_REPLAY_INGEST_ENABLED=true by default', () => {
    expect(UMAMI_ERROR_INGEST_ENABLED).toBe(true);
    expect(UMAMI_REPLAY_INGEST_ENABLED).toBe(true);
  });

  it('forwards POST /api/e type="error" only after strict closed-set whitelist remapping while forwarding PV and all 5 funnel events normally', async () => {
    let callIdx = 0;
    const fetchSpy = vi.fn(async () => {
      callIdx += 1;
      if (callIdx <= 3) {
        return new Response(JSON.stringify({ cache: `cache-token-${callIdx}` }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    // 1. 默认开启状态下，type: 'error' 必须经闭集白名单硬校验后转发，绝不泄漏任何原文/虚构敏感词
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
            website: 'spoofed-site',
            name: 'CustomDiagnosticError',
            message: `Probe failed for ${MOCK_IPV4} ${MOCK_ISP} ${MOCK_ASN} ${MOCK_CITY} ${MOCK_PTR}`,
            stack: `Error: ${MOCK_CITY}\n at https://evil.test/x.js:1:2\n at https://ipqc.cc/_next/static/chunks/app-abc123.js:42:17\n at chrome-extension://ext/a.js:9:9`,
            url: `/claude?ip=${MOCK_IPV4}&m=secret#hash`,
            handled: false,
            tags: {
              isp: MOCK_ISP,
              city: MOCK_CITY,
              rawIp: MOCK_IPV4,
              page: 'claude',
              source: 'window_error',
            },
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(errRes.status).toBe(200);
    expect(await errRes.json()).toEqual({ ok: true, cache: 'cache-token-1' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [errUrl, errInit] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(errUrl).toBe(`${TEST_UMAMI_BASE}/api/send`);
    const forwardedErrRaw = String(errInit.body);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(forwardedErrRaw).not.toContain(tok);
    }
    const forwardedErr = JSON.parse(forwardedErrRaw);
    expect(forwardedErr).toMatchObject({
      type: 'error',
      payload: {
        version: 1,
        website: TEST_SITE_ID,
        name: 'UnknownError',
        message: 'unknown_client_error',
        stack: '/_next/static/chunks/app-abc123.js:42:17',
        url: '/claude',
        handled: false,
        tags: {
          page: 'claude',
          source: 'window_error',
        },
      },
    });

    // 2. 普通 PV + 全部 5 条转化漏斗事件 100% 照常转发至 Umami /api/send
    const normalPayloads = [
      { type: 'event', url: '/claude', hostname: 'ipqc.cc' },
      {
        type: 'event',
        url: '/',
        hostname: 'ipqc.cc',
        name: 'scan_completed',
        data: { page: 'home', ip_type: 'residential' },
      },
      {
        type: 'event',
        url: '/',
        hostname: 'ipqc.cc',
        name: 'ip_lookup_submit',
        data: { page: 'home', source: 'search_bar' },
      },
      {
        type: 'event',
        url: '/claude',
        hostname: 'ipqc.cc',
        name: 'retest_click',
        data: { page: 'claude', mode: 'self' },
      },
      {
        type: 'event',
        url: '/claude',
        hostname: 'ipqc.cc',
        name: 'share_export',
        data: { format: 'markdown_copy', mask_ip: true },
      },
      {
        type: 'event',
        url: '/',
        hostname: 'ipqc.cc',
        name: 'ai_nav_click',
        data: { from: 'home', to: 'claude', source: 'home_dedicated_bar' },
      },
    ];

    for (let i = 0; i < normalPayloads.length; i += 1) {
      const res = await handleUmamiProxyRequest(
        new Request('https://ipqc.cc/api/e', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(normalPayloads[i]),
        }),
        { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
        fetchSpy as unknown as typeof fetch,
      );
      expect(res.status).toBe(i < 2 ? 200 : 204);
    }

    expect(fetchSpy).toHaveBeenCalledTimes(1 + normalPayloads.length);
    for (const [url, init] of (fetchSpy.mock.calls.slice(1) as unknown as Array<[string, RequestInit]>)) {
      expect(url).toBe(`${TEST_UMAMI_BASE}/api/send`);
      expect(JSON.parse(String(init.body)).type).toBe('event');
    }
  });

  it('enforces websiteId 403, missing x-umami-cache 400, sensitive attribute stripping, and sensitive route/proxy URI drop on /api/umami-replay by default', async () => {
    const fetchSpy = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/recorder')) {
        return new Response(
          JSON.stringify({
            replayEnabled: true,
            sampleRate: 0.05,
            maskLevel: 'strict',
            maxDuration: 180,
            heatmapEnabled: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // 1. GET /recorder: 非法 websiteId 返回 403，零上游请求
    const badCfgRes = await handleReplayConfigRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/websites/invalid-site/recorder'),
      'invalid-site',
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(badCfgRes.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. GET /recorder: 合法 websiteId 默认开启转发，返回 60s 缓存与零 Set-Cookie
    const okCfgRes = await handleReplayConfigRequest(
      new Request(`https://ipqc.cc/api/umami-replay/api/websites/${TEST_SITE_ID}/recorder`),
      TEST_SITE_ID,
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
    );
    expect(okCfgRes.status).toBe(200);
    expect(okCfgRes.headers.get('cache-control')).toBe('public, max-age=60');
    expect(okCfgRes.headers.get('set-cookie')).toBeNull();
    expect(await okCfgRes.json()).toMatchObject({
      replayEnabled: true,
      sampleRate: 0.05,
      maskLevel: 'strict',
      maxDuration: 180,
      heatmapEnabled: false,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 3. POST /record: 缺少 x-umami-cache 返回 400（no-store），零上游请求
    const missingCacheRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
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
    expect(missingCacheRes.status).toBe(400);
    expect(missingCacheRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 4. POST /record: 非法 websiteId 返回 403（no-store），零上游请求
    const badSiteRecRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'already-open-tab-cache',
        },
        body: JSON.stringify({
          payload: {
            website: 'invalid-site',
            url: 'https://ipqc.cc/',
            events: [{ type: 4, data: { href: 'https://ipqc.cc/' } }],
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true },
    );
    expect(badSiteRecRes.status).toBe(403);
    expect(badSiteRecRes.headers.get('cache-control')).toBe('no-store');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 5. POST /record: 敏感路由（/cli）或代理凭据 URI（vless://）直接丢弃并返回 { ok: true, dropped: true }，零上游请求
    for (const dropBody of [
      {
        payload: {
          website: TEST_SITE_ID,
          events: [{ type: 4, data: { href: 'https://ipqc.cc/cli?m=secret' } }],
        },
      },
      {
        payload: {
          website: TEST_SITE_ID,
          events: [
            {
              type: 3,
              data: { source: 0, attributes: [{ id: 9, attributes: { title: MOCK_PROXY_URI } }] },
            },
          ],
        },
      },
    ]) {
      const dropRes = await handleReplayRecordRequest(
        new Request('https://ipqc.cc/api/umami-replay/api/record', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-umami-cache': 'already-open-tab-cache',
          },
          body: JSON.stringify(dropBody),
        }),
        { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
        fetchSpy as unknown as typeof fetch,
        { skipRateLimit: true },
      );
      expect(dropRes.status).toBe(200);
      expect(dropRes.headers.get('cache-control')).toBe('no-store');
      expect(await dropRes.json()).toEqual({ ok: true, dropped: true });
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 6. POST /record: 合法路由默认转发前剥离敏感文本属性、非白名单 data-* 与 URL 查询参数
    const okRecRes = await handleReplayRecordRequest(
      new Request('https://ipqc.cc/api/umami-replay/api/record', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-umami-cache': 'already-open-tab-cache',
        },
        body: JSON.stringify({
          payload: {
            website: TEST_SITE_ID,
            url: `https://ipqc.cc/claude?ip=${MOCK_IPV4}&t=secret`,
            events: [
              { type: 4, data: { href: `https://ipqc.cc/claude?ip=${MOCK_IPV4}` } },
              {
                type: 2,
                data: {
                  node: {
                    type: 2,
                    tagName: 'div',
                    attributes: {
                      class: 'qc-card',
                      'data-replay-block': '',
                      title: `${MOCK_ISP} ${MOCK_ASN}`,
                      'aria-label': `${MOCK_CITY} ${MOCK_PTR}`,
                      'data-isp': MOCK_ISP,
                    },
                  },
                },
              },
            ],
          },
        }),
      }),
      { base: TEST_UMAMI_BASE, website: TEST_SITE_ID },
      fetchSpy as unknown as typeof fetch,
      { skipRateLimit: true },
    );
    expect(okRecRes.status).toBe(200);
    expect(okRecRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRecRes.json()).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [recUrl, recInit] = fetchSpy.mock.calls[1] as unknown as [string, RequestInit];
    expect(recUrl).toBe(`${TEST_UMAMI_BASE}/api/record`);
    expect((recInit.headers as Record<string, string>)['x-umami-cache']).toBe('already-open-tab-cache');
    const forwardedStr = String(recInit.body);
    for (const tok of MOCK_SENSITIVE_TOKENS) {
      expect(forwardedStr).not.toContain(tok);
    }
    const forwardedObj = JSON.parse(forwardedStr);
    expect(forwardedObj.payload.url).toBe('https://ipqc.cc/claude');
    expect(forwardedObj.payload.events[0].data.href).toBe('https://ipqc.cc/claude');
    expect(forwardedObj.payload.events[1].data.node.attributes).toEqual({
      class: 'qc-card',
      'data-replay-block': '',
    });
  });

  it('loads recorder.js on eligible production pages by default while irreversibly latching on sensitive routes, query params, and ip_lookup_submit with zero buffer carry-back', async () => {
    const createSpaHarness = (initialPath = '/', initialSearch = '') => {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      const appendedScripts: Array<{ src: string; defer: boolean; attrs: Record<string, string> }> = [];
      const fakeLocation = {
        hostname: 'ipqc.cc',
        host: 'ipqc.cc',
        pathname: initialPath,
        search: initialSearch,
        get href() {
          return `https://${this.hostname}${this.pathname}${this.search}`;
        },
      };
      const applyUrl = (url?: string | URL | null) => {
        if (!url) return;
        const parsed = new URL(String(url), fakeLocation.href);
        fakeLocation.pathname = parsed.pathname;
        fakeLocation.search = parsed.search;
      };
      const fakeHistory = {
        pushState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
          applyUrl(url);
        }),
        replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
          applyUrl(url);
        }),
      };
      const appendChild = vi.fn((el: { src: string; defer: boolean; attrs: Record<string, string> }) => {
        appendedScripts.push(el);
      });
      const querySelector = vi.fn((selector: string) =>
        selector.includes('data-ipqc-umami-replay') && appendedScripts.length > 0 ? appendedScripts[0] : null,
      );
      const createElement = vi.fn(() => {
        const attrs: Record<string, string> = {};
        return {
          src: '',
          defer: false,
          attrs,
          setAttribute: vi.fn((k: string, v: string) => {
            attrs[k] = v;
          }),
        };
      });
      const addEventListener = vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
        const set = listeners.get(ev) ?? new Set();
        set.add(fn);
        listeners.set(ev, set);
      });
      const removeEventListener = vi.fn((ev: string, fn: (...args: unknown[]) => void) => {
        listeners.get(ev)?.delete(fn);
      });
      const fetchSpy = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));

      const fakeWindow = {
        location: fakeLocation,
        history: fakeHistory,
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
        dispatchEvent: (ev: string) => {
          for (const fn of listeners.get(ev) ?? []) fn();
        },
        umami: undefined as
          | { getSession: () => { cache?: string; website: string }; captureException: (e: unknown) => boolean }
          | undefined,
      };
      const fakeDocument = {
        cookie: '',
        querySelector,
        createElement,
        head: { appendChild },
      };

      vi.stubGlobal('window', fakeWindow);
      vi.stubGlobal('document', fakeDocument);
      vi.stubGlobal('navigator', { language: 'zh-CN', webdriver: false, doNotTrack: '0' });
      vi.stubGlobal('fetch', fetchSpy);

      return {
        fakeWindow,
        fakeLocation,
        fakeHistory,
        appendChild,
        appendedScripts,
        addEventListener,
        fetchSpy,
      };
    };

    // 1. 默认开启状态下：挂载 window.umami、全局报错监听与 SPA 路由熔断监听，生产合规页可按需加载 recorder.js（幂等一次）
    {
      __resetReplayLatchForTest();
      const { fakeWindow, fakeLocation, fakeHistory, appendChild, appendedScripts, addEventListener, fetchSpy } =
        createSpaHarness('/', '');
      setUmamiCacheToken('live-session-cache');

      const uninstall = installUmamiErrorBridge();
      expect(fakeWindow.umami).toBeDefined();
      expect(fakeWindow.umami!.getSession().cache).toBe('live-session-cache');

      const addedEvents = addEventListener.mock.calls.map((c) => c[0]);
      expect(addedEvents).toContain('error');
      expect(addedEvents).toContain('unhandledrejection');
      expect(addedEvents).toContain('popstate');

      // 在非 production（vitest 默认 NODE_ENV='test'）下默认绝不注入 recorder.js 也不向外部上报
      expect(maybeLoadUmamiRecorder({ websiteId: TEST_SITE_ID })).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();

      // 在 production 合规页（ipqc.cc / 无 query / 有效 cache）按需注入一次 recorder.js
      expect(maybeLoadUmamiRecorder({ nodeEnv: 'production', websiteId: TEST_SITE_ID })).toBe(true);
      expect(maybeLoadUmamiRecorder({ nodeEnv: 'production', websiteId: TEST_SITE_ID })).toBe(false);
      expect(appendChild).toHaveBeenCalledTimes(1);
      expect(appendedScripts[0].src).toBe(REPLAY_RECORDER_SCRIPT_SRC);
      expect(appendedScripts[0].attrs['data-website-id']).toBe(TEST_SITE_ID);
      expect(appendedScripts[0].attrs['data-host-url']).toBe(REPLAY_HOST_URL);

      // SPA 途经敏感页 /cli 再快速返回 /：文档级不可逆熔断，cache 永久 undefined（零缓冲带回），普通埋点令牌不受影响
      fakeHistory.pushState({}, '', '/cli');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();

      fakeLocation.pathname = '/';
      fakeLocation.search = '';
      fakeWindow.dispatchEvent('popstate');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();
      expect(getUmamiCacheToken()).toBe('live-session-cache');

      uninstall();

      // 非 production 下默认不触发外部报错上报
      expect(captureException(new Error('non-prod-test-error'))).toBe(false);
      const defaultTracker = createClientErrorTracker({
        fetcher: fetchSpy as unknown as typeof fetch,
        isOptedOut: () => false,
      });
      expect(defaultTracker.captureException(new Error('non-prod-capture'))).toBe(false);
      await defaultTracker.flush();
      expect(fetchSpy).not.toHaveBeenCalled();
    }

    // 2. 默认开启状态下：带参 URL（?ip=）与主动查 IP（ip_lookup_submit）均立即触发不可逆熔断且永不加载 recorder.js
    {
      __resetReplayLatchForTest();
      const { fakeWindow, fakeHistory, appendChild } = createSpaHarness('/', '');
      setUmamiCacheToken('live-session-cache');
      const uninstall = installUmamiErrorBridge();

      fakeHistory.pushState({}, '', `/?ip=${MOCK_IPV4}`);
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();

      fakeHistory.replaceState({}, '', '/');
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();
      expect(maybeLoadUmamiRecorder({ nodeEnv: 'production', websiteId: TEST_SITE_ID })).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();
      uninstall();
    }

    {
      __resetReplayLatchForTest();
      const { fakeWindow, appendChild } = createSpaHarness('/', '');
      setUmamiCacheToken('live-session-cache');
      const uninstall = installUmamiErrorBridge();

      expect(fakeWindow.umami!.getSession().cache).toBe('live-session-cache');
      trackEvent('ip_lookup_submit', { page: 'home', source: 'search_bar' });
      expect(isReplayTerminatedForDocument()).toBe(true);
      expect(fakeWindow.umami!.getSession().cache).toBeUndefined();
      expect(maybeLoadUmamiRecorder({ nodeEnv: 'production', websiteId: TEST_SITE_ID })).toBe(false);
      expect(appendChild).not.toHaveBeenCalled();
      uninstall();
    }
  });
});

describe('DOM data-replay-block coverage on core workbenches & dynamic diagnostic components', () => {
  it('marks dynamic diagnostic cards, status, exits, local env, bill & search on PurityHome (/) while leaving static nav outside', () => {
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
      geoSummary: 'TestCountry · TestCity',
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
    expect(html).toContain('class="qc-status" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('aria-label="IP 纯净度检测结果" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('aria-label="出口一览" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('class="qc-env" data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('class="qc-bill" id="qc-bill" data-replay-block=""');
    expect(html).toContain('class="qc-search" data-replay-block=""');
    expect(html).toContain('<nav id="dedicated-ai-links">专项检测</nav>');
  });

  it('marks dynamic diagnostic output on AiPageHome (/claude), EnClaudeIdentityCard (/en/claude), ChecklistSection, PlatformStatusRow, and Tools', () => {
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
      advancedOpen: true,
      onToggleAdvanced: noop,
    };

    const claudeHtml = renderToStaticMarkup(React.createElement(AiPageHome, aiProps));
    expect(claudeHtml).toContain('class="qc-status" data-nosnippet="true" data-replay-block=""');
    expect(claudeHtml).toContain(
      'aria-label="Claude 环境检测结果" data-nosnippet="true" data-replay-block=""',
    );
    expect(claudeHtml).toContain('aria-label="出口线路" data-nosnippet="true" data-replay-block=""');
    expect(claudeHtml).toContain('class="qc-panel-h" style="margin-bottom:4px" data-replay-block=""');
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

    const checklistHtml = renderToStaticMarkup(
      React.createElement(ChecklistSection, {
        suggestions: [],
        isScanning: false,
        phase: 'complete',
        isLookupMode: true,
      }),
    );
    expect(checklistHtml).toContain('data-replay-block=""');

    const statusRowHtml = renderToStaticMarkup(
      React.createElement(PlatformStatusRow, {
        platforms: { claude: makeVerdict(), chatgpt: null, gemini: null },
        isLoading: false,
        isLookupMode: false,
        hasRealIpReport: true,
      }),
    );
    expect(statusRowHtml).toContain('id="ai-row" data-replay-block=""');

    const addrHtml = renderToStaticMarkup(
      React.createElement(AddressTool, { id: 'residential-ip-check', initial: null }),
    );
    expect(addrHtml).toContain('data-nosnippet="true" data-replay-block=""');

    const enBlacklistAddrHtml = renderToStaticMarkup(
      React.createElement(AddressTool, { id: 'en/ip-blacklist-check', initial: null }),
    );
    expect(enBlacklistAddrHtml).toContain('data-nosnippet="true" data-replay-block=""');
    expect(enBlacklistAddrHtml).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);

    const netHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, { id: 'webrtc-leak-test' }),
    );
    expect(netHtml).toContain('data-nosnippet="true" data-replay-block=""');
  });
});

it('keeps the first opaque WebView error, preserving real frames, other routes and AbortErrors', async () => {
  vi.stubGlobal('navigator', { userAgent: 'iPhone AppleWebKit/605.1.15 Mobile/15E148' });
  let clock = 1_700_000_000_000;
  let path = '/claude';
  const tracker = createClientErrorTracker({
    enabled: true, isOptedOut: () => false, now: () => clock, getPathname: () => path,
    fetcher: async () => new Response('{"ok":true}'),
  });
  try {
    const ref = () => tracker.handleWindowError({ error: new ReferenceError('unavailable') });
    expect(ref()).toBe(true);
    clock += 2300;
    expect(ref()).toBe(false);
    expect(tracker.handleWindowError({
      error: new ReferenceError('unavailable'),
      filename: 'https://ipqc.cc/_next/static/chunks/abcd1234.js', lineno: 2, colno: 20,
    })).toBe(true);
    path = '/ip-blacklist-check';
    expect(ref()).toBe(true);
    expect(tracker.handleWindowError({ error: new DOMException('cancel', 'AbortError') })).toBe(true);
    clock += 31000;
    expect(ref()).toBe(true);
    await tracker.flush();
  } finally {
    vi.unstubAllGlobals();
  }
});
