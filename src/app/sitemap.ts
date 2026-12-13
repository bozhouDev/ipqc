import type { MetadataRoute } from 'next';
import { toolPages } from '@/lib/tools/catalog';

const LAST_MODIFIED = '2026-12-11';
const TOOL_UPDATE = '2026-12-13';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: 'https://ipqc.cc',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 1.0,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc',
          en: 'https://ipqc.cc/en',
          'x-default': 'https://ipqc.cc',
        },
      },
    },
    {
      url: 'https://ipqc.cc/claude',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.9,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc/claude',
          en: 'https://ipqc.cc/en/claude',
          'x-default': 'https://ipqc.cc/claude',
        },
      },
    },
    {
      url: 'https://ipqc.cc/en',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.9,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc',
          en: 'https://ipqc.cc/en',
          'x-default': 'https://ipqc.cc',
        },
      },
    },
    {
      url: 'https://ipqc.cc/en/claude',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.9,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc/claude',
          en: 'https://ipqc.cc/en/claude',
          'x-default': 'https://ipqc.cc/claude',
        },
      },
    },
    {
      url: 'https://ipqc.cc/chatgpt',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: 'https://ipqc.cc/gemini',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: 'https://ipqc.cc/cli',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: 'https://ipqc.cc/card',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/fake-residential-backbone-ip',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/ip-purity-score-levels',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/claude-stability-layers',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/methodology',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.6,
    },
    {
      url: 'https://ipqc.cc/changelog',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.6,
    },
    {
      url: 'https://ipqc.cc/corrections',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'weekly',
      priority: 0.6,
    },
    {
      url: 'https://ipqc.cc/about',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.3,
    },
    {
      url: 'https://ipqc.cc/privacy',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.3,
    },
    {
      url: 'https://ipqc.cc/terms',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.3,
    },
    ...toolPages.map((slug) => ({
      url: 'https://ipqc.cc/' + slug,
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
      ...(slug.endsWith('residential-ip-check') ? {
        alternates: { languages: {
          'zh-CN': 'https://ipqc.cc/residential-ip-check',
          en: 'https://ipqc.cc/en/residential-ip-check',
          'x-default': 'https://ipqc.cc/residential-ip-check',
        } },
      } : {}),
    })),
  ];
}
