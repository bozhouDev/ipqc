import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { NextRequest } from 'next/server';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

let mockPathname = '/';
vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import CardOgImage from '@/app/card/opengraph-image';
import CardTwitterImage from '@/app/card/twitter-image';
import ChatGptOgImage from '@/app/chatgpt/opengraph-image';
import ChatGptTwitterImage from '@/app/chatgpt/twitter-image';
import CodexOgImage from '@/app/codex/opengraph-image';
import CodexPage, { generateMetadata as generateCodexMetadata } from '@/app/codex/page';
import CodexTwitterImage from '@/app/codex/twitter-image';
import ClaudeOgImage from '@/app/claude/opengraph-image';
import ClaudeTwitterImage from '@/app/claude/twitter-image';
import CliOgImage from '@/app/cli/opengraph-image';
import CliTwitterImage from '@/app/cli/twitter-image';
import GeminiOgImage from '@/app/gemini/opengraph-image';
import GeminiTwitterImage from '@/app/gemini/twitter-image';
import MuseOgImage from '@/app/muse/opengraph-image';
import MuseTwitterImage from '@/app/muse/twitter-image';
import GuideBackboneOgImage from '@/app/guides/fake-residential-backbone-ip/opengraph-image';
import { metadata as guideBackboneMetadata } from '@/app/guides/fake-residential-backbone-ip/page';
import GuideBackboneTwitterImage from '@/app/guides/fake-residential-backbone-ip/twitter-image';
import GoogleUnusualTrafficGuidePage, {
  metadata as googleUnusualTrafficMetadata,
} from '@/app/guides/google-unusual-traffic-check/page';
import ClaudeKycVerificationGuidePage, {
  metadata as claudeKycMetadata,
} from '@/app/guides/claude-kyc-verification/page';
import HomeOgImage from '@/app/opengraph-image';
import HomeTwitterImage from '@/app/twitter-image';
import { metadata as aboutMetadata } from '@/app/about/page';
import HomePage, { generateMetadata as generateHomeMetadata } from '@/app/page';
import ChangelogPage, { metadata as changelogMetadata } from '@/app/changelog/page';
import { generateMetadata as generateCorrectionsMetadata } from '@/app/corrections/page';
import { metadata as methodologyMetadata } from '@/app/methodology/page';
import { metadata as privacyMetadata } from '@/app/privacy/page';
import { metadata as termsMetadata } from '@/app/terms/page';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { SiteHeader } from '@/components/layout/SiteHeader';
import { UiProvider } from '@/components/layout/ToastProvider';
import { ChatGptSignalTable } from '@/components/seo/ChatGptSignalTable';
import { ClaudeCheckFlowDiagram } from '@/components/seo/ClaudeCheckFlowDiagram';
import { CodexSignalTable } from '@/components/seo/CodexSignalTable';
import { GeminiDualTrackTable } from '@/components/seo/GeminiDualTrackTable';
import { JsonLd } from '@/components/seo/JsonLd';
import { ScoringPipelineDiagram } from '@/components/seo/ScoringPipelineDiagram';
import { FaqAccordion } from '@/components/ui/FaqAccordion';
import { BACKBONE_TRANSIT_ASNS } from '@/lib/datasets/asn-classify';
import {
  GEMINI_API_UNSUPPORTED_COUNTRIES,
  GEMINI_APP_UNSUPPORTED_COUNTRIES,
} from '@/lib/probes/ai-platforms';
import { AI_RISK_PLATFORM_WEIGHTS, AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import { SCORING_CONSTANTS, SCORING_TIERS } from '@/lib/scoring/rules-metadata';
import {
  SITE_ENTITY_GRAPH,
  SITE_ORGANIZATION_NODE,
  SITE_WEBSITE_NODE,
} from '@/lib/seo/site-schema';
import { config as middlewareConfig, middleware, withLocaleHeader } from '@/middleware';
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

describe('SEO foundation: sitemap, robots, middleware, rewrites, JsonLd, FaqAccordion, llms.txt', () => {
  it('sitemap() emits canonical static URLs with stable lastModified and no ?ip=', () => {
    const entries = sitemap();
    expect(entries).toHaveLength(43);

    const expected = [
      { url: 'https://ipqc.cc', priority: 1.0, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/claude', priority: 0.9, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/en', priority: 0.9, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/en/claude', priority: 0.9, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/network-boost', priority: 0.85, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/browser-fingerprint-test', priority: 0.85, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/en/browser-fingerprint-test', priority: 0.85, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/chatgpt', priority: 0.8, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/codex', priority: 0.85, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/gemini', priority: 0.8, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/cli', priority: 0.8, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/card', priority: 0.7, changeFrequency: 'weekly' },
      {
        url: 'https://ipqc.cc/guides/fake-residential-backbone-ip',
        priority: 0.7,
        changeFrequency: 'monthly',
      },
      {
        url: 'https://ipqc.cc/guides/ip-purity-score-levels',
        priority: 0.7,
        changeFrequency: 'monthly',
      },
      {
        url: 'https://ipqc.cc/guides/claude-stability-layers',
        priority: 0.7,
        changeFrequency: 'monthly',
      },
      {
        url: 'https://ipqc.cc/guides/google-unusual-traffic-check',
        priority: 0.7,
        changeFrequency: 'monthly',
      },
      {
        url: 'https://ipqc.cc/guides/claude-kyc-verification',
        priority: 0.7,
        changeFrequency: 'monthly',
      },
      { url: 'https://ipqc.cc/methodology', priority: 0.6, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/changelog', priority: 0.6, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/corrections', priority: 0.6, changeFrequency: 'weekly' },
      { url: 'https://ipqc.cc/about', priority: 0.3, changeFrequency: 'monthly' },
      { url: 'https://ipqc.cc/privacy', priority: 0.3, changeFrequency: 'monthly' },
      { url: 'https://ipqc.cc/terms', priority: 0.3, changeFrequency: 'monthly' },
      ...[
        'residential-ip-check', 'native-ip-check', 'ip-blacklist-check', 'vps-ip-check',
        'tiktok-ip-check',
        'muse',
        'ip-outbound-test', 'webrtc-leak-test', 'dns-leak-test', 'ipv6-test',
        'en/residential-ip-check', 'en/ip-leak-test', 'en/ipv6-test', 'en/ip-blacklist-check', 'en/ip-fraud-score',
        'en/tiktok-ip-check',
        'tools', 'compare', 'benchmarks', 'en/benchmarks',
      ].map((path) => ({ url: 'https://ipqc.cc/' + path, priority: 0.7, changeFrequency: 'weekly' })),
    ];

    expect(entries.map((item) => item.url)).toEqual(expected.map((item) => item.url));
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/codex');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/network-boost');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/browser-fingerprint-test');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/browser-fingerprint-test');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/tiktok-ip-check');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/tiktok-ip-check');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/muse');
    expect(entries.find((item) => item.url === 'https://ipqc.cc/muse')?.alternates).toBeUndefined();
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/dns-leak-test');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/ip-blacklist-check');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/ip-fraud-score');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/ipv6-test');
    expect(entries.map((item) => item.url)).toContain('https://ipqc.cc/en/benchmarks');
    expect(entries.map((item) => item.url)).toContain(
      'https://ipqc.cc/guides/google-unusual-traffic-check',
    );
    expect(entries.map((item) => item.url)).toContain(
      'https://ipqc.cc/guides/claude-kyc-verification',
    );

    const tiktokZh = entries.find((item) => item.url === 'https://ipqc.cc/tiktok-ip-check');
    const tiktokEn = entries.find((item) => item.url === 'https://ipqc.cc/en/tiktok-ip-check');
    const expectedTiktokAlternates = {
      languages: {
        'zh-CN': 'https://ipqc.cc/tiktok-ip-check',
        en: 'https://ipqc.cc/en/tiktok-ip-check',
        'x-default': 'https://ipqc.cc/tiktok-ip-check',
      },
    };
    expect(tiktokZh?.alternates).toEqual(expectedTiktokAlternates);
    expect(tiktokEn?.alternates).toEqual(expectedTiktokAlternates);

    const refreshed = new Set([
      '/',
      '/claude',
      '/chatgpt',
      '/gemini',
      '/cli',
      '/en',
      '/en/claude',
      '/methodology',
      '/privacy',
      '/guides/fake-residential-backbone-ip',
      '/guides/ip-purity-score-levels',
      '/guides/claude-stability-layers',
    ]);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const pathname = new URL(entry.url).pathname;
      const expectedLastModified =
        pathname === '/muse' ||
        pathname === '/tiktok-ip-check' ||
        pathname === '/en/tiktok-ip-check'
          ? '2026-12-31'
          : pathname === '/codex'
            ? '2026-12-28'
            : pathname === '/browser-fingerprint-test' || pathname === '/en/browser-fingerprint-test'
              ? '2026-12-24'
              : pathname === '/en/ip-fraud-score'
                ? '2026-12-23'
                : pathname === '/guides/claude-kyc-verification'
                  ? '2026-12-16'
                  : pathname === '/guides/google-unusual-traffic-check'
                    ? '2026-12-15'
                    : pathname === '/network-boost'
                      ? '2026-12-14'
                      : i >= 23 || refreshed.has(pathname)
                        ? '2026-12-13'
                        : '2026-12-11';
      expect(entry.lastModified).toBe(expectedLastModified);
      expect(entry.priority).toBe(expected[i].priority);
      expect(entry.changeFrequency).toBe(expected[i].changeFrequency);
      expect(entry.url).not.toContain('?ip=');
      expect(entry.url).not.toContain('/api/');
    }
  });

  it('robots() allows /, disallows /api/ and /_next/, points to sitemap, and never disallows /*?ip=', () => {
    const result = robots();
    expect(result.sitemap).toBe('https://ipqc.cc/sitemap.xml');

    const rules = Array.isArray(result.rules) ? result.rules : [result.rules];
    expect(rules).toHaveLength(1);
    const rule = rules[0];
    expect(rule.userAgent).toBe('*');
    expect(rule.allow).toEqual(['/', '/_next/static/', '/_next/image']);
    expect(rule.disallow).toEqual(['/api/', '/_next/']);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('?ip=');
  });

  it('next.config beforeFiles rewrites only explicit CLI tools and lets crawlers/browsers/HTTP clients pass', async () => {
    const rewrites = await nextConfig.rewrites?.();
    const beforeFiles = Array.isArray(rewrites) ? rewrites : (rewrites?.beforeFiles ?? []);

    const rootRule = beforeFiles.find((r) => r.source === '/');
    const cliRule = beforeFiles.find((r) => r.source === '/cli');
    const enRule = beforeFiles.find((r) => r.source === '/en');
    expect(rootRule?.destination).toBe('/api/cli-text');
    expect(cliRule?.destination).toBe('/api/cli-text');
    expect(enRule?.destination).toBe('/api/cli-text/en');

    for (const rule of [rootRule, cliRule, enRule]) {
      expect(rule?.has?.length).toBeGreaterThan(0);
      expect(rule?.missing?.length).toBeGreaterThan(0);

      const matches = (ua: string) =>
        Boolean(matchHas({ headers: { 'user-agent': ua } }, {}, rule?.has, rule?.missing));

      // 显式 CLI 工具放行重写到 /api/cli-text
      expect(matches('curl/8.7.1')).toBe(true);
      expect(matches('curl')).toBe(true);
      expect(matches('curl 8.7.1')).toBe(true);
      expect(matches('Wget/1.21.4 (linux-gnu)')).toBe(true);
      expect(matches('HTTPie/3.2.2')).toBe(true);
      expect(matches('xh/0.22.2')).toBe(true);

      // 非目标前缀或通用 HTTP 客户端必须返回完整 HTML
      expect(matches('Go-http-client/2.0')).toBe(false);
      expect(matches('python-requests/2.31.0')).toBe(false);
      expect(matches('node-fetch/1.0')).toBe(false);
      expect(matches('fetch/1.0')).toBe(false);
      expect(matches('aria2/1.37.0')).toBe(false);
      expect(matches('PowerShell/7.4.0')).toBe(false);
      expect(matches('Invoke-WebRequest')).toBe(false);
      expect(matches('lwp-request/6.67')).toBe(false);
      expect(matches('libwww-perl/6.67')).toBe(false);
      expect(matches('curling/1.0')).toBe(false);
      expect(matches('my-custom-fetch-agent/1.0')).toBe(false);

      // 搜索引擎、AI 爬虫、社交预览爬虫与浏览器必须通过 missing 放行
      const allowedBotsAndBrowsers = [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 (compatible; Bingbot/2.0; +http://www.bing.com/bingbot.htm)',
        'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Google-InspectionTool/1.0;)',
        'AdsBot-Google (+http://www.google.com/adsbot.html)',
        'Baiduspider/2.0',
        'YandexBot/3.0',
        'DuckDuckBot/1.1',
        'Slurp',
        'Sogou web spider/4.0',
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)',
        'OAI-SearchBot/1.0',
        'ClaudeBot/1.0',
        'PerplexityBot/1.0',
        'Meta-ExternalFetcher/1.0',
        'facebookexternalhit/1.1',
        'Twitterbot/1.0',
        'LinkedInBot/1.0',
        'TelegramBot (like TwitterBot)',
        'WhatsApp/2.23.20.0',
        'Slackbot-LinkExpanding 1.0',
        'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
        'Applebot/0.1',
        'curl/8.7.1 (compatible; Googlebot/2.1)',
      ];
      for (const ua of allowedBotsAndBrowsers) {
        expect(matches(ua)).toBe(false);
      }
    }
  });

  it('next.config htmlLimitedBots matches AI crawlers, Google InspectionTool, and preview bots for synchronous head metadata', () => {
    const pattern = nextConfig.htmlLimitedBots;
    expect(pattern).toBeInstanceOf(RegExp);
    const botUAs = [
      'OAI-SearchBot/1.0',
      'ChatGPT-User/1.0',
      'ClaudeBot/1.0',
      'PerplexityBot/1.0',
      'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)',
      'AdsBot-Google (+http://www.google.com/adsbot.html)',
      'Slackbot-LinkExpanding 1.0',
      'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
      'redditbot/1.0',
      'Chrome-Lighthouse',
    ];
    for (const ua of botUAs) {
      expect(pattern?.test(ua), `htmlLimitedBots should match ${ua}`).toBe(true);
    }
  });

  it('middleware covers core routes and /corrections, enforces X-Robots-Tag on ?ip=, and scopes CLI cache headers', () => {
    expect(middlewareConfig.matcher).toEqual([
      '/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|manifest.webmanifest).*)',
    ]);
    const matcherPattern = String(middlewareConfig.matcher[0]).replace(/^\//, '');
    const matcherRe = new RegExp(`^/${matcherPattern}$`);
    expect(matcherRe.test('/')).toBe(true);
    expect(matcherRe.test('/claude')).toBe(true);
    expect(matcherRe.test('/en')).toBe(true);
    expect(matcherRe.test('/en/claude')).toBe(true);
    expect(matcherRe.test('/corrections')).toBe(true);
    expect(matcherRe.test('/guides/fake-residential-backbone-ip')).toBe(true);
    expect(matcherRe.test('/api/ip')).toBe(false);
    expect(matcherRe.test('/_next/static/chunk.js')).toBe(false);
    expect(matcherRe.test('/robots.txt')).toBe(false);
    expect(matcherRe.test('/sitemap.xml')).toBe(false);

    const routes = ['/', '/claude', '/en', '/en/claude', '/chatgpt', '/codex', '/gemini', '/cli', '/corrections'];
    for (const route of routes) {
      const withIp = middleware(
        new NextRequest(`https://ipqc.cc${route}?ip=1.1.1.1`, {
          headers: { 'user-agent': 'Googlebot/2.1' },
        }),
      );
      expect(withIp.headers.get('x-robots-tag')).toBe('noindex, follow');
      expect(withIp.headers.get('vary')).toBe('User-Agent');

      const withoutIp = middleware(
        new NextRequest(`https://ipqc.cc${route}`, {
          headers: { 'user-agent': 'Googlebot/2.1' },
        }),
      );
      expect(withoutIp.headers.get('x-robots-tag')).toBeNull();
      expect(withoutIp.headers.get('vary')).toBe('User-Agent');
    }

    // CLI client on / & /cli & /en with ?ip= still preserves X-Robots-Tag: noindex, follow and private no-store
    const curlLookup = middleware(
      new NextRequest('https://ipqc.cc/?ip=1.1.1.1', {
        headers: { 'user-agent': 'curl/8.7.1' },
      }),
    );
    expect(curlLookup.headers.get('x-robots-tag')).toBe('noindex, follow');
    expect(curlLookup.headers.get('cache-control')).toContain('no-store');
    expect(curlLookup.headers.get('vary')).toBe('User-Agent');

    const curlEnLookup = middleware(
      new NextRequest('https://ipqc.cc/en', {
        headers: { 'user-agent': 'curl/8.7.1' },
      }),
    );
    expect(curlEnLookup.headers.get('cache-control')).toContain('no-store');
    expect(curlEnLookup.headers.get('vary')).toBe('User-Agent');

    const enClaudeInvalid = middleware(
      new NextRequest('https://ipqc.cc/en/claude?ip=vless%3A%2F%2Fsecret%401.1.1.1%3A443', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(enClaudeInvalid.status).toBe(302);
    expect(enClaudeInvalid.headers.get('location')).toBe('https://ipqc.cc/en/claude?rejected=1');
    expect(enClaudeInvalid.headers.get('x-robots-tag')).toBe('noindex, follow');

    const codexInvalid = middleware(
      new NextRequest('https://ipqc.cc/codex?ip=vless%3A%2F%2Fuser%401.1.1.1%3A443', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(codexInvalid.status).toBe(302);
    expect(codexInvalid.headers.get('location')).toBe('https://ipqc.cc/codex?rejected=1');
    expect(codexInvalid.headers.get('x-robots-tag')).toBe('noindex, follow');
    expect(codexInvalid.headers.get('cache-control')).toBe('private, no-store');

    const codexNormal = middleware(
      new NextRequest('https://ipqc.cc/codex', {
        headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0' },
      }),
    );
    expect(codexNormal.status).toBe(200);
    expect(codexNormal.headers.get('x-robots-tag')).toBeNull();
    expect(codexNormal.headers.get('x-middleware-request-x-ipqc-locale')).toBe('zh-CN');

    // Go-http-client / python-requests on / should NOT get CLI private cache-control
    const goClient = middleware(
      new NextRequest('https://ipqc.cc/', {
        headers: { 'user-agent': 'Go-http-client/2.0' },
      }),
    );
    expect(goClient.headers.get('cache-control')).toBeNull();
    expect(goClient.headers.get('vary')).toBe('User-Agent');
    expect(goClient.headers.get('x-middleware-request-x-ipqc-locale')).toBe('zh-CN');

    // x-ipqc-locale request header propagation & spoof resistance for native SSR <html lang>
    const localeChecks = [
      { path: '/', expected: 'zh-CN' },
      { path: '/benchmarks', expected: 'zh-CN' },
      { path: '/english', expected: 'zh-CN' },
      { path: '/en', expected: 'en' },
      { path: '/en/benchmarks', expected: 'en' },
      { path: '/en/claude', expected: 'en' },
    ];
    for (const { path: checkPath, expected } of localeChecks) {
      const req = new NextRequest(`https://ipqc.cc${checkPath}`, {
        headers: {
          'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0',
          'x-ipqc-locale': expected === 'en' ? 'zh-CN' : 'en',
        },
      });
      expect(withLocaleHeader(req).get('x-ipqc-locale')).toBe(expected);
      const res = middleware(req);
      expect(res.headers.get('x-middleware-request-x-ipqc-locale')).toBe(expected);
      expect(res.headers.get('x-middleware-override-headers')).toContain('x-ipqc-locale');
    }
    expect(curlLookup.headers.get('x-middleware-request-x-ipqc-locale')).toBe('zh-CN');
    expect(curlEnLookup.headers.get('x-middleware-request-x-ipqc-locale')).toBe('en');

    const rootLayoutSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'layout.tsx'),
      'utf8',
    );
    expect(rootLayoutSrc).toContain("from 'next/headers'");
    expect(rootLayoutSrc).toContain('async function RootLayout');
    expect(rootLayoutSrc).toContain("get('x-ipqc-locale')");
    expect(rootLayoutSrc).toContain("lang={locale === 'en' ? 'en' : 'zh-CN'}");

    const enLayoutSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'en', 'layout.tsx'),
      'utf8',
    );
    expect(enLayoutSrc).toContain('<div lang="en" data-locale="en">');
    expect(enLayoutSrc).toContain("document.documentElement.lang='en';");
  });

  it('keeps the primary navigation focused and the four platform tabs one click apart', () => {
    for (const route of ['/', '/claude', '/chatgpt', '/gemini', '/cli', '/tools']) {
      mockPathname = route;
      const html = renderToStaticMarkup(React.createElement(UiProvider, null, React.createElement(SiteHeader)));
      const primary = html.split('aria-label="主导航"')[1].split('id="ipqc-tool-menu"')[0];
      const getLinks = (part: string) => [...part.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
      expect(getLinks(primary)).toEqual(['/', '/claude', '/residential-ip-check', '/browser-fingerprint-test']);
      expect(primary).toContain('aria-expanded="false"');
      const menu = html.split('id="ipqc-tool-menu"')[1].split('</nav>')[0];
      expect(getLinks(menu)).toEqual(expect.arrayContaining(['/cli','/chatgpt','/gemini','/tools','/dns-leak-test','/ip-outbound-test']));
      const tabs = html.split('aria-label="AI 与终端切换"')[1];
      if (route === '/' || route === '/tools') expect(tabs).toBeUndefined();
      else expect(getLinks(tabs)).toEqual(['/claude','/chatgpt','/gemini','/cli']);
    }
    mockPathname = '/';
  });

  it('SiteHeader highlights /tools across all tool/compare/benchmark routes and maps EN switcher targets', () => {
    const toolActiveRoutes = [
      '/tools',
      '/residential-ip-check',
      '/native-ip-check',
      '/ip-blacklist-check',
      '/vps-ip-check',
      '/muse',
      '/network-boost',
      '/ip-outbound-test',
      '/webrtc-leak-test',
      '/dns-leak-test',
      '/ipv6-test',
      '/compare',
      '/benchmarks',
    ];
    for (const route of toolActiveRoutes) {
      mockPathname = route;
      const html = renderToStaticMarkup(
        React.createElement(UiProvider, null, React.createElement(SiteHeader)),
      );
      expect(html, `${route} should mark /tools nav link active`).toMatch(
        /<a[^>]*aria-current="page"[^>]*href="\/tools"|<a[^>]*href="\/tools"[^>]*aria-current="page"/,
      );
    }

    mockPathname = '/';
    const homeHeaderHtml = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(SiteHeader)),
    );
    expect(homeHeaderHtml).not.toMatch(
      /<a[^>]*aria-current="page"[^>]*href="\/tools"|<a[^>]*href="\/tools"[^>]*aria-current="page"/,
    );

    // /tiktok-ip-check 作为独立一级末位入口高亮自身，不触发「全部工具」双高亮
    mockPathname = '/tiktok-ip-check';
    const tiktokHeaderHtml = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(SiteHeader)),
    );
    expect(tiktokHeaderHtml).toMatch(
      /<a[^>]*aria-current="page"[^>]*href="\/tiktok-ip-check"|<a[^>]*href="\/tiktok-ip-check"[^>]*aria-current="page"/,
    );
    expect(tiktokHeaderHtml).not.toMatch(
      /<a[^>]*aria-current="page"[^>]*href="\/tools"|<a[^>]*href="\/tools"[^>]*aria-current="page"/,
    );
    expect(tiktokHeaderHtml).toContain('data-tool="false"');
    const navTail = tiktokHeaderHtml.split('id="ipqc-tool-menu"')[1].split('</nav>')[0];
    const navTailLinks = [...navTail.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(navTailLinks.at(-1)).toBe('/tiktok-ip-check');

    const switcherCases = [
      { from: '/', expectedEnHref: '/en' },
      { from: '/claude', expectedEnHref: '/en/claude' },
      { from: '/browser-fingerprint-test', expectedEnHref: '/en/browser-fingerprint-test' },
      { from: '/residential-ip-check', expectedEnHref: '/en/residential-ip-check' },
      { from: '/tiktok-ip-check', expectedEnHref: '/en/tiktok-ip-check' },
      { from: '/ip-blacklist-check', expectedEnHref: '/en/ip-blacklist-check' },
      { from: '/benchmarks', expectedEnHref: '/en/benchmarks' },
      { from: '/webrtc-leak-test', expectedEnHref: '/en/ip-leak-test' },
      { from: '/dns-leak-test', expectedEnHref: '/en/ip-leak-test' },
      { from: '/ipv6-test', expectedEnHref: '/en/ipv6-test' },
    ];
    for (const { from, expectedEnHref } of switcherCases) {
      mockPathname = from;
      const html = renderToStaticMarkup(
        React.createElement(UiProvider, null, React.createElement(SiteHeader)),
      );
      expect(html, `${from} EN switcher should link to ${expectedEnHref}`).toContain(
        `href="${expectedEnHref}"`,
      );
    }
    mockPathname = '/';
  });

  it('JsonLd escapes < to \\u003c and FaqAccordion wraps questions in <h3>', () => {
    const jsonLdHtml = renderToStaticMarkup(
      React.createElement(JsonLd, {
        data: {
          '@context': 'https://schema.org',
          name: 'IPQC </script><script>alert(1)</script>',
        },
      }),
    );
    expect(jsonLdHtml).toContain('<script type="application/ld+json">');
    expect(jsonLdHtml).not.toContain('</script><script>');
    expect(jsonLdHtml).toContain('\\u003c/script>');

    const faqHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        items: [
          { q: 'IP 纯净度怎么查？', a: '打开首页即可检测。' },
          { q: '是否支持 IPv6？', a: '支持完整 IPv4 与 IPv6。' },
        ],
      }),
    );
    expect(faqHtml).toContain('data-seo-protect="ipqc-faq-accordion"');
    expect(faqHtml).toContain('data-faq-index="01"');
    expect(faqHtml).toMatch(/<h3[^>]*class="m-0 font-inherit"[^>]*><button[^>]*>.*IP 纯净度怎么查？/);
    // 确保 h3 纯文本不含 01 粘连前缀
    const h3Texts = [...faqHtml.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').trim(),
    );
    expect(h3Texts).toEqual(['IP 纯净度怎么查？', '是否支持 IPv6？']);
    expect(faqHtml).toContain('打开首页即可检测。');
    expect(faqHtml).toContain('支持完整 IPv4 与 IPv6。');
  });

  it('SITE_ENTITY_GRAPH, SiteFooter and ChangelogPage satisfy P1 Part A schema/semantics rules', async () => {
    expect(SITE_ORGANIZATION_NODE['@id']).toBe('https://ipqc.cc/#organization');
    expect(SITE_ORGANIZATION_NODE.email).toBe('contact@ipqc.cc');
    expect(SITE_ORGANIZATION_NODE.sameAs).toEqual(['https://github.com/bozhouDev/ipqc-cli']);
    expect(SITE_WEBSITE_NODE['@id']).toBe('https://ipqc.cc/#website');
    expect(JSON.stringify(SITE_ENTITY_GRAPH)).not.toContain('SearchAction');
    expect(JSON.stringify(SITE_ENTITY_GRAPH)).not.toContain('potentialAction');

    const footerHtml = renderToStaticMarkup(React.createElement(SiteFooter));
    const methodologyLinks = footerHtml.match(/href="\/methodology"/g) ?? [];
    expect(methodologyLinks).toHaveLength(1);
    expect(footerHtml).toContain('https://github.com/bozhouDev/ipqc');
    expect(footerHtml).toContain('mailto:contact@ipqc.cc');
    expect(footerHtml).toContain('contact@ipqc.cc');
    expect(footerHtml).toContain('https://db-ip.com');
    expect(footerHtml).toContain('https://www.routeviews.org/');
    expect(footerHtml).toContain('https://ris.ripe.net/');
    expect(footerHtml).toContain('CC BY 4.0');

    const homeMeta = await generateHomeMetadata({ searchParams: Promise.resolve({}) });
    const homeTitle =
      typeof homeMeta.title === 'object' && homeMeta.title && 'absolute' in homeMeta.title
        ? homeMeta.title.absolute
        : homeMeta.title;
    expect(homeTitle).toBe('IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC');
    expect(homeMeta.description).toContain('WebRTC/DNS 泄露与多站分流风险');
    expect(homeMeta.description).not.toContain('AI 平台风险');

    const homeSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'page.tsx'),
      'utf8',
    );
    expect(homeSrc).toContain('heading="IP 纯净度检测"');
    expect(homeSrc).not.toContain('AI 平台风控按中性不扣分');
    expect(homeSrc).not.toContain('与多平台分流状态');
    expect(typeof HomePage).toBe('function');

    const workbenchSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'inspector', 'InspectionWorkbench.tsx'),
      'utf8',
    );
    expect(workbenchSrc).toContain('id="dedicated-ai-links"');
    expect(workbenchSrc).toContain('专项检测');

    const methodologySrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'methodology', 'page.tsx'),
      'utf8',
    );
    expect(methodologySrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(methodologySrc).not.toMatch(/能用|保证不封|保活/);

    const changelogSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'changelog', 'page.tsx'),
      'utf8',
    );
    expect(changelogSrc).toContain('<h2 className="m-0 flex items-center gap-2.5 text-[14px] font-bold">');
    expect(changelogSrc).toContain('2026-12-10');
    expect(changelogSrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(typeof ChangelogPage).toBe('function');
  });

  it('public/llms.txt and IndexNow key file exist and follow compliance boundaries', () => {
    const llmsPath = path.join(process.cwd(), 'public', 'llms.txt');
    expect(fs.existsSync(llmsPath)).toBe(true);
    const llms = fs.readFileSync(llmsPath, 'utf8');
    expect(llms).toContain('https://ipqc.cc/');
    expect(llms).toContain('https://ipqc.cc/claude');
    expect(llms).toContain('https://ipqc.cc/en');
    expect(llms).toContain('https://ipqc.cc/en/claude');
    expect(llms).toContain('## English Pages (Global / GEO)');
    expect(llms).toContain('https://ipqc.cc/chatgpt');
    expect(llms).toContain('https://ipqc.cc/codex');
    expect(llms).toContain('https://ipqc.cc/gemini');
    expect(llms).toContain('https://ipqc.cc/cli');
    expect(llms).toContain('https://ipqc.cc/card');
    expect(llms).toContain('https://ipqc.cc/guides/fake-residential-backbone-ip');
    expect(llms).toContain('https://ipqc.cc/guides/claude-stability-layers');
    expect(llms).toContain('https://ipqc.cc/guides/google-unusual-traffic-check');
    expect(llms).toContain('https://ipqc.cc/guides/claude-kyc-verification');
    expect(llms).toContain('https://ipqc.cc/methodology');
    expect(llms).toContain('https://ipqc.cc/dns-leak-test');
    expect(llms).toContain('https://ipqc.cc/tiktok-ip-check');
    expect(llms).toContain('https://ipqc.cc/en/tiktok-ip-check');
    expect(llms).toContain('https://ipqc.cc/muse');
    expect(llms).toContain('https://ipqc.cc/en/ip-blacklist-check');
    expect(llms).toContain('https://ipqc.cc/en/ip-fraud-score');
    expect(llms).toContain('https://ipqc.cc/en/ipv6-test');
    expect(llms).toContain('https://ipqc.cc/en/benchmarks');
    expect(llms).not.toContain('能用');
    expect(llms).not.toContain('保证不封');
    expect(llms).not.toContain('保活');
    expect(llms).not.toContain('及三大 AI 平台网络状态');
    expect(llms).not.toMatch(/v1\.\d|ai-v\d/i);

    // 确认旧流程位图已删除，而历史 /og/og-*.png 保留在磁盘上避免已有外链预览失效
    expect(
      fs.existsSync(path.join(process.cwd(), 'public', 'images', 'ipqc-scoring-pipeline.webp')),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(process.cwd(), 'public', 'images', 'claude-ip-check-flow.webp')),
    ).toBe(false);
    for (const ogFile of [
      'og-home.png',
      'og-claude.png',
      'og-chatgpt.png',
      'og-gemini.png',
      'og-cli.png',
    ]) {
      expect(fs.existsSync(path.join(process.cwd(), 'public', 'og', ogFile))).toBe(true);
    }

    const publicFiles = fs.readdirSync(path.join(process.cwd(), 'public'));
    const keyFiles = publicFiles.filter((name) => /^[0-9a-f]{32}\.txt$/.test(name));
    expect(keyFiles).toHaveLength(1);
    const keyContent = fs
      .readFileSync(path.join(process.cwd(), 'public', keyFiles[0]), 'utf8')
      .trim();
    expect(keyContent).toBe(keyFiles[0].replace(/\.txt$/, ''));
  });

  it('ScoringPipelineDiagram and ClaudeCheckFlowDiagram render SSR HTML without h1/h2 or version strings', () => {
    const pipelineHtml = renderToStaticMarkup(React.createElement(ScoringPipelineDiagram));
    expect(pipelineHtml).not.toMatch(/<h[12][\s>]/i);
    expect(pipelineHtml).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(pipelineHtml).toContain(`${SCORING_TIERS.length} 档纯净度`);
    expect(pipelineHtml).toContain(`0–${SCORING_CONSTANTS.baseScore} 分`);
    expect(pipelineHtml).toContain(`&lt; ${SCORING_CONSTANTS.minEvidenceCount} 独立源`);
    expect(pipelineHtml).toContain('运营商、骨干网、机房、移动');

    const claudeFlowHtml = renderToStaticMarkup(React.createElement(ClaudeCheckFlowDiagram));
    expect(claudeFlowHtml).not.toMatch(/<h[12][\s>]/i);
    expect(claudeFlowHtml).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(claudeFlowHtml).toContain(`${AI_RISK_TIERS.length} 档风控标尺`);
    for (const tier of AI_RISK_TIERS) {
      expect(claudeFlowHtml).toContain(tier.label);
      expect(claudeFlowHtml).toContain(tier.range);
    }
    expect(claudeFlowHtml).toContain(
      `${AI_RISK_PLATFORM_WEIGHTS.claude.cliMismatch.delta} 分`,
    );
    expect(claudeFlowHtml).toContain(
      `≤ ${AI_RISK_PLATFORM_WEIGHTS.claude.cliMismatch.cap}`,
    );

    const geminiTableHtml = renderToStaticMarkup(React.createElement(GeminiDualTrackTable));
    expect(geminiTableHtml).not.toMatch(/<h[12][\s>]/i);
    expect(geminiTableHtml).not.toMatch(/v1\.\d|ai-v\d/i);
    const bothCount = [...GEMINI_APP_UNSUPPORTED_COUNTRIES].filter((code) =>
      GEMINI_API_UNSUPPORTED_COUNTRIES.has(code),
    ).length;
    const apiOnlyCodes = [...GEMINI_API_UNSUPPORTED_COUNTRIES].filter(
      (code) => !GEMINI_APP_UNSUPPORTED_COUNTRIES.has(code),
    );
    expect(geminiTableHtml).toContain(`App + API 共 ${bothCount} 个`);
    expect(geminiTableHtml).toContain(`API − App 差集 ${apiOnlyCodes.length} 个`);
    for (const code of [...GEMINI_APP_UNSUPPORTED_COUNTRIES, ...apiOnlyCodes]) {
      expect(geminiTableHtml).toContain(`(${code})`);
    }
    expect(geminiTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.gemini.ipv6CrossCountry.delta}`);
    expect(geminiTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.gemini.broadcastIp.delta}`);

    const chatgptTableHtml = renderToStaticMarkup(React.createElement(ChatGptSignalTable));
    expect(chatgptTableHtml).not.toMatch(/<h[12][\s>]/i);
    expect(chatgptTableHtml).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(chatgptTableHtml).toContain('Cloudflare Turnstile');
    expect(chatgptTableHtml).toContain('api.openai.com/compliance/cookie_requirements');
    expect(chatgptTableHtml).toContain('降智检测');
    expect(chatgptTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.chatgpt.datacenterClean.delta}`);
    expect(chatgptTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.chatgpt.cliMismatch.delta}`);

    const codexTableHtml = renderToStaticMarkup(React.createElement(CodexSignalTable));
    expect(codexTableHtml).not.toMatch(/<h[12][\s>]/i);
    expect(codexTableHtml).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(codexTableHtml).toContain('data-codex-signal-table="true"');
    expect(codexTableHtml).toContain('localhost:1455');
    expect(codexTableHtml).toContain('api.openai.com/compliance/cookie_requirements');
    expect(codexTableHtml).toContain('降智检测');
    expect(codexTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.chatgpt.datacenterClean.delta}`);
    expect(codexTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.chatgpt.cliMismatch.delta}`);
    expect(codexTableHtml).toContain(`${AI_RISK_PLATFORM_WEIGHTS.chatgpt.regionUnsupported.delta}`);
  });

  it('route opengraph-image and twitter-image handlers render valid 1200x630 PNG bytes', async () => {
    const handlers = [
      { name: 'home-og', fn: HomeOgImage },
      { name: 'home-twitter', fn: HomeTwitterImage },
      { name: 'claude-og', fn: ClaudeOgImage },
      { name: 'claude-twitter', fn: ClaudeTwitterImage },
      { name: 'chatgpt-og', fn: ChatGptOgImage },
      { name: 'chatgpt-twitter', fn: ChatGptTwitterImage },
      { name: 'codex-og', fn: CodexOgImage },
      { name: 'codex-twitter', fn: CodexTwitterImage },
      { name: 'gemini-og', fn: GeminiOgImage },
      { name: 'gemini-twitter', fn: GeminiTwitterImage },
      { name: 'muse-og', fn: MuseOgImage },
      { name: 'muse-twitter', fn: MuseTwitterImage },
      { name: 'cli-og', fn: CliOgImage },
      { name: 'cli-twitter', fn: CliTwitterImage },
      { name: 'card-og', fn: CardOgImage },
      { name: 'card-twitter', fn: CardTwitterImage },
      { name: 'guide-backbone-og', fn: GuideBackboneOgImage },
      { name: 'guide-backbone-twitter', fn: GuideBackboneTwitterImage },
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
      if (name === 'home-og') homePreview = bytes;
      if (name === 'home-twitter') expect(homePreview?.equals(bytes), name).toBe(true);
    }
  }, 20_000);

  it('secondary static pages expose explicit openGraph and twitter images and src/app/favicon.ico is valid ICO', async () => {
    const faviconPath = path.join(process.cwd(), 'src', 'app', 'favicon.ico');
    expect(fs.existsSync(faviconPath)).toBe(true);
    const faviconBytes = fs.readFileSync(faviconPath);
    expect(faviconBytes.byteLength).toBeGreaterThan(1_000);
    // ICO header: reserved 0x00 0x00, type 0x01 0x00
    expect(faviconBytes.subarray(0, 4).equals(Buffer.from([0x00, 0x00, 0x01, 0x00]))).toBe(true);

    const correctionsDefaultMeta = await generateCorrectionsMetadata({
      searchParams: Promise.resolve({}),
    });
    const correctionsWithIpMeta = await generateCorrectionsMetadata({
      searchParams: Promise.resolve({ ip: '1.1.1.1' }),
    });
    expect(correctionsDefaultMeta.robots).toBeUndefined();
    expect(correctionsDefaultMeta.alternates?.canonical).toBe('/corrections');
    expect(correctionsWithIpMeta.robots).toEqual({ index: false, follow: true });
    expect(correctionsWithIpMeta.alternates?.canonical).toBe('/corrections');

    const secondaryMeta = [
      { route: '/methodology', meta: methodologyMetadata },
      { route: '/changelog', meta: changelogMetadata },
      { route: '/corrections', meta: correctionsDefaultMeta },
      { route: '/about', meta: aboutMetadata },
      { route: '/privacy', meta: privacyMetadata },
      { route: '/terms', meta: termsMetadata },
    ];

    for (const { route, meta } of secondaryMeta) {
      const ogImages = Array.isArray(meta.openGraph?.images)
        ? meta.openGraph.images
        : meta.openGraph?.images
          ? [meta.openGraph.images]
          : [];
      const twImages = Array.isArray(meta.twitter?.images)
        ? meta.twitter.images
        : meta.twitter?.images
          ? [meta.twitter.images]
          : [];
      expect(ogImages.length, `${route} openGraph.images`).toBeGreaterThan(0);
      expect(twImages.length, `${route} twitter.images`).toBeGreaterThan(0);
      expect(JSON.stringify(ogImages), `${route} og image url`).toContain('/opengraph-image');
      expect(JSON.stringify(twImages), `${route} twitter image url`).toContain('/opengraph-image');
    }
  });

  it('research guide /guides/fake-residential-backbone-ip enforces zero-competitor, zero-检测 TDH, zero-?ip= links, and single-source 16 ASNs', () => {
    const titleStr = typeof guideBackboneMetadata.title === 'string' ? guideBackboneMetadata.title : '';
    const descStr = guideBackboneMetadata.description ?? '';
    expect(titleStr).not.toContain('检测');
    expect(descStr).not.toContain('检测');
    expect(guideBackboneMetadata.alternates?.canonical).toBe('/guides/fake-residential-backbone-ip');

    const guideSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'guides', 'fake-residential-backbone-ip', 'page.tsx'),
      'utf8',
    );
    expect(guideSrc).toContain('BACKBONE_TRANSIT_ASNS');
    expect(guideSrc).toContain('ASN_PTR_OWNERSHIP_RULES');
    expect(guideSrc).toContain('PTR_INFRA_TOKENS');
    expect(guideSrc).toContain('data-seo-protect="ipqc-guide-backbone-research"'.replace('data-seo-protect=', 'protectKey='));
    expect(guideSrc).not.toContain('/?ip=');
    expect(guideSrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(guideSrc).not.toMatch(/ippure|ipok|net\.coffee|ipfinal|scamalytics|ipinfo|ipdata|ping0|ipapi\.is|ipquery/i);
    expect(guideSrc).not.toMatch(/clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo/i);
    expect(guideSrc).not.toMatch(/绕过|伪装|保活|保证不封|能用/);

    // 确认 H1 常量不含「检测」二字
    const h1Match = guideSrc.match(/const PAGE_H1\s*=\s*'([^']+)'/);
    expect(h1Match?.[1]).toBeTruthy();
    expect(h1Match?.[1]).not.toContain('检测');

    // 确认纯骨干 ASN 单一真源为 16 个
    expect(Object.keys(BACKBONE_TRANSIT_ASNS)).toHaveLength(16);

    // 确认研究页与对应 OG 图已将住宅/接入端 IP 及嵌入 PTR 后两段彻底脱敏
    const unmaskedAccessIps = [
      '86.140.10.5',
      '86.54.81.76',
      '27.114.0.5',
      '61.115.0.1',
      '62.147.0.10',
      '67.223.196.10',
      '1.11.20.10',
      '1.48.0.5',
      '86-140-10-5',
      '27-114-0-5',
      '62-147-0-10',
      '67-223-196-10',
    ];
    for (const rawIp of unmaskedAccessIps) {
      expect(guideSrc, `guide page should mask ${rawIp}`).not.toContain(rawIp);
    }
    const ogSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'lib', 'og', 'render-og.tsx'),
      'utf8',
    );
    const guideOgSlice = ogSrc.slice(ogSrc.indexOf('export async function renderBackboneGuideOgImage'));
    expect(guideOgSlice).not.toContain('67.223.196.10');
    expect(guideOgSlice).not.toContain('86.140.10.5');

    // 确认 /card 落地页不含评价或对比其他挂件的语句
    const cardPageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'card', 'page.tsx'),
      'utf8',
    );
    expect(cardPageSrc).not.toContain('与充斥商业代理横幅的挂件不同');
  });

  it('guide /guides/google-unusual-traffic-check enforces metadata, JSON-LD, official links, and strict compliance guardrails', () => {
    const titleStr =
      typeof googleUnusualTrafficMetadata.title === 'string'
        ? googleUnusualTrafficMetadata.title
        : '';
    const descStr = googleUnusualTrafficMetadata.description ?? '';
    expect(titleStr).toBeTruthy();
    expect(titleStr).not.toContain('检测');
    expect(descStr).not.toContain('检测');
    expect(googleUnusualTrafficMetadata.alternates?.canonical).toBe(
      '/guides/google-unusual-traffic-check',
    );
    expect(googleUnusualTrafficMetadata.openGraph?.url).toBe(
      'https://ipqc.cc/guides/google-unusual-traffic-check',
    );

    const guideSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'guides', 'google-unusual-traffic-check', 'page.tsx'),
      'utf8',
    );

    // H1 与面包屑不含「检测」二字
    const h1Match = guideSrc.match(/const PAGE_H1\s*=\s*'([^']+)'/);
    expect(h1Match?.[1]).toBeTruthy();
    expect(h1Match?.[1]).not.toContain('检测');

    // 红线词守卫：零验证码绕过词、零代理客户端名、零无广告措辞、零 ?ip= 与版本号
    expect(guideSrc).not.toContain('/?ip=');
    expect(guideSrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(guideSrc).not.toMatch(/无广告|ad-free/i);
    expect(guideSrc).not.toMatch(
      /绕过|跳过|打码|反风控|破解|伪装|保活|保证不封|能用/,
    );
    expect(guideSrc).not.toMatch(
      /clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo/i,
    );

    // SSR 渲染验证：JSON-LD 三节点、官方帮助链接、核心区分与辅助只读入口
    const html = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(GoogleUnusualTrafficGuidePage)),
    );
    expect(html).toContain('data-seo-protect="ipqc-guide-google-unusual-traffic"');
    expect(html).toContain('https://support.google.com/websearch/answer/86640?hl=zh-Hans');
    expect(html).toContain('https://support.google.com/websearch/answer/86640?hl=en');
    expect(html).toContain('我们的系统检测到您的计算机网络中存在异常流量');
    expect(html).toContain('不支持你所在的地区');
    expect(html).toContain('href="/ip-blacklist-check"');
    expect(html).toContain('href="/network-boost"');
    expect(html).toContain('href="/gemini"');
    expect(html).toContain('不代表 Google');

    // 解析并核对 JSON-LD 结构（BreadcrumbList + TechArticle + FAQPage）
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ldMatch?.[1]).toBeTruthy();
    const jsonLd = JSON.parse(ldMatch![1].replace(/\\u003c/g, '<')) as {
      '@graph': Array<{ '@type': string; '@id': string; mainEntity?: unknown[] }>;
    };
    const types = jsonLd['@graph'].map((node) => node['@type']);
    expect(types).toEqual(['BreadcrumbList', 'TechArticle', 'FAQPage']);
    const faqNode = jsonLd['@graph'].find((node) => node['@type'] === 'FAQPage');
    expect(faqNode?.mainEntity?.length).toBeGreaterThanOrEqual(4);
  });

  it('guide /guides/claude-kyc-verification enforces metadata, JSON-LD, official links, zero-IP attribution, and strict compliance guardrails', () => {
    const titleStr = typeof claudeKycMetadata.title === 'string' ? claudeKycMetadata.title : '';
    const descStr = claudeKycMetadata.description ?? '';
    expect(titleStr).toBeTruthy();
    expect(titleStr).not.toContain('检测');
    expect(descStr).not.toContain('检测');
    expect(claudeKycMetadata.alternates?.canonical).toBe('/guides/claude-kyc-verification');
    expect(claudeKycMetadata.openGraph?.url).toBe(
      'https://ipqc.cc/guides/claude-kyc-verification',
    );

    const guideSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'guides', 'claude-kyc-verification', 'page.tsx'),
      'utf8',
    );

    // H1 与面包屑严格不含「检测」二字
    const h1Match = guideSrc.match(/const PAGE_H1\s*=\s*'([^']+)'/);
    expect(h1Match?.[1]).toBeTruthy();
    expect(h1Match?.[1]).not.toContain('检测');
    const breadcrumbMatch = guideSrc.match(/breadcrumbLabel="([^"]+)"/);
    expect(breadcrumbMatch?.[1]).toBeTruthy();
    expect(breadcrumbMatch?.[1]).not.toContain('检测');

    // 红线词守卫：零绕过/接码/代认证/虚拟号/代理客户端/无广告/保活/版本号/?ip=
    expect(guideSrc).not.toContain('/?ip=');
    expect(guideSrc).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(guideSrc).not.toMatch(/无广告|ad-free/i);
    expect(guideSrc).not.toMatch(
      /绕过|规避|跳过|接码|代认证|买海外卡|虚拟号|打码|反风控|破解|伪装|保活|保证不封|能用/,
    );
    expect(guideSrc).not.toMatch(
      /clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo/i,
    );

    // 严守不将验证归因于 IP / IPv6 且不做风控推测
    expect(guideSrc).not.toMatch(
      /(?:IP|IPv6|家宽|机房|网络分数).{0,8}(?:导致|引发|触发).{0,8}(?:手机验证|身份验证|KYC)|风控阈值|避免触发验证|不会触发验证/,
    );

    // SSR 渲染验证：官方 4 条实测 URL、Persona、零收集声明、非归因声明与站内链接
    const html = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(ClaudeKycVerificationGuidePage)),
    );
    expect(html).toContain('data-seo-protect="ipqc-guide-claude-kyc-verification"');
    expect(html).toContain('https://support.claude.com/en/');
    expect(html).toContain('https://www.anthropic.com/legal/supported-regions');
    expect(html).toContain('https://platform.claude.com/docs/en/api/supported-regions');
    expect(html).toContain('https://code.claude.com/docs/en/troubleshooting');
    expect(html).toContain('Persona Identities');
    expect(html).toContain('withpersona.com');
    expect(html).toContain('不收集、不存储、不经手任何身份证件');
    expect(html).toContain('不把验证归因于');
    expect(html).toContain('不做任何风控推测');
    expect(html).toContain('公开评分算法、免人机验证、不做商业调分');
    expect(html).toContain('href="/claude"');
    expect(html).toContain('href="/ip-outbound-test"');
    expect(html).toContain('href="/guides/claude-stability-layers"');

    // 解析并核对 JSON-LD 结构（BreadcrumbList + TechArticle + FAQPage 含 5 条 FAQ）
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ldMatch?.[1]).toBeTruthy();
    const jsonLd = JSON.parse(ldMatch![1].replace(/\\u003c/g, '<')) as {
      '@graph': Array<{ '@type': string; '@id': string; mainEntity?: unknown[] }>;
    };
    const types = jsonLd['@graph'].map((node) => node['@type']);
    expect(types).toEqual(['BreadcrumbList', 'TechArticle', 'FAQPage']);
    const faqNode = jsonLd['@graph'].find((node) => node['@type'] === 'FAQPage');
    expect(faqNode?.mainEntity).toHaveLength(5);
  });

  it('dedicated /codex page enforces TDK weight bounds, canonical/noindex, JSON-LD 100% FAQ match, zero skeleton words, and strict compliance guardrails', async () => {
    const displayWeight = (text: string) =>
      [...text].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);

    const defaultMeta = await generateCodexMetadata({ searchParams: Promise.resolve({}) });
    const titleStr = typeof defaultMeta.title === 'string' ? defaultMeta.title : '';
    const descStr = defaultMeta.description ?? '';

    expect(titleStr).toBe('Codex IP 检测 - OpenAI Codex CLI 出口与网络环境排查');
    expect(displayWeight(`${titleStr} | IPQC`)).toBeLessThanOrEqual(60);
    expect(displayWeight(descStr)).toBeGreaterThanOrEqual(125);
    expect(displayWeight(descStr)).toBeLessThanOrEqual(155);
    expect(defaultMeta.alternates).toEqual({ canonical: '/codex' });
    expect(defaultMeta.robots).toBeUndefined();
    expect(defaultMeta.openGraph?.url).toBe('https://ipqc.cc/codex');
    expect(defaultMeta.openGraph?.title).toBe(`${titleStr} | IPQC`);
    expect(defaultMeta.twitter?.title).toBe(`${titleStr} | IPQC`);

    const withIpMeta = await generateCodexMetadata({
      searchParams: Promise.resolve({ ip: '198.51.100.77' }),
    });
    expect(withIpMeta.robots).toEqual({ index: false, follow: true });
    expect(withIpMeta.alternates).toEqual({ canonical: '/codex' });
    expect(JSON.stringify(withIpMeta)).not.toContain('198.51.100.77');

    const rejectedMeta = await generateCodexMetadata({
      searchParams: Promise.resolve({ rejected: '1' }),
    });
    expect(rejectedMeta.robots).toEqual({ index: false, follow: true });
    expect(rejectedMeta.alternates).toEqual({ canonical: '/codex' });

    mockPathname = '/codex';
    const pageEl = await CodexPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(React.createElement(UiProvider, null, pageEl));

    // 单一可见 H1、Design Spec v2 身份页容器、无独立面包屑、无重复隐藏 IP 开关、无旧大灰卡、无骨架占位词、无推广注入
    const h1Matches = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').trim(),
    );
    expect(h1Matches).toEqual(['Codex IP 检测']);
    expect(html).toContain('qc-scope');
    expect(html).toContain('qc-card');
    expect(html).toContain('qc-panel');
    expect(html).not.toContain('qc-wb');
    expect(html).not.toContain('cert-card-surface');
    expect(html).not.toContain('aria-label="面包屑"');
    expect(html).not.toContain('隐藏 IP');
    expect(html).toContain('OpenAI 网页出口');
    expect(html).toContain('Codex 终端');
    expect(html).toContain('OpenAI / Codex 服务可用性');
    expect(html).toContain('data-codex-signal-table="true"');
    expect(html).not.toContain('检测中…');
    expect(html).not.toContain('正在识别公网出口…');
    expect(html).not.toContain('ipsteady.com');
    expect(html).not.toContain('稳稳 IP');

    // 合规红线零容忍扫描
    expect(html).not.toMatch(/v1\.\d|ai-v\d/i);
    expect(html).not.toMatch(/能用|保证不封|保活|必过|一定过|绕过|无广告|ad-free/i);
    expect(html).not.toMatch(
      /\b(clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i,
    );

    // 拒绝非法 ?ip= 时绝不把原始串写入 SSR HTML
    const rejectedPageEl = await CodexPage({
      searchParams: Promise.resolve({ ip: 'vless://secret-token@1.1.1.1:443' }),
    });
    const rejectedHtml = renderToStaticMarkup(React.createElement(UiProvider, null, rejectedPageEl));
    expect(rejectedHtml).toContain('Codex IP 检测仅支持本机出口实测');
    expect(rejectedHtml).not.toContain('vless://');
    expect(rejectedHtml).not.toContain('secret-token');

    // JSON-LD (@graph: BreadcrumbList + WebApplication + FAQPage) 与页面 8 条 FAQ 100% 一致
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ldMatch?.[1]).toBeTruthy();
    const jsonLd = JSON.parse(ldMatch![1].replace(/\\u003c/g, '<')) as {
      '@graph': Array<{
        '@type': string;
        mainEntity?: Array<{ name: string; acceptedAnswer: { text: string } }>;
      }>;
    };
    expect(jsonLd['@graph'].map((n) => n['@type'])).toEqual([
      'BreadcrumbList',
      'WebApplication',
      'FAQPage',
    ]);
    const faqNode = jsonLd['@graph'].find((n) => n['@type'] === 'FAQPage');
    expect(faqNode?.mainEntity).toHaveLength(8);
    const faqHtmlSlice = html.slice(html.indexOf('data-seo-protect="ipqc-faq-accordion"'));
    const renderedQuestions = [...faqHtmlSlice.matchAll(/<h3[^>]*><button[^>]*>([\s\S]*?)<\/button><\/h3>/g)].map(
      (m) => m[1].replace(/<[^>]+>/g, '').trim(),
    );
    expect(renderedQuestions).toEqual(faqNode!.mainEntity!.map((item) => item.name));
    const escapeHtmlText = (raw: string) =>
      renderToStaticMarkup(React.createElement('span', null, raw)).slice(6, -7);
    for (const item of faqNode!.mainEntity!) {
      expect(faqHtmlSlice).toContain(escapeHtmlText(item.acceptedAnswer.text));
    }

    mockPathname = '/';
  });
});
