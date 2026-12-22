/**
 * 浏览器标签页本地自检出口观测状态（零外部依赖、无反向循环引用）：
 * - 仅保存在浏览器内存与 sessionStorage（绝不上传至任何服务端、埋点或跨站外链）；
 * - 供 client.ts、opt-out.ts、runtime-experiments.ts 与 history.ts 共用同一清理入口，
 *   确保退出统计（?aoff=1）、清空历史或确认推广关闭待机时同步清除内存与存储。
 */

export const LAST_SELF_EXIT_IP_SESSION_KEY = 'ipqc:last-self-exit:v1';

const MAX_ROUND_EXIT_CACHE = 16;
let lastObservedSelfExitIpMemory: string | null = null;
const roundExitChangeCache = new Map<string, boolean>();

export function readLastObservedSelfExitIp(): string | null {
  if (lastObservedSelfExitIpMemory) return lastObservedSelfExitIpMemory;
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.sessionStorage?.getItem(LAST_SELF_EXIT_IP_SESSION_KEY);
    if (stored && stored.trim()) {
      lastObservedSelfExitIpMemory = stored.trim();
      return lastObservedSelfExitIpMemory;
    }
  } catch {
    // ignore
  }
  return null;
}

export function writeLastObservedSelfExitIp(ip: string): void {
  lastObservedSelfExitIpMemory = ip;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage?.setItem(LAST_SELF_EXIT_IP_SESSION_KEY, ip);
  } catch {
    // ignore
  }
}

export function getCachedRoundExitChange(cacheKey: string): boolean | undefined {
  return roundExitChangeCache.get(cacheKey);
}

export function setCachedRoundExitChange(cacheKey: string, changed: boolean): void {
  if (roundExitChangeCache.size >= MAX_ROUND_EXIT_CACHE) {
    const oldest = roundExitChangeCache.keys().next().value;
    if (oldest !== undefined) roundExitChangeCache.delete(oldest);
  }
  roundExitChangeCache.set(cacheKey, changed);
}

/** 同步清除浏览器内存、轮次去重缓存与 sessionStorage 中的本地自检出口记录 */
export function clearLocalExitObservationState(): void {
  lastObservedSelfExitIpMemory = null;
  roundExitChangeCache.clear();
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.removeItem(LAST_SELF_EXIT_IP_SESSION_KEY);
    }
  } catch {
    // ignore
  }
}
