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

describe('guide inbound links', () => {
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
