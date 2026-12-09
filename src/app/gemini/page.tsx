import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GeminiWorkbench,
  SiblingPlatformLinks,
} from '@/components/inspector/AiPlatformWorkbenches';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput } from '@/components/ui/theme-tokens';

interface GeminiPageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

export async function generateMetadata({
  searchParams,
}: GeminiPageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const extracted = rawIp ? extractIpFromUserInput(rawIp)?.ip : null;

  if (extracted || (rawIp && rawIp.trim())) {
    const cleanIp = extracted || rawIp!.trim();
    return {
      title: `Gemini IP 检测 · ${cleanIp}`,
      description: `查看 ${cleanIp} 在 Google Gemini App / API 双轨地区名单、广播段与 9 维综合环境风控层面的诊断结果。`,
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
      'gemini检测',
      'gemini出口检测',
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
      images: [
        {
          url: '/og/og-gemini.png',
          width: 1200,
          height: 630,
          alt: 'IPQC Gemini IP 检测与双轨地区 / IPv6 风险排查',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Gemini IP 检测 - Google 双轨地区与 IPv6 风险排查 | IPQC',
      description:
        '核对 Gemini 网页 App 与 API 双轨地区名单，排查 IPv6 双栈优先级、跨区广播滞后与终端出口一致性。',
      images: ['/og/og-gemini.png'],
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
    a: '并不完全相同。Google 分别维护面向消费级网页 / App 的双轨地区名单之一与面向开发者 Gemini API / AI Studio 的独立可用地区名单。本页综合风控模型同步区分「双轨均受限（硬封顶 ≤12）」与「仅单轨受限（硬封顶 ≤55）」，避免把局部可达误判成完全无阻。',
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
          name: 'IP 纯净度检测',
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
  const lookupIp = rawIp ? (extractIpFromUserInput(rawIp)?.ip ?? null) : null;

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

      <GeminiWorkbench initialLookupIp={lookupIp} />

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
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini IP 地址检测</strong> 或{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>Gemini 出口检测</strong>
          ），不能只看单一地理库返回的国家标签。IPQC 基于公开{' '}
          <code className="font-mono-qc">ai-v1.0</code> 模型，分别对照 Google 面向消费级网页/App 与开发者 API（AI Studio）的{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>双轨地区名单</strong>，同步核查{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>IPv6 双栈</strong> 优先级、五大 RIR 跨区广播滞后、多地理库国家分歧以及 Gemini CLI 终端一致性，详细常数见{' '}
          <Link href="/methodology" className="font-semibold underline underline-offset-3">
            公开评分方法
          </Link>
          。
        </p>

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
              <strong>IPv6 双栈状态</strong>、<strong>跨区广播 IP</strong> 与{' '}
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
        </div>

        <div className="mt-6">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            Gemini IP 检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={GEMINI_FAQS} />
        </div>

        <SiblingPlatformLinks
          current="gemini"
          isLookup={Boolean(lookupIp)}
          targetIp={lookupIp}
        />
      </section>
    </PageShell>
  );
}
