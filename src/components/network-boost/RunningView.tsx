'use client';

import { Check, CircleDot, CircleHelp } from 'lucide-react';
import { useState } from 'react';
import { BOOST_ENV_OPTIONS, getEnvOption } from '@/lib/tools/network-boost-presets';
import type {
  BoostEnvId,
  BoostScanProgress,
  BoostScanStepKey,
  BoostSymptomId,
} from '@/lib/tools/network-boost-types';
import s from './network-boost.module.css';

const STEP_DISPLAY_ORDER: Readonly<Record<BoostScanStepKey, number>> = {
  page_start: 0,
  stability: 1,
  route_health: 2,
  safety: 3,
  bandwidth: 4,
  bufferbloat: 5,
};

interface RunningViewProps {
  progress: BoostScanProgress;
  isRetest: boolean;
  isPresetRun: boolean;
  env: BoostEnvId | '';
  symptom: BoostSymptomId | '';
  askEnvDuringWait: boolean;
  animateEnter: boolean;
  onSelectWaitEnv: (env: BoostEnvId) => void;
  onStop: () => void;
  onSkipPreset?: () => void;
}

export function RunningView({
  progress,
  isRetest,
  isPresetRun,
  env,
  askEnvDuringWait,
  animateEnter,
  onSelectWaitEnv,
  onStop,
  onSkipPreset,
}: RunningViewProps) {
  const [waitSaved, setWaitSaved] = useState(false);
  const envObj = getEnvOption(env);
  const pct = Math.max(0, Math.min(100, Math.round(progress.percent)));
  const enterCls = animateEnter ? ` ${s.stageEnter}` : '';
  const visibleSteps = progress.steps
    .filter((step) => step.status !== 'skipped')
    .slice()
    .sort((a, b) => (STEP_DISPLAY_ORDER[a.key] ?? 99) - (STEP_DISPLAY_ORDER[b.key] ?? 99));
  const includesSpeedSteps = visibleSteps.some(
    (step) => step.key === 'bandwidth' || step.key === 'bufferbloat',
  );

  const handleWaitPick = (id: BoostEnvId) => {
    onSelectWaitEnv(id);
    setWaitSaved(true);
  };

  return (
    <section
      className={`${s.card} ${s.runCard}${enterCls}`}
      style={{ ['--enter-d' as string]: '0ms' }}
      aria-live="polite"
      aria-label={isRetest ? '网络复测进行中' : '网络体检进行中'}
    >
      <span className={`${s.badge} ${s.badgeOk} ${s.runHeadBadge}`}>
        <span className={s.probeDot} aria-hidden="true" />
        <span>
          {isPresetRun ? '示例' : ''}
          {isRetest ? '复测中' : '体检中'}
        </span>
        <span className={s.runPct}>{pct}%</span>
      </span>

      <h1 className={s.isSoftSwap} key={progress.activeTitle}>
        {progress.activeTitle || (isRetest ? '正在复测当前网络' : '正在检测当前网络')}
      </h1>

      <p className={s.muted}>
        {progress.interruptedByVisibility
          ? '检测到页面曾切换后台，已暂停采样并继续完成当前只读体检。'
          : isPresetRun
            ? '示例演示模式：正在按体检流程回放采样过程，随时可跳过。'
            : includesSpeedSteps
              ? '只读探测与渐进测速进行中，不会改动你的系统或路由器设置。请保持当前网络与本页在前台。'
              : '省流只读探测（不消耗测速流量），不会改动你的系统或路由器设置。请保持当前网络与本页在前台。'}
      </p>

      <div
        className={s.progressBar}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <i className={s.progressFill} style={{ width: `${pct}%` }} />
      </div>

      <div className={s.runList}>
        {visibleSteps.map((step) => {
          const isRunning = step.status === 'running';
          const isDone = step.status === 'done';
          const isInterrupted = step.status === 'interrupted';
          const itemCls = isRunning
            ? `${s.runItem} ${s.runItemActive}`
            : isDone
              ? `${s.runItem} ${s.runItemDone}`
              : `${s.runItem} ${s.runItemTodo}`;

          const readoutCls = isRunning
            ? `${s.runReadout} ${s.runReadoutSampling}`
            : isDone
              ? `${s.runReadout} ${s.runReadoutSettled}`
              : s.runReadout;

          return (
            <div key={step.key} className={itemCls}>
              <span className={s.runIconSlot} aria-hidden="true">
                {isRunning ? (
                  <span className={s.runActiveDot} />
                ) : isDone ? (
                  <svg className={s.runCheckSvg} viewBox="0 0 20 20">
                    <circle className={s.chkCircle} cx="10" cy="10" r="8.5" />
                    <path className={s.chkPath} d="M6.2 10.3l2.6 2.6 5.2-5.4" />
                  </svg>
                ) : isInterrupted ? (
                  <CircleHelp size={17} />
                ) : (
                  <CircleDot size={17} />
                )}
              </span>
              <strong>{step.label}</strong>
              <span className={readoutCls}>{step.readout}</span>
            </div>
          );
        })}
      </div>

      {askEnvDuringWait && !isRetest ? (
        <div className={s.waitAsk}>
          <span className={`${s.waitAskLabel}${waitSaved ? ` ${s.waitAskSaved}` : ''}`}>
            {waitSaved && envObj ? (
              <>
                <Check size={15} aria-hidden="true" />
                已记住（{envObj.label}），报告将为你定制 ✓
              </>
            ) : (
              '趁等待，告诉我们你现在在哪（可跳过）'
            )}
          </span>
          <div className={`${s.accPanel}${waitSaved ? '' : ` ${s.isOpen}`}`} aria-hidden={waitSaved}>
            <div className={s.accInner}>
              <div className={s.pillGroup} role="group" aria-label="等待期间补充网络环境">
                {BOOST_ENV_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={s.pill}
                    aria-pressed={env === opt.id}
                    onClick={() => handleWaitPick(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className={s.runActions}>
        <button type="button" className={`${s.btnOutline} ${s.btnXs}`} onClick={onStop}>
          停止{isRetest ? '复测' : '体检'}
        </button>
        {isPresetRun && onSkipPreset ? (
          <button type="button" className={s.btnLink} onClick={onSkipPreset}>
            跳过动画
          </button>
        ) : null}
      </div>
    </section>
  );
}
