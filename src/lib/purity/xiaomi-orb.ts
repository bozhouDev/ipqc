/**
 * 同一条光带从扫描翻转到出分闭环。水面可以用 WebGL 或 2D 绘制，
 * 光带始终画在独立的前景上，文字则位于两层画布之上。
 */
export type Rgb = readonly [number, number, number];

export type OrbMode = 'scanning' | 'revealing' | 'settled' | 'neutral';

export interface OrbFrame {
  mode: OrbMode;
  t: number;
  scanTime: number;
  revealProgress: number;
  pulseBoost: number;
  accent: Rgb;
  dark: boolean;
}

// 在逻辑坐标中共用球心、半径和纵向压缩比，避免光环与水面在不同 DPR 下错位。
export const ORB_CANVAS_SIZE = 320;
export const ORB_CX = ORB_CANVAS_SIZE / 2;
export const ORB_CY = 152;
export const ORB_RADIUS = 126;
export const ORB_ASPECT = 0.965;

const { PI, sin, cos, abs, exp, sqrt, min, max } = Math;

export const SCAN_CYAN: Rgb = [17, 201, 247];
const SCAN_AZURE: Rgb = [38, 147, 238];
export const SCAN_AMBER: Rgb = [255, 101, 16];
export const NEUTRAL_SLATE: Rgb = [135, 151, 167];

function clamp(v: number): number {
  return min(1, max(0, v));
}

function smooth(t: number): number {
  const x = clamp(t);
  return x * x * (3 - 2 * x);
}

export function mixRgb(a: Rgb, b: Rgb, t: number): [number, number, number] {
  const k = clamp(t);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgba(col: Rgb, alpha: number): string {
  return `rgba(${col[0]},${col[1]},${col[2]},${clamp(alpha).toFixed(4)})`;
}

/**
 * 解析 CSS 颜色（支持 #RGB / #RRGGBB / rgb(...) / var(--xxx)），供 Canvas 直接读取站内主题令牌
 */
export function resolveCssColorToRgb(colorStr: string | undefined, el: Element | null, fallback: Rgb): Rgb {
  if (!colorStr) return fallback;
  let raw = colorStr.trim();
  if (raw.startsWith('var(') && el && typeof window !== 'undefined') {
    const match = raw.match(/var\(\s*(--[^,\s)]+)/);
    if (match?.[1]) {
      const resolved = window.getComputedStyle(el).getPropertyValue(match[1]).trim();
      if (resolved) raw = resolved;
    }
  }
  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const rgbMatch = raw.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgbMatch) {
    return [
      Math.round(Number(rgbMatch[1])),
      Math.round(Number(rgbMatch[2])),
      Math.round(Number(rgbMatch[3])),
    ];
  }
  return fallback;
}

/**
 * 实测小米 24fps 录屏的一轮 3D 大圆翻转关键帧：[帧号, 投影轴倾角°, 有符号偏心率 z]
 * 起点 [15, 34, +1] 到终点 [85, 34, -1]；通过周期交替翻转 z 符号，实现零接缝无限循环。
 */
const ORBIT_KEYS: ReadonlyArray<readonly [number, number, number]> = [
  [15, 34, 1],
  [16, 32.8, 0.988],
  [18, 30, 0.86],
  [19.6, 26.2, 0.686],
  [21.2, 20.2, 0.445],
  [23, 13.5, 0.24],
  [24, 9.8, 0.14],
  [26, 0.2, -0.02],
  [27.5, -13.8, -0.136],
  [29, -23, -0.15],
  [30, -29.5, -0.13],
  [32, -48, 0.02],
  [33.6, -57, 0.143],
  [35, -70.5, 0.36],
  [37, -82.4, 0.52],
  [38.7, -93, 0.644],
  [40, -109.7, 0.75],
  [42, -126.8, 0.79],
  [43, -136.6, 0.79],
  [44.4, -156, 0.71],
  [46, -168.4, 0.59],
  [47.2, -179, 0.288],
  [48, -180, 0.16],
  [49.65, -180, 0],
  [51, -179.8, -0.11],
  [52, -178.3, -0.24],
  [53.4, -169.2, -0.55],
  [55, -157.5, -0.68],
  [56.5, -143.4, -0.75],
  [58, -135, -0.76],
  [59, -126.7, -0.76],
  [60.4, -113, -0.726],
  [61.5, -96, -0.634],
  [63, -85, -0.53],
  [64.3, -70.86, -0.35],
  [66, -60.7, -0.2],
  [67, -54.6, -0.12],
  [68, -42.8, 0.01],
  [69.5, -30.5, 0.09],
  [71, -24.2, 0.11],
  [72, -18, 0.11],
  [73, -11.9, 0.08],
  [74.5, 1.1, -0.03],
  [76, 9.8, -0.17],
  [77.4, 15.7, -0.35],
  [79, 23.8, -0.59],
  [80.6, 28.3, -0.75],
  [82, 32.5, -0.92],
  [83.6, 34, -0.99],
  [85, 34, -1],
];

const ORBIT_SPAN = 70; // 15 -> 85

function sampleAxisRaw(f: number): [number, number] {
  if (f <= 15) return [34, 1];
  if (f >= 85) return [34, -1];
  let j = 0;
  while (j < ORBIT_KEYS.length - 2 && ORBIT_KEYS[j + 1][0] < f) j++;
  const a = ORBIT_KEYS[j];
  const b = ORBIT_KEYS[j + 1];
  const c = ORBIT_KEYS[max(0, j - 1)];
  const d = ORBIT_KEYS[min(j + 2, ORBIT_KEYS.length - 1)];
  const dt = b[0] - a[0];
  const u = (f - a[0]) / dt;
  // 按关键帧的真实时间间隔进行三次 Hermite 插值。
  const interpolate = (i: 1 | 2) => {
    const slopeA = (b[i] - c[i]) / (b[0] - c[0]);
    const slopeB = (d[i] - a[i]) / (d[0] - a[0]);
    return a[i] + (b[i] - a[i]) * smooth(u) + dt * u * (1 - u) * ((1 - u) * slopeA - u * slopeB);
  };
  return [interpolate(1), interpolate(2)];
}

/** 连续时间（24fps 帧单位）→ 无缝循环的 3D 大圆 [倾角, z] */
function sampleOrbitLoop(frameCursor: number): [number, number] {
  const raw = max(0, frameCursor);
  const cycle = Math.floor(raw / ORBIT_SPAN);
  const local = raw - cycle * ORBIT_SPAN;
  const [angle, z] = sampleAxisRaw(15 + local);
  return [angle, cycle % 2 === 0 ? z : -z];
}

export const REVEAL_MS = 1450;
const FPS = 24;

// 收环期间继续沿扫描轨迹减速前进。用终点确定朝向，避免刚好经过球心时
// 因为 z 变号而从球的一面瞬移到另一面。初速度与扫描相同，结束速度为零。
export function orbPose(frame: OrbFrame, lag = 0) {
  const { mode, scanTime, revealProgress } = frame;
  if (mode === 'settled' || mode === 'neutral') return { angle: 0, z: 1, closed: 1 };

  const duration = REVEAL_MS * 0.82 / 1000;
  const start = scanTime * FPS;
  const progress = mode === 'revealing' ? clamp(revealProgress / 0.82) : 0;
  const elapsed = progress * duration - lag / FPS;
  const cursor = start + FPS * (elapsed - max(0, elapsed) ** 2 / (2 * duration));
  const [angle, rawZ] = sampleOrbitLoop(cursor);
  let z = rawZ;
  if (elapsed > 0) {
    const [, endZ] = sampleOrbitLoop(start + FPS * duration / 2);
    const unfold = smooth((elapsed / duration - 0.16) / 0.84);
    z += ((endZ < 0 ? -1 : 1) - rawZ) * unfold;
  }
  return { angle: angle * PI / 180, z, closed: smooth((abs(z) - 0.91) / 0.09) };
}

/** 同步水面和光带的呼吸、颜色和亮度。水波最弱时仍然保留整圈高亮。 */
export function orbAppearance(frame: OrbFrame) {
  const { t, mode, accent, pulseBoost, revealProgress } = frame;
  const neutral = mode === 'neutral';
  const phase = t * 2 * PI / (neutral ? 4.4 : 2.85);
  const swell = (0.5 - 0.5 * cos(phase)) ** 1.5;
  const p = mode === 'scanning' ? 0 : mode === 'revealing' ? clamp(revealProgress) : 1;
  const tint = smooth((p - 0.05) / 0.44);
  // 深色文字令牌为了可读性偏亮，光环在黑色背景上使用同色相的饱和色。
  const channel = (v: number) => Math.round(255 * (v / 255) ** 1.58);
  const vivid: Rgb = frame.dark ? [channel(accent[0]), channel(accent[1]), channel(accent[2])] : accent;
  const color = neutral ? NEUTRAL_SLATE : mixRgb(frame.dark ? SCAN_AMBER : SCAN_CYAN, vivid, tint);
  const bloom = sin(PI * p) + pulseBoost;
  const wave = neutral ? 0.21 + 0.22 * swell : 0.27 + (0.4 + 0.25 * tint) * swell + 0.18 * bloom;
  return { color, tint, wave, bloom };
}

type Appearance = ReturnType<typeof orbAppearance>;
type Pose = ReturnType<typeof orbPose>;
type Context = CanvasRenderingContext2D;
const WHITE: Rgb = [255, 255, 255];

/** 无 GPU 或上下文丢失时，保留带起伏的玻璃外壁与悬浮投影。 */
function drawWaterFallback(ctx: Context, { t, dark }: OrbFrame, { color, wave, tint }: Appearance) {
  const r = ORB_RADIUS;
  ctx.save();
  ctx.translate(0, r + 19);
  ctx.scale(r * 0.82, 14);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shadow.addColorStop(0, rgba(color, dark ? 0.13 * tint : 0.14));
  shadow.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = shadow;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();

  const glass = ctx.createRadialGradient(0, -4, 0, 0, 0, r * 1.08);
  const core: Rgb = dark ? [21, 20, 20] : WHITE;
  glass.addColorStop(0, rgba(core, 0.98));
  glass.addColorStop(0.66, rgba(core, 0.85));
  glass.addColorStop(0.86, dark ? rgba([47, 45, 44], 0.82) : rgba(color, 0.14));
  glass.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = glass;
  ctx.fillRect(-145, -145, 290, 290);
  if (dark && !tint) return;
  for (let layer = 0; layer < 3; layer++) {
    const phase = t * (layer === 1 ? -0.85 : 1.1) + layer * 2;
    ctx.beginPath();
    for (let j = 0; j < 120; j++) {
      const a = j * 2 * PI / 120;
      const h = 6 * sin(4 * a - phase) + 4 * cos(7 * a - 2 * phase) + 2 * sin(11 * a + phase);
      const d = r - 5 + (layer - 1) * 7 + wave * h;
      ctx.lineTo(d * cos(a), d * sin(a));
    }
    ctx.closePath();
    ctx.lineWidth = 10;
    ctx.strokeStyle = rgba(color, wave * 0.12);
    ctx.stroke();
    ctx.lineWidth = 1.7;
    ctx.strokeStyle = rgba(layer === 1 ? WHITE : color, wave * 0.34);
    ctx.stroke();
  }
}

function arc(ctx: Context, pose: Pose, width: number, color: Rgb, alpha: number) {
  ctx.save();
  ctx.rotate(pose.angle);
  ctx.scale(1, pose.z < 0 ? -1 : 1);
  ctx.beginPath();
  ctx.ellipse(0, 0, ORB_RADIUS, abs(pose.z) * ORB_RADIUS, 0, 0, PI);
  ctx.lineWidth = width;
  ctx.strokeStyle = rgba(color, alpha);
  ctx.stroke();
  ctx.restore();
}

function drawLightTrail(ctx: Context, frame: OrbFrame, pose: Pose, tail: Rgb, color: Rgb, strength: number) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, ORB_RADIUS + 3, 0, 2 * PI);
  ctx.clip();
  const rear = { ...pose, z: -pose.z };
  arc(ctx, rear, 42, tail, 0.012 * strength);
  arc(ctx, rear, 23, tail, 0.015 * strength);
  for (let j = 24; j > 0; j--) {
    const lag = j * 0.21;
    const past = orbPose(frame, lag);
    const falloff = exp(-lag * 0.52) * strength;
    arc(ctx, past, 17 + j * 0.82, tail, 0.055 * falloff);
    if (j % 6 === 1) arc(ctx, past, 6, color, 0.16 * falloff);
  }
  ctx.restore();
}

/** 黑底下的光带留下一整片扇形余光。边缘渐隐，中央几道折光跟着历史姿态弯曲。 */
function drawDarkTrail(ctx: Context, frame: OrbFrame, color: Rgb, strength: number) {
  const r = ORB_RADIUS;
  for (let j = 42; j > 0; j--) {
    const lag = j * 0.18;
    const past = orbPose(frame, lag);
    const weight = strength * exp(-0.29 * lag) * smooth((7.6 - lag) / 2.3);
    arc(ctx, past, 21 + 1.3 * lag, color, 0.175 * weight);
    arc(ctx, past, 9, color, (0.14 + 0.085 * cos(lag * 4.5)) * weight);
    if (j % 4 === 1) arc(ctx, { ...past, z: -past.z }, 36, color, 0.022 * weight);
  }
  // 最后一次性柔化外缘，避免叠加数十层径向渐变产生网点。
  ctx.save();
  const fade = ctx.createRadialGradient(0, 0, r - 8, 0, 0, r + 7);
  fade.addColorStop(0, '#fff');
  fade.addColorStop(0.55, 'rgba(255, 255, 255, 0.85)');
  fade.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(-150, -150, 300, 300);
  ctx.restore();
}

/** 沿球面前缘扫过，远侧只透出散射光。用之前几个姿态形成有弧度的水光拖尾。 */
function drawRibbon(ctx: Context, frame: OrbFrame, pose: Pose, { color, tint }: Appearance) {
  const r = ORB_RADIUS;
  const strength = 1 - pose.closed;
  const tail = frame.dark ? color : mixRgb(SCAN_AZURE, color, 0.18 + 0.82 * tint);
  if (frame.dark) {
    drawDarkTrail(ctx, frame, color, strength);
  } else {
    drawLightTrail(ctx, frame, pose, tail, color, strength);
  }

  // 投影到屏幕的半圆在侧转时接近直线。沿法线收窄两端，避免直线出现平切口。
  ctx.save();
  ctx.rotate(pose.angle);
  const { z } = pose;
  const fold = smooth((0.58 - abs(z)) / 0.5);
  ctx.beginPath();
  for (const side of [1, -1]) {
    for (let j = 0; j <= 80; j++) {
      const a = PI * (side === 1 ? j : 80 - j) / 80;
      const x = cos(a);
      const y = sin(a);
      const width = (0.08 + 3.95 * smooth(y / (0.48 - 0.39 * fold))) * side;
      const scale = width / sqrt(y * y + z * z * x * x + 0.00001);
      const curl = fold * smooth((abs(x) - 0.92) / 0.08);
      ctx.lineTo(x * (r + z * scale + curl * 1.5), y * (r * z + scale) + curl * 2);
    }
  }
  ctx.closePath();
  const ribbon = ctx.createLinearGradient(-r, 0, r, 0);
  ribbon.addColorStop(0, rgba(tail, 0.77));
  ribbon.addColorStop(0.22, rgba(color, 1));
  ribbon.addColorStop(0.56, rgba(mixRgb(color, WHITE, frame.dark ? 0.035 : 0.09), 1));
  ribbon.addColorStop(0.84, rgba(color, 1));
  ribbon.addColorStop(1, rgba(tail, 0.78));
  ctx.fillStyle = ribbon;
  ctx.globalAlpha = strength;
  ctx.fill();
  ctx.restore();
}

/** 出分后保持圆形轮廓。柔光、环芯、沿内壁游走的高光是三个不同的宽度。 */
function drawHalo(ctx: Context, frame: OrbFrame, { color, wave, bloom }: Appearance, closed: number) {
  const { dark, t, mode } = frame;
  const r = ORB_RADIUS;
  const neutral = mode === 'neutral';
  const width = neutral ? 5 : 7.4 + 0.55 * wave + 0.85 * bloom;
  const angle = t * (neutral ? 0.55 : 1.05) - PI * 0.72;
  ctx.save();
  ctx.globalAlpha = closed * (neutral ? 0.68 : 1);
  ctx.rotate(angle);
  const glow = ctx.createRadialGradient(0, 0, r - 23, 0, 0, r + 22);
  glow.addColorStop(0, rgba(color, 0));
  glow.addColorStop(0.36, rgba(color, dark ? 0.055 : 0.1));
  glow.addColorStop(0.51, rgba(color, dark ? 0.17 : 0.33));
  glow.addColorStop(0.66, rgba(color, dark ? 0.035 : 0.1));
  glow.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-150, -150, 300, 300);

  const rim = ctx.createLinearGradient(-r, 0, r, 0);
  rim.addColorStop(0, rgba(mixRgb(color, WHITE, dark ? 0.04 : 0.16), 1));
  rim.addColorStop(0.22, rgba(color, 1));
  rim.addColorStop(0.7, rgba(mixRgb(color, [0, 0, 0], dark ? 0 : 0.05), 1));
  rim.addColorStop(0.94, rgba(color, 1));
  rim.addColorStop(1, rgba(mixRgb(color, WHITE, dark ? 0.14 : 0.32), 1));
  ctx.strokeStyle = rim;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, 2 * PI);
  ctx.stroke();

  const glint = ctx.createLinearGradient(0, -58, 0, 58);
  glint.addColorStop(0, rgba(WHITE, 0));
  glint.addColorStop(0.55, rgba(WHITE, dark ? 0.36 : 0.66));
  glint.addColorStop(1, rgba(WHITE, 0));
  ctx.strokeStyle = glint;
  ctx.lineWidth = 1.9;
  ctx.beginPath();
  ctx.arc(0, 0, r - width * 0.26, -0.56, 0.56);
  ctx.stroke();
  ctx.restore();
}

export function renderXiaomiOrb(ctx: Context, frame: OrbFrame, appearance: Appearance, fallback: boolean) {
  ctx.clearRect(0, 0, ORB_CANVAS_SIZE, ORB_CANVAS_SIZE);
  ctx.save();
  ctx.translate(ORB_CX, ORB_CY);
  ctx.scale(1, ORB_ASPECT);
  if (fallback) drawWaterFallback(ctx, frame, appearance);
  const pose = orbPose(frame);
  if (pose.closed < 1) drawRibbon(ctx, frame, pose, appearance);
  if (pose.closed > 0) drawHalo(ctx, frame, appearance, pose.closed);
  ctx.restore();
}
