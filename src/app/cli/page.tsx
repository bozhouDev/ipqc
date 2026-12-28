import type { Metadata } from 'next';
import Link from 'next/link';
import { CliWorkbenchPageClient } from '@/components/cli/CliWorkbenchPageClient';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

interface CliPageProps {
  searchParams?: Promise<{ m?: string | string[]; t?: string | string[] }>;
}

const MOBILE_TOKEN_RE = /^[a-z0-9]{6,16}$/i;

export async function generateMetadata({ searchParams }: CliPageProps): Promise<Metadata> {
  const params = searchParams ? await searchParams : {};
  const rawM = Array.isArray(params.m) ? params.m[0] : params.m;
  const rawT = Array.isArray(params.t) ? params.t[0] : params.t;
  const hasSessionParam = Boolean(rawM?.trim() || rawT?.trim());

  return {
    title: '网页 vs 终端出口对比 - Claude Code CLI IP 检测',
    description:
      '生成 2 分钟有效的只读 curl 对比命令，10 秒核对浏览器与终端 CLI 出口 IP 是否一致，排查 Claude Code、Codex 与 Gemini CLI 命令行分流异常。',
    keywords: [
      'claude code ip检测',
      '终端出口对比',
      'curl ip检测',
      'ip检测脚本',
      'linux ip纯净度检测',
      'vps ip检测脚本',
      'cli ip检测',
      'codex cli ip',
      'gemini cli ip',
      '网页与终端出口不一致',
      'ipqc',
    ],
    ...(hasSessionParam ? { robots: { index: false, follow: true } } : {}),
    alternates: {
      canonical: '/cli',
    },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/cli',
      title: '网页 vs 终端出口对比 - Claude Code CLI IP 检测 | IPQC',
      description:
        '生成 2 分钟有效的只读 curl 对比命令，10 秒核对浏览器与终端 CLI 出口 IP 是否一致，排查 Claude Code、Codex 与 Gemini CLI 命令行分流异常。',
    },
    twitter: {
      card: 'summary_large_image',
      title: '网页 vs 终端出口对比 - Claude Code CLI IP 检测 | IPQC',
      description:
        '生成 2 分钟有效的只读 curl 对比命令，10 秒核对浏览器与终端 CLI 出口 IP 是否一致。',
    },
  };
}

const CLI_FAQS: FaqEntry[] = [
  {
    q: '为什么浏览器和终端访问同一个网站，出口 IP 会不一样？',
    a: '桌面浏览器通常会读取系统网络设置或浏览器自身配置，而终端里的 curl、Claude Code、Codex 与 Gemini CLI 等命令行工具往往只遵循当前 Shell 会话的环境变量或底层路由表。两者不同步时，就会出现浏览器和终端走了不同出口的情况。',
  },
  {
    q: '两边 IP 相同，能代表访问 Anthropic / OpenAI / Google 也一定用这个 IP 吗？',
    a: '不一定。上方对比命令比较的是访问 ipqc.cc 时的出口 IP；如果你的网络按域名分流，访问 ipqc.cc 和访问 api.anthropic.com 或 api.openai.com 可能落到不同线路。因此页面附带了只核对对应官方接口响应的只读命令，方便在终端侧直接交叉核对。',
  },
  {
    q: '运行这条对比命令会修改我的终端配置或写入任何文件吗？',
    a: '不会。命令只发送一次只读 HTTP GET 请求，不下载也不执行任何远端脚本，不会改动你的环境变量或配置文件，临时会话令牌 2 分钟后自动失效。',
  },
  {
    q: '如何排查终端环境变量是否生效或被覆盖？',
    a: '可以在当前终端运行 env | grep -i proxy 查看大小写环境变量（HTTP_PROXY、HTTPS_PROXY、ALL_PROXY、NO_PROXY）是否为空、格式是否正确或是否只配置了单侧协议；很多命令行工具同时区分大小写环境变量，或者因 NO_PROXY 通配规则导致请求直连。',
  },
  {
    q: '为什么在 VPS 上直接运行 curl https://ipqc.cc 返回的是纯文本报告？',
    a: '本站按显式命令行 User-Agent 自动切换响应格式：浏览器访问返回完整交互网页，curl、wget、httpie、xh 等终端工具访问时直接输出带纯净度分数、网络类型与归属摘要的纯文本报告，方便服务器无浏览器自查。',
  },
  {
    q: '在 Linux 或 VPS 上做 IP 纯净度检测，相比常见一键 IP 检测脚本有什么区别？',
    a: '传统一键 IP 检测脚本往往通过管道直接下载并在本机执行远端 Shell 代码，存在权限与维护审计成本；运行 curl https://ipqc.cc（或分别指定 curl -4 / curl -6）仅发送一次只读 HTTP GET 请求，不下载也不执行任何脚本，直接返回纯净度分值、ASN 类型、RIR 原生/广播归属、9 项实时黑名单及同 /24 邻居统计，更适合新购 VPS 与生产服务器快速只读验收。',
  },
  {
    q: '网页和终端都显示同一干净出口，是否就能保证 CLI 工具不会触发平台限制？',
    a: '不能。终端出口一致性只消除「网页走支持的出口、命令行走本地或受限出口」这类网络路由割裂问题；目标 IP 自身的信誉分、家宽或机房属性、API 账号额度与账单地区仍需结合各专页与账号侧条件综合评估。',
  },
];

const CLI_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/cli#breadcrumb',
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
          name: '网页 vs 终端出口对比',
          item: 'https://ipqc.cc/cli',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/cli#app',
      name: 'IPQC 网页 vs 终端 CLI 出口对比工具',
      description:
        '生成 2 分钟有效的只读 curl 对比命令，10 秒核对浏览器与终端 CLI 出口 IP 是否一致，排查 Claude Code、Codex 与 Gemini CLI 命令行分流异常。',
      url: 'https://ipqc.cc/cli',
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
        '2 分钟有效的一次性只读 curl 出口对比会话',
        '实时比对桌面浏览器与终端 CLI 访问 ipqc.cc 的公网出口 IP',
        '支持 Claude Code、Codex 与 Gemini API 终端直测命令核对',
        '支持服务器 / VPS 直接 curl https://ipqc.cc 输出纯文本质检报告',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/cli#faq',
      mainEntity: CLI_FAQS.map((item) => ({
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

export default async function CliPage({ searchParams }: CliPageProps = {}) {
  const params = searchParams ? await searchParams : {};
  const rawM = Array.isArray(params.m) ? params.m[0] : params.m;
  const trimmedM = rawM?.trim() ?? '';
  const mobileToken = MOBILE_TOKEN_RE.test(trimmedM) ? trimmedM.toLowerCase() : null;

  return (
    <PageShell>
      <JsonLd data={CLI_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 text-[12px] sm:pt-4"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>网页 vs 终端出口对比</span>
      </nav>

      <section className="pt-3 pb-4 sm:pt-4 sm:pb-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="font-serif-qc m-0 text-[22px] leading-[1.22] font-bold tracking-[-0.02em] sm:text-[26px]">
              网页 vs 终端出口对比
            </h1>
            <p className="m-0 mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
              查清网页端和终端 CLI（Claude Code / Codex / Gemini CLI）访问本站时是否用了同一个出口 IP
            </p>
          </div>
          <Link
            href="/claude"
            className="text-[12.5px] font-medium underline underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            前往 Claude IP 检测 →
          </Link>
        </div>
      </section>

      <CliWorkbenchPageClient mobileToken={mobileToken} />

      {/* Practical Diagnostic Guide (~1,200+ words total page coverage) */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="终端 CLI 出口排查实用指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          为什么浏览器与终端 CLI 出口会不一致？实用排查指南
        </h2>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          不少开发者在使用 Claude Code、Codex 或 Gemini CLI
          时会遇到同一个现象：浏览器打开网页正常，终端命令行却报错超时、地区不支持或返回{' '}
          <code className="font-mono-qc">403</code>。在线页面默认只能观测浏览器出口，很难直接看出 CLI
          进程走了哪条线路。若同时遇到反复人机验证、登录回调失败或 429 用量提示，可先看{' '}
          <Link
            href="/guides/claude-stability-layers"
            className="font-semibold underline underline-offset-3"
          >
            Claude 异常分层排查指南
          </Link>{' '}
          区分网络故障与账号、支付或使用行为问题。IPQC 通过 2 分钟有效的只读 <code className="font-mono-qc">curl</code>{' '}
          命令，10 秒核清网页与终端的出口差异。
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              网页正常但 Claude Code / Codex / Gemini CLI 报错的 3 个常见原因
            </h3>
            <ol
              className="m-0 list-decimal space-y-2 pl-4.5"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  Shell 环境变量未与系统设置同步
                </strong>
                ：桌面浏览器会读取系统全局网络设置，而终端里的{' '}
                <code className="font-mono-qc">curl</code>、Node.js 或 Python CLI
                通常只认当前会话的 <code className="font-mono-qc">HTTP_PROXY</code> /{' '}
                <code className="font-mono-qc">HTTPS_PROXY</code> /{' '}
                <code className="font-mono-qc">ALL_PROXY</code>{' '}
                变量；新开终端或子 Shell 未导出变量时，流量会直接走本地网关。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  按域名或进程规则分流导致路径割裂
                </strong>
                ：部分策略会对 <code className="font-mono-qc">ipqc.cc</code> 与{' '}
                <code className="font-mono-qc">api.anthropic.com</code>、
                <code className="font-mono-qc">api.openai.com</code>、
                <code className="font-mono-qc">generativelanguage.googleapis.com</code>{' '}
                命中不同分流规则，导致网页端与终端 API 落到不同国家或机房出口。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  IPv4 / IPv6 双栈优先级差异
                </strong>
                ：双栈网络下部分命令行工具对目标域名优先走 IPv6，而浏览器回退到 IPv4，导致两者落入不同地区或受限网段。
              </li>
            </ol>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              四步只读排查：定位环境变量、双栈与域名分流差异
            </h3>
            <ol
              className="m-0 list-decimal space-y-2 pl-4.5"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>运行上方对比命令</strong>
                ：在报错终端执行 2 分钟有效的 <code className="font-mono-qc">curl</code>{' '}
                命令，核对终端访问 <code className="font-mono-qc">ipqc.cc</code> 的出口 IP、地区与纯净度是否与浏览器一致。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>检查 Shell 环境变量</strong>
                ：执行 <code className="font-mono-qc">env | grep -i proxy</code>{' '}
                核对大小写变量是否生效、端口是否一致，以及{' '}
                <code className="font-mono-qc">NO_PROXY</code> 是否误放行了目标域名。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>直测 API 与 IPv4/IPv6</strong>
                ：运行上方附带的只读接口命令核对 <code className="font-mono-qc">api.anthropic.com</code>（401 仅说明本次请求已到达鉴权层 / 403 仅说明本次请求在边缘或策略层被拒绝，不直接等同于整个 ASN 受限）、OpenAI 合规接口或 Gemini API（400 / 403）返回码，并用 <code className="font-mono-qc">curl -4</code> / <code className="font-mono-qc">curl -6</code> 排查双栈。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>结合专页做 9 维评估</strong>
                ：定位后可前往{' '}
                <Link href="/claude" className="font-semibold underline underline-offset-3">
                  Claude IP 检测
                </Link>
                、
                <Link href="/chatgpt" className="font-semibold underline underline-offset-3">
                  ChatGPT IP 检测
                </Link>
                、
                <Link href="/codex" className="font-semibold underline underline-offset-3">
                  Codex IP 检测
                </Link>{' '}
                或{' '}
                <Link href="/gemini" className="font-semibold underline underline-offset-3">
                  Gemini IP 检测
                </Link>{' '}
                核查完整环境分，或回到{' '}
                <Link href="/" className="font-semibold underline underline-offset-3">
                  IP 纯净度检测
                </Link>{' '}
                查看六档信誉账单。
              </li>
            </ol>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              Linux / VPS 免安装 IP 检测脚本替代：一行 curl 纯净度报告
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              在 SSH 登录云主机或无界面服务器做{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>Linux IP 纯净度检测</strong> 时，无需下载或执行第三方{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IP 检测脚本</strong>。直接运行{' '}
              <code className="font-mono-qc">curl https://ipqc.cc</code>（或用{' '}
              <code className="font-mono-qc">curl -4 https://ipqc.cc</code> /{' '}
              <code className="font-mono-qc">curl -6 https://ipqc.cc</code> 分别核查双栈），服务器识别到{' '}
              <code className="font-mono-qc">curl</code>、<code className="font-mono-qc">wget</code>、
              <code className="font-mono-qc">httpie</code>、<code className="font-mono-qc">xh</code>{' '}
              等显式命令行 UA 后，会零依赖返回纯净度分值、风控等级、ASN 类型（家宽/机房）、RIR 原生/广播、黑名单与同{' '}
              <code className="font-mono-qc">/24</code> 邻居污染的纯文本报告。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              如需批量查其他地址，可直接附加参数：
              <code className="font-mono-qc">curl &quot;https://ipqc.cc/?ip=1.1.1.1&quot;</code>
              ，免登录免验证，也可结合{' '}
              <Link href="/vps-ip-check" className="font-semibold underline underline-offset-3">
                VPS IP 新机验收
              </Link>{' '}
              在网页侧核对完整交付证据。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              只读安全边界与排查结果解读说明
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              本页生成的命令仅为单次只读 HTTP GET 请求，不下载或执行任何远端脚本，也不改动本地配置文件或环境变量；临时令牌 2 分钟后自动失效。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              网页与终端出口一致仅说明两条通路在访问同一节点时落点相同，不构成账号安全或服务可用性担保；实际请求仍受目标 IP 信誉、机房属性、域名分流策略与账号资料影响，完整规则见{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3">
                公开评分方法
              </Link>
              。
            </p>
          </article>
        </div>

        <div className="mt-6">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            网页 vs 终端出口对比常见问题（FAQ）
          </h2>
          <FaqAccordion items={CLI_FAQS} />
          <p className="m-0 mt-4 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
            需要把 IP 纯净度徽章嵌入博客侧边栏、论坛签名或 GitHub README？使用{' '}
            <Link href="/card" className="font-semibold underline underline-offset-3">
              访客 IP 信息卡片
            </Link>
            ，纯离线瞬时渲染、默认隐私脱敏。
          </p>
        </div>
      </section>
    </PageShell>
  );
}
