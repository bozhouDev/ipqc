'use client';

import { BOOST_ALL_OS, BOOST_PRESET_LIST } from '@/lib/tools/network-boost-presets';
import type {
  BoostOs,
  BoostScenarioId,
  BoostSimRetestMode,
} from '@/lib/tools/network-boost-types';
import s from './network-boost.module.css';

interface ReviewBarProps {
  visible: boolean;
  scene: BoostScenarioId;
  os: BoostOs;
  simRetest: BoostSimRetestMode;
  presetIncludesSpeed: boolean;
  onSceneChange: (next: BoostScenarioId) => void;
  onOsChange: (next: BoostOs) => void;
  onSimRetestChange: (next: BoostSimRetestMode) => void;
  onPresetSpeedChange: (inc: boolean) => void;
  onHide: () => void;
}

export function ReviewBar({
  visible,
  scene,
  os,
  simRetest,
  presetIncludesSpeed,
  onSceneChange,
  onOsChange,
  onSimRetestChange,
  onPresetSpeedChange,
  onHide,
}: ReviewBarProps) {
  if (!visible) return null;

  return (
    <aside className={s.reviewBar} aria-label="评审演示条">
      <div className={s.reviewGroup}>
        <span className={s.reviewTag}>
          <span className={s.reviewDot} aria-hidden="true" />
          评审条
        </span>

        <span className={s.reviewCtrl}>
          <label htmlFor="nb-rev-scene">场景</label>
          <select
            id="nb-rev-scene"
            value={scene}
            onChange={(e) => onSceneChange(e.target.value as BoostScenarioId)}
          >
            {BOOST_PRESET_LIST.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </span>

        <span className={s.reviewCtrl}>
          <label htmlFor="nb-rev-os">模拟系统</label>
          <select
            id="nb-rev-os"
            value={os}
            onChange={(e) => onOsChange(e.target.value as BoostOs)}
          >
            {BOOST_ALL_OS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </span>

        <span className={s.reviewCtrl}>
          <label>模拟复测</label>
          <span className={s.reviewSeg} role="group" aria-label="选择模拟复测结果">
            <button
              type="button"
              aria-pressed={simRetest === 'improved'}
              onClick={() => onSimRetestChange('improved')}
            >
              改善
            </button>
            <button
              type="button"
              aria-pressed={simRetest === 'no_change'}
              onClick={() => onSimRetestChange('no_change')}
            >
              无改善
            </button>
            <button
              type="button"
              aria-pressed={simRetest === 'worse'}
              onClick={() => onSimRetestChange('worse')}
            >
              变差
            </button>
          </span>
        </span>

        <span className={s.reviewCtrl}>
          <label>示例口径</label>
          <span className={s.reviewSeg} role="group" aria-label="切换示例报告是否含测速">
            <button
              type="button"
              aria-pressed={presetIncludesSpeed}
              onClick={() => onPresetSpeedChange(true)}
            >
              含测速
            </button>
            <button
              type="button"
              aria-pressed={!presetIncludesSpeed}
              onClick={() => onPresetSpeedChange(false)}
            >
              免测速
            </button>
          </span>
        </span>
      </div>

      <div className={s.reviewGroup}>
        <span className={`${s.reviewNoteLong} ${s.muted}`} style={{ fontSize: 12 }}>
          仅 ?review=1 显示
        </span>
        <button type="button" className={s.reviewClose} onClick={onHide}>
          收起评审条
        </button>
      </div>
    </aside>
  );
}
