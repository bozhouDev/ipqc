'use client';

import { animate, useReducedMotion } from 'framer-motion';
import { ArrowDownRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { getTierMeta } from '@/components/ui/theme-tokens';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';
import type { ScoreGrade } from '@/types/ipqc';

/** 270° 环形读数：r=54，周长 339.29，可见弧 254.47 */
const R = 54;
const CIRC = 2 * Math.PI * R;
const SWEEP = CIRC * 0.75;

const SCALE_TICKS = ['100', '90', '80', '65', '50', '30', '0'] as const;

/**
 * 将 0–100 纯净度分数映射到等宽 6 档标尺上的精准百分比位置（100 在左，0 在右），
 * 保证每个边界分（90/89、80/79、65/64、50/49、30/29）都明确落在对应色段内部，不压线、不裁剪。
 */
export function computeScaleMarkerPercent(score: number): number {
  const clamped = Math.max(0, Math.min(100, score));
  const segCount = SCORING_TIERS.length;
  const segW = 100 / segCount;
  const pad = 1.9;

  let idx = segCount - 1;
  for (let i = 0; i < segCount; i++) {
    if (clamped >= SCORING_TIERS[i].min) {
      idx = i;
      break;
    }
  }
  const tier = SCORING_TIERS[idx];
  const span = Math.max(1, tier.max - tier.min);
  const t = Math.max(0, Math.min(1, (tier.max - clamped) / span));
  return Number((idx * segW + pad + t * (segW - 2 * pad)).toFixed(2));
}

interface PrecisionGaugeProps {
  score: number | null;
  grade: ScoreGrade;
  /** 风控值 0-100（越低越安全，等于 100 - score；证据不足时为 null） */
  riskScore?: number | null;
  /** 对应 6 档风控定位（如 轻度风控） */
  riskLabel?: string;
  /** 当前档位纯净度分数区间（如 65–79） */
  rangeLabel?: string;
  loading?: boolean;
  error?: boolean;
  insufficient?: boolean;
  /** 加载中状态标签与说明（如「识别中」/「正在识别你的公网出口 IP…」） */
  loadingLabel?: string;
  loadingHint?: string;
  /** 精炼去重后的短要点标签（最多 2 个，每个 ≤ 10 字） */
  basisTags?: string[];
  /** 兼容旧调用方的简短依据文本 */
  actualBasis?: string | null;
  /** 点击分数或「为什么是这个分」跳转至扣分账单 */
  onInspectScore?: () => void;
}

export function PrecisionGauge({
  score,
  grade,
  riskScore,
  riskLabel,
  rangeLabel,
  loading = false,
  error = false,
  insufficient = false,
  loadingLabel = '识别中',
  loadingHint = '正在识别公网出口并查询信誉库…',
  basisTags,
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
  const activeTierMeta = SCORING_TIERS.find((t) => t.grade === grade) ?? null;
  const ratio = hasScore ? animatedVal / 100 : 0;
  const displayNumber = loading ? '' : hasScore ? String(Math.round(animatedVal)) : '—';

  const resolvedRiskScore = hasScore
    ? typeof riskScore === 'number'
      ? riskScore
      : Math.max(0, Math.min(100, 100 - Math.round(score as number)))
    : null;
  const resolvedRiskLabel = riskLabel || activeTierMeta?.riskLabel || tier.riskLabel;
  const resolvedRangeLabel = rangeLabel || activeTierMeta?.range || tier.rangeLabel;
  const resolvedRiskRange = activeTierMeta?.riskRange ?? null;

  const pillLabel = loading
    ? loadingLabel
    : error
      ? '未识别出口'
      : !hasScore
        ? tier.gradeLabel
        : resolvedRiskLabel && resolvedRiskLabel !== tier.gradeLabel
          ? `${tier.gradeLabel} · ${resolvedRiskLabel}`
          : tier.gradeLabel;

  const cleanTags =
    hasScore && basisTags && basisTags.length > 0
      ? basisTags.slice(0, 2)
      : hasScore && actualBasis
        ? actualBasis
            .split(/[·、]/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 2)
        : [];

  const fallbackText = loading
    ? loadingHint
    : error
      ? '暂未能获取公网出口，可重试或查指定 IP'
      : insufficient
        ? '独立信号源不足，按规则不出总分'
        : '本次查询名单未见扣分项';

  const ringSubLabel = hasScore
    ? '/ 100'
    : loading
      ? loadingLabel
      : error
        ? '未识别'
        : '不出总分';

  const markerPercent = hasScore ? computeScaleMarkerPercent(target) : null;

  const ringContent = (
    <div
      className="relative h-[98px] w-[98px] shrink-0 sm:h-[108px] sm:w-[108px]"
      role="img"
      aria-label={
        hasScore
          ? `IP 纯净度 ${score} 分，风控值 ${resolvedRiskScore}，等级 ${pillLabel}`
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
                ? 'text-[31px] sm:text-[35px]'
                : 'text-[36px] sm:text-[42px]'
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
    <div className="flex flex-col">
      {/* Upper Row: Precision Ring + Compact Dual-Dimension Readout */}
      <div className="flex items-center gap-3.5 sm:gap-4">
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

        <div className="min-w-0 flex-1">
          {/* Micro label + Risk value pill */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span
              className="text-[11px] font-medium"
              style={{ color: 'var(--ink-muted)' }}
            >
              IP 纯净度
            </span>
            {hasScore && resolvedRiskScore !== null ? (
              <span
                className="font-mono-qc tabular-nums-qc inline-flex items-center rounded-md px-1.5 py-[1px] text-[10.5px] font-semibold"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--ink-secondary)',
                }}
                title="风控值 = 100 - 纯净度，越低越安全"
              >
                风险值 {resolvedRiskScore}
              </span>
            ) : null}
          </div>

          {/* Primary Tier + Risk Position Badge */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12.5px] leading-tight font-semibold transition-colors duration-300"
              style={
                loading || error
                  ? { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }
                  : { background: 'var(--active-tone-bg)', color: 'var(--active-tone)' }
              }
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${loading ? 'animate-breathe' : ''}`}
                style={{
                  background: loading || error ? 'var(--vivid-tier0)' : 'var(--active-vivid)',
                }}
              />
              <span className="truncate">{pillLabel}</span>
            </span>
          </div>

          {/* Max 2 Concise Deduplicated Tags OR Status Hint */}
          {hasScore && cleanTags.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {cleanTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex max-w-full items-center rounded-md border px-2 py-[2px] text-[11px] leading-[1.35] font-medium whitespace-nowrap"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : (
            <p
              className="m-0 mt-1.5 text-[12px] leading-[1.45]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {fallbackText}
            </p>
          )}

          {/* Inspect Score Breakdown Trigger */}
          {onInspectScore && !loading && !error ? (
            <button
              type="button"
              data-export-hide="true"
              onClick={onInspectScore}
              className="mt-2 inline-flex cursor-pointer items-center gap-0.5 text-[11.5px] font-medium transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <span>{hasScore ? `为什么是 ${score} 分` : '查看检测依据'}</span>
              <ArrowDownRight className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Lower Row: 6-Tier Purity & Risk Range Positioning Scale Bar */}
      <div
        className="mt-3.5 border-t pt-3"
        style={{ borderColor: 'var(--border-hairline)' }}
        aria-label={
          hasScore
            ? `6 档纯净度定位标尺：当前处于${tier.gradeLabel}（${resolvedRangeLabel}），风控值区间 ${resolvedRiskRange ?? '—'}`
            : '6 档纯净度定位标尺'
        }
      >
        {/* Scale caption: Current Tier Range + Risk Range */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px]">
          {hasScore ? (
            <span style={{ color: 'var(--ink-secondary)' }}>
              当前档位{' '}
              <strong className="font-semibold" style={{ color: 'var(--active-tone)' }}>
                {tier.gradeLabel}
              </strong>
              <span
                className="font-mono-qc tabular-nums-qc ml-1"
                style={{ color: 'var(--ink-muted)' }}
              >
                ({resolvedRangeLabel})
              </span>
            </span>
          ) : (
            <span style={{ color: 'var(--ink-muted)' }}>6 档纯净度区间</span>
          )}
          <span
            className="font-mono-qc tabular-nums-qc"
            style={{ color: 'var(--ink-muted)' }}
          >
            {hasScore && resolvedRiskRange
              ? `风控值 ${resolvedRiskRange}`
              : loading
                ? '定位测算中…'
                : '暂不定位'}
          </span>
        </div>

        {/* 6-segment spectrum bar + precision pointer */}
        <div className="relative mt-2">
          <div className="grid grid-cols-6 gap-[3px]">
            {SCORING_TIERS.map((item) => {
              const visual = getTierMeta(item.grade);
              const isActive = hasScore && item.grade === grade;
              return (
                <div
                  key={item.grade}
                  title={`${item.label}（纯净度 ${item.range} · 风控值 ${item.riskRange} · ${item.riskLabel}）`}
                  className="h-[7px] rounded-[2px] transition-opacity duration-300 first:rounded-l-full last:rounded-r-full"
                  style={{
                    background: visual.vividVar,
                    opacity: hasScore ? (isActive ? 1 : 0.28) : 0.22,
                  }}
                />
              );
            })}
          </div>

          {hasScore && markerPercent !== null ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 h-[13px] w-[13px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-[left] duration-500"
              style={{
                left: `${markerPercent}%`,
                background: 'var(--active-vivid)',
                borderColor: 'var(--bg-paper)',
                boxShadow:
                  '0 0 0 2px color-mix(in srgb, var(--active-vivid) 36%, transparent), 0 1px 4px rgba(0, 0, 0, 0.22)',
              }}
            />
          ) : null}
        </div>

        {/* Short tier labels under each segment */}
        <div className="mt-1.5 grid grid-cols-6 gap-[3px] text-center leading-none">
          {SCORING_TIERS.map((item) => {
            const visual = getTierMeta(item.grade);
            const isActive = hasScore && item.grade === grade;
            return (
              <span
                key={item.grade}
                className={`text-[10px] transition-colors ${isActive ? 'font-bold' : 'font-medium'}`}
                style={{ color: isActive ? visual.toneVar : 'var(--ink-muted)' }}
              >
                {item.shortLabel}
              </span>
            );
          })}
        </div>

        {/* Boundary score ticks (100 / 90 / 80 / 65 / 50 / 30 / 0) */}
        <div
          className="font-mono-qc tabular-nums-qc relative mt-1.5 h-3 text-[9.5px] leading-none"
          style={{ color: 'var(--ink-muted)' }}
          aria-hidden="true"
        >
          {SCALE_TICKS.map((tick, idx) => {
            if (idx === 0) {
              return (
                <span key={tick} className="absolute top-0 left-0">
                  {tick}
                </span>
              );
            }
            if (idx === SCALE_TICKS.length - 1) {
              return (
                <span key={tick} className="absolute top-0 right-0">
                  {tick}
                </span>
              );
            }
            const pct = (idx / (SCALE_TICKS.length - 1)) * 100;
            return (
              <span
                key={tick}
                className="absolute top-0 -translate-x-1/2"
                style={{ left: `${pct}%` }}
              >
                {tick}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
