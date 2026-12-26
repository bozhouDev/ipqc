import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { snapshot, isFreshPair, type Baseline } from '@/lib/tools/comparison';
import { RetestPanel } from '../RetestPanel';

const sample = makeSplitState(makeReport());
const before: Baseline = {
  ...snapshot(sample)!,
  id: 'before',
  timestamp: '2026-12-26T03:00:00Z',
  homeSignals: { split: true, ipv6: true, rtcExtra: '同出口' },
};
const current: Baseline = {
  ...before,
  id: 'after',
  timestamp: '2026-12-26T03:04:00Z',
  ip: '198.51.100.28',
  asn: 64500,
};

function render(overrides: Partial<React.ComponentProps<typeof RetestPanel>> = {}) {
  return renderToStaticMarkup(React.createElement(RetestPanel, {
    before, current, busy: false, cached: false, failed: false, automatic: false,
    onRetest: () => {}, ...overrides,
  }));
}

describe('home retest comparison', () => {
  it('counts changes, known matches and missing data separately and masks both IPs', () => {
    const html = render();
    expect(html).toContain('2 项发生变化');
    expect(html).toContain('6 项未变 · 1 项不可比');
    expect(html).toContain('查看全部 9 项');
    expect(html).toContain('data-replay-block');
    expect(html).toContain('203.0.***.16');
    expect(html).not.toContain(before.ip);
    expect(html).not.toContain(current.ip);
  });
  it('does not imply a score improvement across model revisions', () => {
    const html = render({ current: { ...current, score: 88, modelVersion: 'future' } });
    expect(html).toContain('5 项未变 · 2 项不可比');
    expect(html).not.toContain('88 分');
  });
  it('does not compare a round against itself, a cached report, or an older tab', () => {
    expect(isFreshPair(before, { ...before, id: 'rebuilt' })).toBe(false);
    expect(isFreshPair(current, before)).toBe(false);
    expect(isFreshPair(before, { ...current, timestamp: 'invalid' })).toBe(false);
    for (const props of [{ current: before }, { cached: true }, { before: current, current: before }]) {
      const html = render(props);
      expect(html).toContain('复测并对比');
      expect(html).not.toContain('<table');
      expect(html).not.toContain('未见变化');
    }
  });
  it('keeps the baseline when the next scan is running or fails', () => {
    expect(render({ busy: true })).toContain('disabled');
    expect(render({ busy: true })).not.toContain('<table');
    expect(render({ failed: true })).toContain('对照已保留');
    expect(render({ failed: true })).not.toContain('<table');
    const errorWithRetry = render({ failed: true, current: null, retryAbove: true });
    expect(errorWithRetry).toContain('恢复网络后点「重新识别」');
    expect(errorWithRetry).not.toContain('重新检测');
    expect(render({ current: { ...before, id: current.id, timestamp: current.timestamp } }))
      .toContain('8 项已核对，未见变化');
  });
});
