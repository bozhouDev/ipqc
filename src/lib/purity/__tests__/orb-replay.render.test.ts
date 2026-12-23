import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isGaugeResultReady, ScoreGauge, type ScoreGaugeProps } from '@/components/purity/ScoreGauge';
import { orbAppearance, orbPose, type OrbFrame } from '../xiaomi-orb';

function render(props: Partial<ScoreGaugeProps>) {
  return renderToStaticMarkup(createElement(ScoreGauge, {
    value: null,
    tierIndex: null,
    runKey: 'preview',
    tierName: '证据不足',
    loading: false,
    scanComplete: true,
    ...props,
  }));
}

describe('评分球点击反馈', () => {
  it('正在打分、暂时没有结果和无检测记录时不提供点击操作', () => {
    expect(render({ loading: true, tierName: '检测中' })).not.toContain('<button');
    expect(render({ scanComplete: false })).not.toContain('<button');
    expect(render({ runKey: null })).not.toContain('<button');
    expect(render({ value: 85, tierIndex: 4, scanComplete: false })).not.toContain('<button');
  });

  it.each([94, 0])('纯净度 %i 分落定即可点，DNS 和分流核验无需结束', (value) => {
    expect(isGaugeResultReady({ value, settled: false, scanComplete: false })).toBe(false);
    expect(isGaugeResultReady({ value, settled: true, scanComplete: false })).toBe(true);
    expect(isGaugeResultReady({ value, settled: true, scanComplete: true })).toBe(true);
    // 后台复核改变分数时，等新一轮滚分结束再接受点按。
    expect(isGaugeResultReady({ value, settled: false, scanComplete: true })).toBe(false);
  });

  it('出分动画结束前保留读屏分数，0 分不等于无分', () => {
    const html = render({ value: 0, tierIndex: 0, tierName: '极高' });
    expect(html).toContain('纯净度 0 分，极高');
    expect(html).not.toContain('<button');
  });

  it('已完成但证据不足的球可以重播，按钮不提交表单且给出本地化说明', () => {
    const html = render({});
    expect(html).toContain('<button type="button"');
    expect(html).toContain('纯净度：证据不足，点击重播水波');
    expect(html).not.toContain('role="img"');
    const en = render({ subject: 'IP Purity', locale: 'en', tierName: 'Insufficient evidence' });
    expect(en).toContain('IP Purity: Insufficient evidence. Replay ripple');
  });

  it('额外波动增强水光但不改变光环的颜色和姿态', () => {
    const frame: OrbFrame = {
      mode: 'settled', t: 3, scanTime: 1, revealProgress: 1, pulseBoost: 0,
      accent: [16, 185, 129], dark: true,
    };
    const tap = { ...frame, pulseBoost: 1 };
    expect(orbAppearance(tap).wave).toBeGreaterThan(orbAppearance(frame).wave);
    expect(orbAppearance(tap).color).toEqual(orbAppearance(frame).color);
    expect(orbPose(tap)).toEqual(orbPose(frame));
  });
});
