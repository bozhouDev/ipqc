'use client';

import { useComparisonView } from '@/lib/analytics/feature-visibility';
import { ArrowRight, ChevronDown, Clock3, Pin, PinOff } from 'lucide-react';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import type { HistoryReview, HistoryRound } from '@/lib/tools/history-review';
import type { HistoryEntry } from '@/types/ipqc';
import s from './history.module.css';

export function shortTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const time = date.toTimeString().slice(0, 8);
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

interface Props {
  review: HistoryReview;
  round: HistoryRound | null;
  onSelect: (id: string) => void;
  onPin: (entry: HistoryEntry | null) => void;
}

function emptyMessage(review: HistoryReview, round: HistoryRound | null) {
  if (!review.readable) return '无法读取本机记录，请检查浏览器存储设置。';
  if (round === 'running') return '正在检测，完成后会自动对比。';
  if (round === 'cached') return '点击「重新检测」获取本次结果，再查看变化。';
  if (round === 'lookup') return '查询其他 IP 不会加入本机对比。请先检测自己的网络。';
  if (round === 'incomplete') return '原有记录不受影响。请检查网络后重新检测。';
  if (round === 'unavailable') return '请检查浏览器存储空间，再重新检测。';
  if (review.current && review.current.id === review.fixed?.id) return '本次已固定，下一次自检会与它对比。';
  if (review.paused) return '已有记录会保留，仍可手动固定一份对照。';
  if (!review.current) return '下次完成本机自检后，结果会自动保存在这个浏览器。';
  if (typeof round === 'object' && round?.kind === 'paused') return '自动留档已恢复，下次自检开始保存。';
  return '已保存在本机。切换网络后，点击「换网复测」查看变化。';
}

export function HistoryComparison({ review, round, onSelect, onPin }: Props) {
  const { current, before, fixed, source, rows, choices, changed, unchanged, unknown } = review;
  const view = useComparisonView('drawer', review.readable && (before || !review.paused) ? current : null,
    before, rows, round === null);
  const currentLabel = round ? '本次' : '最近一次';
  const pinnedNow = current && current.id === fixed?.id;
  const pin = current && review.canPinCurrent && (
    <button type="button" className={s.pin} onClick={() => onPin(pinnedNow ? null : current)}>
      {pinnedNow ? <PinOff /> : <Pin />}{pinnedNow ? '取消固定' : '固定' + currentLabel}
    </button>
  );

  if (!current || !before) {
    return (
      <div ref={view} className={s.empty}>
        <Clock3 aria-hidden />
        <h3>{!review.readable ? '本机记录不可用'
          : round === 'cached' ? '这是上次检测结果'
          : round === 'incomplete' ? '本次未完成'
          : round === 'unavailable' ? '本次未保存'
          : review.paused && current ? '自动留档已关闭'
          : current ? '还没有可比结果' : '等待有效自检'}</h3>
        <p>{emptyMessage(review, round)}</p>
        {pin}
        {review.readable && choices.length > 0 && (
          <button type="button" className={s.link} onClick={() => onSelect(choices[0].id)}>与上次记录对比</button>
        )}
      </div>
    );
  }

  const referenceLabel = source === '上次' ? '上次检测' : source;
  const ordered = [...rows].sort((a, b) => Number(b.changed === true) - Number(a.changed === true));
  const scoreChange = rows.some((r) => r.label === '纯净度' && r.changed === true) &&
    before.score !== null && current.score !== null ? current.score - before.score : null;
  return (
    <section className={s.comparison} aria-label="检测差异" data-nosnippet data-replay-block="">
      <div ref={view} className={s.summary}>
        <div role="status">
          <h3>{changed ? <><strong>{changed}</strong> 项发生变化</>
            : unchanged ? `${unchanged} 项未变` : '暂无可比项'}</h3>
          {changed > 0 ? <p>{unchanged} 项未变{unknown ? ` · ${unknown} 项不可比` : ''}</p>
            : unknown > 0 && <p>{unknown} 项不可比</p>}
        </div>
        {pin}
      </div>
      <table className={s.grid}>
        <thead>
          <tr>
            <th scope="col">检测项</th>
            <th scope="col">
              {choices.length > 1 ? (
                <label className={s.picker}>
                  {referenceLabel}<ChevronDown aria-hidden />
                  <select aria-label="选择对照记录" value={before.id} onChange={(event) => onSelect(event.target.value)}>
                    {choices.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.id === fixed?.id ? '固定 · ' : ''}{shortTime(entry.timestamp)} · {formatDisplayIp(entry.ip, true)} · {entry.score ?? '—'} 分
                      </option>
                    ))}
                  </select>
                </label>
              ) : <span>{referenceLabel}</span>}
              <time dateTime={before.timestamp}>{shortTime(before.timestamp)}</time>
            </th>
            <th scope="col">
              <span>{currentLabel}检测</span>
              <time dateTime={current.timestamp}>{shortTime(current.timestamp)}</time>
            </th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((row) => (
            <tr key={row.label} data-changed={row.changed === true}>
              <th scope="row">{row.label}{row.changed === null && <small>不可比</small>}</th>
              <td>{row.left}</td>
              <td>
                {row.changed && <ArrowRight aria-label="有变化" />}
                {row.right}
                {row.label === '纯净度' && scoreChange !== null && (
                  <span className={s.delta}>({scoreChange > 0 ? '+' : ''}{scoreChange})</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={s.note}>
        <span>IP 已打码，按完整地址对比。{before.modelVersion !== current.modelVersion && '评分规则不同，分数不可比。'}</span>
        {review.temporary && <button type="button" className={s.link} onClick={() => onSelect('')}>恢复默认</button>}
        {review.usingPin && fixed && <button type="button" className={s.link} onClick={() => onPin(null)}>取消固定</button>}
      </div>
    </section>
  );
}
