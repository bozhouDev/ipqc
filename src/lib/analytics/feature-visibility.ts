'use client';

import { useCallback } from 'react';
import { isAnalyticsEnabledOnClient, trackFeature } from './client';
import type { FeatureData, FeatureName } from './feature-data';

// 只在当前文档内去重。切换历史分页、重新打开弹窗都不重复计算相同的一对结果。
const seen = new Set<string>();

export function observeFeatureView(element: Element, onVisible: () => void) {
  if (typeof IntersectionObserver === 'undefined') return;
  let active = true;
  let visible = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inFront = () => {
    if (!active || !visible || document.hidden || !element.isConnected) return false;
    const modal = document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]');
    return !modal || modal.contains(element);
  };
  const update = () => {
    if (!inFront()) {
      clearTimeout(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        if (!inFront()) return;
        stop();
        onVisible();
      }, 1000);
    }
  };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      update();
    }
  }, { threshold: 0.5, rootMargin: element.closest('dialog') ? '0px' : '-56px 0px 0px' });
  function stop() {
    active = false;
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    document.removeEventListener('focusin', update);
  }
  observer.observe(element);
  document.addEventListener('visibilitychange', update);
  document.addEventListener('focusin', update);
  return stop;
}

/** localKey 仅用于本地去重。下发的 data 由客户端和统计中继各自核对短枚举。 */
export function useFeatureView<N extends FeatureName>(localKey: string | null, name: N, data: FeatureData<N>) {
  const key = localKey && JSON.stringify([name, data, localKey]);
  return useCallback((element: Element | null) => {
    if (!element || !key || !isAnalyticsEnabledOnClient() || seen.has(key)) return;
    return observeFeatureView(element, () => {
      if (seen.has(key) || !isAnalyticsEnabledOnClient()) return;
      if (seen.size >= 256) seen.delete(seen.values().next().value!);
      seen.add(key);
      trackFeature(name, data);
    });
  }, [key]);
}

export function useComparisonView(
  surface: FeatureData<'comparison_view'>['surface'],
  current: { timestamp: string } | null,
  before: { timestamp: string } | null,
  rows: ReadonlyArray<{ changed: boolean | null }>,
  archived = false,
) {
  const state = !before ? 'no_previous' : rows.some((row) => row.changed) ? 'changed'
    : rows.some((row) => row.changed === false) ? 'unchanged' : 'unknown';
  return useFeatureView(current ? current.timestamp + '|' + (before?.timestamp ?? '') : null, 'comparison_view', {
    surface, state, context: archived ? 'archived' : 'live',
  });
}
