import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BoostModals } from '@/components/network-boost/BoostModals';
import { getPresetReport, getPresetRetestComparison } from '../network-boost-presets';
import type { BoostReport, BoostRetestComparison } from '../network-boost-types';

function render(report: BoostReport | null, retest: BoostRetestComparison | null = null) {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(BoostModals, {
    modal: 'method', report, retest, env: 'hotel', envDisplayLabel: '酒店',
    os: 'macOS', browser: 'Chrome', history: [],
    onClose: noop, onClearHistory: noop, onCopiedAction: noop,
  }));
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('网络体检评分明细', () => {
  it('先列实际得分和权重，保留完整规则与观测范围', () => {
    const text = render(getPresetReport('hotel-dns'));
    expect(text).toContain('网页起手 30% 20 分');
    expect(text).toContain('综合评分 63 分');
    expect(text).toContain('按公开体验分布估算');
    expect(text).not.toContain('冲进前');
    expect(text).toContain('评分与检测说明');
    expect(render(null)).toContain('评分公式与网页观测边界');
  });

  it('省流与手填按来源标注，不把未测结果写成零分', () => {
    const light = getPresetReport('hotel-dns', { includesSpeedTest: false });
    expect(render(light)).toContain('可用带宽 10% 未测');
    expect(render({ ...light, totalScore: null })).not.toContain('本次得分约在第');
    const manual = getPresetReport('hotel-dns', {
      includesSpeedTest: false, manualBandwidth: { down: 10, unit: 'Mbps' },
    });
    expect(render(manual)).toMatch(/可用带宽 10% \d+ 分 手填/);
    expect(render(manual)).toContain('高负载抗压 10% 未测');
  });

  it('可比复测逐项对照，条件改变时分别列出', () => {
    const comparison = getPresetRetestComparison('hotel-dns');
    expect(render(comparison.before, comparison)).toContain('综合评分 63 分 85 分');
    const separate = render(comparison.before, { ...comparison, basis: 'different' });
    expect(separate).toContain('两次测试条件不同');
    expect(separate).toContain('上次评分明细');
    expect(separate).not.toContain('综合评分 63 分 85 分');
  });
});
