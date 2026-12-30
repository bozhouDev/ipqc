import type { EgressTaskTiming, EgressTiming } from '@/lib/probes/egress';
import type { ScanTimingSummary } from '@/types/ipqc';
import { bucketScanTotalMs, isAnalyticsEnabledOnClient, trackFeature } from './client';
import { probeBuckets } from './egress-fields.mjs';
import { validFeatureData } from './feature-data';

const limits = [250, 500, 1000, 2000, 3000, 4000, 5000, 8000, 12000];

export function probeBucket(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const i = limits.findIndex((limit) => ms < limit);
  return probeBuckets[i < 0 ? limits.length : i];
}

function outcome(task: EgressTaskTiming) {
  const status = task.reachable ? 'ok' : 'missing';
  return task.timeouts === 0 ? status : status + '_t' + task.timeouts;
}

export function isMobileHome() {
  return typeof window !== 'undefined' && window.location.pathname === '/' &&
    window.innerWidth > 0 && window.innerWidth < 768;
}

// The observer belongs to one live scan, not a React render or a cached report.
// Do not mix a backgrounded tab's throttled timers into foreground latency.
export function beginHomeEgressTiming(signal: AbortSignal) {
  if (!isMobileHome() || !isAnalyticsEnabledOnClient() ||
      document.visibilityState !== 'visible' || signal.aborted) return;

  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  document.addEventListener('visibilitychange', interrupt, { once: true, signal });
  let sent = false;
  return (timing: EgressTiming | undefined, scan: ScanTimingSummary | null | undefined) => {
    document.removeEventListener('visibilitychange', interrupt);
    if (sent || !timing || !scan || interrupted || signal.aborted || document.visibilityState !== 'visible' ||
        window.location.pathname !== '/') return;
    sent = true;

    const { sample, last } = timing;
    const data = {
      queue_mode: timing.pooled ? 'pooled' : 'conservative',
      scan_tail: scan.lastUnit === 'egress' ? 'egress' : 'other',
      scan_bucket: bucketScanTotalMs(scan.totalMs),
      probe_id: sample.id,
      probe_wait: probeBucket(sample.queueMs),
      probe_run: probeBucket(sample.elapsedMs),
      probe_end: outcome(sample),
      tail_id: last.id,
      tail_wait: probeBucket(last.queueMs),
      tail_run: probeBucket(last.elapsedMs),
      tail_end: outcome(last),
      tail_gap: probeBucket(timing.gapMs),
    };
    if (validFeatureData('home_egress_timing', data)) trackFeature('home_egress_timing', data);
  };
}
