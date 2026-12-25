import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { generateMetadata as generateChatGptMetadata } from '@/app/chatgpt/page';
import { generateMetadata as generateClaudeMetadata } from '@/app/claude/page';
import { generateMetadata as generateGeminiMetadata } from '@/app/gemini/page';
import {
  ChatGptWorkbench,
  ClaudeWorkbench,
  GeminiWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { UiProvider } from '@/components/layout/ToastProvider';
import { PlatformStatusRow } from '@/components/ui/PlatformStatusRow';

describe('AI platform detection local-only enforcement', () => {
  it('renders local-only notice instead of AI inferred verdicts in PlatformStatusRow lookup mode', () => {
    const html = renderToStaticMarkup(
      React.createElement(PlatformStatusRow, {
        platforms: { claude: null, chatgpt: null, gemini: null },
        isLoading: false,
        hasRealIpReport: true,
        isLookupMode: true,
        targetIp: '129.250.35.250',
        onBackToSelf: vi.fn(),
      }),
    );

    expect(html).toContain('仅支持本机实测');
    expect(html).toContain('切回本机出口实测');
    expect(html).toContain('href="/claude"');
    expect(html).toContain('href="/chatgpt"');
    expect(html).toContain('href="/gemini"');
    expect(html).not.toContain('按归属地推断');
    expect(html).not.toContain('地区可访问');
    expect(html).not.toContain('?ip=');
  });

  it('never appends ?ip= to SiblingPlatformLinks even if legacy lookup props are passed', () => {
    const html = renderToStaticMarkup(
      React.createElement(SiblingPlatformLinks, {
        current: 'claude',
        isLookup: true,
        targetIp: '129.250.35.250',
      }),
    );

    expect(html).not.toContain('?ip=');
    expect(html).toContain('href="/chatgpt"');
    expect(html).toContain('href="/gemini"');
    expect(html).toContain('href="/"');
  });

  it('shows rejected lookup banner and hides IP search box on Claude, ChatGPT, and Gemini workbenches', () => {
    for (const [Component, label] of [
      [ClaudeWorkbench, 'Claude'],
      [ChatGptWorkbench, 'ChatGPT'],
      [GeminiWorkbench, 'Gemini'],
    ] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          UiProvider,
          null,
          React.createElement(Component, { rejectedLookupIp: '129.250.35.250' }),
        ),
      );

      expect(html).toContain(`${label} IP 检测仅支持本机出口实测`);
      expect(html).toContain('本页仅检测当前设备出口');
      expect(html).toContain('href="/"');
      expect(html).toContain('前往 IP 纯净度查询');
      expect(html).not.toContain('129.250.35.250');
      expect(html).not.toContain('?ip=');
      expect(html).not.toContain('查其他 IP / VPS 地址');
    }
  });

  it('does not claim third-party IP AI diagnostics in generateMetadata when ?ip= is passed to AI pages', async () => {
    const [claudeMeta, chatgptMeta, geminiMeta] = await Promise.all([
      generateClaudeMetadata({ searchParams: Promise.resolve({ ip: '129.250.35.250' }) }),
      generateChatGptMetadata({ searchParams: Promise.resolve({ ip: '129.250.35.250' }) }),
      generateGeminiMetadata({ searchParams: Promise.resolve({ ip: '129.250.35.250' }) }),
    ]);

    for (const meta of [claudeMeta, chatgptMeta, geminiMeta]) {
      expect(meta.robots).toEqual({ index: false, follow: true });
      const titleStr = typeof meta.title === 'string' ? meta.title : JSON.stringify(meta.title);
      expect(titleStr).not.toContain('129.250.35.250');
      expect(meta.description).not.toContain('129.250.35.250');
      expect(meta.description).toContain('仅支持本机出口实测');
    }

    // 带 ?rejected=1 参数的 AI 页面同样必须返回 noindex, follow 且渲染拒绝提示
    const [claudeRejMeta, chatgptRejMeta, geminiRejMeta] = await Promise.all([
      generateClaudeMetadata({ searchParams: Promise.resolve({ rejected: '1' }) }),
      generateChatGptMetadata({ searchParams: Promise.resolve({ rejected: '1' }) }),
      generateGeminiMetadata({ searchParams: Promise.resolve({ rejected: '1' }) }),
    ]);
    for (const meta of [claudeRejMeta, chatgptRejMeta, geminiRejMeta]) {
      expect(meta.robots).toEqual({ index: false, follow: true });
      expect(meta.description).toContain('仅支持本机出口实测');
    }
  });
});
