/**
 * 自己人与测试设备统计排除开关：
 * - 支持 Umami 原生习惯：`localStorage.getItem('umami.disabled')`
 * - 支持全栈标记：`aoff=1` 第一方 Cookie（前端跳过上报，服务端 /api/e 直接丢弃）
 * - 支持通过 `?aoff=1` 启用排除、`?aoff=0` 解除排除并自动清理地址栏参数
 * - 自动排除 `navigator.webdriver === true` 自动化浏览器会话
 */

import { clearLocalExitObservationState } from './exit-observation-store';
import { handleOptOutForRetention } from './retention-cohort';

export const OPT_OUT_STORAGE_KEY = 'umami.disabled';
export const OPT_OUT_COOKIE = 'aoff';
export const OPT_OUT_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** 文档级内存退出锁存：即使 Cookie 与 localStorage 均不可用，清理 ?aoff=1 后仍在本页持续生效 */
let documentOptedOut: boolean | null = null;

/** 测试用复位函数 */
export function resetDocumentOptOutForTests(): void {
  documentOptedOut = null;
}

export function readCookieValue(
  cookieString: string | null | undefined,
  name: string,
): string | undefined {
  if (!cookieString) return undefined;
  for (const part of cookieString.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function hasOptOutCookie(cookieString: string | null | undefined): boolean {
  return readCookieValue(cookieString, OPT_OUT_COOKIE) === '1';
}

function isTruthyOptOutValue(val: string | null): boolean {
  if (!val) return false;
  const normalized = val.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

export function isClientOptedOut(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    if ((navigator as { webdriver?: boolean }).webdriver === true) return true;
  } catch {
    // ignore
  }
  try {
    const search = window.location?.search;
    if (search) {
      const param = new URLSearchParams(search).get(OPT_OUT_COOKIE);
      if (param === '1') {
        documentOptedOut = true;
        return true;
      }
      if (param === '0') {
        documentOptedOut = false;
      }
    }
  } catch {
    // ignore
  }
  if (documentOptedOut === true) return true;
  try {
    if (hasOptOutCookie(document.cookie)) return true;
  } catch {
    // ignore
  }
  try {
    if (isTruthyOptOutValue(window.localStorage.getItem(OPT_OUT_STORAGE_KEY))) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function setOptOutCookie(enabled: boolean): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const maxAge = enabled ? OPT_OUT_COOKIE_MAX_AGE : 0;
    const value = enabled ? '1' : '';
    document.cookie = `${OPT_OUT_COOKIE}=${value}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
  } catch {
    // ignore
  }
}

export function applyOptOutQueryParam(): 'enabled' | 'disabled' | 'unchanged' {
  if (typeof window === 'undefined') return 'unchanged';
  try {
    const url = new URL(window.location.href);
    const param = url.searchParams.get(OPT_OUT_COOKIE);
    if (param !== '1' && param !== '0') return 'unchanged';

    const shouldOptOut = param === '1';
    documentOptedOut = shouldOptOut;
    if (shouldOptOut) {
      clearLocalExitObservationState();
      try {
        handleOptOutForRetention(window.localStorage);
      } catch {
        handleOptOutForRetention(null);
      }
      try {
        window.localStorage.setItem(OPT_OUT_STORAGE_KEY, '1');
      } catch {
        // ignore
      }
      setOptOutCookie(true);
    } else {
      try {
        window.localStorage.removeItem(OPT_OUT_STORAGE_KEY);
      } catch {
        // ignore
      }
      setOptOutCookie(false);
    }

    url.searchParams.delete(OPT_OUT_COOKIE);
    window.history.replaceState(window.history.state, '', url.toString());
    return shouldOptOut ? 'enabled' : 'disabled';
  } catch {
    return 'unchanged';
  }
}
