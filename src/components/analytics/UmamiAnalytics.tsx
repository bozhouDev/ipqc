'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { sendPageview } from '@/lib/analytics/client';
import { captureFirstTouch } from '@/lib/analytics/first-touch';
import { applyOptOutQueryParam } from '@/lib/analytics/opt-out';

/**
 * 第一方无 Cookie Umami 统计组件（不渲染任何 DOM）：
 * 1. 处理 `?aoff=1` / `?aoff=0` 自己人排除开关并清理地址栏参数；
 * 2. 写入一次性首次来源记录到 localStorage（不种 Cookie）；
 * 3. 路由变化时发送脱敏后的 pageview 到同源 `/api/e`。
 */
export function UmamiAnalytics() {
  const pathname = usePathname();

  useEffect(() => {
    applyOptOutQueryParam();
    captureFirstTouch();
  }, []);

  useEffect(() => {
    sendPageview(pathname || '/');
  }, [pathname]);

  return null;
}
