/**
 * 纯净度弧形仪表盘的几何与档位换算（纯函数，组件和分享图共用）
 *
 * 仪表是一段 240° 的圆弧，分成 6 段，从左到右依次是 极高 → 极净。
 * 每段宽度相同、段间留 4° 缝；指针位置按"分数在本档里的比例"落在对应段上，
 * 所以 72 分会落在"中性"段的中间偏后，而不是按 0–100 线性摊开。
 * 档位边界直接取评分引擎的 SCORING_TIERS，保证仪表和引擎永远一致。
 */
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';
import type { ScoreGrade } from '@/types/ipqc';

/** 仪表几何常量：0° 朝上、顺时针为正；SVG 视口 200×170，圆心 (100,100) */
export const GAUGE = {
  start: -120,
  span: 240,
  gap: 4,
  radius: 78,
  cx: 100,
  cy: 100,
  viewBox: '0 0 200 170',
} as const;

/** 仪表上的一档：最低分（含）和上界（不含；最高档为 100） */
export interface GaugeScaleTier {
  min: number;
  hi: number;
}

/**
 * 一套仪表刻度：档位数可以不同（纯净度 6 档、AI 环境分 5 档），几何规则相同——
 * 240° 圆弧按档数等分，段间留 4° 缝，指针按"分数在本档里的比例"落位
 */
export interface GaugeScale {
  /** 按分数从低到高排列 */
  tiers: readonly GaugeScaleTier[];
  /** 单段弧的角度宽度 */
  segmentDeg: number;
  /** 每段弧的 SVG 路径（下标同档位下标） */
  segmentPaths: readonly string[];
}

/** 由档位边界生成一套刻度 */
export function createGaugeScale(tiers: readonly GaugeScaleTier[]): GaugeScale {
  const n = tiers.length;
  const segmentDeg = (GAUGE.span - GAUGE.gap * (n - 1)) / n;
  const segmentPaths = tiers.map((_, i) => {
    const a0 = GAUGE.start + i * (segmentDeg + GAUGE.gap);
    return arcPath(a0, a0 + segmentDeg);
  });
  return { tiers, segmentDeg, segmentPaths };
}

/** 在指定刻度里：分数 → 档位下标 */
export function tierIndexInScale(scale: GaugeScale, score: number): number {
  const s = Math.max(0, Math.min(100, score));
  for (let i = scale.tiers.length - 1; i >= 0; i--) {
    if (s >= scale.tiers[i].min) return i;
  }
  return 0;
}

/**
 * 在指定刻度里：分数 → 指针角度
 * @param tierIndex 可选：强制落在某一档（引擎封顶时以档位为准），分数会被夹在该档区间内
 */
export function angleInScale(scale: GaugeScale, score: number, tierIndex?: number | null): number {
  const s = Math.max(0, Math.min(100, score));
  const i = tierIndex ?? tierIndexInScale(scale, s);
  const t = scale.tiers[i];
  const frac = Math.max(0, Math.min(1, (s - t.min) / (t.hi - t.min)));
  return GAUGE.start + i * (scale.segmentDeg + GAUGE.gap) + scale.segmentDeg * frac;
}

/** 单段弧的角度宽度（纯净度六档） */
export const SEGMENT_DEG = (GAUGE.span - GAUGE.gap * 5) / 6;

export interface GaugeTier {
  /** 0 = 极高风险 … 5 = 极度纯净 */
  index: number;
  grade: Exclude<ScoreGrade, 'insufficient'>;
  /** 本档最低分（含） */
  min: number;
  /** 本档上界（不含；最高档为 100） */
  hi: number;
  /** 仪表上的短名：极高 较高 偏杂 中性 纯净 极净 */
  shortLabel: string;
  /** 区间文字：0–29 */
  range: string;
}

/** 六档，按分数从低到高排列 */
export const GAUGE_TIERS: readonly GaugeTier[] = [...SCORING_TIERS]
  .sort((a, b) => a.min - b.min)
  .map((t, index) => ({
    index,
    grade: t.grade as GaugeTier['grade'],
    min: t.min,
    hi: t.max >= 100 ? 100 : t.max + 1,
    shortLabel: t.shortLabel,
    range: t.range,
  }));

/** 纯净度六档刻度（首页仪表默认用它） */
export const PURITY_GAUGE_SCALE: GaugeScale = createGaugeScale(GAUGE_TIERS);

/** 分数 → 档位下标（0–5） */
export function tierIndexOfScore(score: number): number {
  return tierIndexInScale(PURITY_GAUGE_SCALE, score);
}

/** 引擎档位 → 档位下标；证据不足返回 null（仪表不点亮任何一段） */
export function tierIndexOfGrade(grade: ScoreGrade | null | undefined): number | null {
  if (!grade || grade === 'insufficient') return null;
  const hit = GAUGE_TIERS.find((t) => t.grade === grade);
  return hit ? hit.index : null;
}

/**
 * 分数 → 指针角度
 * @param tierIndex 可选：强制落在某一档（引擎封顶时分数和档位以档位为准），分数会被夹在该档区间内
 */
export function angleOfScore(score: number, tierIndex?: number | null): number {
  return angleInScale(PURITY_GAUGE_SCALE, score, tierIndex);
}

/** 角度 → 圆上的点 */
export function pointAt(angleDeg: number, r: number = GAUGE.radius): [number, number] {
  const t = ((angleDeg - 90) * Math.PI) / 180;
  return [GAUGE.cx + r * Math.cos(t), GAUGE.cy + r * Math.sin(t)];
}

/** 一段圆弧的 SVG 路径 */
export function arcPath(a0: number, a1: number, r: number = GAUGE.radius): string {
  const [x0, y0] = pointAt(a0, r);
  const [x1, y1] = pointAt(a1, r);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** 六段弧的路径（下标同档位下标） */
export const SEGMENT_PATHS: readonly string[] = PURITY_GAUGE_SCALE.segmentPaths;

/** 带一点回弹的缓出曲线：指针扫过头一点再落回 */
export function easeOutBack(t: number): number {
  const c1 = 1.25;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

/** 三次缓出：数字滚动用 */
export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}
