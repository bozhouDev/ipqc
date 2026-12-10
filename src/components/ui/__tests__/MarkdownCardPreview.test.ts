import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MarkdownCardPreview,
  parseInlineTokens,
  parseMarkdownBlocks,
} from '@/components/ui/MarkdownCardPreview';

const SAMPLE_MARKDOWN = [
  '### IP 质检报告 · `203.0.113.***`（本机出口自检 · 2026-12-10）',
  '',
  '| 质检维度 | 结论 |',
  '| :--- | :--- |',
  '| **IP 纯净度** | **72 / 100**（中性） |',
  '| **网络类型** | 数据中心/机房 |',
  '| **PTR 反向解析** | ***.16clouds.com（FCrDNS 正向回验通过） |',
  '| **AI 平台（网络层）** | 🔵 Claude：接口已连通 · 机房出口 · US ｜ 🔵 ChatGPT：接口已连通 · 机房出口 · US |',
  '',
  '> **核心结论**：该地址属于机房段，纯净度中性（轻度风控）。',
  '> *注：AI 平台标签只代表网络和 IP 层面，账号、支付、使用行为另算。*',
  '> 检测来源：[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)（公开规则 · 地理数据 DB-IP · 中立无广）',
].join('\n');

describe('MarkdownCardPreview', () => {
  it('parses heading, table with full-width pipe content, and blockquote accurately', () => {
    const blocks = parseMarkdownBlocks(SAMPLE_MARKDOWN);
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'table', 'blockquote']);

    const table = blocks[1];
    expect(table.type).toBe('table');
    if (table.type === 'table') {
      expect(table.headers).toEqual(['质检维度', '结论']);
      expect(table.rows).toHaveLength(4);
      // Full-width pipe `｜` must stay intact inside the second column
      expect(table.rows[3][0]).toBe('**AI 平台（网络层）**');
      expect(table.rows[3][1]).toContain('｜ 🔵 ChatGPT');
    }

    const quote = blocks[2];
    expect(quote.type).toBe('blockquote');
    if (quote.type === 'blockquote') {
      expect(quote.lines).toHaveLength(3);
    }
  });

  it('preserves masked triple-asterisk runs like ***.16clouds.com without breaking emphasis', () => {
    const tokens = parseInlineTokens('***.16clouds.com（FCrDNS 正向回验通过）');
    expect(tokens).toEqual([
      { type: 'text', value: '***.16clouds.com（FCrDNS 正向回验通过）' },
    ]);

    const mixedTokens = parseInlineTokens('地址 203.0.113.*** 与 *斜体说明* 以及 **72 / 100**');
    expect(mixedTokens).toEqual([
      { type: 'text', value: '地址 203.0.113.*** 与 ' },
      { type: 'em', value: '斜体说明' },
      { type: 'text', value: ' 以及 ' },
      { type: 'strong', value: '72 / 100' },
    ]);
  });

  it('renders clean semantic HTML without raw markdown syntax symbols', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownCardPreview, { markdown: SAMPLE_MARKDOWN }),
    );

    expect(html).toContain('<h4');
    expect(html).toContain('<code');
    expect(html).toContain('203.0.113.***');
    expect(html).toContain('<table');
    expect(html).toMatch(/<strong[^>]*>72 \/ 100<\/strong>/);
    expect(html).toContain('***.16clouds.com');
    expect(html).toContain('<blockquote');
    expect(html).toContain('<em');
    expect(html).toContain('href="https://ipqc.cc/"');

    // Should not leak raw block/inline syntax markers
    expect(html).not.toContain('###');
    expect(html).not.toContain(':---');
    expect(html).not.toContain('**IP 纯净度**');
    expect(html).not.toContain('*注：');
  });

  it('rejects unsafe link protocols and renders them as plain text', () => {
    const tokens = parseInlineTokens('点击 [危险链接](javascript:alert(1)) 测试');
    expect(tokens.some((t) => t.type === 'link')).toBe(false);

    const html = renderToStaticMarkup(
      createElement(MarkdownCardPreview, {
        markdown: '测试 [危险链接](javascript:alert(1))',
      }),
    );
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href="javascript:');
  });
});
