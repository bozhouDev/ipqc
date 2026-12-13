import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/_next/static/', '/_next/image'],
      disallow: ['/api/', '/_next/'],
    },
    sitemap: 'https://ipqc.cc/sitemap.xml',
  };
}
