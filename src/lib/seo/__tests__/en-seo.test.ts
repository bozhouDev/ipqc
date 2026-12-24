import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/en/claude',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { GET as getCliTextEn } from '@/app/api/cli-text/en/route';
import { GET as getCliText } from '@/app/api/cli-text/route';
import EnBrowserFingerprintTestPage, {
  metadata as enBrowserFingerprintMetadata,
} from '@/app/en/browser-fingerprint-test/page';
import EnBrowserFingerprintOgImage from '@/app/en/browser-fingerprint-test/opengraph-image';
import EnBrowserFingerprintTwitterImage from '@/app/en/browser-fingerprint-test/twitter-image';
import { metadata as zhBrowserFingerprintMetadata } from '@/app/browser-fingerprint-test/page';
import EnClaudeOgImage from '@/app/en/claude/opengraph-image';
import EnClaudePage, {
  generateMetadata as generateEnClaudeMetadata,
} from '@/app/en/claude/page';
import EnClaudeTwitterImage from '@/app/en/claude/twitter-image';
import EnHomeOgImage from '@/app/en/opengraph-image';
import { generateMetadata as generateEnHomeMetadata } from '@/app/en/page';
import EnHomeTwitterImage from '@/app/en/twitter-image';
import EnIpBlacklistCheckPage, {
  generateMetadata as generateEnIpBlacklistCheckMetadata,
} from '@/app/en/ip-blacklist-check/page';
import EnIpFraudScorePage, {
  generateMetadata as generateEnIpFraudScoreMetadata,
} from '@/app/en/ip-fraud-score/page';
import EnIpv6TestPage, { metadata as enIpv6TestMetadata } from '@/app/en/ipv6-test/page';
import { generateMetadata as generateZhIpBlacklistCheckMetadata } from '@/app/ip-blacklist-check/page';
import { metadata as zhIpv6TestMetadata } from '@/app/ipv6-test/page';
import sitemap from '@/app/sitemap';
import { EnPageShell } from '@/components/en/EnPageShell';
import { FraudScoreView } from '@/components/tools/AddressTool';
import { FaqAccordion } from '@/components/ui/FaqAccordion';
import {
  buildEnClaudeCheckupModel,
  buildEnEvidenceCards,
  buildEnTerminalDeepCommands,
  deriveEnOfficialStatus,
  EMPTY_MANUAL_CHECKS,
  matchClaudeErrorsLocallyEn,
} from '@/lib/en/claude-checkup-en';
import { formatCliMarkdownCardEn, formatCliReportEn } from '@/lib/en/cli-report-en';
import { EGRESS, makeAssessment, makeVerdict } from '@/lib/ai-page/__tests__/fixtures';
import { makeReport } from '@/lib/purity/__tests__/fixtures';
import { queryIpReport } from '@/lib/server/ip-service';
import { middleware } from '@/middleware';
import type {
  BrowserAuthenticitySignals,
  ClaudeServiceStatusPayload,
  EnvironmentReport,
} from '@/types/ipqc';
import nextConfig from '../../../../next.config';

const require = createRequire(import.meta.url);
const { matchHas } = require('next/dist/shared/lib/router/utils/prepare-destination.js') as {
  matchHas: (
    req: { headers: Record<string, string | undefined> },
    query: Record<string, string | undefined>,
    has?: Array<{ type: string; key?: string; value?: string }>,
    missing?: Array<{ type: string; key?: string; value?: string }>,
  ) => Record<string, string> | false;
};

function collectFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('English SEO & GEO launch (/en & /en/claude)', () => {
  it('/en and /en/claude generateMetadata emit canonical, hreflang, en_US locale, noindex on query state, and reject credential URIs', async () => {
    const enHomeDefault = await generateEnHomeMetadata({
      searchParams: Promise.resolve({}),
    });
    const enHomeTitle =
      typeof enHomeDefault.title === 'object' &&
      enHomeDefault.title &&
      'absolute' in enHomeDefault.title
        ? enHomeDefault.title.absolute
        : enHomeDefault.title;
    expect(String(enHomeTitle)).toContain('IP Purity Check (2026)');
    expect(enHomeDefault.robots).toBeUndefined();
    expect(enHomeDefault.alternates?.canonical).toBe('/en');
    expect(enHomeDefault.alternates?.languages).toEqual({
      en: '/en',
      'zh-CN': '/',
      'x-default': '/',
    });
    expect(enHomeDefault.openGraph?.locale).toBe('en_US');
    expect(enHomeDefault.openGraph?.url).toBe('https://ipqc.cc/en');
    expect((enHomeDefault.twitter as { card?: string } | undefined)?.card).toBe(
      'summary_large_image',
    );

    const enHomeValidLookup = await generateEnHomeMetadata({
      searchParams: Promise.resolve({ ip: '73.158.20.5' }),
    });
    const enHomeLookupTitle =
      typeof enHomeValidLookup.title === 'object' &&
      enHomeValidLookup.title &&
      'absolute' in enHomeValidLookup.title
        ? enHomeValidLookup.title.absolute
        : enHomeValidLookup.title;
    expect(String(enHomeLookupTitle)).toContain('73.158.20.5');
    expect(enHomeValidLookup.robots).toEqual({ index: false, follow: true });
    expect(enHomeValidLookup.alternates?.canonical).toBe('/en');

    const enHomeCredUri = await generateEnHomeMetadata({
      searchParams: Promise.resolve({ ip: 'vless://secret_token@1.1.1.1:443#my-node' }),
    });
    expect(enHomeCredUri.robots).toEqual({ index: false, follow: true });
    expect(enHomeCredUri.alternates?.canonical).toBe('/en');
    const enHomeCredSerialized = JSON.stringify(enHomeCredUri);
    expect(enHomeCredSerialized).not.toContain('secret_token');
    expect(enHomeCredSerialized).not.toContain('vless://');
    expect(enHomeCredSerialized).not.toContain('my-node');

    const enClaudeDefault = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({}),
    });
    const enClaudeTitle =
      typeof enClaudeDefault.title === 'object' &&
      enClaudeDefault.title &&
      'absolute' in enClaudeDefault.title
        ? enClaudeDefault.title.absolute
        : enClaudeDefault.title;
    expect(String(enClaudeTitle)).toContain('Claude IP Check (2026)');
    expect(enClaudeDefault.robots).toBeUndefined();
    expect(enClaudeDefault.alternates?.canonical).toBe('/en/claude');
    expect(enClaudeDefault.alternates?.languages).toEqual({
      en: '/en/claude',
      'zh-CN': '/claude',
      'x-default': '/claude',
    });
    expect(enClaudeDefault.openGraph?.locale).toBe('en_US');
    expect(enClaudeDefault.openGraph?.url).toBe('https://ipqc.cc/en/claude');
    expect((enClaudeDefault.twitter as { card?: string } | undefined)?.card).toBe(
      'summary_large_image',
    );

    const enClaudeIp = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({ ip: '73.158.20.5' }),
    });
    expect(enClaudeIp.robots).toEqual({ index: false, follow: true });
    expect(enClaudeIp.alternates?.canonical).toBe('/en/claude');

    const enClaudeRejected = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({ rejected: '1' }),
    });
    expect(enClaudeRejected.robots).toEqual({ index: false, follow: true });
    expect(enClaudeRejected.alternates?.canonical).toBe('/en/claude');

    const enClaudeCredUri = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({ ip: 'vless://secret_token@1.1.1.1:443#my-node' }),
    });
    expect(enClaudeCredUri.robots).toEqual({ index: false, follow: true });
    const enClaudeCredSerialized = JSON.stringify(enClaudeCredUri);
    expect(enClaudeCredSerialized).not.toContain('secret_token');
    expect(enClaudeCredSerialized).not.toContain('vless://');
    expect(enClaudeCredSerialized).not.toContain('my-node');
  });

  it('next.config beforeFiles rewrites /en only for explicit CLI tools and never matches crawlers/browsers/HTTP libs', async () => {
    const rewrites = await nextConfig.rewrites?.();
    const beforeFiles = Array.isArray(rewrites) ? rewrites : (rewrites?.beforeFiles ?? []);
    const enRule = beforeFiles.find((r) => r.source === '/en');
    expect(enRule).toBeDefined();
    expect(enRule?.destination).toBe('/api/cli-text/en');

    const matches = (ua: string) =>
      Boolean(matchHas({ headers: { 'user-agent': ua } }, {}, enRule?.has, enRule?.missing));

    expect(matches('curl/8.7.1')).toBe(true);
    expect(matches('Wget/1.21.4 (linux-gnu)')).toBe(true);
    expect(matches('HTTPie/3.2.2')).toBe(true);
    expect(matches('xh/0.22.2')).toBe(true);

    const nonCliAgents = [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'OAI-SearchBot/1.0',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)',
      'ClaudeBot/1.0',
      'Go-http-client/2.0',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    ];
    for (const ua of nonCliAgents) {
      expect(matches(ua), `/en rewrite must NOT match ${ua}`).toBe(false);
    }
  });

  it('middleware handles /, /claude, /en, /en/claude without IP or Accept-Language auto-redirects', () => {
    const cleanRoutes = [
      { path: '/', acceptLang: 'en-US,en;q=0.9', cfCountry: 'US' },
      { path: '/claude', acceptLang: 'en-US,en;q=0.9', cfCountry: 'US' },
      { path: '/en', acceptLang: 'zh-CN,zh;q=0.9', cfCountry: 'CN' },
      { path: '/en/claude', acceptLang: 'zh-CN,zh;q=0.9', cfCountry: 'CN' },
    ];
    for (const item of cleanRoutes) {
      const res = middleware(
        new NextRequest(`https://ipqc.cc${item.path}`, {
          headers: {
            'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
            'accept-language': item.acceptLang,
            'cf-ipcountry': item.cfCountry,
          },
        }),
      );
      expect(res.status, `${item.path} must not auto-redirect`).toBe(200);
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('vary')).toBe('User-Agent');
      expect(res.headers.get('x-robots-tag')).toBeNull();
    }

    const cliEnRes = middleware(
      new NextRequest('https://ipqc.cc/en', {
        headers: { 'user-agent': 'curl/8.7.1' },
      }),
    );
    expect(cliEnRes.status).toBe(200);
    expect(cliEnRes.headers.get('vary')).toBe('User-Agent');
    expect(cliEnRes.headers.get('cache-control')).toContain('no-store');
    expect(cliEnRes.headers.get('cache-control')).toContain('private');

    const sanitizeCases = [
      {
        url: 'https://ipqc.cc/?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443',
        expectedLoc: 'https://ipqc.cc/',
      },
      {
        url: 'https://ipqc.cc/en?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443',
        expectedLoc: 'https://ipqc.cc/en',
      },
      {
        url: 'https://ipqc.cc/claude?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443',
        expectedLoc: 'https://ipqc.cc/claude?rejected=1',
      },
      {
        url: 'https://ipqc.cc/en/claude?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443',
        expectedLoc: 'https://ipqc.cc/en/claude?rejected=1',
      },
    ];
    for (const c of sanitizeCases) {
      const res = middleware(
        new NextRequest(c.url, {
          headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
        }),
      );
      expect(res.status, `302 expected for ${c.url}`).toBe(302);
      expect(res.headers.get('location')).toBe(c.expectedLoc);
      expect(res.headers.get('x-robots-tag')).toBe('noindex, follow');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }

    for (const pathItem of ['/', '/claude', '/en', '/en/claude']) {
      const validIpRes = middleware(
        new NextRequest(`https://ipqc.cc${pathItem}?ip=1.1.1.1`, {
          headers: { 'user-agent': 'Googlebot/2.1' },
        }),
      );
      expect(validIpRes.status).toBe(200);
      expect(validIpRes.headers.get('x-robots-tag')).toBe('noindex, follow');
    }
  });

  it('/en and /en/claude opengraph-image and twitter-image return valid PNG > 5000 bytes', async () => {
    const handlers = [
      { name: 'en-home-og', fn: EnHomeOgImage },
      { name: 'en-home-twitter', fn: EnHomeTwitterImage },
      { name: 'en-claude-og', fn: EnClaudeOgImage },
      { name: 'en-claude-twitter', fn: EnClaudeTwitterImage },
    ];
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let homePreview: Buffer | undefined;
    for (const { name, fn } of handlers) {
      const response = await fn();
      expect(response.status, `${name} status`).toBe(200);
      expect(response.headers.get('content-type'), `${name} content-type`).toContain(
        'image/png',
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.byteLength, `${name} byteLength`).toBeGreaterThan(5_000);
      expect(bytes.subarray(0, 8).equals(pngMagic), `${name} PNG magic`).toBe(true);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], name).toEqual([1200, 630]);
      if (name === 'en-home-og') homePreview = bytes;
      if (name === 'en-home-twitter') expect(homePreview?.equals(bytes), name).toBe(true);
    }
  }, 20_000);

  it('sitemap() includes bidirectional hreflang alternates and SiteHeader has EN switcher', () => {
    const entries = sitemap();
    const byUrl = new Map(entries.map((e) => [e.url, e]));

    expect(byUrl.get('https://ipqc.cc')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc',
      en: 'https://ipqc.cc/en',
      'x-default': 'https://ipqc.cc',
    });
    expect(byUrl.get('https://ipqc.cc/en')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc',
      en: 'https://ipqc.cc/en',
      'x-default': 'https://ipqc.cc',
    });
    expect(byUrl.get('https://ipqc.cc/claude')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/claude',
      en: 'https://ipqc.cc/en/claude',
      'x-default': 'https://ipqc.cc/claude',
    });
    expect(byUrl.get('https://ipqc.cc/en/claude')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/claude',
      en: 'https://ipqc.cc/en/claude',
      'x-default': 'https://ipqc.cc/claude',
    });
    expect(byUrl.get('https://ipqc.cc/residential-ip-check')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/residential-ip-check',
      en: 'https://ipqc.cc/en/residential-ip-check',
      'x-default': 'https://ipqc.cc/residential-ip-check',
    });
    expect(byUrl.get('https://ipqc.cc/en/residential-ip-check')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/residential-ip-check',
      en: 'https://ipqc.cc/en/residential-ip-check',
      'x-default': 'https://ipqc.cc/residential-ip-check',
    });
    expect(byUrl.get('https://ipqc.cc/ip-blacklist-check')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/ip-blacklist-check',
      en: 'https://ipqc.cc/en/ip-blacklist-check',
      'x-default': 'https://ipqc.cc/ip-blacklist-check',
    });
    expect(byUrl.get('https://ipqc.cc/en/ip-blacklist-check')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/ip-blacklist-check',
      en: 'https://ipqc.cc/en/ip-blacklist-check',
      'x-default': 'https://ipqc.cc/ip-blacklist-check',
    });
    expect(byUrl.get('https://ipqc.cc/ipv6-test')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/ipv6-test',
      en: 'https://ipqc.cc/en/ipv6-test',
      'x-default': 'https://ipqc.cc/ipv6-test',
    });
    expect(byUrl.get('https://ipqc.cc/en/ipv6-test')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/ipv6-test',
      en: 'https://ipqc.cc/en/ipv6-test',
      'x-default': 'https://ipqc.cc/ipv6-test',
    });
    expect(byUrl.get('https://ipqc.cc/benchmarks')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/benchmarks',
      en: 'https://ipqc.cc/en/benchmarks',
      'x-default': 'https://ipqc.cc/benchmarks',
    });
    expect(byUrl.get('https://ipqc.cc/en/benchmarks')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/benchmarks',
      en: 'https://ipqc.cc/en/benchmarks',
      'x-default': 'https://ipqc.cc/benchmarks',
    });
    expect(byUrl.get('https://ipqc.cc/browser-fingerprint-test')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/browser-fingerprint-test',
      en: 'https://ipqc.cc/en/browser-fingerprint-test',
      'x-default': 'https://ipqc.cc/browser-fingerprint-test',
    });
    expect(byUrl.get('https://ipqc.cc/en/browser-fingerprint-test')?.alternates?.languages).toEqual({
      'zh-CN': 'https://ipqc.cc/browser-fingerprint-test',
      en: 'https://ipqc.cc/en/browser-fingerprint-test',
      'x-default': 'https://ipqc.cc/browser-fingerprint-test',
    });

    const headerSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'layout', 'SiteHeader.tsx'),
      'utf8',
    );
    expect(headerSrc).toContain("pathname.startsWith('/claude') ? '/en/claude' : '/en'");
    expect(headerSrc).toContain(
      "pathname === '/browser-fingerprint-test' ? '/en/browser-fingerprint-test'",
    );
    expect(headerSrc).toContain("pathname === '/residential-ip-check' ? '/en/residential-ip-check'");
    expect(headerSrc).toContain("pathname === '/ip-blacklist-check' ? '/en/ip-blacklist-check'");
    expect(headerSrc).toContain("pathname === '/ipv6-test' ? '/en/ipv6-test'");
    expect(headerSrc).toContain("pathname === '/benchmarks' ? '/en/benchmarks'");
    expect(headerSrc).toContain("'/en/ip-leak-test'");
    expect(headerSrc).toContain("document.documentElement.lang = 'zh-CN'");
    expect(headerSrc).toContain('hrefLang="en"');
    expect(headerSrc).toContain('aria-label="English version"');

    const shellHtml = renderToStaticMarkup(
      React.createElement(EnPageShell, {
        zhHref: '/benchmarks',
        children: React.createElement('div', null, 'body'),
      }),
    );
    expect(shellHtml).toContain('href="/en/benchmarks"');
    expect(shellHtml).toContain('href="/en/browser-fingerprint-test"');
    expect(shellHtml).toContain('id="ipqc-en-tool-menu"');
    const enPrimaryNav = shellHtml.split('aria-label="Primary navigation"')[1].split('id="ipqc-en-tool-menu"')[0];
    const enPrimaryLinks = [...enPrimaryNav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(enPrimaryLinks).toEqual([
      '/en',
      '/en/claude',
      '/en/residential-ip-check',
      '/en/browser-fingerprint-test',
    ]);
    expect(shellHtml).toContain('href="/en/ip-blacklist-check"');
    expect(shellHtml).toContain('href="/en/ip-fraud-score"');
    expect(shellHtml).toContain('href="/en/ipv6-test"');
    expect(shellHtml).toContain('Benchmarks');
    expect(shellHtml).toContain('mailto:contact@ipqc.cc');
    expect(shellHtml.replace(/>中文</g, '><')).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('English CLI text & markdown endpoints (/api/cli-text?lang=en) emit clean English reports with zero CJK or version labels', async () => {
    const offlineReport = await queryIpReport('73.158.20.5', { offlineOnly: true });
    expect(offlineReport).not.toBeNull();

    const ascii = formatCliReportEn(offlineReport!, {
      siteOrigin: 'https://ipqc.cc',
      isExplicitLookup: false,
    });
    expect(ascii).toContain('https://ipqc.cc/en');
    expect(ascii).toContain('https://ipqc.cc/en/claude');
    expect(ascii).toContain('Purity Score:');
    expect(ascii).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(ascii).not.toMatch(/[\u4e00-\u9fff]/);

    const md = formatCliMarkdownCardEn(offlineReport!, 'https://ipqc.cc');
    expect(md).toContain('### IPQC IP Purity Report');
    expect(md).toContain('https://ipqc.cc/en');
    expect(md).toContain('https://ipqc.cc/en/claude');
    expect(md).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(md).not.toMatch(/[\u4e00-\u9fff]/);

    const enCliRes = await getCliText(
      new Request('http://localhost:3000/api/cli-text?lang=en&ip=45.76.1.1', {
        headers: { 'user-agent': 'curl/8.7.1', host: 'ipqc.cc' },
      }),
    );
    expect(enCliRes.status).toBe(200);
    const enCliBody = await enCliRes.text();
    expect(enCliBody).toContain('Target IP   : 45.76.1.1');
    expect(enCliBody).toContain('https://ipqc.cc/en');
    expect(enCliBody).toContain('https://ipqc.cc/en/claude');
    expect(enCliBody).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(enCliBody).not.toMatch(/[\u4e00-\u9fff]/);

    const enRewriteRes = await getCliTextEn(
      new Request('https://ipqc.cc/en?ip=45.76.1.1', {
        headers: { 'user-agent': 'curl/8.7.1', host: 'ipqc.cc' },
      }),
    );
    expect(enRewriteRes.status).toBe(200);
    const enRewriteBody = await enRewriteRes.text();
    expect(enRewriteBody).toContain('Target IP   : 45.76.1.1');
    expect(enRewriteBody).toContain('https://ipqc.cc/en');
    expect(enRewriteBody).not.toMatch(/[\u4e00-\u9fff]/);

    const enBadIpRes = await getCliText(
      new Request(
        'http://localhost:3000/api/cli-text?lang=en&ip=' +
          encodeURIComponent('vless://secret@example.com:443#node'),
        { headers: { 'user-agent': 'curl/8.7.1', host: 'ipqc.cc' } },
      ),
    );
    expect(enBadIpRes.status).toBe(400);
    const enBadBody = await enBadIpRes.text();
    expect(enBadBody).toContain('Invalid IP address parameter');
    expect(enBadBody).not.toContain('secret');
    expect(enBadBody).not.toContain('vless://');
  });

  it('Compliance + zero-CJK scan across src/app/en/**, src/components/en/**, src/lib/en/** finds zero redline or CJK leaks', () => {
    const roots = [
      path.join(process.cwd(), 'src', 'app', 'en'),
      path.join(process.cwd(), 'src', 'components', 'en'),
      path.join(process.cwd(), 'src', 'lib', 'en'),
    ];
    const files = roots.flatMap((dir) => collectFilesRecursive(dir));
    expect(files.length).toBeGreaterThanOrEqual(15);

    const versionRe = /v1\.\d|ai-v\d/i;
    const proxyClientRe =
      /\b(?:clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i;
    const banPromiseRe =
      /guarantee\s+no\s+ban|guaranteed\s+not\s+to\s+be\s+banned|prevent\s+account\s+ban|能用|保证不封|保活/i;
    const cjkRe = /[\u4e00-\u9fff]/;

    // Only the header language switcher label in EnPageShell.tsx and input-key
    // translation maps in formatters.ts / purity-en-view.ts may reference CJK tokens.
    const cjkExemptions = new Set([
      path.normalize('src/components/en/EnPageShell.tsx'),
      path.normalize('src/lib/en/formatters.ts'),
      path.normalize('src/lib/en/purity-en-view.ts'),
    ]);

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.normalize(path.relative(process.cwd(), filePath));
      expect(content, `${rel} must not contain version labels`).not.toMatch(versionRe);
      expect(content, `${rel} must not contain proxy client names`).not.toMatch(proxyClientRe);
      expect(content, `${rel} must not contain ban-immunity phrasing`).not.toMatch(banPromiseRe);

      if (!cjkExemptions.has(rel)) {
        expect(content, `${rel} must contain zero CJK characters`).not.toMatch(cjkRe);
      } else if (rel === path.normalize('src/components/en/EnPageShell.tsx')) {
        // Strip the single header language-switch label '中文' and verify no other CJK exists
        expect(content.replace(/>\s*中文\s*</g, '><')).not.toMatch(cjkRe);
      }
    }
  });

  it('En checkup model: 4-card evidence, 21-item checklist (14+3+4), zero score mutation, safe CLI commands, 6-class local error matcher, zero CJK', () => {
    const cjkRe = /[\u4e00-\u9fff]/;
    const report = makeReport({
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      asnTraffic: {
        humanRatio: 0.91,
        botRatio: 0.09,
        windowDays: 30,
        source: 'Cloudflare Radar',
      },
      subleaseInfo: {
        status: 'native_isp',
        label: '双 ISP 已核实',
        asnOrg: 'Comcast Cable Communications',
        registrantOrg: 'Comcast Cable Communications',
        evidence: '中文详情',
      },
      registry: {
        registry: 'arin',
        status: 'ok',
        handle: 'NET-73-158-0-0-1',
        name: 'COMCAST-73',
        rawType: 'DIRECT ALLOCATION',
        rdapStatus: ['active'],
        range: { start: '73.158.0.0', end: '73.158.255.255' },
        directRegistrant: {
          name: 'Comcast Cable Communications',
          handle: 'CCCS',
          source: 'rdap',
        },
        curatedMatch: null,
        keywordTags: { hosting: [], access: [], static: [] },
        rwhoisHint: false,
        officialUrl: 'https://rdap.arin.net',
      },
      neighbor: {
        cidr24: '73.158.20.0/24',
        flaggedCount: 1,
        highConfidenceCount: 0,
        ratio: 0.01,
        level: 'low',
        summary: '中文邻居摘要',
        source: 'ipsum',
      },
    });
    const browserSignals: BrowserAuthenticitySignals = {
      geolocationPermission: 'prompt',
      webdriver: false,
      headlessHints: ['中文提示'],
      platformConsistency: 'consistent',
      platformMismatchDetail: '中文不一致说明',
      osLabel: 'macOS',
      browserLabel: 'Chrome',
      cookieEnabled: true,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      webglRenderer: 'Apple M2',
      canvasHash: 'a1b2',
      webglHash: 'c3d4',
      canvasConsistent: true,
      audioConsistent: true,
      webgpuInfo: null,
    };
    const environment: EnvironmentReport = {
      status: 'ok',
      consistencyScore: 95,
      chineseTraceLevel: 'low',
      headline: '环境一致',
      items: [],
      suggestions: [],
      timezoneAlignment: {
        status: 'aligned',
        browserTimezone: 'America/Los_Angeles',
        exitTimezone: 'America/Los_Angeles',
        browserOffsetMinutes: -480,
        exitOffsetMinutes: -480,
        offsetDiffMinutes: 0,
        isChinaMainlandTimezone: false,
        summary: '中文时区一致',
        recommendation: null,
      },
      chineseBrowserSignals: [
        {
          id: 'chinese_fonts',
          label: '中文字体',
          state: 'matched',
          summary: '匹配',
          detail: '中文细节',
          method: 'Canvas',
        },
      ],
      latencyMs: 10,
    };

    const cards = buildEnEvidenceCards({
      report,
      browserSignals,
      isScanning: false,
      maskIp: true,
    });
    expect(cards).toHaveLength(4);
    expect(cards.map((c) => c.id)).toEqual(['radar', 'rdap', 'neighbor', 'fingerprint']);
    expect(cards.find((c) => c.id === 'rdap')?.href).toBe('#faq-dual-isp');
    expect(JSON.stringify(cards)).not.toMatch(cjkRe);

    const assessment = makeAssessment({
      score: 78,
      checks: [
        { key: 'region', title: 'Region', status: 'pass', currentValue: 'US', recommendedValue: '', detail: '' },
        { key: 'ip_reputation', title: 'IP', status: 'pass', currentValue: 'Clean', recommendedValue: '', detail: '' },
        { key: 'routing_parity', title: 'Parity', status: 'pass', currentValue: 'Aligned', recommendedValue: '', detail: '' },
        { key: 'dns_leak', title: 'DNS', status: 'pass', currentValue: 'Aligned', recommendedValue: '', detail: '' },
        { key: 'webrtc_leak', title: 'WebRTC', status: 'pass', currentValue: 'Clean', recommendedValue: '', detail: '' },
        { key: 'ipv6_stack', title: 'IPv6', status: 'pass', currentValue: 'None', recommendedValue: '', detail: '' },
        { key: 'locale_timezone', title: 'Timezone', status: 'pass', currentValue: 'Aligned', recommendedValue: '', detail: '' },
        { key: 'browser_integrity', title: 'Browser', status: 'pass', currentValue: 'Clean', recommendedValue: '', detail: '' },
        { key: 'ip_stability', title: 'Stability', status: 'pass', currentValue: 'Steady', recommendedValue: '', detail: '' },
      ],
    });
    const scoreBefore = assessment.score;
    const verdict = makeVerdict();

    const okStatusPayload: ClaudeServiceStatusPayload = {
      ok: true,
      sourceUrl: 'https://status.claude.com',
      fetchedAt: '2026-12-11T08:00:00Z',
      officialUpdatedAt: '2026-12-11T08:00:00Z',
      indicator: 'none',
      description: 'All Systems Operational',
      components: [
        {
          id: '1',
          name: 'claude.ai',
          status: 'operational',
          statusLabel: '正常',
          knownStatus: true,
          updatedAt: null,
          group: false,
        },
      ],
      incidents: [],
      maintenances: [],
      cached: false,
    };
    const statusSummary = deriveEnOfficialStatus(okStatusPayload, false);
    expect(JSON.stringify(statusSummary)).not.toMatch(cjkRe);

    const modelA = buildEnClaudeCheckupModel({
      report,
      siteIp: report.ip,
      assessment,
      verdict,
      egress: EGRESS,
      environment,
      browserSignals,
      drift: {
        kind: 'country',
        soft: true,
        text: '换国家了',
        ariaLabel: '中文标题',
        title: '中文提示',
        agoBucket: '1-24h',
        interactive: true,
      },
      statusView: statusSummary,
      statusLoading: false,
      cliLinkage: {
        status: 'matched',
        browserIp: report.ip,
        cliIp: '203.0.113.16',
        egressRelation: 'exact',
        checkedAt: 1_700_000_000_000,
      },
      cliDeep: {
        anthropicIp: '203.0.113.16',
        anthropicLoc: 'US',
        anthropicColo: 'LAX',
        noproxyIp: '198.51.100.240',
        noproxyCountryCode: 'CN',
        noproxyCountryName: '中国',
        cliIpv6: null,
        proxyEnvNames: ['HTTPS_PROXY', 'NO_PROXY'],
        noProxyHasLocalhost: false,
        baseUrlIsOfficial: true,
        reportedAt: '2026-12-11T08:00:00Z',
      },
      mobileSync: {
        mobileIp: '45.76.9.22',
        mobileCountry: '美国',
        mobileCountryCode: 'US',
        mobileIpType: '住宅家宽',
        mobileClaudeIp: '45.76.9.22',
        mobileClaudeCountry: 'US',
        mobileClaudeColo: 'SJC',
        mobileHitAt: '2026-12-11T08:00:00Z',
      },
      manualChecks: { ...EMPTY_MANUAL_CHECKS },
      maskIp: true,
      isScanning: false,
    });

    expect(modelA.autoRows).toHaveLength(14);
    expect(modelA.autoMeasuredCount).toBe(14);
    expect(modelA.interactiveRows).toHaveLength(3);
    expect(modelA.interactiveDoneCount).toBe(3);
    expect(modelA.coverageTotal).toBe(21);
    expect(modelA.coverageDone).toBe(14 + 3 + 0);
    expect(JSON.stringify(modelA)).not.toMatch(cjkRe);
    expect(assessment.score).toBe(scoreBefore);

    const modelAllManual = buildEnClaudeCheckupModel({
      report,
      siteIp: report.ip,
      assessment,
      verdict,
      egress: EGRESS,
      environment,
      browserSignals,
      drift: null,
      statusView: statusSummary,
      statusLoading: false,
      cliLinkage: null,
      cliDeep: null,
      mobileSync: null,
      manualChecks: {
        kill_switch: true,
        browser_profile: true,
        extensions: true,
        mobile_vpn: true,
      },
      maskIp: false,
      isScanning: false,
    });
    expect(modelAllManual.manualDoneCount).toBe(4);
    expect(modelAllManual.coverageDone).toBe(14 + 0 + 4);
    expect(assessment.score).toBe(scoreBefore);

    const cmds = buildEnTerminalDeepCommands('https://ipqc.cc', 'abcd1234');
    expect(cmds.ipqcCli).toContain('ipqc-cli --link abcd1234');
    expect(cmds.unix).not.toMatch(/curl[^|\n]*\|\s*(?:ba)?sh/i);
    expect(cmds.powershell).not.toMatch(/iex\b|Invoke-Expression/i);
    for (const line of cmds.unix.split('\n')) {
      if (/--noproxy/i.test(line)) {
        expect(line).not.toMatch(/anthropic\.com|claude\.ai/i);
      }
    }
    for (const line of cmds.powershell.split('\n')) {
      if (/-NoProxy/i.test(line)) {
        expect(line).not.toMatch(/anthropic\.com|claude\.ai/i);
      }
    }
    expect(JSON.stringify(cmds)).not.toMatch(cjkRe);

    const errorCases = [
      { id: 'region403', sample: 'HTTP 403 Forbidden request not allowed' },
      { id: 'limit429', sample: 'Error 429: message limit rate limit reached' },
      { id: 'oauth', sample: 'OAuth callback failed to connect to localhost:54545' },
      { id: 'captcha', sample: 'Cloudflare Turnstile Verify you are human error 1020' },
      { id: 'cli', sample: 'Claude Code CLI ECONNRESET unable to connect' },
      { id: 'disabled', sample: 'Your account has been disabled after review' },
    ];
    for (const errCase of errorCases) {
      const matched = matchClaudeErrorsLocallyEn(errCase.sample, {
        phase: 'ready',
        isScanning: false,
        assessment,
        verdict,
        report,
        statusView: statusSummary,
        statusLoading: false,
        cliDeep: {
          anthropicIp: '203.0.113.16',
          anthropicLoc: 'US',
          anthropicColo: 'LAX',
          noproxyIp: null,
          noproxyCountryCode: null,
          noproxyCountryName: null,
          cliIpv6: null,
          proxyEnvNames: ['HTTPS_PROXY', 'NO_PROXY'],
          noProxyHasLocalhost: false,
          baseUrlIsOfficial: true,
          reportedAt: '2026-12-11T08:00:00Z',
        },
        maskIp: true,
      });
      const card = matched.find((m) => m.id === errCase.id);
      expect(card, `Expected error card for ${errCase.id}`).toBeDefined();
      expect(JSON.stringify(matched)).not.toMatch(cjkRe);
      if (errCase.id === 'limit429') {
        expect(card?.emptySignalNote?.toLowerCase()).toContain('reverse triage');
      }
      if (errCase.id === 'oauth') {
        expect(card?.signals.some((s) => s.label.includes('NO_PROXY'))).toBe(true);
      }
    }
  });

  it('/en/claude?m= metadata and middleware emit noindex/no-store without echoing invalid tokens, leaving clean /en/claude indexable', async () => {
    const validMeta = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({ m: 'abcd1234' }),
    });
    expect(validMeta.robots).toEqual({ index: false, follow: true });
    expect(validMeta.alternates?.canonical).toBe('/en/claude');

    const badToken = 'bad<script>alert(1)</script>';
    const badMeta = await generateEnClaudeMetadata({
      searchParams: Promise.resolve({ m: badToken }),
    });
    expect(badMeta.robots).toEqual({ index: false, follow: true });
    expect(badMeta.alternates?.canonical).toBe('/en/claude');
    const serializedBadMeta = JSON.stringify(badMeta);
    expect(serializedBadMeta).not.toContain('bad<script>');
    expect(serializedBadMeta).not.toContain('alert(1)');

    const mRes = middleware(
      new NextRequest('https://ipqc.cc/en/claude?m=abcd1234', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(mRes.status).toBe(200);
    expect(mRes.headers.get('cache-control')).toBe('no-store');
    expect(mRes.headers.get('x-robots-tag')).toBe('noindex, follow');

    const cleanRes = middleware(
      new NextRequest('https://ipqc.cc/en/claude', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(cleanRes.status).toBe(200);
    expect(cleanRes.headers.get('cache-control')).toBeNull();
    expect(cleanRes.headers.get('x-robots-tag')).toBeNull();
  });

  it('EnClaudePage SSR markup keeps workbench chrome out of SSR, renders 9 FAQs matching FAQPage JSON-LD, and switches to EnMobileSyncView on ?m=', async () => {
    const defaultEl = await EnClaudePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(defaultEl);

    // Zero interactive workbench tabs or paste textarea in SSR HTML
    expect(html).not.toContain('qc-wb');
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('ipqc-cli --link');

    // All 3 required FAQ anchor IDs exist in SSR DOM
    expect(html).toContain('id="faq-dual-isp"');
    expect(html).toContain('id="faq-basis"');
    expect(html).toContain('id="faq-claude-code-timezone"');
    expect(html).toContain('https://www.anthropic.com/legal/supported-regions');
    expect(html).toContain('https://status.claude.com');
    expect(html).toContain('https://support.claude.com/');

    // Parse FAQPage JSON-LD and verify 9 FAQs match rendered FAQ accordion items verbatim
    const jsonLdMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(jsonLdMatches.length).toBeGreaterThanOrEqual(1);
    const graphJson = JSON.parse(
      jsonLdMatches[0][1].replace(/\\u003c/g, '<'),
    ) as { '@graph': Array<Record<string, unknown>> };
    const faqNode = graphJson['@graph'].find((n) => n['@type'] === 'FAQPage') as {
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
    };
    const webAppNode = graphJson['@graph'].find((n) => n['@type'] === 'WebApplication') as {
      featureList: string[];
    };
    expect(webAppNode.featureList.length).toBeGreaterThanOrEqual(6);
    expect(faqNode.mainEntity).toHaveLength(9);

    const faqItemCount = (html.match(/data-faq-index=/g) ?? []).length;
    expect(faqItemCount).toBe(9);
    const decodedHtml = html
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    for (const entry of faqNode.mainEntity) {
      expect(decodedHtml).toContain(entry.name);
      expect(decodedHtml).toContain(entry.acceptedAnswer.text);
    }

    // Zero Chinese outside the header '中文' toggle
    const cjkRe = /[\u4e00-\u9fff]/;
    const htmlWithoutLangToggle = html.replace(/>中文</g, '><');
    expect(htmlWithoutLangToggle).not.toMatch(cjkRe);

    // Ensure EN_CLAUDE_FAQS never attaches sources/updatedAt (which trigger Chinese labels in shared FaqAccordion)
    // and verify expanded #faq-basis & #faq-claude-code-timezone render with zero CJK characters
    const enClaudePageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'en', 'claude', 'page.tsx'),
      'utf8',
    );
    const faqsBlock = enClaudePageSrc.slice(
      enClaudePageSrc.indexOf('const EN_CLAUDE_FAQS'),
      enClaudePageSrc.indexOf('const CLAUDE_JSON_LD'),
    );
    expect(faqsBlock).not.toMatch(/\bsources\s*:/);
    expect(faqsBlock).not.toMatch(/\bupdatedAt\s*:/);

    const faqItemsForExpand = faqNode.mainEntity.map((entry, idx) => ({
      id: idx === 4 ? 'faq-dual-isp' : idx === 7 ? 'faq-basis' : idx === 8 ? 'faq-claude-code-timezone' : `faq-${idx}`,
      q: entry.name,
      a: entry.acceptedAnswer.text,
    }));
    const expandedBasisHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        items: faqItemsForExpand,
        defaultOpenId: 'faq-basis',
      }),
    );
    expect(expandedBasisHtml).toContain('data-open="true"');
    expect(expandedBasisHtml).not.toMatch(cjkRe);

    const expandedTzHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        items: faqItemsForExpand,
        defaultOpenId: 'faq-claude-code-timezone',
      }),
    );
    expect(expandedTzHtml).toContain('data-open="true"');
    expect(expandedTzHtml).not.toMatch(cjkRe);

    // Valid ?m= renders EnMobileSyncView cleanly without main workbench/guide
    const mobileEl = await EnClaudePage({
      searchParams: Promise.resolve({ m: 'AbCd1234' }),
    });
    const mobileHtml = renderToStaticMarkup(mobileEl);
    expect(mobileHtml).toContain('Mobile Claude Exit Check');
    expect(mobileHtml).not.toContain('id="guide"');
    expect(mobileHtml).not.toContain('Invalid or Missing Sync Link');

    // Invalid ?m= renders EnMobileSyncView invalid state and never echoes raw input
    const badMobileEl = await EnClaudePage({
      searchParams: Promise.resolve({ m: 'bad<script>alert(1)</script>' }),
    });
    const badMobileHtml = renderToStaticMarkup(badMobileEl);
    expect(badMobileHtml).toContain('Invalid or Missing Sync Link');
    expect(badMobileHtml).not.toContain('alert(1)');
    expect(badMobileHtml).not.toContain('bad&lt;script&gt;');
  });

  it('/en/ipv6-test emits bidirectional hreflang, canonical, JSON-LD, internal EN links, zh switcher, and complies with redlines', () => {
    expect(enIpv6TestMetadata.alternates?.canonical).toBe('/en/ipv6-test');
    expect(enIpv6TestMetadata.alternates?.languages).toEqual({
      'zh-CN': '/ipv6-test',
      en: '/en/ipv6-test',
      'x-default': '/ipv6-test',
    });
    expect(enIpv6TestMetadata.openGraph?.locale).toBe('en_US');
    expect(enIpv6TestMetadata.openGraph?.url).toBe('https://ipqc.cc/en/ipv6-test');

    expect(zhIpv6TestMetadata.alternates?.canonical).toBe('/ipv6-test');
    expect(zhIpv6TestMetadata.alternates?.languages).toEqual({
      'zh-CN': '/ipv6-test',
      en: '/en/ipv6-test',
      'x-default': '/ipv6-test',
    });

    const html = renderToStaticMarkup(React.createElement(EnIpv6TestPage));
    expect(html).toContain('href="/ipv6-test"');
    expect(html).toContain('href="/en"');
    expect(html).toContain('href="/en/ip-leak-test"');
    expect(html).toContain('href="/en/residential-ip-check"');
    expect(html).toContain('href="/en/claude"');

    const schemas = [
      ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
    ].map((match) => JSON.parse(match[1]));
    expect(schemas.some((s) => s['@type'] === 'BreadcrumbList')).toBe(true);
    expect(schemas.some((s) => s['@type'] === 'WebApplication' && s.url === 'https://ipqc.cc/en/ipv6-test')).toBe(true);
    expect(schemas.some((s) => s['@type'] === 'FAQPage')).toBe(true);

    const htmlWithoutLangToggle = html.replace(/>中文</g, '><');
    expect(htmlWithoutLangToggle).not.toMatch(/[\u4e00-\u9fff]/);
    expect(htmlWithoutLangToggle).not.toMatch(/\b(?:ad-free|no ads|kyc)\b/i);
    expect(htmlWithoutLangToggle).not.toMatch(
      /\b(?:clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i,
    );
  });

  it('/en/ip-blacklist-check emits bidirectional hreflang, canonical, ?ip= noindex, JSON-LD, replay block, internal EN links, and complies with redlines', async () => {
    const enMeta = await generateEnIpBlacklistCheckMetadata({
      searchParams: Promise.resolve({}),
    });
    expect(enMeta.robots).toBeUndefined();
    expect(enMeta.alternates?.canonical).toBe('/en/ip-blacklist-check');
    expect(enMeta.alternates?.languages).toEqual({
      'zh-CN': '/ip-blacklist-check',
      en: '/en/ip-blacklist-check',
      'x-default': '/ip-blacklist-check',
    });
    expect(enMeta.openGraph?.locale).toBe('en_US');
    expect(enMeta.openGraph?.url).toBe('https://ipqc.cc/en/ip-blacklist-check');

    const enWithIpMeta = await generateEnIpBlacklistCheckMetadata({
      searchParams: Promise.resolve({ ip: '1.1.1.1' }),
    });
    expect(enWithIpMeta.robots).toEqual({ index: false, follow: true });
    expect(enWithIpMeta.alternates?.canonical).toBe('/en/ip-blacklist-check');

    const zhMeta = await generateZhIpBlacklistCheckMetadata({
      searchParams: Promise.resolve({}),
    });
    expect(zhMeta.alternates?.canonical).toBe('/ip-blacklist-check');
    expect(zhMeta.alternates?.languages).toEqual({
      'zh-CN': '/ip-blacklist-check',
      en: '/en/ip-blacklist-check',
      'x-default': '/ip-blacklist-check',
    });

    const el = await EnIpBlacklistCheckPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(el);
    expect(html).toContain('href="/ip-blacklist-check"');
    expect(html).toContain('href="/en"');
    expect(html).toContain('href="/en/residential-ip-check"');
    expect(html).toContain('href="/en/ip-leak-test"');
    expect(html).toContain('href="/en/ipv6-test"');
    expect(html).toContain('data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('https://check.spamhaus.org/');
    expect(html).toContain('/api/version');
    expect(html).toContain('Spamhaus PBL');

    const schemas = [
      ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
    ].map((match) => JSON.parse(match[1]));
    expect(schemas.some((s) => s['@type'] === 'BreadcrumbList')).toBe(true);
    expect(
      schemas.some(
        (s) => s['@type'] === 'WebApplication' && s.url === 'https://ipqc.cc/en/ip-blacklist-check',
      ),
    ).toBe(true);
    expect(schemas.some((s) => s['@type'] === 'FAQPage')).toBe(true);

    const htmlWithoutLangToggle = html.replace(/>中文</g, '><');
    expect(htmlWithoutLangToggle).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);
    expect(htmlWithoutLangToggle).not.toMatch(/\b(?:ad-free|no-ads|no ads|kyc)\b/i);
    expect(htmlWithoutLangToggle).not.toMatch(
      /\b(?:clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i,
    );
  });

  it('/en/ip-fraud-score emits canonical, ?ip= noindex, 1:1 FAQPage JSON-LD, zhHref to /, sample chips, FraudScoreView ledger, and complies with redlines', async () => {
    const enMeta = await generateEnIpFraudScoreMetadata({
      searchParams: Promise.resolve({}),
    });
    expect(enMeta.robots).toBeUndefined();
    expect(enMeta.alternates?.canonical).toBe('/en/ip-fraud-score');
    expect(enMeta.alternates?.languages).toBeUndefined();
    expect(enMeta.openGraph?.locale).toBe('en_US');
    expect(enMeta.openGraph?.url).toBe('https://ipqc.cc/en/ip-fraud-score');
    expect(String(enMeta.title)).toContain('IP Fraud Score Check');

    const enWithIpMeta = await generateEnIpFraudScoreMetadata({
      searchParams: Promise.resolve({ ip: '52.95.110.1' }),
    });
    expect(enWithIpMeta.robots).toEqual({ index: false, follow: true });
    expect(enWithIpMeta.alternates?.canonical).toBe('/en/ip-fraud-score');

    const mwWithIp = middleware(
      new NextRequest('https://ipqc.cc/en/ip-fraud-score?ip=52.95.110.1', {
        headers: { 'user-agent': 'Googlebot/2.1' },
      }),
    );
    expect(mwWithIp.status).toBe(200);
    expect(mwWithIp.headers.get('x-robots-tag')).toBe('noindex, follow');

    const el = await EnIpFraudScorePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(el);
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/en"');
    expect(html).toContain('href="/en/ip-blacklist-check"');
    expect(html).toContain('href="/en/residential-ip-check"');
    expect(html).toContain('href="/en/ip-leak-test"');
    expect(html).toContain('href="/en/ipv6-test"');
    expect(html).toContain('href="/en/benchmarks"');
    expect(html).toContain('data-nosnippet="true" data-replay-block=""');
    expect(html).toContain('52.95.110.1');
    expect(html).toContain('146.70.116.1');
    expect(html).toContain('1.1.1.1');

    const schemas = [
      ...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g),
    ].map((match) => JSON.parse(match[1]));
    expect(schemas.some((s) => s['@type'] === 'BreadcrumbList')).toBe(true);
    expect(
      schemas.some(
        (s) => s['@type'] === 'WebApplication' && s.url === 'https://ipqc.cc/en/ip-fraud-score',
      ),
    ).toBe(true);
    const faqSchema = schemas.find((s) => s['@type'] === 'FAQPage') as {
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
    };
    expect(faqSchema.mainEntity).toHaveLength(6);
    expect(new Set(faqSchema.mainEntity.map((item) => item.name)).size).toBe(6);

    const decodedHtml = html
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    for (const item of faqSchema.mainEntity) {
      expect(decodedHtml).toContain(item.name);
      expect(decodedHtml).toContain(item.acceptedAnswer.text);
    }

    const htmlWithoutLangToggle = html.replace(/>中文</g, '><');
    expect(htmlWithoutLangToggle).not.toMatch(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);
    expect(htmlWithoutLangToggle).not.toMatch(/\bv1\.\d+\b|\bai-v\d+\b/i);
    expect(htmlWithoutLangToggle).not.toMatch(/\b(?:ad-free|no-ads|no ads|kyc)\b/i);
    expect(htmlWithoutLangToggle).not.toMatch(
      /\b(?:clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i,
    );
    expect(htmlWithoutLangToggle).not.toMatch(
      /guarantee\s+no\s+ban|guaranteed\s+not\s+to\s+be\s+banned|prevent\s+account\s+ban|never\s+banned/i,
    );

    // Verify FraudScoreView renders 0-100 risk score, risk floor, PBL +0 exemption, and insufficient evidence cleanly with 0 CJK
    const dcReport = makeReport({
      ip: '52.95.110.1',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      flags: {
        isTor: false,
        isVpn: false,
        isProxy: false,
        isDatacenter: true,
        isMobile: false,
        isAbuser: false,
        isBot: false,
        isRelay: false,
        isBogon: false,
        ipsumHits: 0,
        inBitwire: false,
        cloudProvider: 'Amazon AWS',
      },
      score: {
        value: 85,
        grade: 'clean',
        label: '纯净',
        riskScore: 15,
        verdict: '干净',
        insufficientEvidence: false,
        evidenceCount: 5,
        baseScore: 100,
        appliedCap: null,
        breakdown: [
          {
            id: 'datacenter_type',
            label: '数据中心/机房',
            reason: '机房属性',
            delta: -15,
            source: 'detect-radar',
            severity: 'low',
            category: 'type',
          },
          {
            id: 'realtime_dnsbl_policy_notice',
            label: 'Spamhaus PBL',
            reason: '策略提示',
            delta: 0,
            source: 'Unbound Live DNSBL',
            severity: 'info',
            category: 'reputation',
          },
        ],
      },
    });
    const dcHtml = renderToStaticMarkup(
      React.createElement(FraudScoreView, { report: dcReport, maskIp: true }),
    );
    expect(dcHtml).toContain('15');
    expect(dcHtml).toContain('Low Risk · 11–20');
    expect(dcHtml).toContain('85 / 100');
    expect(dcHtml).toContain('+15 risk');
    expect(dcHtml).toContain('+0 risk (Exempt / Info)');
    expect(dcHtml).not.toMatch(/[\u4e00-\u9fff]/);

    const vpnReport = makeReport({
      ip: '146.70.116.1',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      flags: {
        isTor: false,
        isVpn: true,
        isProxy: false,
        isDatacenter: true,
        isMobile: false,
        isAbuser: false,
        isBot: false,
        isRelay: false,
        isBogon: false,
        ipsumHits: 0,
        inBitwire: false,
        vpnProvider: 'Mullvad',
      },
      score: {
        value: 54,
        grade: 'mild_risk',
        label: '偏杂',
        riskScore: 46,
        verdict: '偏杂',
        insufficientEvidence: false,
        evidenceCount: 5,
        baseScore: 100,
        appliedCap: { cap: 58, reason: '商业 VPN 上限', source: 'VPN Lists' },
        breakdown: [
          {
            id: 'vpn_confirmed',
            label: '商业 VPN',
            reason: 'VPN 出口',
            delta: -26,
            cap: 58,
            source: 'VPN Lists',
            severity: 'high',
            category: 'anonymizer',
          },
          {
            id: 'datacenter_type',
            label: '数据中心/机房',
            reason: '机房属性',
            delta: -15,
            source: 'detect-radar',
            severity: 'low',
            category: 'type',
          },
          {
            id: 'broadcast_ip',
            label: '广播 IP',
            reason: '跨区广播',
            delta: -5,
            source: 'RIR',
            severity: 'low',
            category: 'origin',
          },
        ],
      },
    });
    const vpnHtml = renderToStaticMarkup(
      React.createElement(FraudScoreView, { report: vpnReport, maskIp: true }),
    );
    expect(vpnHtml).toContain('46');
    expect(vpnHtml).toContain('Moderate Risk · 36–50');
    expect(vpnHtml).toContain('Min risk floor &gt;= 42');
    expect(vpnHtml).toContain('+26 risk');
    expect(vpnHtml).not.toMatch(/[\u4e00-\u9fff]/);

    const insufficientReport = makeReport({
      score: {
        value: null,
        grade: 'insufficient',
        label: '证据不足',
        riskScore: null,
        verdict: '证据不足',
        insufficientEvidence: true,
        evidenceCount: 1,
        baseScore: 100,
        appliedCap: null,
        breakdown: [
          {
            id: 'insufficient_evidence',
            label: '证据不足',
            reason: '独立源不足',
            delta: 0,
            source: 'IPQC',
            severity: 'info',
            category: 'reputation',
          },
        ],
      },
    });
    const insuffHtml = renderToStaticMarkup(
      React.createElement(FraudScoreView, { report: insufficientReport, maskIp: true }),
    );
    expect(insuffHtml).toContain('Not Scored');
    expect(insuffHtml).toContain('Insufficient Evidence');
    expect(insuffHtml).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('/en/browser-fingerprint-test emits bidirectional hreflang, canonical, JSON-LD, eye-free OG/Twitter PNGs, zero CJK in SSR, and zh switcher', async () => {
    expect(enBrowserFingerprintMetadata.alternates?.canonical).toBe('/en/browser-fingerprint-test');
    expect(enBrowserFingerprintMetadata.alternates?.languages).toEqual({
      en: '/en/browser-fingerprint-test',
      'zh-CN': '/browser-fingerprint-test',
      'x-default': '/browser-fingerprint-test',
    });
    expect(zhBrowserFingerprintMetadata.alternates?.canonical).toBe('/browser-fingerprint-test');
    expect(zhBrowserFingerprintMetadata.alternates?.languages).toEqual({
      'zh-CN': '/browser-fingerprint-test',
      en: '/en/browser-fingerprint-test',
      'x-default': '/browser-fingerprint-test',
    });
    expect(enBrowserFingerprintMetadata.openGraph?.locale).toBe('en_US');

    const html = renderToStaticMarkup(React.createElement(EnBrowserFingerprintTestPage));
    expect(html).toContain('href="/browser-fingerprint-test"');
    expect(html).toContain('What Websites See');
    expect(html).toContain('Browser Fingerprint Test');
    expect(html).toContain('FAQPage');
    expect(html).toContain('href="/en/ip-leak-test"');
    expect(html).toContain('href="/en/residential-ip-check"');
    expect(html.replace(/>中文</g, '><')).not.toMatch(/[\u4e00-\u9fff]/);

    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const fn of [EnBrowserFingerprintOgImage, EnBrowserFingerprintTwitterImage]) {
      const res = await fn();
      expect(res.status).toBe(200);
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(5_000);
      expect(bytes.subarray(0, 8).equals(pngMagic)).toBe(true);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
    }
  });
});
