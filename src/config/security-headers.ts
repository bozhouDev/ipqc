/**
 * 全站安全响应头与私有路径 noindex 规则。
 * 仅使用相对路径、无运行时依赖，可直接被 next.config.ts 加载。
 */

export interface HeaderEntry {
  key: string;
  value: string;
}

export interface HeaderRule {
  source: string;
  headers: HeaderEntry[];
}

export const SECURITY_HEADERS: HeaderEntry[] = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value:
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  },
];

export function buildHeaderRules(): HeaderRule[] {
  return [
    { source: '/:path*', headers: SECURITY_HEADERS },
    {
      source: '/api/:path*',
      headers: [
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
      ],
    },
    {
      source: '/api/card',
      headers: [
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'CDN-Cache-Control', value: 'no-store' },
        { key: 'Cloudflare-CDN-Cache-Control', value: 'no-store' },
        { key: 'Cache-Control', value: 'private, max-age=60, must-revalidate' },
        { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
      ],
    },
  ];
}
