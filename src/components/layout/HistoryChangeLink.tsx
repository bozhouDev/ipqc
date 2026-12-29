'use client';

import { useComparisonView } from '@/lib/analytics/feature-visibility';
import { ChevronRight } from 'lucide-react';
import { historyReview, type HistoryReview } from '@/lib/tools/history-review';
import { useHistoryReview } from './HistoryReviewProvider';
import { useUi } from './ToastProvider';

export function ChangeLink({ review, onOpen }: { review: HistoryReview; onOpen: () => void }) {
  const view = useComparisonView('notice', review.current, review.before, review.rows);
  if (!review.changed && !review.unchanged) return null;
  const hasChanges = review.changed > 0;
  const label = hasChanges
    ? `与${review.source}相比，${review.changed} 项变化`
    : `与${review.source}相比，已核对 ${review.unchanged} 项未变`;
  return (
    <button
      ref={view}
      type="button"
      className={`qc-history-link${hasChanges ? '' : ' is-unchanged'}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      data-nosnippet
      data-replay-block=""
      data-l1-auto-diff={review.source === '自动对照' ? 'true' : undefined}
    >
      <span>{label}</span>
      <ChevronRight aria-hidden />
    </button>
  );
}

export function HistoryChangeLink() {
  const { openHistory } = useUi();
  const shared = useHistoryReview();
  if (!shared?.data || !shared.round || typeof shared.round === 'string') return null;
  return <ChangeLink review={historyReview(shared.data, shared.round)} onOpen={() => openHistory('notice')} />;
}
