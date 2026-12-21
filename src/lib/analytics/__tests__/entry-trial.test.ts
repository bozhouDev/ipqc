import { afterEach, expect, it, vi } from 'vitest';
import {
  assignEntry,
  ENTRY_TRIAL_STORAGE_KEY,
  readAssignment,
  resetEntryTrialStateForTests,
  setActiveRuntimeConfig,
  trialFields,
} from '../entry-trial';
import {
  flushPendingTrackEvents,
  isAnalyticsEnabledOnClient,
  resetAnalyticsEventQueueForTests,
  trackEvent,
} from '../client';
import { captureFirstTouch, FIRST_TOUCH_STORAGE_KEY } from '../first-touch';
import {
  applyOptOutQueryParam,
  isClientOptedOut,
  OPT_OUT_STORAGE_KEY,
  resetDocumentOptOutForTests,
} from '../opt-out';
import { cleanData } from '../payload';
import { handleUmamiProxyRequest } from '../proxy-handler';
import {
  beginPendingEnrollment,
  endPendingEnrollment,
  preloadRuntimeExperiments,
  resetRuntimeExperimentsLoaderForTests,
} from '../runtime-experiments';
import { createExperimentController } from '../use-entry-trial';
import { buildDefaultRuntimeConfig } from '@/lib/experiments/schema';
import { createScanObservation } from '../use-scan-observation';
import { createInitialScanState } from '@/lib/probes/orchestrator';

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    clear: () => map.clear(),
    removeItem: (key: string) => map.delete(key),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

afterEach(() => {
  resetEntryTrialStateForTests();
  resetDocumentOptOutForTests();
  resetAnalyticsEventQueueForTests();
  resetRuntimeExperimentsLoaderForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps a single arm and freshens it when the phase or expiry changes', () => {
  const db = memory();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'off');
  expect(assignEntry('home_mobile', db)).toBeNull();
  expect(db.length).toBe(0);
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'aa');
  vi.stubEnv('NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL', 'ab');
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.7).mockReturnValue(0.2);
  const enrollment = assignEntry('home_mobile', db)!;
  expect(enrollment.arm).toBe('variant');
  expect(assignEntry('home_mobile', db)).toEqual(enrollment);
  expect(assignEntry('claude_desktop', db)).toBeNull();
  expect(readAssignment(db, enrollment.expires)).toBeNull();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'ab');
  expect(readAssignment(db, Date.now())).toBeNull();
  expect(assignEntry('home_mobile', db)?.arm).toBe('control');
  vi.stubGlobal('window', { localStorage: db });
  expect(trialFields('scan_result')).toEqual({ experiment: 'home_mobile_ab', arm: 'control' });
  expect(trialFields('scan_completed')).toBeNull();
  vi.stubEnv('NEXT_PUBLIC_HOME_ENTRY_TRIAL', 'off');
  expect(trialFields('scan_result')).toBeNull();
});

it('separates live, cache and interrupted rounds without identifiers or raw failures', () => {
  const send = vi.fn();
  const obs = createScanObservation('home', send);
  const state = createInitialScanState('self', null);
  const first = { ...state, phase: 'probing' as const, startedAt: '2026-12-20T00:00:00Z' };
  obs.observe(state, false);
  obs.observe(first, false);
  obs.observe(first, false);
  obs.finish('retest');
  const second = { ...first, startedAt: '2026-12-20T00:00:01Z' };
  obs.observe(second, false);
  obs.observe(
    { ...second, phase: 'error', reportFailure: 'rate_limited', error: 'PRIVATE' },
    false,
  );
  obs.observe({ ...first, phase: 'complete' }, true);
  obs.observe({ ...first, phase: 'complete' }, true);
  obs.finish('navigation');
  expect(send.mock.calls.map(([name, data]) => data.result ?? name)).toEqual([
    'scan_start',
    'retest',
    'scan_start',
    'failed',
    'display',
  ]);
  expect(send.mock.calls[3][1].failure).toBe('rate_limited');
  expect(send.mock.calls[4][1].source).toBe('cache');
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/PRIVATE|2026-12/);
});

it('reports completion once even when the live report is enriched later', () => {
  const send = vi.fn();
  const obs = createScanObservation('claude', send);
  const scan = {
    ...createInitialScanState('self', null),
    phase: 'complete' as const,
    startedAt: '2026-12-20T00:00:00Z',
    scanTiming: { totalMs: 6500, reportMs: 670, lastUnit: 'dns' as const },
  };
  obs.observe(scan, false);
  obs.observe(scan, false);
  obs.finish('pagehide');
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toMatchObject({
    source: 'live',
    result: 'complete',
    total_bucket: '5-8s',
    last_unit: 'dns',
  });
});

it('#12/#19/P0-07/P1-06：runId 隔离、trafficPercent=0 停发、稳定灰度桶扩量与跨实验互斥', () => {
  const db = memory();
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.home_mobile.mode = 'ab';
  cfg.experiments.home_mobile.runId = 'r002';
  cfg.experiments.home_mobile.trafficPercent = 20;
  cfg.experiments.ipsteady_promo.mode = 'ab';
  cfg.experiments.ipsteady_promo.runId = 'r001';
  cfg.experiments.ipsteady_promo.trafficPercent = 100;
  setActiveRuntimeConfig(cfg);

  // 未命中 20% 灰度（bucket = floor(0.35 * 100) = 35 >= 20）-> 记录 excluded + bucket=35
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.35);
  const excluded = assignEntry('home_mobile', db)!;
  expect(excluded.arm).toBe('excluded');
  expect(excluded.bucket).toBe(35);
  vi.stubGlobal('window', { localStorage: db });
  expect(trialFields('scan_result')).toBeNull();
  // 跨实验互斥保持有效
  expect(assignEntry('ipsteady_promo', db)).toBeNull();

  // P1-06：同 runId 从 20% 扩量到 50% 后，原 bucket=35 落入新灰度区间，允许无偏入组
  const expanded = structuredClone(cfg);
  expanded.experiments.home_mobile.trafficPercent = 50;
  setActiveRuntimeConfig(expanded);
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
  const upgraded = assignEntry('home_mobile', db)!;
  expect(upgraded.arm).toBe('variant');
  expect(trialFields('scan_result')).toEqual({
    experiment: 'home_mobile_ab_r002',
    arm: 'variant',
  });

  // P0-07：trafficPercent 降为 0 时，旧分配必须立即失效，trialFields 不再附着
  const zeroTraffic = structuredClone(expanded);
  zeroTraffic.experiments.home_mobile.trafficPercent = 0;
  setActiveRuntimeConfig(zeroTraffic);
  expect(readAssignment(db, Date.now())).toBeNull();
  expect(trialFields('scan_result')).toBeNull();

  // 升级到新批次 r003 后，旧 r002 自动失效并编码 r003
  const nextCfg = structuredClone(cfg);
  nextCfg.experiments.home_mobile.runId = 'r003';
  nextCfg.experiments.home_mobile.trafficPercent = 100;
  setActiveRuntimeConfig(nextCfg);
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
  const enrolled = assignEntry('home_mobile', db)!;
  expect(enrolled.arm).toBe('variant');
  expect(trialFields('promo_click')).toEqual({
    experiment: 'home_mobile_ab_r003',
    arm: 'variant',
  });
});

it('P0-07 / P0-R2-04：experiment_enter 慢于 scan_result 时，仍严格等待 experiment_enter 请求完成后再发 scan_result（服务端完成顺序严格一致）', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  const db = memory();
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.home_mobile.mode = 'ab';
  cfg.experiments.home_mobile.runId = 'r002';
  cfg.experiments.home_mobile.trafficPercent = 100;

  let resolveExpFetch!: (res: Response) => void;
  const startedOrder: string[] = [];
  const completedOrder: Array<{ name: string; data?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments') {
      return new Promise<Response>((resolve) => {
        resolveExpFetch = resolve;
      });
    }
    if (url === '/api/e' && typeof init?.body === 'string') {
      const body = JSON.parse(init.body);
      startedOrder.push(body.name);
      // 复现 Codex P0-R2-04 反例：experiment_enter 延迟 25ms，scan_result 仅延迟 1ms
      const delayMs = body.name === 'experiment_enter' ? 25 : 1;
      return new Promise<Response>((resolve) => {
        setTimeout(() => {
          completedOrder.push({ name: body.name, data: body.data });
          resolve(new Response(JSON.stringify({ ok: true, cache: 'mock-cache' }), { status: 200 }));
        }, delayMs);
      });
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('document', {
    cookie: '',
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    location: {
      hostname: 'ipqc.cc',
      pathname: '/',
      search: '',
      href: 'https://ipqc.cc/',
      host: 'ipqc.cc',
    },
    screen: { width: 390, height: 844 },
    localStorage: db,
    sessionStorage: memory(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('fetch', fetchMock);

  beginPendingEnrollment();
  trackEvent('scan_result', { page: 'home', mode: 'self', source: 'cache', result: 'display' });
  expect(startedOrder).toHaveLength(0);

  resolveExpFetch(
    new Response(JSON.stringify(cfg), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await preloadRuntimeExperiments();

  vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
  const choice = assignEntry('home_mobile', db)!;
  trackEvent('experiment_enter', { experiment: 'home_mobile_ab_r002', arm: choice.arm });
  endPendingEnrollment();

  // 在 experiment_enter 25ms 完成前，scan_result 绝不能提前发出
  expect(startedOrder).toEqual(['experiment_enter']);

  await new Promise((r) => setTimeout(r, 60));
  flushPendingTrackEvents();

  expect(startedOrder).toEqual(['experiment_enter', 'scan_result']);
  expect(completedOrder.map((e) => e.name)).toEqual(['experiment_enter', 'scan_result']);
  expect(completedOrder[1].data).toMatchObject({
    experiment: 'home_mobile_ab_r002',
    arm: 'variant',
  });
});

it('P0-R2-04 异常归因阻断：pagehide、真实代理上游 503 降级 204、直接 503、入组超过 1.2s，scan_result 均绝不附着未确认实验字段', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  const runScenario = async (mode: 'pagehide' | 'http_503' | 'proxy_204' | 'timeout_1280') => {
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();

    const db = memory();
    const cfg = buildDefaultRuntimeConfig();
    cfg.experiments.home_mobile.mode = 'ab';
    cfg.experiments.home_mobile.runId = 'r002';
    cfg.experiments.home_mobile.trafficPercent = 100;

    const sentPayloads: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const pageListeners = new Map<string, Array<() => void>>();

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/experiments') {
        return Promise.resolve(
          new Response(JSON.stringify(cfg), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url === '/api/e' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
        sentPayloads.push({ name: body.name, data: body.data });
        if (body.name === 'experiment_enter') {
          if (mode === 'proxy_204') {
            // 真实调用 handleUmamiProxyRequest，模拟上游 Umami 返回 503 -> 真实代理降级返回 HTTP 204
            const req = new Request('https://ipqc.cc/api/e', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: init.body,
            });
            return handleUmamiProxyRequest(
              req,
              { base: 'https://stats.bozhouai.com', website: 'site-1' },
              async () => new Response('upstream down', { status: 503 }),
            );
          }
          if (mode === 'http_503') {
            return Promise.resolve(new Response('error', { status: 503 }));
          }
          const delay = mode === 'timeout_1280' ? 1280 : 25;
          return new Promise<Response>((resolve) => {
            globalThis.setTimeout(
              () => resolve(new Response(JSON.stringify({ ok: true, cache: 'mock-cache' }), { status: 200 })),
              delay,
            );
          });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'mock-cache' }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
    vi.stubGlobal('document', {
      cookie: '',
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('window', {
      location: { hostname: 'ipqc.cc', pathname: '/', search: '', href: 'https://ipqc.cc/', host: 'ipqc.cc' },
      screen: { width: 390, height: 844 },
      localStorage: db,
      sessionStorage: memory(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener: (ev: string, fn: () => void) => {
        const arr = pageListeners.get(ev) ?? [];
        arr.push(fn);
        pageListeners.set(ev, arr);
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    await preloadRuntimeExperiments();
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
    const choice = assignEntry('home_mobile', db)!;

    if (mode === 'timeout_1280') {
      vi.useFakeTimers();
      try {
        trackEvent('experiment_enter', { experiment: 'home_mobile_ab_r002', arm: choice.arm });
        trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
        await vi.advanceTimersByTimeAsync(1210);
      } finally {
        vi.useRealTimers();
      }
    } else if (mode === 'pagehide') {
      trackEvent('experiment_enter', { experiment: 'home_mobile_ab_r002', arm: choice.arm });
      trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
      for (const fn of pageListeners.get('pagehide') ?? []) fn();
      await new Promise((r) => setTimeout(r, 40));
    } else {
      trackEvent('experiment_enter', { experiment: 'home_mobile_ab_r002', arm: choice.arm });
      trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
      await new Promise((r) => setTimeout(r, 30));
    }

    const scanPayload = sentPayloads.find((p) => p.name === 'scan_result');
    expect(scanPayload).toBeDefined();
    expect(scanPayload!.data?.experiment).toBeUndefined();
    expect(scanPayload!.data?.arm).toBeUndefined();
  };

  await runScenario('pagehide');
  await runScenario('http_503');
  await runScenario('proxy_204');
  await runScenario('timeout_1280');
});

it('#13 / P0-08 / Section 5.2：正常可写 storage 下用真实 createExperimentController 驱动 ?aoff=1，仅写退出偏好，零 /api/e、零 entry-trial、零 first-touch', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  // 1) 真实可写 storage + 真实 createExperimentController（无手写门禁复制）
  const writableDb = memory();
  const setItemSpy = vi.spyOn(writableDb, 'setItem');
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.home_mobile.mode = 'ab';
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/experiments') {
      return Promise.resolve(
        new Response(JSON.stringify(cfg), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  const winLoc = {
    hostname: 'ipqc.cc',
    host: 'ipqc.cc',
    pathname: '/',
    search: '?aoff=1&utm_source=x',
    href: 'https://ipqc.cc/?aoff=1&utm_source=x',
    protocol: 'https:',
  };
  let cookieJar = '';
  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('document', {
    get cookie() {
      return cookieJar;
    },
    set cookie(v: string) {
      cookieJar = v;
    },
    hidden: false,
    referrer: 'https://t.co/abc',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    location: winLoc,
    screen: { width: 390, height: 844 },
    localStorage: writableDb,
    sessionStorage: memory(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
    matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, nextUrl: string) => {
        const parsed = new URL(nextUrl);
        winLoc.href = parsed.toString();
        winLoc.search = parsed.search;
      },
    },
  });
  vi.stubGlobal('fetch', fetchMock);

  // 未调用 applyOptOutQueryParam 前，直接携带 ?aoff=1 即可同步阻断
  expect(isClientOptedOut()).toBe(true);
  expect(isAnalyticsEnabledOnClient()).toBe(false);
  expect(captureFirstTouch()).toBeNull();
  trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
  expect(setItemSpy).not.toHaveBeenCalled();

  // 调用 applyOptOutQueryParam 后仅允许写入退出偏好 OPT_OUT_STORAGE_KEY，并由真实控制器尝试分组
  expect(applyOptOutQueryParam()).toBe('enabled');
  expect(winLoc.search).toBe('?utm_source=x');
  expect(captureFirstTouch()).toBeNull();

  const controller = createExperimentController('home_mobile', true);
  await new Promise((r) => setTimeout(r, 20));
  expect(controller.getDecision().enrolled).toBe(false);
  expect(controller.getDecision().isVariant).toBe(false);
  controller.dispose();

  trackEvent('experiment_enter', { experiment: 'home_mobile_ab', arm: 'variant' });
  trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });

  const writtenKeys = setItemSpy.mock.calls.map(([k]) => k);
  expect(writtenKeys).toEqual([OPT_OUT_STORAGE_KEY]);
  expect(writableDb.getItem(FIRST_TOUCH_STORAGE_KEY)).toBeNull();
  expect(writableDb.getItem(ENTRY_TRIAL_STORAGE_KEY)).toBeNull();
  const analyticsPosts = fetchMock.mock.calls.filter(([url]) => url === '/api/e');
  expect(analyticsPosts).toHaveLength(0);

  // 2) 存储与 Cookie 全抛错场景：清理 ?aoff=1 后仍靠文档级内存锁存持续生效
  resetDocumentOptOutForTests();
  const brokenStorage = {
    ...memory(),
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  winLoc.search = '?aoff=1';
  winLoc.href = 'https://ipqc.cc/?aoff=1';
  vi.stubGlobal('document', {
    get cookie() {
      throw new Error('cookie blocked');
    },
    set cookie(_v: string) {
      throw new Error('cookie blocked');
    },
    referrer: 'https://t.co/abc',
  });
  vi.stubGlobal('window', {
    location: winLoc,
    screen: { width: 390, height: 844 },
    localStorage: brokenStorage,
    sessionStorage: brokenStorage,
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, nextUrl: string) => {
        const parsed = new URL(nextUrl);
        winLoc.href = parsed.toString();
        winLoc.search = parsed.search;
      },
    },
  });
  expect(applyOptOutQueryParam()).toBe('enabled');
  expect(winLoc.search).toBe('');
  expect(isClientOptedOut()).toBe(true);
  expect(captureFirstTouch()).toBeNull();
  trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
  expect(fetchMock.mock.calls.filter(([url]) => url === '/api/e')).toHaveLength(0);
});

it('#18：10 个事件自身字段经真实 trackEvent -> trialFields -> cleanData 链路附着 2 个含 runId 实验字段，合计 12 键零截断', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  const db = memory();
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.home_mobile.mode = 'ab';
  cfg.experiments.home_mobile.runId = 'r002';
  cfg.experiments.home_mobile.trafficPercent = 100;
  setActiveRuntimeConfig(cfg);

  vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
  assignEntry('home_mobile', db);

  let postedBody: { data?: Record<string, unknown> } | null = null;
  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('window', {
    location: { hostname: 'ipqc.cc', pathname: '/', search: '' },
    screen: { width: 390, height: 844 },
    localStorage: db,
    sessionStorage: memory(),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      if (typeof init?.body === 'string') {
        postedBody = JSON.parse(init.body);
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    }),
  );

  // 真实调用 trackEvent 传入恰好 10 个事件自身字段
  trackEvent('scan_result', {
    f1: 'a',
    f2: 'b',
    f3: 'c',
    f4: 'd',
    f5: 'e',
    f6: 'f',
    f7: 'g',
    f8: 'h',
    f9: 'i',
    f10: 'j',
  });

  expect(postedBody).not.toBeNull();
  const cleaned = cleanData(postedBody!.data as Record<string, unknown>);
  expect(cleaned).not.toBeNull();
  expect(Object.keys(cleaned!)).toHaveLength(12);
  expect(cleaned!.f10).toBe('j');
  expect(cleaned!.experiment).toBe('home_mobile_ab_r002');
  expect(cleaned!.arm).toBe('variant');
});

it('r002 迟到入组恢复与中继校验：1.2s 超时放行队列不错绑，1.4s 有效 200 返回后恢复附着；迟到 503/切 runId 不确认；重复入组不清空已有确认；proxy-handler 需 res.ok && cache', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  // 1) proxy-handler 必须同时校验 res.ok 与合法 cache（上游 500 哪怕带 cache 也必须降级 204）
  const badRes = await handleUmamiProxyRequest(
    new Request('https://ipqc.cc/api/e', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'promo_view', url: '/' }),
    }),
    { base: 'https://stats.bozhouai.com', website: 'site-1' },
    async () => new Response(JSON.stringify({ cache: 'fake-cache-on-500' }), { status: 500 }),
  );
  expect(badRes.status).toBe(204);

  // 2) 迟到 1.4s 返回 HTTP 200：1.21s 排队事件不附着，1.5s 后续 promo_click（10 自有键 + 2 实验键 = 12 键）恢复附着
  resetEntryTrialStateForTests();
  resetAnalyticsEventQueueForTests();
  resetRuntimeExperimentsLoaderForTests();
  const db = memory();
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.ipsteady_promo.enabled = true;
  cfg.experiments.ipsteady_promo.mode = 'ab';
  cfg.experiments.ipsteady_promo.runId = 'r002';

  const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
  let enterResolveMode: 'ok' | 'fail' = 'ok';
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments') {
      return Promise.resolve(
        new Response(JSON.stringify(cfg), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url === '/api/e' && typeof init?.body === 'string') {
      const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
      sent.push({ name: body.name, data: body.data });
      if (body.name === 'experiment_enter') {
        const modeSnap = enterResolveMode;
        return new Promise<Response>((resolve) => {
          globalThis.setTimeout(
            () =>
              resolve(
                modeSnap === 'ok'
                  ? new Response(JSON.stringify({ ok: true, cache: 'late-ok' }), { status: 200 })
                  : new Response('err', { status: 503 }),
              ),
            1400,
          );
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'ok' }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('document', {
    cookie: '',
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    location: { hostname: 'ipqc.cc', pathname: '/', search: '', href: 'https://ipqc.cc/', host: 'ipqc.cc' },
    screen: { width: 1440, height: 900 },
    localStorage: db,
    sessionStorage: memory(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('fetch', fetchMock);

  await preloadRuntimeExperiments();
  vi.spyOn(Math, 'random').mockReturnValueOnce(0.8);
  const choice = assignEntry('ipsteady_promo', db)!;
  expect(choice.arm).toBe('variant');

  vi.useFakeTimers();
  try {
    trackEvent('experiment_enter', { experiment: 'ipsteady_promo_ab_r002', arm: 'variant' });
    trackEvent('promo_view', {
      page: 'home',
      placement: 'after_card',
      promo: 'ipsteady',
      style: 'compact',
      scenario: 'retest_hopping',
      mode: 'self',
      trigger: 'manual_retest',
      creative: 'v2',
      destination: 'us_static',
    });
    // 1.21s：排队中的 promo_view 被放行，此时绝不附着未确认实验字段
    await vi.advanceTimersByTimeAsync(1210);
    const earlyView = sent.find((e) => e.name === 'promo_view');
    expect(earlyView?.data?.experiment).toBeUndefined();

    // 1.45s：迟到的 experiment_enter 200 返回，补记确认；随后发 10 键 promo_click 恢复附着为完整 12 键
    await vi.advanceTimersByTimeAsync(250);
    trackEvent('promo_click', {
      page: 'home',
      placement: 'after_card',
      promo: 'ipsteady',
      style: 'compact',
      scenario: 'retest_hopping',
      mode: 'self',
      trigger: 'manual_retest',
      creative: 'v2',
      destination: 'us_static',
      after_view: true,
    });
    const clickEv = sent.find((e) => e.name === 'promo_click');
    expect(clickEv?.data).toMatchObject({
      experiment: 'ipsteady_promo_ab_r002',
      arm: 'variant',
      mode: 'self',
      trigger: 'manual_retest',
      creative: 'v2',
      destination: 'us_static',
      after_view: true,
    });
    const cleanedClick = cleanData(clickEv?.data);
    expect(Object.keys(cleanedClick!)).toHaveLength(12);

    // 同组重复入组（即便失败）绝不清空既有确认
    enterResolveMode = 'fail';
    trackEvent('experiment_enter', { experiment: 'ipsteady_promo_ab_r002', arm: 'variant' });
    await vi.advanceTimersByTimeAsync(1500);
    trackEvent('retest_click', { page: 'home', mode: 'self' });
    const retestEv = sent.find((e) => e.name === 'retest_click');
    expect(retestEv?.data).toMatchObject({
      experiment: 'ipsteady_promo_ab_r002',
      arm: 'variant',
      mode: 'self',
    });
  } finally {
    vi.useRealTimers();
  }
});

it('r003 同会话 20 分钟已确认入组去重：刷新/切页重建控制器不再重复发 experiment_enter，也不阻塞 scan_result', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  resetEntryTrialStateForTests();
  resetAnalyticsEventQueueForTests();
  resetRuntimeExperimentsLoaderForTests();

  const db = memory();
  const sessDb = memory();
  const cfg = buildDefaultRuntimeConfig();
  cfg.experiments.ipsteady_promo.enabled = true;
  cfg.experiments.ipsteady_promo.mode = 'ab';
  cfg.experiments.ipsteady_promo.runId = 'r003';

  const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments') {
      return Promise.resolve(
        new Response(JSON.stringify(cfg), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url === '/api/e' && typeof init?.body === 'string') {
      const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
      sent.push({ name: body.name, data: body.data });
      return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-r003' }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  });

  vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
  vi.stubGlobal('document', {
    cookie: '',
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    location: { hostname: 'ipqc.cc', pathname: '/', search: '', href: 'https://ipqc.cc/', host: 'ipqc.cc' },
    screen: { width: 1440, height: 900 },
    localStorage: db,
    sessionStorage: sessDb,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('fetch', fetchMock);

  const { createExperimentController } = await import('@/lib/analytics/use-entry-trial');
  vi.spyOn(Math, 'random').mockReturnValue(0.8);

  // 第 1 次入组：发送 1 次 experiment_enter（附带 viewport）并写 sessionStorage 确认
  const ctrl1 = createExperimentController('ipsteady_promo', true, { isIssueScenario: true });
  await new Promise((r) => setTimeout(r, 30));
  const enterEvents = sent.filter((e) => e.name === 'experiment_enter');
  expect(enterEvents).toHaveLength(1);
  expect(enterEvents[0].data?.viewport).toBe('desktop');
  ctrl1.dispose();

  // 第 2 次（模拟切页/刷新重建控制器）：20 分钟内绝不重复发 experiment_enter，且 scan_result 立刻带完整实验标签
  const ctrl2 = createExperimentController('ipsteady_promo', true, { isIssueScenario: true });
  await new Promise((r) => setTimeout(r, 30));
  expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(1);
  trackEvent('scan_result', { page: 'home', mode: 'self', source: 'live', result: 'complete' });
  const scanEv = sent.find((e) => e.name === 'scan_result');
  expect(scanEv?.data).toMatchObject({
    experiment: 'ipsteady_promo_ab_r003',
    arm: 'variant',
  });
  ctrl2.dispose();
});
