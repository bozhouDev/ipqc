'use client';

import { type RefObject, useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '@/components/purity/motion';

interface HighScoreBurstProps {
  /** 递增此序号触发或重播一次礼花粒子迸发；0 表示静默不渲染 */
  triggerSeq: number;
  /** 分数环容器引用，用于精确对齐粒子迸发圆心 */
  originRef: RefObject<HTMLElement | null>;
  /** 显式禁用动效（如外部已判定减少动态效果） */
  disabled?: boolean;
  className?: string;
}

type ParticleKind = 'star' | 'ribbon' | 'dot';

interface BurstParticle {
  kind: ParticleKind;
  color: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  aspect: number;
  rotation: number;
  spin: number;
  flutter: number;
  flutterSpeed: number;
  drag: number;
  gravity: number;
  lifeMs: number;
  delayMs: number;
  peakAlpha: number;
}

const PARTICLE_COUNT = 44;
const BURST_DURATION_MS = 1600;

/** 翡翠绿 / 薄荷青 / 香槟金 / 浅天蓝 / 高光白 */
const BURST_COLORS: readonly string[] = [
  '#08a889',
  '#08a889',
  '#08a889',
  '#2ed9bd',
  '#2ed9bd',
  '#f5b942',
  '#f5b942',
  '#60a5fa',
  '#ffffff',
];

function drawFourPointStar(ctx: CanvasRenderingContext2D, radius: number): void {
  const inner = radius * 0.26;
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.quadraticCurveTo(inner * 0.45, -inner * 0.45, radius, 0);
  ctx.quadraticCurveTo(inner * 0.45, inner * 0.45, 0, radius);
  ctx.quadraticCurveTo(-inner * 0.45, inner * 0.45, -radius, 0);
  ctx.quadraticCurveTo(-inner * 0.45, -inner * 0.45, 0, -radius);
  ctx.closePath();
  ctx.fill();
}

function drawRoundedRibbon(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const r = Math.min(hw, hh);
  ctx.beginPath();
  ctx.moveTo(-hw + r, -hh);
  ctx.lineTo(hw - r, -hh);
  ctx.quadraticCurveTo(hw, -hh, hw, -hh + r);
  ctx.lineTo(hw, hh - r);
  ctx.quadraticCurveTo(hw, hh, hw - r, hh);
  ctx.lineTo(-hw + r, hh);
  ctx.quadraticCurveTo(-hw, hh, -hw, hh - r);
  ctx.lineTo(-hw, -hh + r);
  ctx.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  ctx.closePath();
  ctx.fill();
}

function createBurstParticles(cx: number, cy: number, ringRadius: number): BurstParticle[] {
  const scale = Math.max(0.68, Math.min(1.15, ringRadius / 74));
  const particles: BurstParticle[] = [];

  for (let i = 0; i < PARTICLE_COUNT; i += 1) {
    // 分层均匀撒角 + 轻微扰动，避免扎堆或大空洞
    const baseAngle = (i / PARTICLE_COUNT) * Math.PI * 2;
    const angle = baseAngle + (Math.random() - 0.5) * 0.24;
    const spawnDist = ringRadius * (0.66 + Math.random() * 0.26);

    const kind: ParticleKind =
      i % 3 === 0 ? 'star' : i % 5 === 4 ? 'dot' : 'ribbon';

    const color = BURST_COLORS[(i + Math.floor(Math.random() * 2)) % BURST_COLORS.length];
    const speed =
      (kind === 'star'
        ? 145 + Math.random() * 145
        : kind === 'dot'
          ? 110 + Math.random() * 135
          : 155 + Math.random() * 165) * scale;

    const size =
      kind === 'star'
        ? (4.6 + Math.random() * 3.8) * scale
        : kind === 'dot'
          ? (1.7 + Math.random() * 1.4) * scale
          : (5.8 + Math.random() * 4.2) * scale;

    particles.push({
      kind,
      color,
      x: cx + Math.cos(angle) * spawnDist,
      y: cy + Math.sin(angle) * spawnDist,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 34 * scale,
      size,
      aspect: 0.34 + Math.random() * 0.16,
      rotation: angle + (Math.random() - 0.5) * 1.2,
      spin: (Math.random() > 0.5 ? 1 : -1) * (2.2 + Math.random() * 4.8),
      flutter: Math.random() * Math.PI * 2,
      flutterSpeed: 5.5 + Math.random() * 6.5,
      drag: kind === 'ribbon' ? 2.55 + Math.random() * 0.75 : 2.15 + Math.random() * 0.65,
      gravity: (kind === 'ribbon' ? 142 : 112) * scale,
      lifeMs: 1120 + Math.random() * 440,
      delayMs: Math.random() * 70,
      peakAlpha: color === '#ffffff' ? 0.92 : 0.95,
    });
  }

  return particles;
}

export function HighScoreBurst({
  triggerSeq,
  originRef,
  disabled = false,
  className,
}: HighScoreBurstProps) {
  const systemReduced = usePrefersReducedMotion();
  const shouldDisable = disabled || systemReduced;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [completedSeq, setCompletedSeq] = useState(0);

  const isActive = !shouldDisable && triggerSeq > 0 && completedSeq !== triggerSeq;

  useEffect(() => {
    if (!isActive) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCompletedSeq(triggerSeq);
      return;
    }

    const hostRect = canvas.getBoundingClientRect();
    if (hostRect.width <= 0 || hostRect.height <= 0) {
      setCompletedSeq(triggerSeq);
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(hostRect.width * dpr));
    canvas.height = Math.max(1, Math.round(hostRect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const originRect = originRef.current?.getBoundingClientRect();
    const cx = originRect
      ? originRect.left - hostRect.left + originRect.width / 2
      : hostRect.width * 0.16;
    const cy = originRect
      ? originRect.top - hostRect.top + originRect.height / 2
      : hostRect.height * 0.44;
    const ringRadius = originRect ? originRect.width * 0.5 : 74;

    const particles = createBurstParticles(cx, cy, ringRadius);
    let rafId = 0;
    let cancelled = false;
    const startTime = performance.now();
    let prevTime = startTime;

    const renderFrame = (now: number) => {
      if (cancelled) return;
      const elapsed = now - startTime;
      const dt = Math.min(0.04, Math.max(0.001, (now - prevTime) / 1000));
      prevTime = now;

      ctx.clearRect(0, 0, hostRect.width, hostRect.height);

      let aliveCount = 0;

      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        const age = elapsed - p.delayMs;
        if (age < 0) {
          aliveCount += 1;
          continue;
        }
        if (age >= p.lifeMs) continue;

        aliveCount += 1;

        const damping = Math.exp(-p.drag * dt);
        p.vx *= damping;
        p.vy = p.vy * damping + p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rotation += p.spin * dt;
        p.flutter += p.flutterSpeed * dt;

        const progress = age / p.lifeMs;
        const fadeIn = Math.min(1, age / 70);
        const fadeOut = progress > 0.58 ? Math.pow(1 - (progress - 0.58) / 0.42, 1.55) : 1;
        const alpha = p.peakAlpha * fadeIn * fadeOut;
        if (alpha <= 0.01) continue;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;

        if (p.color === '#ffffff') {
          ctx.shadowColor = 'rgba(245, 185, 66, 0.55)';
          ctx.shadowBlur = 4;
        } else if (p.kind === 'star' && p.color === '#f5b942') {
          ctx.shadowColor = 'rgba(245, 185, 66, 0.32)';
          ctx.shadowBlur = 3;
        }

        if (p.kind === 'star') {
          const twinkle = 0.84 + 0.16 * Math.sin(p.flutter * 1.4);
          drawFourPointStar(ctx, p.size * twinkle);
        } else if (p.kind === 'dot') {
          ctx.beginPath();
          ctx.arc(0, 0, p.size, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const scaleY = 0.25 + 0.75 * Math.abs(Math.cos(p.flutter));
          ctx.scale(1, scaleY);
          drawRoundedRibbon(ctx, p.size, p.size * p.aspect);
        }

        ctx.restore();
      }

      if (elapsed < BURST_DURATION_MS && aliveCount > 0) {
        rafId = window.requestAnimationFrame(renderFrame);
      } else {
        ctx.clearRect(0, 0, hostRect.width, hostRect.height);
        setCompletedSeq(triggerSeq);
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, hostRect.width, hostRect.height);
    };
  }, [isActive, triggerSeq, originRef]);

  if (!isActive) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-celebration-burst="active"
      className={className}
      style={{ pointerEvents: 'none' }}
    />
  );
}
