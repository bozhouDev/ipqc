'use client';

import { Pin, PinOff } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import {
  loadHistory,
  readBaseline,
  setBaseline,
  BASELINE_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
} from '@/lib/probes/history';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { compareSnapshots, snapshot, type Baseline } from '@/lib/tools/comparison';
import { Finding, PrivateSummary, Retry } from './Controls';
import s from './tools.module.css';

function timestamp(date: string) {
  return new Date(date).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function CompareTool() {
  const { historyVersion, bumpHistory, showToast } = useUi();
  const { state, rescan } = useIpqcScan({ scanOptions: { skipAi: true, egressProfile: 'home' } });
  const current = useMemo(() => snapshot(state), [state]);
  useEffect(() => {
    if (state.completedAt) bumpHistory();
  }, [state.completedAt, bumpHistory]);
  const [pinned, setPinned] = useState<Baseline | null>(null);
  const [list, setList] = useState<Baseline[]>([]);
  const [choice, setChoice] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const busy = state.phase !== 'complete' && state.phase !== 'error';

  useEffect(() => {
    function read() {
      setPinned(readBaseline());
      setList(
        loadHistory().filter(
          (h) => !current || Date.parse(h.timestamp) < Date.parse(current.timestamp),
        ),
      );
    }
    read();
    function sync(e: StorageEvent) {
      if (!e.key || e.key === BASELINE_STORAGE_KEY || e.key === HISTORY_STORAGE_KEY) read();
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [historyVersion, current]);

  function pin(value: Baseline | null) {
    if (!setBaseline(value)) {
      showToast('当前浏览器无法保存本地记录，请检查存储设置', 'warn');
      return;
    }
    setPinned(value);
    setChoice('');
    setOnlyChanges(false);
    bumpHistory();
    showToast(value ? '已将当前结果固定为正常状态' : '已取消固定', 'success');
    trackEvent('tool_action', { tool: 'compare', action: value ? 'pin' : 'unpin' });
  }

  const before = list.find((h) => h.id === choice) ?? pinned ?? list[0];
  const rows = before && current ? compareSnapshots(before, current, reveal) : [];
  const changed = rows.filter((r) => r.changed);
  const unknown = rows.filter((r) => r.changed === null).length;
  const same = current && before && current.timestamp === before.timestamp;
  const title = same
    ? '正常状态已固定，等待下一次复测'
    : !before
      ? '从一次正常的连接开始'
      : changed.length
        ? `发现 ${changed.length} 项变化`
        : '可比较的项目没有变化';
  const advice =
    !before || same
      ? '网络正常时固定本次结果。换网或遇到问题后，再点重新检测。'
      : changed.length
        ? '先核对变化项是否符合预期。数据库更新和解析器轮换也可能影响结果。'
        : '如果问题依旧，继续核对目标服务的状态和具体报错。';
  return (
    <div className={s.panel} data-nosnippet data-replay-block="">
      <div className={s.toolbar}>
        <span>{current ? '本次检测　' + timestamp(current.timestamp) : '本机网络对比'}</span>
        <Retry
          busy={busy}
          onClick={() => {
            trackEvent('tool_action', { tool: 'compare', action: 'retest' });
            void rescan();
          }}
        />
      </div>
      {mounted && busy && (
        <p className={s.pending} role="status">
          正在核对本次网络…
        </p>
      )}
      {state.phase === 'error' && (
        <p role="alert">未获取有效出口，请稍后重试。已固定的记录不受影响。</p>
      )}
      {current && (
        <>
          <Finding title={title} tone={changed.length ? 'warn' : 'muted'}>
            {advice}
          </Finding>
          <div className={s.toolbar}>
            {!same && (
              <button className={s.primary} type="button" onClick={() => pin(current)}>
                <Pin size={16} />
                {pinned ? '改用本次作为正常状态' : '固定本次为正常状态'}
              </button>
            )}
            {pinned && (
              <button className={s.secondary} type="button" onClick={() => pin(null)}>
                <PinOff size={15} />
                取消固定
              </button>
            )}
          </div>
          {before && (
            <>
              <div className={s.toolbar}>
                <select
                  aria-label="选择对比记录"
                  value={pinned === before ? '' : before.id}
                  onChange={(e) => {
                    setChoice(e.target.value);
                    setOnlyChanges(false);
                  }}
                >
                  {pinned && <option value="">已固定 · {timestamp(pinned.timestamp)}</option>}
                  {list.map((h) => (
                    <option key={h.id} value={h.id}>
                      {timestamp(h.timestamp)} · {h.ipTypeLabel}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={onlyChanges}
                    onChange={(e) => setOnlyChanges(e.target.checked)}
                  />{' '}
                  只看变化
                </label>
                <button className={s.link} type="button" onClick={() => setReveal(!reveal)}>
                  {reveal ? '打码' : '显示地址'}
                </button>
              </div>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>检查项</th>
                    <th>对比记录</th>
                    <th>本次</th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .filter((r) => !onlyChanges || r.changed)
                    .map((r) => (
                      <tr key={r.label} data-changed={r.changed === true}>
                        <th>
                          {r.label}
                          {r.changed && <small>有变化</small>}
                          {r.changed === null && <small>不可比</small>}
                        </th>
                        <td>{r.left}</td>
                        <td>{r.right}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {onlyChanges && !changed.length && <p className={s.advice}>没有发现已确认的变化。</p>}
              <p className={s.time}>
                {unknown ? `${unknown} 项缺少同口径数据。旧记录可能没有保存这些项目。` : ''}
                评分规则口径不同时自动标记分数不可比。地址默认打码，变化按完整地址判断。
              </p>
              {!same && (
                <PrivateSummary
                  tool="compare"
                  text={[
                    'IPQC · 复测对比',
                    title,
                    changed.map((r) => r.label).join('、'),
                    `${unknown} 项不可比较`,
                    'https://ipqc.cc/compare',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
