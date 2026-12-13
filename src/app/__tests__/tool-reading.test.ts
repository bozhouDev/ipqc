import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolShell } from '@/components/tools/ToolPage';
import { toolPages } from '@/lib/tools/catalog';
import { readings } from '@/lib/tools/reading';

describe('tool pages before JavaScript runs', () => {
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
    expect(guide.questions.length).toBeGreaterThanOrEqual(3);
    for (const text of [
      guide.heading,
      ...guide.steps,
      ...Object.values(guide.example),
      ...guide.questions.flat(),
    ]) {
      expect(html).toContain(renderToStaticMarkup(createElement('span', null, text)).slice(6, -7));
    }
    if (id.startsWith('en/'))
      expect(html.split('<article')[1].split('</article>')[0]).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('does not reuse a heading, case or FAQ across intents', () => {
    const entries = Object.values(readings);
    for (const texts of [
      entries.map((x) => x.heading),
      entries.map((x) => x.example.observation),
      entries.flatMap((x) => x.questions.map(([q]) => q)),
    ]) {
      expect(new Set(texts).size).toBe(texts.length);
    }
  });
});
