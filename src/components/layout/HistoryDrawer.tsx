'use client';

import { History, LockKeyhole, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import { bucketHistoryCount, trackEvent, trackFeature } from '@/lib/analytics/client';
import { getSafeLocalStorage, handleConvertAutoToManualBaseline } from '@/lib/analytics/retention-cohort';
import {
  clearHistory, MAX_HISTORY_ENTRIES, readBaselineStatus, readHistoryState, setAutoBaselineDisabled, setBaseline,
} from '@/lib/probes/history';
import { historyReview, type HistoryRound, type LocalHistory } from '@/lib/tools/history-review';
import type { HistoryEntry } from '@/types/ipqc';
import { HistoryComparison, shortTime } from './HistoryComparison';
import { HistoryRecords } from './HistoryRecords';
import { readLocalHistory, useHistoryReview } from './HistoryReviewProvider';
import { useUi } from './ToastProvider';
import s from './history.module.css';

type Action = { kind: 'clear' } | { kind: 'unpin' } | { kind: 'toggle' } | { kind: 'pin'; entry: HistoryEntry };

export function HistoryDrawer() {
  const { historyOpen } = useUi();
  const shared = useHistoryReview();
  if (!historyOpen || !shared?.data) return null;
  return <HistoryDrawerModal data={shared.data} round={shared.round} />;
}

function HistoryDrawerModal({ data, round }: { data: LocalHistory; round: HistoryRound | null }) {
  const { closeHistory, bumpHistory, historySource } = useUi();
  const pathname = usePathname();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [records, setRecords] = useState(round === 'lookup' || (round === null && data.entries.length < 2));
  const [choice, setChoice] = useState<{ id: string; round: string } | null>(null);
  const [confirm, setConfirm] = useState<{ action: Action; fixedId?: string } | null>(null);
  const [error, setError] = useState('');
  const initialSize = useRef(data.entries.length);
  const defaultReview = historyReview(data, round);
  const review = choice && choice.round === defaultReview.current?.id
    ? historyReview(data, round, choice.id) : defaultReview;
  const { fixed, paused } = review;
  const hasData = data.entries.length > 0 || Boolean(data.baseline.entry) || !review.readable;

  function closeOrCancel() {
    if (confirm) setConfirm(null);
    else closeHistory();
  }

  useModalA11y({ open: true, containerRef: dialogRef, initialFocusRef: closeRef, onEscape: closeOrCancel });
  useEffect(() => {
    const dialog = dialogRef.current!;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    trackEvent('history_open', { entry_count_bucket: bucketHistoryCount(initialSize.current), source: historySource });
    return () => dialog.close?.();
  }, []);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (confirm) cancelRef.current?.focus();
    else if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) closeRef.current?.focus();
  }, [records, confirm]);

  function change(action: Action) {
    const storage = getSafeLocalStorage();
    const latest = readLocalHistory();
    const existing = readBaselineStatus(storage);
    const expected = confirm ? confirm.fixedId : fixed?.id;
    let ok = false;
    if (action.kind === 'toggle') {
      ok = latest.status === data.status && setAutoBaselineDisabled(!paused, storage) &&
        readHistoryState(storage).status === (paused ? 'enabled' : 'paused');
      if (ok) trackFeature('history_setting_change', { source: 'drawer', action: paused ? 'resume' : 'pause' });
    } else if (action.kind === 'clear') {
      ok = clearHistory(storage);
      if (ok) trackEvent('history_clear', { source: 'drawer' });
    } else if (existing.status !== 'corrupt_or_unreadable' && existing.value?.id === expected) {
      if (action.kind === 'unpin') {
        ok = Boolean(existing.value) && setBaseline(null, storage) && readBaselineStatus(storage).status === 'absent';
      } else {
        // 暂停期间允许主动固定实时自检，不补写历史。其余记录必须仍在本机，防止跨标签页误覆盖。
        const manual = typeof round === 'object' && round?.kind === 'paused' &&
          latest.status === 'paused' && round.entry.id === action.entry.id;
        const target = manual ? action.entry : latest.entries.find((entry) =>
          entry.id === action.entry.id && entry.timestamp === action.entry.timestamp);
        ok = !!target && handleConvertAutoToManualBaseline(target, storage) &&
          readBaselineStatus(storage).value?.id === target.id;
        if (ok && pathname === '/' && round !== 'lookup') {
          trackEvent('home_task_click', { tool: 'pin', mode: 'self' });
        }
      }
    }
    setError(ok ? '' : '记录已变更或无法写入，请检查浏览器存储设置后重试。');
    setConfirm(null);
    setChoice(null);
    bumpHistory();
  }

  function pin(entry: HistoryEntry | null) {
    const action: Action = entry ? { kind: 'pin', entry } : { kind: 'unpin' };
    if (fixed) setConfirm({ action, fixedId: fixed.id });
    else change(action);
  }

  function select(id: string) {
    setChoice(id && review.current ? { id, round: review.current.id } : null);
    setRecords(false);
  }

  const pending = confirm?.action;
  return (
    <dialog className={s.veil} ref={dialogRef} aria-modal="true" aria-labelledby="ipqc-history-title"
      data-replay-block="" data-nosnippet onCancel={(event) => { event.preventDefault(); closeOrCancel(); }}
      onClick={(event) => { if (event.target === event.currentTarget) closeOrCancel(); }}>
      <div className={s.sheet}>
        <header className={s.head}>
          <h2 id="ipqc-history-title"><History aria-hidden />历史对比</h2>
          {!pending && (
            <button className={s.toggle} type="button" role="switch" aria-label="自动留档"
              aria-checked={data.status === 'enabled'} disabled={data.status === 'unavailable'}
              onClick={() => change({ kind: 'toggle' })}>自动留档<span /></button>
          )}
          <button type="button" ref={closeRef} className={s.close}
            aria-label={pending ? '取消操作' : '关闭历史对比'} onClick={closeOrCancel}><X /></button>
        </header>
        {pending ? (
          <section className={s.confirm} aria-live="polite">
            <h3>{pending.kind === 'clear' ? '清空本机记录？' : pending.kind === 'unpin' ? '取消固定对照？' : '替换固定对照？'}</h3>
            <p>{pending.kind === 'clear' ? '全部检测历史和固定对照将被删除，无法恢复。自动留档开关保持不变。'
              : pending.kind === 'pin' ? `以后将优先与 ${shortTime(pending.entry.timestamp)} 的结果对比。`
                : '保留已有历史记录，之后不再优先使用这份对照。'}</p>
            <div className={s.confirmButtons}>
              <button type="button" ref={cancelRef} onClick={() => setConfirm(null)}>取消</button>
              <button type="button" data-danger={pending.kind === 'clear'} onClick={() => change(pending)}>
                {pending.kind === 'clear' ? '确认清空' : pending.kind === 'unpin' ? '确认取消固定' : '确认替换'}
              </button>
            </div>
          </section>
        ) : (
          <>
            <div className={s.tabs} role="group" aria-label="选择历史视图">
              <button type="button" aria-pressed={!records} onClick={() => setRecords(false)}>
                {round === null ? '最近对比' : '本次对比'}
              </button>
              <button type="button" aria-pressed={records} onClick={() => setRecords(true)}>
                历史记录<span>{data.entries.length}</span>
              </button>
            </div>
            {error && <div className={s.error} role="alert">{error}</div>}
            {!review.readable && <div className={s.error} role="alert">无法完整读取本机记录，请检查浏览器存储设置。</div>}
            <div className={s.body} data-full={Boolean(review.before || data.entries.length > 2)} ref={scrollRef}>
              {records ? <HistoryRecords entries={data.entries} review={review} onSelect={select} onPin={pin} />
                : <HistoryComparison review={review} round={round} onSelect={select} onPin={pin} />}
            </div>
            <footer className={s.footer}>
              <span role="status"><LockKeyhole />{paused ? '已停止留档，已有记录保留' :
                `仅存本机，最多 ${MAX_HISTORY_ENTRIES} 次`}</span>
              {hasData && <button type="button" onClick={() => setConfirm({ action: { kind: 'clear' } })}>
                <Trash2 />清空记录
              </button>}
            </footer>
          </>
        )}
      </div>
    </dialog>
  );
}
