import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ChatGptWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { ChatGptSignalTable } from '@/components/seo/ChatGptSignalTable';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput, isValidIpInput } from '@/components/ui/theme-tokens';

interface ChatGptPageProps {
  searchParams: Promise<{ ip?: string | string[]; rejected?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: ChatGptPageProps): Promise<Metadata> {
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
      title: 'ChatGPT IP 检测 - OpenAI 与 Codex 出口风控排查',
      description:
        '在线 ChatGPT IP 检测与环境风控排查（仅支持本机出口实测）：实测 chatgpt.com 与 api.openai.com 分流，识别机房 ASN、邻段污染与 Turnstile 风险，核对网页与 Codex 终端出口。',
      robots: { index: false, follow: true },
      alternates: { canonical: '/chatgpt' },
    };
  }

  return {
    title: 'ChatGPT IP 检测 - OpenAI 与 Codex 出口风控排查',
    description:
      '在线 ChatGPT IP 检测与环境风控排查：实测 chatgpt.com 与 api.openai.com 分流，识别机房 ASN、邻段污染与 Turnstile 风险，核对网页与 Codex 终端出口。',
    keywords: [
      'chatgpt ip检测',
      'gpt ip检测',
      'gpt网络测试',
      'gpt网络检测',
      'openai检测',
      'ip纯净度检测 gpt',
      'chatgpt codex ip检测',
      'openai ip检测',
      'turnstile 风控排查',
      'codex 终端出口',
      'ipqc',
    ],
    alternates: { canonical: '/chatgpt' },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/chatgpt',
      title: 'ChatGPT IP 检测 - OpenAI 与 Codex 出口风控排查 | IPQC',
      description:
        '在线 ChatGPT IP 检测与环境风控排查：实测 chatgpt.com 与 api.openai.com 分流，识别机房 ASN、邻段污染与 Turnstile 风险，核对网页与 Codex 终端出口。',
    },
    twitter: {
      card: 'summary_large_image',
      title: 'ChatGPT IP 检测 - OpenAI 与 Codex 出口风控排查 | IPQC',
      description:
        '实测 chatgpt.com 与 api.openai.com 分流、机房 ASN 与 Turnstile 风险，核对网页与 Codex 终端出口。',
    },
  };
}

const CHATGPT_FAQS: FaqEntry[] = [
  {
    q: '为什么 ChatGPT IP 检测要同时看网页端（Cloudflare）与 API / Codex（Azure）？',
    a: 'chatgpt.com 网页端架设在 Cloudflare 边缘节点之后，对机房 ASN、商业 VPN、同 /24 邻居污染以及浏览器自动化特征尤为敏感，极易触发 Cloudflare Turnstile 人机验证；而 api.openai.com 与 Codex CLI 流量大量经由 Azure 基础设施承载。如果本地路由对网页与 API 走了不同出口，就会出现网页顺畅但 Codex 终端报错（或反之）的割裂现象，可结合上方多域名矩阵与终端出口联动快速定位。',
  },
  {
    q: 'GPT IP 检测分数不低，为什么仍反复弹出 Turnstile 人机验证或 403？',
    a: '在出口地区本身合规的前提下，高频触发 Turnstile 或 403 的最常见网络层诱因有三类：命中公开黑名单或商业 VPN 共享出口、高复用公共 VPS 机房段及同 /24 异常邻居密度偏高、以及浏览器存在 webdriver/headless 或 UA 与底层系统不一致等自动化特征。本页的 ChatGPT IP 检测模型已针对这些维度提高权重，方便一眼定位主因。',
  },
  {
    q: 'api.openai.com/compliance/cookie_requirements 接口能说明什么？',
    a: '这是 OpenAI 对外公开的合规探测端点，用于判断访问者所在地区是否需要展示特定 Cookie 告知，同时在部分不受支持地区会直接返回地区受限响应。将其与 chatgpt.com/cdn-cgi/trace 看到的国家交叉验证，比只查静态 IP 归属库更贴近真实访问路径。',
  },
  {
    q: 'ChatGPT IP 检测页会检测所谓的「降智」吗？',
    a: '明确不做「降智检测」。模型输出质量波动受提示词、服务端负载、账号等级与上下文长度等多重因素影响，纯网络层检测无法给出可复现的统计结论；本页聚焦在客观可验证的综合环境风控分、多域名出口分流、IP 邻居污染、DNS/WebRTC/IPv6 与浏览器自洽性上。',
  },
  {
    q: 'ChatGPT 环境评分很高，是否代表 Plus / Pro 或 API 账号不会触发风控？',
    a: '不能划等号。本页评分严格限定于当前网络与浏览器环境层面，手机 App 端独立风控、账号注册历史、绑卡发卡行地区、账单一致性及异常并发调用行为都会独立影响平台判断，不构成对账号安全或防风控的任何保证。',
  },
  {
    q: '为什么在机房出口上做 GPT IP 检测，往往只有 65 至 78 分？',
    a: '由于 OpenAI 与 Cloudflare 对公共云数据中心及高复用 VPS 网段天然更为敏感，在公开风控规则中，干净数据中心机房会按规则扣除基础机房分并触发分数上限；若所属 ASN 或同 /24 网段同时存在较多恶意邻居，则会进一步下探至中度或高危风控区间。如条件允许，优先选用低复用或已确认住宅接入的家庭宽带出口有助于降低人机验证频率。',
  },
  {
    q: '做 Codex IP 检测时，重点需要核对哪些网络指标？',
    a: 'Codex CLI 与 OpenAI API 请求主要发往 api.openai.com，常与浏览器访问 chatgpt.com 走不同出口。核对 Codex 网络环境时建议重点关注三项：一是用本页或 /cli 终端对比功能确认命令行出口与浏览器出口一致；二是确认终端出口不在 OpenAI 受限地区名单内且 api.openai.com 合规探测有正常响应；三是排查出口是否命中黑名单、商业 VPN 或高污染 /24 机房网段。',
  },
  {
    q: '做 GPT 网络测试和 OpenAI 检测时，应该按什么顺序判断连通性与风控？',
    a: '建议按「边缘归属 → 合规接口 → 邻段与终端」三步核对：先看 chatgpt.com/cdn-cgi/trace 识别到的国家是否在 OpenAI 支持地区内；再看 api.openai.com/compliance/cookie_requirements 合规探测是否正常返回而非地区受限；最后核对所属 ASN 是否为高复用机房、同 /24 邻居污染是否偏高，以及 Codex CLI 与网页是否共用同一出口。三步拆分即可分清网络不通、地区受限与 Turnstile 挑战触发。',
  },
  {
    q: 'ChatGPT 网络环境检测里的浏览器只读特征会上传到服务器吗？',
    a: '不会。浏览器自动化特征、UA 与平台一致性、系统时钟偏差、时区语言以及 WebRTC 探测均在你的浏览器本地完成计算，绝不上传至 IPQC 服务器。工具只客观展示这些只读信号是否存在矛盾，不涉及账号层检测。',
  },
];

const CHATGPT_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/chatgpt#breadcrumb',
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
          name: 'ChatGPT IP 检测',
          item: 'https://ipqc.cc/chatgpt',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/chatgpt#app',
      name: 'IPQC ChatGPT IP 检测与 OpenAI / Codex 出口排查工具',
      description:
        '在线 ChatGPT IP 检测与环境风控排查：实测 chatgpt.com 与 api.openai.com 分流，识别机房 ASN、邻段污染与 Turnstile 风险，核对网页与 Codex 终端出口。',
      url: 'https://ipqc.cc/chatgpt',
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
        'chatgpt.com（Cloudflare）与 api.openai.com（Azure）分流实测',
        'api.openai.com 合规地区探测与机房 ASN 敏感度加权',
        '同 /24 邻居污染与 ASN 污染密度（Turnstile 诱因排查）',
        '9 维浏览器与传输泄露核查',
        '网页 vs Codex CLI 终端出口只读联动对比',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/chatgpt#faq',
      mainEntity: CHATGPT_FAQS.map((item) => ({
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

export default async function ChatGptPage({ searchParams }: ChatGptPageProps) {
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
      <JsonLd data={CHATGPT_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 -mb-1 text-[12px] sm:pt-4 sm:-mb-3"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>ChatGPT IP 检测</span>
      </nav>

      <ChatGptWorkbench rejectedLookupIp={rejectedLookupIp} />

      {/* Differentiated SSR Diagnostic Guide for ChatGPT */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="ChatGPT IP 检测与 OpenAI 风控排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          ChatGPT IP 检测指南：Cloudflare Turnstile、Web/API 分流与 Codex 出口
        </h2>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          开展一次精准的 <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT IP 检测</strong>
          （也常搜作 <strong style={{ color: 'var(--ink-primary)' }}>GPT IP 检测</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>GPT 网络测试</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>OpenAI 检测</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>Codex IP 检测</strong> 或{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT IP 风险检测</strong>
          ），重点在于核查当前网络出口访问 OpenAI 网页与接口时的分流及风控诱因。IPQC 基于公开评分规则，针对{' '}
          <code className="font-mono-qc">chatgpt.com</code>、<code className="font-mono-qc">api.openai.com</code> 与{' '}
          <code className="font-mono-qc">platform.openai.com</code> 同步实测，综合评估机房 ASN、商业 VPN、同{' '}
          <code className="font-mono-qc">/24</code> 邻段与 ASN 污染密度、浏览器自动化特征以及 Codex 终端一致性；本页仅做客观网络与环境层面的风控排查，不提供无统计可复现依据的所谓「降智检测」，详细常量见{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>
          。
        </p>

        <ChatGptSignalTable />

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              区分「地区受限」与「Turnstile / 机房网段风控」
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              排查 ChatGPT 与 Codex 异常时，第一步是分清「地区不支持」与「IP / 环境风控触发」。前者通常是{' '}
              <code className="font-mono-qc">chatgpt.com</code>{' '}
              边缘识别到的出口国家不在 OpenAI 服务支持范围内；后者则常出现在美、日、新等支持地区，表现为反复弹出 Cloudflare Turnstile、对话中断或 403 拒绝。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              本页在 <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT IP 检测</strong>{' '}
              模型中重点加权了商业 VPN、高频公共 VPS 机房、同{' '}
              <code className="font-mono-qc">/24</code> 邻居污染、所属 ASN 污染密度与浏览器自动化特征，并把 9 维环境体检直接展现在首屏下方，方便逐项核对各项检测结果与说明。若需查看目标 IP 完整六档信誉分，可前往{' '}
              <Link href="/" className="font-semibold underline underline-offset-3">
                IP 纯净度检测
              </Link>{' '}
              首页交叉验证，或使用{' '}
              <Link href="/ip-blacklist-check" className="font-semibold underline underline-offset-3">
                IP 黑名单检测
              </Link>{' '}
              核对实时 DNSBL 与离线名单命中明细。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              网页（Cloudflare）与 API / Codex（Azure）联合自查清单
            </h3>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>核对 3 域名是否落在同一出口</strong>：对比{' '}
                <code className="font-mono-qc">chatgpt.com</code>、
                <code className="font-mono-qc">api.openai.com</code> 与{' '}
                <code className="font-mono-qc">platform.openai.com</code> 的出口地区与耗时落差；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>排查 Codex / 命令行分流</strong>：直接使用本页内嵌的或独立的{' '}
                <Link href="/cli" className="font-semibold underline underline-offset-3">
                  网页 vs 终端出口对比
                </Link>{' '}
                核实 Codex CLI 是否落回不同出口，并实时刷新综合风控评分；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>关注 7 日出口稳定性与邻居污染</strong>：避免在多个高污染机房出口间高频切换，减少同 <code className="font-mono-qc">/24</code> 异常邻居连坐；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>排查浏览器指纹与时区语言</strong>：确认无自动化控制特征（如 webdriver/headless）、时区未产生底层矛盾，且 WebRTC 与 DNS 未跨区泄露；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>透明算法可查</strong>：所有 GPT IP 检测扣分与封顶上限均公开在{' '}
                <Link href="/methodology" className="font-semibold underline underline-offset-3">
                  公开评分方法
                </Link>
                。
              </li>
            </ul>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              Codex IP 检测：为什么 OpenAI 网页与命令行出口必须分开核对？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              在桌面开发场景下，做{' '}
              <Link href="/codex" className="font-semibold underline underline-offset-3">
                Codex IP 检测
              </Link>{' '}
              与常规网页版 <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT 网络环境检测</strong>{' '}
              的最大差异在于承载链路不同：<code className="font-mono-qc">chatgpt.com</code> 网页端部署在 Cloudflare 边缘节点之后，而 Codex CLI 与脚本请求的{' '}
              <code className="font-mono-qc">api.openai.com</code> 以及控制台{' '}
              <code className="font-mono-qc">platform.openai.com</code> 大量经由 Azure 基础设施承载。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              当桌面浏览器与本机 Shell 会话命中不同网络路由或环境变量时，就会出现网页对话顺畅但 Codex CLI 报错或触发地区受限的割裂现象。开展{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT IP 风险检测</strong> 时，可直接展开上方内嵌只读终端联动或前往{' '}
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口对比
              </Link>
              ，在 10 秒内比对浏览器与命令行出口是否落在同一合规地址，并实时刷新 9 维综合环境分。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              ChatGPT 浏览器环境与只读指纹信号检查清单
            </h3>
            <p className="m-0 mb-2" style={{ color: 'var(--ink-secondary)' }}>
              围绕用户常见的 <strong style={{ color: 'var(--ink-primary)' }}>ChatGPT 指纹检测</strong>{' '}
              排查需求，IPQC 严格坚持只读诊断原则：以下四类环境信号均在你的浏览器本地实时读取与比对，100% 不上传至服务器，仅用于客观展示环境是否存在底层矛盾：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>自动化控制与无头特征</strong>：读取{' '}
                <code className="font-mono-qc">navigator.webdriver</code> 及常见无头浏览器接口标记，识别自动化脚本环境信号；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>UA 与平台属性一致性</strong>：核对 User-Agent 字符串与{' '}
                <code className="font-mono-qc">navigator.platform</code> 等底层平台声明是否存在明显冲突；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>系统时钟与网络时间差</strong>：比对本地{' '}
                <code className="font-mono-qc">Date</code> 偏移与 <code className="font-mono-qc">Intl</code> 时区解析是否存在底层自相矛盾；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>WebRTC 与 DNS 本地状态</strong>：通过{' '}
                <Link href="/webrtc-leak-test" className="font-semibold underline underline-offset-3">
                  WebRTC 泄露检测
                </Link>{' '}
                检查海外 STUN 候选地址，并核对递归 DNS 解析归属是否偏离当前主出口。
              </li>
            </ul>
          </article>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            ChatGPT IP 检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={CHATGPT_FAQS} />
        </div>

        <SiblingPlatformLinks current="chatgpt" />
      </section>
    </PageShell>
  );
}
