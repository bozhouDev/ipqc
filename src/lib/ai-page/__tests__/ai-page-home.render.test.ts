/**
 * Claude 专页身份页静态渲染测试：服务端骨架、评估中、出结果、出错、打码几种状态用样本直接渲染核对
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AiPageHome, type AiPageHomeProps } from '@/components/ai-page/AiPageHome';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { EGRESS, makeAssessment, makeVerdict } from './fixtures';
import type { FullScanState } from '@/types/ipqc';

/** 已挂载、检测完成的 Claude 自查状态 */
function doneState(): FullScanState {
  const report = makeReport();
  const s = makeSplitState(report);
  return { ...s, egress: { ...s.egress!, data: EGRESS }, startedAt: '2026-12-11T13:49:00Z', completedAt: '2026-12-11T13:50:00Z' };
}

function render(overrides: Partial<AiPageHomeProps> = {}): string {
  const noop = () => {};
  const props: AiPageHomeProps = {
    platform: 'claude',
    platformName: 'Claude',
    state: doneState(),
    mounted: true,
    isScanning: false,
    isErrorNoReport: false,
    assessment: makeAssessment(),
    verdict: makeVerdict(),
    report: makeReport(),
    maskIp: false,
    statusLine: { text: '检测完成', tone: 'ok' },
    onToggleMask: noop,
    onRetest: noop,
    statusSlot: React.createElement('section', { id: 'status-slot' }, '官方状态'),
    envSlot: React.createElement('section', { id: 'env-slot' }, '环境体检'),
    exportSlot: React.createElement('div', { id: 'export-slot' }, '分享结果'),
    advancedSlot: React.createElement('div', { id: 'advanced-slot' }, '进阶工具'),
    advancedOpen: false,
    onToggleAdvanced: noop,
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(AiPageHome, props));
}

describe('Claude 专页身份页渲染', () => {
  it('服务端渲染（挂载前）只有骨架和固定标签，不出现地址和分数', () => {
    const html = render({ mounted: false, statusLine: undefined });
    for (const label of ['地区支持', '接口连通', '网络类型', 'IP 纯净度', '线路一致', '本机泄露']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('data-seo-protect="ai-platform-workbench"');
    expect(html).toContain('检测中');
    expect(html).toContain('本页只测本机出口');
    expect(html).not.toContain('203.0.113.16');
    expect(html).not.toContain('78 分扣在哪');
  });

  it('有 IP 报告但评估还没出：仪表写"评估中"，不借用纯净度分', () => {
    const html = render({ assessment: null, isScanning: true });
    expect(html).toContain('评估中');
    expect(html).toContain('等全部探测完成后打分');
    expect(html).toContain('203.0.113.16');
    expect(html).not.toContain('分扣在哪（');
    expect(html).not.toContain('qc-verdict');
  });

  it('出结果：结论、事实、出口线路、扣分表、算式、域名实测、免责说明都在', () => {
    const html = render();
    expect(html).toContain('美国机房出口（公共 VPS 段），地区支持，4 个域名都已连通；主要扣分来自网络类型。');
    expect(html).toContain('4 / 4 个域名可达');
    expect(html).toContain('href="/"');
    expect(html).toContain('出口线路');
    expect(html).toContain('198.51.100.240');
    expect(html).toContain('线路一致');
    expect(html).toContain('78 分扣在哪（4 项，1 项值得处理）');
    expect(html).toContain('100 − 21 = 79，高频公共 VPS 机房段，上限 ≤ 78 → 78');
    expect(html).toContain('4 个域名实测');
    expect(html).toContain('api.anthropic.com');
    expect(html).toContain('不构成不封号保证');
    for (const id of ['status-slot', 'env-slot', 'export-slot']) expect(html).toContain(`id="${id}"`);
    expect(html).not.toMatch(/能用/);
  });

  it('进阶工具只在展开时挂载', () => {
    expect(render()).not.toContain('id="advanced-slot"');
    expect(render({ advancedOpen: true })).toContain('id="advanced-slot"');
  });

  it('出错：提示检查网络，给重新识别和去首页两个出口', () => {
    const html = render({ report: null, assessment: null, verdict: null, isErrorNoReport: true });
    expect(html).toContain('暂未能识别公网出口');
    expect(html).toContain('重新识别');
    expect(html).toContain('去首页查指定 IP');
  });

  it('打码：页面上不出现完整地址', () => {
    const html = render({ maskIp: true });
    expect(html).not.toContain('203.0.113.16');
    expect(html).not.toContain('198.51.100.240');
    expect(html).toContain('已打码');
  });

  it('伪双 ISP 读数用原生锚点链到常见问题（浏览器触发 hashchange 才能自动展开那一条）', () => {
    const report = makeReport({
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '运营商子段外租托管（伪双 ISP）',
        asnOrg: 'Example Broadband',
        registrantOrg: 'Example Hosting',
        evidence: 'RDAP 直接登记机构命中托管名单',
      },
    });
    const html = render({ report });
    expect(html).toContain('<a href="#faq-dual-isp"');
    expect(html).toContain('外租托管 · 伪双 ISP ↓');
    // 普通读数不带链接
    expect(render()).not.toContain('#faq-dual-isp');
  });
});
