import type { MetadataRoute } from 'next';
import { toolPages } from '@/lib/tools/catalog';

const LAST_MODIFIED = '2026-12-11';
const TOOL_UPDATE = '2026-12-13';
const NETWORK_BOOST_UPDATE = '2026-12-14';
const GUIDE_UPDATE = '2026-12-15';
const KYC_GUIDE_UPDATE = '2026-12-16';
const FRAUD_SCORE_UPDATE = '2026-12-23';
const FINGERPRINT_UPDATE = '2026-12-24';
const CODEX_UPDATE = '2026-12-28';
const TIKTOK_UPDATE = '2026-12-31';
const MUSE_UPDATE = '2026-12-31';

export default function sitemap(): MetadataRoute.Sitemap {
  const slugs = [...new Set([...toolPages, 'en/benchmarks'])];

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
      url: 'https://ipqc.cc/network-boost',
      lastModified: NETWORK_BOOST_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.85,
    },
    {
      url: 'https://ipqc.cc/browser-fingerprint-test',
      lastModified: FINGERPRINT_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.85,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc/browser-fingerprint-test',
          en: 'https://ipqc.cc/en/browser-fingerprint-test',
          'x-default': 'https://ipqc.cc/browser-fingerprint-test',
        },
      },
    },
    {
      url: 'https://ipqc.cc/en/browser-fingerprint-test',
      lastModified: FINGERPRINT_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.85,
      alternates: {
        languages: {
          'zh-CN': 'https://ipqc.cc/browser-fingerprint-test',
          en: 'https://ipqc.cc/en/browser-fingerprint-test',
          'x-default': 'https://ipqc.cc/browser-fingerprint-test',
        },
      },
    },
    {
      url: 'https://ipqc.cc/chatgpt',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: 'https://ipqc.cc/codex',
      lastModified: CODEX_UPDATE,
      changeFrequency: 'weekly',
      priority: 0.85,
    },
    {
      url: 'https://ipqc.cc/gemini',
      lastModified: TOOL_UPDATE,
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
      lastModified: TOOL_UPDATE,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/claude-stability-layers',
      lastModified: TOOL_UPDATE,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/google-unusual-traffic-check',
      lastModified: GUIDE_UPDATE,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: 'https://ipqc.cc/guides/claude-kyc-verification',
      lastModified: KYC_GUIDE_UPDATE,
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
      lastModified: TOOL_UPDATE,
      changeFrequency: 'monthly',
      priority: 0.3,
    },
    {
      url: 'https://ipqc.cc/terms',
      lastModified: LAST_MODIFIED,
      changeFrequency: 'monthly',
      priority: 0.3,
    },
    ...slugs.map((slug) => ({
      url: 'https://ipqc.cc/' + slug,
      lastModified:
        slug === 'muse'
          ? MUSE_UPDATE
          : slug === 'tiktok-ip-check' || slug === 'en/tiktok-ip-check'
            ? TIKTOK_UPDATE
            : slug === 'en/ip-fraud-score'
              ? FRAUD_SCORE_UPDATE
              : TOOL_UPDATE,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
      ...(slug.endsWith('residential-ip-check')
        ? {
            alternates: {
              languages: {
                'zh-CN': 'https://ipqc.cc/residential-ip-check',
                en: 'https://ipqc.cc/en/residential-ip-check',
                'x-default': 'https://ipqc.cc/residential-ip-check',
              },
            },
          }
        : slug === 'ip-blacklist-check' || slug === 'en/ip-blacklist-check'
          ? {
              alternates: {
                languages: {
                  'zh-CN': 'https://ipqc.cc/ip-blacklist-check',
                  en: 'https://ipqc.cc/en/ip-blacklist-check',
                  'x-default': 'https://ipqc.cc/ip-blacklist-check',
                },
              },
            }
        : slug === 'ipv6-test' || slug === 'en/ipv6-test'
          ? {
              alternates: {
                languages: {
                  'zh-CN': 'https://ipqc.cc/ipv6-test',
                  en: 'https://ipqc.cc/en/ipv6-test',
                  'x-default': 'https://ipqc.cc/ipv6-test',
                },
              },
            }
          : slug === 'benchmarks' || slug === 'en/benchmarks'
          ? {
              alternates: {
                languages: {
                  'zh-CN': 'https://ipqc.cc/benchmarks',
                  en: 'https://ipqc.cc/en/benchmarks',
                  'x-default': 'https://ipqc.cc/benchmarks',
                },
              },
            }
          : slug === 'tiktok-ip-check' || slug === 'en/tiktok-ip-check'
          ? {
              alternates: {
                languages: {
                  'zh-CN': 'https://ipqc.cc/tiktok-ip-check',
                  en: 'https://ipqc.cc/en/tiktok-ip-check',
                  'x-default': 'https://ipqc.cc/tiktok-ip-check',
                },
              },
            }
          : {}),
    })),
  ];
}
