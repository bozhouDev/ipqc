import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectRequiredEventsForSpecs,
  DEFAULT_EXPERIMENT_SPECS,
  REQUIRED_EXPERIMENT_EVENTS,
  validatePreRegistration,
} from '../scripts/lib/ab/config.mjs';
import {
  acquireAtomicLock,
  buildHourlyBuckets,
  hashSessionScoped,
  loadOrCreateHmacKey,
  purgeExpiredCache,
  sanitizeCachedPropValue,
  sanitizeEventForCache,
  syncEventsWithStatefulCache,
} from '../scripts/lib/ab/cache.mjs';
import {
  binomUpperTailUpper,
  buildPromoHealthSnapshot,
  buildSanitizedPublicReport,
  computeWindows,
  DEFAULT_PROMO_BURST_CLICK_THRESHOLD,
  evaluateExperiment,
  nonInferiorityHarmPValue,
  normalizePivotRow,
  parseTypedValue,
  redactPromoHealthSnapshotForPublic,
  renderExperimentMarkdownReport,
  srmTest,
  twoProportionTest,
} from '../scripts/lib/ab/stats.mjs';
import {
  assertAllowedTarget,
  createUmamiClient,
  parseEnvFile,
  UmamiClientError,
} from '../scripts/lib/ab/umami-client.mjs';
import {
  computeContiguousWatermarkMs,
  floorToScheduledSlotUtc8,
  formatWindowKeyUtc8,
  listScheduledWindowsToRun,
  nextRevisionNumber,
  parseBudgetArg,
} from '../scripts/lib/ab/schedule-utils.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'ipqc-ab-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

type TestEvent = {
  eventId: string;
  sessionKey: string;
  eventName: string;
  urlPath: string;
  ts: number;
  props: Record<string, unknown>;
};

function makeEmptyEvents(): Record<string, TestEvent[]> {
  return {
    experiment_enter: [],
    scan_result: [],
    scan_error: [],
    ai_nav_click: [],
    home_task_click: [],
    tool_result: [],
    connectivity_pack_import: [],
    workbench_tab_switch: [],
    cli_cmd_copy: [],
    cli_linkage_result: [],
    exit_terminal_click: [],
    error_matcher_run: [],
    availability_details: [],
    panel_view: [],
  };
}

function makeConfirmatorySpec(baseId: 'home_mobile' | 'claude_desktop', overrides: Record<string, unknown> = {}) {
  const base = structuredClone(DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === baseId)!);
  const t0Iso = '2026-12-21T00:00:00+08:00';
  return {
    ...base,
    experimentKey: `${baseId}_ab_r002`,
    runId: 'r002',
    runType: 'confirmatory',
    cohortScope: '2026-12-r002',
    identityStatus: 'VALIDATED',
    aaGatePassed: true,
    variantRatio: 0.5,
    interimKillCalibrated: false,
    decisionEnabled: true,
    canShip: true,
    canStatisticalKill: false,
    t0Iso,
    earliestAssignmentAtIso: '2026-12-20T22:00:00+08:00',
    assignmentTtlHours: 672,
    cacheRetentionDays: 35,
    minDurationHours: 168,
    maxDurationHours: 336,
    targetSamplePerArm: 100,
    primary: {
      ...base.primary,
      minimumSamplePerArm: 100,
      minimumBusinessLift: 0.02,
    },
    guardrails: base.guardrails.map((g) => ({ ...g, minimumSamplePerArm: 100 })),
    ...overrides,
  };
}

/** 构造模拟 Umami v3.5.1 服务器，严格模拟 /api/websites/{id}/events?event=eq.<name>&eventType=2 与 pivot */
function createMockUmamiFetch(
  rawEvents: Array<{
    eventId: string;
    sessionId: string;
    eventName: string;
    eventType?: number;
    urlPath: string;
    createdAt: number;
    props: Record<string, unknown>;
  }>,
  opts: {
    pageSizeOverride?: number;
    injectCappedOnRangeMs?: number;
    injectCountMismatch?: { eventName: string; delta: number; persistAfterSubdivide?: boolean };
    injectDuplicateAcrossPages?: boolean;
    injectStatus?: number;
    retryAfterSec?: number;
    fail429Times?: number;
    inject2FA?: boolean;
  } = {},
) {
  let seen429 = 0;
  const calls: string[] = [];

  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push(url);
    const parsed = new URL(url);

    if (parsed.pathname === '/api/auth/login') {
      if (opts.inject2FA) {
        return new Response(JSON.stringify({ requiresTwoFactor: true, partialToken: 'pt' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (opts.injectStatus === 401 || opts.injectStatus === 403) {
        return new Response(JSON.stringify({ error: 'secret_should_never_leak' }), {
          status: opts.injectStatus,
        });
      }
      return new Response(JSON.stringify({ token: 'jwt-ok' }), { status: 200 });
    }

    if (opts.injectStatus === 401 || opts.injectStatus === 403) {
      return new Response(JSON.stringify({ error: 'denied' }), { status: opts.injectStatus });
    }
    if (opts.injectStatus === 429 && seen429 < (opts.fail429Times ?? 99)) {
      seen429 += 1;
      return new Response(JSON.stringify({ error: 'too many requests' }), {
        status: 429,
        headers: opts.retryAfterSec ? { 'retry-after': String(opts.retryAfterSec) } : {},
      });
    }

    const startAt = Number(parsed.searchParams.get('startAt'));
    const endAt = Number(parsed.searchParams.get('endAt'));
    const rangeMs = endAt - startAt + 1;

    // 模拟 /api/websites/{id}/events（SQL BETWEEN 两端包含，精确 event=eq.<name> 且 eventType=2）
    if (parsed.pathname.endsWith('/events')) {
      const eventParam = parsed.searchParams.get('event') ?? '';
      const eventTypeParam = Number(parsed.searchParams.get('eventType') ?? 0);
      const exactName = eventParam.startsWith('eq.') ? eventParam.slice(3) : eventParam;
      const matched = rawEvents.filter((ev) => {
        const evType = ev.eventType ?? 2;
        if (eventTypeParam && evType !== eventTypeParam) return false;
        if (ev.eventName !== exactName) return false;
        return ev.createdAt >= startAt && ev.createdAt <= endAt;
      });
      let count = matched.length;
      if (
        opts.injectCountMismatch &&
        opts.injectCountMismatch.eventName === exactName &&
        (opts.injectCountMismatch.persistAfterSubdivide || rangeMs > 30 * 60_000)
      ) {
        count = Math.max(0, count + opts.injectCountMismatch.delta);
      }
      const isCapped = opts.injectCappedOnRangeMs != null && rangeMs >= opts.injectCappedOnRangeMs;
      return new Response(
        JSON.stringify({ data: matched.slice(0, 1), count, page: 1, pageSize: 1, isCapped }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    // 模拟 /api/websites/{id}/event-data-pivot（INNER JOIN event_data，要求至少 1 个属性）
    if (parsed.pathname.endsWith('/event-data-pivot')) {
      const eventName = parsed.searchParams.get('eventName') ?? '';
      const page = Number(parsed.searchParams.get('page') ?? 1);
      const pageSize = opts.pageSizeOverride ?? Number(parsed.searchParams.get('pageSize') ?? 200);
      const matched = rawEvents
        .filter((ev) => {
          const evType = ev.eventType ?? 2;
          if (evType !== 2) return false;
          if (ev.eventName !== eventName) return false;
          if (Object.keys(ev.props).length === 0) return false; // 真实 INNER JOIN 丢弃无属性事件
          return ev.createdAt >= startAt && ev.createdAt <= endAt;
        })
        .sort((a, b) => b.createdAt - a.createdAt);

      const offset = (page - 1) * pageSize;
      let slice = matched.slice(offset, offset + pageSize);
      if (opts.injectDuplicateAcrossPages && page === 2 && matched.length > 0 && slice.length > 0) {
        slice = [matched[0], ...slice.slice(1)];
      }
      const isCapped = opts.injectCappedOnRangeMs != null && rangeMs >= opts.injectCappedOnRangeMs;
      const rows = slice.map((ev) => ({
        eventId: ev.eventId,
        sessionId: ev.sessionId,
        eventName: ev.eventName,
        urlPath: ev.urlPath,
        createdAt: new Date(ev.createdAt).toISOString(),
        propertyKeys: Object.keys(ev.props),
        propertyValues: Object.values(ev.props).map((v) => String(v)),
      }));
      return new Response(
        JSON.stringify({ data: rows, count: matched.length, page, pageSize, isCapped }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ error: 'not found', method: init?.method }), { status: 404 });
  };

  return { fetchFn, calls };
}

describe('IPQC AB 闭环反例验收测试（v5 方案指标、对账、统计与安全回归）', () => {
  it('#1 首页入组后仅展示 Claude 缓存时，实时主指标不命中且缓存次指标命中', () => {
    const spec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'home_mobile')!;
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(Date.parse('2026-12-20T18:55:00+08:00'), t0, 5);
    const events = makeEmptyEvents();

    events.experiment_enter.push({
      eventId: 'e1',
      sessionKey: 's1',
      eventName: 'experiment_enter',
      urlPath: '/',
      ts: t0 + 60_000,
      props: { experiment: 'home_mobile_ab', arm: 'variant' },
    });
    events.scan_result.push({
      eventId: 'e2',
      sessionKey: 's1',
      eventName: 'scan_result',
      urlPath: '/claude',
      ts: t0 + 120_000,
      props: {
        page: 'claude',
        mode: 'self',
        source: 'cache',
        result: 'display',
        experiment: 'home_mobile_ab',
        arm: 'variant',
      },
    });

    const res = evaluateExperiment(spec, events, windows);
    expect(res.primary.variant.hits).toBe(0);
    const cacheSec = res.secondary.find((m: { id: string }) => m.id === 'claude_cache_display_60m')!;
    expect(cacheSec.variant.hits).toBe(1);
  });

  it('#2 Claude 入组后在 /en/claude 或 /cli 回传，中文目标页主指标不命中', () => {
    const spec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'claude_desktop')!;
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(Date.parse('2026-12-20T18:55:00+08:00'), t0, 5);
    const events = makeEmptyEvents();

    events.experiment_enter.push({
      eventId: 'e1',
      sessionKey: 's1',
      eventName: 'experiment_enter',
      urlPath: '/claude',
      ts: t0 + 60_000,
      props: { experiment: 'claude_desktop_ab', arm: 'variant' },
    });
    events.cli_linkage_result.push(
      {
        eventId: 'e2',
        sessionKey: 's1',
        eventName: 'cli_linkage_result',
        urlPath: '/en/claude',
        ts: t0 + 120_000,
        props: { page: 'en_claude', lang: 'en', source: 'workbench', kind: 'simple' },
      },
      {
        eventId: 'e3',
        sessionKey: 's1',
        eventName: 'cli_linkage_result',
        urlPath: '/cli',
        ts: t0 + 180_000,
        props: { page: 'cli', same_egress: true },
      },
    );

    const res = evaluateExperiment(spec, events, windows);
    expect(res.primary.variant.hits).toBe(0);
  });

  it('#3 同一 session 重复触发 experiment_enter，不重复计数且不延长首次 60m 归因窗', () => {
    const spec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'home_mobile')!;
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(Date.parse('2026-12-20T18:55:00+08:00'), t0, 5);
    const events = makeEmptyEvents();

    // 首次入组 T0+5m；重复入组 T0+45m；完检在 T0+70m（超出首次 60m，但位于第二次 60m 内）
    events.experiment_enter.push(
      {
        eventId: 'e1',
        sessionKey: 's1',
        eventName: 'experiment_enter',
        urlPath: '/',
        ts: t0 + 5 * 60_000,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
      {
        eventId: 'e2',
        sessionKey: 's1',
        eventName: 'experiment_enter',
        urlPath: '/',
        ts: t0 + 45 * 60_000,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
    );
    events.scan_result.push({
      eventId: 'e3',
      sessionKey: 's1',
      eventName: 'scan_result',
      urlPath: '/claude',
      ts: t0 + 70 * 60_000,
      props: {
        page: 'claude',
        mode: 'self',
        source: 'live',
        result: 'complete',
        experiment: 'home_mobile_ab',
        arm: 'variant',
      },
    });

    const res = evaluateExperiment(spec, events, windows);
    expect(res.sample.cumulativeAll.variant).toBe(1);
    expect(res.gate0.identityDiagnostics.repeatEnterSessions).toBe(1);
    expect(res.primary.variant.hits).toBe(0);
  });

  it('#4 18:45 入组、19:10 完成：18:55 轮未成熟，21:55 轮新增成熟窗恰好计入一次', () => {
    const spec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'home_mobile')!;
    const t0 = Date.parse('2026-12-20T15:55:00+08:00');
    const events = makeEmptyEvents();

    events.experiment_enter.push({
      eventId: 'e1',
      sessionKey: 's-late',
      eventName: 'experiment_enter',
      urlPath: '/',
      ts: Date.parse('2026-12-20T18:45:00+08:00'),
      props: { experiment: 'home_mobile_ab', arm: 'variant' },
    });
    events.scan_result.push({
      eventId: 'e2',
      sessionKey: 's-late',
      eventName: 'scan_result',
      urlPath: '/claude',
      ts: Date.parse('2026-12-20T19:10:00+08:00'),
      props: {
        page: 'claude',
        mode: 'self',
        source: 'live',
        result: 'complete',
        experiment: 'home_mobile_ab',
        arm: 'variant',
      },
    });

    const w1855 = computeWindows(Date.parse('2026-12-20T18:55:00+08:00'), t0, 5);
    const r1855 = evaluateExperiment(spec, events, w1855);
    expect(r1855.sample.immatureTail.variant).toBe(1);
    expect(r1855.sample.cumulativeMatured.variant).toBe(0);
    expect(r1855.primaryNewlyMatured.variant.hits).toBe(0);

    const w2155 = computeWindows(Date.parse('2026-12-20T21:55:00+08:00'), t0, 5);
    const r2155 = evaluateExperiment(spec, events, w2155);
    expect(r2155.sample.newlyMatured.variant).toBe(1);
    expect(r2155.primaryNewlyMatured.variant.hits).toBe(1);
    expect(r2155.primary.variant.hits).toBe(1);

    // 下一轮 00:55 新增成熟窗 [20:50, 23:50) 不重复计入 18:45 入组
    const w0055 = computeWindows(Date.parse('2026-12-21T00:55:00+08:00'), t0, 5);
    const r0055 = evaluateExperiment(spec, events, w0055);
    expect(r0055.sample.newlyMatured.variant).toBe(0);
    expect(r0055.primary.variant.hits).toBe(1);
  });

  it('#5/#16/#26 整点边界、W±1ms 裁剪、非整点 T0=15:17 首桶封口、cohortScope 缓存隔离与增量==全量重算', async () => {
    const t0 = Date.parse('2026-12-20T15:17:00+08:00');
    const W1 = Date.parse('2026-12-20T18:50:00+08:00'); // 18:55 计划窗（扣 5m 缓冲）
    const W2 = Date.parse('2026-12-20T21:50:00+08:00'); // 21:55 计划窗

    const rawEvents = [
      {
        eventId: 'ev-1559',
        sessionId: 'u1',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: Date.parse('2026-12-20T15:59:59.999+08:00'),
        props: { experiment: 'home_mobile_ab', arm: 'control' },
      },
      {
        eventId: 'ev-1600',
        sessionId: 'u2',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: Date.parse('2026-12-20T16:00:00.000+08:00'),
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
      // #16: W1-1ms, W1, W1+1ms 边界测试
      {
        eventId: 'ev-w-minus1',
        sessionId: 'u3',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: W1 - 1,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
      {
        eventId: 'ev-w-exact',
        sessionId: 'u4',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: W1,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
      {
        eventId: 'ev-w-plus1',
        sessionId: 'u5',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: W1 + 1,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
      // 跨小时结果：18:45 入组 -> 19:10 完成
      {
        eventId: 'ev-1845',
        sessionId: 'u6',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: Date.parse('2026-12-20T18:45:00.000+08:00'),
        props: { experiment: 'home_mobile_ab', arm: 'control' },
      },
      {
        eventId: 'ev-1910',
        sessionId: 'u6',
        eventName: 'scan_result',
        urlPath: '/claude',
        createdAt: Date.parse('2026-12-20T19:10:00.000+08:00'),
        props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: 'home_mobile_ab', arm: 'control' },
      },
    ];

    const cacheDir = makeTempDir('ab-cache-inc-');
    const fullCacheDir = makeTempDir('ab-cache-full-');
    const hmacKey = 'test-hmac-key-32-bytes-0123456789';
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const mock1 = createMockUmamiFetch(rawEvents);
    const client1 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock1.fetchFn });

    // 第 1 轮在 18:55 跑，首桶 [15:17, 16:00) 已过 16:15 应被封口，18:00 桶应保持 open
    const r1 = await syncEventsWithStatefulCache({
      client: client1,
      websiteId,
      cohortScope: 'scope-A',
      eventNames: ['experiment_enter', 'scan_result'],
      t0Ms: t0,
      cutoffExclusiveMs: W1,
      cacheDir,
      hmacKey,
      nowMs: Date.parse('2026-12-20T18:55:00+08:00'),
    });
    expect(r1.dataIntegrityOk).toBe(true);
    const byName = (res: { eventsByName: unknown }, k: string) =>
      ((res.eventsByName as Record<string, TestEvent[]>)[k] ?? []);
    expect(byName(r1, 'experiment_enter').map((e) => e.eventId)).toContain('ev-w-minus1');
    expect(byName(r1, 'experiment_enter').map((e) => e.eventId)).not.toContain('ev-w-exact');
    expect(byName(r1, 'experiment_enter').map((e) => e.eventId)).not.toContain('ev-w-plus1');

    // 第 2 轮在 21:55 跑：15:17/16:00/17:00 首三桶命中 sealed 缓存不重拉，18:00 重拉封口并补齐 19/20/21
    const mock2 = createMockUmamiFetch(rawEvents);
    const client2 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock2.fetchFn });
    const r2 = await syncEventsWithStatefulCache({
      client: client2,
      websiteId,
      cohortScope: 'scope-A',
      eventNames: ['experiment_enter', 'scan_result'],
      t0Ms: t0,
      cutoffExclusiveMs: W2,
      cacheDir,
      hmacKey,
      nowMs: Date.parse('2026-12-20T21:55:00+08:00'),
    });
    expect(r2.dataIntegrityOk).toBe(true);
    // 15:17、16:00、17:00 共 3 小时 × 2 事件 = 6 个桶必须命中 sealed 缓存（证明非整点首桶已封口）
    expect(r2.stats.bucketsSealedFromCache).toBe(6);

    // 历史修订：此时 18:00 桶已完整封口，用原 W1 重算仍必须只纳入 W1-1ms，排除 W1 与 W1+1ms（#16）
    const mockHist = createMockUmamiFetch(rawEvents);
    const clientHist = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mockHist.fetchFn });
    const rHist = await syncEventsWithStatefulCache({
      client: clientHist,
      websiteId,
      cohortScope: 'scope-A',
      eventNames: ['experiment_enter', 'scan_result'],
      t0Ms: t0,
      cutoffExclusiveMs: W1,
      cacheDir,
      hmacKey,
      nowMs: Date.parse('2026-12-20T22:00:00+08:00'),
    });
    expect(byName(rHist, 'experiment_enter').map((e) => e.eventId)).toContain('ev-w-minus1');
    expect(byName(rHist, 'experiment_enter').map((e) => e.eventId)).not.toContain('ev-w-exact');
    expect(byName(rHist, 'experiment_enter').map((e) => e.eventId)).not.toContain('ev-w-plus1');

    // 从零全量重算到 W2，与增量缓存结果必须完全一致（#5）
    const mockFull = createMockUmamiFetch(rawEvents);
    const clientFull = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mockFull.fetchFn });
    const rFull = await syncEventsWithStatefulCache({
      client: clientFull,
      websiteId,
      cohortScope: 'scope-A',
      eventNames: ['experiment_enter', 'scan_result'],
      t0Ms: t0,
      cutoffExclusiveMs: W2,
      cacheDir: fullCacheDir,
      hmacKey,
      nowMs: Date.parse('2026-12-20T21:55:00+08:00'),
    });
    expect(byName(r2, 'experiment_enter').map((e) => e.eventId).sort()).toEqual(
      byName(rFull, 'experiment_enter').map((e) => e.eventId).sort(),
    );
    expect(byName(r2, 'scan_result').map((e) => e.eventId).sort()).toEqual(
      byName(rFull, 'scan_result').map((e) => e.eventId).sort(),
    );

    // 不同 cohortScope 缓存键隔离且 HMAC 不同（#26）
    expect(hashSessionScoped(hmacKey, websiteId, 'scope-A', 'u1')).not.toBe(
      hashSessionScoped(hmacKey, websiteId, 'scope-B', 'u1'),
    );
    const mockScopeB = createMockUmamiFetch(rawEvents);
    const clientScopeB = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mockScopeB.fetchFn });
    const rScopeB = await syncEventsWithStatefulCache({
      client: clientScopeB,
      websiteId,
      cohortScope: 'scope-B',
      eventNames: ['experiment_enter'],
      t0Ms: t0,
      cutoffExclusiveMs: W1,
      cacheDir,
      hmacKey,
      nowMs: Date.parse('2026-12-20T21:55:00+08:00'),
    });
    expect(rScopeB.stats.bucketsSealedFromCache).toBe(0);
    expect(byName(rScopeB, 'experiment_enter')[0].sessionKey).not.toBe(
      byName(r2, 'experiment_enter')[0].sessionKey,
    );
  });

  it('#6 每组 100 人、0.73% 基线、单组零回传，不触发功能失效或统计止损', () => {
    const spec = makeConfirmatorySpec('claude_desktop', { targetSamplePerArm: 400 });
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(t0 + 24 * 3_600_000, t0, 5);
    const events = makeEmptyEvents();

    for (let i = 0; i < 100; i += 1) {
      const ts = t0 + (i + 1) * 60_000;
      for (const arm of ['control', 'variant'] as const) {
        const sk = `${arm}-${i}`;
        events.experiment_enter.push({
          eventId: `en-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/claude',
          ts,
          props: { experiment: spec.experimentKey, arm },
        });
        events.scan_result.push({
          eventId: `sr-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/claude',
          ts: ts + 5_000,
          props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: spec.experimentKey, arm },
        });
        events.workbench_tab_switch.push({
          eventId: `wt-${sk}`,
          sessionKey: sk,
          eventName: 'workbench_tab_switch',
          urlPath: '/claude',
          ts: ts + 8_000,
          props: { page: 'claude', tab: 'paths', source: 'click', experiment: spec.experimentKey, arm },
        });
      }
    }
    // 仅对照组有 1 次回传，实验组 0 次（基线 0.73%，预期总命中 1.46 < 10）
    events.cli_linkage_result.push({
      eventId: 'lk-1',
      sessionKey: 'control-0',
      eventName: 'cli_linkage_result',
      urlPath: '/claude',
      ts: t0 + 120_000,
      props: { page: 'claude', source: 'workbench', kind: 'simple', experiment: spec.experimentKey, arm: 'control' },
    });

    const res = evaluateExperiment(spec, events, windows, { checkpointFraction: 0.25 });
    // 0.73% 基线下预期总命中 1.46 < 10：绝不报主指标异常归零（failReasons 必为空），也不触发统计止损；
    // 同时因 cli_linkage_result 附着分母每臂 < 30，按 P0-09 保持 GATE_PENDING，杜绝假绿。
    expect(res.gate0.failReasons).toEqual([]);
    expect(res.gate0.status).toBe('GATE_PENDING');
    expect(res.decisionState).toBe('GATE_PENDING');
    expect(res.canStatisticalKill).toBe(false);
  });

  it('#7/#8/#21/#22/#24/#25 互斥终局状态机、lower_is_better 保护项上限与 PROXY_ONLY 独立阻断', () => {
    const spec = makeConfirmatorySpec('home_mobile', {
      targetSamplePerArm: 100,
      minDurationHours: 168,
    });
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(t0 + 170 * 3_600_000, t0, 5);

    function buildEvents({
      cPrimary = 5,
      vPrimary = 5,
      cError = 1,
      vError = 1,
      cOutbound = 20,
      vOutbound = 20,
      n = 100,
    }) {
      const events = makeEmptyEvents();
      for (let i = 0; i < n; i += 1) {
        const ts = t0 + (i + 1) * 60_000;
        for (const arm of ['control', 'variant'] as const) {
          const sk = `${arm}-${i}`;
          events.experiment_enter.push({
            eventId: `en-${sk}`,
            sessionKey: sk,
            eventName: 'experiment_enter',
            urlPath: '/',
            ts,
            props: { experiment: spec.experimentKey, arm },
          });
          // 首页实时完检 95%
          if (i < Math.floor(n * 0.95)) {
            events.scan_result.push({
              eventId: `hsr-${sk}`,
              sessionKey: sk,
              eventName: 'scan_result',
              urlPath: '/',
              ts: ts + 3_000,
              props: { page: 'home', mode: 'self', source: 'live', result: 'complete', experiment: spec.experimentKey, arm },
            });
          }
          // 必须让核心事件附着分母 >= 30
          events.home_task_click.push({
            eventId: `htc-${sk}`,
            sessionKey: sk,
            eventName: 'home_task_click',
            urlPath: '/',
            ts: ts + 4_000,
            props: { tool: 'outbound', mode: 'self', experiment: spec.experimentKey, arm },
          });
          events.ai_nav_click.push({
            eventId: `anc-${sk}`,
            sessionKey: sk,
            eventName: 'ai_nav_click',
            urlPath: '/',
            ts: ts + 5_000,
            props: { from: 'home', to: 'claude', source: 'header', experiment: spec.experimentKey, arm },
          });
          // 按生产基线比例构造保护项（家宽 ~4%、场景包导入 ~4%，使用真实生产 1.0pp/1.5pp 容忍线验证）
          if (i < Math.floor(n * 0.04)) {
            events.tool_result.push({
              eventId: `res-${sk}`,
              sessionKey: sk,
              eventName: 'tool_result',
              urlPath: '/residential-ip-check',
              ts: ts + 6_000,
              props: { tool: 'residential-ip-check', mode: 'self', state: 'ready', experiment: spec.experimentKey, arm },
            });
            events.connectivity_pack_import.push({
              eventId: `cpi-${sk}`,
              sessionKey: sk,
              eventName: 'connectivity_pack_import',
              urlPath: '/',
              ts: ts + 7_000,
              props: { pack: 'ai', added: 3, experiment: spec.experimentKey, arm },
            });
          }
          const obTarget = arm === 'control' ? cOutbound : vOutbound;
          if (i < obTarget) {
            events.tool_result.push({
              eventId: `ob-${sk}`,
              sessionKey: sk,
              eventName: 'tool_result',
              urlPath: '/ip-outbound-test',
              ts: ts + 8_000,
              props: { tool: 'ip-outbound-test', state: 'finished', experiment: spec.experimentKey, arm },
            });
          }
          const pTarget = arm === 'control' ? cPrimary : vPrimary;
          if (i < pTarget) {
            events.scan_result.push({
              eventId: `cl-${sk}`,
              sessionKey: sk,
              eventName: 'scan_result',
              urlPath: '/claude',
              ts: ts + 10_000,
              props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: spec.experimentKey, arm },
            });
          }
          const eTarget = arm === 'control' ? cError : vError;
          if (i < eTarget) {
            events.scan_error.push({
              eventId: `err-${sk}`,
              sessionKey: sk,
              eventName: 'scan_error',
              urlPath: '/',
              ts: ts + 12_000,
              props: { page: 'home', mode: 'self', stage: 'ip_report', reason: 'timeout', experiment: spec.experimentKey, arm },
            });
          }
        }
      }
      return events;
    }

    // #7 & #22: 实验组报错率显著飙升（1% -> 25%），即使主指标无收益也必须优先结案 HARM，绝不能放量
    const harmEvents = buildEvents({ cPrimary: 10, vPrimary: 10, cError: 1, vError: 25, n: 120 });
    const harmRes = evaluateExperiment(spec, harmEvents, windows, { isFinalEndpoint: true });
    expect(
      harmRes.guardrails.find((g: { id: string; nonInferiorityStatus: string }) => g.id === 'home_scan_error')!
        .nonInferiorityStatus,
    ).toBe('HARM');
    expect(harmRes.decisionState).toBe('HARM');
    expect(harmRes.canShip).toBe(false);

    // #8: 使用真实生产非劣容忍线（1.0pp / 1.5pp，绝不放宽至 5pp！）与真实目标样本 n=7515，主指标无显著提升 -> NO_LIFT
    const prodMarginSpec = makeConfirmatorySpec('home_mobile', {
      targetSamplePerArm: 7515,
      minDurationHours: 168,
    });
    const noLiftEvents = buildEvents({
      cPrimary: 387,
      vPrimary: 392,
      cError: 110,
      vError: 112,
      cOutbound: 490,
      vOutbound: 488,
      n: 7515,
    });
    const noLiftRes = evaluateExperiment(prodMarginSpec, noLiftEvents, windows, { isFinalEndpoint: true });
    expect(noLiftRes.guardrails.every((g: { nonInferiorityStatus: string }) => g.nonInferiorityStatus === 'PASS')).toBe(
      true,
    );
    expect(noLiftRes.decisionState).toBe('NO_LIFT');

    // #21: 主指标显著提升，但某保护项（outbound）非劣未通过且未确认恶化 -> INCONCLUSIVE
    const inc21Events = buildEvents({ cPrimary: 5, vPrimary: 30, cError: 1, vError: 1, cOutbound: 20, vOutbound: 17, n: 120 });
    const inc21Res = evaluateExperiment(spec, inc21Events, windows, { isFinalEndpoint: true });
    expect(inc21Res.decisionState).toBe('INCONCLUSIVE');

    // #24: 主指标无显著提升，且某必要保护项证据不足（既未通过非劣也未确认恶化）-> INCONCLUSIVE（不得误落 NO_LIFT）
    const inc24Events = buildEvents({ cPrimary: 10, vPrimary: 11, cError: 1, vError: 1, cOutbound: 20, vOutbound: 17, n: 120 });
    const inc24Res = evaluateExperiment(spec, inc24Events, windows, { isFinalEndpoint: true });
    expect(inc24Res.decisionState).toBe('INCONCLUSIVE');

    // #25 (Part A): PROXY_ONLY 且 gate0=PASS -> PROXY_ONLY 独立阻断裁决（不改写 Gate 0 为 GATE_PENDING），终局落 INCONCLUSIVE
    const proxySpec = { ...prodMarginSpec, identityStatus: 'PROXY_ONLY' };
    const winEvents = buildEvents({
      cPrimary: 387,
      vPrimary: 560,
      cError: 110,
      vError: 110,
      cOutbound: 490,
      vOutbound: 490,
      n: 7515,
    });
    const proxyRes = evaluateExperiment(proxySpec, winEvents, windows, {
      isFinalEndpoint: true,
      manualReviewPassed: true,
      manualSlicesComplete: true,
    });
    expect(proxyRes.gate0.status).toBe('PASS');
    expect(proxyRes.canStatisticalKill).toBe(false);
    expect(proxyRes.decisionState).toBe('INCONCLUSIVE');

    // #25 (Part B): 核心事件 home_task_click 附着率分母为 29（< 30）-> GATE_PENDING，终局 INCONCLUSIVE
    const att29Events = buildEvents({
      cPrimary: 387,
      vPrimary: 560,
      cError: 110,
      vError: 110,
      cOutbound: 490,
      vOutbound: 490,
      n: 7515,
    });
    att29Events.home_task_click = att29Events.home_task_click.slice(0, 29).map((ev, idx) =>
      idx < 26 ? ev : { ...ev, props: { tool: 'outbound', mode: 'self' } },
    );
    const att29Res = evaluateExperiment(prodMarginSpec, att29Events, windows, { isFinalEndpoint: true });
    expect(att29Res.gate0.status).toBe('GATE_PENDING');
    expect(att29Res.gate0.attachmentByEvent.find((a) => a.eventName === 'home_task_click')!.status).toBe(
      'INSUFFICIENT_SAMPLE',
    );
    expect(att29Res.decisionState).toBe('INCONCLUSIVE');
  });

  it('#9/#14/#15 Pivot 精确对账（eq + eventType=2）、±1 差异检出、重复分页、isCapped 与 "false" 强类型解析', async () => {
    // "false" 必须解析为布尔 false，绝不当真
    expect(parseTypedValue('false')).toBe(false);
    expect(parseTypedValue('true')).toBe(true);
    expect(parseTypedValue('0')).toBe(0);
    const norm = normalizePivotRow({
      eventId: 'x1',
      sessionId: 's1',
      eventName: 'share_export',
      urlPath: '/',
      createdAt: '2026-12-20T16:00:00.000Z',
      propertyKeys: ['mask_ip', 'added'],
      propertyValues: ['false', '0'],
    });
    const normProps = norm.props as Record<string, unknown>;
    expect(normProps.mask_ip).toBe(false);
    expect(normProps.added).toBe(0);

    const start = Date.parse('2026-12-20T16:00:00+08:00');
    const end = Date.parse('2026-12-20T17:00:00+08:00');
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';

    // #14: share_export、boost_share_export 与含该字串的 PV 共存 -> 精确过滤仅计 share_export (eventType=2)
    const mixedEvents = [
      { eventId: 'a1', sessionId: 's1', eventName: 'share_export', eventType: 2, urlPath: '/', createdAt: start + 1000, props: { format: 'markdown_copy', mask_ip: true } },
      { eventId: 'a2', sessionId: 's2', eventName: 'boost_share_export', eventType: 2, urlPath: '/network-boost', createdAt: start + 2000, props: { format: 'png' } },
      { eventId: 'a3', sessionId: 's3', eventName: '', eventType: 1, urlPath: '/share_export', createdAt: start + 3000, props: {} },
    ];
    const mock14 = createMockUmamiFetch(mixedEvents);
    const client14 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock14.fetchFn });
    const res14 = await client14.fetchReconciledEventsRange('share_export', start, end);
    expect(res14.ok).toBe(true);
    expect(res14.reconciledCount).toBe(1);
    expect(mock14.calls.some((u) => u.includes('event=eq.share_export') && u.includes('eventType=2'))).toBe(true);

    // #15: 普通事件比 pivot 多 1 条（无属性事件被 INNER JOIN 丢弃）-> 拆窗重拉仍不一致 -> ok=false
    const zeroPropEvents = [
      { eventId: 'z1', sessionId: 's1', eventName: 'scan_result', urlPath: '/', createdAt: start + 1000, props: { result: 'complete' } },
      { eventId: 'z2', sessionId: 's2', eventName: 'scan_result', urlPath: '/', createdAt: start + 2000, props: {} },
    ];
    const mock15 = createMockUmamiFetch(zeroPropEvents);
    const client15 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock15.fetchFn, minSubdivideMs: 30 * 60_000 });
    const res15 = await client15.fetchReconciledEventsRange('scan_result', start, end);
    expect(res15.ok).toBe(false);

    // #15 (反向少 1 条)：即使拆窗仍少 1 条 -> ok=false
    const mock15Neg = createMockUmamiFetch(
      [{ eventId: 'n1', sessionId: 's1', eventName: 'scan_result', urlPath: '/', createdAt: start + 1000, props: { result: 'complete' } }],
      { injectCountMismatch: { eventName: 'scan_result', delta: -1, persistAfterSubdivide: true } },
    );
    const client15Neg = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock15Neg.fetchFn, minSubdivideMs: 30 * 60_000 });
    const res15Neg = await client15Neg.fetchReconciledEventsRange('scan_result', start, end);
    expect(res15Neg.ok).toBe(false);

    // #9: isCapped=true 在整小时触发二分拆窗后成功；重复分页也触发失败/拆窗
    const mockCap = createMockUmamiFetch(
      [
        { eventId: 'c1', sessionId: 's1', eventName: 'scan_result', urlPath: '/', createdAt: start + 1000, props: { result: 'complete' } },
        { eventId: 'c2', sessionId: 's2', eventName: 'scan_result', urlPath: '/', createdAt: start + 40 * 60_000, props: { result: 'complete' } },
      ],
      { injectCappedOnRangeMs: 45 * 60_000 },
    );
    const clientCap = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mockCap.fetchFn });
    const resCap = await clientCap.fetchReconciledEventsRange('scan_result', start, end);
    expect(resCap.ok).toBe(true);
    expect(resCap.subdivided).toBe(true);
    expect(resCap.reconciledCount).toBe(2);

    // 真实跨页重复测试：客户端传入 pageSize=2 与 mock 一致，3 条事件真实拉到第 2 页并触发 PIVOT_DUPLICATE_EVENT_ID_ACROSS_PAGES
    const mockDup = createMockUmamiFetch(
      [
        { eventId: 'd1', sessionId: 's1', eventName: 'scan_result', urlPath: '/', createdAt: start + 1000, props: { result: 'complete' } },
        { eventId: 'd2', sessionId: 's2', eventName: 'scan_result', urlPath: '/', createdAt: start + 2000, props: { result: 'complete' } },
        { eventId: 'd3', sessionId: 's3', eventName: 'scan_result', urlPath: '/', createdAt: start + 3000, props: { result: 'complete' } },
      ],
      { pageSizeOverride: 2, injectDuplicateAcrossPages: true },
    );
    const clientDup = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mockDup.fetchFn, minSubdivideMs: 60 * 60_000 });
    const resDup = await clientDup.fetchReconciledEventsRange('scan_result', start, end, 2);
    expect(resDup.ok).toBe(false);
    expect(resDup.reason).toBe('PIVOT_DUPLICATE_EVENT_ID_ACROSS_PAGES');
    expect(mockDup.calls.some((u) => u.includes('page=2'))).toBe(true);
  });

  it('#10 401/403/429(Retry-After 诚实延期)/2FA 安全降级且零凭证泄露', async () => {
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const start = Date.parse('2026-12-20T16:00:00+08:00');
    const end = start + 3_600_000;

    // 2FA 立刻停止
    const mock2fa = createMockUmamiFetch([], { inject2FA: true });
    const c2fa = createUmamiClient({ websiteId, username: 'u', password: 'secret-password-xyz', fetchFn: mock2fa.fetchFn });
    await expect(c2fa.authenticate()).rejects.toMatchObject({ code: 'AUTH_2FA_REQUIRED' });

    // 401 立刻停止不泄露凭证
    const mock401 = createMockUmamiFetch([], { injectStatus: 401 });
    const c401 = createUmamiClient({ websiteId, apiToken: 'super-secret-token', fetchFn: mock401.fetchFn });
    let err401: unknown = null;
    try {
      await c401.getExactEventCount('experiment_enter', start, end);
    } catch (e) {
      err401 = e;
    }
    expect(err401).toBeInstanceOf(UmamiClientError);
    expect((err401 as UmamiClientError).code).toBe('AUTH_DENIED');
    expect((err401 as UmamiClientError).message).not.toContain('super-secret-token');

    // 403 独立验证立刻停止（含 Pivot 行级探活，回应 P1-12 与 Section 6）
    const mock403 = createMockUmamiFetch([], { injectStatus: 403 });
    const c403 = createUmamiClient({ websiteId, apiToken: 'super-secret-token', fetchFn: mock403.fetchFn });
    await expect(c403.probePivotReadAccess('experiment_enter', start, end)).rejects.toMatchObject({
      code: 'AUTH_DENIED',
    });

    // 429 在限额内的 Retry-After 正确退避成功
    const sleeps: number[] = [];
    const mock429 = createMockUmamiFetch([], { injectStatus: 429, retryAfterSec: 1, fail429Times: 1 });
    const c429 = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      fetchFn: mock429.fetchFn,
      sleepFn: async (ms: number) => {
        sleeps.push(ms);
      },
    });
    const r429 = await c429.getExactEventCount('experiment_enter', start, end);
    expect(r429.ok).toBe(true);
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(1000);

    // P1-11：超长 Retry-After: 30 超过 10s 上限时绝不静默截断，诚实抛出 RATE_LIMITED
    const longSleeps: number[] = [];
    const mock429Long = createMockUmamiFetch([], { injectStatus: 429, retryAfterSec: 30, fail429Times: 1 });
    const c429Long = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      fetchFn: mock429Long.fetchFn,
      sleepFn: async (ms: number) => {
        longSleeps.push(ms);
      },
    });
    await expect(c429Long.getExactEventCount('experiment_enter', start, end)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(longSleeps.length).toBe(0);
  });

  it('#11 原子锁防重叠、过期/死进程锁自愈、修订号递增与漏跑窗口按序补算', () => {
    const dir = makeTempDir('ab-lock-');
    const lockPath = path.join(dir, 'run.lock');

    const lock1 = acquireAtomicLock(lockPath, { nowMs: 1_000_000 });
    expect(lock1.acquired).toBe(true);
    const lock2 = acquireAtomicLock(lockPath, { nowMs: 1_001_000 });
    expect(lock2.acquired).toBe(false);

    // 过期锁自愈（> 15 分钟）
    const lock3 = acquireAtomicLock(lockPath, { nowMs: 1_000_000 + 20 * 60_000 });
    expect(lock3.acquired).toBe(true);
    lock3.release?.();

    // 死 PID 锁自愈
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, startedAt: 2_000_000 }));
    const lock4 = acquireAtomicLock(lockPath, { nowMs: 2_001_000 });
    expect(lock4.acquired).toBe(true);
    lock4.release?.();

    // 漏跑补算与修订号
    const t0 = Date.parse('2026-12-20T15:55:00+08:00');
    const lastSlot = Date.parse('2026-12-20T18:55:00+08:00');
    const nowSlot = floorToScheduledSlotUtc8(Date.parse('2026-12-21T01:02:00+08:00'));
    expect(formatWindowKeyUtc8(nowSlot)).toBe('2026-12-21-0055');
    const slots = listScheduledWindowsToRun(lastSlot, nowSlot, t0);
    expect(slots.map(formatWindowKeyUtc8)).toEqual(['2026-12-20-2155', '2026-12-21-0055']);

    const reportsDir = path.join(dir, 'reports');
    fs.mkdirSync(reportsDir);
    expect(nextRevisionNumber(reportsDir, '2026-12-20-1855')).toBe(1);
    fs.writeFileSync(path.join(reportsDir, '2026-12-20-1855-r1.json'), '{}');
    expect(nextRevisionNumber(reportsDir, '2026-12-20-1855')).toBe(2);
  });

  it('#17 / P0-12：24h 自动全期迟到漂移核查检出漂移、持久化作废封口桶并在下轮强制重拉修复', async () => {
    const t0 = Date.parse('2026-12-20T16:00:00+08:00');
    const W = Date.parse('2026-12-20T17:00:00+08:00');
    const cacheDir = makeTempDir('ab-drift-');
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const hmacKey = 'a'.repeat(64);

    const initialEvents = [
      { eventId: 'e1', sessionId: 's1', eventName: 'experiment_enter', urlPath: '/', createdAt: t0 + 1000, props: { experiment: 'home_mobile_ab', arm: 'control' } },
    ];
    const mock1 = createMockUmamiFetch(initialEvents);
    const c1 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock1.fetchFn });
    const r1 = await syncEventsWithStatefulCache({
      client: c1,
      websiteId,
      cohortScope: 'scope-drift',
      eventNames: ['experiment_enter'],
      t0Ms: t0,
      cutoffExclusiveMs: W,
      cacheDir,
      hmacKey,
      nowMs: W + 20 * 60_000, // 封口 16:00 桶并记录漂移基线时间
    });
    expect(r1.dataIntegrityOk).toBe(true);

    // 25 小时后迟到记录出现；不传 forceFullDriftCheck，靠默认 24h 自动触发全期对账并持久化作废该事件封口桶
    const lateEvents = [
      ...initialEvents,
      { eventId: 'e-late', sessionId: 's2', eventName: 'experiment_enter', urlPath: '/', createdAt: t0 + 2000, props: { experiment: 'home_mobile_ab', arm: 'variant' } },
    ];
    const mock2 = createMockUmamiFetch(lateEvents);
    const c2 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock2.fetchFn });
    const r2 = await syncEventsWithStatefulCache({
      client: c2,
      websiteId,
      cohortScope: 'scope-drift',
      eventNames: ['experiment_enter'],
      t0Ms: t0,
      cutoffExclusiveMs: W,
      cacheDir,
      hmacKey,
      nowMs: W + 25 * 3_600_000,
    });
    expect(r2.driftCheckExecuted).toBe(true);
    expect(r2.driftAlerts.length).toBe(1);
    expect(r2.dataIntegrityOk).toBe(false);

    // 下轮正常执行（不传 forceFullDriftCheck）：自动重拉被作废桶并重新通过全期核对，最终恢复绿灯且包含迟到事件
    const mock3 = createMockUmamiFetch(lateEvents);
    const c3 = createUmamiClient({ websiteId, apiToken: 'tok', fetchFn: mock3.fetchFn });
    const r3 = await syncEventsWithStatefulCache({
      client: c3,
      websiteId,
      cohortScope: 'scope-drift',
      eventNames: ['experiment_enter'],
      t0Ms: t0,
      cutoffExclusiveMs: W,
      cacheDir,
      hmacKey,
      nowMs: W + 26 * 3_600_000,
    });
    expect(r3.stats.bucketsFetched).toBe(1);
    expect(r3.dataIntegrityOk).toBe(true);
    expect((r3.eventsByName as Record<string, TestEvent[]>).experiment_enter.length).toBe(2);
  });

  it('#19/#20 跨 runId 旧结果不入新批次分子；exploratory 在全部 Gate 0 与保护项全绿时依然永久锁死 EXPLORATORY_ONLY', () => {
    const spec = makeConfirmatorySpec('home_mobile');
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(t0 + 170 * 3_600_000, t0, 5);
    const events = makeEmptyEvents();

    events.experiment_enter.push({
      eventId: 'e1',
      sessionKey: 's1',
      eventName: 'experiment_enter',
      urlPath: '/',
      ts: t0 + 60_000,
      props: { experiment: 'home_mobile_ab_r002', arm: 'variant' },
    });
    events.scan_result.push({
      eventId: 'e2',
      sessionKey: 's1',
      eventName: 'scan_result',
      urlPath: '/claude',
      ts: t0 + 120_000,
      props: {
        page: 'claude',
        mode: 'self',
        source: 'live',
        result: 'complete',
        experiment: 'home_mobile_ab', // 旧批次
        arm: 'variant',
      },
    });
    const r19 = evaluateExperiment(spec, events, windows);
    expect(r19.primary.variant.hits).toBe(0);
    expect(r19.primary.rejectedBatchMismatch).toBe(1);

    // #20 单因子强反例（修复 Section 6 缺口 10）：
    // 令 decisionEnabled=true、VALIDATED、aaGatePassed=true、n=7515 达标、Gate 0 PASS、
    // 全部 5 项必要保护项均为 PASS、主指标大幅显著提升、人工复核全过，
    // 仅由 runType='exploratory' 单一条件阻断 -> 仍必须锁死 EXPLORATORY_ONLY！
    const expSpec = makeConfirmatorySpec('home_mobile', {
      runType: 'exploratory',
      decisionEnabled: true,
      targetSamplePerArm: 7515,
      minDurationHours: 168,
    });
    const expT0 = Date.parse(expSpec.t0Iso);
    const expWindows = computeWindows(expT0 + 200 * 3_600_000, expT0, 5);
    const expEvents = makeEmptyEvents();
    const n20 = 7515;
    for (let i = 0; i < n20; i += 1) {
      const ts = expT0 + ((i % 100) + 1) * 60_000;
      for (const arm of ['control', 'variant'] as const) {
        const sk = `exp20-${arm}-${i}`;
        expEvents.experiment_enter.push({
          eventId: `ee-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/',
          ts,
          props: { experiment: expSpec.experimentKey, arm },
        });
        expEvents.scan_result.push({
          eventId: `sr-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/',
          ts: ts + 2_000,
          props: { page: 'home', mode: 'self', source: 'live', result: 'complete', experiment: expSpec.experimentKey, arm },
        });
        expEvents.home_task_click.push({
          eventId: `htc-${sk}`,
          sessionKey: sk,
          eventName: 'home_task_click',
          urlPath: '/',
          ts: ts + 3_000,
          props: { tool: 'outbound', mode: 'self', experiment: expSpec.experimentKey, arm },
        });
        expEvents.ai_nav_click.push({
          eventId: `anc-${sk}`,
          sessionKey: sk,
          eventName: 'ai_nav_click',
          urlPath: '/',
          ts: ts + 4_000,
          props: { from: 'home', to: 'claude', source: 'header', experiment: expSpec.experimentKey, arm },
        });
        if (i < 490) {
          expEvents.tool_result.push({
            eventId: `ob-${sk}`,
            sessionKey: sk,
            eventName: 'tool_result',
            urlPath: '/ip-outbound-test',
            ts: ts + 5_000,
            props: { tool: 'ip-outbound-test', state: 'finished', experiment: expSpec.experimentKey, arm },
          });
        }
        if (i < 300) {
          expEvents.tool_result.push({
            eventId: `res-${sk}`,
            sessionKey: sk,
            eventName: 'tool_result',
            urlPath: '/residential-ip-check',
            ts: ts + 6_000,
            props: { tool: 'residential-ip-check', mode: 'self', state: 'ready', experiment: expSpec.experimentKey, arm },
          });
          expEvents.connectivity_pack_import.push({
            eventId: `cpi-${sk}`,
            sessionKey: sk,
            eventName: 'connectivity_pack_import',
            urlPath: '/',
            ts: ts + 7_000,
            props: { pack: 'ai', added: 2, experiment: expSpec.experimentKey, arm },
          });
        }
        if (i < 110) {
          expEvents.scan_error.push({
            eventId: `err-${sk}`,
            sessionKey: sk,
            eventName: 'scan_error',
            urlPath: '/',
            ts: ts + 8_000,
            props: { page: 'home', mode: 'self', stage: 'ip_report', reason: 'timeout', experiment: expSpec.experimentKey, arm },
          });
        }
        if ((arm === 'control' && i < 387) || (arm === 'variant' && i < 700)) {
          expEvents.scan_result.push({
            eventId: `es-${sk}`,
            sessionKey: sk,
            eventName: 'scan_result',
            urlPath: '/claude',
            ts: ts + 9_000,
            props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: expSpec.experimentKey, arm },
          });
        }
      }
    }
    const r20 = evaluateExperiment(expSpec, expEvents, expWindows, {
      isFinalEndpoint: true,
      manualReviewPassed: true,
      manualSlicesComplete: true,
    });
    // 确认其余全部统计门禁与 5 项必要保护项均已真实通过，唯独 runType='exploratory' 阻断放量
    expect(r20.gate0.status).toBe('PASS');
    expect(r20.guardrails.every((g: { nonInferiorityStatus: string }) => g.nonInferiorityStatus === 'PASS')).toBe(
      true,
    );
    expect(r20.primary.ci95[0]).toBeGreaterThan(0);
    expect(r20.decisionState).toBe('EXPLORATORY_ONLY');
    expect(r20.canShip).toBe(false);
    expect(r20.canStatisticalKill).toBe(false);
    // 对照验证：把同一份数据仅把 runType 改为 confirmatory 后确实会进入 READY_TO_SHIP
    const r20Conf = evaluateExperiment({ ...expSpec, runType: 'confirmatory' }, expEvents, expWindows, {
      isFinalEndpoint: true,
      manualReviewPassed: true,
      manualSlicesComplete: true,
    });
    expect(r20Conf.decisionState).toBe('READY_TO_SHIP');
  });

  it('#23 / 第五节预算：全量 20 事件 24 小时在单轮 150 预算下多轮断点续拉完整补齐；2 入口实验拉 14 事件，含推广实验共拉 18 事件', async () => {
    expect(REQUIRED_EXPERIMENT_EVENTS.length).toBe(20);
    expect(collectRequiredEventsForSpecs(DEFAULT_EXPERIMENT_SPECS.slice(0, 2)).length).toBe(14);
    expect(collectRequiredEventsForSpecs(DEFAULT_EXPERIMENT_SPECS).length).toBe(18);

    const t0 = Date.parse('2026-12-19T00:00:00+08:00');
    const W = t0 + 24 * 3_600_000;
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const cacheDir = makeTempDir('ab-backfill-16-');
    const hmacKey = 'b'.repeat(64);
    const eventNames = [...REQUIRED_EXPERIMENT_EVENTS];

    // 16 事件 × 24 小时 = 384 桶 × 2 请求 = 768 请求 -> 在 150 预算下至少需 6 轮断点续拉
    const rawEvents = [];
    let idx = 1;
    for (let h = 0; h < 24; h += 1) {
      for (const name of eventNames) {
        rawEvents.push({
          eventId: `bf-${idx++}`,
          sessionId: `s-${h}`,
          eventName: name,
          urlPath: '/',
          createdAt: t0 + h * 3_600_000 + 10_000,
          props: { experiment: 'home_mobile_ab', arm: h % 2 === 0 ? 'control' : 'variant' },
        });
      }
    }

    let rounds = 0;
    let finalRes: Awaited<ReturnType<typeof syncEventsWithStatefulCache>> | null = null;
    while (rounds < 10) {
      rounds += 1;
      const mock = createMockUmamiFetch(rawEvents);
      const client = createUmamiClient({ websiteId, apiToken: 'tok', requestBudget: 150, fetchFn: mock.fetchFn });
      finalRes = await syncEventsWithStatefulCache({
        client,
        websiteId,
        cohortScope: 'bf-scope-16',
        eventNames,
        t0Ms: t0,
        cutoffExclusiveMs: W,
        cacheDir,
        hmacKey,
        nowMs: W + 30 * 60_000,
        skipDriftCheck: true,
      });
      if (!finalRes.backfillPending) break;
    }

    expect(rounds).toBeGreaterThanOrEqual(6);
    expect(finalRes!.backfillPending).toBe(false);
    expect(finalRes!.dataIntegrityOk).toBe(true);
    const bfEvents = finalRes!.eventsByName as Record<string, TestEvent[]>;
    for (const name of eventNames) {
      expect(bfEvents[name].length).toBe(24);
    }
  });

  it('#27 预注册硬校验：最早分组早于 T0 30h 导致剩余不足 649h，或缓存保留期不足，直接拒绝启动', () => {
    const t0Iso = '2026-12-22T00:00:00+08:00';
    // T0 前 30h 已分组 -> 672 - 30 = 642h < 648 + 1 = 649h -> 必须拒绝
    const badTtl = makeConfirmatorySpec('home_mobile', {
      t0Iso,
      earliestAssignmentAtIso: '2026-12-20T18:00:00+08:00',
      assignmentTtlHours: 672,
      maxDurationHours: 648,
      cacheRetentionDays: 35,
    });
    const resBadTtl = validatePreRegistration(badTtl);
    expect(resBadTtl.valid).toBe(false);
    expect(resBadTtl.errors.some((e) => e.includes('分组有效期不足'))).toBe(true);

    // 缓存保留期不足（14 天 = 336h，小于 336 + 24 = 360h）-> 必须拒绝
    const badCache = makeConfirmatorySpec('home_mobile', {
      t0Iso,
      earliestAssignmentAtIso: '2026-12-21T20:00:00+08:00',
      assignmentTtlHours: 672,
      maxDurationHours: 336,
      cacheRetentionDays: 14,
    });
    const resBadCache = validatePreRegistration(badCache);
    expect(resBadCache.valid).toBe(false);
    expect(resBadCache.errors.some((e) => e.includes('缓存保留期不足'))).toBe(true);

    // 缺少 earliestAssignmentAtIso（禁止用 T0 回填）-> 必须拒绝
    const missingEarliest = makeConfirmatorySpec('home_mobile', {
      earliestAssignmentAtIso: '',
    });
    expect(validatePreRegistration(missingEarliest).valid).toBe(false);

    // 合法预注册通过
    const okSpec = makeConfirmatorySpec('home_mobile');
    expect(validatePreRegistration(okSpec).valid).toBe(true);

    // 附加核对：SRM < 20 返回 INSUFFICIENT_SAMPLE 而非 PASS，小时桶非整点首桶正确
    expect(srmTest(8, 9).status).toBe('INSUFFICIENT_SAMPLE');
    const b = buildHourlyBuckets(Date.parse('2026-12-20T15:17:00+08:00'), Date.parse('2026-12-20T17:10:00+08:00'));
    expect(b.length).toBe(3);
    expect(b[0].effectiveStartMs).toBe(Date.parse('2026-12-20T15:17:00+08:00'));
    expect(b[0].coversFullEffectiveRange).toBe(true);
    expect(b[2].coversFullEffectiveRange).toBe(false);
    expect(twoProportionTest(10, 100, 20, 100).diff).toBeCloseTo(0.1, 6);
  });

  it('P0-09 回归：30/0 分臂附着分母不得假通过 Gate 0，60 条旧批次 cli_linkage_result 必须检出污染并判 GATE_FAIL', () => {
    const spec = makeConfirmatorySpec('claude_desktop');
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(t0 + 180 * 3_600_000, t0, 5);
    const events = makeEmptyEvents();

    // 对照/实验各 30 人，正常发 scan_result；但 workbench_tab_switch 仅对照组 30 条、实验组 0 条；
    // 且 60 条 cli_linkage_result 全部携带旧批次 claude_desktop_ab
    for (let i = 0; i < 30; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `p09-${arm}-${i}`;
        const ts = t0 + (i + 1) * 60_000;
        events.experiment_enter.push({
          eventId: `ee-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/claude',
          ts,
          props: { experiment: spec.experimentKey, arm },
        });
        events.scan_result.push({
          eventId: `sr-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/claude',
          ts: ts + 2_000,
          props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: spec.experimentKey, arm },
        });
        if (arm === 'control') {
          events.workbench_tab_switch.push({
            eventId: `wt-${sk}`,
            sessionKey: sk,
            eventName: 'workbench_tab_switch',
            urlPath: '/claude',
            ts: ts + 3_000,
            props: { page: 'claude', tab: 'paths', source: 'click', experiment: spec.experimentKey, arm },
          });
        }
        events.cli_linkage_result.push({
          eventId: `cli-${sk}`,
          sessionKey: sk,
          eventName: 'cli_linkage_result',
          urlPath: '/claude',
          ts: ts + 4_000,
          props: { page: 'claude', source: 'workbench', kind: 'deep', experiment: 'claude_desktop_ab', arm },
        });
      }
    }

    const res = evaluateExperiment(spec, events, windows);
    const tabAtt = res.gate0.attachmentByEvent.find((a) => a.eventName === 'workbench_tab_switch')!;
    expect(tabAtt.control.eligible).toBe(30);
    expect(tabAtt.variant.eligible).toBe(0);
    expect(tabAtt.status).toBe('INSUFFICIENT_SAMPLE');
    expect(res.gate0.batchContamination.legacyBatchResultCount).toBe(60);
    expect(res.gate0.status).toBe('GATE_FAIL');

    // 验证 sanitizeEventForCache 在白名单丢弃非白名单字段前保留 rawOwnKeyCount，防误判 <=10 资格
    const sanitized = sanitizeEventForCache(
      {
        eventId: 'k1',
        sessionKey: 'raw-sess',
        eventName: 'scan_result',
        urlPath: '/claude?ip=1.2.3.4',
        ts: t0 + 1000,
        props: {
          page: 'claude',
          extra1: 'x',
          extra2: 'x',
          extra3: 'x',
          extra4: 'x',
          extra5: 'x',
          extra6: 'x',
          extra7: 'x',
          extra8: 'x',
          extra9: 'x',
          extra10: 'x',
          experiment: spec.experimentKey,
          arm: 'control',
        },
      },
      'a'.repeat(64),
      'caf6bfa6-55ae-4fb9-b425-40d06dad12b7',
      'scope-1',
    );
    expect(sanitized.rawOwnKeyCount).toBe(11);
    expect(sanitized.urlPath).toBe('/claude');
  });

  it('P0-10 回归：experimentKey 与 id/runId 错配直接拒绝；INVALID 状态绝不返回 canStatisticalKill=true', () => {
    const mismatchSpec = makeConfirmatorySpec('claude_desktop', {
      runId: 'r002',
      experimentKey: 'claude_desktop_aa_r003',
    });
    expect(validatePreRegistration(mismatchSpec).valid).toBe(false);

    const noAaSpec = makeConfirmatorySpec('claude_desktop', { aaGatePassed: false });
    expect(validatePreRegistration(noAaSpec).valid).toBe(false);

    const shortTtlSpec = makeConfirmatorySpec('home_mobile', {
      assignmentTtlHours: 1,
      interimKillCalibrated: true,
    });
    const t0 = Date.parse(shortTtlSpec.t0Iso);
    const windows = computeWindows(t0 + 200 * 3_600_000, t0, 5);
    const res = evaluateExperiment(shortTtlSpec, makeEmptyEvents(), windows);
    expect(res.decisionState).toBe('INVALID');
    expect(res.canStatisticalKill).toBe(false);
  });

  it('P0-11 回归：稀有事件非劣恶化检验严格检验非零界值 H0: Δ <= margin（0/1000 vs 16/1000 @ 1.0pp 不得报 1.4e-5）', () => {
    const pBorderline = nonInferiorityHarmPValue(0, 1000, 16, 1000, {
      direction: 'lower_is_better',
      margin: 0.01,
    });
    expect(pBorderline).toBeGreaterThan(0.04);

    // 真正极端恶化（0/1000 vs 35/1000，超过 1.0pp 容忍线 2.5pp）保守上界仍 < 1e-5，灵敏检出
    const pExtreme = nonInferiorityHarmPValue(0, 1000, 35, 1000, {
      direction: 'lower_is_better',
      margin: 0.01,
    });
    expect(pExtreme).toBeLessThan(1e-5);

    // higher_is_better 对称性校验：对照 1000/1000 vs 实验 984/1000 @ 1.0pp 容忍跌幅
    const pSym = nonInferiorityHarmPValue(1000, 1000, 984, 1000, {
      direction: 'higher_is_better',
      margin: 0.01,
    });
    expect(pSym).toBeCloseTo(pBorderline, 6);
  });

  it('P0-12 回归：普通计数为 0 但 Pivot 返回 {} 异常空对象时必须判对账失败，不得误当 0 事件通过', async () => {
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const start = Date.parse('2026-12-20T16:00:00+08:00');
    const end = start + 3_600_000;

    const brokenFetch = async (url: string) => {
      if (url.includes('/events?')) {
        return new Response(JSON.stringify({ data: [], count: 0, page: 1, pageSize: 1 }), { status: 200 });
      }
      // 模拟 Pivot 接口异常返回空对象 {}
      return new Response(JSON.stringify({}), { status: 200 });
    };
    const client = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      fetchFn: brokenFetch,
      minSubdivideMs: 60 * 60_000,
    });
    const res = await client.fetchReconciledEventsRange('experiment_enter', start, end);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('INVALID_PIVOT_RESPONSE');
  });

  it('P0-13 / P1-07 / P1-09 / P1-10 回归：站点白名单、0600 凭证校验、事件时间过期清理、<5 小样本抑制、quick_task 指标与已完成窗口防重复修订', () => {
    // 1) P0-13 站点与 origin 白名单
    expect(() =>
      assertAllowedTarget('https://stats.bozhouai.com:8443', 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7'),
    ).toThrow(/DISALLOWED_UMAMI_ORIGIN/);
    expect(() =>
      assertAllowedTarget('https://stats.bozhouai.com', '00000000-0000-0000-0000-000000000000'),
    ).toThrow(/DISALLOWED_WEBSITE_ID/);

    // 2) P0-13 0600 权限校验
    if (process.platform !== 'win32') {
      const dir = makeTempDir('ab-perm-');
      const envFile = path.join(dir, 'umami.env');
      fs.writeFileSync(envFile, 'UMAMI_API_TOKEN=abc\n', { mode: 0o644 });
      fs.chmodSync(envFile, 0o644);
      expect(() => parseEnvFile(envFile)).toThrow(/必须严格为 0600/);
      fs.chmodSync(envFile, 0o600);
      expect((parseEnvFile(envFile) as Record<string, string>).UMAMI_API_TOKEN).toBe('abc');
    }

    // 3) P0-13 按实际事件时间 fullBucketEndMs 清理过期桶（即便文件 mtime 是刚刚写入的）
    const cacheDir = makeTempDir('ab-expire-');
    const oldBucketDir = path.join(cacheDir, 'buckets', 's1', 'experiment_enter');
    fs.mkdirSync(oldBucketDir, { recursive: true });
    const nowMs = Date.parse('2026-12-20T18:00:00Z');
    const oldEnd = nowMs - 40 * 24 * 3_600_000;
    const oldFile = path.join(oldBucketDir, `${oldEnd - 3_600_000}-${oldEnd}-deadbeef.json`);
    fs.writeFileSync(oldFile, JSON.stringify({ fullBucketEndMs: oldEnd, events: [] }));
    expect(purgeExpiredCache(cacheDir, 35, nowMs)).toBe(1);
    expect(fs.existsSync(oldFile)).toBe(false);

    // 4) P0-13 <5 小样本抑制（同时隐藏比例、差值和区间，Markdown 中不出现 1/102 等精确小样本）
    const spec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'claude_desktop')!;
    const t0 = Date.parse(spec.t0Iso);
    const windows = computeWindows(t0 + 4 * 3_600_000, t0, 5);
    const events = makeEmptyEvents();
    for (let i = 0; i < 102; i += 1) {
      events.experiment_enter.push({
        eventId: `sc-c-${i}`,
        sessionKey: `sc-c-${i}`,
        eventName: 'experiment_enter',
        urlPath: '/claude',
        ts: t0 + i * 1000,
        props: { experiment: 'claude_desktop_ab', arm: 'control' },
      });
      events.experiment_enter.push({
        eventId: `sc-v-${i}`,
        sessionKey: `sc-v-${i}`,
        eventName: 'experiment_enter',
        urlPath: '/claude',
        ts: t0 + i * 1000,
        props: { experiment: 'claude_desktop_ab', arm: 'variant' },
      });
    }
    // 仅 1 个对照组用户点击 quick_task（1/102）-> 必须命中 <5 抑制；且 quick_task 与 rough 口径分离（P1-07）
    events.exit_terminal_click.push({
      eventId: 'qt-1',
      sessionKey: 'sc-c-0',
      eventName: 'exit_terminal_click',
      urlPath: '/claude',
      ts: t0 + 5000,
      props: { page: 'claude', source: 'quick_task', experiment: 'claude_desktop_ab', arm: 'control' },
    });
    const rawEval = evaluateExperiment(spec, events, windows);
    expect(
      rawEval.fastSignals.find((m: { id: string }) => m.id === 'exit_terminal_click_quick_task')!.control.hits,
    ).toBe(1);
    const rawReport = {
      schemaVersion: 'ab-v5.0',
      demo: false,
      runStatus: 'OK',
      scheduledWindowKey: '2026-12-20-2155',
      revision: 1,
      scheduledRunMs: t0 + 4 * 3_600_000,
      actualRunMs: t0 + 4 * 3_600_000,
      windows,
      siteStats: { visits: 200, visitors: 150, pageviews: 300 },
      fetchStats: { requestsUsed: 10, requestBudget: 150 },
      experiments: [rawEval],
    };
    const sanitized = buildSanitizedPublicReport(rawReport);
    const pubQuick = sanitized.experiments[0].fastSignals.find(
      (m: { id: string }) => m.id === 'exit_terminal_click_quick_task',
    )!;
    expect(pubQuick.suppressed).toBe(true);
    expect(pubQuick.control.hits).toBe('<5');
    expect(pubQuick.diff).toBeNull();
    expect(pubQuick.ci95).toBeNull();
    const md = renderExperimentMarkdownReport(rawReport);
    expect(md).not.toContain('1/102');
    expect(md).toContain('<5');

    // 5) P1-09 已完成窗口不再重复生成修订，只有 allowRevise=true 才修订
    const doneSlot = Date.parse('2026-12-20T21:55:00+08:00');
    expect(listScheduledWindowsToRun(doneSlot, doneSlot, t0)).toEqual([]);
    expect(listScheduledWindowsToRun(doneSlot, doneSlot, t0, { allowRevise: true })).toEqual([doneSlot]);

    // 6) P1-10 原子锁释放前校验 token 所有权（过期旧锁释放时不会误删已被新持锁者接管的锁）
    const lockDir = makeTempDir('ab-lock-own-');
    const lockPath = path.join(lockDir, 'run.lock');
    const oldLock = acquireAtomicLock(lockPath, { nowMs: 1_000_000 });
    expect(oldLock.acquired).toBe(true);
    const newLock = acquireAtomicLock(lockPath, { nowMs: 1_000_000 + 20 * 60_000 });
    expect(newLock.acquired).toBe(true);
    oldLock.release?.(); // 旧持有者释放不得删掉 newLock 的锁文件！
    expect(fs.existsSync(lockPath)).toBe(true);
    newLock.release?.();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('P0-R2-05：旧注册表即使删掉 attachmentChecks 且缺少 cli_linkage_result，Gate 0 仍强制纳入 3 项附着检查判 PENDING', () => {
    const legacyClaudeSpec = structuredClone(DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'claude_desktop')!);
    delete (legacyClaudeSpec as Record<string, unknown>).attachmentChecks;
    legacyClaudeSpec.expectedCoreEvents = ['scan_result', 'workbench_tab_switch'];
    const t0Legacy = Date.parse(legacyClaudeSpec.t0Iso);
    const winLegacy = computeWindows(t0Legacy + 20 * 3_600_000, t0Legacy, 5);
    const legacyEvents = makeEmptyEvents();
    for (let i = 0; i < 30; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `leg-${arm}-${i}`;
        const ts = t0Legacy + (i + 1) * 60_000;
        legacyEvents.experiment_enter.push({
          eventId: `le-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/claude',
          ts,
          props: { experiment: 'claude_desktop_ab', arm },
        });
        legacyEvents.scan_result.push({
          eventId: `ls-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/claude',
          ts: ts + 1000,
          props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: 'claude_desktop_ab', arm },
        });
        legacyEvents.workbench_tab_switch.push({
          eventId: `lw-${sk}`,
          sessionKey: sk,
          eventName: 'workbench_tab_switch',
          urlPath: '/claude',
          ts: ts + 2000,
          props: { page: 'claude', tab: 'paths', source: 'click', experiment: 'claude_desktop_ab', arm },
        });
      }
    }
    const rLeg = evaluateExperiment(legacyClaudeSpec, legacyEvents, winLegacy);
    expect(rLeg.gate0.attachmentByEvent.length).toBe(3);
    expect(rLeg.gate0.status).toBe('GATE_PENDING');
  });

  it('P0-R2-06：确认期 200 条必要保护项漏附着（含 2 键与 11 自有键及真实 sanitizeEventForCache 清洗后）一律判 GATE_FAIL；runtimeConfig 缺实验或 TTL 29d vs 28d 均阻断', () => {
    const confHome = makeConfirmatorySpec('home_mobile');
    const t0H = Date.parse(confHome.t0Iso);
    const winH = computeWindows(t0H + 200 * 3_600_000, t0H, 5);

    const buildBaseHomeEvents = () => {
      const ev = makeEmptyEvents();
      for (let i = 0; i < 100; i += 1) {
        for (const arm of ['control', 'variant'] as const) {
          const sk = `m-${arm}-${i}`;
          const ts = t0H + (i + 1) * 60_000;
          ev.experiment_enter.push({
            eventId: `me-${sk}`,
            sessionKey: sk,
            eventName: 'experiment_enter',
            urlPath: '/',
            ts,
            props: { experiment: confHome.experimentKey, arm },
          });
          ev.scan_result.push({
            eventId: `ms-${sk}`,
            sessionKey: sk,
            eventName: 'scan_result',
            urlPath: '/',
            ts: ts + 1000,
            props: { page: 'home', mode: 'self', source: 'live', result: 'complete', experiment: confHome.experimentKey, arm },
          });
          ev.home_task_click.push({
            eventId: `mh-${sk}`,
            sessionKey: sk,
            eventName: 'home_task_click',
            urlPath: '/',
            ts: ts + 2000,
            props: { tool: 'outbound', mode: 'self', experiment: confHome.experimentKey, arm },
          });
          ev.ai_nav_click.push({
            eventId: `ma-${sk}`,
            sessionKey: sk,
            eventName: 'ai_nav_click',
            urlPath: '/',
            ts: ts + 3000,
            props: { from: 'home', to: 'claude', source: 'header', experiment: confHome.experimentKey, arm },
          });
          if (i < 6) {
            ev.scan_result.push({
              eventId: `mcl-${sk}`,
              sessionKey: sk,
              eventName: 'scan_result',
              urlPath: '/claude',
              ts: ts + 5000,
              props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: confHome.experimentKey, arm },
            });
          }
        }
      }
      return ev;
    };

    // 1) 2 个自有字段的 200 条漏附着 -> GATE_FAIL
    const ev2Keys = buildBaseHomeEvents();
    for (let i = 0; i < 100; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `m-${arm}-${i}`;
        ev2Keys.tool_result.push({
          eventId: `mt2-${sk}`,
          sessionKey: sk,
          eventName: 'tool_result',
          urlPath: '/ip-outbound-test',
          ts: t0H + (i + 1) * 60_000 + 4000,
          props: { tool: 'ip-outbound-test', state: 'finished' },
        });
      }
    }
    const rMissing2 = evaluateExperiment(confHome, ev2Keys, winH);
    expect(rMissing2.gate0.batchContamination.decisionMetricMissingCount).toBe(200);
    expect(rMissing2.gate0.status).toBe('GATE_FAIL');

    // 2) R3 核心反例：11 个自有字段的 200 条漏附着（原始 + 经 sanitizeEventForCache 清洗后）绝不能绕过 Gate 0！
    const hmac = '0123456789abcdef'.repeat(4);
    const siteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const ev11Raw = buildBaseHomeEvents();
    const ev11Sanitized = makeEmptyEvents();
    for (const [name, list] of Object.entries(ev11Raw)) {
      ev11Sanitized[name] = list.map((item) => sanitizeEventForCache(item, hmac, siteId, 'scope-r3'));
    }
    for (let i = 0; i < 100; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `m-${arm}-${i}`;
        const rawToolEv = {
          eventId: `mt11-${sk}`,
          sessionKey: sk,
          eventName: 'tool_result',
          urlPath: '/ip-outbound-test',
          ts: t0H + (i + 1) * 60_000 + 4000,
          props: {
            tool: 'ip-outbound-test',
            state: 'finished',
            f1: 'a',
            f2: 'b',
            f3: 'c',
            f4: 'd',
            f5: 'e',
            f6: 'f',
            f7: 'g',
            f8: 'h',
            f9: 'i',
          },
        };
        ev11Raw.tool_result.push(rawToolEv);
        ev11Sanitized.tool_result.push(sanitizeEventForCache(rawToolEv, hmac, siteId, 'scope-r3'));
      }
    }
    const rMissing11Raw = evaluateExperiment(confHome, ev11Raw, winH);
    expect(rMissing11Raw.gate0.batchContamination.decisionMetricMissingCount).toBe(200);
    expect(rMissing11Raw.gate0.status).toBe('GATE_FAIL');

    const rMissing11San = evaluateExperiment(confHome, ev11Sanitized, winH);
    expect(rMissing11San.gate0.batchContamination.decisionMetricMissingCount).toBe(200);
    expect(rMissing11San.gate0.status).toBe('GATE_FAIL');

    // 3) runtimeConfig 一致性：缺目标实验、TTL 29d vs 28d、variantRatio 不一致均判 GATE_FAIL；完全匹配则 PASS
    const cleanEv = buildBaseHomeEvents();
    const rRuntimeMissingExp = evaluateExperiment(confHome, cleanEv, winH, {
      runtimeConfig: { experiments: {} },
    });
    expect(rRuntimeMissingExp.gate0.status).toBe('GATE_FAIL');

    const rRuntimeTtl29 = evaluateExperiment(confHome, cleanEv, winH, {
      runtimeConfig: { experiments: { home_mobile: { variantRatio: 0.5, runId: 'r002', ttlDays: 29 } } },
    });
    expect(rRuntimeTtl29.gate0.status).toBe('GATE_FAIL');

    const rRuntimeRatio = evaluateExperiment(confHome, cleanEv, winH, {
      runtimeConfig: { experiments: { home_mobile: { variantRatio: 0.2, runId: 'r002', ttlDays: 28 } } },
    });
    expect(rRuntimeRatio.gate0.status).toBe('GATE_FAIL');

    const rRuntimeOk = evaluateExperiment(confHome, cleanEv, winH, {
      runtimeConfig: { experiments: { home_mobile: { variantRatio: 0.5, runId: 'r002', ttlDays: 28 } } },
    });
    expect(rRuntimeOk.gate0.status).toBe('PASS');
  });

  it('P0-R2-07：预注册校验拒绝全部非法数值与空 attachmentChecks；中期止损严格核对真实成熟信息量与最低 100/臂', () => {
    const confHome = makeConfirmatorySpec('home_mobile');
    expect(validatePreRegistration(makeConfirmatorySpec('home_mobile', { maxDurationHours: 169 })).valid).toBe(false);
    expect(validatePreRegistration(makeConfirmatorySpec('home_mobile', { targetSamplePerArm: 'abc' })).valid).toBe(false);
    expect(validatePreRegistration(makeConfirmatorySpec('home_mobile', { variantRatio: '0.2' })).valid).toBe(false);
    expect(
      validatePreRegistration(makeConfirmatorySpec('home_mobile', { guardrails: [confHome.guardrails[0]] })).valid,
    ).toBe(false);
    // R3 新增反例：attachmentChecks: []（即使保留 expectedCoreEvents）、primary.minimumSamplePerArm: 'abc'、attributionWindowMs: 'abc'
    expect(validatePreRegistration(makeConfirmatorySpec('home_mobile', { attachmentChecks: [] })).valid).toBe(false);
    expect(
      validatePreRegistration(
        makeConfirmatorySpec('home_mobile', {
          primary: { ...confHome.primary, minimumSamplePerArm: 'abc' },
        }),
      ).valid,
    ).toBe(false);
    expect(
      validatePreRegistration(makeConfirmatorySpec('home_mobile', { attributionWindowMs: 'abc' })).valid,
    ).toBe(false);

    // R3 关键反例：targetSamplePerArm=7515，实际每臂仅成熟 30 人（信息量 0.40% < 25% 且 < 100 人），
    // 即便传入合法 checkpointFraction=0.25，canStatisticalKill 必须为 false！
    const largeCalSpec = makeConfirmatorySpec('home_mobile', {
      targetSamplePerArm: 7515,
      interimKillCalibrated: true,
    });
    const t0L = Date.parse(largeCalSpec.t0Iso);
    const winL = computeWindows(t0L + 200 * 3_600_000, t0L, 5);
    const ev30 = makeEmptyEvents();
    for (let i = 0; i < 30; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `c30-${arm}-${i}`;
        const ts = t0L + (i + 1) * 60_000;
        ev30.experiment_enter.push({
          eventId: `e30-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/',
          ts,
          props: { experiment: largeCalSpec.experimentKey, arm },
        });
        ev30.scan_result.push({
          eventId: `s30-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/',
          ts: ts + 1000,
          props: { page: 'home', mode: 'self', source: 'live', result: 'complete', experiment: largeCalSpec.experimentKey, arm },
        });
        ev30.home_task_click.push({
          eventId: `h30-${sk}`,
          sessionKey: sk,
          eventName: 'home_task_click',
          urlPath: '/',
          ts: ts + 2000,
          props: { tool: 'outbound', mode: 'self', experiment: largeCalSpec.experimentKey, arm },
        });
        ev30.ai_nav_click.push({
          eventId: `a30-${sk}`,
          sessionKey: sk,
          eventName: 'ai_nav_click',
          urlPath: '/',
          ts: ts + 3000,
          props: { from: 'home', to: 'claude', source: 'header', experiment: largeCalSpec.experimentKey, arm },
        });
        if (i < 2) {
          ev30.scan_result.push({
            eventId: `cl30-${sk}`,
            sessionKey: sk,
            eventName: 'scan_result',
            urlPath: '/claude',
            ts: ts + 4000,
            props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: largeCalSpec.experimentKey, arm },
          });
        }
      }
    }
    const r30At25 = evaluateExperiment(largeCalSpec, ev30, winL, { checkpointFraction: 0.25 });
    expect(r30At25.gate0.status).toBe('PASS');
    expect(r30At25.decisionState).toBe('COLLECTING');
    expect(r30At25.canStatisticalKill).toBe(false);

    // 真实达到 >= 100/臂且 >= 25% 信息量时：checkpointFraction=null/0.33 为 false，0.25 才允许为 true
    const smallCalSpec = makeConfirmatorySpec('home_mobile', {
      targetSamplePerArm: 400,
      interimKillCalibrated: true,
    });
    const ev100 = makeEmptyEvents();
    for (let i = 0; i < 100; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        const sk = `c100-${arm}-${i}`;
        const ts = t0L + (i + 1) * 60_000;
        ev100.experiment_enter.push({
          eventId: `e100-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/',
          ts,
          props: { experiment: smallCalSpec.experimentKey, arm },
        });
        ev100.scan_result.push({
          eventId: `s100-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/',
          ts: ts + 1000,
          props: { page: 'home', mode: 'self', source: 'live', result: 'complete', experiment: smallCalSpec.experimentKey, arm },
        });
        ev100.home_task_click.push({
          eventId: `h100-${sk}`,
          sessionKey: sk,
          eventName: 'home_task_click',
          urlPath: '/',
          ts: ts + 2000,
          props: { tool: 'outbound', mode: 'self', experiment: smallCalSpec.experimentKey, arm },
        });
        ev100.ai_nav_click.push({
          eventId: `a100-${sk}`,
          sessionKey: sk,
          eventName: 'ai_nav_click',
          urlPath: '/',
          ts: ts + 3000,
          props: { from: 'home', to: 'claude', source: 'header', experiment: smallCalSpec.experimentKey, arm },
        });
        if (i < 6) {
          ev100.scan_result.push({
            eventId: `cl100-${sk}`,
            sessionKey: sk,
            eventName: 'scan_result',
            urlPath: '/claude',
            ts: ts + 4000,
            props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: smallCalSpec.experimentKey, arm },
          });
        }
      }
    }
    expect(evaluateExperiment(smallCalSpec, ev100, winL, { checkpointFraction: null }).canStatisticalKill).toBe(false);
    expect(evaluateExperiment(smallCalSpec, ev100, winL, { checkpointFraction: 0.33 }).canStatisticalKill).toBe(false);
    expect(evaluateExperiment(smallCalSpec, ev100, winL, { checkpointFraction: 0.25 }).canStatisticalKill).toBe(true);
  });

  it('P0-R2-08：独立实现约束似然基准扫描 100 个边界点核验 0/20 vs 8/45，并修复大样本与 1e-40 极稀疏二项上尾截断低估', () => {
    // 1) R3 截断反例 1：n=1000, kMin=1, p=1e-6，精确值 1 - (1 - 1e-6)^1000 ≈ 0.000999500666
    const exactTail1000 = 1 - Math.exp(1000 * Math.log1p(-1e-6));
    const upperTail1000 = binomUpperTailUpper(1000, 1, 1e-6);
    expect(upperTail1000).toBeGreaterThanOrEqual(exactTail1000);
    expect(upperTail1000).toBeLessThan(exactTail1000 * 1.000001);

    // 2) R3 截断反例 2：0/1 vs 55/201 @ margin=0.01，右端点 p0=0.01546875 真实尾概率 ~5.556358e-40
    const p1Right = 0.01546875 + 0.01;
    let exactAt55 = 0;
    const logFact = (n: number) => {
      let s = 0;
      for (let i = 2; i <= n; i += 1) s += Math.log(i);
      return s;
    };
    const lf201 = logFact(201);
    for (let k = 55; k <= 201; k += 1) {
      exactAt55 += Math.exp(lf201 - logFact(k) - logFact(201 - k) + k * Math.log(p1Right) + (201 - k) * Math.log1p(-p1Right));
    }
    const upperAt55 = binomUpperTailUpper(201, 55, p1Right);
    expect(upperAt55).toBeGreaterThanOrEqual(exactAt55);
    const pSparse201 = nonInferiorityHarmPValue(0, 1, 55, 201, { direction: 'lower_is_better', margin: 0.01 });
    expect(pSparse201).toBeGreaterThanOrEqual((1 - 0.01546875) * exactAt55);

    // 3) 完全独立实现 Farrington-Manning 约束 MLE 得分（不复用项目函数，回应 Codex Section 5.4）
    const independentFmZ = (k0: number, n0: number, k1: number, n1: number, delta: number) => {
      const diff = k1 / n1 - k0 / n0 - delta;
      if (diff <= 0) return -Infinity;
      const g = (p0: number) => {
        const p1 = p0 + delta;
        return (
          (k0 > 0 ? k0 / p0 : 0) -
          (n0 - k0 > 0 ? (n0 - k0) / (1 - p0) : 0) +
          (k1 > 0 ? k1 / p1 : 0) -
          (n1 - k1 > 0 ? (n1 - k1) / (1 - p1) : 0)
        );
      };
      let lo = 1e-13;
      let hi = 1 - delta - 1e-13;
      let p0Hat: number;
      if (k0 === 0 && g(lo) <= 0) p0Hat = 0;
      else if (k1 === n1 && g(hi) >= 0) p0Hat = 1 - delta;
      else {
        for (let iter = 0; iter < 80; iter += 1) {
          const mid = 0.5 * (lo + hi);
          if (g(mid) > 0) lo = mid;
          else hi = mid;
        }
        p0Hat = 0.5 * (lo + hi);
      }
      const p1Hat = p0Hat + delta;
      const se = Math.sqrt((p0Hat * (1 - p0Hat)) / n0 + (p1Hat * (1 - p1Hat)) / n1);
      return se > 0 ? diff / se : Infinity;
    };

    const pAsym = nonInferiorityHarmPValue(0, 20, 8, 45, { direction: 'lower_is_better', margin: 0.01 });
    expect(pAsym).toBeGreaterThanOrEqual(0.05129971);
    expect(pAsym).toBeLessThan(0.06);

    const zObs = independentFmZ(0, 20, 8, 45, 0.01);
    const lf20 = logFact(20);
    const lf45 = logFact(45);
    const pmfInd = (n: number, lfN: number, k: number, p: number) => {
      if (p <= 0) return k === 0 ? 1 : 0;
      if (p >= 1) return k === n ? 1 : 0;
      return Math.exp(lfN - logFact(k) - logFact(n - k) + k * Math.log(p) + (n - k) * Math.log1p(-p));
    };
    const rejMask: Array<[number, number]> = [];
    for (let k0 = 0; k0 <= 20; k0 += 1) {
      for (let k1 = 0; k1 <= 45; k1 += 1) {
        if (independentFmZ(k0, 20, k1, 45, 0.01) >= zObs - 1e-12) {
          rejMask.push([k0, k1]);
        }
      }
    }
    // 严格扫描 100 个边界点（含极端锋峰 p0=0.96255 与 0.96261）
    const boundaryGrid = [
      ...Array.from({ length: 98 }, (_, i) => (0.99 * i) / 97),
      0.96255,
      0.96261,
    ];
    expect(boundaryGrid.length).toBe(100);
    for (const p0 of boundaryGrid) {
      let exactP = 0;
      for (const [k0, k1] of rejMask) {
        exactP += pmfInd(20, lf20, k0, p0) * pmfInd(45, lf45, k1, p0 + 0.01);
      }
      expect(pAsym).toBeGreaterThanOrEqual(exactP - 1e-12);
    }
  });

  it('P0-R2-09 & P1-R2-04：单一变量拒绝非法 count（page=1）、缺失 page 与错误 page，且 Pivot 探活拒绝空样例行/越界时间/错事件名', async () => {
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const start0 = Date.parse('2026-12-20T16:00:00+08:00');
    const end0 = start0 + 3_600_000;

    // 单一变量验证（避免 page:7 掩盖 count 解析问题，回应 Codex Section 5.5）
    for (const badPivot of [
      { count: false, data: [], page: 1 },
      { count: [], data: [], page: 1 },
      { count: ' ', data: [], page: 1 },
      { count: 0, data: [] }, // 缺失 page 必须拒绝
      { count: 0, data: [], page: 7 },
    ]) {
      const cBad = createUmamiClient({
        websiteId,
        apiToken: 'tok',
        minSubdivideMs: 60 * 60_000,
        fetchFn: async (url: string) =>
          url.includes('/events?')
            ? new Response(JSON.stringify({ data: [], count: 0, page: 1, pageSize: 1 }), { status: 200 })
            : new Response(JSON.stringify(badPivot), { status: 200 }),
      });
      const rBad = await cBad.fetchReconciledEventsRange('experiment_enter', start0, end0);
      expect(rBad.ok).toBe(false);
    }

    // P1-R2-04：probePivotReadAccess 拒绝 count=1/data=[]、缺事件名、时间越界、缺 page；合法样例行返回 ok=true
    for (const badProbe of [
      { count: 1, data: [], page: 1 },
      {
        count: 1,
        data: [
          { eventId: 'e1', sessionId: 's1', eventName: 'experiment_enter', createdAt: new Date(start0 + 1000).toISOString() },
          { eventId: 'e2', sessionId: 's2', eventName: 'experiment_enter', createdAt: new Date(start0 + 2000).toISOString() },
        ],
        page: 1,
      },
      { count: 0, data: [{ eventId: 'e1', sessionId: 's1', eventName: 'experiment_enter', createdAt: new Date(start0 + 1000).toISOString() }], page: 1 },
      { count: 1, data: [{ eventId: 'e1', sessionId: 's1', eventName: '', createdAt: new Date(start0 + 1000).toISOString() }], page: 1 },
      { count: 1, data: [{ eventId: 'e1', sessionId: 's1', eventName: 'experiment_enter', createdAt: new Date(start0 - 60_000).toISOString() }], page: 1 },
      { count: 0, data: [] },
    ]) {
      const cProbe = createUmamiClient({
        websiteId,
        apiToken: 'tok',
        fetchFn: async () => new Response(JSON.stringify(badProbe), { status: 200 }),
      });
      await expect(cProbe.probePivotReadAccess('experiment_enter', start0, end0)).rejects.toMatchObject({
        code: 'INVALID_PIVOT_RESPONSE',
      });
    }

    const cProbeOk = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            count: 1,
            page: 1,
            data: [
              {
                eventId: 'e1',
                sessionId: 's1',
                eventName: 'experiment_enter',
                createdAt: new Date(start0 + 5000).toISOString(),
              },
            ],
          }),
          { status: 200 },
        ),
    });
    expect((await cProbeOk.probePivotReadAccess('experiment_enter', start0, end0)).ok).toBe(true);
  });

  it('P0-R2-10：80 个已封口桶迟到漂移，每轮预算 150 两轮完整收敛且第二轮复用 75 个已修桶', async () => {
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const driftDir = makeTempDir('ab-drift-80-');
    const t080 = Date.parse('2026-12-16T00:00:00+08:00');
    const w80 = t080 + 80 * 3_600_000;
    const hmacGood = '0123456789abcdef'.repeat(4);
    const ev80 = Array.from({ length: 80 }, (_, h) => ({
      eventId: `h-${h}`,
      sessionId: `s-${h}`,
      eventName: 'experiment_enter',
      urlPath: '/',
      createdAt: t080 + h * 3_600_000 + 1000,
      props: { experiment: 'home_mobile_ab', arm: h % 2 === 0 ? 'control' : 'variant' },
    }));
    const initClient = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      requestBudget: 200,
      fetchFn: createMockUmamiFetch(ev80).fetchFn,
    });
    const rInit = await syncEventsWithStatefulCache({
      client: initClient,
      websiteId,
      cohortScope: 'scope-80',
      eventNames: ['experiment_enter'],
      t0Ms: t080,
      cutoffExclusiveMs: w80,
      cacheDir: driftDir,
      hmacKey: hmacGood,
      nowMs: w80 + 30 * 60_000,
    });
    expect(rInit.dataIntegrityOk).toBe(true);

    const ev81 = [
      ...ev80,
      {
        eventId: 'h-late-81',
        sessionId: 's-late',
        eventName: 'experiment_enter',
        urlPath: '/',
        createdAt: t080 + 79 * 3_600_000 + 2000,
        props: { experiment: 'home_mobile_ab', arm: 'variant' },
      },
    ];
    const detectClient = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      requestBudget: 150,
      fetchFn: createMockUmamiFetch(ev81).fetchFn,
    });
    const rDetect = await syncEventsWithStatefulCache({
      client: detectClient,
      websiteId,
      cohortScope: 'scope-80',
      eventNames: ['experiment_enter'],
      t0Ms: t080,
      cutoffExclusiveMs: w80,
      cacheDir: driftDir,
      hmacKey: hmacGood,
      nowMs: w80 + 25 * 3_600_000,
    });
    expect(rDetect.dataIntegrityOk).toBe(false);
    expect(rDetect.driftAlerts.length).toBe(1);

    const fix1Client = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      requestBudget: 150,
      fetchFn: createMockUmamiFetch(ev81).fetchFn,
    });
    const rFix1 = await syncEventsWithStatefulCache({
      client: fix1Client,
      websiteId,
      cohortScope: 'scope-80',
      eventNames: ['experiment_enter'],
      t0Ms: t080,
      cutoffExclusiveMs: w80,
      cacheDir: driftDir,
      hmacKey: hmacGood,
      nowMs: w80 + 26 * 3_600_000,
    });
    expect(rFix1.backfillPending).toBe(true);
    expect(rFix1.stats.bucketsFetched).toBe(75);

    const fix2Client = createUmamiClient({
      websiteId,
      apiToken: 'tok',
      requestBudget: 150,
      fetchFn: createMockUmamiFetch(ev81).fetchFn,
    });
    const rFix2 = await syncEventsWithStatefulCache({
      client: fix2Client,
      websiteId,
      cohortScope: 'scope-80',
      eventNames: ['experiment_enter'],
      t0Ms: t080,
      cutoffExclusiveMs: w80,
      cacheDir: driftDir,
      hmacKey: hmacGood,
      nowMs: w80 + 27 * 3_600_000,
    });
    expect(rFix2.stats.bucketsSealedFromCache).toBe(75);
    expect(rFix2.stats.bucketsFetched).toBe(5);
    expect(rFix2.backfillPending).toBe(false);
    expect(rFix2.dataIntegrityOk).toBe(true);
    expect((rFix2.eventsByName as Record<string, TestEvent[]>).experiment_enter.length).toBe(81);
  });

  it('P0-R2-11：公开报告彻底消除 1+1、分臂附着率 99/100 互补泄露及 1 vs 10 相减还原（含 SRM/身份诊断/指标分母二次抑制）', () => {
    const tinySpec = DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'claude_desktop')!;
    const tinyT0 = Date.parse(tinySpec.t0Iso);
    const tinyWin = computeWindows(tinyT0 + 4 * 3_600_000, tinyT0, 5);
    const tinyEv = makeEmptyEvents();
    for (const arm of ['control', 'variant'] as const) {
      tinyEv.experiment_enter.push({
        eventId: `te-${arm}`,
        sessionKey: `ts-${arm}`,
        eventName: 'experiment_enter',
        urlPath: '/claude',
        ts: tinyT0 + 1000,
        props: { experiment: 'claude_desktop_ab', arm },
      });
      tinyEv.scan_result.push({
        eventId: `tsr-${arm}`,
        sessionKey: `ts-${arm}`,
        eventName: 'scan_result',
        urlPath: '/claude',
        ts: tinyT0 + 2000,
        props: { page: 'claude', mode: 'self', source: 'live', result: 'complete', experiment: 'claude_desktop_ab', arm },
      });
    }
    const tinyEval = evaluateExperiment(tinySpec, tinyEv, tinyWin);
    const tinyReport = {
      schemaVersion: 'ab-v5.1',
      demo: false,
      runStatus: 'OK',
      scheduledWindowKey: '2026-12-20-2155',
      revision: 1,
      scheduledRunMs: tinyT0 + 4 * 3_600_000,
      actualRunMs: tinyT0 + 4 * 3_600_000,
      windows: tinyWin,
      siteStats: { visits: 2, visitors: 2, pageviews: 3 },
      fetchStats: { requestsUsed: 2, requestBudget: 150 },
      experiments: [tinyEval],
    };
    const pubTiny = buildSanitizedPublicReport(tinyReport);
    const pubTinyJson = JSON.stringify(pubTiny);
    const pubTinyMd = renderExperimentMarkdownReport(tinyReport);
    expect(pubTiny.experiments[0].gate0.identityDiagnostics.totalCleanSessions).toBe('<5');
    expect(pubTiny.experiments[0].gate0.identityDiagnostics.targetPageResultSessions).toBe('<5');
    expect(pubTiny.experiments[0].gate0.identityDiagnostics.targetEventToEnterProxyRatio).toBeNull();
    expect(pubTiny.experiments[0].gate0.srm.pValue).toBeNull();
    expect(Object.keys(pubTiny.experiments[0].preRegistration).sort()).toEqual(['errorCount', 'valid']);
    expect(pubTinyJson).not.toContain('合计 2');
    expect(pubTinyJson).not.toContain('对照 1 / 实验 1');
    expect(pubTinyMd).not.toContain('合计 2');
    expect(pubTinyMd).not.toContain('对照 1 / 实验 1');

    // R3 反例一：分臂附着率 control 99/100（补数 1 < 5）+ variant 95/100（合计 194/200）必须整体与分臂抑制
    const attCompReport = structuredClone(tinyReport);
    attCompReport.experiments[0].gate0.attachmentByEvent = [
      {
        eventName: 'scan_result',
        urlPath: '/',
        armScope: 'both',
        controlMustBeZero: false,
        controlViolations: 0,
        eligible: 200,
        matched: 194,
        rate: 0.97,
        control: { eligible: 100, matched: 99, rate: 0.99 },
        variant: { eligible: 100, matched: 95, rate: 0.95 },
        diffPValue: 0.1,
        status: 'PASS',
      },
    ];
    const pubAtt = buildSanitizedPublicReport(attCompReport);
    const att0 = pubAtt.experiments[0].gate0.attachmentByEvent[0];
    expect(att0.suppressed).toBe(true);
    expect(att0.matched).toBe('已抑制');
    expect(att0.rate).toBeNull();
    expect(att0.control.matched).toBe('>95');
    expect(att0.control.rate).toBeNull();
    const attMd = renderExperimentMarkdownReport(attCompReport);
    expect(attMd).not.toContain('99.0%');
    expect(attMd).not.toContain('194/200');

    // R3 反例二：1 vs 10 相减还原防御（SRM、totalCleanSessions、指标分母全做二次抑制，绝不保留 11 与 10）
    const asymSmallEv = makeEmptyEvents();
    asymSmallEv.experiment_enter.push({
      eventId: 'as-c-0',
      sessionKey: 'as-c-0',
      eventName: 'experiment_enter',
      urlPath: '/claude',
      ts: tinyT0 + 1000,
      props: { experiment: 'claude_desktop_ab', arm: 'control' },
    });
    for (let i = 0; i < 10; i += 1) {
      asymSmallEv.experiment_enter.push({
        eventId: `as-v-${i}`,
        sessionKey: `as-v-${i}`,
        eventName: 'experiment_enter',
        urlPath: '/claude',
        ts: tinyT0 + (i + 1) * 1000,
        props: { experiment: 'claude_desktop_ab', arm: 'variant' },
      });
    }
    const asymSmallReport = {
      ...tinyReport,
      experiments: [evaluateExperiment(tinySpec, asymSmallEv, tinyWin)],
    };
    const pubAsymSmall = buildSanitizedPublicReport(asymSmallReport);
    const srmPub = pubAsymSmall.experiments[0].gate0.srm;
    expect(srmPub.controlN).toBe('<5');
    expect(srmPub.variantN).toBe('已抑制');
    expect(srmPub.total).toBe('已抑制');
    expect(pubAsymSmall.experiments[0].gate0.identityDiagnostics.totalCleanSessions).toBe('已抑制');
    expect(pubAsymSmall.experiments[0].primary.variant.total).toBe('已抑制');

    // 主指标 99/100 互补小样本抑制
    const compReport = structuredClone(tinyReport);
    compReport.experiments[0].primary = {
      ...compReport.experiments[0].primary,
      control: { hits: 99, total: 100, rate: 0.99 },
      variant: { hits: 90, total: 100, rate: 0.9 },
    };
    const pubComp = buildSanitizedPublicReport(compReport);
    expect(pubComp.experiments[0].primary.suppressed).toBe(true);
    expect(pubComp.experiments[0].primary.control.hits).toBe('>95');
    expect(pubComp.experiments[0].primary.diff).toBeNull();
  });

  it('P0-R2-12：逐键闭集消毒、大写/横杠实验批次一致、完整 IPv6、精确 64 字符高熵 HMAC 密钥与 0700/04600 特殊位拦截', () => {
    expect(sanitizeCachedPropValue('2001:0db8:0000:0000:0000:0000:0000:0001', 'reason')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('https://evil.example/secret/path', 'reason')).toBe('[redacted]');
    // R3 反例：数字不再绕过枚举键；page 闭集拒绝 user_123456；experiment 接受大写/横杠 runId
    expect(sanitizeCachedPropValue(123456789012, 'arm')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('user_123456', 'page')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('home_mobile_ab_R-1', 'experiment')).toBe('home_mobile_ab_R-1');
    expect(sanitizeCachedPropValue('control', 'arm')).toBe('control');
    expect(sanitizeCachedPropValue('claude', 'page')).toBe('claude');
    expect(sanitizeCachedPropValue('unchecked', 'term_state')).toBe('unchecked');
    expect(sanitizeCachedPropValue('replaced', 'result')).toBe('replaced');
    expect(sanitizeCachedPropValue('user_123456', 'last_unit')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('vps_clean', 'scenario')).toBe('vps_clean');
    expect(sanitizeCachedPropValue('user_123456', 'scenario')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('after_card', 'placement')).toBe('after_card');
    expect(sanitizeCachedPropValue('after_env', 'placement')).toBe('after_env');

    if (process.platform !== 'win32') {
      const secDir = makeTempDir('ab-sec-');
      const env700 = path.join(secDir, 'umami.env');
      fs.writeFileSync(env700, 'UMAMI_API_TOKEN=x\n', { mode: 0o700 });
      fs.chmodSync(env700, 0o700);
      expect(() => parseEnvFile(env700)).toThrow(/必须严格为 0600/);

      // 特殊权限位 04600：将环境能力探测与断言分离，避免断言异常被 catch 吞掉
      let setuidApplied = false;
      try {
        fs.chmodSync(env700, 0o4600);
        setuidApplied = (fs.lstatSync(env700).mode & 0o7777) === 0o4600;
      } catch {
        setuidApplied = false;
      }
      if (setuidApplied) {
        expect(() => parseEnvFile(env700)).toThrow(/必须严格为 0600/);
      }

      // 65 位十六进制拒绝、53 个 0 + 11 个不同字符低熵密钥拒绝
      const keyFile = path.join(secDir, 'hmac.key');
      fs.writeFileSync(keyFile, `${'0123456789abcdef'.repeat(4)}a\n`, { mode: 0o600 });
      fs.chmodSync(keyFile, 0o600);
      expect(() => loadOrCreateHmacKey(secDir)).toThrow(/精确 64 位/);

      fs.writeFileSync(keyFile, `${'0'.repeat(53)}123456789ab\n`, { mode: 0o600 });
      fs.chmodSync(keyFile, 0o600);
      expect(() => loadOrCreateHmacKey(secDir)).toThrow(/熵过低/);
    }
  });

  it('P1-R2-02 & P1-R2-03：null 水位不变 0、自动补跑跳过已 OK 窗口、预算封顶 150、锁租约围栏防误删新锁', () => {
    expect(parseBudgetArg(500)).toBe(150);
    expect(parseBudgetArg(5)).toBe(10);
    const slot0 = Date.parse('2026-12-20T15:55:00+08:00');
    const slot1 = slot0 + 3 * 3_600_000; // 18:55
    const slot2 = slot1 + 3 * 3_600_000; // 21:55
    const slot3 = slot2 + 3 * 3_600_000; // 00:55

    // R3 反例一：显式 contiguousCompletedWatermarkMs: null 绝不转成 0，正确返回 null 或从首槽推进
    expect(
      computeContiguousWatermarkMs({ contiguousCompletedWatermarkMs: null, snapshots: [] }, slot0),
    ).toBeNull();
    expect(
      computeContiguousWatermarkMs(
        {
          contiguousCompletedWatermarkMs: null,
          snapshots: [
            { scheduledRunMs: slot1, runStatus: 'OK' },
            { scheduledRunMs: slot2, runStatus: 'OK' },
          ],
        },
        slot0,
      ),
    ).toBe(slot2);

    // 18:55 对账失败（未标记 dataIntegrityOk:true），21:55 成功 -> 连续水位停留在 null，自动补跑只重跑 18:55
    const wmGap = computeContiguousWatermarkMs(
      {
        contiguousCompletedWatermarkMs: null,
        snapshots: [
          { scheduledRunMs: slot1, runStatus: 'GATE_FAIL' },
          { scheduledRunMs: slot2, runStatus: 'OK' },
        ],
      },
      slot0,
    );
    expect(wmGap).toBeNull();
    const catchupSlots = listScheduledWindowsToRun(wmGap, slot2, slot0, {
      completedWindowKeys: new Set([formatWindowKeyUtc8(slot2)]),
    });
    expect(catchupSlots.map(formatWindowKeyUtc8)).toEqual(['2026-12-20-1855']);

    // 数据本身 100% 完整对账通过的历史 GATE_FAIL（如历史 SRM 失衡，dataIntegrityOk: true）正常推进水位，绝不原地死循环重跑
    const wmCompleteGateFail = computeContiguousWatermarkMs(
      {
        contiguousCompletedWatermarkMs: null,
        snapshots: [
          { scheduledRunMs: slot1, runStatus: 'GATE_FAIL', dataIntegrityOk: true },
          { scheduledRunMs: slot2, runStatus: 'GATE_FAIL', dataIntegrityOk: true },
        ],
      },
      slot0,
    );
    expect(wmCompleteGateFail).toBe(slot2);
    expect(listScheduledWindowsToRun(wmCompleteGateFail, slot2, slot0)).toEqual([]);

    // 修订较早窗口不回退连续水位
    const wmNoRegress = computeContiguousWatermarkMs(
      {
        contiguousCompletedWatermarkMs: slot3,
        snapshots: [
          { scheduledRunMs: slot1, runStatus: 'OK' },
          { scheduledRunMs: slot2, runStatus: 'OK' },
          { scheduledRunMs: slot3, runStatus: 'OK' },
          { scheduledRunMs: slot1, runStatus: 'OK' },
        ],
      },
      slot0,
    );
    expect(wmNoRegress).toBe(slot3);

    // P1-R2-03：锁租约围栏与存活 .reclaim 不被抢占
    const lockDir = makeTempDir('ab-fence-');
    const lockPath = path.join(lockDir, 'run.lock');
    let clock = 1_000_000;
    const lockA = acquireAtomicLock(lockPath, { staleTtlMs: 60_000, nowFn: () => clock });
    expect(lockA.acquired).toBe(true);
    // 模拟 A 暂停超过租约期（70s > 60s），B 合法接管
    clock += 70_000;
    const lockB = acquireAtomicLock(lockPath, { staleTtlMs: 60_000, nowFn: () => clock });
    expect(lockB.acquired).toBe(true);
    // A 延迟醒来调用 release()，命中租约围栏绝不误删 B 的锁
    lockA.release?.();
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).token).toBe(lockB.token);
    lockB.release?.();
    expect(fs.existsSync(lockPath)).toBe(false);

    // 存活 PID 持有的 .reclaim 即使推进 10s 也绝不被竞争者抢占
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999_999_999, token: 'dead-lock', startedAt: 1_000 }),
      'utf8',
    );
    fs.writeFileSync(
      `${lockPath}.reclaim`,
      JSON.stringify({ pid: process.pid, token: 'alive-reclaim', startedAt: 1_000 }),
      'utf8',
    );
    const contested = acquireAtomicLock(lockPath, { staleTtlMs: 60_000, nowFn: () => 20_000 });
    expect(contested.acquired).toBe(false);
  });

  it('r002/r003 严格归因隔离、单臂+对照组归零门禁、双臂样式对照孤立点击匹配与 retest_click 排除 back_to_self', () => {
    const t0 = Date.parse('2026-12-21T16:15:00+08:00');
    const windows = computeWindows(t0 + 4 * 3_600_000, t0, 5);
    const activePromoSpec = structuredClone(DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'ipsteady_promo')!);
    expect(activePromoSpec.runId).toBe('r005');
    expect(activePromoSpec.triggerMode).toBe('mobile_clean_ab');
    expect(activePromoSpec.attributionMode).toBe('strict');
    expect((activePromoSpec.attachmentChecks.find((c: any) => c.eventName === 'promo_view') as any)?.controlMustBeZero).toBe(false);

    // 显式冻结独立历史 r003 / r002 fixture 核心字段，不再从当前 r004 浅展开继承（回应 Codex R3 P2）
    const r003DefaultSpec = {
      id: 'ipsteady_promo',
      name: 'ipsteady 问题场景样式对照（r003 历史冻结）',
      experimentKey: 'ipsteady_promo_ab_r003',
      runId: 'r003',
      runType: 'exploratory',
      attributionMode: 'strict',
      triggerMode: 'issue_only',
      cohortScope: '2026-12-promo-r003',
      identityStatus: 'UNVERIFIED',
      aaGatePassed: false,
      variantRatio: 0.5,
      interimKillCalibrated: false,
      decisionEnabled: false,
      canShip: false,
      canStatisticalKill: false,
      surface: '8 个中文页问题场景（历史 r003 冻结）',
      entryPath: '',
      entryPaths: [
        '/',
        '/claude',
        '/chatgpt',
        '/gemini',
        '/residential-ip-check',
        '/ip-blacklist-check',
        '/native-ip-check',
        '/vps-ip-check',
      ],
      t0Iso: '2026-12-21T23:30:00+08:00',
      earliestAssignmentAtIso: '2026-12-21T23:30:00+08:00',
      assignmentTtlHours: 672,
      cacheRetentionDays: 35,
      minDurationHours: 168,
      maxDurationHours: 336,
      targetSamplePerArm: 1500,
      attributionWindowMs: 3_600_000,
      expectedCoreEvents: ['scan_result'],
      attachmentChecks: [
        { eventName: 'scan_result' },
        { eventName: 'promo_view', armScope: 'both', controlMustBeZero: false },
        { eventName: 'promo_click', armScope: 'both', controlMustBeZero: false },
      ],
      fastSignals: [],
      primary: {
        id: 'promo_click_after_view_60m',
        label: '60m 内有效曝光后点击率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        nonInferiorityMargin: null,
        minimumBusinessLift: 0.005,
        minimumSamplePerArm: 1500,
        minimumExposureHours: 168,
        baselineRate: 0.02,
        decisionRole: 'primary',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', after_view: true },
        },
      },
      secondary: [],
      guardrails: [
        {
          id: 'promo_post_tool_engagement',
          label: '口碑护栏',
          direction: 'higher_is_better',
          denominator: 'matured_entered_sessions',
          nonInferiorityMargin: 0.015,
          minimumSamplePerArm: 1500,
          minimumExposureHours: 168,
          baselineRate: 0.15,
          decisionRole: 'required_guardrail',
          successPredicate: { anyOf: [{ eventName: 'home_task_click' }, { eventName: 'ai_nav_click' }] },
        },
        {
          id: 'promo_post_scan_error',
          label: '工程护栏',
          direction: 'lower_is_better',
          denominator: 'matured_entered_sessions',
          nonInferiorityMargin: 0.015,
          minimumSamplePerArm: 1500,
          minimumExposureHours: 168,
          baselineRate: 0.015,
          decisionRole: 'required_guardrail',
          successPredicate: { eventName: 'scan_error' },
        },
      ],
      diagnostics: [
        {
          id: 'promo_post_retest',
          label: '主动重测率',
          direction: 'higher_is_better',
          denominator: 'matured_entered_sessions',
          decisionRole: 'diagnostic',
          successPredicate: { eventName: 'retest_click', where: { mode: ['self', 'lookup'] } },
        },
      ],
      manualGates: [],
    };

    // 显式保留 r002（无广告对照）规格用于测试单臂+对照组归零门禁
    const r002Spec = {
      ...structuredClone(r003DefaultSpec),
      runId: 'r002',
      experimentKey: 'ipsteady_promo_ab_r002',
      attachmentChecks: [
        { eventName: 'scan_result' },
        { eventName: 'promo_view', armScope: 'variant_only', controlMustBeZero: true },
        { eventName: 'promo_click', armScope: 'variant_only', controlMustBeZero: true },
      ],
    };

    const r001LegacySpec = {
      ...structuredClone(r002Spec),
      runId: 'r001',
      experimentKey: 'ipsteady_promo_ab_r001',
      attributionMode: undefined,
      attachmentChecks: [{ eventName: 'scan_result' }],
    };

    const eventsByName: Record<string, any[]> = {
      experiment_enter: [],
      scan_result: [],
      home_task_click: [],
      ai_nav_click: [],
      retest_click: [],
      tool_result: [],
      scan_error: [],
      promo_view: [],
      promo_click: [],
    };

    // 构造 40 对照 + 40 实验成熟会话（均在 t0 + 10m ~ 50m 内）
    for (let i = 0; i < 40; i += 1) {
      const ts = t0 + (10 + i) * 60_000;
      const cSk = `c-${i}`;
      const vSk = `v-${i}`;
      eventsByName.experiment_enter.push(
        { eventId: `ec-${i}`, sessionKey: cSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r002', arm: 'control' } },
        { eventId: `ev-${i}`, sessionKey: vSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r002', arm: 'variant' } },
        { eventId: `ec1-${i}`, sessionKey: cSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r001', arm: 'control' } },
        { eventId: `ev1-${i}`, sessionKey: vSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r001', arm: 'variant' } },
      );
      eventsByName.scan_result.push(
        { eventId: `sc-${i}`, sessionKey: cSk, eventName: 'scan_result', urlPath: '/', ts: ts + 1000, props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r002', arm: 'control' } },
        { eventId: `sv-${i}`, sessionKey: vSk, eventName: 'scan_result', urlPath: '/', ts: ts + 1000, props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r002', arm: 'variant' } },
      );
      eventsByName.promo_view.push({
        eventId: `pv-${i}`,
        sessionKey: vSk,
        eventName: 'promo_view',
        urlPath: '/',
        ts: ts + 3000,
        props: {
          page: 'home',
          placement: 'after_card',
          promo: 'ipsteady',
          style: 'compact',
          scenario: 'retest_hopping',
          mode: 'self',
          trigger: 'manual_retest',
          creative: 'v2',
          destination: 'us_static',
          experiment: 'ipsteady_promo_ab_r002',
          arm: 'variant',
        },
      });
    }

    // 1) 实验组 2 次点击：1 次同上下文有先行 promo_view，1 次上下文不匹配（孤立点击）
    eventsByName.promo_click.push(
      {
        eventId: 'pc-matched',
        sessionKey: 'v-0',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 10 * 60_000 + 8000,
        props: {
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
          experiment: 'ipsteady_promo_ab_r002',
          arm: 'variant',
        },
      },
      {
        eventId: 'pc-orphan',
        sessionKey: 'v-1',
        eventName: 'promo_click',
        urlPath: '/claude',
        ts: t0 + 11 * 60_000 + 8000,
        props: {
          page: 'claude',
          placement: 'after_availability',
          promo: 'ipsteady',
          style: 'compact',
          scenario: 'ai_risk',
          mode: 'self',
          trigger: 'ai_network',
          creative: 'v2',
          destination: 'use_cases_ai',
          after_view: true,
          experiment: 'ipsteady_promo_ab_r002',
          arm: 'variant',
        },
      },
    );

    // 2) 口碑护栏：v-2 有缺失实验标签的 home_task_click（r002 strict 应拒绝但 looseSensitivity 计入；r001 legacy 仍宽松计入）
    eventsByName.home_task_click.push(
      { eventId: 'ht-strict', sessionKey: 'v-0', eventName: 'home_task_click', urlPath: '/', ts: t0 + 10 * 60_000 + 5000, props: { tool: 'outbound', experiment: 'ipsteady_promo_ab_r002', arm: 'variant' } },
      { eventId: 'ht-missing', sessionKey: 'v-2', eventName: 'home_task_click', urlPath: '/', ts: t0 + 12 * 60_000 + 5000, props: { tool: 'outbound' } },
      { eventId: 'ht-wrong-arm', sessionKey: 'v-3', eventName: 'home_task_click', urlPath: '/', ts: t0 + 13 * 60_000 + 5000, props: { tool: 'outbound', experiment: 'ipsteady_promo_ab_r002', arm: 'control' } },
    );

    // 3) retest_click：self 计入，back_to_self 排除
    eventsByName.retest_click.push(
      { eventId: 'rt-self', sessionKey: 'v-0', eventName: 'retest_click', urlPath: '/', ts: t0 + 10 * 60_000 + 6000, props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r002', arm: 'variant' } },
      { eventId: 'rt-back', sessionKey: 'v-1', eventName: 'retest_click', urlPath: '/', ts: t0 + 11 * 60_000 + 6000, props: { page: 'home', mode: 'back_to_self', experiment: 'ipsteady_promo_ab_r002', arm: 'variant' } },
    );

    const resR002 = evaluateExperiment(r002Spec, eventsByName, windows);
    const guardR002 = resR002.guardrails.find((g: any) => g.id === 'promo_post_tool_engagement')!;
    expect(guardR002.variant.hits).toBe(1);
    expect((guardR002 as any).looseSensitivity.variantHits).toBe(3);

    const retestDiag = resR002.diagnostics.find((d: any) => d.id === 'promo_post_retest')!;
    expect(retestDiag.variant.hits).toBe(1);

    // 单臂 promo_view 附着率：variant=40/40 PASS，对照组 0 违规
    const pvAtt = resR002.gate0.attachmentByEvent.find((a: any) => a.eventName === 'promo_view') as any;
    expect(pvAtt.armScope).toBe('variant_only');
    expect(pvAtt.controlMustBeZero).toBe(true);
    expect(pvAtt.controlViolations).toBe(0);
    expect(pvAtt.status).toBe('PASS');

    // 孤立点击精确检测（支持两臂对照）
    expect((resR002.gate0 as any).promoDiagnostics).toMatchObject({
      totalPromoClicksInControl: 0,
      totalPromoClicksInVariant: 2,
      orphanPromoClickCount: 1,
    });

    // 历史 r001 探索批次保持宽松口径，且不被强加 r002 单臂检查
    const resR001 = evaluateExperiment(r001LegacySpec, eventsByName, windows);
    const guardR001 = resR001.guardrails.find((g: any) => g.id === 'promo_post_tool_engagement')!;
    expect(guardR001.variant.hits).toBe(1); // ht-missing 被计入，ht-strict 与 ht-wrong-arm 属于 r002 被排除
    expect(resR001.gate0.attachmentByEvent.some((a: any) => a.eventName === 'promo_view')).toBe(false);

    // 对照组一旦出现违规 promo_view（哪怕带 11 个自有字段），单臂+归零门禁立刻判 FAIL
    const eventsWithLeak = structuredClone(eventsByName);
    eventsWithLeak.promo_view.push({
      eventId: 'pv-ctrl-leak',
      sessionKey: 'c-0',
      eventName: 'promo_view',
      urlPath: '/',
      ts: t0 + 10 * 60_000 + 3000,
      rawOwnKeyCount: 11,
      props: { promo: 'ipsteady' },
    });
    const resLeak = evaluateExperiment(r002Spec, eventsWithLeak, windows);
    const leakAtt = resLeak.gate0.attachmentByEvent.find((a: any) => a.eventName === 'promo_view') as any;
    expect(leakAtt.controlViolations).toBe(1);
    expect(leakAtt.status).toBe('FAIL');
    expect(resLeak.gate0.status).toBe('GATE_FAIL');
  });

  it('r004 缓存清洗往返 + all_clean_ab 真实管线：保留 scenario_group/region_group/v4，先高后低隔离主指标与 ITT，检出无 enter 带标签点击及 share_modal_open 严格附着', () => {
    const hmacKey = 'c'.repeat(64);
    const websiteId = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
    const cohortScope = '2026-12-promo-r004';
    const t0 = Date.parse('2026-12-22T17:00:00+08:00');
    const windows = computeWindows(t0 + 4 * 3_600_000, t0, 5);
    const basePromoSpec = structuredClone(DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'ipsteady_promo')!);
    const r004Spec = {
      ...basePromoSpec,
      experimentKey: 'ipsteady_promo_ab_r004',
      runId: 'r004',
      triggerMode: 'all_clean_ab',
      cohortScope: '2026-12-promo-r004',
      targetSamplePerArm: 1500,
      t0Iso: '2026-12-22T17:00:00+08:00',
      earliestAssignmentAtIso: '2026-12-22T17:00:00+08:00',
    };

    // 1) cache.mjs 清洗往返：scenario_group、region_group 与 creative v4（及历史 v3）必须完整保留，不被置 [redacted]
    const cleanEnter = sanitizeEventForCache(
      {
        eventId: 'e-1',
        sessionKey: 'raw-sess-1',
        eventName: 'experiment_enter',
        urlPath: '/',
        ts: t0 + 60_000,
        props: {
          experiment: 'ipsteady_promo_ab_r004',
          arm: 'variant',
          viewport: 'desktop',
          scenario_group: 'clean',
          region_group: 'non_cn',
        },
      },
      hmacKey,
      websiteId,
      cohortScope,
    );
    expect(cleanEnter.props).toEqual({
      experiment: 'ipsteady_promo_ab_r004',
      arm: 'variant',
      viewport: 'desktop',
      scenario_group: 'clean',
      region_group: 'non_cn',
    });

    const cleanClickV4 = sanitizeEventForCache(
      {
        eventId: 'c-1',
        sessionKey: 'raw-sess-1',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 90_000,
        props: {
          page: 'home',
          placement: 'after_card',
          promo: 'ipsteady',
          style: 'card',
          scenario: 'clean_price',
          mode: 'self',
          trigger: 'clean_default',
          creative: 'v4',
          destination: 'static_residential',
          after_view: true,
          experiment: 'ipsteady_promo_ab_r004',
          arm: 'variant',
        },
      },
      hmacKey,
      websiteId,
      cohortScope,
    );
    expect(cleanClickV4.props.creative).toBe('v4');
    expect(cleanClickV4.rawOwnKeyCount).toBe(10);

    // 2) 真实统计管线：构造先高分入组后换网触发问题场景、无 enter 带标签点击、以及 share_modal_open
    const eventsByName: Record<string, any[]> = {
      experiment_enter: [],
      scan_result: [],
      promo_view: [],
      promo_click: [],
      home_task_click: [],
      ai_nav_click: [],
      scan_error: [],
      retest_click: [],
      share_modal_open: [],
      tool_result: [],
    };
    for (let i = 0; i < 35; i += 1) {
      const ts = t0 + (10 + i) * 60_000;
      const cSk = `r4-c-${i}`;
      const vSk = `r4-v-${i}`;
      eventsByName.experiment_enter.push(
        { eventId: `r4-ec-${i}`, sessionKey: cSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r004', arm: 'control', viewport: 'desktop', scenario_group: 'clean', region_group: 'non_cn' } },
        { eventId: `r4-ev-${i}`, sessionKey: vSk, eventName: 'experiment_enter', urlPath: '/', ts, props: { experiment: 'ipsteady_promo_ab_r004', arm: 'variant', viewport: 'desktop', scenario_group: 'clean', region_group: 'non_cn' } },
      );
      eventsByName.scan_result.push(
        { eventId: `r4-sc-${i}`, sessionKey: cSk, eventName: 'scan_result', urlPath: '/', ts: ts + 500, props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r004', arm: 'control' } },
        { eventId: `r4-sv-${i}`, sessionKey: vSk, eventName: 'scan_result', urlPath: '/', ts: ts + 500, props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r004', arm: 'variant' } },
      );
      eventsByName.promo_view.push(
        { eventId: `r4-pvc-${i}`, sessionKey: cSk, eventName: 'promo_view', urlPath: '/', ts: ts + 2000, props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', experiment: 'ipsteady_promo_ab_r004', arm: 'control' } },
        { eventId: `r4-pvv-${i}`, sessionKey: vSk, eventName: 'promo_view', urlPath: '/', ts: ts + 2000, props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'static_residential', experiment: 'ipsteady_promo_ab_r004', arm: 'variant' } },
      );
    }

    // variant 会话 r4-v-0 发生 1 次高分点击（计入主指标）；r4-v-1 先高分入组后换网变 blacklist_hit 点击（排除主指标、计入全场景 ITT 次指标）
    eventsByName.promo_click.push(
      {
        eventId: 'r4-pc-clean',
        sessionKey: 'r4-v-0',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 10 * 60_000 + 5000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'static_residential', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm: 'variant' },
      },
      {
        eventId: 'r4-pc-later-issue',
        sessionKey: 'r4-v-1',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 11 * 60_000 + 8000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'blacklist_hit', mode: 'self', trigger: 'blacklist_confirmed', creative: 'v4', destination: 'static_residential', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm: 'variant' },
      },
      // 模拟切 IP 无同键 experiment_enter 但带 r004 标签的点击 -> 必须被 promoDiagnostics 检出
      {
        eventId: 'r4-pc-no-enter',
        sessionKey: 'unentered-ip-hop',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 12 * 60_000 + 5000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'compact', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm: 'control' },
      },
    );
    // share_modal_open 严格附着：仅带 r004 正确臂计入，缺标签不计入
    eventsByName.share_modal_open.push(
      { eventId: 'sh-ok', sessionKey: 'r4-c-0', eventName: 'share_modal_open', urlPath: '/', ts: t0 + 10 * 60_000 + 4000, props: { page: 'home', experiment: 'ipsteady_promo_ab_r004', arm: 'control' } },
      { eventId: 'sh-miss', sessionKey: 'r4-c-1', eventName: 'share_modal_open', urlPath: '/', ts: t0 + 11 * 60_000 + 4000, props: { page: 'home' } },
    );

    const resR004 = evaluateExperiment(r004Spec, eventsByName, windows);
    expect(resR004.primary.variant.hits).toBe(1); // 仅高分 clean_price 计入主指标
    const ittSec = resR004.secondary.find((m: any) => m.id === 'promo_click_any_60m')!;
    expect(ittSec.variant.hits).toBe(2); // 全场景 ITT 保留先高后低
    const shareDiag = resR004.diagnostics.find((d: any) => d.id === 'promo_post_share_open')!;
    expect(shareDiag.control.hits).toBe(1); // 严格匹配剔除 sh-miss
    expect((resR004.gate0 as any).promoIntegrityDiagnostics.labeledClicksWithoutEnterByArm).toEqual({
      control: 1,
      variant: 0,
    });
    expect((resR004.gate0 as any).promoIntegrityDiagnostics.cleanScenarioViewAttachment).toEqual({
      control: { eligible: 35, matched: 35 },
      variant: { eligible: 35, matched: 35 },
    });
    expect((resR004.gate0 as any).runtimeConfigVerified).toBe(false);
  });

  it('r004 P0-4/P0-5 推广诊断严格分层、跨臂/快点/早于入组分离、无效入组拒收、公开 JSON+Markdown 脱敏输出与探索期 runtimeConfig 强校验', () => {
    const t0 = Date.parse('2026-12-22T17:00:00+08:00');
    const windows = computeWindows(t0 + 4 * 3_600_000, t0, 5);
    const basePromoSpec = structuredClone(DEFAULT_EXPERIMENT_SPECS.find((s) => s.id === 'ipsteady_promo')!);
    const r004Spec = {
      ...basePromoSpec,
      experimentKey: 'ipsteady_promo_ab_r004',
      runId: 'r004',
      triggerMode: 'all_clean_ab',
      cohortScope: '2026-12-promo-r004',
      targetSamplePerArm: 1500,
      t0Iso: '2026-12-22T17:00:00+08:00',
      earliestAssignmentAtIso: '2026-12-22T17:00:00+08:00',
    };

    const eventsByName: Record<string, any[]> = {
      experiment_enter: [],
      scan_result: [],
      promo_view: [],
      promo_click: [],
      home_task_click: [],
      ai_nav_click: [],
      scan_error: [],
      retest_click: [],
      share_modal_open: [],
      tool_result: [],
    };

    for (let i = 0; i < 40; i += 1) {
      const ts = t0 + (10 + i) * 60_000;
      for (const arm of ['control', 'variant'] as const) {
        const sk = `${arm}-${i}`;
        eventsByName.experiment_enter.push({
          eventId: `e-${sk}`,
          sessionKey: sk,
          eventName: 'experiment_enter',
          urlPath: '/',
          ts,
          props: { experiment: 'ipsteady_promo_ab_r004', arm, viewport: 'desktop', scenario_group: 'clean', region_group: 'non_cn' },
        });
        eventsByName.scan_result.push({
          eventId: `s-${sk}`,
          sessionKey: sk,
          eventName: 'scan_result',
          urlPath: '/',
          ts: ts + 500,
          props: { page: 'home', mode: 'self', experiment: 'ipsteady_promo_ab_r004', arm },
        });
        eventsByName.promo_view.push({
          eventId: `v-${sk}`,
          sessionKey: sk,
          eventName: 'promo_view',
          urlPath: '/',
          ts: ts + 2000,
          props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: arm === 'control' ? 'pricing' : 'static_residential', experiment: 'ipsteady_promo_ab_r004', arm },
        });
      }
    }

    // 1) 跨臂会话：带标签曝光与点击必须单列在 crossArmExcluded*，绝不混入 labeled*WithoutEnter
    eventsByName.experiment_enter.push(
      { eventId: 'xa-1', sessionKey: 'cross-arm-s', eventName: 'experiment_enter', urlPath: '/', ts: t0 + 15 * 60_000, props: { experiment: 'ipsteady_promo_ab_r004', arm: 'control', viewport: 'desktop', scenario_group: 'clean', region_group: 'non_cn' } },
      { eventId: 'xa-2', sessionKey: 'cross-arm-s', eventName: 'experiment_enter', urlPath: '/', ts: t0 + 16 * 60_000, props: { experiment: 'ipsteady_promo_ab_r004', arm: 'variant', viewport: 'desktop', scenario_group: 'clean', region_group: 'non_cn' } },
    );
    eventsByName.promo_view.push({
      eventId: 'xa-v',
      sessionKey: 'cross-arm-s',
      eventName: 'promo_view',
      urlPath: '/',
      ts: t0 + 16 * 60_000 + 2000,
      props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', experiment: 'ipsteady_promo_ab_r004', arm: 'control' },
    });
    eventsByName.promo_click.push({
      eventId: 'xa-c',
      sessionKey: 'cross-arm-s',
      eventName: 'promo_click',
      urlPath: '/',
      ts: t0 + 16 * 60_000 + 3000,
      props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm: 'control' },
    });

    // 2) 真实无目标 enter 的带标签曝光/点击（各 6 条对照 + 6 条实验，高于 <5 阈值便于公开报告直接断言精确值）
    for (let i = 0; i < 6; i += 1) {
      for (const arm of ['control', 'variant'] as const) {
        eventsByName.promo_view.push({
          eventId: `ne-v-${arm}-${i}`,
          sessionKey: `no-enter-${arm}-${i}`,
          eventName: 'promo_view',
          urlPath: '/',
          ts: t0 + 20 * 60_000 + i * 1000,
          props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', experiment: 'ipsteady_promo_ab_r004', arm },
        });
        eventsByName.promo_click.push({
          eventId: `ne-c-${arm}-${i}`,
          sessionKey: `no-enter-${arm}-${i}`,
          eventName: 'promo_click',
          urlPath: '/',
          ts: t0 + 20 * 60_000 + i * 1000 + 500,
          props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm },
        });
      }
    }

    // 3) 正常 after_view=false 快点（无先行曝光）-> 计入 fastClicksWithoutViewByArm，绝不算 orphanPromoClickCount；
    //    早于入组的点击 -> 计入 preEnterLabeledClicksByArm；无标签无 enter 高分事件 -> 计入 unlabeledClean*
    eventsByName.promo_click.push(
      {
        eventId: 'fast-click-ok',
        sessionKey: 'control-0',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 10 * 60_000 + 500, // 早于 promo_view(ts+2000) 的 1 秒内快点
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', after_view: false, experiment: 'ipsteady_promo_ab_r004', arm: 'control' },
      },
      {
        eventId: 'pre-enter-click',
        sessionKey: 'variant-0',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 10 * 60_000 - 1000, // 早于 firstTs
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'static_residential', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm: 'variant' },
      },
      {
        eventId: 'unlabeled-clean-click',
        sessionKey: 'ghost-unlabeled-sess',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 25 * 60_000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', after_view: true },
      },
    );

    const res = evaluateExperiment(r004Spec, eventsByName, windows);
    const diag = (res.gate0 as any).promoIntegrityDiagnostics;
    expect(diag.labeledViewsWithoutEnterByArm).toEqual({ control: 6, variant: 6 });
    expect(diag.labeledClicksWithoutEnterByArm).toEqual({ control: 6, variant: 6 });
    expect(diag.crossArmExcludedViewsByArm).toEqual({ control: 1, variant: 0 });
    expect(diag.crossArmExcludedClicksByArm).toEqual({ control: 1, variant: 0 });
    expect(diag.fastClicksWithoutViewByArm).toEqual({ control: 1, variant: 0 });
    expect(diag.orphanPromoClickCount).toBe(0);
    expect(diag.orphanAfterViewClicksByArm).toEqual({ control: 0, variant: 0 });
    expect(diag.preEnterLabeledClicksByArm).toEqual({ control: 0, variant: 1 });
    expect(diag.unlabeledCleanClicksWithoutEnter).toBe(1);

    // 4) 公开脱敏 JSON 与 Markdown 必须真实包含 promoIntegrityDiagnostics 且严格执行 <5 小样本抑制（无原始 sessionKey 泄露）
    const rawReport = {
      schemaVersion: 'ab-v5.1',
      demo: false,
      runStatus: 'OK',
      scheduledWindowKey: '2026-12-22-2100',
      revision: 1,
      scheduledRunMs: t0 + 4 * 3_600_000,
      actualRunMs: t0 + 4 * 3_600_000 + 1000,
      windows,
      siteStats: null,
      fetchStats: { requestsUsed: 10, requestBudget: 150 },
      experiments: [res],
    };
    const publicJson = buildSanitizedPublicReport(rawReport) as any;
    const pubGate0 = publicJson.experiments[0].gate0;
    expect(pubGate0.runtimeConfigVerified).toBe(false);
    expect(pubGate0.promoIntegrityDiagnostics.labeledViewsWithoutEnter).toEqual({
      control: 6,
      variant: 6,
      total: 12,
    });
    expect(pubGate0.promoIntegrityDiagnostics.crossArmExcludedClicks).toEqual({
      control: '<5',
      variant: '已抑制',
      total: '<5',
    });
    expect(pubGate0.promoIntegrityDiagnostics.unlabeledCleanClicksWithoutEnter).toBe('<5');
    expect(JSON.stringify(publicJson)).not.toContain('cross-arm-s');
    expect(JSON.stringify(publicJson)).not.toContain('ghost-unlabeled-sess');

    const md = renderExperimentMarkdownReport(rawReport);
    expect(md).toContain('推广链路完整性诊断');
    expect(md).toContain('运行配置核验 `未核验`');
    expect(md).toContain('无入组带标签事件：曝光 对照 6 / 实验 6（合计 12）');
    expect(md).toContain('`after_view=true` 孤立点击 对照 0 / 实验 0（合计 0）');
    expect(md).not.toContain('cross-arm-s');

    // 5) all_clean_ab 注入 scenario_group=issue 入组 -> 拒绝纳入有效分母并触发 GATE_FAIL
    const eventsWithInvalidEnter = structuredClone(eventsByName);
    eventsWithInvalidEnter.experiment_enter.push({
      eventId: 'bad-issue-enter',
      sessionKey: 'issue-sneak-sess',
      eventName: 'experiment_enter',
      urlPath: '/',
      ts: t0 + 30 * 60_000,
      props: { experiment: 'ipsteady_promo_ab_r004', arm: 'variant', viewport: 'desktop', scenario_group: 'issue', region_group: 'non_cn' },
    });
    const resInvalidEnter = evaluateExperiment(r004Spec, eventsWithInvalidEnter, windows);
    expect(resInvalidEnter.sample.cumulativeAll.variant).toBe(40); // 绝不纳入有效分母
    expect((resInvalidEnter.gate0 as any).promoIntegrityDiagnostics.invalidScenarioGroupEnterCount).toBe(1);
    expect(resInvalidEnter.gate0.status).toBe('GATE_FAIL');

    // 6) R3 P0-5：用完整真实启用快照验证 stats.mjs 与发布校验 100% 同步（覆盖 R3 报告全部变异项与三态核验展示）
    const validRuntimeCfg = {
      version: 2,
      updatedAt: '2026-12-22T09:00:00Z',
      experiments: {
        home_mobile: { id: 'home_mobile', runId: '', mode: 'off', trafficPercent: 100, variantRatio: 0.5, ttlDays: 28, control: { showClaude: false, cta: 'a' }, variant: { showClaude: true, cta: 'b' } },
        claude_desktop: { id: 'claude_desktop', runId: '', mode: 'off', trafficPercent: 100, variantRatio: 0.5, ttlDays: 28, control: { explainTerminal: false, cta: 'a', note: '' }, variant: { explainTerminal: true, cta: 'b', note: '' } },
        ipsteady_promo: {
          id: 'ipsteady_promo',
          enabled: true,
          mode: 'ab',
          runId: 'r004',
          triggerMode: 'all_clean_ab',
          trafficPercent: 100,
          variantRatio: 0.5,
          ttlDays: 28,
          control: {
            visible: true,
            href: 'https://ipsteady.com/?c=ipqc',
            style: 'responsive',
            placement: 'after_card',
            copyMode: 'contextual',
            cleanAngle: 'price',
            priceAnchor: '$3.90/月起·本渠道注册新客首单月付首条可享95折',
            headline: '',
            body: '',
            compactBody: '',
            cta: '',
            compactCta: '',
            onlyWhenScoreBelow: 0,
          },
          variant: {
            visible: true,
            href: 'https://ipsteady.com/?c=ipqc',
            style: 'responsive',
            placement: 'after_card',
            copyMode: 'contextual',
            cleanAngle: 'dedicated',
            priceAnchor: '$3.90/月起·本渠道注册新客首单月付首条可享95折',
            headline: '',
            body: '',
            compactBody: '',
            cta: '',
            compactCta: '',
            onlyWhenScoreBelow: 0,
          },
        },
      },
    };
    const resValidRt = evaluateExperiment(r004Spec, eventsByName, windows, { runtimeConfig: validRuntimeCfg });
    expect((resValidRt.gate0 as any).runtimeConfigVerificationStatus).toBe('VERIFIED');
    expect((resValidRt.gate0 as any).runtimeConfigVerified).toBe(true);
    expect(resValidRt.gate0.failReasons).toEqual([]);

    const badRtMutations: Array<{ name: string; fn: (rc: any) => void }> = [
      { name: 'runId=r005', fn: (rc) => { rc.experiments.ipsteady_promo.runId = 'r005'; } },
      { name: '角度反转', fn: (rc) => { rc.experiments.ipsteady_promo.control.cleanAngle = 'dedicated'; rc.experiments.ipsteady_promo.variant.cleanAngle = 'price'; } },
      { name: '缺 triggerMode', fn: (rc) => { delete rc.experiments.ipsteady_promo.triggerMode; } },
      { name: '单臂不可见', fn: (rc) => { rc.experiments.ipsteady_promo.control.visible = false; } },
      { name: '臂级 href 覆盖', fn: (rc) => { rc.experiments.ipsteady_promo.variant.href = 'https://ipsteady.com/pricing?c=ipqc'; } },
      { name: 'A 非结构化 priceAnchor', fn: (rc) => { rc.experiments.ipsteady_promo.control.priceAnchor = '任意长串'; } },
      { name: '两臂旧未限定锚点 $3.9/月起·首单95折', fn: (rc) => { rc.experiments.ipsteady_promo.control.priceAnchor = '$3.9/月起·首单95折'; rc.experiments.ipsteady_promo.variant.priceAnchor = '$3.9/月起·首单95折'; } },
      { name: '两臂零元越界 $0/月起·老客全部包换', fn: (rc) => { rc.experiments.ipsteady_promo.control.priceAnchor = '$0/月起·老客全部包换'; rc.experiments.ipsteady_promo.variant.priceAnchor = '$0/月起·老客全部包换'; } },
      { name: '仅 B 改 $4.50/月起', fn: (rc) => { rc.experiments.ipsteady_promo.variant.priceAnchor = '$4.50/月起'; } },
      { name: 'A 顶层 body 非空', fn: (rc) => { rc.experiments.ipsteady_promo.control.body = '擅自改文案'; } },
      { name: 'B 覆盖 clean_price 标题', fn: (rc) => { rc.experiments.ipsteady_promo.variant.scenarioOverrides = { clean_price: { headline: '覆盖' } }; } },
      { name: 'A onlyWhenScoreBelow=50', fn: (rc) => { rc.experiments.ipsteady_promo.control.onlyWhenScoreBelow = 50; } },
      { name: '仅 B placement=after_todos', fn: (rc) => { rc.experiments.ipsteady_promo.variant.placement = 'after_todos'; } },
      { name: 'ttlDays=1', fn: (rc) => { rc.experiments.ipsteady_promo.ttlDays = 1; } },
    ];
    for (const { name, fn } of badRtMutations) {
      const badRt = structuredClone(validRuntimeCfg);
      fn(badRt);
      const badRes = evaluateExperiment(r004Spec, eventsByName, windows, { runtimeConfig: badRt });
      expect(badRes.gate0.status, name).toBe('GATE_FAIL');
      expect((badRes.gate0 as any).runtimeConfigVerificationStatus, name).toBe('FAILED');
      expect((badRes.gate0 as any).runtimeConfigVerified, name).toBe(false);
      const badMd = renderExperimentMarkdownReport({ ...rawReport, experiments: [badRes] });
      expect(badMd, name).toContain('运行配置核验 `校验失败`');
      expect(badMd, name).not.toContain('运行配置核验 `已核验`');
    }

    // 7) R3 P1-2：跨表互补抑制（41 全场景匹配 vs 40 高分匹配 -> 差值 1 -> 抑制 inWindowMatchedClicks）+ after_view 缺失归未知 + 残缺标签单列
    const crossTableEvents = structuredClone(eventsByName);
    crossTableEvents.promo_click = [];
    for (let i = 0; i < 40; i += 1) {
      const ts = t0 + (10 + i) * 60_000 + 3000;
      for (const arm of ['control', 'variant'] as const) {
        crossTableEvents.promo_click.push({
          eventId: `ct-${arm}-${i}`,
          sessionKey: `${arm}-${i}`,
          eventName: 'promo_click',
          urlPath: '/',
          ts,
          props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: arm === 'control' ? 'pricing' : 'static_residential', after_view: true, experiment: 'ipsteady_promo_ab_r004', arm },
        });
      }
    }
    // 对照组多 1 条问题场景匹配点击（使全场景 41 vs 高分 40 差值为 1）+ 1 条 after_view 缺失无先行曝光点击 + 1 条残缺标签高分无入组点击
    crossTableEvents.promo_click.push(
      {
        eventId: 'ct-issue-1',
        sessionKey: 'control-0',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 10 * 60_000 + 4000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'blacklist_hit', mode: 'self', trigger: 'blacklist_confirmed', creative: 'v4', destination: 'static_residential', after_view: undefined, experiment: 'ipsteady_promo_ab_r004', arm: 'control' },
      },
      {
        eventId: 'ct-malformed',
        sessionKey: 'ghost-partial-label',
        eventName: 'promo_click',
        urlPath: '/',
        ts: t0 + 15 * 60_000,
        props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing', experiment: 'ipsteady_promo_ab_r004' },
      },
    );
    const ctRes = evaluateExperiment(r004Spec, crossTableEvents, windows);
    expect((ctRes.gate0 as any).promoIntegrityDiagnostics.unknownAfterViewClicksWithoutViewByArm).toEqual({
      control: 1,
      variant: 0,
    });
    expect((ctRes.gate0 as any).promoIntegrityDiagnostics.orphanAfterViewClicksByArm).toEqual({
      control: 0,
      variant: 0,
    });
    expect((ctRes.gate0 as any).promoIntegrityDiagnostics.malformedLabelCleanClicksWithoutEnter).toBe(1);
    const ctPub = buildSanitizedPublicReport({ ...rawReport, experiments: [ctRes] }) as any;
    expect(ctPub.experiments[0].gate0.promoIntegrityDiagnostics.inWindowMatchedClicks).toEqual({
      control: '已抑制',
      variant: '已抑制',
      total: '已抑制',
    });
    const ctMd = renderExperimentMarkdownReport({ ...rawReport, experiments: [ctRes] });
    expect(ctMd).toContain('`after_view` 未知/缺失');
    expect(ctMd).toContain('残缺标签曝光');
  });

  it('P1（home_mobile r002）缓存清洗与统计闭环：保留 tool_action(header/tools_menu) 与 boost_scan_done(origin=live)，主指标对同会话双完成严格去重', () => {
    const t0 = Date.parse('2026-12-24T12:00:00+08:00');
    const windows = computeWindows(t0 + 3 * 3_600_000, t0);
    const hmacKey = 'c'.repeat(64);
    const cleanedHeader = sanitizeEventForCache(
      {
        eventId: 'p1-nav',
        sessionId: 'sess-1',
        eventName: 'tool_action',
        urlPath: '/',
        createdAt: t0 + 10_000,
        props: {
          tool: 'residential-ip-check',
          action: 'header',
          from: 'home',
          experiment: 'home_mobile_ab_r002',
          arm: 'variant',
        },
      },
      hmacKey,
    );
    expect(cleanedHeader?.props).toMatchObject({
      tool: 'residential-ip-check',
      action: 'header',
      from: 'home',
      experiment: 'home_mobile_ab_r002',
      arm: 'variant',
    });

    const cleanedBoost = sanitizeEventForCache(
      {
        eventId: 'p1-boost',
        sessionId: 'sess-1',
        eventName: 'boost_scan_done',
        urlPath: '/network-boost',
        createdAt: t0 + 20_000,
        props: {
          origin: 'live',
          tier: 'good',
          experiment: 'home_mobile_ab_r002',
          arm: 'variant',
        },
      },
      hmacKey,
    );
    expect(cleanedBoost?.props).toMatchObject({
      origin: 'live',
      experiment: 'home_mobile_ab_r002',
      arm: 'variant',
    });

    const p1Spec = {
      id: 'home_mobile',
      name: 'P1 手机顶栏',
      experimentKey: 'home_mobile_ab_r002',
      runId: 'r002',
      runType: 'exploratory',
      cohortScope: 'p1-test',
      variantRatio: 0.5,
      entryPath: '/',
      t0Iso: new Date(t0).toISOString(),
      earliestAssignmentAtIso: new Date(t0).toISOString(),
      assignmentTtlHours: 672,
      cacheRetentionDays: 35,
      minDurationHours: 168,
      maxDurationHours: 336,
      targetSamplePerArm: 4987,
      attributionWindowMs: 3_600_000,
      attachmentChecks: [{ eventName: 'tool_action', urlPath: '/' }],
      fastSignals: [
        {
          id: 'header_residential_click',
          label: '顶栏点住宅 IP',
          direction: 'higher_is_better',
          denominator: 'entered_sessions',
          decisionRole: 'fast_signal',
          successPredicate: {
            urlPath: '/',
            eventName: 'tool_action',
            where: { tool: 'residential-ip-check', action: 'header' },
          },
        },
      ],
      primary: {
        id: 'p1_res_or_boost_complete_60m',
        label: '60m 内完成住宅自检或真实网络体检（去重）',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        minimumBusinessLift: 0.015,
        minimumSamplePerArm: 4987,
        minimumExposureHours: 168,
        baselineRate: 0.07,
        decisionRole: 'primary',
        successPredicate: {
          anyOf: [
            {
              eventName: 'tool_result',
              where: { tool: 'residential-ip-check', mode: 'self', state: 'ready' },
            },
            {
              eventName: 'boost_scan_done',
              where: { origin: 'live' },
            },
          ],
        },
      },
      secondary: [],
      guardrails: [],
      diagnostics: [],
    };

    const eventsByName: Record<string, TestEvent[]> = {
      experiment_enter: [
        { eventId: 'e-c1', sessionKey: 'c1', eventName: 'experiment_enter', urlPath: '/', ts: t0 + 1000, props: { experiment: 'home_mobile_ab_r002', arm: 'control' } },
        { eventId: 'e-v1', sessionKey: 'v1', eventName: 'experiment_enter', urlPath: '/', ts: t0 + 1000, props: { experiment: 'home_mobile_ab_r002', arm: 'variant' } },
        { eventId: 'e-v2', sessionKey: 'v2', eventName: 'experiment_enter', urlPath: '/', ts: t0 + 1000, props: { experiment: 'home_mobile_ab_r002', arm: 'variant' } },
      ],
      tool_action: [
        { eventId: 'ta-v1', sessionKey: 'v1', eventName: 'tool_action', urlPath: '/', ts: t0 + 5000, props: { tool: 'residential-ip-check', action: 'header', from: 'home', experiment: 'home_mobile_ab_r002', arm: 'variant' } },
      ],
      tool_result: [
        // v1 同时完成了住宅自检与真实网络体检，主指标必须只计 1 次！
        { eventId: 'tr-v1', sessionKey: 'v1', eventName: 'tool_result', urlPath: '/residential-ip-check', ts: t0 + 15000, props: { tool: 'residential-ip-check', mode: 'self', state: 'ready', experiment: 'home_mobile_ab_r002', arm: 'variant' } },
      ],
      boost_scan_done: [
        { eventId: 'bs-v1', sessionKey: 'v1', eventName: 'boost_scan_done', urlPath: '/network-boost', ts: t0 + 30000, props: { origin: 'live', experiment: 'home_mobile_ab_r002', arm: 'variant' } },
        { eventId: 'bs-c1', sessionKey: 'c1', eventName: 'boost_scan_done', urlPath: '/network-boost', ts: t0 + 30000, props: { origin: 'live', experiment: 'home_mobile_ab_r002', arm: 'control' } },
      ],
    };

    const res = evaluateExperiment(p1Spec, eventsByName, windows);
    expect(res.primary.control).toMatchObject({ hits: 1, total: 1 });
    expect(res.primary.variant).toMatchObject({ hits: 1, total: 2 });
    expect(res.fastSignals[0].variant).toMatchObject({ hits: 1, total: 2 });

    // 12 小时周期（09:55 / 21:55）槽位对齐及 3h->12h 历史水位平滑衔接
    const slot0955 = Date.parse('2026-12-24T09:55:00+08:00');
    const slot2155 = Date.parse('2026-12-24T21:55:00+08:00');
    const prev2155 = Date.parse('2026-12-23T21:55:00+08:00');
    expect(floorToScheduledSlotUtc8(Date.parse('2026-12-24T17:15:00+08:00'), 12)).toBe(slot0955);
    expect(floorToScheduledSlotUtc8(Date.parse('2026-12-24T22:00:00+08:00'), 12)).toBe(slot2155);
    expect(floorToScheduledSlotUtc8(Date.parse('2026-12-24T08:30:00+08:00'), 12)).toBe(prev2155);

    // 历史 3h 水位停在 12:55，切到 12h 周期后在 21:55 仅生成 1 份 21:55 窗口（不补吐 15:55 / 18:55 碎报告）
    const legacyWatermark1255 = Date.parse('2026-12-24T12:55:00+08:00');
    expect(
      listScheduledWindowsToRun(legacyWatermark1255, slot2155, t0, { intervalHours: 12 }),
    ).toEqual([slot2155]);
    expect(
      computeContiguousWatermarkMs(
        {
          contiguousCompletedWatermarkMs: legacyWatermark1255,
          snapshots: [{ scheduledRunMs: slot2155, runStatus: 'OK', dataIntegrityOk: true }],
        },
        t0,
        { intervalHours: 12 },
      ),
    ).toBe(slot2155);

    const w12 = computeWindows(slot2155, t0, 5, 12);
    expect(w12.windowHours).toBe(12);
  });

  it('C1（ipsteady_promo r006 / ai_risk_ab）：严格校验 scenario_group=issue、线上配置核验 VERIFIED/FAILED、非目标 clean_price 零误报', () => {
    const t0 = Date.parse('2026-12-25T01:30:00+08:00');
    const scheduled = Date.parse('2026-12-25T09:55:00+08:00');
    const windows = computeWindows(scheduled, t0, 5, 12);

    const c1Spec = {
      id: 'ipsteady_promo',
      name: 'C1：AI 页广告按钮改选型表',
      experimentKey: 'ipsteady_promo_ab_r006',
      runId: 'r006',
      runType: 'exploratory',
      attributionMode: 'strict',
      triggerMode: 'ai_risk_ab',
      cohortScope: '2026-12-promo-c1-r006',
      identityStatus: 'UNVERIFIED',
      aaGatePassed: false,
      variantRatio: 0.5,
      interimKillCalibrated: false,
      decisionEnabled: false,
      canShip: false,
      canStatisticalKill: false,
      surface: '中文 /claude、/chatgpt、/gemini 命中 ai_risk 的报告',
      entryPath: '',
      entryPaths: ['/claude', '/chatgpt', '/gemini'],
      t0Iso: '2026-12-25T01:30:00+08:00',
      earliestAssignmentAtIso: '2026-12-25T01:30:00+08:00',
      assignmentTtlHours: 672,
      cacheRetentionDays: 35,
      minDurationHours: 168,
      maxDurationHours: 336,
      targetSamplePerArm: 3826,
      attributionWindowMs: 3_600_000,
      expectedCoreEvents: ['promo_view'],
      attachmentChecks: [
        { eventName: 'promo_view', armScope: 'both', controlMustBeZero: false },
        { eventName: 'promo_click', armScope: 'both', controlMustBeZero: false },
      ],
      fastSignals: [
        {
          id: 'promo_view_ai_risk_ipsteady',
          label: 'AI 问题场景有效曝光率',
          direction: 'higher_is_better',
          denominator: 'entered_sessions',
          decisionRole: 'fast_signal',
          successPredicate: {
            eventName: 'promo_view',
            where: { promo: 'ipsteady', scenario: 'ai_risk' },
          },
        },
      ],
      primary: {
        id: 'promo_click_ai_risk_after_view_60m',
        label: '60m 内 ai_risk 有效曝光后点击率',
        direction: 'higher_is_better',
        denominator: 'matured_entered_sessions',
        minimumBusinessLift: 0.01,
        minimumSamplePerArm: 3826,
        minimumExposureHours: 168,
        baselineRate: 0.02,
        decisionRole: 'primary',
        successPredicate: {
          eventName: 'promo_click',
          where: { promo: 'ipsteady', after_view: true, scenario: 'ai_risk' },
        },
      },
      secondary: [],
      guardrails: [],
      diagnostics: [
        {
          id: 'promo_click_claude_ai_risk',
          label: '分页面点击：/claude',
          direction: 'higher_is_better',
          denominator: 'matured_entered_sessions',
          decisionRole: 'diagnostic',
          successPredicate: {
            eventName: 'promo_click',
            where: { promo: 'ipsteady', page: 'claude', scenario: 'ai_risk' },
          },
        },
        {
          id: 'promo_click_mobile_compact',
          label: '分端点击：移动端紧凑条',
          direction: 'higher_is_better',
          denominator: 'matured_entered_sessions',
          decisionRole: 'diagnostic',
          successPredicate: {
            eventName: 'promo_click',
            where: { promo: 'ipsteady', style: 'compact', scenario: 'ai_risk' },
          },
        },
      ],
    };

    const validRuntimeConfig = {
      version: 9,
      updatedAt: '2026-12-25T01:30:00+08:00',
      experiments: {
        ipsteady_promo: {
          id: 'ipsteady_promo',
          runId: 'r006',
          enabled: true,
          mode: 'ab',
          triggerMode: 'ai_risk_ab',
          trafficPercent: 100,
          variantRatio: 0.5,
          ttlDays: 28,
          control: {
            visible: true,
            href: 'https://ipsteady.com/?c=ipqc',
            headline: '',
            body: '',
            compactBody: '',
            cta: '',
            compactCta: '',
            style: 'responsive',
            placement: 'after_card',
            copyMode: 'contextual',
            cleanAngle: 'price',
            priceAnchor: '$3.90/月起·本渠道注册新客首单月付首条可享95折',
            onlyWhenScoreBelow: 0,
          },
          variant: {
            visible: true,
            href: 'https://ipsteady.com/?c=ipqc',
            headline: '',
            body: '',
            compactBody: '',
            cta: '',
            compactCta: '',
            style: 'responsive',
            placement: 'after_card',
            copyMode: 'contextual',
            cleanAngle: 'price',
            priceAnchor: '$3.90/月起·本渠道注册新客首单月付首条可享95折',
            scenarioOverrides: {
              ai_risk: {
                cta: '查看 AI 线路选型表',
                compactCta: '看线路选型',
              },
            },
            onlyWhenScoreBelow: 0,
          },
        },
      },
    };

    const events: Record<string, TestEvent[]> = {
      experiment_enter: [
        { eventId: 'e1', sessionKey: 'c1', eventName: 'experiment_enter', urlPath: '/claude', ts: t0 + 1000, props: { experiment: 'ipsteady_promo_ab_r006', arm: 'control', scenario_group: 'issue', viewport: 'desktop' } },
        { eventId: 'e2', sessionKey: 'v1', eventName: 'experiment_enter', urlPath: '/claude', ts: t0 + 1000, props: { experiment: 'ipsteady_promo_ab_r006', arm: 'variant', scenario_group: 'issue', viewport: 'mobile' } },
        // 非法 clean 入组必须被剔除
        { eventId: 'e3', sessionKey: 'bad-clean', eventName: 'experiment_enter', urlPath: '/claude', ts: t0 + 1000, props: { experiment: 'ipsteady_promo_ab_r006', arm: 'variant', scenario_group: 'clean', viewport: 'desktop' } },
      ],
      promo_view: [
        { eventId: 'pv1', sessionKey: 'c1', eventName: 'promo_view', urlPath: '/claude', ts: t0 + 3000, props: { page: 'claude', placement: 'after_availability', promo: 'ipsteady', style: 'card', scenario: 'ai_risk', mode: 'self', trigger: 'ai_network', creative: 'v4', destination: 'use_cases_ai', experiment: 'ipsteady_promo_ab_r006', arm: 'control' } },
        { eventId: 'pv2', sessionKey: 'v1', eventName: 'promo_view', urlPath: '/claude', ts: t0 + 3000, props: { page: 'claude', placement: 'after_availability', promo: 'ipsteady', style: 'compact', scenario: 'ai_risk', mode: 'self', trigger: 'ai_network', creative: 'v4', destination: 'use_cases_ai', experiment: 'ipsteady_promo_ab_r006', arm: 'variant' } },
        // 首页高分无标签基线曝光不应误记为目标场景无标签
        { eventId: 'pv-base', sessionKey: 'other-home', eventName: 'promo_view', urlPath: '/', ts: t0 + 4000, props: { page: 'home', placement: 'after_card', promo: 'ipsteady', style: 'card', scenario: 'clean_price', mode: 'self', trigger: 'clean_default', creative: 'v4', destination: 'pricing' } },
      ],
      promo_click: [
        { eventId: 'pc2', sessionKey: 'v1', eventName: 'promo_click', urlPath: '/claude', ts: t0 + 8000, props: { page: 'claude', placement: 'after_availability', promo: 'ipsteady', style: 'compact', scenario: 'ai_risk', mode: 'self', trigger: 'ai_network', creative: 'v4', destination: 'use_cases_ai', after_view: true, experiment: 'ipsteady_promo_ab_r006', arm: 'variant' } },
      ],
    };

    const res = evaluateExperiment(c1Spec, events, windows, { runtimeConfig: validRuntimeConfig });
    expect(res.gate0.runtimeConfigVerificationStatus).toBe('VERIFIED');
    expect(res.sample.cumulativeMatured).toMatchObject({ control: 1, variant: 1 });
    expect(res.primary.control.hits).toBe(0);
    expect(res.primary.variant.hits).toBe(1);
    expect(res.diagnostics[0].variant.hits).toBe(1);
    expect(res.diagnostics[1].variant.hits).toBe(1);
    expect(res.gate0.promoIntegrityDiagnostics.invalidScenarioGroupEnterCount).toBe(1);
    expect(res.gate0.promoIntegrityDiagnostics.unlabeledCleanViewsWithoutEnter).toBe(0);

    // 篡改线上 B 臂按钮文案必须判 FAILED
    const badRuntime = structuredClone(validRuntimeConfig);
    badRuntime.experiments.ipsteady_promo.variant.scenarioOverrides.ai_risk.cta = '错文案';
    const resBad = evaluateExperiment(c1Spec, events, windows, { runtimeConfig: badRuntime });
    expect(resBad.gate0.runtimeConfigVerificationStatus).toBe('FAILED');
  });

  it('promo_view restored_cache 经 normalizePivotRow -> sanitizeEventForCache 零 [redacted]、rawOwnKeyCount=10 合格且非法值仍拦截', () => {
    const hmacKey = 'a'.repeat(64);
    const pivotRowTrue = normalizePivotRow({
      eventId: 'pv-rc-true',
      sessionId: 'raw-session-alpha',
      eventName: 'promo_view',
      urlPath: '/',
      createdAt: '2026-12-25T08:10:00.000Z',
      propertyKeys: [
        'page',
        'placement',
        'promo',
        'style',
        'scenario',
        'mode',
        'trigger',
        'creative',
        'destination',
        'restored_cache',
        'experiment',
        'arm',
      ],
      propertyValues: [
        'home',
        'after_card',
        'ipsteady',
        'card',
        'clean_price',
        'self',
        'clean_default',
        'v4',
        'pricing',
        'true',
        'ipsteady_promo_ab_r006',
        'variant',
      ],
    });
    const cleanedTrue = sanitizeEventForCache(
      pivotRowTrue,
      hmacKey,
      'caf6bfa6-55ae-4fb9-b425-40d06dad12b7',
      'test-scope',
    );
    expect(cleanedTrue.rawOwnKeyCount).toBe(10);
    expect(cleanedTrue.props.restored_cache).toBe(true);
    expect(Object.values(cleanedTrue.props)).not.toContain('[redacted]');
    expect(Object.keys(cleanedTrue.props)).toHaveLength(12);

    const cleanedFalse = sanitizeEventForCache(
      { ...pivotRowTrue, eventId: 'pv-rc-false', props: { ...pivotRowTrue.props, restored_cache: false } },
      hmacKey,
      'caf6bfa6-55ae-4fb9-b425-40d06dad12b7',
      'test-scope',
    );
    expect(cleanedFalse.props.restored_cache).toBe(false);
    expect(Object.values(cleanedFalse.props)).not.toContain('[redacted]');

    // 非法值（IP / 任意字符串）仍严格脱敏为 [redacted]
    expect(sanitizeCachedPropValue('true', 'restored_cache')).toBe(true);
    expect(sanitizeCachedPropValue('false', 'restored_cache')).toBe(false);
    expect(sanitizeCachedPropValue('1.2.3.4', 'restored_cache')).toBe('[redacted]');
    expect(sanitizeCachedPropValue('yes', 'restored_cache')).toBe('[redacted]');
  });

  it('广告 CTR 双口径监控快照：Session 去重 CTR / Event CTR、restored_cache 拆分、单会话刷点对照与严格 <5 脱敏', () => {
    const startMs = Date.parse('2026-12-25T12:00:00+08:00');
    const endMs = Date.parse('2026-12-25T15:00:00+08:00');

    const promoViews: any[] = [];
    const promoClicks: any[] = [];

    // 首页 '/'：20 个新鲜曝光会话（各 1 次）+ 10 个 10m 缓存恢复曝光会话（各 2 次曝光）+ 5 个历史未标记旧曝光会话
    for (let i = 0; i < 20; i += 1) {
      promoViews.push({
        eventId: `hv-fresh-${i}`,
        sessionKey: `home-fresh-${i}`,
        eventName: 'promo_view',
        urlPath: '/',
        ts: startMs + (i + 1) * 1000,
        props: { page: 'home', promo: 'ipsteady', restored_cache: false },
      });
    }
    for (let i = 0; i < 10; i += 1) {
      promoViews.push(
        {
          eventId: `hv-cache-${i}-a`,
          sessionKey: `home-cache-${i}`,
          eventName: 'promo_view',
          urlPath: '/',
          ts: startMs + 30_000 + i * 1000,
          props: { page: 'home', promo: 'ipsteady', restored_cache: true },
        },
        {
          eventId: `hv-cache-${i}-b`,
          sessionKey: `home-cache-${i}`,
          eventName: 'promo_view',
          urlPath: '/',
          ts: startMs + 60_000 + i * 1000,
          props: { page: 'home', promo: 'ipsteady', restored_cache: true },
        },
      );
    }
    for (let i = 0; i < 5; i += 1) {
      promoViews.push({
        eventId: `hv-legacy-${i}`,
        sessionKey: `home-legacy-${i}`,
        eventName: 'promo_view',
        urlPath: '/',
        ts: startMs + 90_000 + i * 1000,
        props: { page: 'home', promo: 'ipsteady' },
      });
    }
    // 非首页 '/claude'：10 个新鲜曝光会话 + 5 个缓存曝光会话 + 5 个历史未标记会话
    for (let i = 0; i < 10; i += 1) {
      promoViews.push({
        eventId: `cv-fresh-${i}`,
        sessionKey: `claude-fresh-${i}`,
        eventName: 'promo_view',
        urlPath: '/claude',
        ts: startMs + 100_000 + i * 1000,
        props: { page: 'claude', promo: 'ipsteady', restored_cache: false },
      });
    }
    for (let i = 0; i < 5; i += 1) {
      promoViews.push({
        eventId: `cv-cache-${i}`,
        sessionKey: `claude-cache-${i}`,
        eventName: 'promo_view',
        urlPath: '/claude',
        ts: startMs + 120_000 + i * 1000,
        props: { page: 'claude', promo: 'ipsteady', restored_cache: true },
      });
      promoViews.push({
        eventId: `cv-legacy-${i}`,
        sessionKey: `claude-legacy-${i}`,
        eventName: 'promo_view',
        urlPath: '/claude',
        ts: startMs + 130_000 + i * 1000,
        props: { page: 'claude', promo: 'ipsteady' },
      });
    }
    // 窗口外事件（ts === endMs 右闭界外 & ts < startMs）及重复 eventId 必须被严格排除
    promoViews.push(
      { eventId: 'hv-fresh-0', sessionKey: 'home-fresh-0', eventName: 'promo_view', urlPath: '/', ts: startMs + 1000, props: { restored_cache: false } },
      { eventId: 'hv-out-end', sessionKey: 'out-end', eventName: 'promo_view', urlPath: '/', ts: endMs, props: { restored_cache: false } },
      { eventId: 'hv-out-before', sessionKey: 'out-before', eventName: 'promo_view', urlPath: '/', ts: startMs - 1, props: { restored_cache: false } },
    );

    // 首页点击：6 个正常会话各 1 次 + 1 个刷点会话连点 10 次（>=4 次）-> 共 7 个点击会话 / 16 次点击，剔除刷点后 6 次
    for (let i = 0; i < 6; i += 1) {
      promoClicks.push({
        eventId: `hc-norm-${i}`,
        sessionKey: `home-fresh-${i}`,
        eventName: 'promo_click',
        urlPath: '/',
        ts: startMs + 200_000 + i * 1000,
        props: { page: 'home', promo: 'ipsteady', after_view: true },
      });
    }
    for (let j = 0; j < 10; j += 1) {
      promoClicks.push({
        eventId: `hc-burst-${j}`,
        sessionKey: 'home-burst-bot-secret-id',
        eventName: 'promo_click',
        urlPath: '/',
        ts: startMs + 250_000 + j * 1000,
        props: { page: 'home', promo: 'ipsteady', after_view: true },
      });
    }
    // 非首页点击：5 个正常会话各 1 次
    for (let i = 0; i < 5; i += 1) {
      promoClicks.push({
        eventId: `cc-norm-${i}`,
        sessionKey: `claude-fresh-${i}`,
        eventName: 'promo_click',
        urlPath: '/claude',
        ts: startMs + 300_000 + i * 1000,
        props: { page: 'claude', promo: 'ipsteady', after_view: true },
      });
    }

    const snap = buildPromoHealthSnapshot(
      { promo_view: promoViews, promo_click: promoClicks },
      { startMs, endMs },
    );
    expect(snap.burstClickThreshold).toBe(DEFAULT_PROMO_BURST_CLICK_THRESHOLD);

    // 首页：曝光事件 20+20+5=45，曝光会话 20+10+5=35；点击事件 16，点击会话 7
    expect(snap.home.viewEvents).toBe(45);
    expect(snap.home.viewSessions).toBe(35);
    expect(snap.home.clickEvents).toBe(16);
    expect(snap.home.clickSessions).toBe(7);
    expect(snap.home.eventCtr).toBeCloseTo(16 / 45, 6);
    expect(snap.home.sessionCtr).toBeCloseTo(7 / 35, 6);
    expect(snap.home.restoredCacheBreakdown.hasRestoredCacheField).toBe(true);
    expect(snap.home.restoredCacheBreakdown.fresh.events).toBe(20);
    expect(snap.home.restoredCacheBreakdown.cached.events).toBe(20);
    expect(snap.home.restoredCacheBreakdown.unknown.events).toBe(5);
    expect(snap.home.burstClicks.burstSessions).toBe(1);
    expect(snap.home.burstClicks.burstClickEvents).toBe(10);
    expect(snap.home.burstClicks.filteredClickEvents).toBe(6);
    expect(snap.home.burstClicks.filteredEventCtr).toBeCloseTo(6 / 45, 6);

    // 全站：曝光事件 45+20=65，曝光会话 35+20=55；点击事件 16+5=21，点击会话 7+5=12
    expect(snap.siteWide.viewEvents).toBe(65);
    expect(snap.siteWide.viewSessions).toBe(55);
    expect(snap.siteWide.clickEvents).toBe(21);
    expect(snap.siteWide.clickSessions).toBe(12);
    expect(snap.siteWide.eventCtr).toBeCloseTo(21 / 65, 6);
    expect(snap.siteWide.sessionCtr).toBeCloseTo(12 / 55, 6);
    expect(snap.siteWide.burstClicks.burstSessions).toBe(1);
    expect(snap.siteWide.burstClicks.burstClickEvents).toBe(10);
    expect(snap.siteWide.burstClicks.filteredClickEvents).toBe(11);
    expect(snap.siteWide.burstClicks.filteredEventCtr).toBeCloseTo(11 / 65, 6);

    // 公开脱敏：burstSessions=1 必须被抑制为 '<5'；但因 burstClickEvents=10>=8 且 filteredClickEvents>=5，剔除后 CTR 可安全展示；绝不泄露 sessionKey
    const pub = redactPromoHealthSnapshotForPublic(snap)!;
    expect(pub).not.toBeNull();
    expect(pub.home.burstClicks.burstSessions).toBe('<5');
    expect(pub.home.burstClicks.burstClickEvents).toBe(10);
    expect(pub.home.burstClicks.filteredClickEvents).toBe(6);
    expect(pub.home.burstClicks.filteredEventCtr).toBeCloseTo(6 / 45, 6);
    expect(pub.siteWide.burstClicks.burstSessions).toBe('<5');
    expect(pub.siteWide.burstClicks.filteredEventCtr).toBeCloseTo(11 / 65, 6);
    expect(JSON.stringify(pub)).not.toContain('home-burst-bot-secret-id');

    // 渲染 Markdown 报告：包含双口径表、缓存拆分、刷点对照且无明文 sessionKey
    const windows = computeWindows(endMs + 5 * 60_000, startMs, 5, 3);
    const md = renderExperimentMarkdownReport({
      schemaVersion: 'ab-v5.1',
      demo: false,
      runStatus: 'OK',
      scheduledWindowKey: '2026-12-25-1505',
      revision: 1,
      scheduledRunMs: endMs + 5 * 60_000,
      actualRunMs: endMs + 6 * 60_000,
      windows,
      siteStats: { visits: 200, visitors: 180, pageviews: 420 },
      promoHealth: snap,
      fetchStats: { requestsUsed: 10, requestBudget: 150 },
      experiments: [],
    });
    expect(md).toContain('站内基础流量与广告健康快照');
    expect(md).toContain('Session 去重 CTR');
    expect(md).toContain('Event CTR');
    expect(md).toContain('12/55 (21.82%)');
    expect(md).toContain('21/65 (32.31%)');
    expect(md).toContain('7/35 (20.00%)');
    expect(md).toContain('16/45 (35.56%)');
    expect(md).toContain('刷点 <5 会话 / 10 次 · 剔除后 11/65 (16.92%)');
    expect(md).toContain('刷点 <5 会话 / 10 次 · 剔除后 6/45 (13.33%)');
    expect(md).not.toContain('home-burst-bot-secret-id');

    // 严格 <5 小样本与跨切片相减 + 鸽笼反推抑制校验：
    // 1) 全站比首页多 2 次非首页曝光（60 - 58 = 2 < 5）-> 首页 viewEvents 与 eventCtr 必被二次抑制
    // 2) 1 个刷点会话仅点击 5 次（5 < 2*4 = 8，若公布 5 次可反推出刷点会话必为 1）-> burstClickEvents 与 filteredEventCtr 必被抑制
    // 3) 缓存恢复曝光仅 2 条（<5）-> fresh 曝光同步二次抑制，防止 60 - 58 = 2 反推
    const leakyViews: any[] = [];
    const leakyClicks: any[] = [];
    for (let i = 0; i < 56; i += 1) {
      leakyViews.push({
        eventId: `lv-h-f-${i}`,
        sessionKey: `lh-f-${i}`,
        eventName: 'promo_view',
        urlPath: '/',
        ts: startMs + 1000 + i,
        props: { restored_cache: false },
      });
    }
    for (let i = 0; i < 2; i += 1) {
      leakyViews.push({
        eventId: `lv-h-c-${i}`,
        sessionKey: `lh-c-${i}`,
        eventName: 'promo_view',
        urlPath: '/',
        ts: startMs + 2000 + i,
        props: { restored_cache: true },
      });
      leakyViews.push({
        eventId: `lv-nh-${i}`,
        sessionKey: `lnh-${i}`,
        eventName: 'promo_view',
        urlPath: '/claude',
        ts: startMs + 3000 + i,
        props: { restored_cache: false },
      });
    }
    for (let i = 0; i < 6; i += 1) {
      leakyClicks.push({
        eventId: `lc-n-${i}`,
        sessionKey: `lh-f-${i}`,
        eventName: 'promo_click',
        urlPath: '/',
        ts: startMs + 5000 + i,
        props: { after_view: true },
      });
    }
    for (let j = 0; j < 5; j += 1) {
      leakyClicks.push({
        eventId: `lc-b-${j}`,
        sessionKey: 'single-pigeonhole-bot',
        eventName: 'promo_click',
        urlPath: '/',
        ts: startMs + 6000 + j,
        props: { after_view: true },
      });
    }
    const leakySnap = buildPromoHealthSnapshot(
      { promo_view: leakyViews, promo_click: leakyClicks },
      { startMs, endMs },
    );
    const leakyPub = redactPromoHealthSnapshotForPublic(leakySnap)!;
    expect(leakyPub).not.toBeNull();
    expect(leakyPub.siteWide.viewEvents).toBe(60);
    expect(leakyPub.home.viewEvents).toBe('已抑制');
    expect(leakyPub.home.eventCtr).toBeNull();
    expect(leakyPub.siteWide.restoredCacheBreakdown.cached.events).toBe('<5');
    expect(leakyPub.siteWide.restoredCacheBreakdown.fresh.events).toBe('已抑制');
    expect(leakyPub.siteWide.restoredCacheBreakdown.fresh.eventShare).toBeNull();
    expect(leakyPub.siteWide.burstClicks.burstSessions).toBe('<5');
    expect(leakyPub.siteWide.burstClicks.burstClickEvents).toBe('已抑制');
    expect(leakyPub.siteWide.burstClicks.filteredEventCtr).toBeNull();

    // 历史纯无 restored_cache 字段场景：不误归类为 fresh 或 cached
    const legacyViews = Array.from({ length: 10 }, (_, i) => ({
      eventId: `leg-${i}`,
      sessionKey: `leg-s-${i}`,
      eventName: 'promo_view',
      urlPath: '/',
      ts: startMs + 1000 + i,
      props: { page: 'home', promo: 'ipsteady' },
    }));
    const legacySnap = buildPromoHealthSnapshot(
      { promo_view: legacyViews, promo_click: [] },
      { startMs, endMs },
    );
    expect(legacySnap.siteWide.restoredCacheBreakdown.hasRestoredCacheField).toBe(false);
    expect(legacySnap.siteWide.restoredCacheBreakdown.fresh.events).toBe(0);
    expect(legacySnap.siteWide.restoredCacheBreakdown.cached.events).toBe(0);
    expect(legacySnap.siteWide.restoredCacheBreakdown.unknown.events).toBe(10);
    const legacyMd = renderExperimentMarkdownReport({
      schemaVersion: 'ab-v5.1',
      demo: false,
      runStatus: 'OK',
      scheduledWindowKey: '2026-12-25-1505',
      revision: 1,
      scheduledRunMs: endMs + 5 * 60_000,
      actualRunMs: endMs + 6 * 60_000,
      windows,
      siteStats: null,
      promoHealth: legacySnap,
      fetchStats: { requestsUsed: 0, requestBudget: 150 },
      experiments: [],
    });
    expect(legacyMd).toContain('未标记（历史旧事件 10）');
    expect(legacyMd).toContain('未检出刷点（0 会话 / 0 次）');
  });
});
