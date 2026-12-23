'use client';

import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  PURITY_GAUGE_SCALE,
  easeOutCubic,
  tierIndexInScale,
  type GaugeScale,
} from '@/lib/purity/gauge';
import {
  ORB_CANVAS_SIZE,
  SCAN_CYAN,
  REVEAL_MS,
  orbAppearance,
  renderXiaomiOrb,
  resolveCssColorToRgb,
  type OrbFrame,
} from '@/lib/purity/xiaomi-orb';
import { XiaomiWaterGlRenderer } from '@/lib/purity/xiaomi-water-gl';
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

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.getAttribute('data-theme') === 'dark' || root.classList.contains('dark');
}

const SCORE_UPDATE_DURATION_MS = 650;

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
  locale = 'zh',
}: ScoreGaugeProps) {
  const reduced = usePrefersReducedMotion();
  const labelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const waterRef = useRef<HTMLCanvasElement>(null);
  const haloRef = useRef<HTMLCanvasElement>(null);
  const numRef = useRef<HTMLElement>(null);
  const onSettledRef = useRef(onSettled);
  const idle = value === null;
  const isScanning = inferLoading(loading, value, tierName);
  const tier = tierIndex ?? tierIndexInScale(scale, value ?? 0);
  const color = segmentColors?.[tier] ?? `var(--vivid-tier${tier + 1})`;

  // 跨渲染保留同一个时钟。只在扫描时推进 scanTime，出分直接继承最后的姿态。
  const frameRef = useRef<OrbFrame>({
    mode: isScanning ? 'scanning' : idle ? 'neutral' : 'settled',
    t: 0,
    scanTime: 0,
    revealProgress: 0,
    pulseBoost: 0,
    accent: SCAN_CYAN,
    dark: false,
  });
  const settledRun = useRef<string | null>(null);
  const shown = useRef(value ?? 0);
  const redraw = useRef(() => {});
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

  // 水面和光环各用一个上下文。即使着色器编译失败或 WebGL 丢失，
  // 前景画布依旧能绘制整套动效，不需要在同一 canvas 上切换上下文类型。
  useEffect(() => {
    const water = waterRef.current;
    const halo = haloRef.current;
    const ctx = halo?.getContext('2d');
    const root = rootRef.current;
    if (!root || !water || !halo || !ctx) return;
    const frame = frameRef.current;
    let renderer = XiaomiWaterGlRenderer.create(water);

    const draw = () => {
      const appearance = orbAppearance(frame);
      renderer?.render(frame.t, appearance.wave, appearance.color, frame.dark, appearance.tint);
      renderXiaomiOrb(ctx, frame, appearance, !renderer);
    };
    redraw.current = draw;
    const resize = () => {
      const dpr = Math.min(2, Math.max(1.5, window.devicePixelRatio || 1));
      const px = Math.max(1, Math.round(root.clientWidth * dpr));
      if (halo.width !== px) {
        halo.width = halo.height = water.width = water.height = px;
      }
      ctx.setTransform(px / ORB_CANVAS_SIZE, 0, 0, px / ORB_CANVAS_SIZE, 0, 0);
      draw();
    };
    const lost = (event: Event) => {
      event.preventDefault();
      renderer = null;
      draw();
    };
    const restored = () => {
      renderer = XiaomiWaterGlRenderer.create(water);
      draw();
    };
    water.addEventListener('webglcontextlost', lost);
    water.addEventListener('webglcontextrestored', restored);
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    resize();
    return () => {
      redraw.current = () => {};
      observer.disconnect();
      water.removeEventListener('webglcontextlost', lost);
      water.removeEventListener('webglcontextrestored', restored);
      renderer?.dispose();
    };
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    const refreshTheme = () => {
      frame.dark = isDarkTheme();
      frame.accent = resolveCssColorToRgb(color, rootRef.current, SCAN_CYAN);
      redraw.current();
    };
    refreshTheme();
    const observer = new MutationObserver(refreshTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, [color]);

  // 在浏览器绘制这一帧前同步数字，避免检测结束时短暂闪出空分占位符。
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const root = rootRef.current;
    if (!root) return;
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
      frame.mode = 'settled';
      frame.revealProgress = 1;
      frame.pulseBoost = 0;
      writeNumber(value);
      settledRun.current = runKey;
      if (runKey) {
        markGaugeRunRevealed(runKey);
        onSettledRef.current?.(runKey);
      }
    };

    frame.pulseBoost = 0;
    frame.revealProgress = 0;
    let animating = false;
    if (value === null) {
      if (frame.mode !== 'scanning' || reduced) frame.scanTime = 0;
      frame.mode = isScanning ? 'scanning' : 'neutral';
      writeNumber(null);
    } else if (immediate) {
      finish();
    } else {
      animating = true;
      frame.mode = update ? 'settled' : 'revealing';
      frame.pulseBoost = update ? 1 : 0;
      writeNumber(update ? previous : 0);
    }
    redraw.current();
    if (reduced) return;

    let raf = 0;
    let inView = true;
    let last = started;
    const tick = (now: number) => {
      raf = 0;
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      if (animating && value !== null) {
        const elapsed = Math.max(0, now - started);
        const duration = update ? SCORE_UPDATE_DURATION_MS : REVEAL_MS;
        const p = Math.min(1, elapsed / duration);
        if (update) {
          frame.pulseBoost = 1 - p;
          writeNumber(previous + (value - previous) * easeOutCubic(p));
        } else {
          frame.revealProgress = p;
          const count = Math.max(0, Math.min(1, (elapsed - 240) / (duration - 300)));
          writeNumber(value * easeOutCubic(count));
        }
        if (p === 1) {
          animating = false;
          finish();
        }
      }
      if (inView && !document.hidden) {
        frame.t += dt;
        if (frame.mode === 'scanning') frame.scanTime += dt;
        redraw.current();
      }
      if (animating || (inView && !document.hidden)) raf = requestAnimationFrame(tick);
    };
    // 离屏时允许已开始的滚分结算，随后暂停整个循环。
    const resume = () => {
      if (!raf && inView && !document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      resume();
    });
    observer.observe(root);
    document.addEventListener('visibilitychange', resume);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [value, runKey, isScanning, reduced]);

  return (
    <div
      ref={rootRef}
      className={`qc-gauge${idle ? ' is-idle' : ''}${isScanning ? ' is-scanning' : ''}`}
      role="img"
      aria-labelledby={labelId}
    >
      <span id={labelId} className="sr-only">
        {locale === 'en'
          ? idle
            ? `${subject}: ${tierName || 'Pending'}`
            : `${subject}: ${Math.round(value)} out of 100${tierName ? `, ${tierName}` : ''}`
          : idle
            ? `${subject}：${tierName || '暂无分数'}`
            : `${subject} ${value} 分，${tierName}`}
      </span>
      <canvas
        ref={waterRef}
        className="qc-gauge-canvas"
        width={ORB_CANVAS_SIZE}
        height={ORB_CANVAS_SIZE}
        aria-hidden="true"
      />
      <canvas
        ref={haloRef}
        className="qc-gauge-canvas"
        width={ORB_CANVAS_SIZE}
        height={ORB_CANVAS_SIZE}
        aria-hidden="true"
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
