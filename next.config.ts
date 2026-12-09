import type { NextConfig } from 'next';
import { buildHeaderRules } from './src/config/security-headers';
import { resolveBuildInfo } from './src/lib/build-info';

const buildInfo = resolveBuildInfo(process.env, process.cwd());

/**
 * 命令行工具 UA 匹配（用于 beforeFiles 内部相对重写，彻底规避 Next.js 16 standalone
 * 在 HOSTNAME=127.0.0.1 + 反代 X-Forwarded-Proto: https 时 middleware rewrite 将
 * 127.0.0.1 归一成 localhost 进而触发 https://localhost:3000 EPROTO 自反代的缺陷）
 */
const CLI_UA_HAS_PATTERN =
  '(?:[cC][uU][rR][lL]|[wW][gG][eE][tT]|[hH][tT][tT][pP][iI][eE]|[xX][hH]|[fF][eE][tT][cC][hH]|[lL][wW][pP]-[rR][eE][qQ][uU][eE][sS][tT]|[lL][iI][bB][wW][wW][wW]-[pP][eE][rR][lL]|[pP][yY][tT][hH][oO][nN]-[rR][eE][qQ][uU][eE][sS][tT][sS]|[gG][oO]-[hH][tT][tT][pP]-[cC][lL][iI][eE][nN][tT]|[aA][rR][iI][aA]2|[pP][oO][wW][eE][rR][sS][hH][eE][lL][lL]|[iI][nN][vV][oO][kK][eE]-[wW][eE][bB][rR][eE][qQ][uU][eE][sS][tT]).*';

const nextConfig: NextConfig = {
  env: {
    APP_BUILD_COMMIT: buildInfo.commit,
    APP_BUILD_TIME: buildInfo.builtAt,
  },
  ...(process.env.DOCKER_BUILD === 'true' && { output: 'standalone' }),
  devIndicators: false,
  poweredByHeader: false,
  htmlLimitedBots:
    /Googlebot|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Sogou|facebookexternalhit|Twitterbot|LinkedInBot|WhatsApp|TelegramBot|Applebot/,
  async headers() {
    return buildHeaderRules();
  },
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/',
          has: [{ type: 'header', key: 'user-agent', value: CLI_UA_HAS_PATTERN }],
          destination: '/api/cli-text',
        },
        {
          source: '/cli',
          has: [{ type: 'header', key: 'user-agent', value: CLI_UA_HAS_PATTERN }],
          destination: '/api/cli-text',
        },
      ],
    };
  },
};

export default nextConfig;
