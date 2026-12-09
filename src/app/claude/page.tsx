import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ClaudeWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface ClaudePageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: ClaudePageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const extracted = rawIp ? extractIpFromUserInput(rawIp)?.ip : null;

  if (extracted || (rawIp && rawIp.trim())) {
    const cleanIp = extracted || rawIp!.trim();
    return {
      title: `Claude IP 检测 · ${cleanIp}`,
      description: `查看 ${cleanIp} 在 Claude 网络层面的地区合规性、出口信誉与 9 维综合环境风控诊断结果。`,
      robots: { index: false, follow: true },
      alternates: { canonical: '/claude' },
    };
  }

  return {
    title: {
      absolute: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
    },
    description:
      '免费在线 Claude IP 检测与环境风控排查：实测多域名出口与耗时，查清 IP 纯净度、家宽/机房、原生/广播、同 /24 污染，并对比网页与 Claude Code 终端出口。',
    keywords: [
      'claude ip检测',
      'claude检测',
      'claude环境检测',
      'claude ai ip 风险检测',
      'claude封号检测',
      'claude code ip检测',
      'claude中国人检测',
      'claude ip纯净度检测',
      'ipqc',
    ],
    alternates: { canonical: '/claude' },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/claude',
      title: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
      description:
        '一键实测 Claude 4 域名出口与 9 维环境风控：查清 IP 纯净度、家宽/机房、原生/广播、DNS/WebRTC 泄露及网页 vs Claude Code 终端出口一致性。',
      images: [
        {
          url: '/og/og-claude.png',
          width: 1200,
          height: 630,
          alt: 'IPQC Claude IP 检测与 9 维环境风控专检',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
      description:
        '一键实测 Claude 4 域名出口、9 维环境风控与网页 vs Claude Code 终端出口一致性。',
      images: ['/og/og-claude.png'],
    },
  };
}

const CLAUDE_FAQS: FaqEntry[] = [
  {
    q: 'Claude IP 检测主要看哪几项？怎么判断当前 IP 适不适合用 Claude？',
    a: '完整的 Claude IP 检测不能只看归属国。本页从 100 分起算，结合 Anthropic 平台特点评估地区合规、出口 IP 纯净度与家宽/机房类型、同 /24 邻居与 ASN 污染、4 个核心域名实测（claude.ai、api.anthropic.com、控制台等）、DNS/WebRTC/IPv6 泄露、时区语言自洽度、7 日出口稳定性以及网页与 Claude Code 终端出口一致性共 9 个维度，并映射为 5 档风控等级（从「环境自然 · 极低风控风险」到「极高受限风险」）。',
  },
  {
    q: '为什么探测 api.anthropic.com 返回 401 反而属于「地区可访问」信号？',
    a: '因为我们在浏览器端发送的是不带任何 API Key 的公开只读请求。当出口 IP 位于 Anthropic 支持地区且通过边缘防火墙时，请求会顺利抵达平台认证层并返回标准的 HTTP 401（缺少鉴权凭证）；反之若返回 403，则说明网络层已触发地区限制或边缘风控拦截。',
  },
  {
    q: 'Claude 封号前，IP 与环境通常有哪些高危信号？',
    a: '最常见的高危特征包括：命中 Tor 出口或高危黑名单（触发硬上限封顶）、出口频繁在多国或高复用脏机房段间跳变、海外 STUN 或 DNS 出现跨区泄露、浏览器存在自动化控制特征，以及网页端与 Claude Code 命令行落到不同国家出口。建议按上方核查列表逐项把严重告警项先处理干净。',
  },
  {
    q: 'Claude Code 终端的 IP 检测和网页端有什么区别？',
    a: '桌面端开发者最常遇到「网页打开正常、终端 Claude Code 报错」的割裂情况，本质是浏览器和命令行进程读取了不同的网络路由。使用本页内嵌的只读终端联动命令，可直接核对两边访问本站的出口是否一致，并额外验证终端侧直连 api.anthropic.com 是返回 401 还是 403。',
  },
  {
    q: '中文系统配合干净的海外家宽 IP，会被识别成高风险吗？',
    a: '不会。正常使用中文浏览器、中文时区或国内域名直连分流时，IPQC 不会把这些正常双语使用特征打成高危（国内 STUN 仅做提示、0 扣分）。真正重扣分的是受限地区、黑名单、商业 VPN、高污染网段、海外 STUN 泄露与浏览器自洽矛盾。',
  },
  {
    q: '怎么看我的出口 IP 是原生家宽还是机房广播 IP？',
    a: '在页面结果区与明细中，我们结合 ipverse、origin-asn、detect-radar 等离线数据集判定家宽（ISP/住宅）与机房（Hosting）属性，并通过五大 RIR delegated 登记文件对比登记国与地理定位国是否一致来识别跨区广播段。你也可以随时回到 IP 纯净度检测首页查看完整的六档纯净度账单。',
  },
  {
    q: 'Claude IP 检测拿了高分，就能保证一定不触发验证或封号吗？',
    a: '不能。任何网络与浏览器层面的检测都只代表当前出口 IP 与环境本身的风险水平；账号注册邮箱信誉、手机号验证、绑卡发卡行地区、账单信息以及日常交互行为均在网页不可见范围内，高分不构成不封号保证。',
  },
];

const CLAUDE_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/claude#breadcrumb',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'IP 纯净度检测',
          item: 'https://ipqc.cc/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Claude IP 检测',
          item: 'https://ipqc.cc/claude',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/claude#app',
      name: 'IPQC Claude IP 检测与 9 维风控排查工具',
      url: 'https://ipqc.cc/claude',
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
        'Claude 4 核心域名出口与耗时实测',
        'api.anthropic.com 认证层 401/403 网络探测',
        '9 维综合环境核查与 5 档风控等级（ai-v1.0）',
        '网页 vs Claude Code 终端出口只读联动对比',
        'DNS / WebRTC / IPv6 传输泄露与 7 日稳定性核验',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/claude#faq',
      mainEntity: CLAUDE_FAQS.map((item) => ({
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

export default async function ClaudePage({ searchParams }: ClaudePageProps) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const lookupIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? null) : null;

  return (
    <PageShell>
      <JsonLd data={CLAUDE_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 -mb-1 text-[12px] sm:pt-4 sm:-mb-3"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>Claude IP 检测</span>
      </nav>

      <ClaudeWorkbench initialLookupIp={lookupIp} />

      {/* Differentiated SSR Diagnostic Guide for Claude */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="Claude IP 检测与风控排查说明"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Claude IP 检测怎么看？9 维风控、5 档分级与家宽/机房区别
        </h2>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          一次可靠的 <strong style={{ color: 'var(--ink-primary)' }}>Claude IP 检测</strong>
          （也常搜作 <strong style={{ color: 'var(--ink-primary)' }}>Claude AI IP 风险检测</strong>{' '}
          或 <strong style={{ color: 'var(--ink-primary)' }}>Claude 环境检测</strong>
          ），绝不只是把出口 IP 拿去查一次静态国家表。IPQC 基于公开透明的{' '}
          <code className="font-mono-qc">ai-v1.0</code> 模型，针对 Anthropic 的访问链路同步核查{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>4 个核心域名真实响应与耗时</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>9 维浏览器与传输环境</strong>，并输出
          0–100 综合环境分与 5 档风控等级（每笔扣分均可前往{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>{' '}
          核对常数），助你在登录前先完成完整网络层质检。
        </p>

        <img
          src="/images/claude-ip-check-flow.webp"
          width={1200}
          height={460}
          loading="lazy"
          alt="Claude IP 检测 9 维环境核查与 Claude Code 网页终端出口联动示意图"
          className="mt-4 w-full rounded-xl border"
          style={{ borderColor: 'var(--border-default)' }}
        />

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么做 Claude IP 检测不能只查归属国？家宽、机房与广播段差异
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              同样显示为「美国」的 Claude IP，在风控层面的稳定性差距极大。第一看
              <strong style={{ color: 'var(--ink-primary)' }}>网络类型</strong>
              ：家庭住宅宽带（ISP/家宽）在 ASN
              和用户画像上更贴近真实个人设备，而公共云数据中心（机房 IP）即使自身纯净度达到
              80+ 分，由于 ASN 特征明显且容易被多人复用，仍然更容易触发额外校验；第二看
              <strong style={{ color: 'var(--ink-primary)' }}>原生与广播</strong>
              ：通过五大 RIR
              登记库与地理定位交叉比对，跨区广播段或被多层代理商转租的网段更容易出现地区识别滞后；第三看
              <strong style={{ color: 'var(--ink-primary)' }}>同 /24 邻居污染与双栈一致性</strong>
              ：同网段存在密集黑名单扫描节点，或{' '}
              <code className="font-mono-qc">claude.ai</code>、
              <code className="font-mono-qc">api.anthropic.com</code>、控制台及 IPv6
              落到不同国家出口，都会显著拉升风控风险分。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              Claude 封号前与触发验证时，网络与 IP 有哪些共同风险特征？
            </h3>
            <p className="m-0 mb-2" style={{ color: 'var(--ink-secondary)' }}>
              围绕用户高频关心的{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>Claude 封号风险检测</strong>{' '}
              需求，我们对公开案例与网络层拦截信号做了长期归因，以下 4 类高危特征最常见于异常校验前夕：
            </p>
            <ol
              className="m-0 mb-2.5 list-decimal space-y-1.5 pl-4.5"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  命中公开黑名单、Tor 或商业 VPN 共享出口
                </strong>
                ：属于 <code className="font-mono-qc">ai-v1.0</code> 中的硬封顶（Hard
                Cap）项，极易直接触发边缘 403 拒绝；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>多域名与多路径出口分裂</strong>
                ：例如网页端进入支持区，而认证接口或静默心跳落在高危段或受限地区；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  海外 STUN WebRTC 泄露与 DNS 泄露
                </strong>
                ：当页面通过海外 STUN 节点拿到非预期候选地址，或 DNS
                递归解析落回不一致地区时，环境自洽度会急剧下降；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  7 日出口高频跳变与浏览器自动化特征
                </strong>
                ：短时间内在多个跨洲机房段频繁切换，或浏览器暴露异常自动化标记与底层时钟矛盾。
              </li>
            </ol>
            <p className="m-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              需要严格说明的是，<strong style={{ color: 'var(--ink-secondary)' }}>Claude IP 检测</strong>{' '}
              仅客观反映当前网络与浏览器环境层面的风控风险；账号注册邮箱、手机验证、支付卡发卡行与实际对话使用行为不在网络检测覆盖范围内，任何工具都不能提供不封号保证。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              Claude Code 的 IP 检测怎么查（网页 vs 终端出口联动对比）
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              许多传统在线工具在页面上提示「无法读取本地命令行出口」，导致大量开发者踩进同一个坑：
              <strong style={{ color: 'var(--ink-primary)' }}>
                浏览器访问 Claude 网页正常，但本机终端里的 Claude Code 依然报错或触发地区限制
              </strong>
              。原因是桌面浏览器通常走系统网络设置，而终端里的 CLI 进程、脚本与{' '}
              <code className="font-mono-qc">curl</code>{' '}
              可能走了另一条底层路由或未命中相同环境变量。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              本页内嵌的「
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口联动
              </Link>
              」就是为 <strong style={{ color: 'var(--ink-primary)' }}>Claude Code IP 检测</strong>{' '}
              设计的只读排查工具：在网页一键生成 2 分钟有效的临时命令（不下载、不执行任何远端脚本），本机终端执行后，10
              秒内即可把浏览器出口 IP 与终端出口 IP 并排比对，并实时重新参与上方 9
              维综合环境分计算；同时附带一条直接探测{' '}
              <code className="font-mono-qc">api.anthropic.com</code>{' '}
              认证层的只读命令（返回 401 代表到达认证层，403 代表网络层受限）。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              我的环境会被识别成中国用户吗？中文系统与分流识别边界
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              针对常见的{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>Claude 中国人检测</strong>{' '}
              自查担忧，需要把「真泄露风险」与「正常双语使用习惯」拆开看。大量海外华人与双语开发者日常同样使用简体中文系统与浏览器界面，因此
              IPQC 的 <code className="font-mono-qc">ai-v1.0</code>{' '}
              模型对中文语言、本地时区偏差以及国内域名直连造成的国内 STUN 分流保持克制——国内 STUN
              分流仅作客观提示（0 扣分），系统语言与时区差异设有严格扣分上限且绝不触发高危红牌。真正需要优先修复的，是受限地区出口、黑名单或高污染机房
              IP、海外 STUN 暴露真实地址、DNS 泄露，以及系统时钟偏差或浏览器自动化指纹矛盾。
            </p>
          </article>
        </div>

        <div className="mt-6">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            Claude IP 检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={CLAUDE_FAQS} />
          <p className="m-0 mt-3 text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
            如需查看当前出口 IP 的完整六档信誉分、同 <code className="font-mono-qc">/24</code>{' '}
            邻居与 RIR 原生/广播明细，也可前往{' '}
            <Link href="/" className="font-semibold underline underline-offset-3">
              IP 纯净度检测
            </Link>{' '}
            首页交叉核对。
          </p>
        </div>

        <SiblingPlatformLinks
          current="claude"
          isLookup={Boolean(lookupIp)}
          targetIp={lookupIp}
        />
      </section>
    </PageShell>
  );
}
