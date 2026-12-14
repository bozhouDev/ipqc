/**
 * IPQC 浏览器端第一方 Umami 埋点客户端。
 * 所有事件经同源 `/api/e` 转发至自托管 Umami，不加载第三方 script.js、不种追踪 Cookie、不回传 IP/PTR/指纹。
 */

import { getFirstTouchAttributes } from './first-touch';
import { isClientOptedOut } from './opt-out';
import type { UmamiScalar } from './payload';
import { cleanPath, cleanQuery, cleanReferrer } from './url-clean';

export const UMAMI_CACHE_STORAGE_KEY = 'ipqc:umami-cache';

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

function readCacheToken(): string | undefined {
  try {
    return window.sessionStorage.getItem(UMAMI_CACHE_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeCacheToken(token: string): void {
  try {
    window.sessionStorage.setItem(UMAMI_CACHE_STORAGE_KEY, token);
  } catch {
    // ignore
  }
}

let pendingFirstReferrer = true;

function postToRelay(payload: Record<string, unknown>): void {
  try {
    if (!isAnalyticsEnabledOnClient()) return;
    const cache = readCacheToken();
    void fetch('/api/e', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
        if (res.status !== 200) return;
        const json = (await res.json().catch(() => null)) as { cache?: unknown } | null;
        if (typeof json?.cache === 'string' && json.cache) {
          writeCacheToken(json.cache);
        }
      })
      .catch(() => {});
  } catch {
    // never block UX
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

export function trackEvent(
  name: string,
  data: Record<string, UmamiScalar | null | undefined> = {},
  options: { includeFirstTouch?: boolean } = {},
): void {
  if (typeof window === 'undefined') return;
  try {
    const merged: Record<string, UmamiScalar> = {};
    // 事件自身字段排在前面，避免 cleanData 的 12 键上限把 latency_bucket / revisit_bucket 截掉
    for (const [k, v] of Object.entries(data)) {
      if (v === null || v === undefined) continue;
      merged[k] = v;
    }
    if (options.includeFirstTouch) {
      for (const [k, v] of Object.entries(getFirstTouchAttributes())) {
        if (!(k in merged)) {
          merged[k] = v;
        }
      }
    }

    postToRelay({
      url: cleanPath(window.location.pathname) + cleanQuery(window.location.search),
      name,
      ...(Object.keys(merged).length > 0 ? { data: merged } : {}),
    });
  } catch {
    // ignore
  }
}
