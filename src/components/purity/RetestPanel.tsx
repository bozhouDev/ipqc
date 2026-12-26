'use client';

import { ArrowRight, Check, ChevronDown, Pin, RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { compareSnapshots, isFreshPair, type Baseline } from '@/lib/tools/comparison';
import styles from './retest.module.css';

interface Props {
  before: Baseline;
  current: Baseline | null;
  busy: boolean;
  cached: boolean;
  failed: boolean;
  retryAbove?: boolean;
  automatic: boolean;
  onRetest: () => void;
  panelRef?: RefObject<HTMLElement | null>;
  onRemove?: () => void;
}

function dateLabel(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function RetestPanel({
  before, current, busy, cached, failed, automatic, onRetest, onRemove, panelRef, retryAbove,
}: Props) {
  const [confirm, setConfirm] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (expanded) panelRef?.current?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, panelRef]);
  useEffect(() => {
    if (busy) {
      setExpanded(false);
      setConfirm(false);
    }
  }, [busy]);
  const fresh = !busy && !failed && !cached && current && isFreshPair(before, current);
  const rows = fresh ? compareSnapshots(before, current) : [];
  const changed = rows.filter((r) => r.changed === true);
  const unchanged = rows.filter((r) => r.changed === false).length;
  const unknown = rows.length - changed.length - unchanged;
  const shown = expanded ? rows : changed.slice(0, 2);
  const waiting = !fresh && !busy && !failed;
  const title = busy ? '正在复测，完成后自动对比'
    : failed ? '这次没测完整，对照已保留'
    : waiting ? '对照已保存在本机'
    : changed.length ? `${changed.length} 项发生变化`
    : unchanged ? `${unchanged} 项已核对，未见变化`
    : '本次没有可比项目';
  const note = busy ? '正在核对本轮结果，不使用上一轮的缓存。'
    : failed ? retryAbove ? '恢复网络后点「重新识别」，即可继续对比。' : '请检查网络连接后重试。本次不判断变化。'
    : waiting ? cached ? '当前是上次结果，复测会重新检查本机。' : '换节点或 Wi-Fi 后，再测一次。'
    : [changed.length > 0 && `${unchanged} 项未变`, unknown > 0 && `${unknown} 项不可比`].filter(Boolean).join(' · ');

  return (
    <section ref={panelRef} className={styles.panel} aria-label="换网复测" data-nosnippet data-replay-block="">
      <div className={styles.meta}>
        <span><Pin size={13} />{automatic ? '自动对照' : '本机对照'} · {dateLabel(before.timestamp)}</span>
        {onRemove && !confirm && !busy && (
          <button type="button" onClick={() => setConfirm(true)}>取消对照</button>
        )}
      </div>
      {confirm && onRemove && !busy ? (
        <div className={styles.confirm} role="group" aria-label="确认取消对照">
          <span>移除这份对照？检测历史会保留。</span>
          <button type="button" onClick={() => setConfirm(false)}>保留</button>
          <button type="button" onClick={() => { setConfirm(false); onRemove(); }}>确认移除</button>
        </div>
      ) : null}
      <div className={styles.header}>
        <div className={styles.title} role="status" aria-live="polite">
          <strong>{title}</strong>
          {note && <span>{note}</span>}
        </div>
        {!retryAbove && (
          <button className={styles.retest} disabled={busy} type="button" onClick={onRetest}>
            <RefreshCw size={15} />{busy ? '检测中…' : failed ? '重新检测' : fresh ? '再测一次' : '复测并对比'}
          </button>
        )}
      </div>
      {fresh && (
        <>
          {shown.length > 0 && (
            <table className={styles.results}>
              <thead><tr><th scope="col">检查项</th><th scope="col">对照</th><th scope="col">本次</th></tr></thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.label} data-changed={row.changed === true}>
                    <th scope="row">{row.label}{row.changed === null && <small>不可比</small>}</th>
                    <td>{row.left}</td>
                    <td>
                      {row.changed === true ? <ArrowRight size={13} aria-label="有变化" /> :
                        row.changed === false ? <Check size={13} aria-label="未变" /> : null}
                      {row.right}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            type="button" aria-expanded={expanded} className={styles.toggle}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起明细' : `查看全部 ${rows.length} 项`}
            {expanded ? <X size={13} /> : <ChevronDown size={15} />}
          </button>
          {expanded && (
            <p className={styles.foot}>地址已打码，按完整地址比较。缺少数据或评分版本不同的项目不作判断。</p>
          )}
        </>
      )}
    </section>
  );
}
