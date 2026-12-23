import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { ContactEmail } from '@/components/ui/ContactEmail';

const PAGE_TITLE = '使用条款';
const PAGE_DESCRIPTION =
  'IPQC 使用条款与免责声明：检测结果仅代表当前网络与 IP 层面的客观信号，不构成任何第三方平台账号安全或服务可用性担保。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['ipqc使用条款', 'ip检测免责声明', '网络诊断边界声明', '开源数据许可', 'ipqc'],
  alternates: {
    canonical: '/terms',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/terms',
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

const TERMS_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/terms#breadcrumb',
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
          item: 'https://ipqc.cc/terms',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/terms#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/terms',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-09',
      breadcrumb: {
        '@id': 'https://ipqc.cc/terms#breadcrumb',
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

export default function TermsPage() {
  return (
    <PageShell>
      <JsonLd data={TERMS_JSON_LD} />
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
          使用条款与免责声明
        </h1>
        <p className="font-mono-qc m-0 mt-1.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          生效与更新日期：2026-12-09 · 适用站点：ipqc.cc
        </p>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              1. 服务定位：仅限网络诊断参考
            </h2>
            <p className="m-0">
              IPQC（ipqc.cc）面向开发者与普通网络用户提供公网 IP 公开信誉查询、归属地多库对照、浏览器环境一致性检查与终端出口对比等纯诊断工具。本站所有检测结论、纯净度分值与平台网络层标签（「地区可访问 / IP 有风险 / 地区不支持 / 测不到」）均仅反映检测当时的网络与公开数据状态，不代表也不替代任何第三方平台的官方风控结论。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              2. 无担保声明
            </h2>
            <p className="m-0">
              第三方平台（包括但不限于 Anthropic Claude、OpenAI ChatGPT、Google Gemini 及其他在线服务）的账号状态同时受注册资料、支付方式、设备信誉、使用行为及平台实时风控策略影响。本站不对任何账号封禁、身份验证触发、地区策略变动或第三方数据延迟承担责任。请用户始终遵守所在地法律法规及目标平台的服务条款。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              3. 合理使用与防滥用
            </h2>
            <p className="m-0">
              你可以自由使用本页的网页检测、单次 curl 终端检查以及分享生成的质检图片与 Markdown 评测卡。但禁止对本站接口发起高频自动化抓取、拒绝服务攻击、伪造或批量投毒匿名回报数据，本站有权对异常流量实施速率限制。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              4. 第三方数据署名与知识产权
            </h2>
            <p className="m-0">
              本站使用的公开地理定位与威胁情报数据集均遵循其原始开源许可（如 MaxMind GeoLite2 CC BY-SA 4.0、DB-IP Lite CC BY 4.0、PDDL、CC0、MIT、Unlicense）。本站原创界面设计、评分模型文档与文案归站点所有，转载评测结果时请保留来源链接。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              5. 联系与反馈
            </h2>
            <p className="m-0">
              如你对本使用条款、第三方数据署名或接口合理使用范围有任何疑问，请通过官方邮箱{' '}
              <ContactEmail subject="IPQC 使用条款咨询" /> 与我们联系。
            </p>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
