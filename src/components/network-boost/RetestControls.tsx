'use client';

import { useState } from 'react';
import { RETEST_LABELS } from '@/lib/tools/network-boost-retest';
import type { RetestChange } from '@/lib/tools/network-boost-types';
import s from './network-boost.module.css';

export function RetestControls({ onRun, example }: {
  onRun: (change: RetestChange) => void;
  example: boolean;
}) {
  const [change, setChange] = useState<RetestChange>('unknown');
  return (
    <>
      {example ? (
        <span className={s.retestStickyMsg}>示例复测，不会发起网络请求</span>
      ) : (
        <label className={s.retestChoice}>
          <span>与上次相比 <small>选填</small></span>
          <select value={change} onChange={e => setChange(e.target.value as RetestChange)}>
            {Object.entries(RETEST_LABELS).map(([key, label]) => (
              <option value={key} key={key}>{label}</option>
            ))}
          </select>
        </label>
      )}
      <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={() => onRun(change)}>
        {example ? '查看复测示例' : '开始复测'}
      </button>
    </>
  );
}
