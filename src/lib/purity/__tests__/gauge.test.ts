import { describe, expect, it } from 'vitest';
import {
  GAUGE,
  GAUGE_TIERS,
  SEGMENT_DEG,
  SEGMENT_PATHS,
  angleOfScore,
  easeOutBack,
  tierIndexOfGrade,
  tierIndexOfScore,
} from '../gauge';

describe('purity gauge geometry', () => {
  it('derives six tiers from the scoring engine, low to high', () => {
    expect(GAUGE_TIERS.map((t) => t.shortLabel)).toEqual(['极高', '较高', '偏杂', '中性', '纯净', '极净']);
    expect(GAUGE_TIERS.map((t) => [t.min, t.hi])).toEqual([
      [0, 30],
      [30, 50],
      [50, 65],
      [65, 80],
      [80, 90],
      [90, 100],
    ]);
    expect(SEGMENT_PATHS).toHaveLength(6);
  });

  it('maps scores and grades to the same tier', () => {
    expect(tierIndexOfScore(72)).toBe(3);
    expect(tierIndexOfScore(90)).toBe(5);
    expect(tierIndexOfScore(29)).toBe(0);
    expect(tierIndexOfGrade('moderate')).toBe(3);
    expect(tierIndexOfGrade('extremely_clean')).toBe(5);
    expect(tierIndexOfGrade('insufficient')).toBeNull();
  });

  it('places the needle inside the segment of its tier', () => {
    const segStart = (i: number) => GAUGE.start + i * (SEGMENT_DEG + GAUGE.gap);
    expect(angleOfScore(0)).toBeCloseTo(GAUGE.start);
    expect(angleOfScore(100)).toBeCloseTo(GAUGE.start + GAUGE.span);
    const a72 = angleOfScore(72);
    expect(a72).toBeGreaterThan(segStart(3));
    expect(a72).toBeLessThan(segStart(3) + SEGMENT_DEG);
    // 引擎封顶时以档位为准：分数被夹在该档区间内
    expect(angleOfScore(95, 3)).toBeCloseTo(segStart(3) + SEGMENT_DEG);
  });

  it('overshoots slightly then settles', () => {
    expect(easeOutBack(0)).toBeCloseTo(0);
    expect(easeOutBack(1)).toBeCloseTo(1);
    expect(Math.max(...[0.6, 0.7, 0.8, 0.9].map(easeOutBack))).toBeGreaterThan(1);
  });
});
