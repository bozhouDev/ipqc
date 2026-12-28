import type { Metadata } from 'next';
import Link from 'next/link';
import {
  CodexWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { CodexSignalTable } from '@/components/seo/CodexSignalTable';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput, isValidIpInput } from '@/components/ui/theme-tokens';

interface CodexPageProps {
  searchParams: Promise<{ ip?: string | string[]; rejected?: string | string[] }>;
}

const CODEX_TITLE = 'Codex IP 检测 - OpenAI Codex CLI 出口与网络环境排查';
const CODEX_DESCRIPTION =
  'Codex CLI/App 排查：实测 api.openai.com/chatgpt.com 分流及网页终端一致，查 OAuth localhost:1455 回调与 403 地区机房风控，仅网络环境客观诊断不做降智检测。';
const CODEX_REJECTED_DESCRIPTION =
  'Codex CLI/App 排查（仅支持本机出口实测）：测 api.openai.com/chatgpt.com 分流、终端出口与 localhost:1455 回调及 403 风控，仅网络环境诊断，不做降智检测。';

export async function generateMetadata({
  searchParams,
}: CodexPageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const trimmedRawIp = rawIp?.trim() ?? '';
  const hasRejectedFlag = Boolean(params.rejected);
  const verifiedPureIp =
    trimmedRawIp && isValidIpInput(trimmedRawIp)
      ? (extractIpFromUserInput(trimmedRawIp)?.ip ?? null)
      : null;

  if (verifiedPureIp || trimmedRawIp || hasRejectedFlag) {
    return {
      title: CODEX_TITLE,
      description: CODEX_REJECTED_DESCRIPTION,
      robots: { index: false, follow: true },
      alternates: { canonical: '/codex' },
    };
  }

  return {
    title: CODEX_TITLE,
    description: CODEX_DESCRIPTION,
    keywords: [
      'codex ip检测',
      'openai codex ip检测',
      'codex cli 网络排查',
      'codex 403排查',
      'codex oauth 1455 回调',
      'api.openai.com 分流',
      'codex 终端出口一致',
      'codex app 网络环境检测',
      'codex 429 限流排查',
      'ipqc',
    ],
    alternates: { canonical: '/codex' },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/codex',
      title: `${CODEX_TITLE} | IPQC`,
      description: CODEX_DESCRIPTION,
    },
    twitter: {
      card: 'summary_large_image',
      title: `${CODEX_TITLE} | IPQC`,
      description:
        '实测 api.openai.com 与 chatgpt.com 分流、网页 vs Codex CLI 终端出口一致，排查 OAuth localhost:1455 回调与 403 地区机房风控。',
    },
  };
}

const CODEX_FAQS: FaqEntry[] = [
  {
    q: '为什么浏览器打开 ChatGPT 网页正常，但 Codex CLI 却报错或超时？',
    a: '常见原因有两层：chatgpt.com 走 Cloudflare 边缘，而 Codex CLI 请求的 api.openai.com 经由 Azure 基础设施；同时浏览器读系统网络设置，终端进程仅认当前 Shell 环境变量与路由表。用首屏的网页 vs Codex CLI 终端出口只读联动即可核清双端是否一致。',
  },
  {
    q: 'Codex CLI OAuth 登录停在 localhost:1455/auth/callback 怎么排查？',
    a: '本地 OAuth 授权后需回跳至 127.0.0.1:1455。建议三步只读核查：确认 NO_PROXY / no_proxy 包含 localhost,127.0.0.1；执行 lsof -nP -iTCP:1455 -sTCP:LISTEN 检查端口是否被残留进程占用；远端 SSH 或容器环境确认环回可达或改用官方设备授权。',
  },
  {
    q: 'Codex 报 403 Forbidden 或地区不支持，怎么区分受限地区与机房风控？',
    a: '在报错终端运行 curl -sS https://api.openai.com/compliance/cookie_requirements 并对照本页实测地区：落在 OpenAI 不支持地区名单会在合规层拒访；若已在支持地区仍报 403，再核查黑名单、商业 VPN、高污染机房 ASN 以及 API Key 与组织策略。',
  },
  {
    q: 'Codex CLI 出现 429 限流或流式中断，一定是 IP 问题吗？',
    a: '不一定，应先区分账号配额与网络出口。若报错含 insufficient_quota、订阅周期限额或 RPM/TPM 上限，根因在账号额度；若配额充足仍频发 429 或 SSE 断流，再核对共享出口、同 /24 异常邻居密度、api.openai.com 延迟与 7 日出口稳定性。',
  },
  {
    q: '授权登录阶段为什么频繁触发 Turnstile 人机校验或连接重置？',
    a: '授权页位于 chatgpt.com 的 Cloudflare 边缘，对机房 ASN、商业 VPN、同 /24 邻段污染及浏览器自动化特征（webdriver、无头模式、时钟矛盾）十分敏感；海外 STUN WebRTC 或递归 DNS 跨区泄露也会加剧校验升级。可对照上方 9 维体检逐项定位。',
  },
  {
    q: 'Codex IP 检测支持所谓的「模型降智检测」吗？',
    a: '明确不做「降智检测」。生成质量受模型版本、上下文、服务端负载与账号档位等影响，纯网络层检测没有可复现统计口径。本页仅提供网络与浏览器环境层客观诊断，覆盖多域名分流、终端出口联动、IP 信誉、防泄露与本地报错归因。',
  },
  {
    q: '如何在不泄露凭据的前提下只读核查终端大小写环境变量与 NO_PROXY？',
    a: '共享屏幕或求助排查时，先运行 printenv | cut -d= -f1 | grep -iE \'^(https?|all|no)_proxy$\' 只列变量名不打印值，核对大小写变量是否成对存在；在可信本机终端再用 env | grep -i proxy 核对 NO_PROXY 是否包含 localhost,127.0.0.1。',
  },
  {
    q: '本页 Codex 环境评分很高，是否代表 OpenAI 账号或 API 不会触发限制？',
    a: '不能划等号。本页评分严格限定于当前网络出口与浏览器环境层面，不评估账号历史、邮箱手机号、支付卡发卡行、账单一致性、订阅额度或异常并发调用行为，不构成任何账号安全或服务可用性承诺。',
  },
];

const CODEX_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/codex#breadcrumb',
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
          name: 'Codex IP 检测',
          item: 'https://ipqc.cc/codex',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/codex#app',
      name: 'IPQC Codex IP 检测与 OpenAI Codex CLI 出口排查工具',
      description: CODEX_DESCRIPTION,
      url: 'https://ipqc.cc/codex',
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Web',
      inLanguage: 'zh-CN',
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'CNY',
      },
      featureList: [
        '网页 vs Codex CLI 终端出口只读联动对比（默认展开并实时回写评分）',
        'api.openai.com（Azure + cookie_requirements）、chatgpt.com（Cloudflare）与 platform.openai.com 三域名实测',
        'Codex CLI / App 五类高频报错本地只读归因器（localhost:1455、403、Web/CLI 分裂、429、Turnstile）',
        '9 维综合环境体检（地区支持、IP 类型与信誉、防泄露、浏览器自洽性与 7 日稳定性）',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/codex#faq',
      mainEntity: CODEX_FAQS.map((item) => ({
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

export default async function CodexPage({ searchParams }: CodexPageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const trimmedRawIp = rawIp?.trim() ?? '';
  const hasRejectedFlag = Boolean(params.rejected);
  const verifiedRejectedIp =
    trimmedRawIp && isValidIpInput(trimmedRawIp)
      ? (extractIpFromUserInput(trimmedRawIp)?.ip ?? null)
      : null;
  // 绝不把非纯 IP 参数（含节点 URI 凭据/备注）写入 SSR HTML 属性
  const rejectedLookupIp =
    verifiedRejectedIp ?? (trimmedRawIp || hasRejectedFlag ? 'unsupported' : null);

  return (
    <PageShell>
      <JsonLd data={CODEX_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 -mb-1 text-[12px] sm:pt-4 sm:-mb-3"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>Codex IP 检测</span>
      </nav>

      <CodexWorkbench rejectedLookupIp={rejectedLookupIp} />

      {/* Differentiated SSR Diagnostic Guide for OpenAI Codex CLI & App */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="Codex IP 检测与 Codex CLI 网络环境排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Codex IP 检测指南：api.openai.com 分流、终端出口一致与高频报错定位
        </h2>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          面向 OpenAI <strong style={{ color: 'var(--ink-primary)' }}>Codex CLI</strong> 与{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Codex App</strong> 的{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Codex IP 检测</strong>
          ，重点排查终端与浏览器的双链路一致性。相比偏重网页对话的{' '}
          <Link href="/chatgpt" className="font-semibold underline underline-offset-3">
            ChatGPT IP 检测
          </Link>
          ，本页将「网页 vs Codex CLI 终端出口只读联动」、三域名实测矩阵与 5 类高频报错归因前置到首屏，并严格遵循{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>
          ：仅做网络与浏览器环境层客观诊断，明确不做「降智检测」。
        </p>

        <CodexSignalTable />

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么 Codex CLI 常出现「网页正常、终端报错」？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              <code className="font-mono-qc">chatgpt.com</code> 位于 Cloudflare 边缘，而 Codex CLI 请求的{' '}
              <code className="font-mono-qc">api.openai.com</code> 与{' '}
              <code className="font-mono-qc">platform.openai.com</code> 经由 Azure 承载；且浏览器读系统设置，终端命令行常只认当前 Shell 环境变量与双栈路由。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              建议先运行首屏只读对比命令（或前往{' '}
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口对比
              </Link>
              ），再结合{' '}
              <Link href="/ip-outbound-test" className="font-semibold underline underline-offset-3">
                多站出口对比
              </Link>{' '}
              核查跨域名分流与 IPv4/IPv6 选路。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              OAuth localhost:1455 回调与环境变量只读自查
            </h3>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>核对 NO_PROXY 环回</strong>：执行{' '}
                <code className="font-mono-qc">env | grep -i proxy</code> 确认{' '}
                <code className="font-mono-qc">NO_PROXY</code> 含{' '}
                <code className="font-mono-qc">localhost,127.0.0.1</code>，避免本地 OAuth 回调被转发；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>检查 1455 端口占用</strong>：运行{' '}
                <code className="font-mono-qc">lsof -nP -iTCP:1455 -sTCP:LISTEN</code> 确认回调端口未被残留进程占用；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>核对大小写变量</strong>：核查{' '}
                <code className="font-mono-qc">HTTPS_PROXY</code> 与 <code className="font-mono-qc">https_proxy</code> 是否成对存在。
              </li>
            </ul>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              区分 403、429 与 Turnstile 诱因
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              遇 <code className="font-mono-qc">403</code> 先测{' '}
              <code className="font-mono-qc">api.openai.com/compliance/cookie_requirements</code>{' '}
              区分地区名单与黑名单/机房拦截；遇 <code className="font-mono-qc">429</code> 先分清账号额度上限还是同{' '}
              <code className="font-mono-qc">/24</code> 邻段污染。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              可前往{' '}
              <Link href="/" className="font-semibold underline underline-offset-3">
                IP 纯净度检测
              </Link>{' '}
              看六档扣分，或用{' '}
              <Link href="/ip-blacklist-check" className="font-semibold underline underline-offset-3">
                IP 黑名单检测
              </Link>
              、
              <Link href="/webrtc-leak-test" className="font-semibold underline underline-offset-3">
                WebRTC 泄露检测
              </Link>{' '}
              与{' '}
              <Link href="/dns-leak-test" className="font-semibold underline underline-offset-3">
                DNS 泄露检测
              </Link>{' '}
              交叉核查。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              客观诊断边界：不做降智检测，不代表账号状态
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              浏览器特征、时钟校验与报错关键词匹配均在本机完成，0 字节上传；本页不提供地区限制突破或代理工具配置说明。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              评分仅限网络出口与浏览器环境层，不代表 OpenAI 账号历史、支付或额度。若同时使用多款 AI 工具，也可核查{' '}
              <Link href="/claude" className="font-semibold underline underline-offset-3">
                Claude IP 检测
              </Link>{' '}
              与{' '}
              <Link href="/gemini" className="font-semibold underline underline-offset-3">
                Gemini IP 检测
              </Link>
              。
            </p>
          </article>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            Codex IP 检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={CODEX_FAQS} />
        </div>

        <SiblingPlatformLinks current="codex" />
      </section>
    </PageShell>
  );
}
