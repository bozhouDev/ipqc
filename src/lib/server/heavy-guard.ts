/**
 * 重查询统一保护层（Heavy Query Guard）：
 * 1. 共享滑动窗口限流（覆盖 /api/ip、/api/ip/[ip]、/api/ip/neighbors、/api/cli-text、/api/tools/v1/* 与 refresh=1）；
 * 2. 全局在途重查询并发信号量（Semaphore，默认最多 12 个并发重查询，超限立即降级而不堆积拖垮单进程 Node）；
 * 3. 同一 IPv4 /24 或同单 IP 并发在途 Promise 合并（In-flight Coalescing，合并请求不重复占槽）；
 * 4. 超时与取消保护（超时立即释放槽位并触发降级）。
 */

import {
  checkRateLimit,
  getRateLimitIdentity,
  isRateLimitExceeded,
} from '@/lib/server/security';

export const HEAVY_MAX_CONCURRENT = 12;
export const HEAVY_CALLER_LIMIT_PER_MIN = 120;
export const HEAVY_REFRESH_LIMIT_PER_MIN = 5;
export const HEAVY_GLOBAL_LIMIT_PER_MIN = 1200;
export const OFFLINE_CALLER_FLOOD_LIMIT_PER_MIN = 600;
export const OFFLINE_GLOBAL_FLOOD_LIMIT_PER_MIN = 6000;
export const HEAVY_WINDOW_MS = 60_000;

export interface HeavyHttpAccessOptions {
  refresh?: boolean;
  offlineOnly?: boolean;
  callerLimitPerMin?: number;
  refreshLimitPerMin?: number;
}

export type HeavyHttpAccessResult =
  | { allowed: true; callerKey: string }
  | {
      allowed: false;
      callerKey: string;
      retryAfterSec: number;
      error: string;
      scope: 'global' | 'caller' | 'refresh' | 'offline';
    };

/**
 * 在路由入口处执行的共享重查询限流检查。
 * - offlineOnly=true（纯内存离线查）时跳过重查询桶消耗，仅走宽松防洪保护，防止 CGNAT / 双栈扫描误 429；
 * - 注意：/api/whoami 轻量接口绝不接入此保护。
 */
export function checkHeavyHttpAccess(
  headers: Headers,
  options: HeavyHttpAccessOptions = {},
): HeavyHttpAccessResult {
  const callerKey = getRateLimitIdentity(headers);
  const callerLimit = options.callerLimitPerMin ?? HEAVY_CALLER_LIMIT_PER_MIN;
  const refreshLimit = options.refreshLimitPerMin ?? HEAVY_REFRESH_LIMIT_PER_MIN;

  if (options.offlineOnly) {
    if (
      isRateLimitExceeded(
        'offline:global',
        OFFLINE_GLOBAL_FLOOD_LIMIT_PER_MIN,
        HEAVY_WINDOW_MS,
      )
    ) {
      return {
        allowed: false,
        callerKey,
        retryAfterSec: 5,
        error: '服务当前离线查询防洪保护已触发，请稍后再试',
        scope: 'offline',
      };
    }

    if (options.refresh) {
      const refreshCheck = checkRateLimit(
        `heavy:refresh:${callerKey}`,
        refreshLimit,
        HEAVY_WINDOW_MS,
      );
      if (!refreshCheck.allowed) {
        return {
          allowed: false,
          callerKey,
          retryAfterSec: refreshCheck.retryAfterSec,
          error: `单 IP 强制刷新频率超限（每分钟最多 ${refreshLimit} 次），请稍后再试`,
          scope: 'refresh',
        };
      }
    }

    const offlineCallerCheck = checkRateLimit(
      `offline:caller:${callerKey}`,
      OFFLINE_CALLER_FLOOD_LIMIT_PER_MIN,
      HEAVY_WINDOW_MS,
    );
    if (!offlineCallerCheck.allowed) {
      return {
        allowed: false,
        callerKey,
        retryAfterSec: offlineCallerCheck.retryAfterSec,
        error: '离线查询请求过于频繁，请稍后再试',
        scope: 'offline',
      };
    }

    const offlineGlobalCheck = checkRateLimit(
      'offline:global',
      OFFLINE_GLOBAL_FLOOD_LIMIT_PER_MIN,
      HEAVY_WINDOW_MS,
    );
    if (!offlineGlobalCheck.allowed) {
      return {
        allowed: false,
        callerKey,
        retryAfterSec: offlineGlobalCheck.retryAfterSec,
        error: '服务当前离线查询负载较高，请稍后再试',
        scope: 'offline',
      };
    }

    return { allowed: true, callerKey };
  }

  // O(1) 全局只读预检，防止极端突发流量打爆内存桶
  if (isRateLimitExceeded('heavy:global', HEAVY_GLOBAL_LIMIT_PER_MIN, HEAVY_WINDOW_MS)) {
    return {
      allowed: false,
      callerKey,
      retryAfterSec: 5,
      error: '服务当前重查询负载较高，请稍后再试',
      scope: 'global',
    };
  }

  const callerCheck = checkRateLimit(
    `heavy:caller:${callerKey}`,
    callerLimit,
    HEAVY_WINDOW_MS,
  );
  if (!callerCheck.allowed) {
    return {
      allowed: false,
      callerKey,
      retryAfterSec: callerCheck.retryAfterSec,
      error: '请求过于频繁，请稍后再试',
      scope: 'caller',
    };
  }

  if (options.refresh) {
    const refreshCheck = checkRateLimit(
      `heavy:refresh:${callerKey}`,
      refreshLimit,
      HEAVY_WINDOW_MS,
    );
    if (!refreshCheck.allowed) {
      return {
        allowed: false,
        callerKey,
        retryAfterSec: refreshCheck.retryAfterSec,
        error: `单 IP 强制刷新频率超限（每分钟最多 ${refreshLimit} 次），请稍后再试`,
        scope: 'refresh',
      };
    }
  }

  const globalCheck = checkRateLimit(
    'heavy:global',
    HEAVY_GLOBAL_LIMIT_PER_MIN,
    HEAVY_WINDOW_MS,
  );
  if (!globalCheck.allowed) {
    return {
      allowed: false,
      callerKey,
      retryAfterSec: globalCheck.retryAfterSec,
      error: '服务当前重查询负载较高，请稍后再试',
      scope: 'global',
    };
  }

  return { allowed: true, callerKey };
}

interface GuardState {
  activeCount: number;
  maxConcurrent: number;
  inFlight: Map<string, Promise<unknown>>;
}

const globalForHeavyGuard = globalThis as unknown as {
  __ipqcHeavyGuardState?: GuardState;
};

function getGuardState(): GuardState {
  if (!globalForHeavyGuard.__ipqcHeavyGuardState) {
    globalForHeavyGuard.__ipqcHeavyGuardState = {
      activeCount: 0,
      maxConcurrent: HEAVY_MAX_CONCURRENT,
      inFlight: new Map<string, Promise<unknown>>(),
    };
  }
  return globalForHeavyGuard.__ipqcHeavyGuardState;
}

export type HeavyFallbackReason = 'overloaded' | 'timeout' | 'aborted' | 'error';

export type HeavyTaskResult<T> =
  | { ok: true; value: T; coalesced: boolean }
  | { ok: false; reason: HeavyFallbackReason; coalesced: boolean };

export interface RunHeavyTaskOptions {
  /** 并发合并键（如 single IP report 或 /24 neighbor/geo）；省略则不做合并仅受信号量保护 */
  coalesceKey?: string;
  /** 本次等待超时毫秒数；超时后立即返回 timeout 降级并释放槽位 */
  timeoutMs?: number;
  /** 覆盖并发上限（主要用于测试） */
  maxConcurrent?: number;
  /** 外部取消信号 */
  signal?: AbortSignal;
}

function raceWithCallerConstraints<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
  coalesced: boolean,
): Promise<HeavyTaskResult<T>> {
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, reason: 'aborted', coalesced });
  }

  return new Promise<HeavyTaskResult<T>>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const finish = (result: HeavyTaskResult<T>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      finish({ ok: false, reason: 'aborted', coalesced });
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (typeof timeoutMs === 'number' && timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        finish({ ok: false, reason: 'timeout', coalesced });
      }, timeoutMs);
      if (typeof timer === 'object' && 'unref' in timer) {
        timer.unref();
      }
    }

    promise.then(
      (value) => finish({ ok: true, value, coalesced }),
      () => finish({ ok: false, reason: 'error', coalesced }),
    );
  });
}

/**
 * 纯并发在途 Promise 合并（不额外消耗全局信号量槽位，供重查询内部的 /24 子请求共享使用，避免嵌套占槽自锁）。
 */
export async function coalesceInFlight<T>(
  key: string,
  task: () => Promise<T>,
): Promise<{ value: T; coalesced: boolean }> {
  const state = getGuardState();
  const normalizedKey = key.trim();
  if (!normalizedKey) {
    return { value: await task(), coalesced: false };
  }
  const existing = state.inFlight.get(normalizedKey) as Promise<T> | undefined;
  if (existing) {
    return { value: await existing, coalesced: true };
  }
  let promise: Promise<T> | null = null;
  promise = Promise.resolve()
    .then(() => task())
    .finally(() => {
      if (promise && state.inFlight.get(normalizedKey) === promise) {
        state.inFlight.delete(normalizedKey);
      }
    });
  state.inFlight.set(normalizedKey, promise);
  return { value: await promise, coalesced: false };
}

/**
 * 在全局信号量 + 同键并发合并 + 超时降级保护下执行重查询任务。
 * 并发合并在信号量占槽之前检查，因此同键并发请求不会额外消耗信号量槽位。
 */
export async function runWithHeavyGuard<T>(
  options: RunHeavyTaskOptions,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<HeavyTaskResult<T>> {
  if (options.signal?.aborted) {
    return { ok: false, reason: 'aborted', coalesced: false };
  }

  const state = getGuardState();
  const key = options.coalesceKey?.trim() || null;

  if (key) {
    const existing = state.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      return raceWithCallerConstraints(existing, options.timeoutMs, options.signal, true);
    }
  }

  const maxConcurrent = options.maxConcurrent ?? state.maxConcurrent;
  if (state.activeCount >= maxConcurrent) {
    return { ok: false, reason: 'overloaded', coalesced: false };
  }

  state.activeCount += 1;
  const controller = new AbortController();
  let released = false;
  let taskPromise: Promise<T> | null = null;

  const releaseOnce = () => {
    if (released) return;
    released = true;
    state.activeCount = Math.max(0, state.activeCount - 1);
    if (key && taskPromise && state.inFlight.get(key) === taskPromise) {
      state.inFlight.delete(key);
    }
  };

  let hardTimer: ReturnType<typeof setTimeout> | null = null;
  taskPromise = Promise.resolve()
    .then(() => task(controller.signal))
    .finally(() => {
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
      releaseOnce();
    });

  if (key) {
    state.inFlight.set(key, taskPromise);
  }

  const timeoutMs = options.timeoutMs;
  if (typeof timeoutMs === 'number' && timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    hardTimer = setTimeout(() => {
      controller.abort();
      releaseOnce();
    }, timeoutMs);
    if (typeof hardTimer === 'object' && 'unref' in hardTimer) {
      hardTimer.unref();
    }
  }

  // 确保内部 taskPromise reject 时不触发未捕获异常
  taskPromise.catch(() => {});

  return raceWithCallerConstraints(taskPromise, timeoutMs, options.signal, false);
}

export function getHeavyGuardStats(): {
  activeCount: number;
  maxConcurrent: number;
  inFlightCount: number;
} {
  const state = getGuardState();
  return {
    activeCount: state.activeCount,
    maxConcurrent: state.maxConcurrent,
    inFlightCount: state.inFlight.size,
  };
}

/** 仅供测试重置信号量与并发限制 */
export function resetHeavyGuardForTest(opts?: { maxConcurrent?: number }): void {
  const state = getGuardState();
  state.activeCount = 0;
  state.inFlight.clear();
  state.maxConcurrent = opts?.maxConcurrent ?? HEAVY_MAX_CONCURRENT;
}
