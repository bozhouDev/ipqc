import { describe, expect, it } from 'vitest';
import {
  NEUTRAL_SLATE,
  SCAN_AMBER,
  SCAN_CYAN,
  orbAppearance,
  orbPose,
  type OrbFrame,
} from '../xiaomi-orb';

const scanning: OrbFrame = {
  mode: 'scanning',
  t: 0,
  scanTime: 0,
  revealProgress: 0,
  pulseBoost: 0,
  accent: [249, 115, 22],
  dark: false,
};

describe('评分球光环', () => {
  it('检测光带从整环转到侧面，越过球心再回到整环', () => {
    const pose = (frame: number) => orbPose({ ...scanning, scanTime: frame / 24 });
    expect(pose(0).closed).toBe(1);
    expect(pose(8).z).toBeGreaterThan(0);
    expect(pose(14).z).toBeLessThan(0);
    expect(pose(34.65).z).toBeCloseTo(0);
    expect(pose(34.65).closed).toBe(0);
    expect(pose(70).closed).toBe(1);
    expect(pose(70).z).toBeCloseTo(-1);
    expect(pose(140)).toEqual(pose(0));
  });

  it('任意时刻出分都从原姿态接续，收环时不因正反面切换而跳变', () => {
    for (let i = 0; i < 140; i++) {
      const scan = { ...scanning, scanTime: i / 24 };
      const reveal = { ...scan, mode: 'revealing' as const };
      let prev = orbPose(scan);
      expect(orbPose(reveal)).toEqual(prev);
      for (let j = 1; j <= 90; j++) {
        const next = orbPose({ ...reveal, revealProgress: j / 90 });
        expect(Math.abs(next.z - prev.z)).toBeLessThan(0.15);
        prev = next;
      }
      expect(prev.closed).toBe(1);
    }
  });

  it('从扫描色过渡到档位色，水波起落不影响落定后的完整光环', () => {
    const reveal = { ...scanning, mode: 'revealing' as const };
    expect(orbAppearance(reveal).color).toEqual(SCAN_CYAN);
    expect(orbAppearance({ ...reveal, revealProgress: 1 }).color).toEqual(scanning.accent);
    const settled = { ...scanning, mode: 'settled' as const };
    const crest = { ...settled, t: 2.85 / 2 };
    expect(orbAppearance(crest).wave).toBeGreaterThan(orbAppearance(settled).wave);
    for (const frame of [settled, crest]) {
      expect(orbPose(frame).closed).toBe(1);
      expect(orbAppearance(frame).color).toEqual(scanning.accent);
    }
    expect(orbAppearance({ ...settled, mode: 'neutral' }).color).toEqual(NEUTRAL_SLATE);
  });

  it('深色用橙光扫描，落定后按档位染色', () => {
    const dark = { ...scanning, dark: true };
    expect(orbAppearance(dark).color).toEqual(SCAN_AMBER);
    const green = { ...dark, mode: 'settled' as const, accent: [52, 211, 153] as const };
    const [r, g, b] = orbAppearance(green).color;
    expect(g).toBeGreaterThan(Math.max(r, b));
    expect(orbPose(green).closed).toBe(1);
  });
});
