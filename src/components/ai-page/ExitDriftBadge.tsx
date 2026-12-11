'use client';

/**
 * 归属地行尾「与上次对比」轻徽章：
 * - 无上次记录（null）：不渲染也不占位；
 * - pending（有上次记录但扫描未收口）：虚线小占位，避免手机折行跳动；
 * - same 且非 soft：静默安心态 <span>，带绿色 ✓；
 * - 变更或 ip_stability 为 warn/fail：可点击 <button>，展开进阶区并滚到 7 日记录。
 */

import type { AiExitDrift } from '@/lib/ai-page/view-model';

export interface ExitDriftBadgeProps {
  drift?: AiExitDrift | 'pending' | null;
  onClick?: () => void;
}

export function ExitDriftBadge({ drift, onClick }: ExitDriftBadgeProps) {
  if (!drift) return null;

  if (drift === 'pending') {
    return (
      <span className="qc-drift is-pending" aria-hidden="true">
        对比上次…
      </span>
    );
  }

  const cls = [
    'qc-drift',
    drift.soft ? 'is-soft' : '',
    drift.interactive ? 'is-link' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!drift.interactive) {
    return (
      <span className={cls} title={drift.title} aria-label={drift.ariaLabel}>
        <span>{drift.text}</span>
        <span className="qc-drift-ic" aria-hidden="true">
          ✓
        </span>
      </span>
    );
  }

  return (
    <button
      type="button"
      className={cls}
      title={drift.title}
      aria-label={drift.ariaLabel}
      onClick={onClick}
    >
      <span>{drift.text}</span>
    </button>
  );
}
