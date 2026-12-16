'use client';

import { Play } from 'lucide-react';
import { useState } from 'react';
import { BOOST_DIMENSIONS } from '@/lib/scoring/network-boost-rules';
import { BOOST_ENV_OPTIONS, BOOST_SYMPTOM_OPTIONS } from '@/lib/tools/network-boost-presets';
import type {
  BoostBrowser,
  BoostEnvId,
  BoostOs,
  BoostSymptomId,
} from '@/lib/tools/network-boost-types';
import s from './network-boost.module.css';

interface HomeCardProps {
  os: BoostOs;
  browser: BoostBrowser;
  env: BoostEnvId | '';
  symptom: BoostSymptomId | '';
  includeSpeedTest: boolean;
  animateEnter: boolean;
  onEnvChange: (next: BoostEnvId | '') => void;
  onSymptomChange: (next: BoostSymptomId | '') => void;
  onIncludeSpeedTestChange: (next: boolean) => void;
  onStartLiveScan: () => void;
  onOpenExampleReport: () => void;
}

const CORE_DIMENSION_KEYS = new Set(['page_start', 'stability', 'route_health']);

export function HomeCard({
  os,
  browser,
  env,
  symptom,
  includeSpeedTest,
  animateEnter,
  onEnvChange,
  onSymptomChange,
  onIncludeSpeedTestChange,
  onStartLiveScan,
  onOpenExampleReport,
}: HomeCardProps) {
  const [popId, setPopId] = useState<string>('');
  const enterCls = animateEnter ? ` ${s.stageEnter}` : '';
  const coreDimensions = BOOST_DIMENSIONS.filter((dim) => CORE_DIMENSION_KEYS.has(dim.key));

  const triggerPop = (key: string) => {
    setPopId('');
    window.requestAnimationFrame(() => setPopId(key));
  };

  return (
    <div className={s.startShell}>
      <div className={`${s.startHead}${enterCls}`} style={{ ['--enter-d' as string]: '0ms' }}>
        <h1>网络体检与提速</h1>
        <p>20 秒测出网络慢在哪、连着安不安全，给你能直接照做的提速与防护办法</p>
      </div>

      <section
        className={`${s.card} ${s.startCard}${enterCls}`}
        style={{ ['--enter-d' as string]: '45ms' }}
        aria-label="开始网络体检"
      >
        <div className={s.detectBlock}>
          <div className={s.detectRow} data-replay-block="">
            <span className={`${s.statusDot} ${s.isPulse}`} aria-hidden="true" />
            <span>
              已自动识别&nbsp;&nbsp;{os} · {browser}
            </span>
          </div>
          <div className={s.detectSub}>出口、代理分流、IPv6、DNS 与常见隐私风险会在体检时自动探测</div>
        </div>

        <div className={s.divider} />

        <div className={s.ctxTitle}>可选：让建议更贴合你（不选也能直接测）</div>
        <div className={s.ctxRows}>
          <div className={s.ctxRow}>
            <span className={s.ctxLabel}>现在在哪</span>
            <div className={s.pillGroup} role="group" aria-label="现在所处网络（可选）">
              {BOOST_ENV_OPTIONS.map((opt) => {
                const pressed = env === opt.id;
                const key = `env-${opt.id}`;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`${s.pill}${popId === key ? ` ${s.pillPop}` : ''}`}
                    aria-pressed={pressed}
                    onClick={() => {
                      const next = pressed ? '' : opt.id;
                      onEnvChange(next);
                      if (next) triggerPop(key);
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={s.ctxRow}>
            <span className={s.ctxLabel}>哪里最卡</span>
            <div className={s.pillGroup} role="group" aria-label="最明显的卡顿场景（可选）">
              {BOOST_SYMPTOM_OPTIONS.map((opt) => {
                const pressed = symptom === opt.id;
                const key = `sym-${opt.id}`;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`${s.pill}${popId === key ? ` ${s.pillPop}` : ''}`}
                    aria-pressed={pressed}
                    onClick={() => {
                      const next = pressed ? '' : opt.id;
                      onSymptomChange(next);
                      if (next) triggerPop(key);
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className={s.divider} />

        <div className={s.startActions}>
          <button type="button" className={s.btnPrimary} onClick={onStartLiveScan}>
            <Play size={16} className={s.icPlay} aria-hidden="true" />
            {includeSpeedTest ? '开始体检 · 约 20 秒' : '开始体检 · 约 10 秒'}
          </button>
          <button type="button" className={s.btnLink} onClick={onOpenExampleReport}>
            看示例报告
          </button>
        </div>

        <label className={s.speedToggle}>
          <input
            type="checkbox"
            className={s.speedCheckbox}
            checked={includeSpeedTest}
            onChange={(e) => onIncludeSpeedTestChange(e.target.checked)}
          />
          <span className={s.speedToggleText}>
            <strong>同时测下载、上传与高负载抗压</strong>
            <span className={s.speedToggleMeta}>
              （约消耗 10 MB 流量 · 只读检测，不改任何设置）
            </span>
          </span>
        </label>
      </section>

      <div
        className={`${s.startDimsNote}${enterCls}`}
        style={{ ['--enter-d' as string]: '95ms' }}
      >
        {includeSpeedTest ? (
          <div>
            流畅度 5 项：
            {BOOST_DIMENSIONS.map((dim, idx) => (
              <span key={dim.key}>
                {idx > 0 ? ' · ' : ''}
                <strong>{dim.label}</strong>
              </span>
            ))}
            {' ｜ 附带：'}
            <strong>安全与隐私体检</strong>
          </div>
        ) : (
          <div>
            省流模式 · 流畅度 3 项：
            {coreDimensions.map((dim, idx) => (
              <span key={dim.key}>
                {idx > 0 ? ' · ' : ''}
                <strong>{dim.label}</strong>
              </span>
            ))}
            {' ｜ 附带：'}
            <strong>安全与隐私体检</strong>
            （不消耗测速流量）
          </div>
        )}
      </div>
    </div>
  );
}
