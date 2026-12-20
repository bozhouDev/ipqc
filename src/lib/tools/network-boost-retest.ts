import type { BoostReport, RetestBasis, RetestChange } from './network-boost-types';

export const RETEST_LABELS: Record<RetestChange, string> = {
  unknown: '不确定',
  unchanged: '没改设置',
  adjusted: '调整了设置',
  switched: '换了网络或节点',
};

// "same" only describes the measurement set. It cannot verify the underlying network.
export function retestBasis(before: BoostReport, after: BoostReport, change: RetestChange): RetestBasis {
  if ([before, after].some(r => r.totalScore === null || r.interruptedByVisibility ||
    r.speedTestFailed || !r.measuredCount)) return 'incomplete';
  if (change === 'switched' || before.includesSpeedTest !== after.includesSpeedTest ||
    before.speedNodeLabel !== after.speedNodeLabel ||
    before.manualBandwidth?.downMbps !== after.manualBandwidth?.downMbps ||
    before.manualBandwidth?.upMbps !== after.manualBandwidth?.upMbps ||
    before.dimensions.length !== after.dimensions.length) return 'different';
  for (const first of before.dimensions) {
    const second = after.dimensions.find(d => first.key === d.key);
    if (!second || first.measured !== second.measured || first.source !== second.source) return 'different';
    if (first.measured && (first.score === null || second.score === null)) return 'incomplete';
  }
  return 'same';
}

export function deltaBand(delta: number): string {
  if (delta === 0) return 'flat';
  const size = Math.abs(delta);
  return (delta < 0 ? 'down_' : 'up_') + (size <= 2 ? '1_2' : size <= 5 ? '3_5' : size <= 10 ? '6_10' : '11_plus');
}
