import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/codex',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { CodexCliWorkspace } from '@/components/inspector/CodexCliWorkspace';
import { CodexErrorMatcher } from '@/components/inspector/CodexErrorMatcher';
import { UiProvider } from '@/components/layout/ToastProvider';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import {
  buildCodexLiveSignals,
  CODEX_SYMPTOMS,
  matchCodexErrorText,
} from '@/lib/codex/error-matcher';
import type { AiEnvironmentAssessment, PlatformVerdict } from '@/types/ipqc';

const FORBIDDEN_RE =
  /能用|保证不封|保活|必过|一定过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|ANTHROPIC_BASE_URL|转为通过|变为通过|显示通过|v1\.\d|ai-v\d|无广告/i;

describe('Codex error matcher and first-class CLI workspace', () => {
  it('covers 5 distinct Codex CLI/App error categories with strict compliance guardrails', () => {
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

  it('renders CodexErrorMatcher and CodexCliWorkspace cleanly in SSR without skeleton placeholders or forbidden words', () => {
    const matcherHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CodexErrorMatcher, {
          assessment: null,
          verdict: null,
          cliLinkage: null,
          maskIp: true,
          mounted: false,
        }),
      ),
    );
    expect(matcherHtml).toContain('data-codex-error-matcher="true"');
    expect(matcherHtml).toContain('data-replay-block=""');
    expect(matcherHtml).toContain('100% 本地只读 · 零上传');
    expect(matcherHtml).toContain('localhost:1455');
    expect(matcherHtml).not.toContain('检测中…');
    expect(matcherHtml).not.toMatch(FORBIDDEN_RE);

    // 校验 CliLinkageWidget：移动端命令栏改为上下布局防 390px 竖向挤压，且 hideDirectProbe 不重复渲染 api.openai.com 命令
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

    const cliDefaultDirectHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CliLinkageWidget, {
          platform: 'chatgpt',
          variant: 'full',
          autoStart: false,
        }),
      ),
    );
    expect(cliDefaultDirectHtml).toContain('cookie_requirements');

    const workspaceHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(CodexCliWorkspace, {
          mounted: false,
          browserIp: null,
          browserGeo: null,
          browserScore: null,
          browserGradeLabel: null,
          maskIp: true,
          onLinkageResult: vi.fn(),
        }),
      ),
    );
    expect(workspaceHtml).toContain('data-codex-cli-workspace="true"');
    expect(workspaceHtml).toContain('curl -s https://ipqc.cc');
    expect(workspaceHtml).toContain('curl -sS https://api.openai.com/compliance/cookie_requirements');
    expect(workspaceHtml).toContain('env | grep -i proxy');
    expect(workspaceHtml).not.toContain('检测中…');
    expect(workspaceHtml).not.toContain('正在识别公网出口…');
    expect(workspaceHtml).not.toContain('等待终端回传…');
    expect(workspaceHtml).not.toMatch(FORBIDDEN_RE);
  });
});
