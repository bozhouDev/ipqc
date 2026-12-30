/**
 * 独立商业变现实验 v3 运行时配置拉取器（GET /api/experiments/promo-ab）。
 *
 * 与 runtime-experiments.ts 完全隔离：
 * - 拉取失败 / 404 / 503 / 超时 / 非法 JSON 仅将本通道置为 failed（静默降级回默认常驻按钮样式），
 *   绝不隐藏 v4_price 广告、绝不影响 /api/experiments?v=2 或 L1 home_baseline。
 */

import {
  promoAbV3ApiResponseSchema,
  type PromoAbV3Config,
} from '@/lib/experiments/promo-ab-schema';

export const PROMO_AB_RUNTIME_TTL_MS = 60_000;
export const PROMO_AB_RUNTIME_RETRY_COOLDOWN_MS = 5_000;
export const PROMO_AB_RUNTIME_FETCH_TIMEOUT_MS = 1_500;

export type PromoAbRuntimeLoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface PromoAbRuntimeSnapshot {
  status: PromoAbRuntimeLoadStatus;
  fetchedAt: number;
  config: PromoAbV3Config | null;
}

let status: PromoAbRuntimeLoadStatus = 'idle';
let lastFetchedAt = 0;
let lastConfig: PromoAbV3Config | null = null;
let overrideConfig: PromoAbV3Config | null = null;
let inFlight: Promise<PromoAbRuntimeSnapshot> | null = null;
let visibilityHookInstalled = false;
let ttlTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<(snap: PromoAbRuntimeSnapshot) => void>();

export function getPromoAbRuntimeSnapshot(): PromoAbRuntimeSnapshot {
  if (overrideConfig !== null) {
    return {
      status: 'ready',
      fetchedAt: lastFetchedAt,
      config: overrideConfig,
    };
  }
  return {
    status,
    fetchedAt: lastFetchedAt,
    config: lastConfig,
  };
}

export function subscribePromoAbRuntime(
  listener: (snap: PromoAbRuntimeSnapshot) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  const snap = getPromoAbRuntimeSnapshot();
  for (const fn of [...listeners]) {
    try {
      fn(snap);
    } catch {
      // ignore
    }
  }
}

function clearTtlTimer(): void {
  if (ttlTimer !== null) {
    globalThis.clearTimeout(ttlTimer);
    ttlTimer = null;
  }
}

function scheduleNext(delayMs: number): void {
  clearTtlTimer();
  if (typeof window === 'undefined' || typeof fetch !== 'function' || overrideConfig !== null) {
    return;
  }
  ttlTimer = globalThis.setTimeout(() => {
    ttlTimer = null;
    if (typeof document !== 'undefined' && document.hidden) return;
    void loadPromoAbRuntime({ force: true });
  }, delayMs);
  if (typeof ttlTimer === 'object' && ttlTimer && 'unref' in ttlTimer) {
    (ttlTimer as { unref: () => void }).unref();
  }
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined' || document.hidden || overrideConfig !== null) return;
  const age = Date.now() - lastFetchedAt;
  if (status === 'failed' || status === 'idle' || age >= PROMO_AB_RUNTIME_TTL_MS) {
    void loadPromoAbRuntime({ force: true });
  }
}

function installVisibilityHook(): void {
  if (visibilityHookInstalled || typeof document === 'undefined') return;
  visibilityHookInstalled = true;
  document.addEventListener('visibilitychange', onVisibilityChange);
}

export function loadPromoAbRuntime(options?: {
  force?: boolean;
}): Promise<PromoAbRuntimeSnapshot> {
  if (overrideConfig !== null) {
    return Promise.resolve(getPromoAbRuntimeSnapshot());
  }
  const force = Boolean(options?.force);
  const now = Date.now();

  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    status = 'failed';
    lastFetchedAt = now;
    lastConfig = null;
    notify();
    return Promise.resolve(getPromoAbRuntimeSnapshot());
  }

  installVisibilityHook();

  if (inFlight) return inFlight;

  if (!force) {
    if (status === 'ready' && now - lastFetchedAt < PROMO_AB_RUNTIME_TTL_MS) {
      return Promise.resolve(getPromoAbRuntimeSnapshot());
    }
    if (status === 'failed' && now - lastFetchedAt < PROMO_AB_RUNTIME_RETRY_COOLDOWN_MS) {
      return Promise.resolve(getPromoAbRuntimeSnapshot());
    }
  }

  status = 'loading';
  const controller = new AbortController();
  const timer = globalThis.setTimeout(
    () => controller.abort(),
    PROMO_AB_RUNTIME_FETCH_TIMEOUT_MS,
  );

  inFlight = fetch('/api/experiments/promo-ab', {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: controller.signal,
  })
    .then(async (res): Promise<PromoAbV3Config | null> => {
      if (!res.ok) return null;
      const json = await res.json().catch(() => null);
      const parsed = promoAbV3ApiResponseSchema.safeParse(json);
      return parsed.success ? parsed.data.config : null;
    })
    .catch((): PromoAbV3Config | null => null)
    .then((cfg) => {
      lastFetchedAt = Date.now();
      if (cfg) {
        status = 'ready';
        lastConfig = cfg;
        scheduleNext(PROMO_AB_RUNTIME_TTL_MS);
      } else {
        status = 'failed';
        lastConfig = null;
        scheduleNext(PROMO_AB_RUNTIME_RETRY_COOLDOWN_MS);
      }
      notify();
      return getPromoAbRuntimeSnapshot();
    })
    .finally(() => {
      globalThis.clearTimeout(timer);
      inFlight = null;
    });

  return inFlight;
}

export function setPromoAbRuntimeOverrideForTests(cfg: PromoAbV3Config | null): void {
  clearTtlTimer();
  overrideConfig = cfg;
  if (cfg !== null) {
    status = 'ready';
    lastConfig = cfg;
    lastFetchedAt = Date.now();
  } else {
    status = 'idle';
    lastConfig = null;
    lastFetchedAt = 0;
  }
  notify();
}

export function resetPromoAbRuntimeForTests(): void {
  clearTtlTimer();
  if (visibilityHookInstalled && typeof document !== 'undefined') {
    try {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    } catch {
      // ignore
    }
  }
  visibilityHookInstalled = false;
  overrideConfig = null;
  status = 'idle';
  lastFetchedAt = 0;
  lastConfig = null;
  inFlight = null;
  listeners.clear();
}
