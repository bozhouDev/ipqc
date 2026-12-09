'use client';

import { animate, useReducedMotion } from 'framer-motion';
import { ArrowDownRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { getTierMeta } from '@/components/ui/theme-tokens';
import type { ScoreGrade } from '@/types/ipqc';

/** 270° 环形读数：r=54，周长 339.29，可见弧 254.47 */
const R = 54;
const CIRC = 2 * Math.PI * R;
const SWEEP = CIRC * 0.75;

interface PrecisionGaugeProps {
  score: number | null;
  grade: ScoreGrade;
  loading?: boolean;
  error?: boolean;
  insufficient?: boolean;
  /** 加载中状态标签与说明（如「识别中」/「正在识别你的公网出口 IP…」） */
  loadingLabel?: string;
  loadingHint?: string;
  /** 本次实际命中的前 1-2 项真实扣分/特征依据（绝不用写死档位模板假病因） */
  actualBasis?: string | null;
  /** 点击分数或「为什么是这个分」跳转至扣分账单 */
  onInspectScore?: () => void;
}

export function PrecisionGauge({
  score,
  grade,
  loading = false,
  error = false,
  insufficient = false,
  loadingLabel = '识别中',
  loadingHint = '正在识别公网出口并查询信誉库…',
  actualBasis,
  onInspectScore,
}: PrecisionGaugeProps) {
  const prefersReducedMotion = useReducedMotion();
  const [animatedVal, setAnimatedVal] = useState(0);
  const gradId = `gauge-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const hasScore = !loading && !error && score !== null && !insufficient;
  const target = hasScore ? Math.max(0, Math.min(100, score as number)) : 0;

  useEffect(() => {
    if (!hasScore) {
      setAnimatedVal(0);
      return;
    }
    if (prefersReducedMotion) {
      setAnimatedVal(target);
      return;
    }
    const controls = animate(0, target, {
      type: 'spring',
      stiffness: 70,
      damping: 17,
      mass: 0.9,
      onUpdate: (latest) => setAnimatedVal(Math.max(0, Math.min(100, latest))),
    });
    return () => controls.stop();
  }, [target, hasScore, prefersReducedMotion]);

  const tier = getTierMeta(grade);
  const ratio = hasScore ? animatedVal / 100 : 0;
  const displayNumber = loading ? '' : hasScore ? String(Math.round(animatedVal)) : '—';

  const summaryText = loading
    ? loadingHint
    : error
      ? '暂未能获取公网出口，可重试或直接输入指定 IP 查询'
      : actualBasis ||
        (insufficient
          ? '有效信号源不足，按规则不输出总分'
          : '本次查询的公开名单未见扣分项');

  const pillLabel = loading ? loadingLabel : error ? '未识别出口' : tier.gradeLabel;

  const ringSubLabel = hasScore
    ? '/ 100'
    : loading
      ? loadingLabel
      : error
        ? '未识别'
        : '不出总分';

  const ringContent = (
    <div
      className="relative h-[108px] w-[108px] shrink-0 sm:h-[124px] sm:w-[124px]"
      role="img"
      aria-label={
        hasScore
          ? `IP 纯净度 ${score} 分，等级 ${tier.gradeLabel}`
          : loading
            ? '正在识别公网出口与测算纯净度'
            : error
              ? '暂未能识别公网出口'
              : '有效信号源不足，不出总分'
      }
    >
      <svg viewBox="0 0 132 132" className="h-full w-full overflow-visible" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" style={{ stopColor: 'var(--active-vivid)', stopOpacity: 0.75 }} />
            <stop offset="100%" style={{ stopColor: 'var(--active-vivid)' }} />
          </linearGradient>
        </defs>
        <circle
          cx="66"
          cy="66"
          r={R}
          fill="none"
          strokeWidth={10}
          strokeLinecap="round"
          strokeDasharray={`${SWEEP} ${CIRC}`}
          transform="rotate(135 66 66)"
          style={{ stroke: 'var(--gauge-track)' }}
        />
        {loading ? (
          <circle
            cx="66"
            cy="66"
            r={R}
            fill="none"
            strokeWidth={10}
            strokeLinecap="round"
            strokeDasharray={`${SWEEP * 0.18} ${CIRC}`}
            className="gauge-spin"
            style={{ stroke: 'var(--active-vivid)', opacity: 0.6 }}
          />
        ) : (
          <circle
            cx="66"
            cy="66"
            r={R}
            fill="none"
            strokeWidth={10}
            strokeLinecap="round"
            strokeDasharray={`${Math.max(0.001, SWEEP * ratio)} ${CIRC}`}
            transform="rotate(135 66 66)"
            style={{
              stroke: `url(#${gradId})`,
              filter: 'drop-shadow(0 3px 10px var(--scan-glow))',
              opacity: hasScore ? 1 : 0,
            }}
          />
        )}
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-0.5">
        {loading ? (
          <span className="skeleton-shimmer h-7 w-11 rounded-lg" />
        ) : (
          <span
            className={`font-display-num leading-none font-bold ${
              displayNumber.length >= 3
                ? 'text-[34px] sm:text-[38px]'
                : 'text-[40px] sm:text-[46px]'
            }`}
            style={{ color: error ? 'var(--ink-muted)' : 'var(--ink-primary)' }}
          >
            {displayNumber}
          </span>
        )}
        <span
          className="font-mono-qc mt-1 text-[10px] tracking-[0.04em]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {ringSubLabel}
        </span>
      </div>
    </div>
  );

  return (
    <div className="flex items-center gap-3.5 sm:gap-5">
      {onInspectScore && hasScore ? (
        <button
          type="button"
          onClick={onInspectScore}
          title="点击查看本次完整扣分账单"
          className="cursor-pointer rounded-2xl transition-transform hover:scale-[1.02] active:scale-[0.98]"
        >
          {ringContent}
        </button>
      ) : (
        ringContent
      )}

      {/* Label + Grade + Actual Basis */}
      <div className="min-w-0 flex-1">
        <div
          className="text-[11px] font-medium"
          style={{ color: 'var(--ink-muted)' }}
        >
          IP 纯净度 · 越高越干净
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[13px] font-semibold transition-colors duration-300"
            style={
              loading || error
                ? { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }
                : { background: 'var(--active-tone-bg)', color: 'var(--active-tone)' }
            }
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${loading ? 'animate-breathe' : ''}`}
              style={{
                background: loading || error ? 'var(--vivid-tier0)' : 'var(--active-vivid)',
              }}
            />
            {pillLabel}
          </span>
        </div>

        <p
          className="m-0 mt-1.5 text-[12.5px] leading-[1.5]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          {summaryText}
        </p>

        {onInspectScore && !loading && !error ? (
          <button
            type="button"
            data-export-hide="true"
            onClick={onInspectScore}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-0.5 text-[11.5px] font-medium transition-colors hover:text-[var(--ink-primary)]"
            style={{ color: 'var(--ink-muted)' }}
          >
            <span>{hasScore ? `为什么是 ${score} 分` : '查看检测依据'}</span>
            <ArrowDownRight className="h-3 w-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
