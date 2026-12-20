/**
 * 客户端全局 JS 报错采集器（对齐 Umami v3.5.1 `type: "error"` 协议，Phase 2 闭集白名单加固）：
 * - 走同源第一方 `/api/e` 中转，零重复计 PV；
 * - 彻底去除报错原文：客户端仅本地分类并上报闭集错误类别、闭集错误代码、受控路径、第一方静态分片坐标与闭集 tags；
 * - 严格频控：每分钟最多 20 条、同一错误对象/签名 1 秒去重（特定无堆栈自动异常 30 秒）、队列上限 20 条；
 * - 尊重 `localStorage['umami.disabled']`、`aoff=1`、`navigator.webdriver` 与 `navigator.doNotTrack === '1'`；
 * - 仅在生产域名 `ipqc.cc` 且 `UMAMI_ERROR_INGEST_ENABLED === true` 时上报（支持测试环境注入配置进行单测）。
 */

import {
  classifyClientError,
  generateErrorEventId,
  resolveControlledErrorPath,
  resolveErrorPageFromControlledPath,
  sanitizeErrorRelease,
  sanitizeErrorTags,
  type AllowedErrorSource,
  type ErrorTagScalar,
  type UmamiErrorPayload,
  type UmamiErrorSendBody,
} from './error-sanitize';
import { UMAMI_ERROR_INGEST_ENABLED } from './ingest-flags';
import { isClientOptedOut } from './opt-out';

export const DEFAULT_UMAMI_WEBSITE_ID = 'caf6bfa6-55ae-4fb9-b425-40d06dad12b7';
export const ERROR_RATE_LIMIT_PER_MIN = 20;
export const ERROR_RATE_WINDOW_MS = 60_000;
export const ERROR_DEDUPE_WINDOW_MS = 1_000;
const REPEATED_FRAMELESS_MS = 30_000;
export const ERROR_QUEUE_MAX_SIZE = 20;

export interface CaptureExceptionOptions {
  handled?: boolean;
  tags?: Record<string, ErrorTagScalar | null | undefined>;
  url?: string;
}

export interface ErrorTrackerConfig {
  /** 测试环境可显式注入；默认仅 UMAMI_ERROR_INGEST_ENABLED && NODE_ENV === 'production' && hostname === 'ipqc.cc' 开启 */
  enabled?: boolean;
  fetcher?: typeof fetch;
  now?: () => number;
  websiteId?: string;
  release?: string;
  environment?: string;
  getPathname?: () => string;
  getScreen?: () => string;
  getLanguage?: () => string;
  getCache?: () => string | undefined;
  isOptedOut?: () => boolean;
}

export interface ClientErrorTracker {
  captureException: (error: unknown, options?: CaptureExceptionOptions) => boolean;
  handleWindowError: (event: {
    error?: unknown;
    message?: string;
    filename?: string;
    lineno?: number;
    colno?: number;
  }) => boolean;
  handleUnhandledRejection: (event: { reason?: unknown }) => boolean;
  flush: () => Promise<void>;
  getQueueLength: () => number;
  reset: () => void;
}

export function isDoNotTrackEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const navDnt = (navigator as Navigator & { msDoNotTrack?: string }).doNotTrack;
    const winDnt = (window as Window & { doNotTrack?: string }).doNotTrack;
    return navDnt === '1' || winDnt === '1';
  } catch {
    return false;
  }
}

export function getClientWebsiteId(): string {
  return (
    process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID?.trim() ||
    process.env.UMAMI_BUILD_WEBSITE_ID?.trim() ||
    DEFAULT_UMAMI_WEBSITE_ID
  );
}

export function getClientRelease(): string {
  const commit = process.env.APP_BUILD_COMMIT?.trim();
  const safe = sanitizeErrorRelease(commit);
  return safe && safe !== 'unknown' ? safe : 'unknown';
}

export function isProductionIpqcHost(): boolean {
  if (typeof window === 'undefined') return false;
  return process.env.NODE_ENV === 'production' && window.location.hostname === 'ipqc.cc';
}

function defaultIsOptedOut(): boolean {
  return isClientOptedOut() || isDoNotTrackEnabled();
}

function extractRawErrorSignals(
  input: unknown,
  fallbackMessage?: string,
): { rawName: string; rawMessage: string; rawStack?: string; objectRef: object | null } {
  if (input instanceof Error) {
    return {
      rawName: input.name || 'Error',
      rawMessage: input.message || fallbackMessage || '',
      rawStack: typeof input.stack === 'string' ? input.stack : undefined,
      objectRef: input,
    };
  }

  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    const rawName = typeof rec.name === 'string' && rec.name.trim() ? rec.name : 'Error';
    const rawMessage =
      typeof rec.message === 'string' && rec.message.trim()
        ? rec.message
        : fallbackMessage || '';
    const rawStack = typeof rec.stack === 'string' && rec.stack.trim() ? rec.stack : undefined;
    return { rawName, rawMessage, rawStack, objectRef: input };
  }

  if (typeof input === 'string' && input.trim()) {
    return { rawName: 'Error', rawMessage: input, objectRef: null };
  }

  if (fallbackMessage && fallbackMessage.trim()) {
    return { rawName: 'Error', rawMessage: fallbackMessage, objectRef: null };
  }

  return { rawName: 'Error', rawMessage: '', objectRef: null };
}

export function createClientErrorTracker(config: ErrorTrackerConfig = {}): ClientErrorTracker {
  const nowFn = config.now ?? (() => Date.now());
  const isOptedOutFn = config.isOptedOut ?? defaultIsOptedOut;
  const sentTimestamps: number[] = [];
  const seenObjects = new WeakMap<object, number>();
  const seenSignatures = new Map<string, number>();
  const queue: UmamiErrorSendBody[] = [];
  let flushPromise: Promise<void> | null = null;

  const isEnabled = (): boolean => {
    if (isOptedOutFn()) return false;
    if (typeof config.enabled === 'boolean') return config.enabled;
    if (!UMAMI_ERROR_INGEST_ENABLED) return false;
    return isProductionIpqcHost();
  };

  const getPathname = (): string => {
    if (config.getPathname) return config.getPathname();
    if (typeof window === 'undefined') return '/';
    return window.location.pathname || '/';
  };

  const getScreen = (): string | undefined => {
    if (config.getScreen) return config.getScreen();
    if (typeof window === 'undefined' || !window.screen) return undefined;
    return `${window.screen.width}x${window.screen.height}`;
  };

  const getLanguage = (): string | undefined => {
    if (config.getLanguage) return config.getLanguage();
    if (typeof navigator === 'undefined') return undefined;
    return navigator.language || undefined;
  };

  const flush = async (): Promise<void> => {
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      try {
        const fetchImpl = config.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
        if (!fetchImpl) {
          queue.length = 0;
          return;
        }

        while (queue.length > 0) {
          const nextBody = queue.shift()!;
          const cache = config.getCache?.();
          const headers: Record<string, string> = {
            'content-type': 'application/json',
          };
          if (cache) {
            headers['x-umami-cache'] = cache;
          }
          try {
            await fetchImpl('/api/e', {
              method: 'POST',
              headers,
              body: JSON.stringify(nextBody),
              keepalive: true,
            });
          } catch {
            // 报错上报失败绝不反向触发异常或阻塞业务
          }
        }
      } finally {
        flushPromise = null;
      }
    })();
    return flushPromise;
  };

  const enqueueError = (
    rawError: unknown,
    options: CaptureExceptionOptions & {
      source: AllowedErrorSource;
      fallbackMessage?: string;
      filename?: string;
      lineno?: number;
      colno?: number;
      defaultHandled: boolean;
    },
  ): boolean => {
    try {
      if (!isEnabled()) return false;
      if (queue.length >= ERROR_QUEUE_MAX_SIZE) return false;

      const now = nowFn();

      // 1. 滑动窗口频控：每分钟最多 20 条
      while (sentTimestamps.length > 0 && now - sentTimestamps[0] >= ERROR_RATE_WINDOW_MS) {
        sentTimestamps.shift();
      }
      if (sentTimestamps.length >= ERROR_RATE_LIMIT_PER_MIN) {
        return false;
      }

      const signals = extractRawErrorSignals(rawError, options.fallbackMessage);

      // 2. 同一错误对象 1 秒去重
      if (signals.objectRef) {
        const prevObjTs = seenObjects.get(signals.objectRef);
        if (prevObjTs !== undefined && now - prevObjTs < ERROR_DEDUPE_WINDOW_MS) {
          return false;
        }
      }

      // 3. 本地闭集分类：绝不透传原始 message / stack / filename
      const classified = classifyClientError({
        rawName: signals.rawName,
        rawMessage: signals.rawMessage,
        rawStack: signals.rawStack,
        filename: options.filename,
        lineno: options.lineno,
        colno: options.colno,
        source: options.source,
      });

      // Limit repeated opaque host errors without hiding a first-party frame or cancellation.
      const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
      const iosWebView = /iP(?:hone|ad|od)/.test(ua) && /AppleWebKit/.test(ua) &&
        !/(?:Safari|FxiOS|CriOS|EdgiOS)\//.test(ua);
      const opaque = !classified.stack && options.source === 'window_error' &&
        (classified.code === 'third_party_script_error' ||
          (iosWebView && !options.filename && classified.name === 'ReferenceError' &&
            classified.code === 'script_runtime_error'));
      const dedupeMs = opaque ? REPEATED_FRAMELESS_MS : ERROR_DEDUPE_WINDOW_MS;
      const firstStackLine = classified.stack ? (classified.stack.split('\n')[0] ?? '') : '';
      const controlledUrl = resolveControlledErrorPath(options.url ?? getPathname());
      const sig = `${options.source}|${classified.name}|${classified.code}|${controlledUrl}|${firstStackLine}`;
      const prevSigTs = seenSignatures.get(sig);
      if (prevSigTs !== undefined && now - prevSigTs < dedupeMs) {
        return false;
      }

      // 清理过期签名，限制内存占用
      if (seenSignatures.size > 64) {
        for (const [k, ts] of seenSignatures.entries()) {
          if (now - ts >= REPEATED_FRAMELESS_MS) {
            seenSignatures.delete(k);
          }
        }
      }

      if (signals.objectRef) {
        seenObjects.set(signals.objectRef, now);
      }
      seenSignatures.set(sig, now);
      sentTimestamps.push(now);

      const callerSafeTags = sanitizeErrorTags(options.tags);
      const cleanTags = sanitizeErrorTags({
        page: callerSafeTags?.page ?? resolveErrorPageFromControlledPath(controlledUrl),
        source: options.source,
        category: classified.code,
      });

      const release = sanitizeErrorRelease(config.release ?? getClientRelease());
      const screen = getScreen();
      const language = getLanguage();

      const payload: UmamiErrorPayload = {
        version: 1,
        website: config.websiteId ?? getClientWebsiteId(),
        eventId: generateErrorEventId(),
        timestamp: now,
        name: classified.name,
        message: classified.code,
        ...(classified.stack ? { stack: classified.stack } : {}),
        handled: options.handled ?? options.defaultHandled,
        url: controlledUrl,
        ...(screen ? { screen } : {}),
        ...(language ? { language } : {}),
        ...(release ? { release } : {}),
        environment: config.environment ?? 'production',
        ...(cleanTags ? { tags: cleanTags } : {}),
      };

      queue.push({ type: 'error', payload });
      void flush();
      return true;
    } catch {
      return false;
    }
  };

  return {
    captureException(error: unknown, options: CaptureExceptionOptions = {}): boolean {
      return enqueueError(error, {
        ...options,
        source: 'manual',
        defaultHandled: true,
      });
    },
    handleWindowError(event): boolean {
      return enqueueError(event.error ?? event.message, {
        source: 'window_error',
        handled: false,
        defaultHandled: false,
        fallbackMessage: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    },
    handleUnhandledRejection(event): boolean {
      return enqueueError(event.reason, {
        source: 'unhandled_rejection',
        handled: false,
        defaultHandled: false,
      });
    },
    flush,
    getQueueLength: () => queue.length,
    reset() {
      sentTimestamps.length = 0;
      seenSignatures.clear();
      queue.length = 0;
      flushPromise = null;
    },
  };
}
