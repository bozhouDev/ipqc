'use client';

import { inviteObservation } from '@/lib/analytics/invite-observation';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import {
  flushPendingTrackEvents,
  installUmamiErrorBridge,
  onUmamiCacheChange,
  sendPageview,
} from '@/lib/analytics/client';
import { captureFirstTouch } from '@/lib/analytics/first-touch';
import {
  UMAMI_ERROR_INGEST_ENABLED,
  UMAMI_REPLAY_INGEST_ENABLED,
} from '@/lib/analytics/ingest-flags';
import { applyOptOutQueryParam, isClientOptedOut } from '@/lib/analytics/opt-out';
import {
  checkAndLatchReplayLocation,
  maybeLoadUmamiRecorder,
} from '@/lib/analytics/replay-loader';
import { preloadRuntimeExperiments } from '@/lib/analytics/runtime-experiments';

/**
 * 第一方无 Cookie Umami 统计、JS 报错采集与隐私安全回放加载组件（不渲染任何 DOM）：
 * 1. 处理 `?aoff=1` / `?aoff=0` 自己人排除开关并清理地址栏参数；
 * 2. 写入一次性首次来源记录到 localStorage（不种 Cookie）；
 * 3. 根级挂载 `window.umami`（含 `getSession().cache` 与 `captureException`）及全局 JS 报错监听；
 * 4. 路由变化时发送脱敏后的 pageview 到同源 `/api/e`（绝不重复加载 script.js）；
 * 5. 水合并取得有效 `cache` 会话令牌后，仅在通过全部安全守卫时按需注入 `recorder.js`。
 */
export function UmamiAnalytics() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window !== 'undefined') {
      checkAndLatchReplayLocation(window.location.pathname, window.location.search);
    }
    applyOptOutQueryParam();
    if (!isClientOptedOut()) {
      captureFirstTouch();
      void preloadRuntimeExperiments();
    }
    const onPageHide = () => flushPendingTrackEvents();
    window.addEventListener('pagehide', onPageHide);
    const uninstallErrors =
      UMAMI_ERROR_INGEST_ENABLED || UMAMI_REPLAY_INGEST_ENABLED
        ? installUmamiErrorBridge()
        : () => {};
    const unsubscribeCache = UMAMI_REPLAY_INGEST_ENABLED
      ? onUmamiCacheChange(() => {
          maybeLoadUmamiRecorder();
        })
      : () => {};
    if (UMAMI_REPLAY_INGEST_ENABLED) {
      maybeLoadUmamiRecorder();
    }
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      unsubscribeCache();
      uninstallErrors();
    };
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      checkAndLatchReplayLocation(pathname || '/', window.location.search);
    }
    sendPageview(pathname || '/');
    const syncInvite = () => inviteObservation.visit(window.location);
    syncInvite();
    window.addEventListener('hashchange', syncInvite);
    window.addEventListener('popstate', syncInvite);
    if (UMAMI_REPLAY_INGEST_ENABLED) {
      maybeLoadUmamiRecorder();
    }
    return () => {
      window.removeEventListener('hashchange', syncInvite);
      window.removeEventListener('popstate', syncInvite);
    };
  }, [pathname]);

  return null;
}
