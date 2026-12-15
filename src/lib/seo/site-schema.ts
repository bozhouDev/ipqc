import { SITE_CONTACT_EMAIL } from '@/config/site-contact';

export const SITE_ORGANIZATION_NODE = {
  '@type': 'Organization',
  '@id': 'https://ipqc.cc/#organization',
  name: 'IPQC',
  url: 'https://ipqc.cc/',
  email: SITE_CONTACT_EMAIL,
  contactPoint: [
    {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: SITE_CONTACT_EMAIL,
      availableLanguage: ['zh-CN', 'en'],
    },
  ],
  logo: {
    '@type': 'ImageObject',
    url: 'https://ipqc.cc/icon-512.png',
    width: 512,
    height: 512,
  },
  description: '客观透明、评分算法公开的中文 IP 纯净度与网络环境检测站。',
  sameAs: ['https://github.com/bozhouDev/ipqc-cli'],
} as const;

export const SITE_WEBSITE_NODE = {
  '@type': 'WebSite',
  '@id': 'https://ipqc.cc/#website',
  url: 'https://ipqc.cc/',
  name: 'IPQC · 中文 IP 纯净度检测',
  inLanguage: 'zh-CN',
  publisher: {
    '@id': 'https://ipqc.cc/#organization',
  },
} as const;

export const SITE_ENTITY_GRAPH: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [SITE_ORGANIZATION_NODE, SITE_WEBSITE_NODE],
};
