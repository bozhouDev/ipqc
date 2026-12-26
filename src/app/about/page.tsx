import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { ContactEmail } from '@/components/ui/ContactEmail';

const PAGE_TITLE = '关于我们';
const PAGE_DESCRIPTION =
  '了解 IPQC（ipqc.cc）的创立初衷、公开透明评分原则、不商业调分承诺与网络检测技术边界。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['关于ipqc', 'ip纯净度检测站', '中立ip检测', '开源ip情报', 'ipqc'],
  alternates: {
    canonical: '/about',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/about',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
};

const ABOUT_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/about#breadcrumb',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: '首页',
          item: 'https://ipqc.cc/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: PAGE_TITLE,
          item: 'https://ipqc.cc/about',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/about#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/about',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-09',
      breadcrumb: {
        '@id': 'https://ipqc.cc/about#breadcrumb',
      },
      isPartOf: {
        '@id': 'https://ipqc.cc/#website',
      },
      publisher: {
        '@id': 'https://ipqc.cc/#organization',
      },
    },
  ],
};

export default function AboutPage() {
  return (
    <PageShell>
      <JsonLd data={ABOUT_JSON_LD} />
      <div className="mx-auto max-w-[780px] py-6">
        <nav aria-label="面包屑" className="mb-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
            <li>
              <Link
                href="/"
                className="transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-3"
                style={{ color: 'var(--ink-secondary)' }}
              >
                首页
              </Link>
            </li>
            <li aria-hidden="true">&gt;</li>
            <li className="font-medium" style={{ color: 'var(--ink-primary)' }} aria-current="page">
              {PAGE_TITLE}
            </li>
          </ol>
        </nav>

        <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
          关于 IPQC（ipqc.cc）
        </h1>
        <p className="m-0 mt-2 text-[13.5px] leading-[1.75]" style={{ color: 'var(--ink-secondary)' }}>
          IPQC 意为 IP Quality Control（IP 质检）。我们做一个安静、中立、一眼看懂结论的中文 IP 纯净度与网络环境诊断站。
        </p>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2.5 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              为什么还要做一个新的 IP 检测站？
            </h2>
            <p className="m-0">
              现有的 IP 检测工具普遍存在几个让人头疼的问题：要么评分规则不透明、让人怀疑分数是否被暗箱调分；要么只扔出一个毫无依据的“风控值”，却不说扣分来自哪里、环境哪里存在矛盾；要么一进站就弹出繁琐的人机验证，或者把明显高污染的公共机房段打出虚假高分。
            </p>
            <p className="m-0 mt-2.5">
              我们希望用一份像实验室质检报告一样清楚的页面解决这件事：打开即测，首屏 1 秒内给出出口与离线分，用大白话告诉你 IP 干不干净、最多 3 件最值得先排查的环境不一致，并把每一笔扣分的依据与公开数据源摆在明面上。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2.5 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              我们坚持的四项原则
            </h2>
            <ul className="m-0 list-disc space-y-2 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>评分中立独立</strong>：评分完全由公开源码与开源数据集决定，不对任何商家网段开白名单或做商业调分。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>公开可复核</strong>：完整公开评分模型、硬上限规则与开源数据集清单，公开记录纠错历史。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>只做诊断，不越界</strong>：只分析网络连通性、IP 信誉与浏览器环境一致性，不替任何第三方平台承诺账号安全，也不提供代理软件配置或规避限制教程。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>尊重隐私</strong>：所有浏览器端环境特征只在你的设备本地计算，绝不上传指纹档案。
              </li>
            </ul>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2.5 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              开源与数据致谢
            </h2>
            <p className="m-0">
              IPQC 站在众多优秀开源社区与开放数据项目之上，包括 <a href="https://www.maxmind.com/" rel="noopener noreferrer" target="_blank">MaxMind GeoLite2</a>（仅供对照，遵循 GeoLite EULA 与 CC BY-SA 4.0）、<a href="https://www.iplocate.io/" rel="noopener noreferrer" target="_blank">IPLocate.io</a>（国家与 ASN 机构域名经本地索引整理，仅供对照，遵循 <a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="noopener noreferrer" target="_blank">CC BY-SA 4.0</a>）、DB-IP Lite（CC BY 4.0）、sapics/ip-location-db、ipverse、stamparm/ipsum、bitwire-it/ipblocklist、SecOps Tor Exit List、Joe12387 Open Source VPN Lists、harrisonwang/detect-radar、yt1988/who-are-you 等。详见{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3" style={{ color: 'var(--ink-primary)' }}>
                评分方法与许可说明
              </Link>
              。
            </p>
          </section>

          <section id="contact" className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2.5 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              联系我们
            </h2>
            <p className="m-0 mb-3.5">
              如你有 IP 误判样本复核、批量网段证明、数据源与许可咨询、隐私问题、安全漏洞报告或功能建议，欢迎直接通过官方邮箱联系：
            </p>
            <ContactEmail variant="card" />
            <ul className="m-0 mt-3.5 list-disc space-y-1.5 pl-5 text-[13px]">
              <li>
                单个 IP 归属地或类型误判，优先前往{' '}
                <Link
                  href="/corrections"
                  className="font-semibold underline underline-offset-3"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  公开纠错页
                </Link>{' '}
                提交，便于统一归档；如需附带截图或注册局证明，请直接发邮件。
              </li>
              <li>
                遵循站内评分中立原则，不接受商业调分或付费加白名单请求；站内如展示明确标注「推广」的内容，均独立于检测与评分体系，不享有任何评分优待。
              </li>
            </ul>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
