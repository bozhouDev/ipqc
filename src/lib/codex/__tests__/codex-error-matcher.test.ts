import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/codex',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { AiPageHome, type AiPageHomeProps } from '@/components/ai-page/AiPageHome';
import { ClaudeAvailabilityPanel } from '@/components/ai-page/ClaudeAvailabilityPanel';
import { CodexToolWorkbench } from '@/components/ai-page/CodexToolWorkbench';
import { UiProvider } from '@/components/layout/ToastProvider';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { EGRESS, makeAssessment, makeVerdict } from '@/lib/ai-page/__tests__/fixtures';
import { buildAiPageView } from '@/lib/ai-page/view-model';
import {
  buildCodexLiveSignals,
  buildCodexTerminalCommands,
  CODEX_SUPPLEMENTAL_COMMANDS,
  CODEX_SYMPTOMS,
  maskCliSessionToken,
  matchCodexErrorText,
} from '@/lib/codex/error-matcher';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import type {
  AiEnvironmentAssessment,
  CliSession,
  FullScanState,
  PlatformVerdict,
} from '@/types/ipqc';

const FORBIDDEN_RE =
  /能用|保证不封|保活|必过|一定过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|ANTHROPIC_BASE_URL|转为通过|变为通过|显示通过|v1\.\d|ai-v\d|无广告/i;

function makeOpenAiVerdict(): PlatformVerdict {
  return makeVerdict({
    platform: 'chatgpt',
    name: 'ChatGPT',
    endpoints: [
      {
        id: 'chatgpt-web',
        role: '网页端',
        host: 'chatgpt.com',
        status: 'ok',
        reachable: true,
        latencyMs: 118,
        httpStatus: 200,
        country: 'US',
        colo: 'LAX',
        ip: '203.0.113.16',
        detail: '200 正常 · CF LAX · 203.0.113.16',
      },
      {
        id: 'chatgpt-api',
        role: 'API 接口',
        host: 'api.openai.com',
        status: 'ok',
        reachable: true,
        latencyMs: 142,
        httpStatus: 200,
        country: 'US',
        colo: null,
        ip: null,
        detail: 'HTTP 200 · 合规放行',
      },
      {
        id: 'chatgpt-platform',
        role: '开发者控制台',
        host: 'platform.openai.com',
        status: 'ok',
        reachable: true,
        latencyMs: 165,
        httpStatus: 200,
        country: 'US',
        colo: 'LAX',
        ip: '203.0.113.16',
        detail: '200 正常 · CF LAX',
      },
    ],
    reasons: ['api.openai.com/compliance/cookie_requirements 返回 HTTP 200，出口 203.0.113.16 位于支持地区'],
  });
}

function doneCodexState(): FullScanState {
  const report = makeReport();
  const s = makeSplitState(report);
  return {
    ...s,
    egress: { ...s.egress!, data: EGRESS },
    startedAt: '2026-12-28T09:00:00Z',
    completedAt: '2026-12-28T09:01:00Z',
  };
}

describe('Codex v2 error matcher, safe terminal commands, and instrument layout', () => {
  it('covers 5 distinct Codex CLI/App error categories with strict compliance and zero credential-leaking proxy commands', () => {
    expect(CODEX_SYMPTOMS.map((s) => s.id)).toEqual([
      'oauth_1455',
      'region_403',
      'web_ok_cli_fail',
      'rate_limit_429',
      'turnstile_reset',
    ]);

    const serialized = JSON.stringify(CODEX_SYMPTOMS);
    expect(serialized).not.toMatch(FORBIDDEN_RE);
    expect(serialized).toContain('localhost:1455');
    expect(serialized).toContain('NO_PROXY');
    expect(serialized).toContain('api.openai.com/compliance/cookie_requirements');
    expect(serialized).not.toContain('env | grep -i proxy');
    expect(serialized).toContain("printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'");

    // 3 supplemental read-only commands must use safe printenv variable-name-only form
    expect(CODEX_SUPPLEMENTAL_COMMANDS.map((c) => c.command)).toEqual([
      'curl -s https://ipqc.cc',
      'curl -sS https://api.openai.com/compliance/cookie_requirements',
      "printenv | cut -d= -f1 | grep -iE '^(https?|all|no)_proxy$'",
    ]);
    expect(JSON.stringify(CODEX_SUPPLEMENTAL_COMMANDS)).not.toContain('env | grep -i proxy');
  });

  it('builds silent -o /dev/null Codex prompt and masks ?t= session tokens when maskIp=true', () => {
    const masked = buildCodexTerminalCommands('https://ipqc.cc', 'ab12cd34', true);
    expect(masked.simpleCurl).toBe('curl -s "https://ipqc.cc/cli?t=ab12cd34"');
    expect(masked.simpleCurlPreview).toBe('curl -s "https://ipqc.cc/cli?t=****"');
    expect(masked.simpleCurlPreview).not.toContain('ab12cd34');

    expect(masked.codexPrompt).toContain('-o /dev/null');
    expect(masked.codexPrompt).toContain('https://ipqc.cc/cli?t=ab12cd34');
    expect(masked.codexPromptPreview).toContain('-o /dev/null');
    expect(masked.codexPromptPreview).toContain('https://ipqc.cc/cli?t=****');
    expect(masked.codexPromptPreview).not.toContain('ab12cd34');
    expect(masked.codexPrompt).not.toMatch(FORBIDDEN_RE);

    const unmasked = buildCodexTerminalCommands('https://ipqc.cc', 'ab12cd34', false);
    expect(unmasked.simpleCurlPreview).toBe(unmasked.simpleCurl);
    expect(unmasked.codexPromptPreview).toContain('?t=ab12cd34');
    expect(maskCliSessionToken('https://ipqc.cc/cli?t=xyz98765', true)).toBe(
      'https://ipqc.cc/cli?t=****',
    );
  });

  it('matches pasted developer error snippets purely locally', () => {
    expect(matchCodexErrorText('')).toEqual([]);
    expect(matchCodexErrorText('Error: connect ECONNREFUSED localhost:1455/auth/callback')).toContain(
      'oauth_1455',
    );
    expect(matchCodexErrorText('403 Forbidden: unsupported_country_region_territory')).toContain(
      'region_403',
    );
    expect(matchCodexErrorText('fetch failed ETIMEDOUT api.openai.com')).toContain(
      'web_ok_cli_fail',
    );
    expect(matchCodexErrorText('HTTP 429 rate_limit_exceeded SSE stream closed')).toContain(
      'rate_limit_429',
    );
    expect(matchCodexErrorText('Cloudflare Turnstile challenge connection reset')).toContain(
      'turnstile_reset',
    );
  });

  it('derives masked live signals from assessment, verdict, and CLI linkage', () => {
    const assessment = {
      platform: 'chatgpt',
      score: 76,
      tier: 'low',
      checks: [
        {
          key: 'region',
          title: '地区支持',
          status: 'pass',
          currentValue: '美国 (US) · 支持地区',
          recommendedValue: '位于支持地区',
          detail: 'ok',
        },
        {
          key: 'ip_reputation',
          title: 'IP 类型与信誉',
          status: 'warn',
          currentValue: '机房段 · 198.51.100.42',
          recommendedValue: '住宅接入',
          detail: 'dc',
        },
        {
          key: 'routing_parity',
          title: '线路一致性',
          status: 'pass',
          currentValue: '出口一致 198.51.100.42',
          recommendedValue: '单出口',
          detail: 'ok',
        },
      ],
    } as unknown as AiEnvironmentAssessment;

    const verdict = {
      status: 'supported',
      endpoints: [
        {
          id: 'chatgpt-api',
          role: 'API 接口',
          host: 'api.openai.com',
          status: 'ok',
          reachable: true,
          latencyMs: 142,
          detail: '合规放行 198.51.100.42',
        },
      ],
    } as unknown as PlatformVerdict;

    const signals = buildCodexLiveSignals('region_403', {
      assessment,
      verdict,
      cliLinkage: {
        status: 'mismatch',
        browserIp: '198.51.100.42',
        cliIp: '203.0.113.9',
        egressRelation: 'different',
        checkedAt: 1_700_000_000_000,
      },
      maskIp: true,
    });

    expect(signals.map((s) => s.id)).toEqual([
      'cli-linkage',
      'api-openai',
      'check-region',
      'check-ip_reputation',
    ]);
    const serialized = JSON.stringify(signals);
    expect(serialized).not.toContain('198.51.100.42');
    expect(serialized).not.toContain('203.0.113.9');
    expect(serialized).toContain('双端出口不一致');
  });

  it('builds Codex view-model with honest OpenAI web exit, Codex terminal column, CODEX MRZ, and 合规放行 status', () => {
    const view = buildAiPageView({
      platformName: 'Codex',
      assessment: makeAssessment({ platform: 'chatgpt' }),
      verdict: makeOpenAiVerdict(),
      report: makeReport(),
      egress: EGRESS,
      webrtc: null,
      maskIp: false,
      completedAt: '2026-12-28T09:01:00Z',
      includeTerminal: true,
      cliLinkage: null,
    });

    expect(view.mrz).toContain('IPQC<<CODEX<<');
    const platformExit = view.exits.find((e) => e.key === 'platform');
    expect(platformExit?.label).toBe('OpenAI 网页出口');
    expect(platformExit?.meta).toContain('chatgpt.com');
    const terminalExit = view.exits.find((e) => e.key === 'terminal');
    expect(terminalExit?.label).toBe('Codex 终端');
    const apiEp = view.endpoints.find((e) => e.host === 'api.openai.com');
    expect(apiEp?.statusLabel).toBe('合规放行');
  });

  it('renders AiPageHome (variant="codex") with 4-panel v2 layout, 3 quick tasks, 4 exits (no mobile QR), 3 OpenAI endpoints, and zero promo/Claude leakage', () => {
    const noop = () => {};
    const props: AiPageHomeProps = {
      platform: 'chatgpt',
      platformName: 'Codex',
      variant: 'codex',
      disablePromo: true,
      state: doneCodexState(),
      mounted: true,
      isScanning: false,
      isErrorNoReport: false,
      assessment: makeAssessment({ platform: 'chatgpt' }),
      verdict: makeOpenAiVerdict(),
      report: makeReport(),
      maskIp: true,
      statusLine: { text: '检测完成', tone: 'ok' },
      onToggleMask: noop,
      onRetest: noop,
      envSlot: React.createElement('div', { id: 'env-slot' }, '9维体检'),
      stabilitySlot: React.createElement('div', { id: 'stability-slot' }, '7日稳定'),
      exportSlot: React.createElement('div', { id: 'export-slot' }, '分享结果'),
      advancedSlot: null,
      advancedOpen: false,
      onToggleAdvanced: noop,
    };

    const html = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(AiPageHome, props)),
    );

    expect(html).toContain('qc-card');
    expect(html).toContain('qc-facts is-quad');
    expect(html).toContain('qc-panel qc-wb');
    expect(html).toContain('Codex 环境检测 · 你的出口');
    expect(html).not.toContain('已核对');
    expect(html).not.toContain('查看 4 项扣分');
    expect(html).not.toContain('查看 3 项扣分');
    expect(html).not.toContain('查看环境明细');
    expect(html).toContain('为什么是 78 分 ↓');
    expect(html).toContain('核对 Codex 终端');
    expect(html).toContain('5 类报错排查');
    expect(html).toContain('OpenAI 网页出口');
    expect(html).toContain('Codex 终端');
    expect(html).not.toContain('其他设备');
    expect(html).toContain('OpenAI / Codex 服务可用性');
    expect(html).toContain('chatgpt.com');
    expect(html).toContain('api.openai.com');
    expect(html).toContain('platform.openai.com');
    expect(html).toContain('合规放行');
    expect(html).not.toContain('status.claude.com');
    expect(html).not.toContain('ipsteady.com');
    expect(html).not.toContain('203.0.113.16');
    expect(html).not.toContain('198.51.100.240');
    expect(html).not.toMatch(FORBIDDEN_RE);
  });

  it('renders CodexToolWorkbench Tab 2 (light code box, masked token, safe commands) and Tab 3 (5 compact chips, neutral ink, data-replay-block)', () => {
    const noop = () => {};
    const session: CliSession = {
      token: 'tok88990',
      command: 'curl -s "https://ipqc.cc/cli?t=tok88990"',
      anthropicCommand: 'curl -sS https://api.anthropic.com/cdn-cgi/trace',
      createdAt: '2026-12-28T09:00:00Z',
      expiresAt: '2026-12-28T09:02:00Z',
      status: 'waiting',
      browserIp: '203.0.113.16',
      browserCountry: '美国',
      cliIp: null,
      cliCountry: null,
      cliAsn: null,
      cliScore: null,
      cliIpType: null,
      cliHitAt: null,
      isSameEgress: null,
    };

    const baseProps = {
      maskIp: true,
      onTabChange: noop,
      deductionsContent: React.createElement('div', null, '扣分内容'),
      actionableDeductionCount: 1,
      envSlot: React.createElement('div', null, '环境'),
      stabilitySlot: React.createElement('div', null, '稳定'),
      exportSlot: React.createElement('div', null, '分享结果'),
      assessment: makeAssessment({ platform: 'chatgpt' }),
      verdict: makeOpenAiVerdict(),
      report: makeReport(),
      stability: null,
      cliLinkage: null,
      cliSession: session,
      cliLoading: false,
      cliError: null,
      secondsLeft: 95,
      siteOrigin: 'https://ipqc.cc',
      onRefreshSession: noop,
      selectedSymptomId: 'oauth_1455' as const,
      onSelectSymptom: noop,
      errorQuery: '',
      onErrorQueryChange: noop,
      onQuickSymptomClick: noop,
    };

    // Tab 2: Codex 终端核对
    const tab2Html = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CodexToolWorkbench, { ...baseProps, activeTab: 'paths' }),
      ),
    );
    expect(tab2Html).toContain('qc-cmd is-light');
    expect(tab2Html).toContain('?t=****');
    expect(tab2Html).not.toContain('tok88990');
    expect(tab2Html).not.toContain('203.0.113.16');
    expect(tab2Html).toContain('curl -s https://ipqc.cc');
    expect(tab2Html).toContain('curl -sS https://api.openai.com/compliance/cookie_requirements');
    expect(tab2Html).toContain('printenv | cut -d= -f1');
    expect(tab2Html).not.toContain('env | grep -i proxy');
    expect(tab2Html).not.toContain('网页 vs 终端出口对比');
    expect(tab2Html).not.toContain('遇到问题了？');
    expect(tab2Html).not.toMatch(FORBIDDEN_RE);

    // Tab 3: 报错归因
    const tab3Html = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CodexToolWorkbench, { ...baseProps, activeTab: 'err' }),
      ),
    );
    expect(tab3Html).toContain('data-codex-error-matcher="true"');
    expect(tab3Html).toContain('data-replay-block=""');
    expect(tab3Html).toContain('qc-codex-sym-bar');
    expect(tab3Html).toContain('qc-mini qc-codex-sym-btn is-on');
    expect(tab3Html).not.toContain('--active-tone');
    expect(tab3Html).toContain('localhost:1455');
    expect(tab3Html).toContain('100% 本地只读 · 零上传');
    expect(tab3Html).not.toContain('203.0.113.16');
    expect(tab3Html).not.toMatch(FORBIDDEN_RE);

    // ClaudeAvailabilityPanel in Codex mode masks IP inside drawer and avoids Claude status link
    const availHtml = renderToStaticMarkup(
      React.createElement(ClaudeAvailabilityPanel, {
        platform: 'chatgpt',
        platformName: 'Codex',
        mounted: true,
        isScanning: false,
        endpoints: buildAiPageView({
          platformName: 'Codex',
          assessment: makeAssessment({ platform: 'chatgpt' }),
          verdict: makeOpenAiVerdict(),
          report: makeReport(),
          egress: EGRESS,
          webrtc: null,
          maskIp: true,
        }).endpoints,
        runKey: 'codex-1',
        verdict: makeOpenAiVerdict(),
        maskIp: true,
      }),
    );
    expect(availHtml).toContain('OpenAI / Codex 服务可用性');
    expect(availHtml).toContain('qc-avail-rows is-three');
    expect(availHtml).toContain('合规放行');
    expect(availHtml).not.toContain('status.claude.com');
    expect(availHtml).not.toContain('203.0.113.16');

    // Keep CliLinkageWidget responsive & hideDirectProbe guard intact for /cli and /chatgpt
    const cliHiddenDirectHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CliLinkageWidget, {
          platform: 'chatgpt',
          variant: 'full',
          autoStart: false,
          hideDirectProbe: true,
        }),
      ),
    );
    expect(cliHiddenDirectHtml).toContain('flex-col gap-2.5 rounded-xl');
    expect(cliHiddenDirectHtml).not.toContain('cookie_requirements');
  });
});
