import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AiRiskHeroCard, type AiRiskHeroCardProps } from '@/components/inspector/AiRiskHeroCard';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import { makeAssessment } from './fixtures';

function render(overrides: Partial<AiRiskHeroCardProps>) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AiRiskHeroCard, {
    platform: 'chatgpt',
    platformName: 'ChatGPT',
    runKey: 'scan-1',
    assessment: makeAssessment({ platform: 'chatgpt' }),
    verdict: null,
    report: makeReport(),
    egress: null,
    hasRealIpReport: true,
    isLookup: false,
    isScanning: false,
    isErrorNoReport: false,
    maskIp: true,
    onToggleMaskIp: noop,
    onInspectScore: noop,
    onRetest: noop,
    ...overrides,
  }));
}

describe('AI 评分卡共用检测光球', () => {
  it('自查未结束时保持扫描，不提前显示已有评估分或 IP 纯净度分', () => {
    const html = render({ isScanning: true });
    expect(html).toContain('qc-gauge is-idle is-scanning');
    expect(html).toContain('ChatGPT 综合环境分：检测中');
    expect(html).not.toContain('综合环境分 78 分');
  });

  it('出分采用平台环境分并保留五档标尺', () => {
    const html = render({
      platform: 'gemini',
      platformName: 'Gemini',
      assessment: makeAssessment({ platform: 'gemini' }),
    });
    expect(html.match(/class="qc-gauge-canvas"/g)).toHaveLength(2);
    expect(html).toContain('Gemini 综合环境分 78 分，基本稳妥');
    expect(html).toContain('5 档 AI 环境风控标尺');
    expect(html).toContain('data-replay-block=""');
  });

  it('出口未识别时保持空分，不会显示 0 分或继续扫描', () => {
    const html = render({ report: null, hasRealIpReport: false, isErrorNoReport: true });
    expect(html).toContain('ChatGPT 综合环境分：未评估');
    expect(html).not.toContain('is-scanning');
    expect(html).toContain('重新识别');
  });
});
