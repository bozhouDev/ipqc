import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';

const PAGE_TITLE = '更新日志';
const PAGE_DESCRIPTION =
  '记录 IPQC 影响 IP 纯净度分数与判定口径的评分规则、开源数据源和检测能力版本迭代，便于随时回溯复核。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['ipqc更新日志', 'ip纯净度规则迭代', 'ip检测版本历史', '评分模型v1.4', '评分模型v1.3', 'ipqc'],
  alternates: {
    canonical: '/changelog',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/changelog',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/og/og-home.png',
        width: 1200,
        height: 630,
        alt: 'IPQC 更新日志与评分模型版本迭代',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: ['/og/og-home.png'],
  },
};

const CHANGELOG_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/changelog#breadcrumb',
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
          item: 'https://ipqc.cc/changelog',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/changelog#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/changelog',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-09',
      breadcrumb: {
        '@id': 'https://ipqc.cc/changelog#breadcrumb',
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

const RELEASES = [
  {
    version: 'v1.4',
    date: '2026-12-09',
    tag: '骨干识别与误报校准',
    summary: '独立识别纯骨干转接/批发 ASN 为「骨干网 · 非家宽」，收窄住宅关键字误匹配与 DNSBL 单命中豁免范围，并支持跨版本历史提示。',
    changes: [
      '新增 16 个逐个核实的纯骨干/批发/IXP ASN 名单（AS2914 NTT America、AS3356 Level 3、AS174 Cogent、AS6461 Zayo、AS3257 GTT、AS1299 Arelion 等），归类为「骨干网 · 非家宽」（扣 15 分，替代商业宽带扣分），不再因 ipverse 标注 cat=isp 或机构名关键字误判为住宅家宽，同时保留 AS701/AS3320/AS7018/AS2856 等混合家宽运营商的住宅白名单。',
      '调整分类优先级为「具体 IP/云段/Relay/VPN/已知移动或机房 ASN > 骨干名单 > 住宅白名单 > ipverse 类别 > 机构关键字」，并从住宅关键字中移除泛化词 NTT、BROADBAND、CABLE、FIBER、TELECOM，消除对商业专线与托管机房的误判。',
      '实时 DNSBL 单命中豁免严格限定为住宅/移动接入网段且命中邮件策略类名单（Barracuda / SpamCop / UCEPROTECT L1 / S5H）；攻击/扫描类名单（如 Blocklist.de）与骨干网/机房均不豁免。',
      '本地历史记录保存评分模型版本（modelVersion），在对比 v1.3 与 v1.4 等跨版本检测结果时明确提示「评分规则已更新」。',
    ],
  },
  {
    version: 'v1.3',
    date: '2026-12-09',
    tag: '规则与口径校准',
    summary: '减少误报与过度告警，让纯净度分值、多库归属与平台网络层结论严格对齐实测证据。',
    changes: [
      '公开评分表与评分代码改为同一份规则配置，/methodology 上的每项扣分与硬上限均可逐条对照复算。',
      '归一化多库城市名称（剥离括号内区县后缀，如 Los Angeles (Downtown Los Angeles)），消除同城不同写法引发的「各库有分歧」误报。',
      '降低普通中文语言与跨时区偏好对 AI 平台标签的影响，不再将日常使用中文浏览器的用户打成严重告警。',
      '自检遇到多出口分流时，单独核验平台回显出口的信誉，不再把访问本站出口的风险直接归因到另一条线路。',
      '默认分享的 PNG 质检图与 Markdown 评测卡统一隐藏主 IP、IPv6 及额外公网地址，验收 VPS 时可按需主动公开目标 IP。',
      '开放 /corrections 纠错表单，发现类型或归属地误判可直接提交复核。',
    ],
  },
  {
    version: 'v1.0',
    date: '2026-12-09',
    tag: '初始版本',
    summary: 'IPQC 中文 IP 纯净度检测站上线，无广告、免验证、公开扣分账单。',
    changes: [
      '接入 DB-IP Lite、origin-asn、ipverse、五大 RIR delegated、stamparm/ipsum、bitwire、Spamhaus DROP、SecOps Tor、Joe12387 VPN 与 Apple Private Relay 离线索引，配合实时 DNSBL 与多库地理交叉核验。',
      '对住宅/移动宽带单家邮件类 DNSBL（如 Barracuda）与 Apple Private Relay 实施误报豁免，同时对高命中黑名单与重度污染网段设置硬上限。',
      '支持首页自检与任意 IPv4/IPv6 查询、Claude / ChatGPT / Gemini 专检、网页与终端出口对比及本地历史分差对比。',
    ],
  },
];

export default function ChangelogPage() {
  return (
    <PageShell>
      <JsonLd data={CHANGELOG_JSON_LD} />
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

        <div className="mb-6">
          <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
            更新日志
          </h1>
          <p className="m-0 mt-2 text-[13.5px] leading-[1.7]" style={{ color: 'var(--ink-secondary)' }}>
            这里重点记录会影响分数、分类和判定口径的规则与数据更新，方便核对同一 IP 在不同日期分数变化的原因。
          </p>
        </div>

        <div className="space-y-4">
          {RELEASES.map((rel) => (
            <article key={rel.version} className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-qc text-[15px] font-bold">{rel.version}</span>
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                    style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                  >
                    {rel.tag}
                  </span>
                </div>
                <time className="font-mono-qc text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {rel.date}
                </time>
              </div>
              <div className="p-5">
                <p
                  className="m-0 mb-3 text-[13.5px] font-medium leading-[1.68]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {rel.summary}
                </p>
                <ul
                  className="m-0 list-disc space-y-1.5 pl-5 text-[13px] leading-[1.7]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {rel.changes.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap gap-4 text-[12.5px]">
          <Link href="/methodology" className="font-semibold underline underline-offset-4">
            查看现行评分方法 →
          </Link>
          <Link href="/corrections" className="font-semibold underline underline-offset-4">
            提交或查看纠错记录 →
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
