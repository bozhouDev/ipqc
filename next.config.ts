import type { NextConfig } from 'next';
import { buildHeaderRules } from './src/config/security-headers';
import { resolveBuildInfo } from './src/lib/build-info';

const buildInfo = resolveBuildInfo(process.env, process.cwd());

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
};

export default nextConfig;
