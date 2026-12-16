import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ClaudeWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { ClaudeCheckFlowDiagram } from '@/components/seo/ClaudeCheckFlowDiagram';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { AI_REGION_SNAPSHOT_DATE } from '@/lib/probes/ai-platforms';
import { DUAL_ISP_FAQ_ID } from '@/lib/ai-page/view-model';
import { AI_RISK_PLATFORM_WEIGHTS } from '@/lib/scoring/ai-risk-rules';
import { extractIpFromUserInput, isValidIpInput } from '@/components/ui/theme-tokens';

interface ClaudePageProps {
  searchParams: Promise<{ ip?: string | string[]; rejected?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: ClaudePageProps): Promise<Metadata> {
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
      title: {
        absolute: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
      },
      description:
        '免费在线 Claude IP 检测与环境风控排查（仅支持本机出口实测）：实测多域名出口与耗时，查清 IP 纯净度、家宽/机房、原生/广播、同 /24 污染，并对比网页与 Claude Code 终端出口。',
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
    alternates: {
      canonical: '/claude',
      languages: {
        'zh-CN': '/claude',
        en: '/en/claude',
        'x-default': '/claude',
      },
    },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/claude',
      title: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
      description:
        '一键实测 Claude 4 域名出口与 9 维环境风控：查清 IP 纯净度、家宽/机房、原生/广播、DNS/WebRTC 泄露及网页 vs Claude Code 终端出口一致性。',
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Claude IP 检测 - Claude AI IP 纯净度与封号风险排查 | IPQC',
      description:
        '一键实测 Claude 4 域名出口、9 维环境风控与网页 vs Claude Code 终端出口一致性。',
    },
  };
}

/** Claude 的扣分权重：FAQ 里提到的时区分值直接从规则表取，避免改了规则忘了改文案 */
const CLAUDE_WEIGHTS = AI_RISK_PLATFORM_WEIGHTS.claude;

const CLAUDE_FAQS: FaqEntry[] = [
  {
    q: 'Claude IP 检测主要看哪几项？怎么判断当前 IP 适不适合用 Claude？',
    a: '完整的 Claude IP 检测不能只看归属国。本页从 100 分起算，结合 Anthropic 平台特点评估地区合规、出口 IP 纯净度与家宽/机房类型、同 /24 邻居与 ASN 污染、4 个核心域名实测（claude.ai、api.anthropic.com、控制台等）、DNS/WebRTC/IPv6 泄露、时区语言自洽度、7 日出口稳定性以及网页与 Claude Code 终端出口一致性共 9 个维度，并映射为 5 档风控等级（从「环境自然 · 极低风控风险」到「极高受限风险」）。',
  },
  {
    q: '探测 api.anthropic.com 返回 401 或 403，分别说明什么？',
    a: '我们在浏览器端发送的是不带任何 API Key 的公开只读请求。401 通常表示请求已到达鉴权层（缺少鉴权凭证）。403 可能是边缘或策略层拒绝，也可能是权限或请求本身的问题，要结合响应正文判断，不能单凭状态码下结论，更不能直接等同于整个 ASN 被封锁。',
  },
  {
    q: 'Claude Code 终端的 IP 检测和网页端有什么区别？',
    a: '桌面端开发者最常遇到「网页打开正常、终端 Claude Code 报错」的割裂情况，本质是浏览器和命令行进程读取了不同的网络路由。使用本页内嵌的只读终端联动命令，可直接核对两边访问本站的出口是否一致，并额外验证终端侧直连 api.anthropic.com 是返回 401 还是 403。',
  },
  {
    q: '中文系统、中文时区或国内 STUN 分流，在 Claude IP 检测里会被怎么计分？',
    a: '在 IPQC 的公开规则里，首选语言和出口地区的常用语言不一致时扣 2 分，时区偏差扣 3 分，两者合并扣分上限严格封顶为 5 分，国内 STUN 直连分流仅作客观提示（0 扣分），口径说明见方法论页，不会将正常双语桌面环境打成高危。工具真正重扣分并触发硬上限的，是受限地区出口、公开黑名单、商业 VPN/Tor、高污染机房网段、海外 STUN 或 DNS 跨区泄露以及浏览器自动化/时钟矛盾等客观网络信号。',
  },
  {
    q: '怎么看我的出口 IP 是原生家宽还是机房广播 IP？',
    a: '在页面结果区与明细中，我们结合 ipverse、origin-asn、detect-radar 等离线数据集与经正向回验的 PTR 记录，区分能确认家庭接入的住宅宽带（并非所有运营商 ISP 段都是家宽）、未确认家宽的运营商网段、纯骨干网与机房（Hosting）属性，并通过五大 RIR delegated 登记文件对比登记国与地理定位国是否一致来识别跨区广播段。你也可以随时回到 IP 纯净度检测首页查看完整的六档纯净度账单。',
  },
  {
    id: DUAL_ISP_FAQ_ID,
    q: '常说的「双 ISP」是什么？怎么分辨「伪双 ISP」？',
    a: '「双 ISP」是常见说法，指 IP 所属的宣告网络（ASN）与地址段登记归属均为宽带运营商，而非机房或云厂商。它只反映地址归属，不等于家庭宽带，也不是平台公布标准；本站无法确认 Claude 或其他平台实际参考哪些数据，「双 ISP」本身不加分。本页仅在 ASN 为宽带运营商、RDAP 直接登记机构即为该运营商且无托管/机房反证（网段备注、经 FCrDNS 回验的 PTR 及外部情报）时标为「双 ISP 已核实」。若 ASN 为运营商但子段已外租给托管机房，则判为「伪双 ISP」，按运营商子段外租托管规则计分（封顶低于普通机房段，分值见方法论页）。登记信息查不到或证据不足时，页面不写任何双 ISP 字样。',
  },
  {
    q: 'Claude IP 检测拿了高分，就能保证一定不触发验证或封号吗？',
    a: '不能。任何网络与浏览器层面的检测都只代表当前出口 IP 与环境本身的风险水平；账号注册邮箱信誉、手机号验证、绑卡发卡行地区、账单信息以及日常交互行为均在网页不可见范围内，高分不构成不封号保证。',
  },
  {
    id: 'faq-basis',
    q: '本页的检测依据来自哪里？账号、报错这类网络以外的问题去哪看？',
    a: '本页只测网络和浏览器这一层，用的都是公开协议和公开数据：地址登记信息查 RDAP（各地区互联网注册机构的公开登记库）；反向解析经正向回验（FCrDNS）才采用；黑名单只查允许公开查询的 DNSBL；各域名的出口和节点来自 Cloudflare 公开的 trace 接口；受限地区以 Anthropic 公开的支持地区名单为准；服务状态取自 Claude 官方状态页。每一项怎么扣分写在方法论页。账号注册、付款、多设备登录和各类报错提示不在本页的检测范围内，可以先看 Anthropic 帮助中心；也有独立第三方整理的中文经验指南可作延伸参考，链接附在下方，内容与本站检测结论无关，请自行判断。',
    sources: [
      {
        label: 'Anthropic 支持地区名单',
        url: 'https://www.anthropic.com/legal/supported-regions',
        group: 'basis',
      },
      {
        label: 'Claude 官方状态页',
        url: 'https://status.claude.com',
        group: 'basis',
      },
      {
        label: 'Anthropic 帮助中心',
        url: 'https://support.claude.com/',
        group: 'further',
      },
      {
        label: 'claudeasy.com（第三方中文经验整理）',
        url: 'https://claudeasy.com/',
        rel: 'nofollow',
        group: 'further',
      },
    ],
    updatedAt: '2026-12',
  },
  // 未证实传闻放在 FAQ 末尾，且不参与评分
  {
    id: 'faq-claude-code-timezone',
    q: '【未经证实】听说 Claude Code 会根据 Asia/Shanghai 时区做特殊处理，是怎么回事？',
    a: `未经证实、Anthropic 官方文档未记载、不参与本页评分。2026 年 7 月，有媒体转述用户的逆向分析，称 Claude Code 命令行曾根据系统时区（Asia/Shanghai、Asia/Urumqi）改动发给模型的内容。Anthropic 的 Claude Code 团队当时回应说，这是一项防止未授权转售和模型蒸馏的实验，并表示会移除。本站无法验证这些说法，也无法确认你所用版本的实际行为；截至 2026-12，Claude Code 官方更新日志里没有找到相关记载。报道涉及的是命令行工具，不是 claude.ai 网页。本页不会因为浏览器用的是大陆时区就扣分；浏览器时区和出口所在地时差超过 1 小时的，照常按公开规则扣 ${Math.abs(CLAUDE_WEIGHTS.timezoneMismatch.delta)} 分（和语言合计最多扣 ${CLAUDE_WEIGHTS.maxLocaleAlignmentPenalty} 分），口径见方法论页。`,
    sources: [
      {
        label: 'the-decoder 报道（2026-07-01）',
        url: 'https://the-decoder.com/hidden-code-in-claude-code-secretly-flagged-chinese-users/',
      },
      {
        label: 'aiweekly 转述与官方回应（2026-07-01）',
        url: 'https://aiweekly.co/node/4924',
      },
      {
        label: 'Claude Code 官方更新日志（CHANGELOG）',
        url: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md',
      },
    ],
    updatedAt: '2026-12',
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
          name: '首页',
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
      description:
        '免费在线 Claude IP 检测与环境风控排查：实测多域名出口与耗时，查清 IP 纯净度、家宽/机房、原生/广播、同 /24 污染，并对比网页与 Claude Code 终端出口。',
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
        '9 维综合环境核查与 5 档风控等级',
        '浏览器 / Claude Code 终端 / 手机端三端出口只读核对',
        '本地报错对照器、21 项覆盖度体检清单与被动出口值守',
        'DNS / WebRTC / IPv6 传输泄露与 7 日稳定性核验',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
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

      {/* 第三方声明 + 地区名单依据（日期取名单实际同步日 AI_REGION_SNAPSHOT_DATE） */}
      <p
        className="m-0 mt-3 text-[12px] leading-[1.6]"
        style={{ color: 'var(--ink-muted)' }}
      >
        本页为第三方网络诊断工具，与 Anthropic 无关联。受限地区名单依据{' '}
        <a
          href="https://www.anthropic.com/legal/supported-regions"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2"
        >
          Anthropic Supported Regions Policy
        </a>{' '}
        · 同步于 {AI_REGION_SNAPSHOT_DATE}
      </p>

      <ClaudeWorkbench rejectedLookupIp={rejectedLookupIp} />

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
          （也常搜作 <strong style={{ color: 'var(--ink-primary)' }}>Claude AI IP 风险检测</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>Claude 环境检测</strong> 或{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Claude 检测器</strong>
          ），绝不只是把出口 IP 拿去查一次静态国家表。作为专注{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Claude 网络环境检测</strong> 与{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Claude API 检测</strong>{' '}
          的只读诊断工具，IPQC 基于公开透明的评分规则，针对 Anthropic 的访问链路同步核查{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>4 个核心域名真实响应与耗时</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>9 维浏览器与传输环境</strong>，并输出
          0–100 综合环境分与 5 档风控等级（每笔扣分均可前往{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>{' '}
          核对常数），助你在登录前先完成完整网络层质检。
        </p>

        <ClaudeCheckFlowDiagram />

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么做 Claude IP 检测不能只查归属国？家宽、机房与广播段差异
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              同样显示为「美国」的 Claude IP，在风控层面的稳定性差距极大。第一看
              <strong style={{ color: 'var(--ink-primary)' }}>网络类型</strong>
              ：确认为家庭住宅接入的宽带（而非泛泛所有运营商网段）在 ASN
              和用户画像上更贴近真实个人设备，而公共云数据中心（机房 IP）即使自身纯净度达到
              80+ 分，由于 ASN 特征明显且容易被多人复用，仍然更容易被区别对待；第二看
              <strong style={{ color: 'var(--ink-primary)' }}>原生与广播</strong>
              ：通过五大 RIR
              登记库与地理定位交叉比对，跨区广播段或被多层代理商转租的网段更容易出现地区识别滞后；第三看
              <strong style={{ color: 'var(--ink-primary)' }}>同 /24 邻居污染与双栈一致性</strong>
              ：同网段存在密集黑名单扫描节点，或{' '}
              <code className="font-mono-qc">claude.ai</code>、
              <code className="font-mono-qc">api.anthropic.com</code>、控制台及 IPv6
              落到不同国家出口，都会显著拉升风控风险分（可用{' '}
              <Link href="/ip-outbound-test" className="font-semibold underline underline-offset-3">
                多站出口对比
              </Link>{' '}
              与{' '}
              <Link href="/ipv6-test" className="font-semibold underline underline-offset-3">
                IPv6 检测
              </Link>{' '}
              逐项核实）。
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
                ：属于公开规则中的硬封顶（Hard Cap）项，更容易在边缘层触发 403 拒绝或高强度人机验证；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>多域名与多路径出口分裂</strong>
                ：例如网页端进入支持区，而认证接口或静默心跳落在高危段或受限地区；
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  海外 STUN WebRTC 泄露与 DNS 泄露
                </strong>
                ：当页面通过海外 STUN 节点拿到非预期候选地址（可做专项{' '}
                <Link href="/webrtc-leak-test" className="font-semibold underline underline-offset-3">
                  WebRTC 泄露检测
                </Link>
                ），或 DNS 递归解析落回不一致地区时，环境自洽度会急剧下降；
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
              遇到 403、反复人机验证、登录回调失败或 429 用量提示时，可先阅读{' '}
              <Link
                href="/guides/claude-stability-layers"
                className="font-semibold underline underline-offset-3"
              >
                Claude 异常分层排查指南
              </Link>
              ，判断下一步该核对网络、浏览器、账号、支付还是使用行为。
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
              认证层的只读命令（401 通常表示请求已到达鉴权层；403 可能是边缘或策略层拒绝，也可能是权限或请求本身的问题，需结合响应正文判断，不能单凭状态码下结论）。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              所谓的「Claude 中国人检测」在工具侧究竟检查哪些网络与环境信号？
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              当用户搜索「Claude 中国人检测」或排查本地环境一致性时，本工具不会对国籍或个人身份作任何推断，而是严格按公开规则逐项核查可观测的
              <strong style={{ color: 'var(--ink-primary)' }}>网络传输信号</strong>与
              <strong style={{ color: 'var(--ink-primary)' }}>浏览器只读参数</strong>
              ：① 网络层检查出口 IP 归属国是否落在受限地区名单、出口是否命中黑名单/Tor/商业 VPN、同{' '}
              <code className="font-mono-qc">/24</code> 邻居污染密度、海外 STUN WebRTC 候选地址以及 DNS 递归解析归属国；② 浏览器只读层检查系统时钟是否与网络时间存在底层矛盾、是否存在自动化控制特征，并对比{' '}
              <code className="font-mono-qc">Intl</code> 时区与语言偏好是否与出口地区一致。考虑到大量海外双语开发者日常同样使用中文界面与国内网站直连，IPQC 明确规定
              <strong style={{ color: 'var(--ink-primary)' }}>国内 STUN 分流仅作客观展示（0 扣分）</strong>
              ，系统语言与时区差异设有严格合并扣分上限（≤5 分）且绝不触发高危红牌——这些只读信号仅用于帮助理解当前网络环境特征，不构成平台判定依据。
            </p>
          </article>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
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
            首页交叉核对；如需了解官方账号手机验证与 Persona 身份验证（KYC）流程及材料要求，可参阅{' '}
            <Link
              href="/guides/claude-kyc-verification"
              className="font-semibold underline underline-offset-3"
            >
              Claude 手机验证与身份验证（KYC）官方流程说明
            </Link>
            。
          </p>
        </div>

        <SiblingPlatformLinks current="claude" />
      </section>
    </PageShell>
  );
}
