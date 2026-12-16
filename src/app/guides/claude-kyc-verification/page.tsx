import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GuideArticleShell,
  type GuideStarToolCard,
} from '@/components/guides/GuideArticleShell';
import type { FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_URL = 'https://ipqc.cc/guides/claude-kyc-verification';
// 注意：根 layout 的 title.template 会自动追加「 | IPQC」；标题、H1、描述与面包屑严格不含「检测」二字
const PAGE_TITLE =
  'Claude 手机验证与身份验证（KYC）官方流程说明 - 支持地区、材料核对与官方支持指南';
const PAGE_H1 = 'Claude 手机验证与身份验证（KYC）官方流程与自查说明';
const PAGE_DESCRIPTION =
  '依据 Anthropic 官方帮助梳理 Claude 手机验证与身份验证（KYC）官方流程、Persona 实体证件材料要求、支持地区政策与防钓鱼核验步骤，并说明网络连通性只读核对边界。';
const PUBLISHED_AT = '2026-12-16';

const CLAUDE_SUPPORT_URL = 'https://support.claude.com/en/';
const SUPPORTED_REGIONS_URL = 'https://www.anthropic.com/legal/supported-regions';
const API_SUPPORTED_REGIONS_URL = 'https://platform.claude.com/docs/en/api/supported-regions';
const CLAUDE_CODE_TROUBLESHOOTING_URL = 'https://code.claude.com/docs/en/troubleshooting';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    'Claude 身份验证',
    'Claude 手机验证',
    'Claude KYC',
    'Persona 身份核验',
    'Anthropic 支持地区',
    'Claude 官方支持流程',
    'ipqc',
  ],
  alternates: { canonical: '/guides/claude-kyc-verification' },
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

interface VerificationComparisonRow {
  dimension: string;
  phoneVerification: string;
  identityKyc: string;
}

const VERIFICATION_COMPARISON_ROWS: readonly VerificationComparisonRow[] = [
  {
    dimension: '官方名称与定位',
    phoneVerification: '注册/登录手机验证（Phone Verification）与可选短信两步验证（2FA）',
    identityKyc: '身份或企业验证（Identity / Business Verification，常称 KYC）',
  },
  {
    dimension: '常见出现场景',
    phoneVerification: '新账号注册时的常规短信 6 位验证码环节；账号安全设置中的可选短信 2FA',
    identityKyc: '官方例行平台完整性核验、安全合规审查或开放特定产品能力时按需触发',
  },
  {
    dimension: '核验执行方',
    phoneVerification: 'Anthropic / Claude 官方账号验证流程直接下发短信',
    identityKyc: 'Anthropic 委托第三方合规服务商 Persona Identities（withpersona.com）处理',
  },
  {
    dimension: '可接受条件与材料',
    phoneVerification: '官方支持地区的实体移动手机号；单个手机号最多绑定 3 个账号',
    identityKyc:
      '个人：有效期内政府签发实体带照片证件（护照、驾照、国民身份证）及实时自拍；企业：法定名称、地址、注册号与对应证件',
  },
  {
    dimension: '明确不接受项',
    phoneVerification: 'VoIP 号码、Google Voice、应用生成的临时号与固定电话',
    identityKyc:
      '复印件、截图、扫描件、手机电子证件、学生证/工牌，以及过期或临时纸质证件',
  },
  {
    dimension: '流程约束与变更规则',
    phoneVerification: '注册阶段属于必经环节、无法省略，验证完成后无法自助更换绑定号码',
    identityKyc: '须按官方弹窗指引完成；核验结果与账号权限由 Anthropic 官方独立决定',
  },
];

interface ComplianceStep {
  id: string;
  step: string;
  title: string;
  action: string;
  note: string;
}

const COMPLIANCE_STEPS: readonly ComplianceStep[] = [
  {
    id: 'step-domain-check',
    step: '步骤 1',
    title: '核对官方原生跳转域名，防范仿冒与非官方服务',
    action:
      '确认入口仅来自 claude.ai，身份验证页仅经官方原生链路跳转至 withpersona.com。',
    note: '警惕第三方仿冒站或声称可替他人提交材料的非官方服务，切勿泄露验证码、证件照片或人脸视频。',
  },
  {
    id: 'step-documents-check',
    step: '步骤 2',
    title: '备齐有效实体原件，核对材料与设备环境',
    action:
      '个人使用有效期内的政府签发实体带照片证件（护照、驾照或国民身份证）；企业备齐法定名称、地址、注册号与对应证件。',
    note: '确认摄像头权限正常、光线充足无反光，浏览器已启用 JavaScript 且未拦截验证组件；勿提交复印件、截图、扫描件、电子证件、学生证/工牌或过期临时纸质证件。',
  },
  {
    id: 'step-official-support',
    step: '步骤 3',
    title: '提交异常、收不到支持地区短信或需申诉时直达官方支持',
    action:
      '使用支持地区实体手机号仍收不到短信，或 Persona 提交报错与状态异常时，直接通过 Claude 帮助中心联系官方支持。',
    note: '保留官方邮件通知与完整报错原文，账号核验结果与申诉进度一律以 Anthropic 官方回复为准。',
  },
];

const GUIDE_FAQS: FaqEntry[] = [
  {
    q: 'Claude 手机验证和身份验证（KYC）是同一套流程吗？',
    a: '不是。手机验证是新账号注册时的常规短信 6 位验证码环节（另有可选短信 2FA）；身份或企业验证（KYC）是官方在例行平台完整性核验、安全合规或开放特定能力时触发的核验，由 Persona Identities（withpersona.com）处理。',
  },
  {
    q: '注册手机验证对号码有哪些要求？验证后能更换吗？',
    a: '须使用官方支持地区的实体移动手机号，明确不接受 VoIP、Google Voice、应用生成的临时号与固话。该步骤无法省略，验证后不支持自助更换号码，单个手机号最多绑定 3 个账号。',
  },
  {
    q: 'Persona 身份验证接受电子证件、扫描件或学生证吗？',
    a: '不接受。个人需出示有效期内政府签发实体带照片证件（护照、驾照、国民身份证）并完成实时自拍；企业需提交法定名称、地址、注册号及对应证件。复印件、截图、扫描件、手机电子证件、学生证/工牌及过期/临时纸质证件均不可用。',
  },
  {
    q: '完成身份验证后，支持地区政策会随之放宽吗？',
    a: '不会。完成身份验证本身不改变官方服务地区可用性政策。个人版与 API 支持地区名单均会随合规与运营要求动态调整，请以官方支持地区页面最新公示为准。',
  },
  {
    q: '触发验证是因为 IP 或 IPv6 吗？IPQC 会收集证件吗？',
    a: '账号手机验证与 Persona 身份验证由 Anthropic 官方合规与安全机制触发，本站不把验证归因于 IP 或 IPv6，不做任何风控推测，也不保证任何网络环境不触发验证。IPQC 坚持公开评分算法、免人机验证、不做商业调分，且不收集、不存储、不经手任何身份证件、人脸图像或手机号。',
  },
];

const STAR_TOOLS: readonly GuideStarToolCard[] = [
  {
    badge: '只读连通核对',
    title: '查看 Claude 网络环境页',
    description: '仅作基础网络层只读核对，观察核心域名可达性、延迟与本地浏览器可读状态。',
    primaryLink: { href: '/claude', label: 'Claude 网络环境页' },
  },
  {
    badge: '出口对照',
    title: '核对多站出口连通一致性',
    description: '排查验证页面加载超时或回调异常时，辅助核对不同站点的基础出口连通表现。',
    primaryLink: { href: '/ip-outbound-test', label: '多站出口对比' },
  },
  {
    badge: '排查边界',
    title: '阅读 Claude 稳定使用排查边界指南',
    description: '分清网络出口、设备浏览器、账号、支付与使用行为五层边界，避免误判排查方向。',
    primaryLink: { href: '/guides/claude-stability-layers', label: '排查边界指南' },
    secondaryLink: { href: '/methodology', label: '公开评分方法' },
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
        { '@type': 'ListItem', position: 2, name: 'Claude 手机验证与身份验证（KYC）说明', item: PAGE_URL },
      ],
    },
    {
      '@type': 'TechArticle',
      '@id': `${PAGE_URL}#article`,
      headline: PAGE_H1,
      description: PAGE_DESCRIPTION,
      url: PAGE_URL,
      mainEntityOfPage: { '@type': 'WebPage', '@id': PAGE_URL },
      datePublished: PUBLISHED_AT,
      dateModified: PUBLISHED_AT,
      inLanguage: 'zh-CN',
      about: [
        'Claude phone verification',
        'Claude identity verification KYC',
        'Persona Identities verification',
        'Anthropic supported regions policy',
      ],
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

export default function ClaudeKycVerificationGuidePage() {
  return (
    <GuideArticleShell
      breadcrumbLabel="Claude 手机验证与身份验证（KYC）说明"
      kicker="OFFICIAL GUIDE"
      title={PAGE_H1}
      publishedAt={PUBLISHED_AT}
      readingTimeLabel="约 5 分钟阅读"
      dataBasisLabel="依据 Anthropic / Claude 官方公开文档"
      protectKey="ipqc-guide-claude-kyc-verification"
      jsonLd={GUIDE_JSON_LD}
      leadLabel="核心流程与边界结论"
      leadSummary={
        <p className="m-0">
          Claude 官方核验分为两类：注册时的
          <strong style={{ color: 'var(--ink-primary)' }}>手机验证</strong>
          （须用支持地区实体手机号）与按需触发的
          <strong style={{ color: 'var(--ink-primary)' }}>身份/企业验证（KYC）</strong>
          ，后者由 Anthropic 委托{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Persona Identities</strong>（
          <code className="font-mono-qc">withpersona.com</code>
          ）核对有效实体证件。
          <strong style={{ color: 'var(--ink-primary)' }}>
            IPQC 本站不收集、不存储、不经手任何身份证件、人脸图像或手机号，也不把验证归因于 IP 或 IPv6
          </strong>
          。
        </p>
      }
      faqTitle="Claude 手机验证与身份验证（KYC）常见问题（FAQ）"
      faqs={GUIDE_FAQS}
      starSectionTitle="网络层只读自查入口（仅作连通参考，不做验证归因）"
      starTools={STAR_TOOLS}
    >
      <div className="qc-scope space-y-7">
        {/* 一、先分清两类官方验证 */}
        <section id="verification-types" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            一、先分清两类官方验证：手机验证 vs 身份/企业验证（KYC）
          </h2>
          <p
            className="m-0 mb-3.5 text-[14px] leading-[1.78]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            依据 Anthropic 官方公开说明，两类验证在触发阶段、处理主体与材料口径上完全不同，请先对照下表区分：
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
                  <th className="qc-gd-th">对比维度</th>
                  <th className="qc-gd-th">注册/登录手机验证（Phone Verification）</th>
                  <th className="qc-gd-th">身份或企业验证（KYC）</th>
                </tr>
              </thead>
              <tbody>
                {VERIFICATION_COMPARISON_ROWS.map((row) => (
                  <tr key={row.dimension}>
                    <td
                      className="qc-gd-td font-semibold"
                      style={{ color: 'var(--ink-primary)', whiteSpace: 'nowrap' }}
                    >
                      {row.dimension}
                    </td>
                    <td className="qc-gd-td">{row.phoneVerification}</td>
                    <td className="qc-gd-td">{row.identityKyc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 二、支持地区政策与核验前置事项 */}
        <section id="supported-regions" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            二、支持地区政策与核验前置事项
          </h2>
          <div
            className="rounded-2xl border p-5 text-[13.5px] leading-[1.8]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <p className="m-0 mb-3">
              操作前请先核对所在地区是否位于官方支持范围内（网页与 API 名单分列维护）：
            </p>
            <ul className="m-0 mb-3.5 list-disc space-y-2 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>官方支持地区政策</strong>：{' '}
                <a
                  href={SUPPORTED_REGIONS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono-qc text-[12.5px] font-semibold underline underline-offset-3 break-all"
                  style={{ color: 'var(--tone-tier5)' }}
                >
                  {SUPPORTED_REGIONS_URL}
                </a>
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>Claude API 支持地区文档</strong>：{' '}
                <a
                  href={API_SUPPORTED_REGIONS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono-qc text-[12.5px] font-semibold underline underline-offset-3 break-all"
                  style={{ color: 'var(--tone-tier5)' }}
                >
                  {API_SUPPORTED_REGIONS_URL}
                </a>
              </li>
            </ul>
            <div
              className="rounded-xl border p-4 text-[13px] leading-[1.75]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-secondary)',
              }}
            >
              <strong style={{ color: 'var(--ink-primary)' }}>政策提醒：</strong>
              支持地区名单会随合规与运营要求动态调整；
              <strong style={{ color: 'var(--ink-primary)' }}>
                完成身份验证本身不改变官方服务地区可用性政策
              </strong>
              ，请以官方最新公示为准。
            </div>
          </div>
        </section>

        {/* 三、普通用户合规准备与防钓鱼核验步骤 */}
        <section id="compliance-steps" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            三、普通用户合规准备与防钓鱼核验步骤
          </h2>
          <div
            className="mb-4 rounded-2xl border p-4.5 text-[13.5px] leading-[1.78]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            <strong style={{ color: 'var(--ink-primary)' }}>零收集声明：</strong>
            <strong style={{ color: 'var(--ink-primary)' }}>
              IPQC 本站不收集、不存储、不经手任何身份证件、人脸图像或手机号
            </strong>
            。请仅在 <code className="font-mono-qc">claude.ai</code> 及官方原生跳转的{' '}
            <code className="font-mono-qc">withpersona.com</code> 页面由本人完成核验。
          </div>

          <div className="space-y-3.5">
            {COMPLIANCE_STEPS.map((item) => (
              <div key={item.id} id={item.id} className="qc-sym">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <span
                    className="font-mono-qc rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {item.step}
                  </span>
                  <h3
                    className="font-serif-qc m-0 text-[15.5px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {item.title}
                  </h3>
                </div>
                <dl className="qc-sym-dl">
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    核对动作
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {item.action}
                  </dd>
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    安全要点
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {item.note}
                  </dd>
                </dl>
              </div>
            ))}
          </div>
        </section>

        {/* 四、基础网络连通性只读自查（仅作网络层辅助，绝不做验证归因） */}
        <section id="network-readonly-check" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            四、基础网络连通性只读自查（仅作网络层辅助，不做验证归因）
          </h2>
          <div
            className="rounded-2xl border p-5 text-[13.5px] leading-[1.8]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <p className="m-0 mb-3">
              仅在遇到<strong style={{ color: 'var(--ink-primary)' }}>验证页面加载超时、回调打不开或网页/终端连通异常</strong>
              时，可做以下基础网络排查：
            </p>
            <ul className="m-0 mb-3.5 list-disc space-y-1.5 pl-5">
              <li>
                核对本地浏览器 HTTPS 能否到达 <code className="font-mono-qc">claude.ai</code> 与{' '}
                <code className="font-mono-qc">withpersona.com</code> 等官方端点；
              </li>
              <li>核对系统时间是否自动同步，避免 TLS 校验或会话异常；</li>
              <li>检查浏览器扩展是否拦截验证组件脚本或回调加载；</li>
              <li>
                命令行连通或登录回调异常可查阅{' '}
                <a
                  href={CLAUDE_CODE_TROUBLESHOOTING_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline underline-offset-3"
                  style={{ color: 'var(--tone-tier5)' }}
                >
                  Claude Code 故障排查文档
                </a>
                。
              </li>
            </ul>

            <p className="m-0 mb-3.5">
              按需可使用{' '}
              <Link
                href="/claude"
                className="font-semibold underline underline-offset-3"
                style={{ color: 'var(--tone-tier5)' }}
              >
                Claude 网络环境页
              </Link>
              、
              <Link
                href="/ip-outbound-test"
                className="font-semibold underline underline-offset-3"
                style={{ color: 'var(--tone-tier5)' }}
              >
                多站出口对比
              </Link>{' '}
              或{' '}
              <Link
                href="/guides/claude-stability-layers"
                className="font-semibold underline underline-offset-3"
                style={{ color: 'var(--tone-tier5)' }}
              >
                Claude 稳定使用排查边界指南
              </Link>{' '}
              做只读网络连通性核对。
            </p>

            <div className="qc-sym-rev mb-4">
              边界声明：账号手机验证与 Persona 身份验证由 Anthropic 官方合规与安全机制触发，本站不把验证归因于
              IP 或 IPv6，不做任何风控推测，也不保证任何网络环境不触发验证。
            </div>

            <div
              className="rounded-xl border p-4 text-[12.5px] leading-[1.78]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-secondary)',
              }}
            >
              <div className="mb-2 font-bold" style={{ color: 'var(--ink-primary)' }}>
                官方参考与支持入口
              </div>
              <ul className="m-0 mb-3 list-disc space-y-1.5 pl-5">
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>Claude 帮助中心</strong>：{' '}
                  <a
                    href={CLAUDE_SUPPORT_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono-qc underline underline-offset-3 break-all"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    {CLAUDE_SUPPORT_URL}
                  </a>
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>官方支持地区政策</strong>：{' '}
                  <a
                    href={SUPPORTED_REGIONS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono-qc underline underline-offset-3 break-all"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    {SUPPORTED_REGIONS_URL}
                  </a>
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>Claude API 支持地区文档</strong>：{' '}
                  <a
                    href={API_SUPPORTED_REGIONS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono-qc underline underline-offset-3 break-all"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    {API_SUPPORTED_REGIONS_URL}
                  </a>
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>Claude Code 故障排查文档</strong>：{' '}
                  <a
                    href={CLAUDE_CODE_TROUBLESHOOTING_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono-qc underline underline-offset-3 break-all"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    {CLAUDE_CODE_TROUBLESHOOTING_URL}
                  </a>
                </li>
              </ul>
              <p className="m-0">
                <strong style={{ color: 'var(--ink-primary)' }}>本站中立原则：</strong>
                IPQC 坚持公开评分算法、免人机验证、不做商业调分；本文仅依据 Anthropic
                官方公开帮助文档整理，若与官方页面存在更新差异，一律以官方原文为准。
              </p>
            </div>
          </div>
        </section>
      </div>
    </GuideArticleShell>
  );
}
