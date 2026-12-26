'use client';

import { LockKeyhole, Pin, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUi } from '@/components/layout/ToastProvider';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import { countryCodeToZhName, formatDisplayIp } from '@/components/ui/theme-tokens';
import { trackEvent } from '@/lib/analytics/client';
import { getSafeLocalStorage, handleConvertAutoToManualBaseline } from '@/lib/analytics/retention-cohort';
import {
  AUTO_BASELINE_DISABLED_KEY, BASELINE_STORAGE_KEY, HISTORY_STORAGE_KEY,
  clearHistory, readBaselineStatus, readHistoryState, setAutoBaselineDisabled, setBaseline,
} from '@/lib/probes/history';
import { earlierChecks, isFreshPair, snapshot, type Baseline } from '@/lib/tools/comparison';
import type { FullScanState } from '@/types/ipqc';
import { RetestPanel, shortTime } from './RetestPanel';
import s from './retest.module.css';

function readLocal() {
  const storage = getSafeLocalStorage();
  return { ...readHistoryState(storage), fixed: readBaselineStatus(storage) };
}
type LocalData = ReturnType<typeof readLocal>;
type Change = { kind: 'clear' | 'unpin' | 'toggle' } | { kind: 'pin'; entry: Baseline };

function Manager({
  data, current, options, selected, onSelect, onChange, onClose,
}: {
  data: LocalData;
  current: Baseline | null;
  options: Baseline[];
  selected?: string;
  onSelect: (id: string) => void;
  onChange: (change: Change) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState<Change | null>(null);
  const fixed = data.fixed.value;
  const hasData = Boolean(data.entries.length || fixed || data.status === 'unavailable' || data.fixed.status === 'corrupt_or_unreadable');
  const paused = data.status === 'paused';
  const unavailable = data.status === 'unavailable';
  const closeOrCancel = () => confirm ? setConfirm(null) : onClose();
  useModalA11y({ open: true, containerRef: modal, initialFocusRef: close, onEscape: closeOrCancel });
  useEffect(() => {
    const node = modal.current;
    if (!node) return;
    if (typeof node.showModal === 'function') node.showModal();
    else node.setAttribute('open', '');
    return () => node.close?.();
  }, []);
  function pin(entry: Baseline) {
    if (fixed) setConfirm({ kind: 'pin', entry });
    else onChange({ kind: 'pin', entry });
  }
  return createPortal(
    <dialog ref={modal} className={s.veil} data-replay-block="" data-nosnippet
      aria-labelledby={titleId} aria-modal="true"
      onCancel={(e) => { e.preventDefault(); closeOrCancel(); }}
      onClick={(e) => { if (e.target === e.currentTarget) closeOrCancel(); }}>
      <div className={s.sheet}>
        <div className={s.top}>
          <h2 id={titleId}>管理本机对照</h2>
          <button ref={close} type="button" onClick={onClose} aria-label="关闭管理"><X size={18}/></button>
        </div>
        {confirm ? (
          <div className={s.confirm}>
            <h3>{confirm.kind === 'clear' ? '清空全部本机检测记录？'
              : confirm.kind === 'unpin' ? '取消固定对照？' : '替换固定对照？'}</h3>
            <p>{confirm.kind === 'clear' ? '本机检测历史和固定对照都会被删除，无法恢复。自动留档开关保持不变。'
              : confirm.kind === 'unpin' ? '恢复默认对比方式，保留检测历史。'
              : confirm.kind === 'pin' ? `以后都与 ${shortTime(confirm.entry.timestamp)} 的结果对比。` : ''}</p>
            <div className={s.tools}>
              <button type="button" autoFocus onClick={() => setConfirm(null)}>返回</button>
              <button type="button" className={s.action} onClick={() => onChange(confirm)}>
                {confirm.kind === 'clear' ? '确认清空' : confirm.kind === 'unpin' ? '确认取消固定' : '确认替换'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className={s.toggleLine}>
              <strong>自动留档</strong>
              <button type="button" className={s.switch} role="switch" disabled={unavailable}
                aria-label="自动留档" aria-checked={data.status === 'enabled'}
                onClick={() => onChange({ kind: 'toggle' })}><span/></button>
            </div>
            <p className={s.muted}>
              {unavailable ? '当前无法读取本机记录，请检查浏览器存储权限。'
                : paused ? '已关闭。已有记录仍保留，仍可单独固定一份对照。重新开启后从下一次实时自检开始保存。'
                : '仅在此浏览器保存最近 30 次有效自检的出口 IP 和检测摘要。关闭后停止新增，已有记录仍保留。'}
            </p>
            {fixed && (
              <div className={s.pinRow}>
                <div><b><Pin size={13}/>固定对照</b><span>{shortTime(fixed.timestamp)} · {formatDisplayIp(fixed.ip, true)}</span></div>
                <button type="button" onClick={() => setConfirm({ kind: 'unpin' })}>取消固定</button>
              </div>
            )}
            {current && current.id !== fixed?.id && (
              <button type="button" className={s.action} onClick={() => pin(current)}><Pin size={14}/>固定本次，以后都和它比</button>
            )}
            {options.length > 0 && (
              <>
                <h3>选择一条历史对照</h3>
                <p className={s.muted}>临时选择只用于本轮。固定后，后续复测将优先和它对比。</p>
                <div className={s.history}>
                  {options.map((entry, i) => (
                    <div className={s.historyRow} key={entry.id}>
                      <button type="button" className={s.record} aria-pressed={selected === entry.id}
                        onClick={() => onSelect(entry.id)}>
                        <b>{entry.id === fixed?.id ? '已固定 · ' : i === 0 ? '上次 · ' : ''}{shortTime(entry.timestamp)}</b>
                        <span>{countryCodeToZhName(entry.countryCode)} · {formatDisplayIp(entry.ip, true)} · {entry.score == null ? '未评分' : `${entry.score} 分`}</span>
                      </button>
                      {entry.id !== fixed?.id && (
                        <button type="button" onClick={() => pin(entry)}>固定</button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className={s.privacy}><LockKeyhole size={14}/>对照记录仅保留在本机，不随邀请发出。</div>
            {hasData && (
              <button type="button" className={s.clear} onClick={() => setConfirm({ kind: 'clear' })}>
                <Trash2 size={14}/>清空本机记录
              </button>
            )}
          </>
        )}
      </div>
    </dialog>, document.body,
  );
}

export function LocalComparison({ state, cached }: { state: FullScanState; cached: boolean }) {
  const { historyVersion, bumpHistory, showToast } = useUi();
  const [data, setData] = useState<LocalData | null>(null);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<{ round: string; id: string } | null>(null);
  const current = useMemo(() => snapshot(state), [state]);
  useLayoutEffect(() => {
    function sync() { setData(readLocal()); }
    const onStorage = (event: StorageEvent) => {
      if (!event.key || [HISTORY_STORAGE_KEY, BASELINE_STORAGE_KEY, AUTO_BASELINE_DISABLED_KEY].includes(event.key)) sync();
    };
    sync();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [historyVersion, state.completedAt]);

  if (state.mode !== 'self' || !data || state.ipReport?.isPrivate) return null;
  const fixed = data.fixed.value;
  const record = state.localRecord;
  const busy = state.phase !== 'complete' && state.phase !== 'error';
  const failed = state.phase === 'error' || state.error || state.reportFailure ||
    state.ipReport?.dataFreshness?.degraded || record?.status === 'incomplete';
  const readable = data.status !== 'unavailable' && data.fixed.status !== 'corrupt_or_unreadable';
  const paused = data.status === 'paused';
  const fresh = !cached && !busy && !failed ? current : null;
  const hasCopy = record?.status === 'saved' &&
    data.entries.some((row) => row.id === record.id && row.timestamp === current?.timestamp);
  const canPin = Boolean(fresh && readable && (hasCopy || paused));
  const prior = fresh ? earlierChecks(data.entries, fresh) : [];
  const usablePin = fixed && fresh && isFreshPair(fixed, fresh) ? fixed : null;
  const options = usablePin && !prior.some((row) => row.timestamp === usablePin.timestamp)
    ? [...prior, usablePin] : prior;
  const selected = choice && current?.timestamp === choice.round ? options.find((row) => row.id === choice.id) : null;
  const before = selected ?? usablePin ?? (paused || !hasCopy ? null : prior[0] ?? null);
  const source = usablePin && before?.id === usablePin.id ? 'pinned' : selected ? 'selected' : 'previous';

  function change(action: Change) {
    const storage = getSafeLocalStorage();
    const latest = readLocal();
    let ok = false;
    if (action.kind === 'toggle') {
      ok = latest.status === data?.status && setAutoBaselineDisabled(!paused, storage) &&
        readHistoryState(storage).status === (paused ? 'enabled' : 'paused');
    } else if (action.kind === 'clear') {
      ok = clearHistory(storage);
    } else if (latest.fixed.value?.id === fixed?.id && latest.fixed.status !== 'corrupt_or_unreadable') {
      if (action.kind === 'unpin') {
        ok = !!fixed && setBaseline(null, storage) && readBaselineStatus(storage).status === 'absent';
      } else if (action.kind === 'pin') {
        // 关掉自动留档后，用户仍能明确选择固定本次。只写独立基准，不补写滚动历史。
        const manualOnly = latest.status === 'paused' && fresh && fresh.id === action.entry.id;
        const item = manualOnly ? fresh : latest.entries.find((row) => row.id === action.entry.id);
        ok = !!item && item.timestamp === action.entry.timestamp &&
          handleConvertAutoToManualBaseline(item, storage) && readBaselineStatus(storage).value?.id === item.id;
        if (ok) trackEvent('home_task_click', { tool: 'pin', mode: 'self' });
      }
    }
    setData(readLocal());
    bumpHistory();
    setChoice(null);
    setOpen(false);
    if (!ok) showToast('记录已变更或浏览器无法保存，请重新检查。', 'warn');
    else if (action.kind === 'clear') showToast('已清空本机检测历史和对照。', 'success');
    else if (action.kind === 'pin') showToast('已固定，后续检测将与这次结果对比。', 'success');
  }

  const notice = busy ? (paused ? '自动留档已关闭' : '检测中，完成后自动对比') :
    failed ? '本轮未完成，未写入记录。' :
    cached ? '这是缓存结果。换网后请重新检测。' :
    !readable ? '无法读取本机记录，请检查存储设置。' :
    record?.status === 'unavailable' ? '未能保存，请检查浏览器本地存储。' :
    paused ? '自动留档已关闭' :
    !hasCopy ? '下次完整自检后会自动留档' :
    current?.id === fixed?.id ? '本次已固定，后续检测会与它对比。' :
    before ? '' : '已存本机，换网复测时自动对比';
  if (busy && !fixed && !data.entries.length) return null;
  return (
    <>
      <RetestPanel
        key={`${current?.timestamp}:${before?.id}`}
        current={fresh} before={before} notice={notice} source={source}
        canPin={canPin && !fixed}
        onPin={() => { if (current) change({ kind: 'pin', entry: current }); }}
        onManage={() => setOpen(true)}
        onDefault={selected ? () => setChoice(null) : undefined}
      />
      {open && (
        <Manager data={data} current={canPin ? current : null}
          options={options} selected={before?.id}
          onClose={() => setOpen(false)}
          onSelect={(id) => {
            if (current) setChoice({ id, round: current.timestamp });
            setOpen(false);
          }}
          onChange={change} />
      )}
    </>
  );
}
