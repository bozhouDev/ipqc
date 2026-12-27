import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullScanState, IpReport } from '@/types/ipqc';
import type { ScanOrchestrator, ScanOrchestratorOptions, ScanRunOptions } from '../orchestrator';

const mockCreateScanOrchestrator = vi.fn();
const feature = vi.hoisted(() => vi.fn());
vi.mock('@/lib/analytics/client', () => ({ trackFeature: feature }));

vi.mock('../orchestrator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../orchestrator')>();
  return {
    ...actual,
    createScanOrchestrator: (opts: ScanOrchestratorOptions = {}) =>
      mockCreateScanOrchestrator(opts),
  };
});

import {
  clearScanSessionCacheForTest,
  resolveScanCompletedAtMs,
  SCAN_SESSION_CACHE_TTL_MS,
  useIpqcScan,
} from '../use-ipqc-scan';

function makeFakeReport(ip: string): IpReport {
  return {
    ip,
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-11T00:00:00.000Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-10T00:00:00.000Z',
      onlineFetchedAt: '2026-12-11T00:00:00.000Z',
      onlineSource: 'test',
      degraded: false,
    },
    score: {
      value: 72,
      grade: 'moderate',
      label: '中性',
      verdict: '中性',
      insufficientEvidence: false,
      evidenceCount: 8,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
    },
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    ipTypeSource: 'test',
    asn: { asn: 25820, org: 'IT7 Networks Inc', source: 'test' },
    geo: {
      primary: { source: 'test', countryCode: 'US', countryName: '美国' },
      sources: [],
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'broadcast',
      label: '广播 IP',
      registeredCountry: 'CA',
      locatedCountry: 'US',
      note: 'test',
      source: 'test',
    },
    neighbor: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: 'clean',
      source: 'test',
    },
    flags: {
      isTor: false,
      isVpn: false,
      isProxy: false,
      isDatacenter: true,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isRelay: false,
      isBogon: false,
      ipsumHits: 0,
      inBitwire: false,
    },
    signals: [],
    latencyMs: 12,
  };
}

function makeCompleteState(ip: string, mode: 'self' | 'lookup' = 'self'): FullScanState {
  return {
    mode,
    targetIp: ip,
    phase: 'complete',
    progress: 100,
    whoami: null,
    ipReport: makeFakeReport(ip),
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: 'done',
    historyDiff: null,
    feedbackToken: null,
    startedAt: '2026-12-11T00:00:00.000Z',
    completedAt: '2026-12-11T00:00:01.000Z',
    error: null,
  };
}

describe('useIpqcScan browser session cache across tab switches', () => {
  let startSelfScanCalls: Array<{ id: number; opts?: ScanRunOptions }> = [];
  let lookupCalls: Array<{ id: number; ip: string; opts?: { refresh?: boolean } }> = [];
  let abortCalls: number[] = [];
  let createdCount = 0;

  beforeEach(() => {
    startSelfScanCalls = [];
    lookupCalls = [];
    abortCalls = [];
    createdCount = 0;

    // Provide minimal browser-like window + online listener support in node test env
    const onlineListeners = new Set<() => void>();
    vi.stubGlobal('window', {
      addEventListener: (event: string, cb: () => void) => {
        if (event === 'online') onlineListeners.add(cb);
      },
      removeEventListener: (event: string, cb: () => void) => {
        if (event === 'online') onlineListeners.delete(cb);
      },
      __triggerOnline: () => {
        for (const cb of onlineListeners) cb();
      },
    });

    mockCreateScanOrchestrator.mockImplementation((opts: ScanOrchestratorOptions) => {
      const id = ++createdCount;
      let state: FullScanState = makeCompleteState('203.0.113.10');
      state = { ...state, phase: 'idle', ipReport: null, targetIp: null };
      const emit = (next: FullScanState) => {
        state = next;
        opts.onUpdate?.(state);
        return state;
      };
      const finishRun = (next: FullScanState) => {
        emit({ ...next, phase: 'initializing', ipReport: null, completedAt: null });
        emit({ ...next, phase: 'probing', completedAt: null });
        return emit(next);
      };

      const orch: ScanOrchestrator = {
        getState: () => state,
        startSelfScan: async (runOpts?: ScanRunOptions) => {
          startSelfScanCalls.push({ id, opts: runOpts });
          return finishRun(makeCompleteState(
            runOpts?.egressProfile === 'ai' ? '203.0.113.20' : '203.0.113.10',
            'self',
          ));
        },
        lookupIp: async (ip: string, runOpts?: { refresh?: boolean }) => {
          lookupCalls.push({ id, ip, opts: runOpts });
          return finishRun(makeCompleteState(ip, 'lookup'));
        },
        rescan: async (runOpts?: ScanRunOptions) => orch.startSelfScan(runOpts),
        updateCliLinkage: () => state,
        clearPlatformStability: () => emit({ ...state }),
        abort: () => {
          abortCalls.push(id);
        },
      };
      return orch;
    });

    clearScanSessionCacheForTest();
  });

  afterEach(() => {
    clearScanSessionCacheForTest();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('reuses completed home/ai scan results across home -> claude -> home and claude -> chatgpt switches without rescanning', async () => {
    // Dynamically import React + react-dom/client-free minimal hook runner via renderToStaticMarkup?
    // Better: test via the module's exported hook in a tiny React test harness using react-dom/server + useEffect simulation?
    // Actually we can verify with React's own renderToStaticMarkup + direct hook controller or jsdom? Check available test utilities!
    const {
      __scanSessionCacheForTest,
    } = await import('../use-ipqc-scan');

    // Simulate home mount -> startSelfScan -> completes -> unmount
    const homeEntry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(false);
    await homeEntry.orchestrator.startSelfScan({ skipAi: true, egressProfile: 'home' });
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(true);
    expect(startSelfScanCalls).toHaveLength(1);

    // Switch to /claude (ai profile) -> runs ai scan once
    const aiEntry = __scanSessionCacheForTest.acquire('self:ai', 'self', null);
    expect(__scanSessionCacheForTest.isReusableComplete(aiEntry)).toBe(false);
    await aiEntry.orchestrator.startSelfScan({ skipAi: false, egressProfile: 'ai' });
    expect(__scanSessionCacheForTest.isReusableComplete(aiEntry)).toBe(true);
    expect(startSelfScanCalls).toHaveLength(2);

    // Switch /claude -> /chatgpt (same self:ai profile) -> reused immediately, 0 extra scans
    const aiReused = __scanSessionCacheForTest.acquire('self:ai', 'self', null);
    expect(aiReused).toBe(aiEntry);
    expect(__scanSessionCacheForTest.isReusableComplete(aiReused)).toBe(true);
    expect(aiReused.state.ipReport?.ip).toBe('203.0.113.20');

    // Switch back to / (纯净度, self:home) -> reused immediately, 0 extra scans
    const homeReused = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    expect(homeReused).toBe(homeEntry);
    expect(__scanSessionCacheForTest.isReusableComplete(homeReused)).toBe(true);
    expect(homeReused.state.ipReport?.ip).toBe('203.0.113.10');
    expect(startSelfScanCalls).toHaveLength(2);

    // Explicit invalidation (e.g. user clicked 重新检测) clears all self:* caches
    __scanSessionCacheForTest.invalidateSelf();
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(false);
    expect(__scanSessionCacheForTest.isReusableComplete(aiEntry)).toBe(false);
  });

  it('expires cached entries after TTL and invalidates self cache on browser online event', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T00:00:00.000Z'));

    const { __scanSessionCacheForTest } = await import('../use-ipqc-scan');
    const homeEntry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    await homeEntry.orchestrator.startSelfScan({ skipAi: true, egressProfile: 'home' });
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(true);

    // Still valid before TTL
    vi.advanceTimersByTime(SCAN_SESSION_CACHE_TTL_MS - 1_000);
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(true);

    // Expired at TTL
    vi.advanceTimersByTime(2_000);
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(false);

    // Fresh scan then trigger browser online event -> invalidated
    const freshEntry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    await freshEntry.orchestrator.startSelfScan({ skipAi: true, egressProfile: 'home' });
    expect(__scanSessionCacheForTest.isReusableComplete(freshEntry)).toBe(true);

    (window as unknown as { __triggerOnline: () => void }).__triggerOnline();
    expect(__scanSessionCacheForTest.isReusableComplete(freshEntry)).toBe(false);
  });

  it('keeps lookup cache isolated from self cache so returning from lookup restores self scan', async () => {
    const { __scanSessionCacheForTest } = await import('../use-ipqc-scan');

    const homeEntry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    await homeEntry.orchestrator.startSelfScan({ skipAi: true, egressProfile: 'home' });

    const lookupEntry = __scanSessionCacheForTest.acquire('lookup:198.51.100.7', 'lookup', '198.51.100.7');
    await lookupEntry.orchestrator.lookupIp('198.51.100.7');
    expect(__scanSessionCacheForTest.isReusableComplete(lookupEntry)).toBe(true);
    expect(lookupCalls).toHaveLength(1);

    // Self cache remains intact and reusable after lookup
    const homeAgain = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    expect(homeAgain).toBe(homeEntry);
    expect(__scanSessionCacheForTest.isReusableComplete(homeAgain)).toBe(true);
    expect(homeAgain.state.ipReport?.ip).toBe('203.0.113.10');
  });

  it('counts the verified local receipt once across consumers and strips the record ID', async () => {
    const { __scanSessionCacheForTest } = await import('../use-ipqc-scan');
    const entry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    entry.listeners.add({ onUpdate: vi.fn(), onLiveEvent: () => true });
    entry.listeners.add({ onUpdate: vi.fn(), onLiveEvent: () => true });
    const opts = mockCreateScanOrchestrator.mock.calls.at(-1)![0] as ScanOrchestratorOptions;
    const state = makeCompleteState('203.0.113.10');
    const complete = { ...state, localRecord: { status: 'saved' as const, id: 'private', first: true as const } };
    opts.onUpdate!(complete);
    opts.onUpdate!({ ...complete });
    __scanSessionCacheForTest.acquire('self:home', 'self', null);
    expect(feature.mock.calls).toEqual([['history_save_result', { state: 'saved', first: 'yes', first_home: 'no' }]]);
    for (const status of ['paused', 'unavailable', 'incomplete'] as const) {
      opts.onUpdate!({ ...state, phase: 'probing' });
      opts.onUpdate!({ ...state, localRecord: { status } });
      expect(feature).toHaveBeenLastCalledWith('history_save_result', { state: status, first: 'unknown', first_home: 'no' });
    }
    opts.onUpdate!({ ...state, phase: 'probing' });
    opts.onUpdate!({ ...complete, mode: 'lookup' });
    expect(feature).toHaveBeenCalledTimes(4);
  });

  it('emits each live scan event once and never replays it when returning to completed cache', async () => {
    const { __scanSessionCacheForTest } = await import('../use-ipqc-scan');
    const onLiveEvent = vi.fn(() => true);
    const otherLiveListener = vi.fn(() => true);
    const listener = { onUpdate: vi.fn(), onLiveEvent };
    const home = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    home.listeners.add({ onUpdate: vi.fn(), onLiveEvent: () => false });
    home.listeners.add(listener);
    home.listeners.add({ onUpdate: vi.fn(), onLiveEvent: otherLiveListener });

    await home.orchestrator.startSelfScan();
    expect(onLiveEvent).toHaveBeenCalledTimes(2);
    expect(onLiveEvent).toHaveBeenNthCalledWith(1, 'first_report', expect.objectContaining({
      mode: 'self', phase: 'probing',
    }));
    expect(onLiveEvent).toHaveBeenNthCalledWith(2, 'completed', home.state);
    expect(otherLiveListener).not.toHaveBeenCalled();
    home.listeners.clear();

    const lookup = __scanSessionCacheForTest.acquire('lookup:1.1.1.1', 'lookup', '1.1.1.1');
    lookup.listeners.add(listener);
    await lookup.orchestrator.lookupIp('1.1.1.1');
    expect(onLiveEvent).toHaveBeenCalledTimes(4);
    expect(onLiveEvent).toHaveBeenLastCalledWith('completed', lookup.state);
    lookup.listeners.delete(listener);

    const restoredHome = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    expect(restoredHome).toBe(home);
    restoredHome.listeners.add(listener);
    restoredHome.orchestrator.clearPlatformStability();
    expect(onLiveEvent).toHaveBeenCalledTimes(4);

    await restoredHome.orchestrator.startSelfScan({ refresh: true });
    expect(onLiveEvent).toHaveBeenCalledTimes(6);
    expect(onLiveEvent).toHaveBeenLastCalledWith('completed', restoredHome.state);
  });

  it('exposes restoredFromCache and real scan completion timestamp without extending 10-minute TTL', async () => {
    vi.useFakeTimers();
    const scanCompletedIso = '2026-12-11T00:00:01.000Z';
    const scanCompletedMs = Date.parse(scanCompletedIso);
    vi.setSystemTime(scanCompletedMs);

    expect(SCAN_SESSION_CACHE_TTL_MS).toBe(10 * 60 * 1000);

    const { __scanSessionCacheForTest } = await import('../use-ipqc-scan');

    function ProbeHookConsumer() {
      const { state, restoredFromCache, completedAtMs } = useIpqcScan({
        autoStart: false,
        scanOptions: { skipAi: true, egressProfile: 'home' },
      });
      return React.createElement('div', {
        'data-phase': state.phase,
        'data-restored': String(restoredFromCache),
        'data-completed-at': String(completedAtMs),
      });
    }

    // Empty cache -> not restored, no completedAtMs
    const initialHtml = renderToStaticMarkup(React.createElement(ProbeHookConsumer));
    expect(initialHtml).toContain('data-phase="idle"');
    expect(initialHtml).toContain('data-restored="false"');
    expect(initialHtml).toContain('data-completed-at="null"');

    // Complete a self scan at T+0
    const homeEntry = __scanSessionCacheForTest.acquire('self:home', 'self', null);
    await homeEntry.orchestrator.startSelfScan({ skipAi: true, egressProfile: 'home' });

    // Advance clock by 4 minutes (still inside 10-minute TTL)
    vi.advanceTimersByTime(4 * 60 * 1000);
    const cachedHtml = renderToStaticMarkup(React.createElement(ProbeHookConsumer));
    expect(cachedHtml).toContain('data-phase="complete"');
    expect(cachedHtml).toContain('data-restored="true"');
    // Must reflect real scan completion timestamp, NOT current mount time (T+4m)
    expect(cachedHtml).toContain(`data-completed-at="${scanCompletedMs}"`);

    // Calling updateCliLinkage / clearPlatformStability on cached entry must NOT extend TTL
    homeEntry.orchestrator.clearPlatformStability();
    vi.advanceTimersByTime(6 * 60 * 1000);
    expect(__scanSessionCacheForTest.isReusableComplete(homeEntry)).toBe(false);

    const expiredHtml = renderToStaticMarkup(React.createElement(ProbeHookConsumer));
    expect(expiredHtml).toContain('data-phase="idle"');
    expect(expiredHtml).toContain('data-restored="false"');
    expect(expiredHtml).toContain('data-completed-at="null"');

    // Helper checks: null unless phase === 'complete', prefers state.completedAt, falls back to cachedAt
    const completeState = makeCompleteState('203.0.113.10');
    expect(resolveScanCompletedAtMs({ ...completeState, phase: 'probing' }, scanCompletedMs)).toBeNull();
    expect(resolveScanCompletedAtMs(completeState, scanCompletedMs + 5_000)).toBe(scanCompletedMs);
    expect(resolveScanCompletedAtMs({ ...completeState, completedAt: null }, scanCompletedMs + 5_000)).toBe(
      scanCompletedMs + 5_000,
    );
  });
});
