'use client';

import { useEffect, useRef, type RefObject } from 'react';
import {
  ORB_CANVAS_SIZE,
  SCAN_CYAN,
  orbAppearance,
  renderXiaomiOrb,
  resolveCssColorToRgb,
  type OrbFrame,
  type OrbMode,
} from '@/lib/purity/xiaomi-orb';
import { XiaomiWaterGlRenderer } from '@/lib/purity/xiaomi-water-gl';
import { OrbReplay } from './OrbReplay';
import { usePrefersReducedMotion } from './motion';

interface OrbCanvasProps {
  color: string;
  mode: OrbMode;
  /** 由各报告原有的滚分时钟推进，画布只负责光带和水面。 */
  revealProgress: number | RefObject<number>;
  pulseBoost?: RefObject<number>;
  replayLabel?: string;
  onReplay?: () => void;
}

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.getAttribute('data-theme') === 'dark' || root.classList.contains('dark');
}

export function OrbCanvas({ color, mode, revealProgress, pulseBoost, replayLabel, onReplay }: OrbCanvasProps) {
  const waterRef = useRef<HTMLCanvasElement>(null);
  const haloRef = useRef<HTMLCanvasElement>(null);
  const reduced = usePrefersReducedMotion();
  const replayAt = useRef(-Infinity);
  useEffect(() => {
    if (!replayLabel || reduced) replayAt.current = -Infinity;
  }, [replayLabel, reduced]);
  const redraw = useRef(() => {});
  const paramsRef = useRef({ mode, revealProgress, pulseBoost });
  const frameRef = useRef<OrbFrame>({
    mode, t: 0, scanTime: 0, revealProgress: 0, pulseBoost: 0, accent: SCAN_CYAN, dark: false,
  });

  useEffect(() => {
    paramsRef.current = { mode, revealProgress, pulseBoost };
    const frame = frameRef.current;
    if (mode === 'scanning' && (frame.mode !== 'scanning' || reduced)) frame.scanTime = 0;
    redraw.current();
  }, [mode, revealProgress, pulseBoost, reduced]);

  // 水面和光环各用一个上下文。即使着色器编译失败或 WebGL 丢失，
  // 前景画布依旧能绘制整套动效，不需要在同一 canvas 上切换上下文类型。
  useEffect(() => {
    const water = waterRef.current;
    const halo = haloRef.current;
    const ctx = halo?.getContext('2d');
    const root = halo?.parentElement;
    if (!root || !water || !halo || !ctx) return;
    const frame = frameRef.current;
    let renderer = XiaomiWaterGlRenderer.create(water);

    const draw = () => {
      const params = paramsRef.current;
      const p = typeof params.revealProgress === 'number'
        ? params.revealProgress
        : params.revealProgress.current;
      frame.mode = params.mode === 'revealing' && p >= 1 ? 'settled' : params.mode;
      frame.revealProgress = p;
      const ripple = Math.max(0, 1 - (performance.now() - replayAt.current) / 850);
      frame.pulseBoost = Math.max(params.pulseBoost?.current ?? 0, ripple);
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
      frame.accent = resolveCssColorToRgb(color, haloRef.current, SCAN_CYAN);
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

  // 只暂停离屏的水面，报告本身的滚分与结算不受影响。
  useEffect(() => {
    const canvas = haloRef.current;
    if (!canvas || reduced) return;
    const frame = frameRef.current;
    let raf = 0;
    let inView = false;
    let last = 0;
    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      frame.t += dt;
      if (frame.mode === 'scanning') frame.scanTime += dt;
      redraw.current();
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      if (inView && !document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    observer.observe(canvas);
    document.addEventListener('visibilitychange', sync);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [reduced]);

  return (
    <>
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
      {replayLabel && !reduced && (
        <OrbReplay
          color={color}
          label={replayLabel}
          onReplay={() => {
            replayAt.current = performance.now();
            onReplay?.();
          }}
        />
      )}
    </>
  );
}
