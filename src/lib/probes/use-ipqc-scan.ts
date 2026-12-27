'use client';

/**
 * React Hook 封装：供首页、/claude、/chatgpt、/gemini 直接一行接入全维流式检测。
 *
 * 客户端标签页切换复用（仅浏览器内存，SSR 绝不读写共享缓存）：
 * - 按检测档位（self:home / self:ai）与指定 IP（lookup:<ip>）缓存最近一次已完成的检测结果及编排器；
 * - 在「纯净度 ↔ Claude ↔ ChatGPT ↔ Gemini ↔ 其他站内页」来回切换、或查完指定 IP 返回自查时，
 *   若对应档位已有未过期（10 分钟内）的已完成结果，直接秒开复用，不再重复发起整轮探测；
 * - 点击「重新检测」（rescan / refresh: true）或浏览器触发网络重连（online）时自动失效自查缓存并重新检测；
 * - 页面刷新（F5）会重置内存缓存，保证硬刷新必跑新检。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiPlatformKey,
  CliLinkageFeedback,
  FullScanState,
  HistoryEntry,
} from '@/types/ipqc';
import { trackFeature } from '@/lib/analytics/client';
import { clearHistory, loadHistory } from './history';
import {
  createInitialScanState,
  createScanOrchestrator,
  type ScanOrchestrator,
  type ScanRunOptions,
} from './orchestrator';

export const SCAN_SESSION_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_LOOKUP_CACHE_ENTRIES = 10;

type LiveScanEvent = 'first_report' | 'completed';

interface ScanListener {
  onUpdate: (state: FullScanState) => void;
  onLiveEvent: (event: LiveScanEvent, state: FullScanState) => boolean;
}

interface CachedScanEntry {
  key: string;
  orchestrator: ScanOrchestrator;
  state: FullScanState;
  cachedAt: number;
  listeners: Set<ScanListener>;
}

const sessionScanCache = new Map<string, CachedScanEntry>();
let onlineInvalidationBound = false;

function isBrowserEnv(): boolean {
  return typeof window !== 'undefined';
}

function normalizeLookupCacheKey(ip: string): string {
  return `lookup:${ip.trim().toLowerCase()}`;
}

function resolveSelfCacheKey(scanOptions?: ScanRunOptions): string {
  const skipAi = Boolean(scanOptions?.skipAi);
  const profile = scanOptions?.egressProfile ?? (skipAi ? 'home' : 'ai');
  return `self:${profile}`;
}

function resolveCacheKey(
  initialLookupIp: string | null,
  scanOptions?: ScanRunOptions,
): string {
  if (initialLookupIp && initialLookupIp.trim()) {
    return normalizeLookupCacheKey(initialLookupIp);
  }
  return resolveSelfCacheKey(scanOptions);
}

function isReusableCompleteEntry(
  entry: CachedScanEntry | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!entry) return false;
  if (entry.state.phase !== 'complete') return false;
  if (!entry.state.ipReport) return false;
  if (entry.cachedAt <= 0 || nowMs - entry.cachedAt >= SCAN_SESSION_CACHE_TTL_MS) {
    return false;
  }
  return true;
}

function invalidateSelfScanCache(): void {
  for (const [key, entry] of sessionScanCache.entries()) {
    if (!key.startsWith('self:')) continue;
    entry.cachedAt = 0;
    if (entry.listeners.size === 0) {
      entry.orchestrator.abort();
      sessionScanCache.delete(key);
    }
  }
}

function bindOnlineInvalidation(): void {
  if (!isBrowserEnv() || onlineInvalidationBound) return;
  onlineInvalidationBound = true;
  window.addEventListener('online', () => {
    invalidateSelfScanCache();
  });
}

function pruneLookupCacheEntries(): void {
  const lookupKeys: Array<{ key: string; cachedAt: number }> = [];
  for (const [key, entry] of sessionScanCache.entries()) {
    if (key.startsWith('lookup:') && entry.listeners.size === 0) {
      lookupKeys.push({ key, cachedAt: entry.cachedAt });
    }
  }
  if (lookupKeys.length <= MAX_LOOKUP_CACHE_ENTRIES) return;
  lookupKeys.sort((a, b) => a.cachedAt - b.cachedAt);
  const toDrop = lookupKeys.length - MAX_LOOKUP_CACHE_ENTRIES;
  for (let i = 0; i < toDrop; i += 1) {
    const k = lookupKeys[i]?.key;
    if (k) sessionScanCache.delete(k);
  }
}

function createCachedEntry(
  key: string,
  initialMode: 'self' | 'lookup',
  initialLookupIp: string | null,
): CachedScanEntry {
  const listeners = new Set<ScanListener>();
  const entry: CachedScanEntry = {
    key,
    state: createInitialScanState(initialMode, initialLookupIp),
    cachedAt: 0,
    listeners,
    orchestrator: null as unknown as ScanOrchestrator,
  };

  entry.orchestrator = createScanOrchestrator({
    onUpdate: (nextState) => {
      const previousState = entry.state;
      entry.state = nextState;
      if (nextState.phase === 'complete' && nextState.ipReport) {
        if (previousState.phase !== 'complete' || entry.cachedAt <= 0) {
          entry.cachedAt = Date.now();
        }
        if (isBrowserEnv()) {
          sessionScanCache.set(entry.key, entry);
          if (entry.key.startsWith('lookup:')) {
            pruneLookupCacheEntries();
          }
        }
      } else if (nextState.phase === 'error') {
        entry.cachedAt = 0;
      }
      for (const listener of entry.listeners) {
        listener.onUpdate(nextState);
      }
      if (!nextState.ipReport) return;

      // 只有编排器的实时状态推进会触发事件。秒开缓存和完成后的报告补充不会重复上报。
      const emitLiveEvent = (event: LiveScanEvent) => {
        for (const listener of entry.listeners) {
          if (listener.onLiveEvent(event, nextState)) break;
        }
      };
      if (!previousState.ipReport) emitLiveEvent('first_report');
      if (previousState.phase !== 'complete' && nextState.phase === 'complete') {
        // 每个实时检测条目只走一次；监听器数量、缓存恢复、报告补充均不会重复计数。
        const receipt = nextState.localRecord;
        if (entry.listeners.size && nextState.mode === 'self' && receipt) {
          trackFeature('history_save_result', {
            state: receipt.status,
            first: receipt.status === 'saved' ? (receipt.first ? 'yes' : 'no') : 'unknown',
          });
        }
        emitLiveEvent('completed');
      }
    },
  });

  if (isBrowserEnv()) {
    bindOnlineInvalidation();
    sessionScanCache.set(key, entry);
  }
  return entry;
}

function getOrCreateEntry(
  key: string,
  initialMode: 'self' | 'lookup',
  initialLookupIp: string | null,
): CachedScanEntry {
  if (!isBrowserEnv()) {
    return createCachedEntry(key, initialMode, initialLookupIp);
  }
  const existing = sessionScanCache.get(key);
  if (existing) {
    if (
      existing.state.phase === 'complete' &&
      !isReusableCompleteEntry(existing)
    ) {
      // 已过期：保留实例或重建以便重新跑检
      sessionScanCache.delete(key);
      return createCachedEntry(key, initialMode, initialLookupIp);
    }
    return existing;
  }
  return createCachedEntry(key, initialMode, initialLookupIp);
}

/** 仅供单元测试重置浏览器会话级扫描缓存 */
export function clearScanSessionCacheForTest(): void {
  for (const entry of sessionScanCache.values()) {
    entry.orchestrator.abort();
  }
  sessionScanCache.clear();
  onlineInvalidationBound = false;
}

/** 仅供单元测试直接检验会话缓存复用与失效契约 */
export const __scanSessionCacheForTest = {
  acquire: getOrCreateEntry,
  isReusableComplete: isReusableCompleteEntry,
  invalidateSelf: invalidateSelfScanCache,
  resolveCacheKey,
};

export interface UseIpqcScanOptions {
  /** 初始指定查询 IP（如来自 URL `/?ip=45.76.1.1`），不传则自动执行当前出口全检 */
  initialLookupIp?: string | null;
  /** 挂载后是否自动开始检测，默认 true */
  autoStart?: boolean;
  /** 可选传递给 startSelfScan 的控制参数 */
  scanOptions?: ScanRunOptions;
  /** 同一轮实时检测的每种事件只通知一个订阅者，缓存恢复不触发 */
  onLiveScanEvent?: (event: LiveScanEvent, state: FullScanState) => void;
}

export function resolveScanCompletedAtMs(
  state: FullScanState,
  cachedAt?: number,
): number | null {
  if (state.phase !== 'complete') return null;
  if (state.completedAt) {
    const parsed = Date.parse(state.completedAt);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  if (typeof cachedAt === 'number' && Number.isFinite(cachedAt) && cachedAt > 0) {
    return cachedAt;
  }
  return null;
}

export interface UseIpqcScanResult {
  state: FullScanState;
  history: HistoryEntry[];
  restoredFromCache: boolean;
  completedAtMs: number | null;
  startSelfScan: (opts?: ScanRunOptions) => Promise<FullScanState>;
  lookupIp: (ip: string, opts?: { refresh?: boolean }) => Promise<FullScanState>;
  rescan: (opts?: ScanRunOptions) => Promise<FullScanState>;
  updateCliLinkage: (
    platform: AiPlatformKey,
    feedback: CliLinkageFeedback,
  ) => FullScanState;
  clearPlatformStability: (platform?: AiPlatformKey) => FullScanState;
  clearLocalHistory: () => void;
  abort: () => void;
}

export function useIpqcScan(options: UseIpqcScanOptions = {}): UseIpqcScanResult {
  const { initialLookupIp = null, autoStart = true, onLiveScanEvent } = options;
  const initialMode = initialLookupIp ? 'lookup' : 'self';
  const targetCacheKey = resolveCacheKey(initialLookupIp, options.scanOptions);

  const [initialSnapshot] = useState<{
    state: FullScanState;
    restoredFromCache: boolean;
    completedAtMs: number | null;
  }>(() => {
    if (isBrowserEnv()) {
      const cached = sessionScanCache.get(targetCacheKey);
      if (cached && isReusableCompleteEntry(cached)) {
        return {
          state: cached.state,
          restoredFromCache: true,
          completedAtMs: resolveScanCompletedAtMs(cached.state, cached.cachedAt),
        };
      }
    }
    return {
      state: createInitialScanState(initialMode, initialLookupIp),
      restoredFromCache: false,
      completedAtMs: null,
    };
  });

  const [state, setState] = useState<FullScanState>(initialSnapshot.state);
  const [restoredFromCache, setRestoredFromCache] = useState<boolean>(
    initialSnapshot.restoredFromCache,
  );
  const [completedAtMs, setCompletedAtMs] = useState<number | null>(
    initialSnapshot.completedAtMs,
  );
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  const activeEntryRef = useRef<CachedScanEntry | null>(null);
  const scanOptionsRef = useRef<ScanRunOptions | undefined>(options.scanOptions);
  scanOptionsRef.current = options.scanOptions;
  const onLiveScanEventRef = useRef(onLiveScanEvent);
  onLiveScanEventRef.current = onLiveScanEvent;

  const refreshHistoryFromStorage = useCallback(() => {
    setHistory(loadHistory());
  }, []);

  const [stableListener] = useState<ScanListener>(() => ({
    onUpdate(nextState) {
      setState(nextState);
      if (nextState.phase === 'initializing' || nextState.phase === 'probing') {
        setRestoredFromCache(false);
      }
      setCompletedAtMs(resolveScanCompletedAtMs(nextState, activeEntryRef.current?.cachedAt));
      if (nextState.phase === 'complete') refreshHistoryFromStorage();
    },
    onLiveEvent(event, nextState) {
      const handler = onLiveScanEventRef.current;
      if (!handler) return false;
      handler(event, nextState);
      return true;
    },
  }));

  const attachEntry = useCallback(
    (entry: CachedScanEntry, fromCache: boolean) => {
      const prev = activeEntryRef.current;
      if (prev && prev !== entry) {
        prev.listeners.delete(stableListener);
        if (prev.listeners.size === 0 && prev.state.phase !== 'complete') {
          prev.orchestrator.abort();
          if (isBrowserEnv() && sessionScanCache.get(prev.key) === prev) {
            sessionScanCache.delete(prev.key);
          }
        }
      }
      entry.listeners.add(stableListener);
      activeEntryRef.current = entry;
      setState(entry.state);
      setRestoredFromCache(fromCache);
      setCompletedAtMs(resolveScanCompletedAtMs(entry.state, entry.cachedAt));
    },
    [stableListener],
  );

  useEffect(() => {
    refreshHistoryFromStorage();

    const mode = initialLookupIp ? 'lookup' : 'self';
    const entry = getOrCreateEntry(targetCacheKey, mode, initialLookupIp);
    const alreadyComplete = isReusableCompleteEntry(entry);
    const alreadyInFlight =
      entry.state.phase === 'initializing' || entry.state.phase === 'probing';
    attachEntry(entry, alreadyComplete);

    if (autoStart && !alreadyComplete && !alreadyInFlight) {
      if (initialLookupIp) {
        void entry.orchestrator.lookupIp(initialLookupIp);
      } else {
        void entry.orchestrator.startSelfScan(scanOptionsRef.current);
      }
    }

    return () => {
      const current = activeEntryRef.current;
      if (!current) return;
      current.listeners.delete(stableListener);
      if (current.listeners.size === 0 && current.state.phase !== 'complete') {
        current.orchestrator.abort();
        if (isBrowserEnv() && sessionScanCache.get(current.key) === current) {
          sessionScanCache.delete(current.key);
        }
      }
    };
  }, [
    autoStart,
    initialLookupIp,
    targetCacheKey,
    attachEntry,
    refreshHistoryFromStorage,
    stableListener,
  ]);

  const startSelfScan = useCallback(
    async (opts?: ScanRunOptions) => {
      const mergedOpts =
        scanOptionsRef.current || opts ? { ...scanOptionsRef.current, ...opts } : undefined;
      const selfKey = resolveSelfCacheKey(mergedOpts);

      if (mergedOpts?.refresh) {
        invalidateSelfScanCache();
      } else if (isBrowserEnv()) {
        const cached = sessionScanCache.get(selfKey);
        if (cached && isReusableCompleteEntry(cached)) {
          attachEntry(cached, true);
          refreshHistoryFromStorage();
          return cached.state;
        }
      }

      const entry = getOrCreateEntry(selfKey, 'self', null);
      attachEntry(entry, false);
      const result = await entry.orchestrator.startSelfScan(mergedOpts);
      refreshHistoryFromStorage();
      return result;
    },
    [attachEntry, refreshHistoryFromStorage],
  );

  const lookupIp = useCallback(
    async (ip: string, opts?: { refresh?: boolean }) => {
      const lookupKey = normalizeLookupCacheKey(ip);
      if (opts?.refresh && isBrowserEnv()) {
        const stale = sessionScanCache.get(lookupKey);
        if (stale) {
          stale.cachedAt = 0;
        }
      } else if (isBrowserEnv()) {
        const cached = sessionScanCache.get(lookupKey);
        if (cached && isReusableCompleteEntry(cached)) {
          attachEntry(cached, true);
          return cached.state;
        }
      }

      const entry = getOrCreateEntry(lookupKey, 'lookup', ip.trim());
      attachEntry(entry, false);
      return entry.orchestrator.lookupIp(ip, opts);
    },
    [attachEntry],
  );

  const rescan = useCallback(
    async (opts?: ScanRunOptions) => {
      const current = activeEntryRef.current;
      const currentState = current?.state;
      if (currentState?.mode === 'lookup' && currentState.targetIp) {
        const lookupKey = normalizeLookupCacheKey(currentState.targetIp);
        if (isBrowserEnv()) {
          const stale = sessionScanCache.get(lookupKey);
          if (stale) stale.cachedAt = 0;
        }
        const entry =
          current ?? getOrCreateEntry(lookupKey, 'lookup', currentState.targetIp);
        attachEntry(entry, false);
        return entry.orchestrator.lookupIp(currentState.targetIp, {
          refresh: opts?.refresh ?? true,
        });
      }

      const mergedOpts: ScanRunOptions = {
        ...scanOptionsRef.current,
        ...opts,
        refresh: opts?.refresh ?? true,
      };
      // 用户主动点击“重新检测”时，一并失效其余档位的自查缓存（避免换节点后切回另一标签页看到旧节点）
      invalidateSelfScanCache();
      const selfKey = resolveSelfCacheKey(mergedOpts);
      const entry = getOrCreateEntry(selfKey, 'self', null);
      attachEntry(entry, false);
      const result = await entry.orchestrator.startSelfScan(mergedOpts);
      refreshHistoryFromStorage();
      return result;
    },
    [attachEntry, refreshHistoryFromStorage],
  );

  const updateCliLinkage = useCallback(
    (platform: AiPlatformKey, feedback: CliLinkageFeedback) => {
      const entry = activeEntryRef.current;
      if (!entry) return state;
      return entry.orchestrator.updateCliLinkage(platform, feedback);
    },
    [state],
  );

  const clearPlatformStability = useCallback(
    (platform?: AiPlatformKey) => {
      const entry = activeEntryRef.current;
      if (!entry) return state;
      return entry.orchestrator.clearPlatformStability(platform);
    },
    [state],
  );

  const clearLocalHistory = useCallback(() => {
    clearHistory();
    refreshHistoryFromStorage();
  }, [refreshHistoryFromStorage]);

  const abort = useCallback(() => {
    activeEntryRef.current?.orchestrator.abort();
  }, []);

  return {
    state,
    history,
    restoredFromCache,
    completedAtMs,
    startSelfScan,
    lookupIp,
    rescan,
    updateCliLinkage,
    clearPlatformStability,
    clearLocalHistory,
    abort,
  };
}
