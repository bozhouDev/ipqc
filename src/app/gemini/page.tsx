import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GeminiWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { GeminiDualTrackTable } from '@/components/seo/GeminiDualTrackTable';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { AI_RISK_PLATFORM_WEIGHTS } from '@/lib/scoring/ai-risk-rules';
import { extractIpFromUserInput, isValidIpInput } from '@/components/ui/theme-tokens';

interface GeminiPageProps {
  searchParams: Promise<{ ip?: string | string[]; rejected?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: GeminiPageProps): Promise<Metadata> {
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
      title: 'Gemini IP 检测 - Google 双轨地区与 IPv6 风险排查',
      description:
        '在线 Gemini IP 检测与双轨地区排查（仅支持本机出口实测）：核对 Gemini 网页 App 与 API 可用地区名单，排查 IPv6 双栈分流、跨区广播段滞后、多库位置分歧与终端出口一致性。',
      robots: { index: false, follow: true },
      alternates: { canonical: '/gemini' },
    };
  }

  return {
    title: 'Gemini IP 检测 - Google 双轨地区与 IPv6 风险排查',
    description:
      '在线 Gemini IP 检测与双轨地区排查：核对 Gemini 网页 App 与 API 可用地区名单，排查 IPv6 双栈分流、跨区广播段滞后、多库位置分歧与终端出口一致性。',
    keywords: [
      'gemini ip检测',
      'gemini ip地址检测',
      'gemini ip测试',
      'gemini检测',
      'gemini出口检测',
      'gemini连接检测',
      'gemini支持地区检测',
      'gemini双轨地区',
      'gemini ipv6检测',
      'gemini cli ip',
      'ipqc',
    ],
    alternates: { canonical: '/gemini' },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/gemini',
      title: 'Gemini IP 检测 - Google 双轨地区与 IPv6 风险排查 | IPQC',
      description:
        '在线 Gemini IP 检测与双轨地区排查：核对 Gemini 网页 App 与 API 可用地区名单，排查 IPv6 双栈分流、跨区广播段滞后、多库位置分歧与终端出口一致性。',
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Gemini IP 检测 - Google 双轨地区与 IPv6 风险排查 | IPQC',
      description:
        '核对 Gemini 网页 App 与 API 双轨地区名单，排查 IPv6 双栈优先级、跨区广播滞后与终端出口一致性。',
    },
  };
}

const GEMINI_FAQS: FaqEntry[] = [
  {
    q: '为什么 Gemini IP 检测对「IPv6 双栈」「跨区广播 IP」和「多地理库分歧」扣分更重？',
    a: 'Google 生态在网络层有两个鲜明特征：其一，Google 服务高度优先通过 IPv6 建立连接，双栈环境下一旦 IPv6 出口地区与 IPv4 不一致，Google 往往直接以 IPv6 归属地为准；其二，Google 自有 GeoIP 库对跨区广播段（RIR 登记国与当前定位国不同）及多库存在国家冲突的网段收敛偏慢，常被识别回原登记国。因此本页的 Gemini IP 检测综合评分专门加重了这三项信号的权重。',
  },
  {
    q: 'Gemini 网页 / App 与 Gemini API（AI Studio）的双轨地区完全一样吗？',
    a: '并不完全相同。Google 分别维护面向消费级网页 / App 与面向开发者 Gemini API / AI Studio 的两份独立可用地区名单。本页综合风控模型同步区分「双轨均受限（硬封顶 ≤12）」与「仅单轨受限（硬封顶 ≤55）」，避免把局部可达误判成完全无阻。',
  },
  {
    q: '为什么 IP 显示在美国且环境分很高，打开 Gemini 仍提示所在地区不支持？',
    a: '因为 Google 对 Gemini 网页端与 App 端的地区判定不仅看当前连接 IP，还会参考你的 Google 账号关联国家、Google Play 商店归属地以及历史付款资料所在国。如果账号归属地长期锁定在不受支持地区，单纯更换网络出口也可能依然被拒。',
  },
  {
    q: '浏览器探测 generativelanguage.googleapis.com 返回 400 是正常的吗？',
    a: '是的。我们故意使用一个公开无效占位参数向接口发起只读请求，若在支持网络区域内到达 Google 鉴权层，服务会返回标准的 HTTP 400（API_KEY_INVALID）。该信号用于确认 API 网络层可达性，但不能替代双轨地区名单与账号归属地核验。',
  },
  {
    q: '本地运行 Gemini CLI 或脚本调用 API 报错，该如何排查终端出口？',
    a: '可以直接使用本页内嵌的「Gemini CLI / API：网页 vs 终端出口联动」模块，运行只读对比命令核对浏览器与终端是否走同一出口，并可使用附带的只读 curl 命令直接检测 generativelanguage.googleapis.com 在终端侧返回的状态码。',
  },
  {
    q: 'Gemini IP 检测显示「跨区广播 IP」或「多库分歧」时应该重点核对什么？',
    a: '跨区广播指 IP 段的 RIR 初始登记国与当前商业地理库定位国不一致。由于 Google 自有 GeoIP 收敛跨区广播段往往存在数周至数月滞后，即使第三方测速或商业库已显示为支持地区，Google 侧仍可能按原登记地区限制访问。建议在下方核对多地理库国家是否一致，并留意双栈 IPv6 归属地。',
  },
  {
    q: '访问 Gemini 提示「系统检测到您的计算机网络中存在异常流量」，通常在工具里能看到什么信号？',
    a: '这类提示多与出口 IP 的网络信誉和共享密度有关，而非单纯的地区限制。在 IPQC 的检测报告中，通常对应以下可观测信号之一：出口归属高复用公共数据中心或 VPS 机房 ASN、同 /24 邻段存在大量被公开黑名单标记的扫描地址、命中商业 VPN 共享出口或实时 DNSBL，或同出口短时间内被大量并发请求共享。可先在上方核对 IP 类型、黑名单账单与 /24 邻居污染指标。',
  },
  {
    q: '做 Gemini IP 测试和连接检测时，怎样核对当前出口是否在支持地区内？',
    a: '先看本页顶部的双轨地区对照结果：Gemini 网页 App 与 Gemini API（AI Studio）各自维护独立地区名单，需要分别核验而非只看单一国家标签；其次检查 IPv6 是否与 IPv4 同属支持国家，避免 Google 优先走 IPv6 导致回落受限区；最后核对 generativelanguage.googleapis.com 的只读连通响应（到达鉴权层返回 HTTP 400 属正常网络可达），即可同时完成地区与连接层自查。',
  },
  {
    q: '如何核对 Gemini 网页登录地区与 API 出口是否出现分流？',
    a: '在打开本页自检后，系统会同步核对本站识别到的主出口、Google 接口只读探测信号以及 IPv4/IPv6 双栈地址，并将出口国家分别对照 Gemini 网页 App 与 API 两份独立地区名单；若发现 IPv6 出口与 IPv4 不在同一国家，或第三方地理库与 RIR 登记国存在分歧，页面会在 9 维体检中直接标出对应扣分项。',
  },
];

const GEMINI_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/gemini#breadcrumb',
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
          name: 'Gemini IP 检测',
          item: 'https://ipqc.cc/gemini',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/gemini#app',
      name: 'IPQC Gemini IP 检测与双轨地区 / IPv6 排查工具',
      description:
        '在线 Gemini IP 检测与双轨地区排查：核对 Gemini 网页 App 与 API 可用地区名单，排查 IPv6 双栈分流、跨区广播段滞后、多库位置分歧与终端出口一致性。',
      url: 'https://ipqc.cc/gemini',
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
        'Gemini 网页 App 与 Gemini API 双轨地区名单独立核对',
        'Google IPv6 双栈连接优先级与跨区差异识别',
        '五大 RIR 跨区广播段滞后与多地理库国家分歧加权',
        'generativelanguage.googleapis.com 接口只读连通性实测',
        '网页 vs Gemini CLI 终端出口只读联动对比',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/gemini#faq',
      mainEntity: GEMINI_FAQS.map((item) => ({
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

export default async function GeminiPage({ searchParams }: GeminiPageProps) {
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
      <JsonLd data={GEMINI_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 -mb-1 text-[12px] sm:pt-4 sm:-mb-3"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>Gemini IP 检测</span>
      </nav>

      <GeminiWorkbench rejectedLookupIp={rejectedLookupIp} />

      {/* Differentiated SSR Diagnostic Guide for Gemini */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="Gemini IP 检测与双轨地区排查指南"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          Gemini IP 检测指南：双轨地区、IPv6 双栈优先级与广播段滞后
        </h2>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          开展 <strong style={{ color: 'var(--ink-primary)' }}>Gemini IP 检测</strong>（也常搜作{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini IP 地址检测</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini IP 测试</strong>、
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini 连接检测</strong> 或{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini 出口检测</strong>
          ），不能只看单一地理库返回的国家标签。IPQC 基于公开评分规则，分别对照 Google 面向消费级网页/App 与开发者 API（AI Studio）的{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>双轨地区名单</strong>，同步核查{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>IPv6 双栈</strong> 优先级、五大 RIR 跨区广播滞后、多地理库国家分歧以及 Gemini CLI 终端一致性，详细常数见{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>
          。
        </p>

        <GeminiDualTrackTable />

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么 Gemini IP 检测最容易踩「IPv6 双栈 + 跨区广播」的坑？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              相较于其他 AI 平台，Google 生态在网络层对{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IPv6 的连接优先级极高</strong>
              ，一旦双栈环境下 IPv4 与 IPv6 出口归属不一致，Google 服务往往会直接采信 IPv6 对应的归属地；同时，Google 自有 IP 地理数据库对广播段的更新节奏往往慢于第三方商业库，不少登记在受限区但广播到支持区的地址，在 Google 侧仍可能被判回原登记地区。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              因此，本页在 9 维环境体检与 Gemini IP 检测专属模型中，对{' '}
              <strong>IPv6 双栈状态</strong>（可单独使用{' '}
              <Link href="/ipv6-test" className="font-semibold underline underline-offset-3">
                IPv6 检测
              </Link>{' '}
              核对双栈出口）、<strong>跨区广播 IP</strong>（可用{' '}
              <Link href="/native-ip-check" className="font-semibold underline underline-offset-3">
                原生 IP 检测
              </Link>{' '}
              对照 RIR 登记国与地理库定位）与{' '}
              <strong>多地理库国家分歧</strong> 设定了更敏感的权重与硬上限，若需核对基础黑名单与纯净度档位可前往{' '}
              <Link href="/" className="font-semibold underline underline-offset-3">
                IP 纯净度检测
              </Link>{' '}
              首页或参阅{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3">
                公开评分方法
              </Link>
              。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              区分「网络与双轨地区信号」与「Google 账号层资格」
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              即使当前环境评分较高且网页 App 与 API 双轨地区名单均通过，也请记住它严格只代表网络和浏览器环境层面，不构成服务资格担保。实际使用 Gemini 网页版、App 或开发者 API 时，还受以下网页不可见的因素影响：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>Google 账号关联国家、Play 商店地区与历史付款资料归属；</li>
              <li>Workspace 企业/教育账号管理员权限、地区策略开关与年龄认证状态；</li>
              <li>双栈网络下浏览器或系统优先发起的 IPv6 出口是否与 IPv4 同属支持地区；</li>
              <li>
                本地命令行或脚本调用 Gemini API 时，请直接使用本页的终端联动模块或前往{' '}
                <Link href="/cli" className="font-semibold underline underline-offset-3">
                  网页 vs 终端出口对比
                </Link>{' '}
                确认终端出口一致。
              </li>
            </ul>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              「不支持你所在的地区」与「检测到异常流量」分别对应哪些网络信号？
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              日常排查 <strong style={{ color: 'var(--ink-primary)' }}>Gemini 被检测不支持地区</strong>{' '}
              或核对 <strong style={{ color: 'var(--ink-primary)' }}>检测 Gemini 登录地区</strong>{' '}
              时，最容易混淆的两类报错在网络层对应完全不同的客观信号：
            </p>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>「不支持你所在的地区」</strong>
                ：常见网络层信号是双栈环境下 IPv6 出口落回受限区（即使 IPv4 位于支持地区）、跨区广播段的 RIR 初始登记国仍在受限名单内，或 DB-IP 等多地理库存在国家归属分歧；此外还可能叠加网页不可见的 Google 账号关联地区或 Play 商店归属地。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>
                  「系统检测到您的计算机网络中存在异常流量」
                </strong>
                ：对应{' '}
                <strong style={{ color: 'var(--ink-primary)' }}>Gemini 检测到异常流量</strong>{' '}
                类提示，通常并非地区受限，而是出口归属高复用公共数据中心 / VPS 机房 ASN、同{' '}
                <code className="font-mono-qc">/24</code>{' '}
                网段邻居黑名单密度过高，或出口命中商业 VPN 与公开实时黑名单，导致触发硬封顶与高频人机验证。
              </li>
            </ul>
            <p className="m-0 mt-2.5" style={{ color: 'var(--ink-secondary)' }}>
              骨干转接网络在 IPQC 的 Gemini 环境评分中单独扣 {Math.abs(AI_RISK_PLATFORM_WEIGHTS.gemini.backboneTransit.delta)} 分，不设机房上限。网页与 API 地区支持情况仍分别核验。
              若是在 Google 搜索页面遇到「我们的系统检测到您的计算机网络中存在异常流量」，可参阅{' '}
              <Link
                href="/guides/google-unusual-traffic-check"
                className="font-semibold underline underline-offset-3"
              >
                Google 异常流量提示官方原因与自查指南
              </Link>
              ，对照官方 5 类原因并分清搜索人机校验与 Gemini 地区限制。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              Gemini 分流检测与 Gemini CLI 终端一致性核对要点
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              进行 <strong style={{ color: 'var(--ink-primary)' }}>Gemini 分流检测</strong> 与{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>Google Gemini IP 纯度检测</strong>{' '}
              时，本页会在浏览器端同步核对本站主出口、Google 域响应、IPv4/IPv6 双栈地址以及{' '}
              <code className="font-mono-qc">generativelanguage.googleapis.com</code>{' '}
              只读接口返回信号，分别对照网页 App 与开发者 API（AI Studio）两份独立地区名单，帮助识别「网页端与 API 出口不一致」或「双轨支持状态不一致」的情况。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              在桌面开发场景下，若浏览器打开网页正常但本地 Gemini CLI 或脚本调用接口报错，可展开上方「各网站访问速度与进阶工具」中的只读终端联动，或前往{' '}
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口对比
              </Link>{' '}
              在 10 秒内核清终端出口是否与浏览器一致，并结合{' '}
              <Link href="/" className="font-semibold underline underline-offset-3">
                IP 纯净度检测
              </Link>{' '}
              核查基础黑名单账单。
            </p>
          </article>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            Gemini IP 检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={GEMINI_FAQS} />
        </div>

        <SiblingPlatformLinks current="gemini" />
      </section>
    </PageShell>
  );
}
