import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/inspector/AiPlatformWorkbenches', () => ({
  ClaudeWorkbench: () => null,
  SiblingPlatformLinks: () => null,
}));
vi.mock('@/components/inspector/InspectionWorkbench', () => ({
  InspectionWorkbench: () => null,
}));
vi.mock('@/components/cli/CliWorkbenchPageClient', () => ({
  CliWorkbenchPageClient: () => null,
}));

import ClaudePage from '@/app/claude/page';
import CliPage from '@/app/cli/page';
import HomePage from '@/app/page';
import Guide from '@/app/guides/fake-residential-backbone-ip/page';
import Methodology from '@/app/methodology/page';
import { AddressTool } from '@/components/tools/AddressTool';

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
});
