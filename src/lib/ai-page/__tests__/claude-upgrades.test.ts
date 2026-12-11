/**
 * /claude 精改全模块单测：
 * - peekLatestPlatformExit（写入前只读不改存储）
 * - buildExitDrift（无历史 / 相同 / 换国家 / 换类型 / 只换 IP / 柔和提示 warn & fail / 不含 IP）
 * - buildTerminalExitRow & AiPageView 终端列 5 种态
 * - buildTriage 3 症状 × 扫描中/已完成/出错 × 官方状态
 * - buildClaudeCodeDiagnosePrompt 只读脱敏命令
 * - 4 个新埋点事件 payload 合法性（≤12 键、无 IP、无拦截键）
 * - FaqAccordion 分组 sources 与 rel="nofollow"
 * - /guides/claude-stability-layers 合规与零「检测」标题守卫
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/claude',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import ClaudeStabilityLayersGuidePage, {
  metadata as stabilityGuideMetadata,
} from '@/app/guides/claude-stability-layers/page';
import { AiPageHome, type AiPageHomeProps } from '@/components/ai-page/AiPageHome';
import { deriveClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { UiProvider } from '@/components/layout/ToastProvider';
import { buildClaudeCodeDiagnosePrompt } from '@/components/ui/CliLinkageWidget';
import { FaqAccordion } from '@/components/ui/FaqAccordion';
import { bucketScanTotalMs } from '@/lib/analytics/client';
import { cleanData, containsIpLiteral } from '@/lib/analytics/payload';
import {
  peekLatestPlatformExit,
  recordPlatformExit,
  type StorageLike,
} from '@/lib/probes/platform-history';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import type {
  AiEnvCheckItem,
  ClaudeServiceStatusPayload,
  FullScanState,
  PlatformPrevExit,
} from '@/types/ipqc';
import { buildTriage } from '../triage';
import {
  buildAiPageView,
  buildExitDrift,
  buildTerminalExitRow,
  type AiPageInput,
} from '../view-model';
import { EGRESS, makeAssessment, makeVerdict } from './fixtures';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function baseViewInput(overrides: Partial<AiPageInput> = {}): AiPageInput {
  return {
    platformName: 'Claude',
    assessment: makeAssessment(),
    verdict: makeVerdict(),
    report: makeReport(),
    egress: EGRESS,
    webrtc: null,
    maskIp: false,
    completedAt: '2026-12-11T13:50:00Z',
    includeTerminal: true,
    cliLinkage: null,
    ...overrides,
  };
}

describe('peekLatestPlatformExit（写入前只读）', () => {
  it('空存储返回 null；写入后返回最新记录且不修改原 lastSeenAt', () => {
    const storage = createMemoryStorage();
    expect(peekLatestPlatformExit('claude', storage)).toBeNull();

    const t1 = 1_700_000_000_000;
    recordPlatformExit(
      'claude',
      { ip: '203.0.113.16', countryCode: 'JP', countryName: '日本', ipType: 'residential', asn: 2516 },
      t1,
      storage,
    );

    const beforeSecondWrite = peekLatestPlatformExit('claude', storage);
    expect(beforeSecondWrite?.ip).toBe('203.0.113.16');
    expect(beforeSecondWrite?.lastSeenAt).toBe(t1);

    // 同 IP 再次写入会改写 lastSeenAt，但提前 peek 的快照仍保留 t1
    const t2 = t1 + 3 * 3_600_000;
    recordPlatformExit(
      'claude',
      { ip: '203.0.113.16', countryCode: 'JP', countryName: '日本', ipType: 'residential', asn: 2516 },
      t2,
      storage,
    );
    expect(beforeSecondWrite?.lastSeenAt).toBe(t1);
    expect(peekLatestPlatformExit('claude', storage)?.lastSeenAt).toBe(t2);
  });
});

describe('buildExitDrift（与上次对比徽章 4 态 + 只换 IP）', () => {
  const now = 1_700_010_800_000; // +3h
  const prev: PlatformPrevExit = {
    ip: '203.0.113.16',
    countryCode: 'JP',
    countryName: '日本',
    ipType: 'datacenter',
    asn: 25820,
    seenAt: now - 3 * 3_600_000,
  };
  const passStability: AiEnvCheckItem = {
    key: 'ip_stability',
    title: '7 日 IP 稳定',
    status: 'pass',
    currentValue: '稳定',
    recommendedValue: '',
    detail: '',
  };
  const warnStability: AiEnvCheckItem = { ...passStability, status: 'warn' };
  const failStability: AiEnvCheckItem = { ...passStability, status: 'fail' };

  it('无上次记录返回 null', () => {
    expect(
      buildExitDrift(null, { ip: '203.0.113.16', countryCode: 'JP', ipType: 'datacenter' }, passStability, 1, now),
    ).toBeNull();
  });

  it('同 IP 给出静态安心态且不可点', () => {
    const drift = buildExitDrift(
      prev,
      { ip: '203.0.113.16', countryCode: 'JP', ipType: 'datacenter' },
      passStability,
      1,
      now,
    );
    expect(drift).toMatchObject({
      kind: 'same',
      soft: false,
      interactive: false,
      agoBucket: '1-24h',
    });
    expect(drift?.text).toBe('与 3 小时前相同');
    expect(containsIpLiteral(JSON.stringify(drift))).toBe(false);
  });

  it('国家变更：显示 JP → US ↓ 且可点', () => {
    const drift = buildExitDrift(
      prev,
      { ip: '198.51.100.8', countryCode: 'US', ipType: 'residential' },
      passStability,
      2,
      now,
    );
    expect(drift).toMatchObject({ kind: 'country', soft: false, interactive: true });
    expect(drift?.text).toBe('较 3 小时前 JP → US ↓');
    expect(drift?.title).toContain('日本 · 机房');
    expect(drift?.title).toContain('美国 · 家宽');
    expect(containsIpLiteral(JSON.stringify(drift))).toBe(false);
  });

  it('仅类型变更：显示 机房 → 家宽 ↓', () => {
    const drift = buildExitDrift(
      prev,
      { ip: '203.0.113.99', countryCode: 'JP', ipType: 'residential' },
      passStability,
      2,
      now,
    );
    expect(drift).toMatchObject({ kind: 'type', soft: false, interactive: true });
    expect(drift?.text).toBe('较 3 小时前 机房 → 家宽 ↓');
  });

  it('仅换了 IP（同国家同类型）：显示 换了 IP · 同地区 ↓', () => {
    const drift = buildExitDrift(
      prev,
      { ip: '203.0.113.99', countryCode: 'JP', ipType: 'datacenter' },
      passStability,
      2,
      now,
    );
    expect(drift).toMatchObject({ kind: 'ip_only', soft: false, interactive: true });
    expect(drift?.text).toBe('较 3 小时前 换了 IP · 同地区 ↓');
  });

  it('ip_stability 为 warn 或 fail 时均启用柔和提示态且可点', () => {
    const w = buildExitDrift(
      prev,
      { ip: '198.51.100.8', countryCode: 'US', ipType: 'datacenter' },
      warnStability,
      3,
      now,
    );
    expect(w).toMatchObject({ kind: 'country', soft: true, interactive: true });
    expect(w?.text).toBe('7 日 3 个出口 · 较3 小时前 JP → US ↓');

    const f = buildExitDrift(
      prev,
      { ip: '203.0.113.16', countryCode: 'JP', ipType: 'datacenter' },
      failStability,
      4,
      now,
    );
    expect(f).toMatchObject({ kind: 'same', soft: true, interactive: true });
    expect(f?.text).toBe('7 日 4 个出口 · 本次与3 小时前相同 ↓');
  });
});

describe('终端出口列 5 种态与排序', () => {
  it('覆盖 unchecked / exact / dual_stack / different / unknown 五种态与打码', () => {
    expect(buildTerminalExitRow(null, false)).toMatchObject({
      key: 'terminal',
      tone: 'pending',
      terminal: { state: 'unchecked' },
    });

    expect(
      buildTerminalExitRow(
        { status: 'matched', browserIp: '203.0.113.16', cliIp: '203.0.113.16', egressRelation: 'exact', checkedAt: 1 },
        false,
      ),
    ).toMatchObject({ display: '203.0.113.16', note: '与本站出口一致', tone: 'ok', terminal: { state: 'exact' } });

    expect(
      buildTerminalExitRow(
        { status: 'mismatch', browserIp: '203.0.113.16', cliIp: '2606:4700::1', egressRelation: 'dual_stack_same_asn', checkedAt: 1 },
        false,
      ),
    ).toMatchObject({ note: '同网络 · v4/v6 不同', tone: 'normal', terminal: { state: 'dual_stack' } });

    const diffMasked = buildTerminalExitRow(
      { status: 'mismatch', browserIp: '203.0.113.16', cliIp: '198.51.100.77', egressRelation: 'different', checkedAt: 1 },
      true,
    );
    expect(diffMasked).toMatchObject({ note: '与本站出口不同', tone: 'warn', terminal: { state: 'different' } });
    expect(diffMasked.display).not.toContain('198.51.100.77');

    expect(
      buildTerminalExitRow(
        { status: 'idle', browserIp: null, cliIp: null, egressRelation: 'unknown', checkedAt: 1 },
        false,
      ),
    ).toMatchObject({ display: '已回传', note: '信息不全，未判定', tone: 'muted', terminal: { state: 'unknown' } });
  });

  it('终端列永远排在出口线路最后（含泄露跨界行时）', () => {
    const a = makeAssessment({ score: 50 });
    a.factors.push({
      id: 'webrtc_global_leak',
      category: 'leak',
      label: 'WebRTC 跨界',
      impact: -22,
      hardCap: 44,
      severity: 'high',
      detail: '',
    });
    const v = buildAiPageView(
      baseViewInput({
        assessment: a,
        webrtc: {
          status: 'critical',
          leakedIps: ['198.51.100.240'],
          globalStunIps: ['198.51.100.240'],
          chinaStunIps: [],
          hasDomesticLeak: false,
          hasMdnsOnly: false,
          candidates: [],
          conclusion: '',
          evidence: '',
          latencyMs: 1,
        },
      }),
    );
    expect(v.exits.map((e) => e.key)).toEqual(['domestic', 'site', 'platform', 'webrtc', 'terminal']);
  });
});

describe('buildTriage（3 症状 × 3 扫描态 × 官方状态）', () => {
  const okStatusPayload: ClaudeServiceStatusPayload = {
    ok: true,
    sourceUrl: 'https://status.claude.com',
    fetchedAt: '2026-12-11T12:00:00Z',
    officialUpdatedAt: '2026-12-11T11:55:00Z',
    indicator: 'none',
    description: 'All Systems Operational',
    components: [
      { id: '1', name: 'claude.ai', status: 'operational', statusLabel: '正常', knownStatus: true, updatedAt: null, group: false },
      { id: '2', name: 'Claude API (api.anthropic.com)', status: 'partial_outage', statusLabel: '部分故障', knownStatus: true, updatedAt: null, group: false },
      { id: '3', name: 'Claude Code', status: 'operational', statusLabel: '正常', knownStatus: true, updatedAt: null, group: false },
    ],
    incidents: [],
    maintenances: [],
    cached: false,
  };

  const statusView = deriveClaudeStatusView(okStatusPayload, false);

  it('扫描中 / 出错 / 已完成下三症状均给出准确结论且无违规词', () => {
    const report = makeReport();
    const verdict = makeVerdict();
    const assessment = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: report,
      verdict,
      egress: EGRESS,
    });
    const view = buildAiPageView(baseViewInput({ assessment, report, verdict, maskIp: true }));

    for (const symptom of ['403', 'captcha', 'cli'] as const) {
      const scanning = buildTriage({
        symptom,
        phase: 'loading',
        isScanning: true,
        view,
        assessment: null,
        verdict: null,
        statusView: null,
        statusLoading: true,
        maskIp: true,
      });
      expect(scanning.scanState).toBe('scanning');
      expect(scanning.officialState).toBe('loading');
      expect(scanning.signals).toHaveLength(0);

      const err = buildTriage({
        symptom,
        phase: 'error',
        isScanning: false,
        view,
        assessment: null,
        verdict: null,
        statusView: deriveClaudeStatusView(null, false),
        statusLoading: false,
        maskIp: true,
      });
      expect(err.scanState).toBe('error');
      expect(err.officialState).toBe('unavailable');
      expect(err.officialLink?.href).toBe('https://status.claude.com');

      const done = buildTriage({
        symptom,
        phase: 'ready',
        isScanning: false,
        view,
        assessment,
        verdict,
        statusView,
        statusLoading: false,
        maskIp: true,
      });
      expect(done.scanState).toBe('complete');
      expect(done.signals.length).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(done)).not.toMatch(/能用|保证不封|保活/);
      expect(JSON.stringify(done)).not.toContain('203.0.113.16');
    }

    // 403 命中 Claude API 部分故障；captcha 只看 claude.ai 正常
    const t403 = buildTriage({
      symptom: '403',
      phase: 'ready',
      isScanning: false,
      view,
      assessment,
      verdict,
      statusView,
      statusLoading: false,
      maskIp: false,
    });
    expect(t403.officialState).toBe('outage');
    expect(t403.officialText).toContain('Claude API');

    const tCaptcha = buildTriage({
      symptom: 'captcha',
      phase: 'ready',
      isScanning: false,
      view,
      assessment,
      verdict,
      statusView,
      statusLoading: false,
      maskIp: false,
    });
    expect(tCaptcha.officialState).toBe('ok');
    expect(tCaptcha.officialText).toContain('claude.ai 正常');
  });
});

describe('Claude Code 只读提示词、埋点载荷与页面渲染', () => {
  it('buildClaudeCodeDiagnosePrompt 严守只读且只列变量名不打印值', () => {
    const prompt = buildClaudeCodeDiagnosePrompt('curl -s "https://ipqc.cc/cli?t=abc12345"');
    expect(prompt).toContain('不要修改任何文件');
    expect(prompt).toContain('printenv | cut -d= -f1');
    expect(prompt).toContain('不显示变量值');
    expect(prompt).not.toMatch(/能用/);
  });

  it('4 个新埋点事件载荷均通过 cleanData（≤12 键、无 IP、无拦截键）', () => {
    expect(bucketScanTotalMs(2400)).toBe('<3s');
    expect(bucketScanTotalMs(4200)).toBe('3-5s');
    expect(bucketScanTotalMs(6500)).toBe('5-8s');
    expect(bucketScanTotalMs(9800)).toBe('8-12s');
    expect(bucketScanTotalMs(14000)).toBe('12s+');

    const payloads = [
      {
        page: 'claude',
        probe_set: 'all_ai',
        total_bucket: bucketScanTotalMs(4100),
        report_bucket: '500ms-1s',
        last_unit: 'dns',
        outcome: 'full',
      },
      {
        page: 'claude',
        source: 'exit_column',
        term_state: 'unchecked',
        viewport: 'desktop',
      },
      {
        page: 'claude',
        symptom: '403',
        source: 'chip',
        scan_state: 'complete',
        official: 'ok',
        signal_warn: 2,
      },
      {
        page: 'claude',
        kind: 'country',
        soft: false,
        ago_bucket: '1-24h',
        action: 'click',
      },
    ];

    for (const p of payloads) {
      const cleaned = cleanData(p);
      expect(cleaned).toEqual(p);
      expect(Object.keys(cleaned ?? {}).length).toBeLessThanOrEqual(12);
    }
  });

  it('FaqAccordion 支持按 basis/further 分组与 rel="nofollow"', () => {
    const html = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        defaultOpenId: 'faq-basis',
        items: [
          {
            id: 'faq-basis',
            q: '依据来自哪里？',
            a: '全部来自公开数据。',
            sources: [
              { label: '官方名单', url: 'https://www.anthropic.com/legal/supported-regions', group: 'basis' },
              { label: '第三方参考', url: 'https://claudeasy.com/', rel: 'nofollow', group: 'further' },
            ],
            updatedAt: '2026-12',
          },
        ],
      }),
    );
    expect(html).toContain('检测依据：');
    expect(html).toContain('延伸阅读（第三方，与本站结论无关）：');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('AiPageHome 渲染漂移徽章、终端出口列、分诊条，并在 error 态隐藏导出区', () => {
    const report = makeReport();
    const state: FullScanState = {
      ...makeSplitState(report),
      egress: { ...makeSplitState(report).egress!, data: EGRESS },
      startedAt: '2026-12-11T13:49:00Z',
      completedAt: '2026-12-11T13:50:00Z',
    };
    const drift = buildExitDrift(
      {
        ip: '203.0.113.16',
        countryCode: 'US',
        countryName: '美国',
        ipType: 'datacenter',
        asn: 25820,
        seenAt: Date.now() - 2 * 3_600_000,
      },
      { ip: '203.0.113.16', countryCode: 'US', ipType: 'datacenter' },
      undefined,
      1,
    );
    const props: AiPageHomeProps = {
      platform: 'claude',
      platformName: 'Claude',
      state,
      mounted: true,
      isScanning: false,
      isErrorNoReport: false,
      assessment: makeAssessment(),
      verdict: makeVerdict(),
      report,
      maskIp: false,
      statusLine: { text: '检测完成', tone: 'ok' },
      onToggleMask: () => {},
      onRetest: () => {},
      envSlot: React.createElement('section', { id: 'env-slot' }, '环境体检'),
      exportSlot: React.createElement('div', { id: 'export-slot' }, '分享结果'),
      advancedSlot: React.createElement('div', { id: 'advanced-slot' }, '进阶工具'),
      advancedOpen: false,
      onToggleAdvanced: () => {},
      drift,
      onOpenTerminal: () => {},
    };
    const okHtml = renderToStaticMarkup(React.createElement(AiPageHome, props));
    expect(okHtml).toContain('qc-drift');
    expect(okHtml).toContain('id="terminal"');
    expect(okHtml).toContain('id="qc-exit-terminal"');
    expect(okHtml).toContain('电脑端可核对');
    expect(okHtml).toContain('遇到问题了？');
    expect(okHtml).toContain('id="triage-403"');
    expect(okHtml).toContain('/guides/claude-stability-layers#layers');
    expect(okHtml).not.toMatch(/能用/);

    const errHtml = renderToStaticMarkup(
      React.createElement(AiPageHome, {
        ...props,
        report: null,
        assessment: null,
        verdict: null,
        isErrorNoReport: true,
      }),
    );
    expect(errHtml).not.toContain('id="export-slot"');
  });

  it('/guides/claude-stability-layers 渲染正常且严守零「检测」标题与中立合规红线', () => {
    const titleStr = typeof stabilityGuideMetadata.title === 'string' ? stabilityGuideMetadata.title : '';
    const descStr = stabilityGuideMetadata.description ?? '';
    expect(titleStr).not.toContain('检测');
    expect(descStr).not.toContain('检测');
    expect(stabilityGuideMetadata.alternates?.canonical).toBe('/guides/claude-stability-layers');

    const guideSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'guides', 'claude-stability-layers', 'page.tsx'),
      'utf8',
    );
    expect(guideSrc).not.toContain('/?ip=');
    expect(guideSrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(guideSrc).not.toMatch(/ippure|ipok|net\.coffee|ipfinal|scamalytics|ipinfo|ipdata|ping0/i);
    expect(guideSrc).not.toMatch(/clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|mihomo/i);
    expect(guideSrc).not.toMatch(/绕过|伪装|保活|保证不封|能用/);

    const html = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(ClaudeStabilityLayersGuidePage)),
    );
    expect(html).toContain('id="layers"');
    expect(html).toContain('id="symptoms"');
    expect(html).toContain('id="symptom-403"');
    expect(html).toContain('id="symptom-429"');
    expect(html).toContain('id="evidence"');
    expect(html).toContain('id="boundary"');
    expect(html).toContain('反向分诊');
    expect(html).toContain('/claude#terminal');
  });
});
