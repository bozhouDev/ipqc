/**
 * IPQC 浏览器端第一方 Umami 埋点客户端。
 * 所有事件经同源 `/api/e` 转发至自托管 Umami，不加载第三方 script.js、不种追踪 Cookie、不回传 IP/PTR/指纹。
 */

import {
  createClientErrorTracker,
  getClientWebsiteId,
  type CaptureExceptionOptions,
  type ClientErrorTracker,
} from './error-tracker';
import {
  formatExperimentKey,
  getPinnedDocumentAssignment,
  isRuntimeConfigFailed,
  RELATED_EVENTS,
  trialFields,
} from './entry-trial';
import { getFirstTouchAttributes } from './first-touch';
import {
  UMAMI_ERROR_INGEST_ENABLED,
  UMAMI_REPLAY_INGEST_ENABLED,
} from './ingest-flags';
import { isClientOptedOut } from './opt-out';
import type { UmamiScalar } from './payload';
import {
  checkAndLatchReplayLocation,
  isReplayTerminatedForDocument,
  terminateReplayForDocument,
} from './replay-loader';
import {
  hasPendingEnrollments,
  isRuntimeConfigReadyAndFresh,
  onRuntimeBarrierClear,
  preloadRuntimeExperiments,
  shouldDeferRelatedAnalyticsEvent,
} from './runtime-experiments';
import { cleanPath, cleanQuery, cleanReferrer } from './url-clean';

export {
  checkAndLatchReplayLocation,
  isReplayTerminatedForDocument,
  terminateReplayForDocument,
} from './replay-loader';

export {
  createClientErrorTracker,
  DEFAULT_UMAMI_WEBSITE_ID,
  getClientRelease,
  getClientWebsiteId,
  isDoNotTrackEnabled,
  isProductionIpqcHost,
  type CaptureExceptionOptions,
  type ClientErrorTracker,
  type ErrorTrackerConfig,
} from './error-tracker';

export const UMAMI_CACHE_STORAGE_KEY = 'ipqc:umami-cache';

export interface UmamiWindowBridge {
  getSession: () => { cache: string | undefined; website: string };
  captureException: (error: unknown, options?: CaptureExceptionOptions) => boolean;
}

declare global {
  interface Window {
    umami?: UmamiWindowBridge;
  }
}

export type AnalyticsPageId =
  | 'home'
  | 'en_home'
  | 'en_claude'
  | 'tools'
  | 'compare'
  | 'benchmarks'
  | 'residential_ip_check'
  | 'native_ip_check'
  | 'ip_blacklist_check'
  | 'vps_ip_check'
  | 'ip_outbound_test'
  | 'webrtc_leak_test'
  | 'dns_leak_test'
  | 'ipv6_test'
  | 'network_boost'
  | 'en_residential_ip_check'
  | 'en_ip_blacklist_check'
  | 'en_ip_leak_test'
  | 'en_ipv6_test'
  | 'en_benchmarks'
  | 'claude'
  | 'chatgpt'
  | 'gemini'
  | 'cli'
  | 'card'
  | 'guide'
  | 'methodology'
  | 'changelog'
  | 'corrections'
  | 'about'
  | 'privacy'
  | 'terms'
  | 'other';

function getAllowedHosts(): Set<string> {
  try {
    const raw = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc';
    const host = new URL(raw).hostname;
    if (!host || host === 'localhost' || host === '127.0.0.1') {
      return new Set();
    }
    const bare = host.replace(/^www\./, '');
    return new Set([bare, `www.${bare}`]);
  } catch {
    return new Set(['ipqc.cc', 'www.ipqc.cc']);
  }
}

export function isAnalyticsEnabledOnClient(): boolean {
  if (typeof window === 'undefined') return false;
  if (process.env.NODE_ENV !== 'production') return false;
  if (isClientOptedOut()) return false;
  return getAllowedHosts().has(window.location.hostname);
}

export function resolveAnalyticsPage(pathname: string): AnalyticsPageId {
  const clean = cleanPath(pathname);
  switch (clean) {
    case '/':
      return 'home';
    case '/en':
      return 'en_home';
    case '/en/claude':
      return 'en_claude';
    case '/tools':
      return 'tools';
    case '/compare':
      return 'compare';
    case '/benchmarks':
      return 'benchmarks';
    case '/residential-ip-check':
      return 'residential_ip_check';
    case '/native-ip-check':
      return 'native_ip_check';
    case '/ip-blacklist-check':
      return 'ip_blacklist_check';
    case '/vps-ip-check':
      return 'vps_ip_check';
    case '/ip-outbound-test':
      return 'ip_outbound_test';
    case '/webrtc-leak-test':
      return 'webrtc_leak_test';
    case '/dns-leak-test':
      return 'dns_leak_test';
    case '/ipv6-test':
      return 'ipv6_test';
    case '/network-boost':
      return 'network_boost';
    case '/en/residential-ip-check':
      return 'en_residential_ip_check';
    case '/en/ip-blacklist-check':
      return 'en_ip_blacklist_check';
    case '/en/ip-leak-test':
      return 'en_ip_leak_test';
    case '/en/ipv6-test':
      return 'en_ipv6_test';
    case '/en/benchmarks':
      return 'en_benchmarks';
    case '/claude':
      return 'claude';
    case '/chatgpt':
      return 'chatgpt';
    case '/gemini':
      return 'gemini';
    case '/cli':
      return 'cli';
    case '/card':
      return 'card';
    case '/methodology':
      return 'methodology';
    case '/changelog':
      return 'changelog';
    case '/corrections':
      return 'corrections';
    case '/about':
      return 'about';
    case '/privacy':
      return 'privacy';
    case '/terms':
      return 'terms';
    default:
      return clean.startsWith('/guides/') ? 'guide' : 'other';
  }
}

export function bucketFirstPaintMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 500) return '<500ms';
  if (ms < 1000) return '500ms-1s';
  if (ms < 2000) return '1-2s';
  if (ms < 4000) return '2-4s';
  return '>4s';
}

export function bucketScanLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 1000) return '<1s';
  if (ms < 3000) return '1-3s';
  if (ms < 6000) return '3-6s';
  return '>6s';
}

export function bucketScanTotalMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 3000) return '<3s';
  if (ms < 5000) return '3-5s';
  if (ms < 8000) return '5-8s';
  if (ms < 12000) return '8-12s';
  return '12s+';
}

export function bucketHistoryCount(count: number): string {
  if (count <= 0) return '0';
  if (count <= 3) return '1-3';
  if (count <= 10) return '4-10';
  return '10+';
}

export function bucketRevisitDays(daysSinceLast: number | null): string {
  if (daysSinceLast === null || !Number.isFinite(daysSinceLast)) return 'first';
  if (daysSinceLast < 1) return '<1d';
  if (daysSinceLast <= 7) return '1-7d';
  return '7d+';
}

let memoryCacheToken: string | undefined;
const cacheListeners = new Set<(token: string) => void>();

export function getUmamiCacheToken(): string | undefined {
  if (memoryCacheToken) return memoryCacheToken;
  if (typeof window === 'undefined') return undefined;
  try {
    const stored = window.sessionStorage.getItem(UMAMI_CACHE_STORAGE_KEY) ?? undefined;
    if (stored) {
      memoryCacheToken = stored;
    }
    return stored;
  } catch {
    return undefined;
  }
}

export function setUmamiCacheToken(token: string): void {
  const trimmed = token.trim();
  if (!trimmed) return;
  memoryCacheToken = trimmed;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(UMAMI_CACHE_STORAGE_KEY, trimmed);
    } catch {
      // ignore
    }
  }
  for (const listener of cacheListeners) {
    try {
      listener(trimmed);
    } catch {
      // ignore
    }
  }
}

export function onUmamiCacheChange(listener: (token: string) => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

let pendingFirstReferrer = true;

function postToRelay(payload: Record<string, unknown>): Promise<boolean> {
  try {
    if (!isAnalyticsEnabledOnClient()) return Promise.resolve(false);
    const cache = getUmamiCacheToken();
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cache) {
      headers['x-umami-cache'] = cache;
    }
    return fetch('/api/e', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'event',
        hostname: window.location.hostname,
        language: navigator.language,
        screen: `${window.screen.width}x${window.screen.height}`,
        ...payload,
        ...(cache ? { cache } : {}),
      }),
      keepalive: true,
    })
      .then(async (res) => {
        // P0-R2-04：真实 /api/e 在上游 Umami 失败/超时/未配置时降级返回 HTTP 204；仅 HTTP 200 + 明确 ok/cache 才视为确认落地
        if (res.status !== 200) return false;
        const json = (await res.json().catch(() => null)) as { ok?: unknown; cache?: unknown } | null;
        if (typeof json?.cache === 'string' && json.cache) {
          setUmamiCacheToken(json.cache);
          return true;
        }
        return json?.ok === true;
      })
      .catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function sendPageview(pathname: string): void {
  if (typeof window === 'undefined') return;
  try {
    let referrer = '';
    if (pendingFirstReferrer) {
      referrer = cleanReferrer(document.referrer, window.location.host);
      pendingFirstReferrer = false;
    }
    postToRelay({
      url: cleanPath(pathname) + cleanQuery(window.location.search),
      referrer,
      title: '',
    });
  } catch {
    // ignore
  }
}

interface QueuedTrackEvent {
  name: string;
  data: Record<string, UmamiScalar>;
  includeFirstTouch: boolean;
  url: string;
}

const MAX_QUEUED_RELATED_EVENTS = 24;
const ENTER_SETTLE_CAP_MS = 1_200;
export const ENTER_CONFIRMED_SESSION_KEY = 'ipqc:entered-exp:v1';
const ENTER_CONFIRMED_SESSION_TTL_MS = 20 * 60_000;
const queuedRelatedEvents: QueuedTrackEvent[] = [];
let queueFlushListenersInstalled = false;
let queueSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let pendingEnterCount = 0;
/** P0-R2-04：记录本页已发起的 experiment_enter 与已收到 200 确认的入组键，未确认前绝不给下游事件错绑实验字段 */
const initiatedEnterKeys = new Set<string>();
const confirmedEnterKeys = new Set<string>();

function enterPairKey(experiment: unknown, arm: unknown): string {
  return `${String(experiment ?? '')}|${String(arm ?? '')}`;
}

function readSessionConfirmedEnter(now = Date.now()): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage?.getItem(ENTER_CONFIRMED_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { k?: unknown; t?: unknown };
    if (
      typeof parsed?.k !== 'string' ||
      typeof parsed?.t !== 'number' ||
      !Number.isFinite(parsed.t)
    ) {
      return null;
    }
    if (now - parsed.t < 0 || now - parsed.t > ENTER_CONFIRMED_SESSION_TTL_MS) {
      return null;
    }
    return parsed.k;
  } catch {
    return null;
  }
}

function writeSessionConfirmedEnter(key: string, now = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage?.setItem(
      ENTER_CONFIRMED_SESSION_KEY,
      JSON.stringify({ k: key, t: now }),
    );
  } catch {
    // 忽略无痕模式或受限存储
  }
}

/** 查询当前标签页会话在最近 20 分钟内是否已收到同实验同臂的 HTTP 200 入组确认（防刷新/重测重复入组阻塞 scan_result） */
export function hasRecentConfirmedEnterInSession(
  experiment: string,
  arm: string,
  now = Date.now(),
): boolean {
  const key = enterPairKey(experiment, arm);
  if (confirmedEnterKeys.has(key)) return true;
  return readSessionConfirmedEnter(now) === key;
}

function dispatchTrackEventNow(item: QueuedTrackEvent): Promise<boolean> {
  if (!isAnalyticsEnabledOnClient()) return Promise.resolve(false);
  const merged: Record<string, UmamiScalar> = { ...item.data };
  // 事件自身字段排在前面，避免 cleanData 的 12 键上限把 latency_bucket / revisit_bucket 截掉；
  // P0-R2-04：仅当配置新鲜且无 pending 入组，且若本页发起了该 experiment_enter 则必须已获 HTTP 200 确认时才附着 trialFields
  if (
    Object.keys(merged).length <= 10 &&
    isRuntimeConfigReadyAndFresh() &&
    !hasPendingEnrollments() &&
    pendingEnterCount === 0
  ) {
    const tf = trialFields(item.name);
    if (tf) {
      const k = enterPairKey(tf.experiment, tf.arm);
      const needsConfirm = initiatedEnterKeys.has(k);
      if (!needsConfirm || confirmedEnterKeys.has(k)) {
        Object.assign(merged, tf);
      }
    }
  }
  if (item.includeFirstTouch) {
    for (const [k, v] of Object.entries(getFirstTouchAttributes())) {
      if (!(k in merged)) {
        merged[k] = v;
      }
    }
  }

  return postToRelay({
    url: item.url,
    name: item.name,
    ...(Object.keys(merged).length > 0 ? { data: merged } : {}),
  });
}

export function flushPendingTrackEvents(options?: { force?: boolean }): void {
  const force = Boolean(options?.force);
  if (!force && (pendingEnterCount > 0 || shouldDeferRelatedAnalyticsEvent())) {
    return;
  }
  if (queueSafetyTimer !== null) {
    globalThis.clearTimeout(queueSafetyTimer);
    queueSafetyTimer = null;
  }
  if (queuedRelatedEvents.length === 0) return;
  const batch = queuedRelatedEvents.splice(0, queuedRelatedEvents.length);
  for (const item of batch) {
    try {
      void dispatchTrackEventNow(item);
    } catch {
      // ignore
    }
  }
}

function ensureQueueFlushListeners(): void {
  if (queueFlushListenersInstalled || typeof window === 'undefined') return;
  queueFlushListenersInstalled = true;
  onRuntimeBarrierClear(() => {
    flushPendingTrackEvents();
  });
  window.addEventListener('pagehide', () => {
    flushPendingTrackEvents({ force: true });
  });
}

/** 测试用：清空待发送事件队列、入组屏障与确认集合 */
export function resetAnalyticsEventQueueForTests(): void {
  queuedRelatedEvents.length = 0;
  pendingEnterCount = 0;
  initiatedEnterKeys.clear();
  confirmedEnterKeys.clear();
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.removeItem(ENTER_CONFIRMED_SESSION_KEY);
    }
  } catch {
    // ignore
  }
  queueFlushListenersInstalled = false;
  if (queueSafetyTimer !== null) {
    globalThis.clearTimeout(queueSafetyTimer);
    queueSafetyTimer = null;
  }
}

export function trackEvent(
  name: string,
  data: Record<string, UmamiScalar | null | undefined> = {},
  options: { includeFirstTouch?: boolean } = {},
): void {
  if (typeof window === 'undefined') return;
  if (
    name === 'ip_lookup_submit' ||
    (name === 'tool_action' && data.action === 'lookup')
  ) {
    terminateReplayForDocument();
  }
  if (!isAnalyticsEnabledOnClient()) return;
  try {
    const ownData: Record<string, UmamiScalar> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === null || v === undefined) continue;
      ownData[k] = v;
    }
    const item: QueuedTrackEvent = {
      name,
      data: ownData,
      includeFirstTouch: Boolean(options.includeFirstTouch),
      url: cleanPath(window.location.pathname) + cleanQuery(window.location.search),
    };

    // P0-R2-04 / r002：experiment_enter 立即发送，并将“1.2s 队列放行”与“HTTP 200 入组确认”解耦：
    // - 1.2s 超时仅放行等待队列（不阻塞业务事件，且排队中的事件绝不附着未确认实验字段）；
    // - 迟到的有效 HTTP 200 响应在核对当前文档仍属同实验同臂后仍补记 confirmedEnterKeys，避免整页后续永久漏标；
    // - 已确认同组重复入组不再先清除确认；失败（503/204/断网）或切换 runId 绝不错误确认。
    if (name === 'experiment_enter') {
      ensureQueueFlushListeners();
      const expStr = String(ownData.experiment ?? '');
      const armStr = String(ownData.arm ?? '');
      const key = enterPairKey(expStr, armStr);
      initiatedEnterKeys.add(key);
      pendingEnterCount += 1;
      let queueReleased = false;
      const releaseQueue = () => {
        if (queueReleased) return;
        queueReleased = true;
        pendingEnterCount = Math.max(0, pendingEnterCount - 1);
        flushPendingTrackEvents();
      };
      const confirmIfStillActive = () => {
        if (isRuntimeConfigFailed()) return;
        const pinned = getPinnedDocumentAssignment();
        if (pinned) {
          if (pinned.arm === 'excluded') return;
          const activeKey = formatExperimentKey(pinned.test, pinned.mode, pinned.runId);
          if (activeKey !== expStr || pinned.arm !== armStr) return;
          confirmedEnterKeys.add(key);
          writeSessionConfirmedEnter(key);
          return;
        }
        const tf = trialFields('scan_result');
        if (tf && (tf.experiment !== expStr || tf.arm !== armStr)) return;
        confirmedEnterKeys.add(key);
        writeSessionConfirmedEnter(key);
      };
      const capTimer = globalThis.setTimeout(() => releaseQueue(), ENTER_SETTLE_CAP_MS);
      void dispatchTrackEventNow(item).then((ok) => {
        globalThis.clearTimeout(capTimer);
        if (ok) {
          confirmIfStillActive();
        }
        releaseQueue();
      });
      return;
    }

    // P0-07 / P0-R2-04：在运行时配置、入组或 experiment_enter 请求未落地前，对实验相关事件做有界内存排队
    if (RELATED_EVENTS.has(name) && (pendingEnterCount > 0 || shouldDeferRelatedAnalyticsEvent())) {
      ensureQueueFlushListeners();
      if (queuedRelatedEvents.length >= MAX_QUEUED_RELATED_EVENTS) {
        queuedRelatedEvents.shift();
      }
      queuedRelatedEvents.push(item);
      if (queueSafetyTimer === null) {
        queueSafetyTimer = globalThis.setTimeout(() => {
          queueSafetyTimer = null;
          flushPendingTrackEvents({ force: true });
        }, 1800);
      }
      if (shouldDeferRelatedAnalyticsEvent()) {
        void preloadRuntimeExperiments();
      }
      return;
    }

    void dispatchTrackEventNow(item);
  } catch {
    // ignore
  }
}

let sharedErrorTracker: ClientErrorTracker | null = null;

function getSharedErrorTracker(): ClientErrorTracker {
  if (!sharedErrorTracker) {
    sharedErrorTracker = createClientErrorTracker({
      getCache: getUmamiCacheToken,
    });
  }
  return sharedErrorTracker;
}

export function captureException(
  error: unknown,
  options?: CaptureExceptionOptions,
): boolean {
  if (!UMAMI_ERROR_INGEST_ENABLED) return false;
  if (typeof window === 'undefined') return false;
  return getSharedErrorTracker().captureException(error, options);
}

let globalErrorBridgeInstalled = false;
let replayNavGuardInstalled = false;

function checkHistoryTargetUrl(url: string | URL | null | undefined): void {
  if (url === null || url === undefined || url === '') return;
  try {
    const base =
      window.location.href && /^https?:\/\//i.test(window.location.href)
        ? window.location.href
        : `https://${window.location.hostname || 'ipqc.cc'}${window.location.pathname || '/'}`;
    const parsed = new URL(String(url), base);
    checkAndLatchReplayLocation(parsed.pathname, parsed.search);
  } catch {
    const raw = String(url);
    const qIdx = raw.indexOf('?');
    const pathname = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    const search = qIdx >= 0 ? raw.slice(qIdx).replace(/#.*$/, '') : '';
    checkAndLatchReplayLocation(pathname, search);
  }
}

/**
 * 根级挂载 `window.umami` 桥接对象、不可逆回放路由熔断监听（pushState / replaceState / popstate）
 * 与全局 JS 报错监听（error / unhandledrejection）。
 * 幂等安装，返回清理函数。
 */
export function installUmamiErrorBridge(options?: {
  forceEnabledForTest?: boolean;
}): () => void {
  if (typeof window === 'undefined') return () => {};

  const errorEnabled = UMAMI_ERROR_INGEST_ENABLED || Boolean(options?.forceEnabledForTest);
  const replayEnabled = UMAMI_REPLAY_INGEST_ENABLED || Boolean(options?.forceEnabledForTest);

  if (!errorEnabled && !replayEnabled) {
    return () => {};
  }

  // 初始落地页检查：敏感路由或任意 query 立即触发文档级不可逆熔断
  checkAndLatchReplayLocation(window.location.pathname, window.location.search);

  const tracker = getSharedErrorTracker();
  window.umami = {
    getSession: () => {
      const terminated = checkAndLatchReplayLocation(
        window.location.pathname,
        window.location.search,
      );
      const blocked = !replayEnabled || terminated || isReplayTerminatedForDocument();
      return {
        cache: blocked ? undefined : getUmamiCacheToken(),
        website: getClientWebsiteId(),
      };
    },
    captureException: (error: unknown, captureOptions?: CaptureExceptionOptions) =>
      errorEnabled ? tracker.captureException(error, captureOptions) : false,
  };

  const cleanups: Array<() => void> = [];

  if (replayEnabled && !replayNavGuardInstalled) {
    replayNavGuardInstalled = true;
    const hist = window.history;
    const origPushState =
      hist && typeof hist.pushState === 'function' ? hist.pushState : null;
    const origReplaceState =
      hist && typeof hist.replaceState === 'function' ? hist.replaceState : null;

    if (hist && origPushState) {
      hist.pushState = function patchedPushState(
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ) {
        checkHistoryTargetUrl(url);
        const result = origPushState.call(this, data, unused, url);
        checkAndLatchReplayLocation(window.location.pathname, window.location.search);
        return result;
      };
    }

    if (hist && origReplaceState) {
      hist.replaceState = function patchedReplaceState(
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ) {
        checkHistoryTargetUrl(url);
        const result = origReplaceState.call(this, data, unused, url);
        checkAndLatchReplayLocation(window.location.pathname, window.location.search);
        return result;
      };
    }

    const onPopState = () => {
      checkAndLatchReplayLocation(window.location.pathname, window.location.search);
    };
    window.addEventListener('popstate', onPopState);

    cleanups.push(() => {
      replayNavGuardInstalled = false;
      if (hist && origPushState) {
        hist.pushState = origPushState;
      }
      if (hist && origReplaceState) {
        hist.replaceState = origReplaceState;
      }
      window.removeEventListener('popstate', onPopState);
    });
  }

  if (errorEnabled && !globalErrorBridgeInstalled) {
    globalErrorBridgeInstalled = true;

    const onError = (event: ErrorEvent) => {
      tracker.handleWindowError({
        error: event.error,
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      tracker.handleUnhandledRejection({ reason: event.reason });
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    cleanups.push(() => {
      globalErrorBridgeInstalled = false;
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    });
  }

  return () => {
    for (const fn of cleanups) {
      fn();
    }
  };
}
