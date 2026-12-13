import type { Metadata } from 'next';
import Link from 'next/link';
import { LiveDatasetStatus } from '@/components/methodology/LiveDatasetStatus';
import {
  SUPPLEMENTAL_COMPLIANT_SOURCES,
  TransparencySections,
} from '@/components/methodology/TransparencySections';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { SAMPLE_IP_PRESETS, getTierMeta } from '@/components/ui/theme-tokens';
import {
  AI_RISK_DISCLAIMER,
  AI_RISK_RULE_GROUPS,
  AI_RISK_TIERS,
  type AiRiskColorToken,
} from '@/lib/scoring/ai-risk-rules';
import {
  DNSBL_RULES_TABLE,
  DNSBL_ZONES_META,
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
  type ScoringRuleGroup,
} from '@/lib/scoring/rules-metadata';
import type { DnsblCategory } from '@/types/ipqc';

const METHODOLOGY_DNSBL_CATEGORY_LABELS: Record<DnsblCategory | 'policy_info', string> = {
  mail_policy: '邮件策略',
  attack: '攻击扫描',
  proxy_abuse: '代理滥用',
  tor_exit: 'Tor 出口',
  policy_info: '策略说明',
};

const AI_COLOR_TOKEN_STYLE: Record<
  AiRiskColorToken,
  { tone: string; bg: string; dot: string }
> = {
  ok: { tone: 'var(--tone-tier6)', bg: 'var(--tone-tier6-bg)', dot: 'var(--vivid-tier6)' },
  info: { tone: 'var(--tone-tier4)', bg: 'var(--tone-tier4-bg)', dot: 'var(--vivid-tier4)' },
  warn: { tone: 'var(--tone-tier3)', bg: 'var(--tone-tier3-bg)', dot: 'var(--vivid-tier3)' },
  danger: { tone: 'var(--tone-tier2)', bg: 'var(--tone-tier2-bg)', dot: 'var(--vivid-tier2)' },
  critical: { tone: 'var(--tone-tier1)', bg: 'var(--tone-tier1-bg)', dot: 'var(--vivid-tier1)' },
};

const PAGE_TITLE = '公开评分方法与数据源说明';
const PAGE_DESCRIPTION =
  '完整公开 IPQC IP 纯净度评分规则、AI 环境风控模型与数据源边界：扣分细则、硬上限封顶、WebRTC/时区口径、proxycheck 映射、匿名网络四态与自有库隔离。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    'ip纯净度评分算法',
    'ip纯净度模型',
    'ip风险评分规则',
    'ai环境风控评估',
    'rir原生ip判定',
    '开源ip数据源',
    'ipqc',
  ],
  alternates: {
    canonical: '/methodology',
  },
  openGraph: {
    type: 'article',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/methodology',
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

const METHODOLOGY_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/methodology#breadcrumb',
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
          item: 'https://ipqc.cc/methodology',
        },
      ],
    },
    {
      '@type': 'TechArticle',
      '@id': 'https://ipqc.cc/methodology#article',
      headline: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/methodology',
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': 'https://ipqc.cc/methodology',
      },
      image: {
        '@type': 'ImageObject',
        url: 'https://ipqc.cc/opengraph-image',
        width: 1200,
        height: 630,
      },
      inLanguage: 'zh-CN',
      datePublished: '2026-12-09',
      dateModified: '2026-12-13',
      author: {
        '@id': 'https://ipqc.cc/#organization',
      },
      publisher: {
        '@id': 'https://ipqc.cc/#organization',
      },
      isPartOf: {
        '@id': 'https://ipqc.cc/#website',
      },
    },
  ],
};

const GROUP_SECTIONS: Array<{
  group: ScoringRuleGroup;
  title: string;
  subtitle: string;
}> = [
  {
    group: 'hard_cap',
    title: '强硬上限与高危黑名单',
    subtitle: '命中后不仅扣分，还触发最高分封顶（Hard Cap），防止脏节点混出高分',
  },
  {
    group: 'reputation',
    title: '信誉黑名单、同 /24 邻居与 ASN 污染密度',
    subtitle: '多情报源重叠时采用边际衰减，兼顾召回率与住宅段防误伤',
  },
  {
    group: 'type_origin',
    title: '网络类型、归属登记与多库地理一致性',
    subtitle: '干净云机房轻度扣分不封顶，跨区广播与多库国家分歧如实扣分',
  },
  {
    group: 'exemption',
    title: '误报豁免机制',
    subtitle: '仅接入网（住宅家宽、移动蜂窝、未确认家宽）命中单家邮件策略类名单时豁免；攻击/扫描类名单与骨干网、机房均不豁免',
  },
];

const METHODOLOGY_TOC_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '#principles', label: '核心原则' },
  { href: '#tiers', label: '六档分尺' },
  { href: '#rules', label: '全量扣分规则' },
  { href: '#ai-risk-model', label: 'AI 9 维风控模型' },
  { href: '#webrtc-stun', label: 'WebRTC 国内 STUN 口径' },
  { href: '#locale-browser-signals', label: '时区与本机信号' },
  { href: '#claude-status-source', label: 'Claude 官方状态' },
  { href: '#external-sources', label: '外部源合规与 proxycheck' },
  { href: '#anonymous-network-display', label: '匿名网络四态' },
  { href: '#avastel-type-refinement', label: 'avastel 1 天与判型微调' },
  { href: '#own-library', label: '自有库隔离原则' },
  { href: '#data-sources', label: '数据源与许可清单' },
];

export default function MethodologyPage() {
  const existingSourceCorpus = SCORING_DATA_SOURCES.map(
    (ds) => `${ds.name} ${ds.purpose}`.toLowerCase(),
  ).join('\n');
  const supplementalSources = SUPPLEMENTAL_COMPLIANT_SOURCES.filter(
    (item) => !existingSourceCorpus.includes(item.dedupeNeedle.toLowerCase()),
  );

  return (
    <PageShell>
      <JsonLd data={METHODOLOGY_JSON_LD} />
      <div className="mx-auto max-w-[900px] py-6">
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
          <div
            className="font-mono-qc mb-1.5 text-[11px] font-semibold tracking-[0.06em] uppercase"
            style={{ color: 'var(--ink-muted)' }}
          >
            TRANSPARENT SCORING METHODOLOGY
          </div>
          <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
            公开评分方法与数据源说明
          </h1>
          <p
            className="m-0 mt-2 text-[13.5px] leading-[1.72]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            IPQC 不做黑盒打分、不给任何商家网段开白名单或做商业调分，也不做规避教学。本页公开所有分档、扣分、硬上限、外部源映射口径与数据局限；核心规则表直接由线上评分引擎的同一份元数据实时渲染，确保公开文档与代码执行一致。
          </p>
          <nav
            aria-label="方法论章节导航"
            className="mt-3.5 flex flex-wrap gap-1.5"
          >
            {METHODOLOGY_TOC_LINKS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-paper)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {item.label}
              </a>
            ))}
          </nav>
        </div>

        <div className="space-y-6">
          {/* 1. Core Principles */}
          <section id="principles" className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold">
              一、三条原则：结论拆开、硬上限封顶、证据不足不出分
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div
                className="rounded-[10px] border p-3.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <strong className="block text-[13.5px]">1. 三类结论严格拆开</strong>
                <p
                  className="m-0 mt-1 text-[12.5px] leading-[1.6]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  「IP 纯净度分」「浏览器与分流环境」「AI 平台网络层状态」独立评估。干净云机房纯净度可达 85 分（纯净 · 低风险），在 AI 平台栏会如实提示「接口已连通 · 机房出口」。
                </p>
              </div>
              <div
                className="rounded-[10px] border p-3.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <strong className="block text-[13.5px]">2. 扣分叠硬上限（Hard Cap）</strong>
                <p
                  className="m-0 mt-1 text-[12.5px] leading-[1.6]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  所有公网 IP 从 {SCORING_CONSTANTS.baseScore} 分起算，命中 Tor、高危黑名单或重度邻居污染时直接触发封顶上限，绝不允许脏节点混出高分。
                </p>
              </div>
              <div
                className="rounded-[10px] border p-3.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <strong className="block text-[13.5px]">3. 证据不足不出总分</strong>
                <p
                  className="m-0 mt-1 text-[12.5px] leading-[1.6]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  当独立信号源少于 {SCORING_CONSTANTS.minEvidenceCount} 个且无强风险命中，或遇到内网/保留地址时，直接输出「证据不足」，绝不把“查不到”包装成 100 分。
                </p>
              </div>
            </div>
          </section>

          {/* 2. Six-Tier Scale (Single Source of Truth) */}
          <section id="tiers" className="panel-surface p-5 sm:p-6">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-serif-qc m-0 text-[18px] font-bold">
                二、六档纯净度与风控值对照
              </h2>
              <span className="font-mono-qc text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                风控值 = 100 − 纯净度（越低越安全）
              </span>
            </div>
            <p className="m-0 mb-3 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              想看通俗版：
              <Link
                href="/guides/ip-purity-score-levels"
                className="underline underline-offset-3"
                style={{ color: 'var(--tone-tier5)' }}
              >
                IP 纯净度多少分算干净？分档说明与 7 类 IP 实测
              </Link>
              。如需核对名单扣分，打开{' '}
              <Link href="/ip-blacklist-check" className="underline underline-offset-3">
                IP 黑名单查询
              </Link>
              ，分别查看实时 DNSBL 回复和离线记录。
            </p>
            <div className="space-y-2">
              {SCORING_TIERS.map((tier) => {
                const visual = getTierMeta(tier.grade);
                return (
                  <div
                    key={tier.grade}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border px-3.5 py-2.5 text-[12.5px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <code
                      className="font-mono-qc tabular-nums-qc w-[66px] font-bold"
                      style={{ color: visual.toneVar }}
                    >
                      {tier.range}
                    </code>
                    <code
                      className="font-mono-qc tabular-nums-qc w-[86px] text-[11.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      风控 {tier.riskRange}
                    </code>
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-bold"
                      style={{ background: visual.bgVar, color: visual.toneVar }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: visual.vividVar }}
                      />
                      <span>
                        {tier.riskLabel !== tier.label
                          ? `${tier.label} · ${tier.riskLabel}`
                          : tier.label}
                      </span>
                    </span>
                    <span className="min-w-[220px] flex-1" style={{ color: 'var(--ink-secondary)' }}>
                      {tier.description}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Full Rules Table (Single Source of Truth, grouped) */}
          <section id="rules" className="panel-surface overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <h2 className="font-serif-qc m-0 text-[18px] font-bold">
                三、全量扣分、硬上限与豁免规则
              </h2>
              <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                共 {SCORING_RULES_TABLE.length} 条公开规则 · 与引擎同源
              </span>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
              {GROUP_SECTIONS.map((sec) => {
                const rows = SCORING_RULES_TABLE.filter((r) => r.group === sec.group);
                if (rows.length === 0) return null;
                return (
                  <div key={sec.group}>
                    <div
                      className="border-b px-5 py-2.5"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        background: 'var(--bg-subtle)',
                      }}
                    >
                      <h3 className="m-0 text-[13.5px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                        {sec.title}
                      </h3>
                      <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {sec.subtitle}
                        {sec.group === 'type_origin' ? (
                          <>
                            {' · '}
                            <Link
                              href="/guides/fake-residential-backbone-ip"
                              className="font-semibold underline underline-offset-3"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              阅读假家宽与骨干网 IP 实证分析
                            </Link>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-[12.5px]">
                        <thead>
                          <tr
                            className="border-b text-left text-[11.5px]"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--ink-muted)',
                            }}
                          >
                            <th className="px-4 py-2 font-semibold">信号规则</th>
                            <th className="px-4 py-2 font-semibold whitespace-nowrap">扣分</th>
                            <th className="px-4 py-2 font-semibold whitespace-nowrap">封顶上限</th>
                            <th className="px-4 py-2 font-semibold">判定依据与来源</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((rule) => (
                            <tr
                              key={rule.id}
                              className="border-t"
                              style={{ borderColor: 'var(--border-hairline)' }}
                            >
                              <td className="px-4 py-2.5 align-top font-semibold">
                                {rule.signal}
                              </td>
                              <td
                                className="font-mono-qc px-4 py-2.5 align-top font-bold whitespace-nowrap"
                                style={{
                                  color:
                                    rule.group === 'exemption'
                                      ? 'var(--tone-ok)'
                                      : 'var(--tone-bad)',
                                }}
                              >
                                {rule.delta}
                              </td>
                              <td
                                className="font-mono-qc px-4 py-2.5 align-top font-semibold whitespace-nowrap"
                                style={{
                                  color:
                                    rule.numericCap !== null
                                      ? 'var(--tone-warn)'
                                      : 'var(--ink-muted)',
                                }}
                              >
                                {rule.cap}
                              </td>
                              <td
                                className="px-4 py-2.5 align-top"
                                style={{ color: 'var(--ink-secondary)' }}
                              >
                                <div>{rule.reason}</div>
                                <div
                                  className="font-mono-qc mt-0.5 text-[10.5px]"
                                  style={{ color: 'var(--ink-muted)' }}
                                >
                                  来源：{rule.source}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 4. Holistic AI Platform Environment & Ban-Risk Scoring Model (Single Source of Truth) */}
          <section
            id="ai-risk-model"
            className="panel-surface overflow-hidden"
            aria-label="AI 平台整体环境与风控评分模型"
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <div>
                <h2 className="font-serif-qc m-0 text-[18px] font-bold">
                  四、AI 平台整体环境与风控评分模型（Claude / ChatGPT / Gemini）
                </h2>
                <p className="m-0 mt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                  在基础 IP 纯净度之外，三家 AI 专页独立运行平台差异化风控评分引擎，综合地区合规、IP 信誉、多域名与终端分流、DNS/WebRTC/IPv6 泄露、时区语言、浏览器自洽性与 7 日稳定性共 9 维信号。9 维矩阵下方另设默认折叠的「网页能读到的本机信号」区块（仅列探测推断、不计分），/claude 专页另展示独立拉取的官方服务状态（不计分），详见第五节。
                </p>
              </div>
              <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                公开风控规则 · 与代码同源
              </span>
            </div>

            {/* 5-tier AI Risk Scale */}
            <div className="border-b p-5" style={{ borderColor: 'var(--border-default)' }}>
              <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="m-0 text-[14px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                  五档综合环境风控分档
                </h3>
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  风控指数 = 100 − 综合环境分（越低越稳妥）
                </span>
              </div>
              <div className="space-y-2">
                {AI_RISK_TIERS.map((tier) => {
                  const st = AI_COLOR_TOKEN_STYLE[tier.colorToken];
                  return (
                    <div
                      key={tier.tier}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border px-3.5 py-2.5 text-[12.5px]"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <code
                        className="font-mono-qc tabular-nums-qc w-[66px] font-bold"
                        style={{ color: st.tone }}
                      >
                        {tier.range}
                      </code>
                      <code
                        className="font-mono-qc tabular-nums-qc w-[86px] text-[11.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        风控 {tier.riskRange}
                      </code>
                      <span
                        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-bold"
                        style={{ background: st.bg, color: st.tone }}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: st.dot }}
                        />
                        <span>
                          {tier.label} · {tier.banLikelihoodLabel}
                        </span>
                      </span>
                      <span
                        className="min-w-[220px] flex-1"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {tier.description}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="m-0 mt-3 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                边界声明：{AI_RISK_DISCLAIMER}
              </p>
            </div>

            {/* Platform-specific Rule Groups */}
            <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
              {AI_RISK_RULE_GROUPS.map((group) => (
                <div key={group.platform}>
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-subtle)',
                    }}
                  >
                    <div>
                      <h3
                        className="m-0 text-[14px] font-bold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {group.displayName} 差异化扣分与硬上限规则
                      </h3>
                      <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {group.focusSummary}
                      </p>
                    </div>
                    <Link
                      href={`/${group.platform}`}
                      className="text-[11.5px] font-semibold underline underline-offset-3"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      前往 {group.displayName} 专检 →
                    </Link>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[12px]">
                      <thead>
                        <tr
                          className="border-b text-left text-[11px]"
                          style={{
                            borderColor: 'var(--border-default)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          <th className="px-4 py-2 font-semibold">评估维度与触发信号</th>
                          <th className="px-4 py-2 font-semibold whitespace-nowrap">扣分权重</th>
                          <th className="px-4 py-2 font-semibold whitespace-nowrap">封顶上限</th>
                          <th className="px-4 py-2 font-semibold">风险说明</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.rules.map((rule) => (
                          <tr
                            key={`${group.platform}-${rule.id}`}
                            className="border-t"
                            style={{ borderColor: 'var(--border-hairline)' }}
                          >
                            <td className="px-4 py-2 align-top font-semibold">
                              {rule.signal}
                            </td>
                            <td
                              className="font-mono-qc px-4 py-2 align-top font-bold whitespace-nowrap"
                              style={{ color: 'var(--tone-bad)' }}
                            >
                              {rule.delta}
                            </td>
                            <td
                              className="font-mono-qc px-4 py-2 align-top font-semibold whitespace-nowrap"
                              style={{
                                color:
                                  rule.cap !== '无硬上限'
                                    ? 'var(--tone-warn)'
                                    : 'var(--ink-muted)',
                              }}
                            >
                              {rule.cap}
                            </td>
                            <td
                              className="px-4 py-2 align-top"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {rule.reason}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 5–7. Supplementary AI Boundaries, External Sources Compliance & Own-Library Isolation */}
          <TransparencySections />

          {/* 8. Interactive Benchmark Sample Links */}
          <section id="samples" className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[18px] font-bold">
              八、典型样本 IP 实测对照
            </h2>
            <p className="m-0 mb-3 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
              点击下方公开样本，可直接以真实引擎结果验证不同网络类型的扣分账单与档位差异，也可前往{' '}
              <Link href="/benchmarks" className="font-semibold underline underline-offset-3">
                IP 评分基准测试
              </Link>{' '}
              查看 14 类网络共 68 个固定样本的离线复核汇总：
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {SAMPLE_IP_PRESETS.map((sample) => (
                <Link
                  key={sample.ip}
                  href={`/?ip=${encodeURIComponent(sample.ip)}`}
                  rel="nofollow"
                  className="lift-hover flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2.5 text-[12.5px]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ background: sample.dotColor }}
                      />
                      <span className="truncate">{sample.label}</span>
                    </div>
                    <div
                      className="font-mono-qc mt-0.5 text-[11.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {sample.ip}
                    </div>
                  </div>
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                    style={{ background: 'var(--bg-paper)', color: 'var(--ink-secondary)' }}
                  >
                    {sample.tag}
                  </span>
                </Link>
              ))}
            </div>
          </section>

          {/* 9. Native / Broadcast & Caching */}
          <section id="origin-caching" className="panel-surface p-5 sm:p-6 text-[13px] leading-[1.75]">
            <h2 className="font-serif-qc m-0 mb-2.5 text-[18px] font-bold">
              九、原生 / 广播判定、平台标签与分层缓存
            </h2>
            <ul className="m-0 list-disc space-y-2 pl-5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>原生 vs 广播判定</strong>：
                离线解析全球五大 RIR（ARIN / RIPE / APNIC / LACNIC / AFRINIC）每日发布的 delegated 登记文件，对比登记国与地理定位国；报告中始终注明
                <strong>「登记国与定位国一致不等于一定原生」</strong>。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>「双 ISP」读数口径</strong>：
                AI 专页身份卡上的「双 ISP 已核实 / 伪双 ISP」只是读数，本身不加分。「已核实」需同时满足：ASN 属于宽带运营商、该网段 RDAP 直接登记机构就是这家运营商、没有机房反证（登记名或备注指向托管机构、FCrDNS 回验的 PTR 指向机房、外部情报确认机房），且类型为家宽 / 移动 / 运营商网段。「伪双 ISP」指 ASN 是运营商但子段已外租给托管机房，按「运营商子段外租托管」规则计分（IP 纯净度见第三节，AI 平台见第四节）。登记信息缺失或证据不足时不下结论；双 ISP
                <strong>不等于家宽</strong>，也不是任何 AI 平台公布的标准。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>平台网络层四档标签</strong>：
                严格限定为「地区可访问 / IP 有风险 / 地区不支持 / 测不到」，并在旁提示“只代表网络和 IP 层面，账号、支付、使用行为另算”。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>缓存分层防连坐与 72 小时共用到期</strong>：
                网段级静态属性（ASN、归属地、机房段）按 IPv4 /24（IPv6 /48）缓存 7–30 天；单 IP 风险（Tor、黑名单、实时 DNSBL 及外部代理/VPN 核验）按精确单 IP（IPv4 /32、IPv6 /128）缓存，其中外部情报在引擎缓存与主站报告缓存间共享同一绝对到期时间（自上游观测时间起最长 72 小时，绝不累加续期），不因同段单个异常地址误伤整段正常用户。
              </li>
            </ul>
          </section>

          {/* 10. 9-Zone Live DNSBL Matrix & Exemption Rules */}
          <section id="dnsbl-matrix" className="panel-surface overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <h2 className="font-serif-qc m-0 text-[18px] font-bold">
                十、实时多源 DNSBL（{DNSBL_ZONES_META.length} 家）与返回码分类口径
              </h2>
              <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {DNSBL_RULES_TABLE.length} 条返回码语义映射 · 仅邮件策略类单命中参与接入网豁免
              </span>
            </div>
            <div className="divide-y p-5 text-[12.5px]" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="grid grid-cols-1 gap-2 pb-4 sm:grid-cols-3">
                {DNSBL_ZONES_META.map((zone) => {
                  const categoryLabel =
                    METHODOLOGY_DNSBL_CATEGORY_LABELS[zone.defaultCategory] ?? '其他';
                  const zoneRules = DNSBL_RULES_TABLE.filter((r) => r.zoneId === zone.id);
                  return (
                    <div
                      key={zone.id}
                      className="rounded-lg border px-3 py-2.5"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong style={{ color: 'var(--ink-primary)' }}>{zone.name}</strong>
                        <span
                          className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                          style={{
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          {categoryLabel}
                        </span>
                      </div>
                      <div className="font-mono-qc mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {zone.zone} · 映射 {zoneRules.length} 条返回码规则
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="pt-4">
                <p className="m-0 mb-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                  细分返回码说明（例如 DroneBL 区分开放代理 / 肉鸡 / 扫描攻击；0spam / Blocklist.de / dan.me.uk Tor Exit 按独立返回码入账）：
                </p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {DNSBL_RULES_TABLE.filter(
                    (rule) =>
                      rule.zoneId === 'dronebl' ||
                      rule.zoneId === 'zerospam' ||
                      rule.zoneId === 'dan_torexit' ||
                      rule.zoneId === 'justspam',
                  )
                    .slice(0, 12)
                    .map((rule) => (
                      <div
                        key={`${rule.zoneId}-${rule.code}`}
                        className="flex items-baseline justify-between gap-2 rounded border px-2.5 py-1.5 text-[11.5px]"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-paper)',
                        }}
                      >
                        <span className="font-mono-qc shrink-0 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {rule.name} ({rule.code})
                        </span>
                        <span className="text-right" style={{ color: 'var(--ink-secondary)' }}>
                          {rule.meaning}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </section>

          {/* 11. Open-Source Datasets & Licenses (Single Source of Truth) */}
          <section id="data-sources" className="panel-surface overflow-hidden">
            <div
              className="border-b px-5 py-3.5"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <h2 className="font-serif-qc m-0 text-[18px] font-bold">
                十一、合规数据源与开源许可清单
              </h2>
            </div>
            <div
              className="grid grid-cols-1 gap-3 border-b p-5 text-[12.5px] sm:grid-cols-2"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-subtle)' }}
            >
              <div
                className="flex items-start gap-3 rounded-xl border p-3.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <svg
                  width="36"
                  height="36"
                  viewBox="0 0 36 36"
                  fill="none"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect width="36" height="36" rx="8" fill="currentColor" fillOpacity="0.08" />
                  <path
                    d="M8 24L14 14L20 20L28 11"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="14" cy="14" r="2" fill="currentColor" />
                  <circle cx="20" cy="20" r="2" fill="currentColor" />
                  <circle cx="28" cy="11" r="2" fill="currentColor" />
                </svg>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href="https://www.routeviews.org/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline underline-offset-3 hover:text-[var(--ink-primary)]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      University of Oregon RouteViews
                    </a>
                    <span
                      className="font-mono-qc rounded px-1.5 py-[1px] text-[10.5px]"
                      style={{ background: 'var(--bg-elevated)', color: 'var(--ink-secondary)' }}
                    >
                      CC BY 4.0
                    </span>
                  </div>
                  <p className="m-0 mt-1 text-[12px] leading-[1.6]" style={{ color: 'var(--ink-secondary)' }}>
                    BGP routing data by University of Oregon RouteViews：提供全球多个多归属 BGP 采集点的公开 RIB 路由快照，用于离线统计自治系统宣告 IPv4 规模与公开可见的一跳/两跳路由传播邻接路径数，不用于推断商业接入合同或流量占比。
                  </p>
                </div>
              </div>

              <div
                className="flex items-start gap-3 rounded-xl border p-3.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <svg
                  width="36"
                  height="36"
                  viewBox="0 0 36 36"
                  fill="none"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <rect width="36" height="36" rx="8" fill="currentColor" fillOpacity="0.08" />
                  <circle cx="12" cy="18" r="3" stroke="currentColor" strokeWidth="2" />
                  <circle cx="24" cy="12" r="2.5" stroke="currentColor" strokeWidth="2" />
                  <circle cx="24" cy="24" r="2.5" stroke="currentColor" strokeWidth="2" />
                  <path
                    d="M14.8 16.6L21.5 13.2M14.8 19.4L21.5 22.8"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href="https://ris.ripe.net/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline underline-offset-3 hover:text-[var(--ink-primary)]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      RIPE NCC Routing Information Service (RIS)
                    </a>
                    <span
                      className="font-mono-qc rounded px-1.5 py-[1px] text-[10.5px]"
                      style={{ background: 'var(--bg-elevated)', color: 'var(--ink-secondary)' }}
                    >
                      公开 BGP 采集数据集
                    </span>
                  </div>
                  <p className="m-0 mt-1 text-[12px] leading-[1.6]" style={{ color: 'var(--ink-secondary)' }}>
                    RIPE NCC RIS 全球分布式路由信息收集器（rrc 系列节点）与 RouteViews 共同构成本站离线 BGP 邻接与前缀可见性对照基础，每份展示均标注采集点名称与快照日期。
                  </p>
                </div>
              </div>
            </div>
            <div className="divide-y" style={{ borderColor: 'var(--border-default)' }}>
              {SCORING_DATA_SOURCES.map((ds) => (
                <div
                  key={ds.name}
                  className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3 text-[12.5px]"
                >
                  <div>
                    <strong style={{ color: 'var(--ink-primary)' }}>{ds.name}</strong>
                    <div className="mt-0.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      {ds.purpose}
                    </div>
                  </div>
                  <span
                    className="font-mono-qc rounded-full border px-2.5 py-0.5 text-[11px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {ds.license}
                  </span>
                </div>
              ))}
              {supplementalSources.map((ds) => (
                <div
                  key={`supplemental-${ds.id}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3 text-[12.5px]"
                >
                  <div>
                    <strong style={{ color: 'var(--ink-primary)' }}>{ds.name}</strong>
                    <div className="mt-0.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      {ds.purpose}
                    </div>
                  </div>
                  <span
                    className="font-mono-qc rounded-full border px-2.5 py-0.5 text-[11px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {ds.license}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* 11B. Live Engine Snapshot */}
          <LiveDatasetStatus />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-[12.5px]">
            <span style={{ color: 'var(--ink-muted)' }}>
              发现某个 IP 分类不准、地区错误或评分偏差？可以直接提交纠错样本。
            </span>
            <Link
              href="/corrections"
              className="font-semibold underline underline-offset-4"
              style={{ color: 'var(--ink-primary)' }}
            >
              提交纠错 / 查看公开纠错记录 →
            </Link>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
