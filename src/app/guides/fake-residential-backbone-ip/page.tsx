import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GuideArticleShell,
  type GuideStarToolCard,
} from '@/components/guides/GuideArticleShell';
import type { FaqEntry } from '@/components/ui/FaqAccordion';
import { BACKBONE_TRANSIT_ASNS } from '@/lib/datasets/asn-classify';
import {
  ASN_PTR_OWNERSHIP_RULES,
  PTR_INFRA_TOKENS,
} from '@/lib/datasets/ptr-ownership';
import {
  ATTACK_DNSBL_NAMES,
  CLEAN_BACKBONE_SCORE,
  MAIL_POLICY_DNSBL_NAMES,
  SCORING_CONSTANTS,
} from '@/lib/scoring/rules-metadata';

const PAGE_URL = 'https://ipqc.cc/guides/fake-residential-backbone-ip';
const PAGE_TITLE = '怎么识别假家宽：骨干网 ASN、未确认运营商与 PTR 实证';
const PAGE_DESCRIPTION =
  '基于 IPQC 自建基准 IP 样本集实证拆解：为什么 AS2914 NTT、AS3356 Level 3、AS174 Cogent 等骨干网不是真家宽，如何用 ASN 角色、RIR 与 PTR 识别真住宅宽带。';
const PAGE_H1 = '怎么识别假家宽：骨干网、未确认运营商与真实家宽实证分析';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    '假家宽识别',
    '骨干网IP非家宽',
    '真住宅家宽判断',
    'AS2914 NTT',
    'AS3356 Level 3',
    'AS174 Cogent',
    'PTR反向解析',
    'FCrDNS',
    '未确认家宽',
    'ipqc',
  ],
  alternates: {
    canonical: '/guides/fake-residential-backbone-ip',
  },
  openGraph: {
    type: 'article',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: PAGE_URL,
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    publishedTime: '2026-12-09',
    modifiedTime: '2026-12-19',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
  },
};

const BENCHMARK_COMPOSITION = [
  { group: '常规住宅家宽', count: 10, note: '美/日/德/英/台/新等主流家庭宽带' },
  { group: '受限区真家宽', count: 4, note: 'CN / HK / MO / RU 接入段样本' },
  { group: 'Tier-1 纯骨干转接网', count: 6, note: 'NTT / Level 3 / Cogent / Zayo / GTT / Arelion' },
  { group: '中小运营商样本', count: 6, note: '3 个 access_provider + 3 个 stub / 空角色' },
  { group: '运营商基础设施反例', count: 3, note: '电信公共 DNS、权威 DNS 与内容网络段' },
  { group: '干净云机房', count: 9, note: '公有云与常规 VPS 托管段' },
  { group: '高滥用机房', count: 7, note: '多源恶意情报命中的脏托管段' },
  { group: '商业 VPN 出口', count: 7, note: '含挂在大运营商 ASN 下的共享出口段' },
  { group: 'Tor / 高危黑名单', count: 6, note: '3 个 Tor 出口 + 3 个极高危扫描样本' },
  { group: '公共 DNS / CDN / 中继 / 移动', count: 10, note: '6 公共 DNS/CDN + 2 代理承载段 + 1 移动 + 1 Apple 私密转发' },
] as const;

const { backboneTransit, broadcastIp, geoCountrySplit } = SCORING_CONSTANTS;
const splitBackboneScore = CLEAN_BACKBONE_SCORE + broadcastIp.delta + geoCountrySplit.delta;
const BACKBONE_EMPIRICAL_SAMPLES = [
  {
    ip: '129.250.35.250',
    asn: 'AS2914',
    org: 'NTT America Inc.',
    ptr: 'x.ns.gin.ntt.net',
    ptrTrait: '命中 ns 基础设施标识',
    score: CLEAN_BACKBONE_SCORE,
    verdict: '骨干网',
    deduction: `骨干转接 ${backboneTransit.delta}`,
  },
  {
    ip: '4.2.2.1',
    asn: 'AS3356',
    org: 'Level 3 Parent LLC',
    ptr: 'a.resolvers.level3.net',
    ptrTrait: '公共递归解析器命名 resolvers',
    score: CLEAN_BACKBONE_SCORE,
    verdict: '骨干网',
    deduction: `骨干转接 ${backboneTransit.delta}`,
  },
  {
    ip: '154.54.1.1',
    asn: 'AS174',
    org: 'Cogent Communications LLC',
    ptr: 'be2086.ccr21.mia01.atlas.cogentco.com',
    ptrTrait: '核心路由器接口 ccr21',
    score: CLEAN_BACKBONE_SCORE,
    verdict: '骨干网',
    deduction: `骨干转接 ${backboneTransit.delta}`,
  },
  {
    ip: '64.125.29.1',
    asn: 'AS6461',
    org: 'Zayo Bandwidth',
    ptr: 'ae11.er1.sea4.us.zip.zayo.com',
    ptrTrait: '边缘路由器接口 er1',
    score: CLEAN_BACKBONE_SCORE,
    verdict: '骨干网',
    deduction: `骨干转接 ${backboneTransit.delta}`,
  },
  {
    ip: '89.149.180.1',
    asn: 'AS3257',
    org: 'GTT Communications Inc.',
    ptr: 'ae0-13.cr1-vce1.ip4.gtt.net',
    ptrTrait: '核心路由 cr1 · 跨区广播 US → IT',
    score: splitBackboneScore,
    verdict: '骨干网',
    deduction: `骨干 ${backboneTransit.delta} / 广播 ${broadcastIp.delta} / 分歧 ${geoCountrySplit.delta}`,
  },
  {
    ip: '213.155.130.1',
    asn: 'AS1299',
    org: 'Arelion Sweden AB',
    ptr: '无 PTR 记录（NXDOMAIN）',
    ptrTrait: '跨区广播 SE → PL',
    score: splitBackboneScore,
    verdict: '骨干网',
    deduction: `骨干 ${backboneTransit.delta} / 广播 ${broadcastIp.delta} / 分歧 ${geoCountrySplit.delta}`,
  },
] as const;

const CONTRAST_EMPIRICAL_SAMPLES = [
  {
    ip: '86.140.x.x',
    asn: 'AS2856 · BT Group',
    role: '白名单 + FCrDNS 通过',
    ptrNote: 'host86-140-x-x.range86-140.btcentralplus.com',
    score: '100 分（极度纯净）',
    verdict: '住宅家宽',
    lesson: '真家宽正例：大运营商接入段且正向回验闭环',
  },
  {
    ip: '86.54.x.x',
    asn: 'AS2856 · BT Group',
    role: '同 ASN 命中商业 VPN 库',
    ptrNote: '命中公开商业 VPN 出口清单（广播 HK → GB）',
    score: '50 分（偏杂）',
    verdict: '数据中心/机房',
    lesson: '同网段反例：细粒度前缀/单 IP 风险优先于 ASN 背景',
  },
  {
    ip: '27.114.x.x',
    asn: 'AS4713 · NTT Plala',
    role: '白名单 + FCrDNS 通过',
    ptrNote: 'i27-114-x-x.s41.a013.ap.plala.or.jp',
    score: '100 分（极度纯净）',
    verdict: '住宅家宽',
    lesson: '对照 AS2914：同属 NTT 集团，AS4713 才是日本家宽接入网',
  },
  {
    ip: '218.2.2.2',
    asn: 'AS4134 · 江苏电信',
    role: '运营商公共 DNS 反例',
    ptrNote: 'dns1.ctcdma.com（命中 dns1 基础设施词）',
    score: '移出家宽标杆',
    verdict: '基础设施反例',
    lesson: '运营商内部解析器不是家庭拨号，已由纯接入段 1.48.x.x 替代',
  },
  {
    ip: '61.115.x.x',
    asn: 'AS9595 · NTT-ME',
    role: 'ipverse content_network',
    ptrNote: '无 PTR 记录（NXDOMAIN）',
    score: '96 分（极度纯净）',
    verdict: '运营商网络 · 未确认家宽',
    lesson: '内容/接入基础设施无家宽实证，保守降档不硬标家宽',
  },
  {
    ip: '62.147.x.x',
    asn: 'AS12322 · Free SAS',
    role: 'access_provider + FCrDNS 通过',
    ptrNote: 'c5850-a2-1-62-147-x-x.dial.proxad.net',
    score: '100 分（极度纯净）',
    verdict: '住宅家宽',
    lesson: '区域宽带商同时满足接入角色与反向域正向回验',
  },
  {
    ip: '67.223.x.x',
    asn: 'AS11339 · Haxtun',
    role: 'stub（正向 A 回验未过）',
    ptrNote: '67-223-x-x.haxtuntel.net（仅反向有记录）',
    score: '96 分（极度纯净）',
    verdict: '运营商网络 · 未确认家宽',
    lesson: '宁可保守绝不瞎猜：无正向 A 记录闭环时保持未确认档',
  },
  {
    ip: '1.11.x.x',
    asn: 'AS38091 · LG HelloVision',
    role: 'stub（无 PTR）',
    ptrNote: '无 PTR 记录（NXDOMAIN）',
    score: '96 分（极度纯净）',
    verdict: '运营商网络 · 未确认家宽',
    lesson: '缺少家庭接入实证时轻扣 4 分，保留单家邮件策略豁免',
  },
] as const;

const GUIDE_FAQS: FaqEntry[] = [
  {
    q: 'AS2914（NTT America）和 AS4713（NTT OCN/Plala）都带 NTT，为什么一个是骨干网、一个是住宅家宽？',
    a: '大型跨国电信集团通常会把国际批发骨干网与本土个人宽带接入网拆成不同自治系统（ASN）独立运营。AS2914（NTT America GIN）是全球 Tier-1 纯骨干转接网络，主要服务数据中心互联、企业专线与跨洲流量转发，并不面向家庭用户办理宽带拨号；而 AS4713（NTT Communications OCN/Plala）承载大量日本本土家庭宽带用户，其终端地址常带 plala.or.jp 或 ocn.ne.jp 住宅接入命名并通过正向回验。只凭机构名里带 NTT 就一概判家宽，正是典型误判根源。',
  },
  {
    q: `骨干网 IP 纯净度拿了 ${CLEAN_BACKBONE_SCORE} 分，为什么不能算作住宅宽带？`,
    a: `纯净度衡量本次检测发现的风险。只扣骨干网属性分时，得分为 ${CLEAN_BACKBONE_SCORE} 分，属于极度纯净。住宅宽带还需要家庭接入证据。AS2914 等国际骨干网提供网络间转接服务，即使公开名单没有命中，网络类型仍标为骨干网。`,
  },
  {
    q: '显示「运营商网络 · 未确认家宽」扣 4 分，说明这个 IP 脏了吗？',
    a: '不是。96 分仍处于最高档「极度纯净 · 极低风险（90–100）」。出现该标签只说明所属 ASN 在公开名录里登记为运营商（ISP），但缺少 access_provider 接入角色、已核实家宽白名单或通过正向回验的 PTR 归属证据，引擎采取保守策略不做无证据猜测。这类地址在干净状态下同样享有接入网单家邮件策略 DNSBL 误报豁免，不会按机房或脏段重扣。',
  },
  {
    q: '为什么只看 PTR 主机名里带 res 或 bb 不能直接证明是真家宽？',
    a: '任何掌握反向 DNS 委派权的机房或专线托管商，都可以随手把服务器 PTR 改成含 res、bb、host 或 static 的主机名，甚至伪造包含大运营商子串的域名（例如 evilcomcast.net）。因此有效验证必须同时满足三道关：正向 A/AAAA 解析指回原 IP（FCrDNS）、完整 DNS 标签边界匹配受控运营商授权域后缀、且剔除 ns/dns/cr/er/gw/vps/colo 等基础设施与服务器关键词。',
  },
  {
    q: '发现某个运营商真实家宽被判成未确认，如何提交核实样本？',
    a: '可以直接前往 IPQC 公开纠错记录页（/corrections）提交该网段的典型地址、所属 ASN、运营商官方归属说明或可公开核验的 PTR 命名规律。所有经复核确认的规则调整都会同步进入开源规则元数据与基准测试集，并在公开纠错页留档，绝不接受付费改分或私下开白名单。',
  },
];

const STAR_TOOLS: readonly GuideStarToolCard[] = [
  {
    badge: '核心主工具',
    title: '复验当前出口或指定样本 IP',
    description:
      '查看 0–100 纯净度评分、家宽/骨干网/机房判定依据、PTR 正向回验状态、RIR 原生/广播与逐笔扣分账单。',
    primaryLink: { href: '/', label: 'IP 纯净度检测' },
  },
  {
    badge: 'AI 平台专查',
    title: '核对 Claude 网络环境与 9 维信号',
    description:
      '查看骨干转接网、机房与真实家宽在 Claude 9 维风控模型中的差异化权重、多域名落点与终端出口一致性。',
    primaryLink: { href: '/claude', label: 'Claude IP 检测' },
  },
  {
    badge: '透明算法与纠错',
    title: '对照源码常数或提交运营商样本',
    description:
      '查阅全部扣分常数、15 路开源数据集许可与历史误判校准日志；发现中小运营商漏收录时可直接提交核实。',
    primaryLink: { href: '/methodology', label: '公开评分方法' },
    secondaryLink: { href: '/corrections', label: '公开纠错记录' },
  },
];

const GUIDE_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': `${PAGE_URL}#breadcrumb`,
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
          name: '假家宽与骨干网 IP 实证',
          item: PAGE_URL,
        },
      ],
    },
    {
      '@type': 'TechArticle',
      '@id': `${PAGE_URL}#article`,
      headline: PAGE_H1,
      description: PAGE_DESCRIPTION,
      url: PAGE_URL,
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': PAGE_URL,
      },
      image: {
        '@type': 'ImageObject',
        url: `${PAGE_URL}/opengraph-image`,
        width: 1200,
        height: 630,
      },
      datePublished: '2026-12-09',
      dateModified: '2026-12-19',
      inLanguage: 'zh-CN',
      about: ['ASN', 'Residential IP', 'Backbone Transit', 'FCrDNS PTR'],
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
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.a,
        },
      })),
    },
  ],
};

export default function FakeResidentialBackboneIpGuidePage() {
  const backboneEntries = Object.entries(BACKBONE_TRANSIT_ASNS).map(([asn, info]) => ({
    asn: Number(asn),
    ...info,
  }));
  const ptrRuleCount = Object.keys(ASN_PTR_OWNERSHIP_RULES).length;
  const infraTokenCount = PTR_INFRA_TOKENS.size;
  const mailPolicyListText = [...MAIL_POLICY_DNSBL_NAMES].join(' / ');
  const attackListText = [...ATTACK_DNSBL_NAMES].join(' / ');

  return (
    <GuideArticleShell
      breadcrumbLabel="假家宽与骨干网 IP 实证"
      kicker="EMPIRICAL RESEARCH"
      title={PAGE_H1}
      publishedAt="2026-12-09"
      readingTimeLabel="约 6 分钟阅读"
      dataBasisLabel="基于 IPQC 68 组公开基准样本"
      protectKey="ipqc-guide-backbone-research"
      jsonLd={GUIDE_JSON_LD}
      faqTitle="假家宽与骨干网 IP 常见问题（FAQ）"
      faqs={GUIDE_FAQS}
      starTools={STAR_TOOLS}
      leadSummary={
        <p className="m-0">
          识别一个 IP 是不是真住宅家宽，不能只看自治系统（ASN）分类是否写着「ISP/运营商」，更不能只凭机构名里带着
          Telecom 或 Fiber 就下判断。基于 IPQC 仓库 <strong style={{ color: 'var(--ink-primary)' }}>68 个跨 14 类基准样本</strong>
          （2026-12-09 由初始 53 个红线校准样本扩充而来，新增 6 个纯骨干样本、6 个中小运营商样本与 3 个真家宽替换样本）的实证排查，大量被称为「假家宽」的地址，本质上来自纯骨干转接网络、缺少家庭接入实证的批发/企业段，或挂在大运营商 ASN 下的共享商业出口子段。
        </p>
      }
    >
      {/* Benchmark Dataset Composition */}
      <section className="panel-surface p-5 sm:p-6">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[19px]">
            研究数据基线：IPQC 68 组跨 14 类基准样本构成
          </h2>
          <span className="font-mono-qc text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            全部结论仅取自本站仓库基准集与公开规则源码
          </span>
        </div>
        <p className="m-0 mb-3.5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          为避免空泛概念科普，下文所有样例、分值与分类均直接取自 IPQC 自建的 68 个代表性基准集及同源评分规则。为保护隐私，公开基础设施与骨干路由接口保留完整地址供复验，住宅家宽及区域运营商接入样本一律脱敏隐去末两段（<code className="font-mono-qc">a.b.x.x</code>）及 PTR 主机名中嵌入的对应数字。
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {BENCHMARK_COMPOSITION.map((row) => (
            <div
              key={row.group}
              className="flex items-baseline justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
            >
              <div className="min-w-0">
                <strong style={{ color: 'var(--ink-primary)' }}>{row.group}</strong>
                <span className="ml-2 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {row.note}
                </span>
              </div>
              <span
                className="font-mono-qc shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-bold"
                style={{ background: 'var(--bg-paper)', color: 'var(--tone-tier5)' }}
              >
                {row.count} 例
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* H2-1: Three Common Misconceptions */}
      <section className="panel-surface p-5 sm:p-6">
        <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold sm:text-[20px]">
          一、为什么机构名带「电信 / 运营商」的 IP 常常不是真家宽？三类常见误区
        </h2>
        <p className="m-0 mb-4 text-[13.5px] leading-[1.8]" style={{ color: 'var(--ink-secondary)' }}>
          在公开自治系统名录（例如 <code className="font-mono-qc">ipverse/as-metadata</code>）中，ISP
          是一个覆盖面极广的粗粒度行业标签，同时囊括了跨洲光缆批发商、政企专线商与城市住宅宽带接入商。如果仅凭
          <code className="font-mono-qc">category = isp</code> 或机构英文关键词粗暴映射成「住宅家宽」，就会系统性踩中以下三类陷阱：
        </p>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          <div
            className="rounded-xl border p-4 text-[13px] leading-[1.75]"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <h3 className="m-0 mb-1.5 text-[14.5px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              误区 1：混淆 Tier-1 骨干网与本土接入网
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              跨国运营商常把国际转接骨干与本地家宽拆成不同 ASN。例如{' '}
              <code className="font-mono-qc">AS2914</code>（NTT America）是纯国际骨干，而面向日本家宽的是{' '}
              <code className="font-mono-qc">AS4713</code>（NTT Plala/OCN）；同理还有{' '}
              <code className="font-mono-qc">AS3491</code>（PCCW Global）对照香港家宽{' '}
              <code className="font-mono-qc">AS4760</code>（HKT），以及{' '}
              <code className="font-mono-qc">AS5511</code>（Orange OpenTransit）对照法国接入网{' '}
              <code className="font-mono-qc">AS3215</code>（Orange）。
            </p>
          </div>

          <div
            className="rounded-xl border p-4 text-[13px] leading-[1.75]"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <h3 className="m-0 mb-1.5 text-[14.5px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              误区 2：泛化英文关键词一刀切打标
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              如果把机构名包含 <code className="font-mono-qc">NTT</code>、
              <code className="font-mono-qc">TELECOM</code>、<code className="font-mono-qc">CABLE</code>、
              <code className="font-mono-qc">FIBER</code> 或{' '}
              <code className="font-mono-qc">BROADBAND</code>{' '}
              直接视作住宅宽带，不仅会把大量机房托管商（如 Fiber Hosting、Broadband Cloud）放进家宽，还会覆盖掉真实机房特征。IPQC 已收窄为精确品牌词匹配，不再采信泛化行业词。
            </p>
          </div>

          <div
            className="rounded-xl border p-4 text-[13px] leading-[1.75]"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <h3 className="m-0 mb-1.5 text-[14.5px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              误区 3：把运营商内部基础设施当家庭拨号
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              即便属于真实大型接入运营商的 ASN，内部依然包含大量公共递归 DNS、权威域名服务器、核心路由器接口与内容节点，例如{' '}
              <code className="font-mono-qc">218.2.2.2</code>（PTR 为{' '}
              <code className="font-mono-qc">dns1.ctcdma.com</code>）、
              <code className="font-mono-qc">202.175.3.8</code>（PTR 为{' '}
              <code className="font-mono-qc">vassun2.macau.ctm.net</code>）与{' '}
              <code className="font-mono-qc">61.115.x.x</code>（内容网络段），不能代表普通家庭拨号地址。
            </p>
          </div>
        </div>
      </section>

      {/* H2-2: Empirical Evidence 1 — 6 Tier-1 Backbone Samples + 16 Pure Backbone ASNs */}
      <section className="panel-surface overflow-hidden">
        <div
          className="border-b px-5 py-4 sm:px-6"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
            二、基准样本实证一：6 个 Tier-1 纯骨干网与 {backboneEntries.length} 个纯骨干 ASN 名单
          </h2>
          <p className="m-0 mt-1.5 text-[13px] leading-[1.7]" style={{ color: 'var(--ink-secondary)' }}>
            以下 6 个样本全部为公开路由/基础设施基准地址，不涉及任何个人隐私。实测结果显示：6/6
            全部识别为「骨干网」，<strong style={{ color: 'var(--ink-primary)' }}>0/6 误判为住宅家宽</strong>
            。按当前规则复算，4 个样本只扣骨干网属性 {Math.abs(backboneTransit.delta)} 分，得 {CLEAN_BACKBONE_SCORE} 分。另 2 个样本还存在跨区广播与国家分歧，得 {splitBackboneScore} 分。
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--ink-muted)' }}
              >
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">公开基准样本 IP</th>
                <th className="px-4 py-2.5 font-semibold">ASN 与机构</th>
                <th className="px-4 py-2.5 font-semibold">实测 PTR 路由命名特征</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">复算分值</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">判定结论与扣分</th>
              </tr>
            </thead>
            <tbody>
              {BACKBONE_EMPIRICAL_SAMPLES.map((row) => (
                <tr
                  key={row.ip}
                  className="border-t"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <td className="font-mono-qc px-4 py-2.5 align-top font-semibold whitespace-nowrap">
                    {row.ip}
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-mono-qc font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {row.asn}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {row.org}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-mono-qc text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                      {row.ptr}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {row.ptrTrait}
                    </div>
                  </td>
                  <td
                    className="font-mono-qc px-4 py-2.5 align-top font-bold whitespace-nowrap"
                    style={{ color: row.score >= 90 ? 'var(--tone-tier6)' : 'var(--tone-tier5)' }}
                  >
                    {row.score} 分（{row.score >= 90 ? '极度纯净' : '纯净'}）
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <span
                      className="inline-block rounded-full px-2 py-0.5 text-[11px] font-bold"
                      style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                    >
                      {row.verdict}
                    </span>
                    <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {row.deduction}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Single-source 16 pure backbone ASNs list */}
        <div
          className="border-t p-5 sm:p-6"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
        >
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-serif-qc m-0 text-[15.5px] font-bold">
              源码单一真源：逐一核实的 {backboneEntries.length} 个纯骨干转接 / 批发传输 / IXP ASN
            </h3>
            <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              直接读取 BACKBONE_TRANSIT_ASNS
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {backboneEntries.map((item) => (
              <div
                key={item.asn}
                className="flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="min-w-0">
                  <span
                    className="font-mono-qc mr-2 font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    AS{item.asn}
                  </span>
                  <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {item.provider}
                  </span>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {item.note}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div
            className="mt-4 rounded-xl border p-3.5 text-[12.5px] leading-[1.75]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            <strong style={{ color: 'var(--ink-primary)' }}>
              边界透明披露：为什么刻意移出 3 个混合运营商与 4 个大型混合 Tier-1？
            </strong>
            <br />
            名单逐一核实后，刻意将含大量真实家宽接入的{' '}
            <code className="font-mono-qc">AS6830</code>（Liberty Global，欧洲住宅宽带）、
            <code className="font-mono-qc">AS9304</code>（HGC，香港住宅宽带）与{' '}
            <code className="font-mono-qc">AS20055</code>（Ziply / Wholesail，美国住宅光纤）移出纯骨干名单；同时保留混合型大运营商{' '}
            <code className="font-mono-qc">AS701</code>（Verizon）、
            <code className="font-mono-qc">AS3320</code>（Deutsche Telekom）、
            <code className="font-mono-qc">AS7018</code>（AT&amp;T）与{' '}
            <code className="font-mono-qc">AS2856</code>（BT）在住宅接入白名单中，仅对其具体的云或商业 VPN 子段按单 IP 细粒度识别，防止「一刀切」误伤千万真实宽带家庭用户。
          </div>
        </div>
      </section>

      {/* H2-3: Empirical Evidence 2 — Small ISP Intermediate Tier & FCrDNS PTR */}
      <section className="panel-surface overflow-hidden">
        <div
          className="border-b px-5 py-4 sm:px-6"
          style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
        >
          <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
            三、基准样本实证二：小运营商为什么需要「未确认家宽」中间档与 PTR 正向回验？
          </h2>
          <p className="m-0 mt-1.5 text-[13px] leading-[1.75]" style={{ color: 'var(--ink-secondary)' }}>
            在 <code className="font-mono-qc">ipverse</code> 中标注为{' '}
            <code className="font-mono-qc">cat=&apos;isp&apos;</code> 的自治系统里，存在大量网络角色为{' '}
            <code className="font-mono-qc">stub</code> 或为空的区域性中小运营商，这里天然存在一个两难悖论：如果全部默认判成「住宅家宽」，就会把缺乏实证的企业专线与托管批发段放过去；如果全部判成「机房」，又会严重误伤真实地方宽带用户。
          </p>
        </div>

        <div className="space-y-4 p-5 text-[13px] leading-[1.8] sm:p-6" style={{ color: 'var(--ink-secondary)' }}>
          <p className="m-0">
            IPQC 的解法是引入保守过渡档——
            <strong style={{ color: 'var(--ink-primary)' }}>
              「运营商网络 · 未确认家宽」（轻扣 {Math.abs(SCORING_CONSTANTS.ispUnverified.delta)} 分，干净状态 96 分极度纯净）
            </strong>
            ，同时把实时 DNSBL 单命中豁免改按「名单性质 × 网络类型」严格分层：仅对接入网（住宅家宽、移动蜂窝、未确认家宽）命中单家邮件策略名单（
            <code className="font-mono-qc">{mailPolicyListText}</code>
            ）时豁免防动态拨号误伤；攻击扫描类名单（
            <code className="font-mono-qc">{attackListText}</code>
            ）以及纯骨干网、数据中心机房则永不豁免。
          </p>

          <div
            className="rounded-xl border p-4"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <h3 className="m-0 mb-2 text-[14.5px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              PTR 反向解析升级为「已确认家宽」必须同时通过的三道防伪关
            </h3>
            <ol className="m-0 list-decimal space-y-1.5 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>FCrDNS 双向闭环回验</strong>：不仅通过 DoH
                查到反向 PTR 主机名，还必须再正向解析该主机名的 A/AAAA 记录，确认确实指回原 IP；单向挂名一律不升级。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  受控 {ptrRuleCount} 组运营商授权域后缀表（完整 DNS 标签边界）
                </strong>
                ：直接对照源码 <code className="font-mono-qc">ASN_PTR_OWNERSHIP_RULES</code> 的{' '}
                {ptrRuleCount} 条已核实规则，严格按点号标签边界比对后缀，拒绝{' '}
                <code className="font-mono-qc">evilcomcast.net</code> 一类子串欺骗；纯骨干 ASN 永不通过 PTR 升级。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  拦截 {infraTokenCount} 个基础设施词与孤立模糊片段
                </strong>
                ：一旦主机名命中 <code className="font-mono-qc">ns</code>/
                <code className="font-mono-qc">dns</code>/<code className="font-mono-qc">cr</code>/
                <code className="font-mono-qc">er</code>/<code className="font-mono-qc">gw</code>/
                <code className="font-mono-qc">vps</code>/<code className="font-mono-qc">colo</code>/
                <code className="font-mono-qc">vassun</code> 等 {infraTokenCount} 个服务端标识，或仅出现未备案的孤立{' '}
                <code className="font-mono-qc">bb</code>/<code className="font-mono-qc">res</code>/
                <code className="font-mono-qc">host</code>/<code className="font-mono-qc">static</code>{' '}
                片段，均拒绝升级为真家宽。
              </li>
            </ol>
          </div>
        </div>

        {/* Empirical Table 2: 8 Own Benchmark Samples */}
        <div className="overflow-x-auto border-t" style={{ borderColor: 'var(--border-default)' }}>
          <table className="w-full min-w-[740px] border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11.5px]"
                style={{ borderColor: 'var(--border-default)', color: 'var(--ink-muted)' }}
              >
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">样本 IP</th>
                <th className="px-4 py-2.5 font-semibold">ASN 与属性</th>
                <th className="px-4 py-2.5 font-semibold">PTR / 证据详情</th>
                <th className="px-4 py-2.5 font-semibold whitespace-nowrap">实测分值</th>
                <th className="px-4 py-2.5 font-semibold">判定与实证要点</th>
              </tr>
            </thead>
            <tbody>
              {CONTRAST_EMPIRICAL_SAMPLES.map((row) => (
                <tr
                  key={row.ip}
                  className="border-t"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <td className="font-mono-qc px-4 py-2.5 align-top font-semibold whitespace-nowrap">
                    {row.ip}
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {row.asn}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {row.role}
                    </div>
                  </td>
                  <td className="font-mono-qc px-4 py-2.5 align-top text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                    {row.ptrNote}
                  </td>
                  <td className="font-mono-qc px-4 py-2.5 align-top font-bold whitespace-nowrap" style={{ color: 'var(--ink-primary)' }}>
                    {row.score}
                  </td>
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {row.verdict}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {row.lesson}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div
          className="border-t px-5 py-3 text-[12px] sm:px-6"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-muted)',
          }}
        >
          注：除公开 DNS <code className="font-mono-qc">218.2.2.2</code> 外，上表住宅与接入网段样本均按 <code className="font-mono-qc">a.b.x.x</code> 脱敏展示。特别观察 <code className="font-mono-qc">67.223.x.x</code>（美国 Haxtun Telephone，AS11339）：虽反向查到{' '}
          <code className="font-mono-qc">67-223-x-x.haxtuntel.net</code>，但因正向 A 记录回验未通过，IPQC
          仍保守保留 96 分「运营商网络 · 未确认家宽」，宁可保守、绝不无证据猜测。
        </div>
      </section>

      {/* H2-4: 4-Step Verification Framework + Compliance Notice */}
      <section className="panel-surface p-5 sm:p-6">
        <h2 className="font-serif-qc m-0 mb-3 text-[18px] font-bold sm:text-[20px]">
          四、按优先级自查真假家宽的四步框架（只看公开网络证据）
        </h2>
        <p className="m-0 mb-4 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          当你拿到一个宣称「纯净住宅宽带」的地址时，建议按以下从细粒度到粗粒度的四步顺序核查，避免被单一字段误导：
        </p>

        <ol className="m-0 list-decimal space-y-3 pl-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <li>
            <strong style={{ color: 'var(--ink-primary)' }}>
              先看具体 IP 与前缀是否命中云段、商业 VPN、Tor 或黑名单
            </strong>
            ：细粒度地址证据永远高于 ASN 背景。正如上表同属英国 BT（AS2856）的对照样本：
            <code className="font-mono-qc">86.140.x.x</code> 是 100 分真实家宽，而{' '}
            <code className="font-mono-qc">86.54.x.x</code> 命中公开商业 VPN 出口清单后直接判为「数据中心/机房」50 分偏杂。
          </li>
          <li>
            <strong style={{ color: 'var(--ink-primary)' }}>
              再核对 ASN 属于纯骨干转接、数据中心还是接入型运营商
            </strong>
            ：对照 PeeringDB、CAIDA 与上方 {backboneEntries.length} 个纯骨干 ASN 名单，把 AS2914、AS3356、AS174、AS6461 等批发转接网与本土家庭宽带接入 ASN 分开。
            需要逐项自查并留存脱敏结果时，可以用{' '}
            <Link href="/residential-ip-check" className="font-semibold underline underline-offset-3">
              住宅 IP 验收单
            </Link>
            列出支持、冲突和未确认的项目。
          </li>
          <li>
            <strong style={{ color: 'var(--ink-primary)' }}>
              核对五大 RIR 登记国与多地理库国家是否一致
            </strong>
            ：跨国租赁或刚迁移的广播段（例如登记国 US 却广播定位至 IT，或登记国 HK 却广播至 GB）往往伴随地理库滞后，可以在{' '}
            <Link href="/native-ip-check" className="font-semibold underline underline-offset-3">
              原生 IP 检测
            </Link>
            中逐项查看登记国和各定位库的记录。
          </li>
          <li>
            <strong style={{ color: 'var(--ink-primary)' }}>
              最后核对 PTR 命名与正向回验，并区分「干净」与「家宽」
            </strong>
            ：查看反向域名是否通过正向 A/AAAA 回验、是否归属对应运营商授权后缀且不含路由/服务器关键词。即使纯净度达到 {CLEAN_BACKBONE_SCORE} 分，仍需单独核实家庭接入证据。
          </li>
        </ol>

        <div
          className="mt-5 rounded-xl border p-4 text-[12.5px] leading-[1.72]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-secondary)',
          }}
        >
          <strong style={{ color: 'var(--ink-primary)' }}>合规与客观边界提醒：</strong>
          本文所有数据、样本与分析框架仅用于解释公开网络拓扑与 IP 层属性特征，不涉及账号历史、注册信息、支付方式或具体使用行为，也不构成任何在线平台账号安全、稳定性或风控通过承诺。
        </div>
      </section>
    </GuideArticleShell>
  );
}
