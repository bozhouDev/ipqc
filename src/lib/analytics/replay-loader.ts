/**
 * Umami v3.5.1 会话回放（recorder.js）按需安全加载器与文档级不可逆熔断闩锁。
 *
 * 严格排除守卫（满足任一即绝不加载 recorder.js，并触发当前文档生命周期内不可逆熔断）：
 * - 非生产主机（hostname !== 'ipqc.cc'）或非 production 环境；
 * - URL 含任何查询参数（search.length > 0，彻底排除 ?ip= / ?m= / ?t= / ?host= / ?rejected=1）；
 * - 路径命中敏感/私密路由前缀：/card、/cli、/compare、/api 及其 /en/ 对应路由；
 * - 主动提交查 IP 事件（ip_lookup_submit / tool_action:lookup）；
 * - navigator.doNotTrack === '1' 或 localStorage['umami.disabled'] / aoff=1 / navigator.webdriver；
 * - 尚未拿到 window.umami.getSession().cache 会话令牌；
 * - 当前文档实例已触发不可逆熔断（isReplayTerminatedForDocument() === true）。
 */

import { getClientWebsiteId, isDoNotTrackEnabled } from './error-tracker';
import { UMAMI_REPLAY_INGEST_ENABLED } from './ingest-flags';
import { isClientOptedOut } from './opt-out';

export const REPLAY_RECORDER_SCRIPT_SRC = 'https://stats.bozhouai.com/recorder.js';
export const REPLAY_HOST_URL = '/api/umami-replay';
export const REPLAY_SCRIPT_ATTR = 'data-ipqc-umami-replay';

export const EXCLUDED_REPLAY_PATH_PREFIXES = [
  '/card',
  '/cli',
  '/compare',
  '/api',
  '/en/card',
  '/en/cli',
  '/en/compare',
  '/en/api',
] as const;

export interface ReplayEligibilityInput {
  nodeEnv?: string;
  hostname: string;
  pathname: string;
  search: string;
  doNotTrack?: string | null;
  umamiDisabled?: string | null;
  optedOut?: boolean;
  cache?: string | null;
  terminated?: boolean;
}

/**
 * 当前页面文档生命周期内不可逆的回放熔断闩锁：
 * 一旦置位 true，在该文档实例余下生命周期内永不复位，彻底杜绝 SPA 快速往返把内存缓冲带回上传。
 */
let replayTerminatedForDocument = false;

export function isReplayTerminatedForDocument(): boolean {
  return replayTerminatedForDocument;
}

export function terminateReplayForDocument(): void {
  replayTerminatedForDocument = true;
}

/**
 * 仅供单元测试在用例间重置隔离状态，生产代码绝不调用。
 */
export function __resetReplayLatchForTest(): void {
  replayTerminatedForDocument = false;
}

export function isExcludedReplayPath(pathname: string): boolean {
  const normalized = (pathname.trim() || '/').toLowerCase();
  const clean = (normalized.startsWith('/') ? normalized : `/${normalized}`).replace(/\/{2,}/g, '/');
  for (const prefix of EXCLUDED_REPLAY_PATH_PREFIXES) {
    if (clean === prefix || clean.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

export function shouldTerminateReplayForLocation(pathname: string, search: string): boolean {
  return isExcludedReplayPath(pathname) || search.length > 0;
}

export function checkAndLatchReplayLocation(pathname: string, search: string): boolean {
  if (replayTerminatedForDocument) return true;
  if (shouldTerminateReplayForLocation(pathname, search)) {
    terminateReplayForDocument();
    return true;
  }
  return false;
}

function isTruthyDisabledFlag(val: string | null | undefined): boolean {
  if (!val) return false;
  const normalized = val.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

/**
 * 纯函数守卫：判定当前页面与会话是否允许加载 recorder.js。
 */
export function isReplayEligible(input: ReplayEligibilityInput): boolean {
  if (input.terminated) {
    return false;
  }
  if (input.nodeEnv !== undefined && input.nodeEnv !== 'production') {
    return false;
  }
  if (input.hostname !== 'ipqc.cc') {
    return false;
  }
  if (input.search.length > 0) {
    return false;
  }
  if (isExcludedReplayPath(input.pathname)) {
    return false;
  }
  if (input.doNotTrack === '1') {
    return false;
  }
  if (isTruthyDisabledFlag(input.umamiDisabled)) {
    return false;
  }
  if (input.optedOut) {
    return false;
  }
  if (!input.cache || !input.cache.trim()) {
    return false;
  }
  return true;
}

/**
 * 浏览器运行时尝试注入 recorder.js（全局幂等，仅注入一次；熔断后永不再加载）。
 */
export function maybeLoadUmamiRecorder(options?: {
  nodeEnv?: string;
  websiteId?: string;
  forceEnabledForTest?: boolean;
}): boolean {
  if (!(UMAMI_REPLAY_INGEST_ENABLED || options?.forceEnabledForTest)) {
    return false;
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (isReplayTerminatedForDocument()) return false;
  if (checkAndLatchReplayLocation(window.location.pathname, window.location.search)) {
    return false;
  }

  const cache = window.umami?.getSession?.().cache;
  const eligible = isReplayEligible({
    nodeEnv: options?.nodeEnv ?? process.env.NODE_ENV,
    hostname: window.location.hostname,
    pathname: window.location.pathname,
    search: window.location.search,
    doNotTrack: isDoNotTrackEnabled() ? '1' : '0',
    optedOut: isClientOptedOut(),
    cache,
    terminated: isReplayTerminatedForDocument(),
  });

  if (!eligible) return false;
  if (document.querySelector(`script[${REPLAY_SCRIPT_ATTR}="1"]`)) {
    return false;
  }

  const script = document.createElement('script');
  script.defer = true;
  script.src = REPLAY_RECORDER_SCRIPT_SRC;
  script.setAttribute('data-website-id', options?.websiteId ?? getClientWebsiteId());
  script.setAttribute('data-host-url', REPLAY_HOST_URL);
  script.setAttribute(REPLAY_SCRIPT_ATTR, '1');
  document.head.appendChild(script);
  return true;
}
