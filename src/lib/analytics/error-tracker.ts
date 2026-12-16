/**
 * 客户端全局 JS 报错采集器（对齐 Umami v3.5.1 `type: "error"` 协议）：
 * - 走同源第一方 `/api/e` 中转，零重复计 PV；
 * - 客户端强力脱敏（与服务端二次脱敏构成双保险）；
 * - 严格频控：每分钟最多 20 条、同一错误对象/签名 1 秒去重、队列上限 20 条；
 * - 尊重 `localStorage['umami.disabled']`、`aoff=1`、`navigator.webdriver` 与 `navigator.doNotTrack === '1'`；
 * - 仅在生产域名 `ipqc.cc` 上报（支持测试环境注入配置进行单测）。
 */

import {
  generateErrorEventId,
  MAX_ERROR_MESSAGE_LEN,
  MAX_ERROR_NAME_LEN,
  MAX_ERROR_STACK_LEN,
  sanitizeErrorTags,
  sanitizeErrorUrl,
  sanitizeSensitiveText,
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
export const ERROR_QUEUE_MAX_SIZE = 20;

export interface CaptureExceptionOptions {
  handled?: boolean;
  tags?: Record<string, ErrorTagScalar | null | undefined>;
  url?: string;
}

export interface ErrorTrackerConfig {
  /** 测试环境可显式注入；默认仅 NODE_ENV === 'production' && hostname === 'ipqc.cc' 开启 */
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
  return commit && commit !== 'unknown' ? commit.slice(0, 64) : 'unknown';
}

export function isProductionIpqcHost(): boolean {
  if (typeof window === 'undefined') return false;
  return process.env.NODE_ENV === 'production' && window.location.hostname === 'ipqc.cc';
}

function defaultIsOptedOut(): boolean {
  return isClientOptedOut() || isDoNotTrackEnabled();
}

function normalizeErrorInput(
  input: unknown,
  fallbackMessage?: string,
): { name: string; message: string; stack?: string; objectRef: object | null } {
  if (input instanceof Error) {
    return {
      name: input.name || 'Error',
      message: input.message || fallbackMessage || 'Error',
      stack: typeof input.stack === 'string' ? input.stack : undefined,
      objectRef: input,
    };
  }

  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name : 'Error';
    const message =
      typeof rec.message === 'string' && rec.message.trim()
        ? rec.message
        : fallbackMessage || 'Non-Error exception thrown';
    const stack = typeof rec.stack === 'string' && rec.stack.trim() ? rec.stack : undefined;
    return { name, message, stack, objectRef: input };
  }

  if (typeof input === 'string' && input.trim()) {
    return { name: 'Error', message: input, objectRef: null };
  }

  if (fallbackMessage && fallbackMessage.trim()) {
    return { name: 'Error', message: fallbackMessage, objectRef: null };
  }

  return { name: 'Error', message: String(input ?? 'Unknown error'), objectRef: null };
}

export function createClientErrorTracker(config: ErrorTrackerConfig = {}): ClientErrorTracker {
  const nowFn = config.now ?? (() => Date.now());
  const isOptedOutFn = config.isOptedOut ?? defaultIsOptedOut;
  const sentTimestamps: number[] = [];
  const seenObjects = new WeakMap<object, number>();
  const seenSignatures = new Map<string, number>();
  const queue: UmamiErrorSendBody[] = [];
  let flushing = false;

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
    if (flushing) return;
    flushing = true;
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
      flushing = false;
    }
  };

  const enqueueError = (
    rawError: unknown,
    options: CaptureExceptionOptions & {
      fallbackMessage?: string;
      fallbackStack?: string;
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

      const normalized = normalizeErrorInput(rawError, options.fallbackMessage);

      // 2. 同一错误对象 1 秒去重
      if (normalized.objectRef) {
        const prevObjTs = seenObjects.get(normalized.objectRef);
        if (prevObjTs !== undefined && now - prevObjTs < ERROR_DEDUPE_WINDOW_MS) {
          return false;
        }
      }

      const cleanName =
        sanitizeSensitiveText(normalized.name, MAX_ERROR_NAME_LEN).trim() || 'Error';
      const cleanMessage = sanitizeSensitiveText(
        normalized.message,
        MAX_ERROR_MESSAGE_LEN,
      ).trim();
      const rawStack = normalized.stack || options.fallbackStack || '';
      const cleanStack = rawStack
        ? sanitizeSensitiveText(rawStack, MAX_ERROR_STACK_LEN)
        : undefined;

      if (!cleanMessage && !cleanStack) return false;

      // 3. 同一错误签名 1 秒去重（兜底非 Error 对象或克隆错误）
      const firstStackLine = cleanStack ? cleanStack.split('\n')[0] ?? '' : '';
      const sig = `${cleanName}|${cleanMessage}|${firstStackLine}`;
      const prevSigTs = seenSignatures.get(sig);
      if (prevSigTs !== undefined && now - prevSigTs < ERROR_DEDUPE_WINDOW_MS) {
        return false;
      }

      // 清理过期签名，限制内存占用
      if (seenSignatures.size > 64) {
        for (const [k, ts] of seenSignatures.entries()) {
          if (now - ts >= ERROR_DEDUPE_WINDOW_MS) {
            seenSignatures.delete(k);
          }
        }
      }

      if (normalized.objectRef) {
        seenObjects.set(normalized.objectRef, now);
      }
      seenSignatures.set(sig, now);
      sentTimestamps.push(now);

      const cleanTags = sanitizeErrorTags(options.tags);
      const release = config.release ?? getClientRelease();
      const screen = getScreen();
      const language = getLanguage();

      const payload: UmamiErrorPayload = {
        version: 1,
        website: config.websiteId ?? getClientWebsiteId(),
        eventId: generateErrorEventId(),
        timestamp: now,
        name: cleanName,
        message: cleanMessage,
        ...(cleanStack ? { stack: cleanStack } : {}),
        handled: options.handled ?? options.defaultHandled,
        url: sanitizeErrorUrl(options.url ?? getPathname()),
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
      return enqueueError(error, { ...options, defaultHandled: true });
    },
    handleWindowError(event): boolean {
      const loc =
        event.filename && typeof event.lineno === 'number'
          ? `at ${sanitizeSensitiveText(event.filename)}:${event.lineno}:${event.colno ?? 0}`
          : undefined;
      return enqueueError(event.error ?? event.message, {
        handled: false,
        defaultHandled: false,
        fallbackMessage: event.message,
        fallbackStack: loc,
      });
    },
    handleUnhandledRejection(event): boolean {
      return enqueueError(event.reason, {
        handled: false,
        defaultHandled: false,
        fallbackMessage: 'Unhandled promise rejection',
      });
    },
    flush,
    getQueueLength: () => queue.length,
    reset() {
      sentTimestamps.length = 0;
      seenSignatures.clear();
      queue.length = 0;
      flushing = false;
    },
  };
}
