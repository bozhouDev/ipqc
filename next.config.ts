import type { NextConfig } from 'next';
import { buildHeaderRules } from './src/config/security-headers';
import { resolveBuildInfo } from './src/lib/build-info';

const buildInfo = resolveBuildInfo(process.env, process.cwd());

/**
 * 命令行工具 UA 匹配（用于 beforeFiles 内部相对重写，彻底规避 Next.js 16 standalone
 * 在 HOSTNAME=127.0.0.1 + 反代 X-Forwarded-Proto: https 时 middleware rewrite 将
 * 127.0.0.1 归一成 localhost 进而触发 https://localhost:3000 EPROTO 自反代的缺陷）
 *
 * 严格白名单：仅匹配以 curl / wget / httpie / xh 开头的显式 CLI 工具，
 * 并通过 missing 放行所有已知搜索引擎、AI 抓取器、社交预览爬虫与 Mozilla/5.0 浏览器，
 * 避免 Go-http-client / python-requests / fetch 等误触 /api/cli-text 的 noindex。
 */
const CLI_UA_HAS_PATTERN =
  '^(?:[cC][uU][rR][lL]|[wW][gG][eE][tT]|[hH][tT][tT][pP][iI][eE]|[xX][hH])(?:\\/|\\s|$).*';

const CRAWLER_AND_BROWSER_UA_MISSING_PATTERN =
  '.*(?:Googlebot|Bingbot|Google-InspectionTool|AdsBot-Google|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|ChatGPT-User|OAI-SearchBot|ClaudeBot|PerplexityBot|Meta-ExternalFetcher|facebookexternalhit|Twitterbot|LinkedInBot|TelegramBot|WhatsApp|Slackbot|Discordbot|Applebot|Mozilla\\/5\\.0).*';

const CLI_REWRITE_CONDITIONS = {
  has: [{ type: 'header' as const, key: 'user-agent', value: CLI_UA_HAS_PATTERN }],
  missing: [
    {
      type: 'header' as const,
      key: 'user-agent',
      value: CRAWLER_AND_BROWSER_UA_MISSING_PATTERN,
    },
  ],
};

const nextConfig: NextConfig = {
  env: {
    APP_BUILD_COMMIT: buildInfo.commit,
    APP_BUILD_TIME: buildInfo.builtAt,
    ...(process.env.NEXT_PUBLIC_UMAMI_URL
      ? { UMAMI_BUILD_URL: process.env.NEXT_PUBLIC_UMAMI_URL }
      : {}),
    ...(process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID
      ? { UMAMI_BUILD_WEBSITE_ID: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID }
      : {}),
    ...(process.env.NEXT_PUBLIC_HOME_ENTRY_TRIAL
      ? { HOME_ENTRY_TRIAL_BUILD: process.env.NEXT_PUBLIC_HOME_ENTRY_TRIAL }
      : {}),
    ...(process.env.NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL
      ? { CLAUDE_ENTRY_TRIAL_BUILD: process.env.NEXT_PUBLIC_CLAUDE_ENTRY_TRIAL }
      : {}),
  },
  ...(process.env.DOCKER_BUILD === 'true' && { output: 'standalone' }),
  // These are independent runtime mounts, never part of an application release.
  outputFileTracingExcludes: {
    '/*': ['./data/**/*', './.cache/**/*'],
  },
  devIndicators: false,
  poweredByHeader: false,
  htmlLimitedBots: /.*/,
  async headers() {
    return buildHeaderRules();
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/',
          ...CLI_REWRITE_CONDITIONS,
          destination: '/api/cli-text',
        },
        {
          source: '/cli',
          ...CLI_REWRITE_CONDITIONS,
          destination: '/api/cli-text',
        },
        {
          source: '/en',
          ...CLI_REWRITE_CONDITIONS,
          destination: '/api/cli-text/en',
        },
      ],
    };
  },
};

export default nextConfig;
