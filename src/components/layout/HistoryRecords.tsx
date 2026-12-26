'use client';

import { ArrowUpRight, Check, Clock3, Copy, Pin, PinOff } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { countryCodeToZhName, formatDisplayIp, getTierMeta } from '@/components/ui/theme-tokens';
import { getHistoryEntryEnvBadges } from '@/lib/probes/history';
import { SCORING_MODEL_VERSION } from '@/lib/scoring/rules-metadata';
import type { HistoryReview } from '@/lib/tools/history-review';
import type { HistoryEntry } from '@/types/ipqc';
import { useUi } from './ToastProvider';
import { shortTime } from './HistoryComparison';
import s from './history.module.css';

interface Props {
  entries: HistoryEntry[];
  review: HistoryReview;
  onSelect: (id: string) => void;
  onPin: (entry: HistoryEntry | null) => void;
}

export function HistoryRecords({ entries, review, onSelect, onPin }: Props) {
  const { maskIp, maskIpReady, closeHistory, requestInPageLookup } = useUi();
  const router = useRouter();
  const pathname = usePathname();
  const masked = !maskIpReady || maskIp;
  const [copied, setCopied] = useState('');
  const [failed, setFailed] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function copy(entry: HistoryEntry) {
    try {
      await navigator.clipboard.writeText(entry.ip);
      setFailed('');
      setCopied(entry.id);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(''), 1800);
    } catch {
      setFailed(entry.id);
    }
  }

  function lookup(ip: string) {
    // 通过内存交接，避免完整地址出现在链接预取、地址栏和浏览记录里。
    requestInPageLookup(ip);
    closeHistory();
    if (pathname !== '/') router.push('/');
  }

  const { current, fixed, choices, paused, readable } = review;
  const latest = entries[0];
  if (!latest && !fixed) {
    return <div className={s.empty}>
      <Clock3 aria-hidden />
      <h3>暂无本机记录</h3>
      <p>{!readable ? '请检查浏览器存储设置。' : paused ? '开启自动留档后，从下一次有效自检开始保存。'
        : '每次有效自检后，结果会保存在当前浏览器。'}</p>
    </div>;
  }

  return (
    <div className={s.records}>
      {fixed && !entries.some((entry) => entry.id === fixed.id) && (
        <div className={s.separatePin}>
          <div>固定对照 · {shortTime(fixed.timestamp)}<br />{formatDisplayIp(fixed.ip, masked)}</div>
          <button type="button" className={s.link} onClick={() => onPin(null)}>取消固定</button>
        </div>
      )}
      {entries.map((entry, index) => {
        const isCurrent = entry.id === current?.id;
        const canCompare = readable && choices.some((choice) => entry.id === choice.id);
        const pinned = fixed?.id === entry.id;
        const tier = getTierMeta(entry.grade);
        const delta = index > 0 && latest.modelVersion && entry.modelVersion === latest.modelVersion &&
          entry.score !== null && latest.score !== null ? latest.score - entry.score : null;
        const badges = getHistoryEntryEnvBadges(entry, index > 0, latest.modelVersion || SCORING_MODEL_VERSION);
        return (
          <article key={entry.id} className={s.entry}>
            <div className={s.entryTop}>
              <div className={s.entryDetails}>
                <div className={s.entryTitle}>
                  <b>{formatDisplayIp(entry.ip, masked)}</b>
                  {index === 0 && <span>最新</span>}
                  {pinned && <span>已固定</span>}
                </div>
                <div className={s.origin}>
                  <time dateTime={entry.timestamp}>{shortTime(entry.timestamp)}</time>
                  {entry.countryCode && <span>{countryCodeToZhName(entry.countryCode)}</span>}
                  {entry.asnOrg && <span>{entry.asnOrg}</span>}
                </div>
              </div>
              <div className={s.score} style={{ color: tier.toneVar }}>
                <b>{entry.score ?? '—'}</b>
                <span>{tier.gradeLabel}</span>
              </div>
            </div>
            {badges.length > 0 && <div className={s.badges}>{badges.join(' · ')}</div>}
            <div className={s.actions}>
              {canCompare && (
                <button type="button" className={s.link} onClick={() => onSelect(entry.id)}>
                  与{current?.id === latest.id ? '最新' : '本次'}对比
                </button>
              )}
              {readable && (
                <button type="button" onClick={() => onPin(pinned ? null : entry)}>
                  {pinned ? <PinOff /> : <Pin />}{pinned ? '取消固定' : isCurrent ? '固定本次' : '固定'}
                </button>
              )}
              <span className={s.grow} />
              {delta !== null && delta !== 0 && <span className={s.scoreDelta}>最新 {delta > 0 ? '+' : ''}{delta} 分</span>}
              <button type="button" title="复制完整 IP" aria-label="复制完整 IP" onClick={() => void copy(entry)}>
                {copied === entry.id ? <Check /> : <Copy />}
              </button>
              <button type="button" title="重新检测此 IP" aria-label="重新检测此 IP" onClick={() => lookup(entry.ip)}>
                <ArrowUpRight />
              </button>
            </div>
            {copied === entry.id && <small role="status">已复制完整 IP</small>}
            {failed === entry.id && <small role="alert">复制失败，请检查浏览器权限。</small>}
          </article>
        );
      })}
    </div>
  );
}
