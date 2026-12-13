import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GuideArticleShell,
  type GuideStarToolCard,
} from '@/components/guides/GuideArticleShell';
import type { FaqEntry } from '@/components/ui/FaqAccordion';
import { getTierMeta } from '@/components/ui/theme-tokens';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';

const PAGE_URL = 'https://ipqc.cc/guides/ip-purity-score-levels';
// 注意：根 layout 的 title.template 会自动追加「 | IPQC」，这里不要重复写
const PAGE_TITLE = 'IP 纯净度多少分算干净？分档说明与 7 类 IP 实测';
const PAGE_H1 = 'IP 纯净度多少分算干净？';
const PAGE_DESCRIPTION =
  'IPQC 按 0–100 分六档：80 分以上算干净，65–79 中性，低于 50 风险偏高。附 7 类真实 IP 实测与逐项扣分，解释为何各站分数不同。';
const SAMPLE_DATE = '2026-12-11';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    'IP纯净度多少分算干净',
    'IP纯净度分档',
    'IP纯净度评分标准',
    'IP风险值',
    '欺诈分对比',
    'ipqc',
  ],
  alternates: { canonical: '/guides/ip-purity-score-levels' },
  openGraph: {
    type: 'article',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: PAGE_URL,
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    publishedTime: SAMPLE_DATE,
    modifiedTime: SAMPLE_DATE,
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: `${PAGE_TITLE} | IPQC` }],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: ['/opengraph-image'],
  },
};

/**
 * 7 类 IP 实测样本（2026-12-11 用 `curl https://ipqc.cc/?ip=<IP>` 实测）。
 * 住宅/移动 IP 一律按 a.b.x.x 脱敏；机房、VPN、Tor 属公开基础设施段，沿用 fake-residential 页的做法展示完整 IP。
 * 例外：搬瓦工样本是站长自用的出口，属于私人服务器，同样按 a.b.x.x 脱敏。
 */
const SAMPLES = [
  {
    kind: '美国 Comcast 家宽',
    ip: '73.158.x.x',
    score: 100,
    tierLabel: '极度纯净',
    bill: '无扣分（Spamhaus ZEN 仅策略提示，不扣分）',
  },
  {
    kind: '美国 T-Mobile 移动蜂窝',
    ip: '172.58.x.x',
    score: 94,
    tierLabel: '极度纯净',
    bill: '移动 CGNAT -6',
  },
  {
    kind: 'AWS 云机房',
    ip: '52.95.110.1',
    score: 85,
    tierLabel: '纯净',
    bill: '云机房段 -15',
  },
  {
    kind: '搬瓦工（IT7 Networks）洛杉矶 VPS',
    ip: '45.78.x.x',
    score: 72,
    tierLabel: '中性',
    bill: '机房 -15、高频公共 VPS 段 -8、广播 IP -5（登记 CA → 定位 US）',
  },
  {
    kind: 'M247 上的 Mullvad VPN 出口',
    ip: '146.70.116.1',
    score: 54,
    tierLabel: '偏杂',
    bill: '外部标注 VPN -26、机房 -15、广播 IP -5',
  },
  {
    kind: 'DigitalOcean 被多源情报命中的 IP',
    ip: '167.99.98.129',
    score: 33,
    tierLabel: '风险偏高',
    bill: 'IPsum 6 源 -30、Bitwire -6、DNSBL -8、机房 -15、高频公共 VPS 段 -8（多项叠加后受上限约束）',
  },
  {
    kind: 'Tor 出口节点',
    ip: '192.42.116.94',
    score: 0,
    tierLabel: '极高风险',
    bill: 'Tor -70、IPsum -24、代理 -22、同 /24 沦陷 -35 等，叠加后归零',
  },
] as const;

const GUIDE_FAQS: FaqEntry[] = [
  {
    q: 'IP 纯净度多少分算干净？',
    a: 'IPQC 把 0–100 分分成六档：90–100 极度纯净、80–89 纯净，这两档都算干净；65–79 中性（常见于公共 VPS 机房或跨区广播）；50–64 偏杂；30–49 风险偏高；0–29 极高风险。对应风控值 = 100 − 纯净度，越低越安全。',
  },
  {
    q: '为什么同一个 IP 在不同检测网站分数不一样？',
    a: '各站口径不同。Scamalytics 的欺诈分主要看历史欺诈反馈（越低越好），IPQC 把机房属性、黑名单、代理标注等逐项扣分。同一个搬瓦工洛杉矶出口，Scamalytics 欺诈分为 0，IPQC 为 72（机房属性单独扣分，但没进黑名单）；一个被多源情报命中的 DigitalOcean IP，Scamalytics 是 49、IPQC 是 33，两边都认为偏高。建议交叉查看，IPQC 的每一分扣在哪都列有出处。',
  },
  {
    q: '85 分的机房 IP 和 100 分的家宽有什么区别？',
    a: '分数衡量的是网络层信誉和属性。没有黑名单记录的云机房（如 AWS）只因机房属性扣 15 分，仍可得 85 分；住宅家宽无扣分得 100 分。两者的网络来源类型不同，一些按来源类型区别对待的服务上表现也会不同。',
  },
  {
    q: '分数高就代表不会被封号吗？',
    a: '不代表。分数是网络层参考，不代表任何平台（包括 Anthropic、OpenAI、Google）的风控判定，也不反映账号历史、注册信息或使用行为，不保证账号不被封。',
  },
];

const STAR_TOOLS: readonly GuideStarToolCard[] = [
  {
    badge: '核心主工具',
    title: '查询你自己的出口 IP',
    description: '查看 0–100 纯净度分、家宽/机房判定与逐笔扣分账单。',
    primaryLink: { href: '/', label: 'IP 纯净度检测' },
  },
  {
    badge: 'AI 平台专查',
    title: '核对 Claude 网络环境',
    description: '查看出口落点、多域名分流与终端一致性（网络层参考）。',
    primaryLink: { href: '/claude', label: 'Claude IP 检测' },
  },
  {
    badge: '完整规则',
    title: '对照全部扣分规则',
    description: '公开所有扣分、硬上限、数据源与许可。',
    primaryLink: { href: '/methodology', label: '公开评分方法' },
    secondaryLink: { href: '/corrections', label: '公开纠错记录' },
  },
];

/** 页面结构化数据：面包屑 + 文章 + FAQPage（FAQ 与页面可见内容同源） */
const GUIDE_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': `${PAGE_URL}#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: 'https://ipqc.cc/' },
        { '@type': 'ListItem', position: 2, name: 'IP 纯净度分档说明', item: PAGE_URL },
      ],
    },
    {
      '@type': 'TechArticle',
      '@id': `${PAGE_URL}#article`,
      headline: PAGE_H1,
      description: PAGE_DESCRIPTION,
      url: PAGE_URL,
      mainEntityOfPage: { '@type': 'WebPage', '@id': PAGE_URL },
      datePublished: SAMPLE_DATE,
      dateModified: SAMPLE_DATE,
      inLanguage: 'zh-CN',
      about: ['IP reputation score', 'IP purity', 'Fraud score comparison'],
      author: { '@id': 'https://ipqc.cc/#organization' },
      publisher: { '@id': 'https://ipqc.cc/#organization' },
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
    },
    {
      '@type': 'FAQPage',
      '@id': `${PAGE_URL}#faq`,
      mainEntity: GUIDE_FAQS.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    },
  ],
};

/** 取某分数对应的档位视觉配置，用于样本表里的档位色块 */
function tierVisualByLabel(label: string) {
  const tier = SCORING_TIERS.find((t) => t.label === label);
  return getTierMeta(tier?.grade);
}

export default function IpPurityScoreLevelsPage() {
  // 「干净」两档（verdict === '干净'）的下限，从引擎元数据取，避免与引擎不同步
  const cleanMin = Math.min(
    ...SCORING_TIERS.filter((t) => t.verdict === '干净').map((t) => t.min),
  );

  return (
    <GuideArticleShell
      breadcrumbLabel="IP 纯净度分档说明"
      kicker="SCORE LEVELS"
      title={PAGE_H1}
      publishedAt={SAMPLE_DATE}
      readingTimeLabel="约 3 分钟阅读"
      dataBasisLabel="7 类 IP 实测"
      protectKey="ipqc-guide-score-levels"
      jsonLd={GUIDE_JSON_LD}
      faqTitle="IP 纯净度分档常见问题（FAQ）"
      faqs={GUIDE_FAQS}
      starTools={STAR_TOOLS}
      leadSummary={
        <p className="m-0">
          <strong style={{ color: 'var(--ink-primary)' }}>{cleanMin} 分及以上算干净</strong>
          （90–100 极度纯净、80–89 纯净）；65–79 为中性，50–64 偏杂，低于 50 为风险偏高或极高风险。
          这是网络层的参考分，不是任何平台的风控判定。
        </p>
      }
    >
      {/* 一、六档表：直接渲染引擎元数据 SCORING_TIERS，与 /methodology 同一份来源 */}
      <section className="panel-surface p-5 sm:p-6">
        <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold sm:text-[20px]">
          一、六档分数与风控值
        </h2>
        <p className="m-0 mb-3 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
          风控值 = 100 − 纯净度，越低越安全。本表由评分引擎的同一份元数据渲染。
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--ink-muted)' }}
              >
                <th className="px-3 py-2 font-semibold whitespace-nowrap">分数区间</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">风控值</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">档位</th>
                <th className="px-3 py-2 font-semibold">含义</th>
              </tr>
            </thead>
            <tbody>
              {SCORING_TIERS.map((tier) => {
                const visual = getTierMeta(tier.grade);
                return (
                  <tr
                    key={tier.grade}
                    className="border-t"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td className="font-mono-qc px-3 py-2 align-top font-bold whitespace-nowrap" style={{ color: visual.toneVar }}>
                      {tier.range}
                    </td>
                    <td className="font-mono-qc px-3 py-2 align-top whitespace-nowrap" style={{ color: 'var(--ink-muted)' }}>
                      {tier.riskRange}
                    </td>
                    <td className="px-3 py-2 align-top font-semibold whitespace-nowrap" style={{ color: visual.toneVar }}>
                      {tier.riskLabel !== tier.label ? `${tier.label} · ${tier.riskLabel}` : tier.label}
                    </td>
                    <td className="px-3 py-2 align-top" style={{ color: 'var(--ink-secondary)' }}>
                      {tier.description}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 二、7 类 IP 实测 */}
      <section className="panel-surface p-5 sm:p-6">
        <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold sm:text-[20px]">
          二、7 类 IP 实测（{SAMPLE_DATE}）
        </h2>
        <p className="m-0 mb-3 text-[12.5px] leading-[1.7]" style={{ color: 'var(--ink-muted)' }}>
          实测方法：<code className="font-mono-qc">curl https://ipqc.cc/?ip=&lt;IP&gt;</code>。住宅与移动 IP 按{' '}
          <code className="font-mono-qc">a.b.x.x</code> 脱敏；机房、VPN、Tor 为公开基础设施段，完整展示。规则会迭代，分数以当日实测为准。若要查看全部 14 类网络共 68 个固定样本的离线复核，可参阅{' '}
          <Link href="/benchmarks" className="underline underline-offset-3" style={{ color: 'var(--tone-tier5)' }}>
            IP 评分基准测试
          </Link>
          ；新购服务器对照单机房质量与邻段记录可使用{' '}
          <Link href="/vps-ip-check" className="underline underline-offset-3" style={{ color: 'var(--tone-tier5)' }}>
            VPS IP 验收
          </Link>
          。
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--ink-muted)' }}
              >
                <th className="px-3 py-2 font-semibold">类型</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">样本 IP</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">分数 / 档位</th>
                <th className="px-3 py-2 font-semibold">扣分</th>
              </tr>
            </thead>
            <tbody>
              {SAMPLES.map((row) => {
                const visual = tierVisualByLabel(row.tierLabel);
                return (
                  <tr key={row.ip} className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                    <td className="px-3 py-2 align-top font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {row.kind}
                    </td>
                    <td className="font-mono-qc px-3 py-2 align-top whitespace-nowrap">{row.ip}</td>
                    <td className="px-3 py-2 align-top font-bold whitespace-nowrap" style={{ color: visual.toneVar }}>
                      {row.score} · {row.tierLabel}
                    </td>
                    <td className="px-3 py-2 align-top" style={{ color: 'var(--ink-secondary)' }}>
                      {row.bill}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 三、分数差异 */}
      <section className="panel-surface p-5 sm:p-6">
        <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold sm:text-[20px]">
          三、为什么同一个 IP 在不同网站分数不一样
        </h2>
        <p className="m-0 mb-3 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          各家检测站看的东西不同，分数没有可比性。以 Scamalytics 为例，它的欺诈分越低越好，主要反映历史欺诈反馈；IPQC 则把机房属性、黑名单、代理标注逐项扣分。
        </p>
        <ul className="m-0 list-disc space-y-1.5 pl-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <li>
            同一个搬瓦工洛杉矶出口：Scamalytics 欺诈分 <strong>0</strong>，IPQC <strong>72</strong>。差别来自机房属性单独扣分，但该 IP 没进黑名单。
          </li>
          <li>
            被多源情报命中的 DigitalOcean IP：Scamalytics <strong>49</strong>，IPQC <strong>33</strong>。两边都认为偏高。
          </li>
        </ul>
        <p className="m-0 mt-3 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          结论：口径不同，建议多站交叉看。IPQC 每一分扣在哪、依据哪份数据，都在结果页和{' '}
          <Link href="/methodology" className="underline underline-offset-3" style={{ color: 'var(--tone-tier5)' }}>
            公开评分方法
          </Link>
          里列出。
        </p>
      </section>

      {/* 四、边界 */}
      <section
        className="rounded-xl border p-4 text-[12.5px] leading-[1.72]"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
          color: 'var(--ink-secondary)',
        }}
      >
        <strong style={{ color: 'var(--ink-primary)' }}>边界：</strong>
        分数是网络层参考，不代表任何平台（包括 Anthropic、OpenAI、Google）的风控判定，不保证账号不被封。完整规则见{' '}
        <Link href="/methodology" className="underline underline-offset-3">/methodology</Link>，
        查自己的出口见{' '}
        <Link href="/" className="underline underline-offset-3">首页</Link>，Claude 环境排查见{' '}
        <Link href="/claude" className="underline underline-offset-3">/claude</Link>。
      </section>
    </GuideArticleShell>
  );
}
