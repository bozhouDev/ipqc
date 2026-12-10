/**
 * 首页身份页静态渲染测试：本地自查跑不出来的状态（跨界泄露、打码、服务端骨架）用样本直接渲染核对
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import type { FullScanState, IpReport, ProbeResult, WebRtcReport } from '@/types/ipqc';
import { makeReport, makeSplitState, probe } from './fixtures';

/** 渲染首页块：默认是已挂载、检测完成的自查状态 */
function render(state: FullScanState, report: IpReport | null, overrides: Partial<PurityHomeProps> = {}): string {
  const noop = () => {};
  const props: PurityHomeProps = {
    state,
    report,
    mounted: true,
    isLookup: state.mode === 'lookup',
    isScanning: state.phase !== 'complete' && state.phase !== 'error',
    isStageError: state.phase === 'error' && !report,
    displayIpRaw: report?.ip ?? null,
    displayIpText: report?.ip ?? '—',
    geoSummary: '美国 · 洛杉矶',
    maskIp: false,
    copiedIp: false,
    status: { text: '检测完成', tone: 'ok' },
    onCopyIp: noop,
    onToggleMask: noop,
    onRetest: noop,
    onBackToSelf: noop,
    onLookupIp: noop,
    onOpenSearch: noop,
    searchSlot: null,
    aiLinksSlot: React.createElement('nav', { id: 'dedicated-ai-links' }, '专项检测'),
    exportSlot: null,
    detailsSlot: null,
    detailsOpen: false,
    onToggleDetails: noop,
    onWhy: noop,
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(PurityHome, props));
}

describe('purity home rendering', () => {
  it('server render (before mount) shows the skeleton with all six fact labels and no data', () => {
    const report = makeReport();
    const html = render(makeSplitState(report), report, { mounted: false });
    for (const label of ['网络类型', '原生 / 广播', '黑名单', '多库定位', '代理 / VPN / Tor 标记', '同网段邻居']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('检测中');
    expect(html).not.toContain('203.0.113.16');
    expect(html).toContain('id="dedicated-ai-links"');
  });

  it('split routing: verdict, both exits, calm environment and the bill', () => {
    const report = makeReport();
    const html = render(makeSplitState(report), report);
    expect(html).toContain('美国机房 IP（IT7 Networks 公共 VPS 段）');
    expect(html).toContain('国内网站');
    expect(html).toContain('198.51.100.240');
    expect(html).toContain('符合分流');
    expect(html).toContain('72 分是怎么来的');
    expect(html).toContain('本机未见跨界泄露');
    expect(html).not.toContain('处跨界泄露');
    expect(html).not.toContain('is-bad');
  });

  it('cross-border leak: the WebRTC cell turns red and the summary says so', () => {
    const report = makeReport();
    const base = makeSplitState(report);
    const leakRtc: WebRtcReport = {
      ...(base.webrtc as ProbeResult<WebRtcReport>).data!,
      globalStunIps: ['198.51.100.240'],
    };
    const html = render({ ...base, webrtc: probe(leakRtc, 'notice') }, report);
    expect(html).toContain('国外 STUN 看到 198.51.100.240');
    expect(html).toContain('qc-cell is-bad');
    expect(html).toContain('处跨界泄露');
  });

  it('masked page never prints a full address anywhere in the block', () => {
    const report = makeReport();
    const html = render(makeSplitState(report), report, {
      maskIp: true,
      displayIpText: '45.78.***.16',
    });
    expect(html).not.toContain('203.0.113.16');
    expect(html).not.toContain('198.51.100.240');
    expect(html).toContain('已打码');
  });

  it('lookup mode hides the exit strip and the local environment', () => {
    const report = makeReport();
    const html = render({ ...makeSplitState(report), mode: 'lookup' }, report);
    expect(html).not.toContain('aria-label="出口一览"');
    expect(html).not.toContain('aria-label="本机环境"');
    expect(html).toContain('回到检测我的 IP');
    expect(html).toContain('指定查询');
  });

  it('insufficient evidence shows no score and no verdict instead of a guess', () => {
    const report = makeReport({
      score: { ...makeReport().score, value: null, grade: 'insufficient', label: '证据不足', insufficientEvidence: true },
    });
    const html = render(makeSplitState(report), report);
    expect(html).toContain('证据不足');
    expect(html).toContain('独立信号源不足');
    expect(html).not.toContain('分是怎么来的');
  });
});
