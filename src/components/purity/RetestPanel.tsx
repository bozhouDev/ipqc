'use client';

import { ArrowRight, Check, ChevronDown, Clock3, Pin, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { compareSnapshots, isFreshPair, type Baseline } from '@/lib/tools/comparison';
import styles from './retest.module.css';

export function shortTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getMonth()+1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export interface RetestProps {
  before: Baseline | null;
  current: Baseline | null;
  source: 'previous' | 'pinned' | 'selected';
  notice: string;
  canPin: boolean;
  onManage: () => void;
  onPin: () => void;
  onDefault?: () => void;
}

export function RetestPanel({
  before, current, source, notice, canPin, onManage, onPin, onDefault,
}: RetestProps) {
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded) panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded]);
  const rows = before && current && isFreshPair(before, current) ? compareSnapshots(before, current) : [];
  const changes = rows.filter((r) => r.changed);
  const delta = changes.some((r) => r.label === '纯净度') &&
    typeof before?.score === 'number' && typeof current?.score === 'number'
    ? current.score - before.score : null;
  const matches = rows.filter((r) => r.changed === false).length;
  const unknown = rows.length - changes.length - matches;
  const label = source === 'pinned' ? '固定对照' : source === 'selected' ? '所选记录' : '上次检测';
  const icon = source === 'pinned' ? <Pin size={14} /> : <Clock3 size={14} />;
  const summary = [matches + ' 项未变', unknown ? unknown + ' 项不可比' : ''].filter(Boolean).join(' · ');
  const manage = <button type="button" className={styles.manage} onClick={onManage} aria-haspopup="dialog">管理</button>;
  const changedFirst = [...changes].sort((a, b) => Number(b.label === '纯净度') - Number(a.label === '纯净度'));
  const shown = expanded ? rows : changedFirst.slice(0, 3);

  return (
    <section ref={panel} className={styles.panel} aria-label="本机自动对照" data-nosnippet data-replay-block="">
      {!rows.length || !before ? (
        <div className={styles.slim}>
          <span role="status">{icon}{notice}</span>{manage}
        </div>
      ) : !changes.length && !expanded ? (
        <div className={styles.slim}>
          <button type="button" className={styles.quiet} aria-expanded={false} onClick={() => setExpanded(true)}>
            {icon}与{source === 'previous' ? '上次' : label}相比，{summary}<ChevronDown size={14} />
          </button>{manage}
        </div>
      ) : (
        <>
          <div className={styles.head}>
            <span className={styles.from}>{icon}{label} · {shortTime(before.timestamp)}</span>
            {manage}
          </div>
          <div className={styles.status} role="status">
            <strong>{changes.length ? `${changes.length} 项发生变化` : '未发现可确认的变化'}</strong>
            <span>{summary}</span>
          </div>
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
                    {row.label === '纯净度' && delta !== null && (
                      <span className={styles.delta} aria-label={`比对照${delta > 0 ? '高' : '低'} ${Math.abs(delta)} 分`}>{delta > 0 ? '+' : ''}{delta}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={styles.tools}>
            <button type="button" className={styles.toggle} aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}>
              {expanded ? '收起明细' : `查看全部 ${rows.length} 项`}
              {expanded ? <X size={13} /> : <ChevronDown size={15} />}
            </button>
            {onDefault && <button type="button" onClick={onDefault}>恢复默认</button>}
            {canPin && <button type="button" onClick={onPin}><Pin size={13} />固定本次</button>}
          </div>
          {expanded && <p className={styles.foot}>按完整地址判断变化，展示时已打码。数据缺失或评分版本不同的项目不可比。</p>}
          {notice && <p className={styles.foot}>{notice}</p>}
        </>
      )}
    </section>
  );
}
