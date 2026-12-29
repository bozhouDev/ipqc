/**
 * 首页身份页静态渲染测试：本地自查跑不出来的状态（跨界泄露、打码、服务端骨架）用样本直接渲染核对
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirstSaveHint, isFirstSaveHintValid, PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import { observeHistorySave } from '@/lib/analytics/history-observation';
import { snapshot } from '@/lib/tools/comparison';
import type { HistoryRound, LocalHistory } from '@/lib/tools/history-review';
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
      displayIpText: '203.0.***.16',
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

describe('first save status bar hint', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupFirstHome(opts?: {
    pathname?: string;
    hash?: string;
    search?: string;
    visibilityState?: DocumentVisibilityState;
    insufficientEvidence?: boolean;
    receipt?: FullScanState['localRecord'];
  }) {
    vi.stubGlobal('window', {
      location: {
        pathname: opts?.pathname ?? '/',
        hash: opts?.hash ?? '',
        search: opts?.search ?? '',
      },
    });
    vi.stubGlobal('document', {
      visibilityState: opts?.visibilityState ?? 'visible',
    });
    const report = makeReport(
      opts?.insufficientEvidence
        ? {
            score: {
              ...makeReport().score,
              value: null,
              grade: 'insufficient',
              label: '证据不足',
              insufficientEvidence: true,
            },
          }
        : undefined,
    );
    const completedAt = '2026-12-30T01:00:00.000Z';
    const localRecord = opts?.receipt ?? ({ status: 'saved', id: 'entry-1', first: true } as const);
    const state: FullScanState = {
      ...makeSplitState(report),
      completedAt,
      localRecord,
    };
    observeHistorySave(state);
    const entry = {
      ...snapshot(state, 'home')!,
      id: 'entry-1',
      timestamp: completedAt,
    };
    const data: LocalHistory = {
      status: 'enabled',
      entries: [entry],
      baseline: { kind: 'none', entry: null },
      damagedPin: false,
    };
    const round: HistoryRound = { kind: 'saved', id: 'entry-1', timestamp: completedAt };
    return { state, entry, data, round };
  }

  it('renders the static hint in the status bar when the first home scan is saved and matches readback', () => {
    const { state, data, round } = setupFirstHome();
    expect(
      isFirstSaveHintValid({
        mounted: true,
        isLookup: false,
        restoredFromCache: false,
        state,
        data,
        round,
      }),
    ).toBe(true);
    const html = renderToStaticMarkup(
      React.createElement(FirstSaveHint, {
        state,
        mounted: true,
        isLookup: false,
        restoredFromCache: false,
        historyOverride: { data, round },
      }),
    );
    expect(html).toContain('class="qc-first-save-hint"');
    expect(html).toContain('结果已存到此浏览器，换网再测可对比。');
    expect(html).toContain('data-nosnippet="true"');
    expect(html).toContain('data-replay-block=""');
  });

  it('stays hidden for non-first saves, baselines, paused/unavailable storage, cache, lookup, invite, hidden tabs, or insufficient evidence', () => {
    const base = setupFirstHome();
    const cases: Array<() => string> = [
      // 第二次完检（entries.length === 2）
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: {
              data: {
                ...base.data,
                entries: [base.entry, { ...base.entry, id: 'entry-0', timestamp: '2026-12-29T01:00:00.000Z' }],
              },
              round: base.round,
            },
          }),
        ),
      // 已有手动或自动固定基线
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: {
              data: { ...base.data, baseline: { kind: 'manual', entry: base.entry } },
              round: base.round,
            },
          }),
        ),
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: {
              data: { ...base.data, baseline: { kind: 'auto', entry: base.entry } },
              round: base.round,
            },
          }),
        ),
      // 暂停自动留档 / 存储不可用
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: { data: { ...base.data, status: 'paused' }, round: base.round },
          }),
        ),
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: { data: { ...base.data, status: 'unavailable' }, round: base.round },
          }),
        ),
      // 缓存恢复 / 指定 IP 查询
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: true,
            historyOverride: { data: base.data, round: base.round },
          }),
        ),
      () =>
        renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: base.state,
            mounted: true,
            isLookup: true,
            restoredFromCache: false,
            historyOverride: { data: base.data, round: base.round },
          }),
        ),
      // 受邀自检 / 后台标签 / 证据不足
      () => {
        const invite = setupFirstHome({ hash: '#self-check' });
        return renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: invite.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: { data: invite.data, round: invite.round },
          }),
        );
      },
      () => {
        const hidden = setupFirstHome({ visibilityState: 'hidden' });
        return renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: hidden.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: { data: hidden.data, round: hidden.round },
          }),
        );
      },
      () => {
        const weak = setupFirstHome({ insufficientEvidence: true });
        return renderToStaticMarkup(
          React.createElement(FirstSaveHint, {
            state: weak.state,
            mounted: true,
            isLookup: false,
            restoredFromCache: false,
            historyOverride: { data: weak.data, round: weak.round },
          }),
        );
      },
    ];

    for (const runCase of cases) {
      expect(runCase()).toBe('');
    }
  });
});
