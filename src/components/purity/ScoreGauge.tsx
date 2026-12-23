'use client';

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  PURITY_GAUGE_SCALE,
  easeOutCubic,
  tierIndexInScale,
  type GaugeScale,
} from '@/lib/purity/gauge';
import { REVEAL_MS } from '@/lib/purity/xiaomi-orb';
import { OrbCanvas } from './OrbCanvas';
import { usePrefersReducedMotion } from './motion';

export interface ScoreGaugeProps {
  /** 分数；null 表示没有分数（检测中 / 证据不足 / 出错） */
  value: number | null;
  /** 引擎给出的档位下标（0 极高 … 5 极净），落定时以它为准 */
  tierIndex: number | null;
  /** 一次检测的标识：变了就重播扫描→收环揭晓动画 */
  runKey: string | null;
  /** 中间小字：档名 / 检测中 / 证据不足 */
  tierName: string;
  /** 扫完落定时回调（同一次检测里分数再变也会再回调） */
  onSettled?: (runKey: string) => void;
  /** 刻度：默认纯净度六档 */
  scale?: GaugeScale;
  /** 每档对应高亮色（CSS 值，下标同档位）；默认 var(--vivid-tier1..N) */
  segmentColors?: readonly string[];
  /** 保留类型兼容（原弧形仪表的两端刻度文案） */
  ends?: readonly [string, string];
  /** 读屏时的主语，如"纯净度""Claude 环境分" */
  subject?: string;
  /** 显式标记是否处于扫描中；不传时在 value=null 时根据 tierName 自动推断 */
  loading?: boolean;
  /** 无分数时，用整轮检测完成状态区分暂未出分和最终的证据不足。 */
  scanComplete: boolean;
  /** 语言（决定无障碍读屏文案，避免英文页混入中文字符） */
  locale?: 'zh' | 'en';
}

/** 极净时星点飞散的方向与延迟：[x, y, 延迟 ms] */
const SPARKS: ReadonlyArray<[number, number, number]> = [
  [-72, -52, 0],
  [66, -58, 80],
  [-86, 6, 140],
  [88, 8, 60],
  [-36, -80, 200],
  [42, -84, 120],
];

/** 记录本次浏览器会话已揭晓完动画的检测标识，切回页面复用缓存时不再重播 1.45s 收环动画 */
const revealedGaugeRuns = new Set<string>();

export function hasRevealedGaugeRun(runKey: string | null): boolean {
  return Boolean(typeof window !== 'undefined' && runKey && revealedGaugeRuns.has(runKey));
}

function markGaugeRunRevealed(runKey: string): void {
  if (typeof window === 'undefined') return;
  revealedGaugeRuns.add(runKey);
  if (revealedGaugeRuns.size > 50) {
    const first = revealedGaugeRuns.values().next().value;
    if (first) revealedGaugeRuns.delete(first);
  }
}

function inferLoading(loading: boolean | undefined, value: number | null, tierName: string): boolean {
  if (typeof loading === 'boolean') return loading;
  if (value !== null) return false;
  const label = tierName.trim().toLowerCase();
  if (!label) return true;
  return (
    label.includes('检测') ||
    label.includes('评估') ||
    label.includes('扫描') ||
    label.includes('check') ||
    label.includes('eval') ||
    label.includes('scan')
  );
}

const SCORE_UPDATE_DURATION_MS = 650;

/** 纯净度常在 DNS、分流等核验结束前出分。球面落定就能点，不必等整份报告。 */
export function isGaugeResultReady({
  value, settled, scanComplete,
}: Pick<ScoreGaugeProps, 'value' | 'scanComplete'> & { settled: boolean }): boolean {
  return value === null ? scanComplete : settled;
}

export function ScoreGauge({
  value,
  tierIndex,
  runKey,
  tierName,
  onSettled,
  scale = PURITY_GAUGE_SCALE,
  segmentColors,
  subject = '纯净度',
  loading,
  scanComplete,
  locale = 'zh',
}: ScoreGaugeProps) {
  const reduced = usePrefersReducedMotion();
  const [settled, setSettled] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const numRef = useRef<HTMLElement>(null);
  const onSettledRef = useRef(onSettled);
  const idle = value === null;
  const isScanning = inferLoading(loading, value, tierName);
  const tier = tierIndex ?? tierIndexInScale(scale, value ?? 0);
  const color = segmentColors?.[tier] ?? `var(--vivid-tier${tier + 1})`;

  const revealProgress = useRef(0);
  const pulseBoost = useRef(0);
  const settledRun = useRef<string | null>(null);
  const shown = useRef(value ?? 0);
  const scanTop = useRef<number | null>(null);

  // 报告替换骨架时，居中的仪表会跟着右侧内容增高而下移。先从原位接住光带。
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || reduced) return;
    if (isScanning) {
      scanTop.current = root.offsetTop;
      return;
    }
    const from = scanTop.current;
    scanTop.current = null;
    if (from === null) return;
    const dy = from - root.offsetTop;
    if (!dy || Math.abs(dy) > root.offsetHeight / 2) return;
    const slide = root.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
      { duration: 520, easing: 'cubic-bezier(.22, .72, .32, 1)' },
    );
    return () => slide.cancel();
  }, [isScanning, reduced]);

  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  // 在浏览器绘制这一帧前同步数字，避免检测结束时短暂闪出空分占位符。
  useLayoutEffect(() => {
    const previous = shown.current;
    const update = runKey !== null && settledRun.current === runKey && previous !== value;
    const immediate = reduced || !runKey || (!update && hasRevealedGaugeRun(runKey));
    const started = performance.now();
    const writeNumber = (next: number | null) => {
      const text = next === null ? '' : String(Math.round(next));
      if (numRef.current && numRef.current.textContent !== text) numRef.current.textContent = text;
      shown.current = next ?? 0;
    };
    const finish = () => {
      revealProgress.current = 1;
      pulseBoost.current = 0;
      writeNumber(value);
      settledRun.current = runKey;
      setSettled(true);
      if (runKey) {
        markGaugeRunRevealed(runKey);
        onSettledRef.current?.(runKey);
      }
    };

    pulseBoost.current = 0;
    revealProgress.current = 0;
    if (value === null) {
      setSettled(false);
      writeNumber(null);
      return;
    }
    if (immediate) {
      finish();
      return;
    }

    setSettled(false);
    if (update) {
      revealProgress.current = 1;
      pulseBoost.current = 1;
    }
    writeNumber(update ? previous : 0);
    let raf = 0;
    const duration = update ? SCORE_UPDATE_DURATION_MS : REVEAL_MS;
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - started);
      const p = Math.min(1, elapsed / duration);
      if (update) {
        pulseBoost.current = 1 - p;
        writeNumber(previous + (value - previous) * easeOutCubic(p));
      } else {
        revealProgress.current = p;
        const count = Math.max(0, Math.min(1, (elapsed - 240) / (duration - 300)));
        writeNumber(value * easeOutCubic(count));
      }
      if (p === 1) finish();
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, runKey, isScanning, reduced]);

  const interactive = !!runKey && !isScanning && !reduced &&
    isGaugeResultReady({ value, settled, scanComplete });
  const label = locale === 'en'
    ? idle
      ? `${subject}: ${tierName || 'Pending'}`
      : `${subject}: ${Math.round(value)} out of 100${tierName ? `, ${tierName}` : ''}`
    : idle
      ? `${subject}：${tierName || '暂无分数'}`
      : `${subject} ${value} 分，${tierName}`;
  const replayLabel = locale === 'en' ? `${label}. Replay ripple` : `${label}，点击重播水波`;

  return (
    <div
      ref={rootRef}
      className={`qc-gauge${idle ? ' is-idle' : ''}${isScanning ? ' is-scanning' : ''}`}
      role={interactive ? undefined : 'img'}
      aria-label={interactive ? undefined : label}
    >
      <OrbCanvas
        color={idle ? 'var(--vivid-tier0)' : color}
        replayLabel={interactive ? replayLabel : undefined}
        mode={idle ? (isScanning ? 'scanning' : 'neutral') : 'revealing'}
        revealProgress={revealProgress}
        pulseBoost={pulseBoost}
      />
      <div className="qc-gnum" aria-hidden="true">
        <b ref={numRef}>{value !== null && hasRevealedGaugeRun(runKey) ? Math.round(value) : ''}</b>
        <span className="qc-tname">{tierName}</span>
      </div>
      {SPARKS.map(([x, y, d]) => (
        <span
          key={`${x}-${y}`}
          className="qc-sp"
          aria-hidden="true"
          style={{ '--x': `${x}px`, '--y': `${y}px`, '--d': `${d}ms` } as CSSProperties}
        />
      ))}
    </div>
  );
}
