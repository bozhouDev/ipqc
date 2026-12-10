'use client';

/**
 * 弧形仪表盘：档位弧（纯净度默认六段，AI 环境分传入五段刻度）+ 指针 + 中间分数
 *
 * 动画全部在本组件内用 ref 直接改 SVG，不经过 React 状态，避免整页每帧重渲染：
 * - 首次出现：六段弧依次描出（CSS stroke-dashoffset）；
 * - 拿到分数：指针带回弹从 0 扫到目标分，路过的档位依次点亮，数字同步滚动；
 * - 同一次检测里分数更新（在线复核覆盖离线结果）：从旧值短距离扫到新值；
 * - 扫完回调 onSettled，由外层决定书脊变色、庆祝 / 警示等效果。
 * 颜色全部走 CSS 变量（默认 --vivid-tier1..6，可由 segmentColors 指定），切换深浅主题时不需要重画。
 */
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import {
  GAUGE,
  PURITY_GAUGE_SCALE,
  angleInScale,
  easeOutBack,
  pointAt,
  tierIndexInScale,
  type GaugeScale,
} from '@/lib/purity/gauge';
import { usePrefersReducedMotion } from './motion';

interface ScoreGaugeProps {
  /** 分数；null 表示没有分数（检测中 / 证据不足 / 出错），此时不点亮任何一段 */
  value: number | null;
  /** 引擎给出的档位下标（0 极高 … 5 极净），落定时以它为准 */
  tierIndex: number | null;
  /** 一次检测的标识：变了就从 0 重新扫一遍 */
  runKey: string | null;
  /** 中间小字：档名 / 检测中 / 证据不足 */
  tierName: string;
  /** 扫完落定时回调（同一次检测里分数再变也会再回调） */
  onSettled?: (runKey: string) => void;
  /** 刻度：默认纯净度六档 */
  scale?: GaugeScale;
  /** 每段弧的颜色（CSS 值，下标同档位）；默认 var(--vivid-tier1..N) */
  segmentColors?: readonly string[];
  /** 弧两端的小字：[最低档, 最高档] */
  ends?: readonly [string, string];
  /** 读屏时的主语，如"纯净度""Claude 环境分" */
  subject?: string;
}

/** 默认每段颜色：var(--vivid-tier1) … var(--vivid-tierN) */
function defaultSegmentColors(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `var(--vivid-tier${i + 1})`);
}

const DEFAULT_ENDS: readonly [string, string] = ['极高', '极净'];

/** 极净时星点飞散的方向与延迟：[x, y, 延迟 ms] */
const SPARKS: ReadonlyArray<[number, number, number]> = [
  [-70, -48, 0],
  [64, -56, 80],
  [-84, 8, 140],
  [86, 10, 60],
  [-34, -78, 200],
  [40, -82, 120],
];

/** 记录本次浏览器会话已揭晓完动画的检测标识，切回页面复用缓存时不再重播 1.5s 扫针动画 */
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

export function ScoreGauge({
  value,
  tierIndex,
  runKey,
  tierName,
  onSettled,
  scale = PURITY_GAUGE_SCALE,
  segmentColors,
  ends = DEFAULT_ENDS,
  subject = '纯净度',
}: ScoreGaugeProps) {
  // 颜色表：没传就按档数生成；放进 ref 供逐帧上色读取，避免它的引用变化触发重扫
  const colors = segmentColors ?? defaultSegmentColors(scale.tiers.length);
  const colorsRef = useRef(colors);
  useEffect(() => {
    colorsRef.current = colors;
  }, [colors]);
  const reduced = usePrefersReducedMotion();
  const alreadyRevealed = hasRevealedGaugeRun(runKey);
  const segRefs = useRef<Array<SVGPathElement | null>>([]);
  const needleRef = useRef<SVGCircleElement | null>(null);
  const numRef = useRef<HTMLElement | null>(null);
  const [drawn, setDrawn] = useState(alreadyRevealed);
  const labelId = useId();

  // 回调放进 ref，避免它的引用变化触发重扫
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  // 当前显示到的值、已经落定过的检测标识
  const shownRef = useRef(0);
  const settledRunRef = useRef<string | null>(null);

  // 挂载后下一帧再加 is-drawn，让六段弧有一个描出的过程
  useEffect(() => {
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setDrawn(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, []);

  useEffect(() => {
    /**
     * 按值上色：点亮 v 所在档（落定时用引擎档位 ti），移动指针，写数字
     * v 为 null 时全部暗显、清空数字
     */
    const paint = (v: number | null, ti?: number | null) => {
      const idx = v === null ? -1 : (ti ?? tierIndexInScale(scale, v));
      segRefs.current.forEach((p, i) => p?.classList.toggle('is-on', i === idx));
      const needle = needleRef.current;
      if (needle && v !== null && idx >= 0) {
        const [x, y] = pointAt(angleInScale(scale, v, ti));
        needle.setAttribute('cx', x.toFixed(2));
        needle.setAttribute('cy', y.toFixed(2));
        needle.style.stroke = colorsRef.current[idx] ?? '';
      }
      if (numRef.current) numRef.current.textContent = v === null ? '' : String(Math.round(v));
    };

    if (value === null || runKey === null) {
      paint(null);
      shownRef.current = 0;
      return;
    }

    const isNewRun = settledRunRef.current !== runKey;
    const from = isNewRun ? 0 : shownRef.current;
    const finish = () => {
      paint(value, tierIndex);
      shownRef.current = value;
      settledRunRef.current = runKey;
      markGaugeRunRevealed(runKey);
      onSettledRef.current?.(runKey);
    };

    if (reduced || hasRevealedGaugeRun(runKey) || (!isNewRun && from === value)) {
      setDrawn(true);
      finish();
      return;
    }

    // 新一次检测：等弧描出来一点再扫，时长 1.5s；同次更新：0.7s 直接扫
    const duration = isNewRun ? 1500 : 700;
    const delay = isNewRun ? 380 : 0;
    paint(from);
    let raf = 0;
    const timer = window.setTimeout(() => {
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        const v = Math.max(0, Math.min(100, from + (value - from) * easeOutBack(p)));
        paint(v);
        shownRef.current = v;
        if (p < 1) raf = requestAnimationFrame(step);
        else finish();
      };
      raf = requestAnimationFrame(step);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [value, tierIndex, runKey, reduced, scale]);

  const idle = value === null;
  const [nx, ny] = pointAt(GAUGE.start);

  return (
    <div
      className={`qc-gauge${drawn ? ' is-drawn' : ''}${idle ? ' is-idle' : ''}`}
      role="img"
      aria-labelledby={labelId}
    >
      <span id={labelId} className="sr-only">
        {idle ? `${subject}：${tierName || '暂无分数'}` : `${subject} ${value} 分，${tierName}`}
      </span>
      <svg viewBox={GAUGE.viewBox} aria-hidden="true">
        {scale.segmentPaths.map((d, i) => (
          <path
            key={d}
            ref={(el) => {
              segRefs.current[i] = el;
            }}
            className="qc-seg"
            pathLength={1}
            d={d}
            style={
              {
                '--k': i,
                '--qc-seg-color': colors[i],
                stroke: 'var(--qc-seg-color)',
              } as CSSProperties
            }
          />
        ))}
        <circle ref={needleRef} className="qc-needle" r={5} cx={nx.toFixed(2)} cy={ny.toFixed(2)} />
      </svg>
      <div className="qc-gnum" aria-hidden="true">
        <b ref={numRef} />
        <span className="qc-tname">{tierName}</span>
      </div>
      <div className="qc-gends" aria-hidden="true">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </div>
      <div className="qc-ring" aria-hidden="true" />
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
