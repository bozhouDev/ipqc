import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/inspector/AiPlatformWorkbenches', () => ({
  ClaudeWorkbench: () => null,
  ChatGptWorkbench: () => null,
  GeminiWorkbench: () => null,
  SiblingPlatformLinks: () => null,
}));
vi.mock('@/components/inspector/InspectionWorkbench', () => ({
  InspectionWorkbench: () => null,
}));
vi.mock('@/components/cli/CliWorkbenchPageClient', () => ({
  CliWorkbenchPageClient: () => null,
}));

import ChatGptPage from '@/app/chatgpt/page';
import ClaudePage, { generateMetadata as generateClaudeMetadata } from '@/app/claude/page';
import CliPage from '@/app/cli/page';
import GeminiPage from '@/app/gemini/page';
import HomePage, { generateMetadata as generateHomeMetadata } from '@/app/page';
import Guide from '@/app/guides/fake-residential-backbone-ip/page';
import ClaudeStabilityLayersGuidePage from '@/app/guides/claude-stability-layers/page';
import ClaudeKycVerificationGuidePage from '@/app/guides/claude-kyc-verification/page';
import GoogleUnusualTrafficGuidePage from '@/app/guides/google-unusual-traffic-check/page';
import IpPurityScoreLevelsGuidePage from '@/app/guides/ip-purity-score-levels/page';
import Methodology from '@/app/methodology/page';
import { AddressTool } from '@/components/tools/AddressTool';

function extractMainHtml(html: string): string {
  const start = html.indexOf('<main');
  const end = html.indexOf('</main>');
  if (start !== -1 && end !== -1 && end > start) {
    return html.slice(start, end);
  }
  return html;
}

describe('guide inbound links', () => {
  it('keeps the address checks reachable in initial HTML without a live report or query parameters', async () => {
    const home = renderToStaticMarkup(await HomePage({ searchParams: Promise.resolve({}) }));
    const guide = renderToStaticMarkup(React.createElement(Guide));
    const method = renderToStaticMarkup(React.createElement(Methodology));
    const residential = renderToStaticMarkup(React.createElement(AddressTool, {
      id: 'residential-ip-check', initial: null,
    }));
    for (const target of ['native-ip-check', 'ip-blacklist-check', 'vps-ip-check']) {
      for (const source of [home, residential]) expect(source).toContain('href="/' + target + '"');
    }
    expect(guide).toContain('href="/native-ip-check"');
    expect(guide).toContain('href="/residential-ip-check"');
    expect(method).toContain('href="/ip-blacklist-check"');
    expect(residential).not.toContain('?ip=');
  });
  it('renders the Claude stability guide as an initial HTML link from the Claude page', async () => {
    const page = await ClaudePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('href="/guides/claude-stability-layers"');
    expect(html).toContain('Claude 异常分层排查指南');
  });

  it('renders the Claude stability guide as an initial HTML link from the CLI page', async () => {
    const page = await CliPage({});
    const html = renderToStaticMarkup(page);

    expect(html).toContain('href="/guides/claude-stability-layers"');
    expect(html).toContain('Claude 异常分层排查指南');
  });

  it('renders the score tier guide as an initial HTML link in the home scoring explanation', async () => {
    const page = await HomePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(page);

    expect(html).toContain('href="/guides/ip-purity-score-levels"');
    expect(html).toContain('IP 纯净度分档说明');
  });

  it('keeps network leak, IPv6, blacklist, outbound, native, VPS, and benchmark links in initial <main> HTML', async () => {
    const [homeHtml, claudeHtml, chatgptHtml, geminiHtml] = await Promise.all([
      HomePage({ searchParams: Promise.resolve({}) }).then(renderToStaticMarkup),
      ClaudePage({ searchParams: Promise.resolve({}) }).then(renderToStaticMarkup),
      ChatGptPage({ searchParams: Promise.resolve({}) }).then(renderToStaticMarkup),
      GeminiPage({ searchParams: Promise.resolve({}) }).then(renderToStaticMarkup),
    ]);
    const methodologyHtml = renderToStaticMarkup(React.createElement(Methodology));
    const scoreLevelsHtml = renderToStaticMarkup(React.createElement(IpPurityScoreLevelsGuidePage));
    const stabilityLayersHtml = renderToStaticMarkup(
      React.createElement(ClaudeStabilityLayersGuidePage),
    );
    const googleTrafficHtml = renderToStaticMarkup(
      React.createElement(GoogleUnusualTrafficGuidePage),
    );
    const claudeKycHtml = renderToStaticMarkup(
      React.createElement(ClaudeKycVerificationGuidePage),
    );

    const expectations: Array<[string, string, string[]]> = [
      ['/', extractMainHtml(homeHtml), ['/webrtc-leak-test', '/dns-leak-test', '/ipv6-test', '/benchmarks', '/muse']],
      [
        '/claude',
        extractMainHtml(claudeHtml),
        ['/webrtc-leak-test', '/ipv6-test', '/ip-outbound-test', '/guides/claude-kyc-verification'],
      ],
      ['/chatgpt', extractMainHtml(chatgptHtml), ['/ip-blacklist-check', '/webrtc-leak-test', '/codex']],
      [
        '/gemini',
        extractMainHtml(geminiHtml),
        ['/ipv6-test', '/native-ip-check', '/guides/google-unusual-traffic-check'],
      ],
      ['/methodology', extractMainHtml(methodologyHtml), ['/benchmarks']],
      ['/guides/ip-purity-score-levels', extractMainHtml(scoreLevelsHtml), ['/benchmarks', '/vps-ip-check']],
      [
        '/guides/claude-stability-layers',
        extractMainHtml(stabilityLayersHtml),
        ['/ip-outbound-test', '/ipv6-test', '/guides/claude-kyc-verification'],
      ],
      [
        '/guides/google-unusual-traffic-check',
        extractMainHtml(googleTrafficHtml),
        ['/ip-blacklist-check', '/network-boost', '/gemini'],
      ],
      [
        '/guides/claude-kyc-verification',
        extractMainHtml(claudeKycHtml),
        ['/claude', '/ip-outbound-test', '/guides/claude-stability-layers'],
      ],
    ];

    for (const [route, mainHtml, targets] of expectations) {
      for (const target of targets) {
        expect(mainHtml, `${route} <main> should link to ${target}`).toContain(`href="${target}"`);
      }
    }
  });

  it('generateHomeMetadata and generateClaudeMetadata emit bidirectional alternates.languages on default routes only', async () => {
    const homeDefault = await generateHomeMetadata({ searchParams: Promise.resolve({}) });
    expect(homeDefault.alternates).toEqual({
      canonical: '/',
      languages: {
        'zh-CN': '/',
        en: '/en',
        'x-default': '/',
      },
    });

    const homeWithIp = await generateHomeMetadata({ searchParams: Promise.resolve({ ip: '1.1.1.1' }) });
    expect(homeWithIp.alternates).toEqual({ canonical: '/' });

    const claudeDefault = await generateClaudeMetadata({ searchParams: Promise.resolve({}) });
    expect(claudeDefault.alternates).toEqual({
      canonical: '/claude',
      languages: {
        'zh-CN': '/claude',
        en: '/en/claude',
        'x-default': '/claude',
      },
    });

    const claudeWithIp = await generateClaudeMetadata({ searchParams: Promise.resolve({ ip: '1.1.1.1' }) });
    expect(claudeWithIp.alternates).toEqual({ canonical: '/claude' });

    const claudeRejected = await generateClaudeMetadata({ searchParams: Promise.resolve({ rejected: '1' }) });
    expect(claudeRejected.alternates).toEqual({ canonical: '/claude' });
  });
});
