import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import MusePage, { generateMetadata as generateMuseMetadata } from '@/app/muse/page';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { assessMuse } from '@/lib/muse/assessment';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import { checkResidential, summarizeLists } from '@/lib/tools/address';
import { middleware } from '@/middleware';
import { buildMuseRedactedMarkdownReceipt } from '../muse-copy';

vi.mock('next/navigation', () => ({
  usePathname: () => '/muse',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const FORBIDDEN_VERSION_RE = /\bv1\.\d+\b|\bai-v\d+\b/i;
const FORBIDDEN_CLIENT_RE =
  /\b(clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i;
const FORBIDDEN_PROMISE_RE = /保证不封|保活|能用/;
const FORBIDDEN_AD_RE = /\b(?:ad-free|no-ads|no ads)\b/i;

function displayWeight(text: string): number {
  return [...text].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
}

describe('/muse route, metadata, SSR hygiene, redacted receipt & middleware', () => {
  it('emits valid TDK weights, canonical without hreflang, OG image override, and ?ip= noindex', async () => {
    const defaultMeta = await generateMuseMetadata({ searchParams: Promise.resolve({}) });
    const title = typeof defaultMeta.title === 'string' ? defaultMeta.title : '';
    const desc = defaultMeta.description ?? '';

    expect(displayWeight(`${title} | IPQC`)).toBeLessThanOrEqual(60);
    expect(displayWeight(desc)).toBeGreaterThanOrEqual(125);
    expect(displayWeight(desc)).toBeLessThanOrEqual(156);
    expect(defaultMeta.alternates).toEqual({ canonical: '/muse' });
    expect(defaultMeta.robots).toBeUndefined();
    expect(JSON.stringify(defaultMeta.openGraph?.images)).toContain('/muse/opengraph-image');
    expect(JSON.stringify(defaultMeta.twitter?.images)).toContain('/muse/opengraph-image');

    const withIpMeta = await generateMuseMetadata({
      searchParams: Promise.resolve({ ip: '52.95.110.1' }),
    });
    expect(withIpMeta.robots).toEqual({ index: false, follow: true });
    expect(withIpMeta.alternates).toEqual({ canonical: '/muse' });
    expect(JSON.stringify(withIpMeta)).not.toContain('52.95.110.1');
  });

  it('renders clean SSR HTML with single h1, 1:1 FAQ JSON-LD, zero promo, zero TikTok residue, and compliance safety', async () => {
    const pageEl = await MusePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(pageEl);

    const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').trim(),
    );
    expect(h1s).toEqual(['Muse IP 检测与环境自查']);

    const mainHtml = html.split('<main')[1]?.split('</main>')[0] ?? html;
    expect(mainHtml).toContain('data-nosnippet=""');
    expect(mainHtml).toContain('data-replay-block=""');
    expect(mainHtml).toContain('无法读取 muse.ai 服务端看到的真实 IP');
    expect(html).not.toContain('ipsteady.com');
    expect(html).not.toContain('稳稳 IP');
    expect(html).not.toContain('data-promo-scenario');
    expect(mainHtml).not.toContain('TikTok');
    expect(mainHtml).not.toContain('Whoer');
    expect(html).not.toMatch(FORBIDDEN_VERSION_RE);
    expect(html).not.toMatch(FORBIDDEN_CLIENT_RE);
    expect(html).not.toMatch(FORBIDDEN_PROMISE_RE);
    expect(html).not.toMatch(FORBIDDEN_AD_RE);

    const schemas = [
      ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
    ].map((m) => JSON.parse(m[1]));
    expect(schemas.some((s) => s['@type'] === 'BreadcrumbList')).toBe(true);
    expect(schemas.some((s) => s['@type'] === 'WebApplication')).toBe(true);
    const faq = schemas.find((s) => s['@type'] === 'FAQPage');
    expect(faq.mainEntity).toHaveLength(6);
  });

  it('redacts raw IPv4, IPv6, and /24 prefixes in Markdown receipts and links to https://ipqc.cc/muse', () => {
    const report = makeReport({
      ip: '52.95.110.1',
      version: 4,
      queriedAt: '2026-12-31T12:00:00.000Z',
      ipType: 'datacenter',
      asn: { asn: 16509, org: 'Amazon 52.95.110.1 & 2001:4860:4860::8888', source: 'ipverse' },
      neighbor: {
        level: 'low',
        cidr24: '52.95.110.0/24',
        flaggedCount: 1,
        highConfidenceCount: 0,
        ratio: 1 / 254,
        summary: '同 /24 有 1 个地址被标记',
        source: 'ipsum',
      },
      score: {
        value: 85,
        grade: 'clean',
        label: '纯净',
        verdict: '干净',
        baseScore: 100,
        appliedCap: null,
        evidenceCount: 4,
        insufficientEvidence: false,
        breakdown: [
          {
            id: 'datacenter_type',
            label: '机房段 52.95.110.1',
            reason: '数据中心',
            delta: -15,
            source: 'asn',
            severity: 'low',
            category: 'type',
          },
        ],
      },
    });
    const residential = checkResidential(report);
    const dual = classifyDualIsp(report);
    const lists = summarizeLists(report, false);
    const assessment = assessMuse({
      mode: 'lookup',
      report,
      residential,
      dual,
      lists,
      pblCount: 0,
      atMs: Date.parse('2026-12-31T12:00:00.000Z'),
      rdap: 'done',
      selection: { kind: 'open_only' },
    });

    const md = buildMuseRedactedMarkdownReceipt({
      report,
      isLookup: true,
      targetRegion: 'US',
      residentialResult: residential,
      dualIsp: dual,
      assessment,
      exportedAt: '2026-12-31T12:01:00.000Z',
    });

    expect(md).toContain('https://ipqc.cc/muse');
    expect(md).toContain('Meta Muse 线路验收单');
    expect(md).not.toContain('52.95.110.1');
    expect(md).not.toContain('52.95.110.0/24');
    expect(md).not.toContain('2001:4860:4860::8888');
  });

  it('middleware sanitizes invalid ?ip= on /muse by stripping ip without ?rejected=1 and sets noindex', () => {
    const validLookup = middleware(
      new NextRequest('https://ipqc.cc/muse?ip=1.1.1.1', {
        headers: { 'user-agent': 'Googlebot/2.1' },
      }),
    );
    expect(validLookup.headers.get('x-robots-tag')).toBe('noindex, follow');

    const invalidLookup = middleware(
      new NextRequest('https://ipqc.cc/muse?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(invalidLookup.status).toBe(302);
    expect(invalidLookup.headers.get('location')).toBe('https://ipqc.cc/muse');
    expect(invalidLookup.headers.get('x-robots-tag')).toBe('noindex, follow');
  });

  it('mounts Muse Red-Nose IpsteadyPromo strictly between MuseNextSteps and MuseEvidence with fail-closed gating', () => {
    const wbSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/tools/MuseWorkbench.tsx'),
      'utf8',
    );
    const nextIdx = wbSrc.indexOf('<MuseNextSteps');
    const promoIdx = wbSrc.indexOf('<IpsteadyPromo');
    const evIdx = wbSrc.indexOf('<MuseEvidence');
    expect(nextIdx).toBeGreaterThan(-1);
    expect(promoIdx).toBeGreaterThan(nextIdx);
    expect(evIdx).toBeGreaterThan(promoIdx);
    expect(wbSrc).toContain('page="muse"');
    expect(wbSrc).toContain('museAssessment={assessment}');
    expect(wbSrc).toContain('egress={isLookup ? null : egressData}');
    expect(wbSrc).toContain("assessment?.status === 'complete'");
    expect(wbSrc).toContain('checkingRdap');
    expect(wbSrc).toContain('isAddressToolEligibleForPromo');
    expect(wbSrc).toContain('placement="after_result"');
  });
});

// Keep createElement imported cleanly for optional future component render tests
void createElement;
