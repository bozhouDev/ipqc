import type { FullScanState } from '@/types/ipqc';
import { isCheckInvite } from '@/lib/tools/check-invite';
import { trackFeature } from './client';

// 仅观察本轮首存人群，不执行实验分组。页面恢复或重新渲染不改变完检时的资格。
const firstHomeReceipts = new WeakSet<NonNullable<FullScanState['localRecord']>>();

export function isFirstHomeReceipt(receipt: FullScanState['localRecord']) {
  return !!receipt && firstHomeReceipts.has(receipt);
}

export function observeHistorySave(state: FullScanState) {
  const receipt = state.localRecord;
  if (!receipt || state.mode !== 'self' || state.phase !== 'complete') return;
  const first = receipt.status === 'saved' && receipt.first;
  const score = state.ipReport?.score;
  const candidate = Boolean(
    first && !state.error && !state.reportFailure && !state.ipReport?.isPrivate &&
    !state.ipReport?.dataFreshness.degraded && score && !score.insufficientEvidence && Number.isFinite(score.value) &&
    typeof document !== 'undefined' && document.visibilityState === 'visible' &&
    window.location.pathname === '/' && !isCheckInvite('purity', window.location),
  );
  if (candidate) firstHomeReceipts.add(receipt);
  trackFeature('history_save_result', {
    state: receipt.status,
    first: receipt.status === 'saved' ? (first ? 'yes' : 'no') : 'unknown',
    first_home: candidate ? 'yes' : 'no',
  });
}
