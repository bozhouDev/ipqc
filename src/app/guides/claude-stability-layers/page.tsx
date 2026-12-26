import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GuideArticleShell,
  type GuideStarToolCard,
} from '@/components/guides/GuideArticleShell';
import type { FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_URL = 'https://ipqc.cc/guides/claude-stability-layers';
// 标题、H1、描述严格不含「检测」「环境检测」，避免与 /claude 主词互抢
const PAGE_TITLE = 'Claude 访问异常怎么排查？五层归因与六类现象定位';
const PAGE_H1 = 'Claude 稳定使用排查边界与异常定位指南';
const PAGE_DESCRIPTION =
  '403、反复人机验证、Claude Code 报错、429 用量上限与登录回调失败排查：分清网络、浏览器、账号、支付与使用行为五层归因，按现象定位对应核对入口。';
const PUBLISHED_AT = '2026-12-11';

const SUPPORT_URL = 'https://support.claude.com/';
const STATUS_URL = 'https://status.claude.com';
const REGIONS_URL = 'https://www.anthropic.com/legal/supported-regions';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    'Claude 403 排查',
    'Claude 反复人机验证',
    'Claude Code 报错排查',
    'Claude 429 用量上限',
    'Claude 登录回调失败',
    'ipqc',
  ],
  alternates: { canonical: '/guides/claude-stability-layers' },
  openGraph: {
    type: 'article',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: PAGE_URL,
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    publishedTime: PUBLISHED_AT,
    modifiedTime: PUBLISHED_AT,
    images: [{ url: '/claude/opengraph-image', width: 1200, height: 630, alt: PAGE_H1 }],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: ['/claude/opengraph-image'],
  },
};

interface LayerRow {
  layer: string;
  scope: string;
  measurable: '能' | '部分' | '不能';
  measureClass: 'is-official' | 'is-repro' | 'is-none';
  items: string;
  outside: string;
  backLink?: { href: string; label: string };
}

const LAYERS: readonly LayerRow[] = [
  {
    layer: '网络出口',
    scope: '公网出口 IP 归属地区、网络类型（家宽/机房/转租）、黑名单、多域名分流、DNS / WebRTC / IPv6 与终端出口一致性',
    measurable: '能',
    measureClass: 'is-official',
    items: '地区支持、IP 纯净度、接口连通、线路一致、三类泄露、7 日稳定、终端出口',
    outside: '平台私有风控名单与单节点历史共享记录',
    backLink: { href: '/claude', label: '去 /claude 核对这几项 →' },
  },
  {
    layer: '设备与浏览器',
    scope: '时区与语言设置、系统时钟偏差、自动化控制标记、浏览器扩展、Cookie / 会话存储与本地环境变量',
    measurable: '部分',
    measureClass: 'is-repro',
    items: '时区与语言比对、浏览器特征与时钟一致、可读本机信号',
    outside: '扩展拦截、第三方 Cookie 策略、已损坏的本地缓存与会话状态',
    backLink: { href: '/claude', label: '去 /claude 看浏览器与本机信号 →' },
  },
  {
    layer: '账号',
    scope: '注册邮箱与验证记录、手机号绑定、身份核验（KYC）状态、组织或工作区权限及历史合规记录',
    measurable: '不能',
    measureClass: 'is-none',
    items: '网页工具无法读取账号内部状态',
    outside: '登录 Claude 账号设置页或查阅 Anthropic 官方帮助中心',
  },
  {
    layer: '支付',
    scope: '发卡行地区、账单地址、扣款渠道（网页卡付 / 应用商店订阅）与风控拒付记录',
    measurable: '不能',
    measureClass: 'is-none',
    items: '网页工具无法读取支付与账单状态',
    outside: '查阅账单记录与 Anthropic 帮助中心账单说明',
  },
  {
    layer: '使用行为',
    scope: '并发请求频率、会话窗口消息用量、短时跨区多端并发、调用内容是否触发使用政策',
    measurable: '不能',
    measureClass: 'is-none',
    items: '网页工具无法读取用量配额与对话记录',
    outside: '查看账号用量页面、API 控制台限额与 Anthropic 官方帮助中心',
  },
];

interface SymptomCard {
  id: string;
  title: string;
  firstExclude: string;
  canCheck: string;
  cannotCheck: string;
  nextStep: string;
  reverseNote?: string;
  links: Array<{ label: string; href: string; external?: boolean }>;
}

const SYMPTOMS: readonly SymptomCard[] = [
  {
    id: 'symptom-403',
    title: '一、页面打不开或接口返回 403',
    firstExclude: '先看 Claude 官方状态页中 claude.ai 与 Claude API 是否存在进行中的故障或维护。',
    canCheck:
      '核对出口归属地区是否在 Anthropic 公开支持名单内、4 个核心域名实测状态、IP 是否命中公开黑名单或公共机房段，以及网页与接口是否存在跨区线路不一致。',
    cannotCheck:
      '账号本身是否被限制、组织级权限配置、以及特定 WAF 规则针对单一请求的临时拒绝。',
    nextStep:
      '若本页显示出口不在支持名单或域名实测返回地区受限，优先从网络出口层核对；若网络项均正常且官方无故障，再对照账号权限与官方帮助中心。',
    links: [
      { label: '回 /claude 展开 403 实测对照 →', href: '/claude#triage-403' },
      { label: 'Claude 官方状态页 ↗', href: STATUS_URL, external: true },
    ],
  },
  {
    id: 'symptom-captcha',
    title: '二、反复弹出人机验证',
    firstExclude: '先确认 claude.ai 官方状态是否出现性能下降或异常波动。',
    canCheck:
      '重点核对 IP 纯净度与网络类型（高复用公共机房、黑名单或相邻网段污染）、浏览器特征（自动化标记或时钟偏差）、7 日出口跳变情况与海外 STUN / DNS / IPv6 跨界信号。',
    cannotCheck:
      '浏览器隐私扩展阻断验证脚本、第三方 Cookie 被禁导致验证票据无法留存，以及同一出口下其他用户的近期流量行为。',
    nextStep:
      '若网络项出现明显高危或跨界扣分，先定位对应项；若网络项干净，排查浏览器无痕/扩展与 Cookie 留存，再参考官方帮助中心。',
    links: [
      { label: '回 /claude 展开人机验证对照 →', href: '/claude#triage-captcha' },
      { label: 'Anthropic 帮助中心 ↗', href: SUPPORT_URL, external: true },
    ],
  },
  {
    id: 'symptom-cli',
    title: '三、Claude Code 终端报错或与网页表现不一致',
    firstExclude: '先核对官方状态页中 Claude Code 与 Claude API 组件是否正常。',
    canCheck:
      '在电脑端运行只读终端核对，对比浏览器与终端访问 ipqc.cc 的出口是否一致；核对 api.anthropic.com 实测状态与多域名线路是否分裂，并可用只读命令检查终端已设置的代理相关环境变量名（不输出变量值）。',
    cannotCheck:
      '本地命令行版本缺陷、API Key 余额与权限、自定义接口地址的服务端故障，以及本机防火墙或回环地址被转发导致的连接中断。',
    nextStep:
      '先通过终端核对确认两边出口一致，再检查是否为 429 用量限制或本地登录回调异常，避免把终端配额/凭证问题误判为出口故障。',
    links: [
      { label: '回 /claude#terminal 核对终端出口 →', href: '/claude#terminal' },
      { label: '回 /claude 展开 Claude Code 对照 →', href: '/claude#triage-cli' },
    ],
  },
  {
    id: 'symptom-429',
    title: '四、返回 429 或提示达到用量上限',
    firstExclude: '先看官方状态页是否有大面积限流或服务降级通告。',
    canCheck: '仅能确认当前网络链路是否可达；网页端无法读取你的订阅档位、剩余额度或每分钟速率配额。',
    cannotCheck: '订阅周期内的动态会话用量窗口、API Tier 速率限制（RPM / TPM）与并发请求数。',
    nextStep: '等待用量窗口重置、检查账号用量页或 API 控制台限额，无需因为正常限流去排查或更换网络出口。',
    reverseNote:
      '反向分诊：429 与消息上限通常和账号用量、请求并发或官方限流有关，不是出口 IP 的问题，网络工具测不到额度余量。',
    links: [
      { label: 'Claude 官方状态页 ↗', href: STATUS_URL, external: true },
      { label: 'Anthropic 帮助中心 ↗', href: SUPPORT_URL, external: true },
    ],
  },
  {
    id: 'symptom-login',
    title: '五、网页登录循环或终端 OAuth 回调失败',
    firstExclude: '先看官方状态页是否存在登录或鉴权组件异常。',
    canCheck: '可先在 /claude 核对 claude.ai、console.anthropic.com 等核心域名是否正常连通、延迟是否异常。',
    cannotCheck:
      '浏览器第三方 Cookie 与跨站跟踪拦截、广告拦截扩展阻断回调、以及命令行本机回环地址（localhost / 127.0.0.1）被系统或终端环境变量转发导致回调超时。',
    nextStep:
      '确认域名连通正常后，优先检查浏览器扩展/Cookie 设置，或核对终端本机回环地址是否未被转发。',
    reverseNote:
      '反向分诊：多数情况下与浏览器 Cookie、扩展拦截或本机回环回调设置有关；先在 /claude 排除域名不通后，再查浏览器与本机回调链路。',
    links: [
      { label: '回 /claude 核对域名连通 →', href: '/claude#qc-eps-claude' },
      { label: 'Anthropic 帮助中心 ↗', href: SUPPORT_URL, external: true },
    ],
  },
  {
    id: 'symptom-account',
    title: '六、触发账号核验或提示账号停用',
    firstExclude: '先查看官方邮箱通知与官方状态页，区分偶发系统异常与正式账号处置。',
    canCheck: '仅能复核你当前所使用的网络出口是否存在明显硬伤（如受限地区、黑名单、跨国高频跳变），作为事后参考。',
    cannotCheck: '触发核验或停用的真实内部原因、历史支付与注册信息、以及账号是否可恢复。',
    nextStep: '以 Anthropic 官方邮件指引与官方帮助中心入口为准，切勿向任何第三方网站提交会话 Cookie、账号凭证或身份证明。',
    links: [
      { label: 'Claude 手机验证与身份验证（KYC）官方流程说明 →', href: '/guides/claude-kyc-verification' },
      { label: 'Anthropic 帮助中心 ↗', href: SUPPORT_URL, external: true },
      { label: 'Anthropic 支持地区名单 ↗', href: REGIONS_URL, external: true },
    ],
  },
];

interface EvidenceRow {
  claim: string;
  level: '官方实证' | '可复现实测' | '二手报道' | '无可靠依据';
  badgeClass: 'is-official' | 'is-repro' | 'is-second' | 'is-none';
  note: string;
  updatedAt: string;
}

const EVIDENCE_ROWS: readonly EvidenceRow[] = [
  {
    claim: '不在 Anthropic 支持地区名单内的出口会被拒绝访问',
    level: '官方实证',
    badgeClass: 'is-official',
    note: 'Anthropic 公开文档明确列出了支持地区名单，受限地区访问会触发地区拦截。',
    updatedAt: '2026-12',
  },
  {
    claim: '“返回 401 说明 IP 没问题，返回 403 就说明整个段被封”',
    level: '可复现实测',
    badgeClass: 'is-repro',
    note: '说法不成立。无 Key 请求返回 401 仅说明本次到达鉴权层；403 也可能是策略、权限或单次请求原因，需结合响应正文判断。',
    updatedAt: '2026-12',
  },
  {
    claim: '“Claude Code 会对 Asia/Shanghai 等大陆时区做特殊处理”',
    level: '二手报道',
    badgeClass: 'is-second',
    note: '源自 2026-07-01 the-decoder 与 aiweekly 的二手转述（详见 /claude 常见问题「Claude Code 与时区报道」附带原文与官方 CHANGELOG 链接）；截至 2026-12 官方更新日志未见记载，本站无法核实你当前版本的实际行为，且不因大陆时区单独扣分。',
    updatedAt: '2026-12',
  },
  {
    claim: '“机房 IP 比住宅家宽更容易触发额外校验”',
    level: '二手报道',
    badgeClass: 'is-second',
    note: '属于广泛社区经验与网络复用特征推断，Anthropic 未公开具体风控权重；本站仅按客观机房/复用属性作透明扣分参考。',
    updatedAt: '2026-12',
  },
  {
    claim: '“浏览器语言设成中文就会直接封号”',
    level: '无可靠依据',
    badgeClass: 'is-none',
    note: '缺乏公开实证；全球大量双语开发者使用中文界面，本页语言与时区差异合计封顶仅扣 5 分，不打高危。',
    updatedAt: '2026-12',
  },
  {
    claim: '“拿了高分就一定不会弹验证或被封号”',
    level: '无可靠依据',
    badgeClass: 'is-none',
    note: '高分只代表网络与浏览器客观信号未见明显扣分，不覆盖账号、支付与使用行为，绝不构成任何保证。',
    updatedAt: '2026-12',
  },
  {
    claim: '“用量上限按时间窗口动态重置”',
    level: '官方实证',
    badgeClass: 'is-official',
    note: '订阅方案的消息配额与 API 速率限制均由平台按窗口计量，具体额度说明以 Anthropic 帮助中心最新页面为准。',
    updatedAt: '2026-12',
  },
];

const GUIDE_FAQS: FaqEntry[] = [
  {
    q: 'Claude 返回 403，一定是出口 IP 被封了吗？',
    a: '不一定。403 只代表本次请求被拒绝，可能来自受限地区出口、边缘策略拦截，也可能是账号权限、请求头或官方临时故障。建议先看 Claude 官方状态，再对照地区支持与 4 个域名实测，不要单凭一次 403 直接下结论。',
  },
  {
    q: '遇到 429 或用量上限提示，需要折腾网络出口吗？',
    a: '多数情况下不需要。429 和消息上限通常对应账号订阅窗口配额、API 速率限制或官方短暂限流，网络层工具无法读取你的配额余量，先看官方状态页和账号用量说明即可。',
  },
  {
    q: '本站会提供账号注册、支付渠道或规避限制方面的教程吗？',
    a: '不会。IPQC 定位为评分客观、算法公开的网络环境诊断工具，只提供只读网络观测与公开扣分说明，不提供账号买卖、支付渠道或地区限制规避教程。',
  },
];

const STAR_TOOLS: readonly GuideStarToolCard[] = [
  {
    badge: '实时核对',
    title: '核对当前 Claude 网络环境',
    description: '实测 4 个核心域名连通、9 维网络与浏览器信号、7 日出口变化与官方服务状态。',
    primaryLink: { href: '/claude', label: '返回 /claude 实测' },
  },
  {
    badge: '终端一致性',
    title: '对比网页与 Claude Code 终端出口',
    description: '生成 2 分钟有效的只读命令，确认本机终端与浏览器访问本站是否同出口。',
    primaryLink: { href: '/claude#terminal', label: '直达终端核对入口' },
  },
  {
    badge: '规则透明',
    title: '查看全部扣分常数与数据来源',
    description: '公开每一项扣分权重、硬上限与数据源边界，支持逐笔复算。',
    primaryLink: { href: '/methodology', label: '公开评分方法' },
    secondaryLink: { href: '/privacy', label: '隐私边界说明' },
  },
];

const GUIDE_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': `${PAGE_URL}#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: 'https://ipqc.cc/' },
        { '@type': 'ListItem', position: 2, name: 'Claude 排查边界指南', item: PAGE_URL },
      ],
    },
    {
      '@type': 'TechArticle',
      '@id': `${PAGE_URL}#article`,
      headline: PAGE_H1,
      description: PAGE_DESCRIPTION,
      url: PAGE_URL,
      inLanguage: 'zh-CN',
      datePublished: PUBLISHED_AT,
      dateModified: PUBLISHED_AT,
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

export default function ClaudeStabilityLayersGuidePage() {
  return (
    <GuideArticleShell
      breadcrumbLabel="Claude 排查边界与异常定位"
      kicker="TROUBLESHOOTING"
      title={PAGE_H1}
      publishedAt={PUBLISHED_AT}
      readingTimeLabel="约 5 分钟阅读"
      dataBasisLabel="公开资料 + 本站可复现实测"
      protectKey="ipqc-guide-claude-stability-layers"
      jsonLd={GUIDE_JSON_LD}
      leadLabel="一句话结论"
      leadSummary={
        <p className="m-0">
          遇到访问异常先分层、再动手。<strong>网络出口层</strong>可以在{' '}
          <Link href="/claude" className="font-semibold underline underline-offset-3">
            Claude IP 检测页
          </Link>{' '}
          实测；<strong>设备与浏览器层</strong>能部分实测；<strong>账号、支付、使用行为</strong>
          三层网页测不到，需要到官方帮助中心或账号设置里核对。429 用量上限与登录回调失败，多数情况下不是出口 IP 的问题。
        </p>
      }
      faqTitle="排查边界常见问题"
      faqs={GUIDE_FAQS}
      starSectionTitle="回到客观实测与公开规则"
      starTools={STAR_TOOLS}
    >
      <div className="qc-scope space-y-7">
        {/* 1. 五层归因总览表 */}
        <section id="layers" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            一、五层归因总览：哪些能实测，哪些网页看不到
          </h2>
          <p className="m-0 mb-3.5 text-[14px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
            很多用户拿着网络高分却依然遇到弹窗或报错，根因往往是把五层混在了一起。下表按排查边界拆开，方便你先定位责任层，避免在无关环节空转：
          </p>

          <div
            className="overflow-x-auto rounded-2xl border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <table className="qc-gd-tbl">
              <thead>
                <tr>
                  <th className="qc-gd-th">层</th>
                  <th className="qc-gd-th">包括什么</th>
                  <th className="qc-gd-th">/claude 能否实测</th>
                  <th className="qc-gd-th">对应核对项</th>
                  <th className="qc-gd-th">测不到时去哪看</th>
                </tr>
              </thead>
              <tbody>
                {LAYERS.map((row) => (
                  <tr key={row.layer}>
                    <td className="qc-gd-td font-semibold" style={{ color: 'var(--ink-primary)', whiteSpace: 'nowrap' }}>
                      {row.layer}
                    </td>
                    <td className="qc-gd-td">{row.scope}</td>
                    <td className="qc-gd-td">
                      <span className={`qc-ev ${row.measureClass}`}>{row.measurable}</span>
                    </td>
                    <td className="qc-gd-td">
                      <div>{row.items}</div>
                      {row.backLink ? (
                        <div className="mt-1">
                          <Link href={row.backLink.href} className="qc-lookup">
                            {row.backLink.label}
                          </Link>
                        </div>
                      ) : null}
                    </td>
                    <td className="qc-gd-td">{row.outside}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 2. 六个高频现象排查顺序 */}
        <section id="symptoms" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            二、六类高频现象排查顺序
          </h2>
          <p className="m-0 mb-3.5 text-[14px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
            按“先排除官方故障 → 再看本站可实测信号 → 最后核对网络以外因素”的固定顺序逐项排除。也可以在{' '}
            <Link href="/claude" className="font-semibold underline underline-offset-3">
              Claude 检测页
            </Link>{' '}
            选择对应的症状，直接跳到排查步骤。若怀疑网页与接口分流或双栈走线不一致，可先核对{' '}
            <Link href="/ip-outbound-test" className="font-semibold underline underline-offset-3">
              多站出口对比
            </Link>{' '}
            与{' '}
            <Link href="/ipv6-test" className="font-semibold underline underline-offset-3">
              IPv6 双栈出口对照
            </Link>
            ：
          </p>

          <div className="space-y-3.5">
            {SYMPTOMS.map((s) => (
              <div key={s.id} id={s.id} className="qc-sym">
                <h3
                  className="font-serif-qc m-0 text-[15.5px] font-bold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {s.title}
                </h3>
                <dl className="qc-sym-dl">
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    先排除
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {s.firstExclude}
                  </dd>
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    本站能核对
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {s.canCheck}
                  </dd>
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    本站测不到
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {s.cannotCheck}
                  </dd>
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    下一步去哪
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {s.nextStep}
                  </dd>
                </dl>

                {s.reverseNote ? <div className="qc-sym-rev">{s.reverseNote}</div> : null}

                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
                  {s.links.map((lk) =>
                    lk.external ? (
                      <a
                        key={lk.href}
                        href={lk.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="qc-lookup"
                      >
                        {lk.label}
                      </a>
                    ) : (
                      <Link key={lk.href} href={lk.href} className="qc-lookup">
                        {lk.label}
                      </Link>
                    ),
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 3. 常见传闻证据等级表 */}
        <section id="evidence" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            三、常见传闻与说法的证据等级
          </h2>
          <p className="m-0 mb-3.5 text-[14px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
            社区讨论里常把官方文档、可复现实测与未证实推测混为一谈。下表按四级证据标清出处与核查日期，避免把无依据的说法当成硬标准：
          </p>

          <div
            className="overflow-x-auto rounded-2xl border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <table className="qc-gd-tbl">
              <thead>
                <tr>
                  <th className="qc-gd-th">常见说法</th>
                  <th className="qc-gd-th">证据等级</th>
                  <th className="qc-gd-th">客观说明</th>
                  <th className="qc-gd-th">核查日期</th>
                </tr>
              </thead>
              <tbody>
                {EVIDENCE_ROWS.map((row) => (
                  <tr key={row.claim}>
                    <td className="qc-gd-td font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {row.claim}
                    </td>
                    <td className="qc-gd-td">
                      <span className={`qc-ev ${row.badgeClass}`}>{row.level}</span>
                    </td>
                    <td className="qc-gd-td">{row.note}</td>
                    <td className="qc-gd-td font-mono-qc whitespace-nowrap">{row.updatedAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 4. 本站中立边界 */}
        <section id="boundary" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            四、本站的中立边界
          </h2>
          <div
            className="rounded-2xl border p-5 text-[13.5px] leading-[1.8]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <ul className="m-0 list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>本站提供：</strong>
                只读网络与浏览器环境诊断、可逐笔复算的公开评分规则、以及官方状态与权威文档出处。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>本站不提供：</strong>
                账号注册与买卖、支付或礼品卡渠道，以及针对地区限制的规避教程。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>本站不判断：</strong>
                任何账号是否会触发身份核验或被停用；所有评分仅限当前网络层客观观测。
              </li>
            </ul>
            <div className="mt-3.5 flex flex-wrap gap-x-4 gap-y-1.5">
              <Link href="/claude" className="qc-lookup">
                回到 /claude 实测当前出口 →
              </Link>
              <Link href="/claude#terminal" className="qc-lookup">
                核对网页与 Claude Code 终端出口 →
              </Link>
            </div>
          </div>
        </section>
      </div>
    </GuideArticleShell>
  );
}
