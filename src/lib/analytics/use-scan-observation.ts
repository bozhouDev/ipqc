'use client';

import { useEffect, useRef } from 'react';
import type { FullScanState } from '@/types/ipqc';
import { bucketScanTotalMs, trackEvent, type AnalyticsPageId } from './client';
import type { RETEST_ORIGINS } from './feature-data';
import { isMobileHome, probeBucket } from './home-egress-timing';

export type RetestFrom = (typeof RETEST_ORIGINS)[number];
type Run = Pick<FullScanState, 'mode' | 'startedAt'> & {
  reportAt?: number;
  mobileHome: boolean;
  ended: boolean;
  retestFrom?: RetestFrom;
};

// Local timestamps distinguish rounds but never leave the browser.
export function createScanObservation(page: AnalyticsPageId, send = trackEvent) {
  let run: Run | undefined;
  let pendingRetest: RetestFrom | undefined;
  function markRetest(from: RetestFrom) {
    finish('retest');
    pendingRetest = from;
  }
  function finish(reason: 'navigation' | 'retest' | 'replaced' | 'pagehide' | 'complete' | 'failed',
    state?: FullScanState) {
    if (!run || run.ended || !run.startedAt) return;
    run.ended = true;
    // 完检优先采用编排器的首份报告时间。中断只统计已观察到的时长，不外推到完检。
    const timing = state?.scanTiming;
    const afterReport = run.mobileHome && run.reportAt !== undefined
      ? probeBucket(timing?.reportMs != null ? timing.totalMs - timing.reportMs : Date.now() - run.reportAt)
      : undefined;
    send('scan_result', {
      page, mode: run.mode, source: 'live', result: reason, first_report: run.reportAt !== undefined,
      total_bucket: bucketScanTotalMs(state?.scanTiming?.totalMs ?? Date.now() - Date.parse(run.startedAt)),
      last_unit: state?.scanTiming?.lastUnit,
      failure: state?.reportFailure,
      degraded: state?.ipReport?.dataFreshness?.degraded,
      ...(afterReport ? { after_report_bucket: afterReport } : {}),
      ...(run.retestFrom ? { retest_from: run.retestFrom } : {}),
    });
  }
  function observe(state: FullScanState, cached: boolean) {
    if (!state.startedAt || state.phase === 'idle') return;
    if (run?.startedAt !== state.startedAt || run.mode !== state.mode) {
      finish('replaced');
      // 只把手动意图绑定在紧随其后的新一轮实时自检上，缓存恢复、指定查询均消耗但不继承。
      const retestFrom = !cached && state.mode === 'self' ? pendingRetest : undefined;
      pendingRetest = undefined;
      const mobileHome = !cached && page === 'home' && state.mode === 'self' && isMobileHome();
      run = { mode: state.mode, startedAt: state.startedAt, mobileHome, ended: cached, retestFrom };
      if (cached) {
        send('scan_result', { page, mode: state.mode, source: 'cache', result: 'display' });
        return;
      }
      send('scan_start', { page, mode: state.mode, ...(retestFrom ? { retest_from: retestFrom } : {}) });
    }
    if (run.ended) return;
    if (state.ipReport && !state.ipReport.isPrivate) run.reportAt ??= Date.now();
    if (state.phase === 'complete') finish('complete', state);
    if (state.phase === 'error') finish('failed', state);
  }
  return { observe, finish, markRetest };
}

export function useScanObservation(page: AnalyticsPageId, state: FullScanState, cached: boolean) {
  const observer = useRef<ReturnType<typeof createScanObservation> | null>(null);
  useEffect(() => {
    const current = createScanObservation(page);
    observer.current = current;
    const hide = (e: PageTransitionEvent) => {
      if (!e.persisted) current.finish('pagehide');
    };
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      current.finish('navigation');
      observer.current = null;
    };
  }, [page]);
  useEffect(() => { observer.current?.observe(state, cached); }, [state, cached, page]);
  return (from: RetestFrom) => observer.current?.markRetest(from);
}
