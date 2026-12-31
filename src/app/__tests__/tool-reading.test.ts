import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BenchmarksPage, { metadata as benchmarksMetadata } from '@/app/benchmarks/page';
import EnBenchmarksPage, { metadata as enBenchmarksMetadata } from '@/app/en/benchmarks/page';
import { ToolPage, ToolShell } from '@/components/tools/ToolPage';
import { toolIds, toolPages, tools } from '@/lib/tools/catalog';
import { readings } from '@/lib/tools/reading';

const FORBIDDEN_VERSION_RE = /\bv1\.\d+\b|\bai-v\d+\b/i;
const FORBIDDEN_CLIENT_RE =
  /\b(clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i;
const FORBIDDEN_PROMISE_RE = /保证不封|保活|能用/;
const FORBIDDEN_AD_RE = /\b(?:ad-free|no-ads|no ads)\b/i;
const CJK_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

function extractMainVisibleText(html: string): string {
  const main = html.split('<main')[1]?.split('</main>')[0] ?? html;
  return main
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ');
}

function countZhChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length;
}

function countEnWords(text: string): number {
  return (text.match(/[A-Za-z0-9'-]+/g) || []).length;
}

describe('tool pages before JavaScript runs', () => {
  it('keeps dns-leak-test, tiktok-ip-check, en/tiktok-ip-check, en/ipv6-test, en/ip-blacklist-check, and en/ip-fraud-score active and includes en/benchmarks in toolPages', () => {
    expect(toolPages).toContain('dns-leak-test');
    expect(toolPages).toContain('tiktok-ip-check');
    expect(toolPages).toContain('muse');
    expect(toolPages).toContain('en/tiktok-ip-check');
    expect(toolPages).toContain('en/ipv6-test');
    expect(toolPages).toContain('en/ip-blacklist-check');
    expect(toolPages).toContain('en/ip-fraud-score');
    expect(toolPages).toContain('en/benchmarks');
    expect('dns-leak-test' in tools).toBe(true);
    expect('tiktok-ip-check' in tools).toBe(true);
    expect('muse' in tools).toBe(true);
    expect('en/tiktok-ip-check' in tools).toBe(true);
    expect('en/ipv6-test' in tools).toBe(true);
    expect('en/ip-blacklist-check' in tools).toBe(true);
    expect('en/ip-fraud-score' in tools).toBe(true);
  });

  it.each(toolPages)('renders a canonical breadcrumb and useful static content for /%s', (id) => {
    const html = renderToStaticMarkup(
      createElement(ToolShell, {
        id,
        title: 'Test page',
        intro: 'Intro',
        children: createElement('div', { id: 'result-area' }),
      }),
    );
    const schemas = [
      ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
    ].map((match) => JSON.parse(match[1]));
    const crumb = schemas.find((item) => item['@type'] === 'BreadcrumbList');
    const items = crumb.itemListElement;
    expect(items.map((i: { position: number }) => i.position)).toEqual(
      items.map((_: unknown, i: number) => i + 1),
    );
    expect(items.at(-1).item).toBe('https://ipqc.cc/' + id);
    expect(items[0].item).toBe(id.startsWith('en/') ? 'https://ipqc.cc/en' : 'https://ipqc.cc/');
    if (id === 'tools') return;
    const guide = readings[id];
    expect(html.indexOf('id="result-guide"')).toBeGreaterThan(html.indexOf('id="result-area"'));
    expect(html).toContain('href="#result-guide"');
    expect(html).toContain('href="#tool-start"');
    expect(html).toContain('href="' + guide.reference[1] + '"');
    expect(html.match(/data-tool-faq=/g)).toHaveLength(guide.questions.length);
    expect(guide.questions.length).toBeGreaterThanOrEqual(4);
    expect(schemas.some((item) => item['@type'] === 'FAQPage')).toBe(true);
    for (const text of [
      guide.heading,
      ...guide.steps,
      ...(guide.matrix
        ? [guide.matrix.title, ...guide.matrix.headers, ...guide.matrix.rows.flat()]
        : []),
      ...Object.values(guide.example),
      ...guide.questions.flat(),
    ]) {
      expect(html).toContain(renderToStaticMarkup(createElement('span', null, text)).slice(6, -7));
    }
    if (id.startsWith('en/')) {
      const article = html.split('<article')[1].split('</article>')[0];
      expect(article).not.toMatch(CJK_RE);
    }
  });

  it('validates matrix structure and compliance across all catalog and reading entries', () => {
    for (const [id, entry] of Object.entries(tools)) {
      expect(entry.seoTitle.length).toBeGreaterThan(10);
      expect(entry.seoDescription.length).toBeGreaterThan(60);
      expect(entry.keywords.length).toBeGreaterThanOrEqual(3);
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(serialized).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(serialized).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(serialized).not.toMatch(FORBIDDEN_AD_RE);
      if (id.startsWith('en/')) {
        expect(serialized).not.toMatch(CJK_RE);
      }
    }

    for (const [id, guide] of Object.entries(readings)) {
      expect(guide.matrix).toBeDefined();
      if (guide.matrix) {
        expect(guide.matrix.title.trim().length).toBeGreaterThan(0);
        expect(guide.matrix.headers).toHaveLength(3);
        expect(guide.matrix.rows.length).toBeGreaterThanOrEqual(4);
        for (const h of guide.matrix.headers) {
          expect(h.trim().length).toBeGreaterThan(0);
        }
        for (const row of guide.matrix.rows) {
          expect(row).toHaveLength(3);
          for (const cell of row) {
            expect(cell.trim().length).toBeGreaterThan(0);
          }
        }
      }
      const serialized = JSON.stringify(guide);
      expect(serialized).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(serialized).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(serialized).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(serialized).not.toMatch(FORBIDDEN_AD_RE);
      if (id.startsWith('en/')) {
        expect(serialized).not.toMatch(CJK_RE);
      }
    }
  });

  it('does not reuse a heading, case or FAQ across intents', () => {
    const entries = Object.values(readings);
    for (const texts of [
      entries.map((x) => x.heading),
      entries.map((x) => x.example.title),
      entries.map((x) => x.example.observation),
      entries.flatMap((x) => x.questions.map(([q]) => q)),
    ]) {
      expect(new Set(texts).size).toBe(texts.length);
    }

    const toolFaqOverlap = Object.entries(tools).flatMap(([id, entry]) => {
      const readingFaqs = new Set(readings[id as keyof typeof tools].questions.map(([q]) => q));
      return readingFaqs.has(entry.question) ? [id] : [];
    });
    expect(toolFaqOverlap).toEqual([]);
  });

  it('renders /benchmarks and /en/benchmarks with Dataset JSON-LD, masked samples, and zero internal version strings', () => {
    const zhHtml = renderToStaticMarkup(createElement(BenchmarksPage));
    const enHtml = renderToStaticMarkup(createElement(EnBenchmarksPage));

    for (const [meta, html] of [
      [benchmarksMetadata, zhHtml],
      [enBenchmarksMetadata, enHtml],
    ] as const) {
      const metaText = JSON.stringify(meta);
      expect(metaText).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(metaText).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(metaText).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(html).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(html).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(html).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(html).toContain('68');
      expect(html).toContain('73.158.x.x');
      expect(html).toContain('172.58.x.x');
      expect(html).toContain('52.95.110.1');
      expect(html).toContain('AS2914');
      expect(html).toContain('1.1.1.1');
      expect(html).toContain('scripts/benchmark-summary.ts');
      const schemas = [
        ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
      ].map((match) => JSON.parse(match[1]));
      expect(schemas.some((s) => s['@type'] === 'Dataset')).toBe(true);
    }

    expect(zhHtml).toContain('href="/en/benchmarks"');
    expect(enHtml).toContain('href="/benchmarks"');

    expect(JSON.stringify(enBenchmarksMetadata)).not.toMatch(CJK_RE);
    const enMain = enHtml.split('<main')[1].split('</main>')[0];
    expect(enMain).not.toMatch(CJK_RE);

    expect(countZhChars(extractMainVisibleText(zhHtml))).toBeGreaterThanOrEqual(1000);
    const enBenchmarkWords = countEnWords(extractMainVisibleText(enHtml));
    expect(enBenchmarkWords).toBeGreaterThanOrEqual(700);
    expect(enBenchmarkWords).toBeLessThanOrEqual(1000);
  });

  it('meets SSR character and word count targets across all 13 tool pages', () => {
    const priorityZh = new Set([
      'residential-ip-check',
      'native-ip-check',
      'ip-blacklist-check',
      'vps-ip-check',
      'muse',
      'ip-outbound-test',
      'webrtc-leak-test',
      'ipv6-test',
    ]);
    for (const id of toolIds) {
      const html = renderToStaticMarkup(
        createElement(ToolPage, {
          id,
          children: createElement('div', { id: 'tool-body' }),
        }),
      );
      const visible = extractMainVisibleText(html);
      if (id.startsWith('en/')) {
        const words = countEnWords(visible);
        expect(words, id).toBeGreaterThanOrEqual(700);
        expect(words, id).toBeLessThanOrEqual(980);
      } else {
        const chars = countZhChars(visible);
        expect(chars, id).toBeGreaterThanOrEqual(priorityZh.has(id) ? 1100 : 850);
      }
    }
  });
});
