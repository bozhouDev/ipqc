/**
 * 运行时实验配置拉取器（跨页面共享、主动 60s TTL 定时复检、失败即刻通知 fail-closed 与有界重试、
 * visibilitychange 自动复检、以及 pending enrollment 协调屏障 — 回应 P0-06 / P0-R2-02 / P0-R2-04）。
 */

import {
  hydrateV2ConfigForBrowser,
  runtimeExperimentsConfigSchema,
  runtimeExperimentsV2ResponseSchema,
  type RuntimeExperimentsV2Config,
} from '@/lib/experiments/schema';
import {
  getActiveRuntimeConfig,
  getResolvedConfigSeq,
  hasRuntimeConfigOverride,
  setActiveRuntimeConfig,
  setRuntimeConfigFailed,
} from './entry-trial';

export { getResolvedConfigSeq } from './entry-trial';
import { clearLocalExitObservationState } from './exit-observation-store';
import { isClientOptedOut } from './opt-out';
import {
  bumpRetentionLifecycleGeneration,
  formatHomeBaselineExpKey,
  getSafeLocalStorage,
  handleRollbackRetentionBatch,
  pruneBlockedExpKeysExcept,
} from './retention-cohort';

export const RUNTIME_CONFIG_TTL_MS = 60_000;
export const RUNTIME_CONFIG_RETRY_COOLDOWN_MS = 5_000;
export const RUNTIME_CONFIG_FETCH_TIMEOUT_MS = 1_500;

export type RuntimeConfigLoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface RuntimeConfigLoadResult {
  ok: boolean;
  config: RuntimeExperimentsV2Config | null;
}

export interface RuntimeExperimentsSnapshot {
  status: RuntimeConfigLoadStatus;
  fetchedAt: number;
  config: RuntimeExperimentsV2Config | null;
}

let status: RuntimeConfigLoadStatus = 'idle';
let lastFetchedAt = 0;
let lastLoadedConfig: RuntimeExperimentsV2Config | null = null;
let hasAttemptedOrResolvedConfig = false;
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

/**
 * 计算当前运行时实验配置批次签名（回应 r004 P0-3 & R3 P1-1）：
 * - 仅在从未完成过任何配置落地且尚未失败时返回 `'__loading__'`；
 * - 配置加载/复检失败返回 `'__failed__'`；失败后重试返回 `'__reloading__'`（绝不再冒充首次加载）；
 * - 就绪后编码各实验 enabled/mode/runId/triggerMode，热切批次或开关变化会立即改变签名。
 */
export function getRuntimeConfigSignature(): string {
  if (status === 'failed') return '__failed__';
  if (status !== 'ready' && !hasRuntimeConfigOverride()) {
    return hasAttemptedOrResolvedConfig || getResolvedConfigSeq() > 0
      ? '__reloading__'
      : '__loading__';
  }
  const cfg = getActiveRuntimeConfig();
  const hm = cfg.experiments.home_mobile;
  const cd = cfg.experiments.claude_desktop;
  const ip = cfg.experiments.ipsteady_promo;
  const hb = cfg.experiments.home_baseline;
  return [
    `hm:${hm.mode}:${hm.runId}`,
    `cd:${cd.mode}:${cd.runId}`,
    `ip:${ip.enabled ? 1 : 0}:${ip.mode}:${ip.runId}:${ip.triggerMode ?? ''}`,
    `hb:${hb.mode}:${hb.runId}:${hb.phase}`,
  ].join('|');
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

  inFlight = fetch('/api/experiments?v=2', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: controller.signal,
  })
    .then(async (res): Promise<RuntimeConfigLoadResult> => {
      if (!res.ok) return { ok: false, config: null };
      const json = await res.json().catch(() => null);
      const parsedV2 = runtimeExperimentsV2ResponseSchema.safeParse(json);
      if (parsedV2.success) {
        return { ok: true, config: hydrateV2ConfigForBrowser(parsedV2.data) };
      }
      // 兼容旧服务端忽略 ?v=2 直接返回无 sourceSchemaVersion 的 3 项响应（仅在浏览器本地降级 home_baseline=off）
      const parsedV1 = runtimeExperimentsConfigSchema.safeParse(json);
      if (parsedV1.success) {
        return { ok: true, config: hydrateV2ConfigForBrowser(parsedV1.data) };
      }
      return { ok: false, config: null };
    })
    .catch((): RuntimeConfigLoadResult => ({ ok: false, config: null }))
    .then((result) => {
      lastFetchedAt = Date.now();
      hasAttemptedOrResolvedConfig = true;
      if (result.ok && result.config) {
        status = 'ready';
        lastLoadedConfig = result.config;
        setActiveRuntimeConfig(result.config);
        // R4 P1-3：确认运行时配置处于推广关闭待机时，同步清理首载前可能写入的本地出口记录
        if (!result.config.experiments.ipsteady_promo.enabled) {
          clearLocalExitObservationState();
        }
        // B06/P1-1/P1-2：若 home_baseline 处于 off，撤销在途留存待办并通知 UI；活跃批次时清理过往旧批次防重入键
        const activeHbKey = formatHomeBaselineExpKey(result.config.experiments.home_baseline);
        if (result.config.experiments.home_baseline.mode === 'off') {
          handleRollbackRetentionBatch('', getSafeLocalStorage());
        } else if (activeHbKey) {
          pruneBlockedExpKeysExcept([activeHbKey], getSafeLocalStorage());
        }
        scheduleNextRevalidation(RUNTIME_CONFIG_TTL_MS);
      } else {
        // P0-R2-02：复检失败必须立刻撤销旧活跃配置并广播，使已挂载推广立即隐藏且 trialFields 停止附着
        status = 'failed';
        lastLoadedConfig = null;
        setRuntimeConfigFailed(true);
        handleRollbackRetentionBatch('', getSafeLocalStorage());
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
  hasAttemptedOrResolvedConfig = false;
  inFlight = null;
  pendingEnrollments = 0;
  barrierListeners.clear();
  stateListeners.clear();
}
