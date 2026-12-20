/**
 * 运行时实验配置拉取器（跨页面共享、主动 60s TTL 定时复检、失败即刻通知 fail-closed 与有界重试、
 * visibilitychange 自动复检、以及 pending enrollment 协调屏障 — 回应 P0-06 / P0-R2-02 / P0-R2-04）。
 */

import {
  runtimeExperimentsConfigSchema,
  type RuntimeExperimentsConfig,
} from '@/lib/experiments/schema';
import {
  hasRuntimeConfigOverride,
  setActiveRuntimeConfig,
  setRuntimeConfigFailed,
} from './entry-trial';
import { isClientOptedOut } from './opt-out';

export const RUNTIME_CONFIG_TTL_MS = 60_000;
export const RUNTIME_CONFIG_RETRY_COOLDOWN_MS = 5_000;
export const RUNTIME_CONFIG_FETCH_TIMEOUT_MS = 1_500;

export type RuntimeConfigLoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface RuntimeConfigLoadResult {
  ok: boolean;
  config: RuntimeExperimentsConfig | null;
}

export interface RuntimeExperimentsSnapshot {
  status: RuntimeConfigLoadStatus;
  fetchedAt: number;
  config: RuntimeExperimentsConfig | null;
}

let status: RuntimeConfigLoadStatus = 'idle';
let lastFetchedAt = 0;
let lastLoadedConfig: RuntimeExperimentsConfig | null = null;
let inFlight: Promise<RuntimeConfigLoadResult> | null = null;
let pendingEnrollments = 0;
let visibilityHookInstalled = false;
let ttlRevalidateTimer: ReturnType<typeof setTimeout> | null = null;

const barrierListeners = new Set<() => void>();
const stateListeners = new Set<(snapshot: RuntimeExperimentsSnapshot) => void>();

export function getRuntimeExperimentsSnapshot(): RuntimeExperimentsSnapshot {
  return {
    status,
    fetchedAt: lastFetchedAt,
    config: lastLoadedConfig,
  };
}

export function subscribeRuntimeExperimentsState(
  listener: (snapshot: RuntimeExperimentsSnapshot) => void,
): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function notifyStateListeners(): void {
  const snap = getRuntimeExperimentsSnapshot();
  for (const fn of [...stateListeners]) {
    try {
      fn(snap);
    } catch {
      // ignore
    }
  }
}

function clearTtlTimer(): void {
  if (ttlRevalidateTimer !== null) {
    globalThis.clearTimeout(ttlRevalidateTimer);
    ttlRevalidateTimer = null;
  }
}

function scheduleNextRevalidation(delayMs: number): void {
  clearTtlTimer();
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  ttlRevalidateTimer = globalThis.setTimeout(() => {
    ttlRevalidateTimer = null;
    if (typeof document !== 'undefined' && document.hidden) return;
    void loadRuntimeExperiments({ force: true });
  }, delayMs);
  // Node 测试环境避免未清理的 timer 阻塞进程退出
  if (typeof ttlRevalidateTimer === 'object' && ttlRevalidateTimer && 'unref' in ttlRevalidateTimer) {
    (ttlRevalidateTimer as { unref: () => void }).unref();
  }
}

function notifyBarrierIfClear(): void {
  if (status === 'loading' || pendingEnrollments > 0) return;
  for (const fn of [...barrierListeners]) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function onRuntimeBarrierClear(listener: () => void): () => void {
  barrierListeners.add(listener);
  return () => {
    barrierListeners.delete(listener);
  };
}

export function beginPendingEnrollment(): void {
  pendingEnrollments += 1;
}

export function endPendingEnrollment(): void {
  pendingEnrollments = Math.max(0, pendingEnrollments - 1);
  notifyBarrierIfClear();
}

export function hasPendingEnrollments(): boolean {
  return pendingEnrollments > 0;
}

export function isRuntimeConfigReadyAndFresh(now = Date.now()): boolean {
  if (status === 'ready') {
    return now - lastFetchedAt < RUNTIME_CONFIG_TTL_MS;
  }
  return status === 'idle' && hasRuntimeConfigOverride();
}

export function shouldDeferRelatedAnalyticsEvent(now = Date.now()): boolean {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
  if (isClientOptedOut()) return false;
  if (pendingEnrollments > 0) return true;
  if (status === 'loading') return true;
  if (status === 'idle' && !hasRuntimeConfigOverride()) return true;
  // P0-R2-02：配置超过 60s TTL 后不再盲信旧配置，先触发刷新并暂存事件
  if (status === 'ready' && now - lastFetchedAt >= RUNTIME_CONFIG_TTL_MS) {
    void loadRuntimeExperiments({ force: true });
    return true;
  }
  return false;
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined' || document.hidden) return;
  const age = Date.now() - lastFetchedAt;
  if (status === 'failed' || status === 'idle' || age >= RUNTIME_CONFIG_TTL_MS) {
    void loadRuntimeExperiments({ force: true });
  }
}

function installVisibilityRevalidator(): void {
  if (visibilityHookInstalled || typeof document === 'undefined') return;
  visibilityHookInstalled = true;
  document.addEventListener('visibilitychange', onVisibilityChange);
}

/**
 * 拉取 GET /api/experiments（no-store，1.5s 超时）：
 * - 成功缓存 60s 并主动定时复检（P0-R2-02），页面恢复可见时亦立即复检
 * - 失败（含 503 corrupt_fallback / 超时 / 非法 JSON）立即置 failed、清除旧活跃配置并广播给所有已挂载 Hook 执行 fail-closed
 */
export function loadRuntimeExperiments(options?: {
  force?: boolean;
}): Promise<RuntimeConfigLoadResult> {
  const force = Boolean(options?.force);
  const now = Date.now();

  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    status = 'failed';
    lastFetchedAt = now;
    lastLoadedConfig = null;
    setRuntimeConfigFailed(true);
    notifyStateListeners();
    notifyBarrierIfClear();
    return Promise.resolve({ ok: false, config: null });
  }

  installVisibilityRevalidator();

  if (inFlight) return inFlight;

  if (!force) {
    if (status === 'ready' && lastLoadedConfig && now - lastFetchedAt < RUNTIME_CONFIG_TTL_MS) {
      return Promise.resolve({ ok: true, config: lastLoadedConfig });
    }
    if (status === 'failed' && now - lastFetchedAt < RUNTIME_CONFIG_RETRY_COOLDOWN_MS) {
      return Promise.resolve({ ok: false, config: null });
    }
  }

  status = 'loading';
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), RUNTIME_CONFIG_FETCH_TIMEOUT_MS);

  inFlight = fetch('/api/experiments', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: controller.signal,
  })
    .then(async (res): Promise<RuntimeConfigLoadResult> => {
      if (!res.ok) return { ok: false, config: null };
      const json = await res.json().catch(() => null);
      const parsed = runtimeExperimentsConfigSchema.safeParse(json);
      if (!parsed.success) return { ok: false, config: null };
      return { ok: true, config: parsed.data };
    })
    .catch((): RuntimeConfigLoadResult => ({ ok: false, config: null }))
    .then((result) => {
      lastFetchedAt = Date.now();
      if (result.ok && result.config) {
        status = 'ready';
        lastLoadedConfig = result.config;
        setActiveRuntimeConfig(result.config);
        scheduleNextRevalidation(RUNTIME_CONFIG_TTL_MS);
      } else {
        // P0-R2-02：复检失败必须立刻撤销旧活跃配置并广播，使已挂载推广立即隐藏且 trialFields 停止附着
        status = 'failed';
        lastLoadedConfig = null;
        setRuntimeConfigFailed(true);
        scheduleNextRevalidation(RUNTIME_CONFIG_RETRY_COOLDOWN_MS);
      }
      notifyStateListeners();
      return result;
    })
    .finally(() => {
      globalThis.clearTimeout(timer);
      inFlight = null;
      notifyBarrierIfClear();
    });

  return inFlight;
}

export function preloadRuntimeExperiments(): Promise<RuntimeConfigLoadResult> {
  return loadRuntimeExperiments({ force: false });
}

/** 测试用：完全复位运行时配置加载状态与定时器 */
export function resetRuntimeExperimentsLoaderForTests(): void {
  clearTtlTimer();
  if (visibilityHookInstalled && typeof document !== 'undefined') {
    try {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    } catch {
      // ignore
    }
  }
  visibilityHookInstalled = false;
  status = 'idle';
  lastFetchedAt = 0;
  lastLoadedConfig = null;
  inFlight = null;
  pendingEnrollments = 0;
  barrierListeners.clear();
  stateListeners.clear();
}
