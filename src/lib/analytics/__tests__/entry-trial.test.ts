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
  clearLocalExitObservationState,
  ENTER_CONFIRMED_SESSION_KEY,
  ENTER_REQUEST_TIMEOUT_MS,
  ENTER_RETRY_BACKOFF_MS,
  flushPendingTrackEvents,
  getEnterConfirmationEpoch,
  isAnalyticsEnabledOnClient,
  observeSelfScanExitForRound,
  resetAnalyticsEventQueueForTests,
  trackEvent,
} from '../client';
import { clearHistory } from '@/lib/probes/history';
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
  loadRuntimeExperiments,
  preloadRuntimeExperiments,
  resetRuntimeExperimentsLoaderForTests,
} from '../runtime-experiments';
import { createExperimentController } from '../use-entry-trial';
import {
  buildC1ActivationConfig,
  buildDefaultRuntimeConfig,
  buildP1ActivationConfig,
  buildR004ActivationConfig,
  buildR005ActivationConfig,
} from '@/lib/experiments/schema';
import { resolveIpsteadyPromoDecision } from '@/lib/promo/ipsteady-scenarios';
import type { IpReport } from '@/types/ipqc';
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
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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
      if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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
  cfg.experiments.ipsteady_promo.triggerMode = 'issue_only';

  const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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

it('r004 P0-1 真实父组件分类换出口链路：高分入组 -> 换出口命中问题基线（无新入组且不误贴标签）-> 下轮合格仅补报一次原臂 -> TTL 刷新与重建不重复', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  resetEntryTrialStateForTests();
  resetAnalyticsEventQueueForTests();
  resetRuntimeExperimentsLoaderForTests();

  const db = memory();
  const sessDb = memory();
  const cfg = buildR004ActivationConfig();

  const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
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
      return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-r004' }), { status: 200 }));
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
    matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    localStorage: db,
    sessionStorage: sessDb,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(Math, 'random').mockReturnValue(0.8);

  const makeCleanReport = (ip: string, cc: string): IpReport =>
    ({
      ip,
      ipVersion: 4,
      isPrivate: false,
      queriedAt: '2026-12-22T09:00:00.000Z',
      ipType: 'residential',
      ipTypeConfidence: 'high',
      ipTypeLabel: '住宅 IP',
      geo: {
        primary: { countryCode: cc, countryName: cc, region: 'CA', city: 'LA' },
        sources: [],
        consistent: true,
        discrepancies: [],
      },
      asn: { asn: 7922, org: 'Comcast', type: 'isp' },
      dnsbl: { checked: 0, listed: 0, listings: [], status: 'clean' },
      flags: {
        isProxy: false,
        isVpn: false,
        isTor: false,
        isDatacenter: false,
        isAbuser: false,
        isBogon: false,
        isMobile: false,
        isSatellite: false,
        blacklistHitCount: 0,
      },
      score: { value: 95, grade: 'A', label: '优秀', tone: 'tier5', summary: 'ok', breakdown: [] },
      dataFreshness: { degraded: false, sources: [] },
    }) as unknown as IpReport;

  // 第 1 轮：首页自检 IP-A（95 分美国家宽）-> 真实场景分类为 clean_eligible -> 首次入组 variant
  const r1Ip = '198.51.100.1';
  const r1Changed = observeSelfScanExitForRound('round-1', r1Ip);
  expect(r1Changed).toBe(false);
  const r1Scene = resolveIpsteadyPromoDecision({
    page: 'home',
    mode: 'self',
    report: makeCleanReport(r1Ip, 'US'),
    hasExitChange: r1Changed,
  });
  expect(r1Scene.eligibilityGroup).toBe('clean_eligible');
  const ctrl1 = createExperimentController('ipsteady_promo', true, {
    eligibilityGroup: r1Scene.eligibilityGroup,
    regionGroup: r1Scene.regionGroup,
  });
  await new Promise((r) => setTimeout(r, 30));
  expect(ctrl1.getDecision()).toMatchObject({
    ready: true,
    presentationMode: 'experiment',
    enrolled: true,
    arm: 'variant',
  });
  expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(1);
  expect(sent[0].data).toEqual({
    experiment: 'ipsteady_promo_ab_r004',
    arm: 'variant',
    viewport: 'desktop',
    scenario_group: 'clean',
    region_group: 'non_cn',
  });
  ctrl1.dispose();

  // 第 2 轮：切换出口到 IP-B（哪怕仍 95 分！）-> 失效旧会话确认（保留 localStorage 原臂），首页真实分类命中 retest_hopping(issue) -> 走 baseline、零新 enter、且不给未确认新出口乱贴标签
  const r2Ip = '203.0.113.9';
  const r2Changed = observeSelfScanExitForRound('round-2', r2Ip);
  expect(r2Changed).toBe(true);
  // 同轮幂等（模拟 React 严格模式二次渲染绝不二次递增代次）
  expect(observeSelfScanExitForRound('round-2', r2Ip)).toBe(true);
  const r2Scene = resolveIpsteadyPromoDecision({
    page: 'home',
    mode: 'self',
    report: makeCleanReport(r2Ip, 'CN'),
    hasExitChange: r2Changed,
  });
  expect(r2Scene.scenarioId).toBe('retest_hopping');
  expect(r2Scene.eligibilityGroup).toBe('issue');
  const ctrl2 = createExperimentController('ipsteady_promo', true, {
    eligibilityGroup: r2Scene.eligibilityGroup,
    regionGroup: r2Scene.regionGroup,
  });
  await new Promise((r) => setTimeout(r, 30));
  expect(ctrl2.getDecision()).toMatchObject({
    ready: true,
    presentationMode: 'baseline',
    enrolled: false,
    arm: 'off',
  });
  expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(1);
  // 问题轮基线曝光在未确认新代次期间不强贴旧代次 r004 标签
  trackEvent('promo_view', { page: 'home', scenario: 'retest_hopping', promo: 'ipsteady' });
  const r2View = sent.find((e) => e.name === 'promo_view');
  expect(r2View?.data?.experiment).toBeUndefined();
  ctrl2.dispose();

  // 第 3 轮：新合格自检轮次（同 IP-B，无新出口变化）-> 真实分类回 clean_eligible -> 保留原臂 variant 且仅补报 1 次 enter
  const r3Changed = observeSelfScanExitForRound('round-3', r2Ip);
  expect(r3Changed).toBe(false);
  const r3Scene = resolveIpsteadyPromoDecision({
    page: 'home',
    mode: 'self',
    report: makeCleanReport(r2Ip, 'CN'),
    hasExitChange: r3Changed,
  });
  expect(r3Scene.eligibilityGroup).toBe('clean_eligible');
  const ctrl3 = createExperimentController('ipsteady_promo', true, {
    eligibilityGroup: r3Scene.eligibilityGroup,
    regionGroup: r3Scene.regionGroup,
  });
  await new Promise((r) => setTimeout(r, 30));
  expect(ctrl3.getDecision()).toMatchObject({
    ready: true,
    presentationMode: 'experiment',
    enrolled: true,
    arm: 'variant',
  });
  const entersAfterR3 = sent.filter((e) => e.name === 'experiment_enter');
  expect(entersAfterR3).toHaveLength(2);
  expect(entersAfterR3[1].data).toEqual({
    experiment: 'ipsteady_promo_ab_r004',
    arm: 'variant',
    viewport: 'desktop',
    scenario_group: 'clean',
    region_group: 'cn',
  });

  // 第 4 轮：同一控制器触发 TTL 强制配置刷新，以及同代次切页重建 -> 绝不重复发送 enter
  await loadRuntimeExperiments({ force: true });
  await new Promise((r) => setTimeout(r, 30));
  expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(2);
  ctrl3.dispose();

  // AI 页与工具页同样走 observeSelfScanExitForRound：再换到 IP-C 并在 /claude 合格 -> 仅补 1 次 enter，share_modal_open 自动附着原臂
  const r5Changed = observeSelfScanExitForRound('claude-round-5', '198.51.100.77');
  expect(r5Changed).toBe(true);
  const claudeScene = resolveIpsteadyPromoDecision({
    page: 'claude',
    mode: 'self',
    report: makeCleanReport('198.51.100.77', 'US'),
  });
  expect(claudeScene.eligibilityGroup).toBe('clean_eligible');
  const ctrl4 = createExperimentController('ipsteady_promo', true, {
    eligibilityGroup: claudeScene.eligibilityGroup,
    regionGroup: claudeScene.regionGroup,
  });
  await new Promise((r) => setTimeout(r, 30));
  expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(3);
  trackEvent('share_modal_open', { page: 'claude' });
  expect(sent.find((e) => e.name === 'share_modal_open')?.data).toMatchObject({
    page: 'claude',
    experiment: 'ipsteady_promo_ab_r004',
    arm: 'variant',
  });
  ctrl4.dispose();
});

it('r004 P0-2 入组确认门控、控制器内自动有界重试、跨重建共享预算、销毁取消与 2.5s 超时不重试', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  try {
    const cfg = buildR004ActivationConfig();

    const setupEnv = (onEnterFetch: (attempt: number, signal?: AbortSignal) => Promise<Response>) => {
      resetEntryTrialStateForTests();
      resetAnalyticsEventQueueForTests();
      resetRuntimeExperimentsLoaderForTests();
      const db = memory();
      const sessDb = memory();
      let enterCalls = 0;
      const fetchMock = vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(
            new Response(JSON.stringify(cfg), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const body = JSON.parse(init.body) as { name: string };
          if (body.name === 'experiment_enter') {
            enterCalls += 1;
            return onEnterFetch(enterCalls, init.signal ?? undefined);
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'ok' }), { status: 200 }));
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
        matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        localStorage: db,
        sessionStorage: sessDb,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: vi.fn(),
      });
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(Math, 'random').mockReturnValue(0.8);
      return { getEnterCalls: () => enterCalls };
    };

    // 1) 持续 503：单控制器内自动重试一次（总计 2 次），耗尽后提交 hidden；连续再重建 3 次控制器绝不再发第 3/4 次请求
    const s503 = setupEnv(() => Promise.resolve(new Response('err', { status: 503 })));
    const c1 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    // 第 1 次失败后等待 250ms 重试期间保持待定，绝不提前展示 experiment
    expect(s503.getEnterCalls()).toBe(1);
    expect(c1.getDecision().ready).toBe(false);
    expect(c1.getDecision().presentationMode).toBe('hidden');
    await vi.advanceTimersByTimeAsync(ENTER_RETRY_BACKOFF_MS + 30);
    expect(s503.getEnterCalls()).toBe(2);
    expect(c1.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'hidden',
      enrolled: false,
      experimentKey: null,
    });
    c1.dispose();

    for (let i = 0; i < 3; i += 1) {
      const extra = createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'clean_eligible',
        regionGroup: 'non_cn',
      });
      await vi.advanceTimersByTimeAsync(50);
      expect(extra.getDecision().presentationMode).toBe('hidden');
      expect(extra.getDecision().enrolled).toBe(false);
      extra.dispose();
    }
    expect(s503.getEnterCalls()).toBe(2);

    // 2) 首次 204（代理降级）-> 同控制器 250ms 后自动重试获 200 -> 最终提交 experiment
    const s204 = setupEnv((attempt) =>
      attempt === 1
        ? Promise.resolve(new Response(null, { status: 204 }))
        : Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-recovered' }), { status: 200 })),
    );
    const c2 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(c2.getDecision().ready).toBe(false);
    await vi.advanceTimersByTimeAsync(ENTER_RETRY_BACKOFF_MS + 30);
    expect(s204.getEnterCalls()).toBe(2);
    expect(c2.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      enrolled: true,
      arm: 'variant',
    });
    c2.dispose();

    // 3) 首次 503 后在 250ms 退避期间 dispose -> 立即取消待重试任务，第 2 次绝不发出
    const sCancel = setupEnv(() => Promise.resolve(new Response('err', { status: 503 })));
    const c3 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(sCancel.getEnterCalls()).toBe(1);
    c3.dispose();
    await vi.advanceTimersByTimeAsync(ENTER_RETRY_BACKOFF_MS + 100);
    expect(sCancel.getEnterCalls()).toBe(1);

    // 4) 长挂起超过 2.5s -> 主动 abort 释放并发锁，不确定落库不自动重发，提交 hidden
    let abortedSeen = false;
    const sHang = setupEnv((_attempt, signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          abortedSeen = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    );
    const c4 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(ENTER_REQUEST_TIMEOUT_MS + 50);
    expect(abortedSeen).toBe(true);
    expect(sHang.getEnterCalls()).toBe(1);
    expect(c4.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'hidden',
      enrolled: false,
    });
    c4.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('r004 P0-3 队列空快照防跨批次重绑：r004 尚未分组时排入的 share_modal_open 热切至 r005 后绝不附着 r005 标签', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');

  resetEntryTrialStateForTests();
  resetAnalyticsEventQueueForTests();
  resetRuntimeExperimentsLoaderForTests();

  const db = memory();
  const sessDb = memory();
  const cfgR004 = buildR004ActivationConfig();
  const cfgR005 = structuredClone(cfgR004);
  cfgR005.version = 3;
  cfgR005.experiments.ipsteady_promo.runId = 'r005';

  let activeCfg = cfgR004;
  const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/experiments' || url === '/api/experiments?v=2') {
      return Promise.resolve(
        new Response(JSON.stringify(activeCfg), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (url === '/api/e' && typeof init?.body === 'string') {
      const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
      sent.push({ name: body.name, data: body.data });
      return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-switch' }), { status: 200 }));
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
    matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    localStorage: db,
    sessionStorage: sessDb,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(Math, 'random').mockReturnValue(0.8);

  // 1) 加载 r004（此时浏览器尚未分组，enqueuedTrial 为 null）
  await preloadRuntimeExperiments();
  beginPendingEnrollment();
  trackEvent('share_modal_open', { page: 'home', trigger: 'old_r004_pending' });

  // 2) 热切到 r005 并完成 r005 入组确认后放行队列
  activeCfg = cfgR005;
  await loadRuntimeExperiments({ force: true });
  const choice = assignEntry('ipsteady_promo', db)!;
  expect(choice.runId).toBe('r005');
  trackEvent('experiment_enter', {
    experiment: 'ipsteady_promo_ab_r005',
    arm: choice.arm,
    viewport: 'desktop',
    scenario_group: 'clean',
    region_group: 'non_cn',
  });
  endPendingEnrollment();
  await new Promise((r) => setTimeout(r, 30));
  flushPendingTrackEvents();

  const shareEv = sent.find((e) => e.name === 'share_modal_open');
  expect(shareEv).toBeDefined();
  expect(shareEv?.data?.experiment).toBeUndefined();
  expect(shareEv?.data?.arm).toBeUndefined();
});

it('R3 阻断项全覆盖：AI 固定分流不增代次、新标签/过期确认问题位不贴旧臂、销毁后超时不重发、热切等待同步撤销旧展示、首载跨两批队列不重绑与 clearHistory 清理本地出口', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  try {
    const cfgR004 = buildR004ActivationConfig();
    const cfgR005 = structuredClone(cfgR004);
    cfgR005.version = 3;
    cfgR005.experiments.ipsteady_promo.runId = 'r005';

    const makeWin = (db: Storage, sessDb: Storage) => {
      vi.stubGlobal('navigator', { webdriver: false, language: 'zh-CN' });
      vi.stubGlobal('document', {
        cookie: '',
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('window', {
        location: { hostname: 'ipqc.cc', pathname: '/claude', search: '', href: 'https://ipqc.cc/claude', host: 'ipqc.cc' },
        screen: { width: 1440, height: 900 },
        matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        localStorage: db,
        sessionStorage: sessDb,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: vi.fn(),
      });
    };

    // 1) R3 P0-1：AI 固定分流（主站出口 A、AI 平台出口 B）三轮 + 仅平台出口 B->D -> 代次保持 0，仅主站 A->C 递增 1 次；clearHistory 同步清理 sessionStorage 出口
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db1 = memory();
    const sess1 = memory();
    makeWin(db1, sess1);
    const sent1: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(cfgR004), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
          sent1.push({ name: b.name, data: b.data });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-ai' }), { status: 200 }));
      }),
    );
    vi.spyOn(Math, 'random').mockReturnValue(0.8);

    // 模拟 3 轮 AI 固定分流：每轮仅上游 InspectionWorkbench 用主站出口 A 调用观测（平台出口 B/D 仅用于场景/地区判断，不调用观测）
    for (let r = 1; r <= 3; r += 1) {
      expect(observeSelfScanExitForRound(`ai-r${r}`, '198.51.100.1')).toBe(false);
      expect(getEnterConfirmationEpoch()).toBe(0);
      const c = createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: 'clean_eligible',
        regionGroup: 'non_cn',
      });
      await vi.advanceTimersByTimeAsync(20);
      expect(c.getDecision().presentationMode).toBe('experiment');
      c.dispose();
    }
    expect(sent1.filter((e) => e.name === 'experiment_enter')).toHaveLength(1);
    // 主站出口 A -> C：代次仅递增一次 0 -> 1，下轮合格补 1 次原臂；返回首页同出口 C 不再判换网
    expect(observeSelfScanExitForRound('ai-r4', '203.0.113.8')).toBe(true);
    expect(getEnterConfirmationEpoch()).toBe(1);
    expect(observeSelfScanExitForRound('home-r5', '203.0.113.8')).toBe(false);
    expect(getEnterConfirmationEpoch()).toBe(1);
    const cAfterMove = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(sent1.filter((e) => e.name === 'experiment_enter')).toHaveLength(2);
    cAfterMove.dispose();

    // P1-3：clearHistory 必须同步清除 sessionStorage 与内存里的最近自检出口
    expect(sess1.getItem('ipqc:last-self-exit:v1')).toBe('203.0.113.8');
    clearHistory(db1);
    expect(sess1.getItem('ipqc:last-self-exit:v1')).toBeNull();
    clearLocalExitObservationState();

    // 2) R3 P0-2：仅保留 28 天 localStorage 分配、新建独立标签（空 sessionStorage, epoch=0）或确认过期后落入问题基线 -> 绝不贴旧臂；同会话已确认转问题仍保留原臂
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db2 = memory();
    const sess2Tab1 = memory();
    makeWin(db2, sess2Tab1);
    const sent2: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(cfgR004), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
          sent2.push({ name: b.name, data: b.data });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-tab' }), { status: 200 }));
      }),
    );
    const cTab1 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(cTab1.getDecision().arm).toBe('variant');
    // 同标签已确认会话内转问题位 -> 保留同会话归因标签
    trackEvent('promo_click', { page: 'home', scenario: 'blacklist_hit', promo: 'ipsteady', tag: 'same_tab' });
    expect(sent2.find((e) => e.data?.tag === 'same_tab')?.data).toMatchObject({
      experiment: 'ipsteady_promo_ab_r004',
      arm: 'variant',
    });
    cTab1.dispose();

    // R4 P0-A：同文档（不重置模块状态）超过 20 分钟后问题位点击不得再贴旧臂；下一次合格可重新确认一次，清空 sessionStorage 立即失效
    await vi.advanceTimersByTimeAsync(21 * 60_000);
    trackEvent('promo_click', { page: 'home', scenario: 'vps_clean', promo: 'ipsteady', tag: 'same_doc_expired_21m' });
    expect(sent2.find((e) => e.data?.tag === 'same_doc_expired_21m')?.data?.experiment).toBeUndefined();
    const enterCountBeforeReconfirm = sent2.filter((e) => e.name === 'experiment_enter').length;
    const cTab1Reconfirm = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(30);
    expect(cTab1Reconfirm.getDecision().arm).toBe('variant');
    expect(sent2.filter((e) => e.name === 'experiment_enter').length).toBe(enterCountBeforeReconfirm + 1);
    cTab1Reconfirm.dispose();
    sess2Tab1.clear();
    trackEvent('promo_click', { page: 'home', scenario: 'vps_clean', promo: 'ipsteady', tag: 'same_doc_cleared_ss' });
    expect(sent2.find((e) => e.data?.tag === 'same_doc_cleared_ss')?.data?.experiment).toBeUndefined();

    // 模拟新标签页（保留 db2 localStorage 原臂，清空内存与 sessionStorage -> epoch=0 且无确认）
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const sess2Tab2 = memory();
    makeWin(db2, sess2Tab2);
    const cTab2Issue = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'issue',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(cTab2Issue.getDecision().presentationMode).toBe('baseline');
    trackEvent('promo_click', { page: 'home', scenario: 'vps_clean', promo: 'ipsteady', tag: 'new_tab_issue' });
    const newTabClick = sent2.find((e) => e.data?.tag === 'new_tab_issue');
    expect(newTabClick?.data?.experiment).toBeUndefined();
    expect(newTabClick?.data?.arm).toBeUndefined();
    cTab2Issue.dispose();

    // 模拟 sessionStorage 确认已超过 20 分钟过期 -> 同样不贴旧臂
    sess2Tab2.setItem(
      ENTER_CONFIRMED_SESSION_KEY,
      JSON.stringify({ k: 'ipsteady_promo_ab_r004|variant', e: 0, t: Date.now() - 25 * 60_000 }),
    );
    trackEvent('promo_click', { page: 'home', scenario: 'vps_clean', promo: 'ipsteady', tag: 'expired_confirm' });
    expect(sent2.find((e) => e.data?.tag === 'expired_confirm')?.data?.experiment).toBeUndefined();

    // 3) R3 P0-3：唯一等待者 25ms 销毁后，共享挂起请求 2.5s 超时仍正确记录终态，后续重建绝不重复发送 enter；多等待者迟到 200 正常确认
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db3 = memory();
    const sess3 = memory();
    makeWin(db3, sess3);
    let hangEnterCalls = 0;
    let hangAborted = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(cfgR004), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string };
          if (b.name === 'experiment_enter') {
            hangEnterCalls += 1;
            return new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => {
                hangAborted += 1;
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'ok' }), { status: 200 }));
      }),
    );
    const cHang1 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(hangEnterCalls).toBe(1);
    cHang1.dispose(); // 唯一等待者提前销毁
    await vi.advanceTimersByTimeAsync(ENTER_REQUEST_TIMEOUT_MS + 100);
    expect(hangAborted).toBe(1);
    // 重建控制器：必须命中共享请求写下的超时终态，绝不发出第 2 次 enter
    const cHang2 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(hangEnterCalls).toBe(1);
    expect(cHang2.getDecision().presentationMode).toBe('hidden');
    cHang2.dispose();

    // 双等待者共享挂起请求：销毁第 1 个后，第 2 个在 1.4s 迟到 200 时仍正常确认且只发 1 次请求
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db3b = memory();
    const sess3b = memory();
    makeWin(db3b, sess3b);
    let lateCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(cfgR004), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string };
          if (b.name === 'experiment_enter') {
            lateCalls += 1;
            return new Promise<Response>((resolve) => {
              globalThis.setTimeout(
                () => resolve(new Response(JSON.stringify({ ok: true, cache: 'late-ok' }), { status: 200 })),
                1400,
              );
            });
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'ok' }), { status: 200 }));
      }),
    );
    const w1 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    const w2 = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(30);
    expect(lateCalls).toBe(1);
    w1.dispose();
    await vi.advanceTimersByTimeAsync(1450);
    expect(lateCalls).toBe(1);
    expect(w2.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      enrolled: true,
    });
    w2.dispose();

    // 4) R3 P0-4：已展示 r004 variant -> 热切 r005 且挂起 r005 enter -> 等待期间必须同步撤销旧 ready 决策；同批 TTL 复检保持不闪烁
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db4 = memory();
    const sess4 = memory();
    makeWin(db4, sess4);
    let activeCfg4 = cfgR004;
    let resolveR005Enter!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(activeCfg4), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
          if (b.name === 'experiment_enter' && b.data?.experiment === 'ipsteady_promo_ab_r005') {
            return new Promise<Response>((resolve) => {
              resolveR005Enter = resolve;
            });
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-hot' }), { status: 200 }));
      }),
    );
    const cHot = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(cHot.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      experimentKey: 'ipsteady_promo_ab_r004',
      runId: 'r004',
      arm: 'variant',
    });
    // 同批次正常 TTL 复检：不闪烁，持续保持 ready=true
    const observedDuringSameBatchTtl: boolean[] = [];
    const unsubSame = cHot.subscribe((d) => observedDuringSameBatchTtl.push(d.ready));
    await loadRuntimeExperiments({ force: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(observedDuringSameBatchTtl.every(Boolean)).toBe(true);
    unsubSame();

    // 热切 r005（挂起 r005 enter）：等待期决策必须同步回到 ready=false / hidden，绝不保留旧 r004 ready
    activeCfg4 = cfgR005;
    await loadRuntimeExperiments({ force: true });
    await vi.advanceTimersByTimeAsync(25);
    expect(cHot.getDecision()).toMatchObject({
      ready: false,
      presentationMode: 'hidden',
      enrolled: false,
      experimentKey: null,
    });
    // r005 enter 确认后恢复展示 r005
    resolveR005Enter(new Response(JSON.stringify({ ok: true, cache: 'c-r005' }), { status: 200 }));
    await vi.advanceTimersByTimeAsync(20);
    expect(cHot.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      experimentKey: 'ipsteady_promo_ab_r005',
      runId: 'r005',
    });
    cHot.dispose();

    // 5) R3 P1-1：首次未加载时入队 share_modal_open，依次完成 r004 和 r005 两次配置落地后再释放 -> 绝不补绑到 r005
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const db5 = memory();
    const sess5 = memory();
    makeWin(db5, sess5);
    let activeCfg5 = cfgR004;
    const sent5: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(activeCfg5), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
          sent5.push({ name: b.name, data: b.data });
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-p1' }), { status: 200 }));
      }),
    );
    beginPendingEnrollment();
    trackEvent('share_modal_open', { page: 'home', tag: 'first_load_double_hop' });
    await loadRuntimeExperiments({ force: true }); // seq=1 (r004)
    activeCfg5 = cfgR005;
    await loadRuntimeExperiments({ force: true }); // seq=2 (r005)
    const ch5 = assignEntry('ipsteady_promo', db5)!;
    trackEvent('experiment_enter', {
      experiment: 'ipsteady_promo_ab_r005',
      arm: ch5.arm,
      viewport: 'desktop',
      scenario_group: 'clean',
      region_group: 'non_cn',
    });
    endPendingEnrollment();
    await vi.advanceTimersByTimeAsync(30);
    flushPendingTrackEvents();
    const dblHopEv = sent5.find((e) => e.data?.tag === 'first_load_double_hop');
    expect(dblHopEv).toBeDefined();
    expect(dblHopEv?.data?.experiment).toBeUndefined();
    expect(dblHopEv?.data?.arm).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it('r005 手机端高分样式 AB（mobile_clean_ab）：仅手机高分入组对照 compact vs card；电脑高分直通价格卡片基线、问题层直通响应式基线且均零入组', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
    const cfgR005 = buildR005ActivationConfig(buildDefaultRuntimeConfig(), { incrementVersion: false });
    const makeWindow = (db: Storage, sess: Storage, isDesktop: boolean) => {
      vi.stubGlobal('window', {
        location: { hostname: 'ipqc.cc', host: 'ipqc.cc', pathname: '/', search: '', href: 'https://ipqc.cc/' },
        localStorage: db,
        sessionStorage: sess,
        matchMedia: () => ({ matches: isDesktop, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        screen: { width: isDesktop ? 1440 : 390, height: isDesktop ? 900 : 844 },
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('document', { cookie: '', hidden: false, visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
      vi.stubGlobal('navigator', { sendBeacon: vi.fn(() => true), webdriver: false, language: 'zh-CN' });
    };

    const enterEvents: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/experiments' || url === '/api/experiments?v=2') {
          return Promise.resolve(new Response(JSON.stringify(cfgR005), { status: 200 }));
        }
        if (url === '/api/e' && typeof init?.body === 'string') {
          const b = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
          if (b.name === 'experiment_enter' && b.data) enterEvents.push(b.data);
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c-r005' }), { status: 200 }));
      }),
    );

    // 1) 电脑端高分：直通价格卡片基线，不入组、不写 localStorage、不发 experiment_enter
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const dbDesk = memory();
    makeWindow(dbDesk, memory(), true);
    const cDesk = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(cDesk.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'baseline',
      enrolled: false,
      experimentKey: null,
    });
    expect(cDesk.getDecision().params.style).toBe('card');
    expect(cDesk.getDecision().params.cleanAngle).toBe('price');
    expect(dbDesk.getItem(ENTRY_TRIAL_STORAGE_KEY)).toBeNull();
    expect(enterEvents).toHaveLength(0);
    cDesk.dispose();

    // 2) 手机端问题层：直通响应式基线，不入组、不发 experiment_enter
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    const dbMobIssue = memory();
    makeWindow(dbMobIssue, memory(), false);
    const cMobIssue = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'issue',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(cMobIssue.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'baseline',
      enrolled: false,
      experimentKey: null,
    });
    expect(cMobIssue.getDecision().params.style).toBe('responsive');
    expect(enterEvents).toHaveLength(0);
    cMobIssue.dispose();

    // 3) 手机端高分：进入 r005 AB（固定 variant -> style=card, cleanAngle=price）
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    vi.spyOn(Math, 'random').mockReturnValue(0.8);
    const dbMobClean = memory();
    makeWindow(dbMobClean, memory(), false);
    const cMobClean = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'clean_eligible',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(cMobClean.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      enrolled: true,
      arm: 'variant',
      experimentKey: 'ipsteady_promo_ab_r005',
      runId: 'r005',
    });
    expect(cMobClean.getDecision().params.style).toBe('card');
    expect(cMobClean.getDecision().params.cleanAngle).toBe('price');
    expect(enterEvents).toHaveLength(1);
    expect(enterEvents[0]).toMatchObject({
      experiment: 'ipsteady_promo_ab_r005',
      arm: 'variant',
      viewport: 'mobile',
      scenario_group: 'clean',
    });
    cMobClean.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('P1（home_mobile r002）：仅 <768px 手机入组、电脑端不入组，且 tool_action 与 boost_scan_done 自动附着实验字段', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  try {
    const base = buildDefaultRuntimeConfig();
    const cfg = buildP1ActivationConfig(base);
    const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/experiments' || url === '/api/experiments?v=2') {
        return Promise.resolve(
          new Response(JSON.stringify(cfg), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url === '/api/e' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
        sent.push(body);
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'p1-ok' }), { status: 200 }));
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
    vi.stubGlobal('fetch', fetchMock);

    const makeWin = (db: Storage, ss: Storage, isDesktop: boolean) => {
      vi.stubGlobal('window', {
        location: { hostname: 'ipqc.cc', pathname: '/', search: '', href: 'https://ipqc.cc/', host: 'ipqc.cc' },
        screen: { width: isDesktop ? 1440 : 390, height: 844 },
        matchMedia: () => ({
          matches: isDesktop,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
        localStorage: db,
        sessionStorage: ss,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: vi.fn(),
      });
    };

    // 1) 电脑端 (>=768px) 绝不入组
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    makeWin(memory(), memory(), true);
    const desk = createExperimentController('home_mobile', true);
    await vi.advanceTimersByTimeAsync(25);
    expect(desk.getDecision().enrolled).toBe(false);
    expect(sent).toHaveLength(0);
    desk.dispose();

    // 2) 手机端 (<768px) 正常入组到 variant -> mobileTopSlot='residential'，后续 tool_action 与 boost_scan_done 自动带实验臂
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    vi.spyOn(Math, 'random').mockReturnValue(0.8);
    makeWin(memory(), memory(), false);
    const mob = createExperimentController('home_mobile', true);
    await vi.advanceTimersByTimeAsync(25);
    expect(mob.getDecision()).toMatchObject({
      ready: true,
      enrolled: true,
      arm: 'variant',
      experimentKey: 'home_mobile_ab_r002',
      runId: 'r002',
    });
    expect(mob.getDecision().params.mobileTopSlot).toBe('residential');
    expect(mob.getDecision().params.showClaude).toBe(false);

    trackEvent('tool_action', { tool: 'residential-ip-check', action: 'header', from: 'home' });
    trackEvent('boost_scan_done', { origin: 'live', tier: 'good', bottleneck: 'none', measured_count: 5 });
    await vi.advanceTimersByTimeAsync(25);

    const navEv = sent.find((e) => e.name === 'tool_action');
    const boostEv = sent.find((e) => e.name === 'boost_scan_done');
    expect(navEv?.data).toMatchObject({
      tool: 'residential-ip-check',
      action: 'header',
      from: 'home',
      experiment: 'home_mobile_ab_r002',
      arm: 'variant',
    });
    expect(boostEv?.data).toMatchObject({
      origin: 'live',
      experiment: 'home_mobile_ab_r002',
      arm: 'variant',
    });
    mob.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('C1（ipsteady_promo r006 / ai_risk_ab）：仅 AI 专页 ai_risk 入组 50/50 且跨刷新保持同臂；首页、住宅页与 AI 高分 100% 走 v4_price 基线零入组', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_BASE_URL', 'https://ipqc.cc');
  try {
    const cfg = buildC1ActivationConfig(buildDefaultRuntimeConfig());
    const sent: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/experiments' || url === '/api/experiments?v=2') {
        return Promise.resolve(
          new Response(JSON.stringify(cfg), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url === '/api/e' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body) as { name: string; data?: Record<string, unknown> };
        sent.push(body);
        return Promise.resolve(new Response(JSON.stringify({ ok: true, cache: 'c1-ok' }), { status: 200 }));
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
    vi.stubGlobal('fetch', fetchMock);

    const makeWin = (db: Storage, ss: Storage, pathname: string, isDesktop: boolean) => {
      vi.stubGlobal('window', {
        location: {
          hostname: 'ipqc.cc',
          pathname,
          search: '',
          href: `https://ipqc.cc${pathname}`,
          host: 'ipqc.cc',
        },
        screen: { width: isDesktop ? 1440 : 390, height: 844 },
        matchMedia: () => ({
          matches: isDesktop,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
        localStorage: db,
        sessionStorage: ss,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: vi.fn(),
      });
    };

    // 1) 非目标页面与非 ai_risk 场景（首页 clean_price、住宅页 res_fail、AI 页 clean_price、AI 页 general_risk）全部直通 v4_price 基线，零写入、零入组
    for (const nonTarget of [
      { pathname: '/', promoPage: 'home' as const, scenarioId: 'clean_price' as const, group: 'clean_eligible' as const },
      { pathname: '/residential-ip-check', promoPage: 'residential_ip_check' as const, scenarioId: 'res_fail' as const, group: 'issue' as const },
      { pathname: '/claude', promoPage: 'claude' as const, scenarioId: 'clean_price' as const, group: 'clean_eligible' as const },
      { pathname: '/gemini', promoPage: 'gemini' as const, scenarioId: 'general_risk' as const, group: 'issue' as const },
    ]) {
      resetEntryTrialStateForTests();
      resetAnalyticsEventQueueForTests();
      resetRuntimeExperimentsLoaderForTests();
      const db = memory();
      makeWin(db, memory(), nonTarget.pathname, true);
      const ctrl = createExperimentController('ipsteady_promo', true, {
        eligibilityGroup: nonTarget.group,
        promoPage: nonTarget.promoPage,
        scenarioId: nonTarget.scenarioId,
        regionGroup: 'non_cn',
      });
      await vi.advanceTimersByTimeAsync(25);
      expect(ctrl.getDecision()).toMatchObject({
        ready: true,
        failed: false,
        presentationMode: 'baseline',
        enrolled: false,
        arm: 'off',
        experimentKey: null,
      });
      expect(ctrl.getDecision().params.style).toBe('responsive');
      expect(ctrl.getDecision().params.cleanAngle).toBe('price');
      expect(db.getItem(ENTRY_TRIAL_STORAGE_KEY)).toBeNull();
      expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(0);
      ctrl.dispose();
    }

    // 2) /claude 命中 ai_risk：进入 C1 AB（variant），发 experiment_enter(scenario_group=issue)，同浏览器跨 /chatgpt 维持 variant 且不重发 enter
    resetEntryTrialStateForTests();
    resetAnalyticsEventQueueForTests();
    resetRuntimeExperimentsLoaderForTests();
    vi.spyOn(Math, 'random').mockReturnValue(0.8);
    const sharedDb = memory();
    const sharedSs = memory();
    makeWin(sharedDb, sharedSs, '/claude', false);
    const claudeCtrl = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'issue',
      promoPage: 'claude',
      scenarioId: 'ai_risk',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(claudeCtrl.getDecision()).toMatchObject({
      ready: true,
      failed: false,
      presentationMode: 'experiment',
      enrolled: true,
      isVariant: true,
      arm: 'variant',
      experimentKey: 'ipsteady_promo_ab_r006',
      runId: 'r006',
    });
    expect(
      (claudeCtrl.getDecision().params.scenarioOverrides as Record<string, { cta?: string; compactCta?: string }>)
        ?.ai_risk,
    ).toEqual({
      cta: '查看 AI 线路选型表',
      compactCta: '看线路选型',
    });
    const enters = sent.filter((e) => e.name === 'experiment_enter');
    expect(enters).toHaveLength(1);
    expect(enters[0].data).toMatchObject({
      experiment: 'ipsteady_promo_ab_r006',
      arm: 'variant',
      viewport: 'mobile',
      scenario_group: 'issue',
      region_group: 'non_cn',
    });
    claudeCtrl.dispose();

    // 同浏览器切到 /chatgpt 且命中 ai_risk（即使随机数变 0.1），仍保持 variant 且不重复发 experiment_enter
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    makeWin(sharedDb, sharedSs, '/chatgpt', true);
    const chatgptCtrl = createExperimentController('ipsteady_promo', true, {
      eligibilityGroup: 'issue',
      promoPage: 'chatgpt',
      scenarioId: 'ai_risk',
      regionGroup: 'non_cn',
    });
    await vi.advanceTimersByTimeAsync(25);
    expect(chatgptCtrl.getDecision()).toMatchObject({
      ready: true,
      presentationMode: 'experiment',
      enrolled: true,
      arm: 'variant',
      experimentKey: 'ipsteady_promo_ab_r006',
    });
    expect(sent.filter((e) => e.name === 'experiment_enter')).toHaveLength(1);
    chatgptCtrl.dispose();
  } finally {
    vi.useRealTimers();
  }
});
