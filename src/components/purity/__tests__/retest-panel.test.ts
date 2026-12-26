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
    before, current, notice: '', source: 'previous', canPin: true,
    onManage: () => {}, onPin: () => {}, ...overrides,
  }));
}

describe('home retest comparison', () => {
  it('counts changes, known matches and missing data separately and masks both IPs', () => {
    const html = render();
    expect(html).toContain('2 项发生变化');
    expect(html).toContain('6 项未变 · 1 项不可比');
    expect(html).toContain('固定本次');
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
    for (const props of [{ current: before }, { current: null }, { before: current, current: before }]) {
      const html = render(props);
      expect(html).toContain('管理');
      expect(html).not.toContain('<table');
      expect(html).not.toContain('未见变化');
    }
  });
  it('does not offer a pin or claim a comparison before the next live scan', () => {
    const html = render({ before: null, notice: '已存本机，换网复测时自动对比' });
    expect(html).toContain('已存本机');
    expect(html).not.toContain('固定本次');
    expect(html).not.toContain('<table');
  });
  it('keeps the unchanged case to one disclosure with an explicit missing count', () => {
    const html = render({ current: { ...before, id: current.id, timestamp: current.timestamp } });
    expect(html).toContain('8 项未变 · 1 项不可比');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('<table');
  });
});
