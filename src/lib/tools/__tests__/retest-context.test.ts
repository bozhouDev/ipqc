import { describe, expect, it } from 'vitest';
import { buildRetestComparison } from '../network-boost';
import { buildAiPrompt, getPresetReport } from '../network-boost-presets';
import { retestBasis, deltaBand } from '../network-boost-retest';

const base = { ...getPresetReport('hotel-dns'), origin: 'live' as const };
const slower = { ...base, totalScore: base.totalScore! - 1 };

describe('network retest observations', () => {
  it('preserves the raw decline without assuming settings were changed', () => {
    const retest = buildRetestComparison(base, slower, { change: 'unchanged' });
    expect(retest.outcome).toBe('worse');
    expect(retest.totalDelta).toBe(-1);
    expect(retest.summary).toContain('波动');
    expect(deltaBand(-1)).toBe('down_1_2');
    expect(deltaBand(0)).toBe('flat');
    expect(deltaBand(11)).toBe('up_11_plus');
    for (const mode of ['agent', 'chat'] as const) {
      const prompt = buildAiPrompt({ mode, report: base, retest, os: 'macOS', browser: 'Chrome', env: '', symptom: '' });
      expect(prompt).toContain('没改设置');
      expect(prompt).not.toMatch(/立即带我回滚|已尝试「|建议立刻还原/);
    }
  });
  it('does not attribute a result across networks, changed tests or missing scores', () => {
    expect(retestBasis(base, slower, 'switched')).toBe('different');
    expect(retestBasis(base, { ...slower, includesSpeedTest: false }, 'adjusted')).toBe('different');
    expect(retestBasis(base, { ...slower, interruptedByVisibility: true }, 'unchanged')).toBe('incomplete');
    const cmp = buildRetestComparison(base, { ...slower, totalScore: null });
    expect(cmp.basis).toBe('incomplete');
    expect(cmp.headline).toContain('暂不比较');
    expect(cmp.safetyDelta).toBeDefined();
  });
  it('identifies two healthy reports independently of a score increase', () => {
    const good = getPresetReport('healthy');
    expect(buildRetestComparison(good, good).kicker).toContain('保持健康');
  });
});
