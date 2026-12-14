import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { NetworkBoostWorkbench } from '@/components/network-boost/NetworkBoostWorkbench';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { BOOST_DIMENSIONS, BOOST_SCORE_TIERS } from '@/lib/scoring/network-boost-rules';

interface NetworkBoostPageProps {
  searchParams: Promise<{ review?: string | string[] }>;
}

const PAGE_TITLE = '网络体检与提速 - 在线排查网慢原因、安全与隐私体检及可还原提速指南 | IPQC';
const PAGE_DESCRIPTION =
  '20 秒免费在线网络体检与提速：只读检测网页起手、连接稳定、线路健康、可用带宽与高负载抗压，透明 5 维百分制打分，同时附带独立安全与隐私体检（不计入速度分，明示网页盲区），按 macOS/Windows/iOS/Android 给出可还原提速与防护办法，支持脱敏提示词交给 AI 深度排查。';

export async function generateMetadata({
  searchParams,
}: NetworkBoostPageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawReview = Array.isArray(params.review) ? params.review[0] : params.review;
  const isReviewMode = rawReview === '1';

  return {
    title: {
      absolute: PAGE_TITLE,
    },
    description: PAGE_DESCRIPTION,
    keywords: [
      '网络体检',
      '网络提速',
      '网慢排查',
      '酒店 Wi-Fi 慢',
      'DNS 延迟检测',
      'IPv6 故障检测',
      '代理分流检测',
      '网络延迟波动检测',
      'IPQC',
    ],
    ...(isReviewMode ? { robots: { index: false, follow: true } } : {}),
    alternates: {
      canonical: '/network-boost',
    },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/network-boost',
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      images: [
        {
          url: '/opengraph-image',
          width: 1200,
          height: 630,
          alt: 'IPQC 网络体检与提速',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      images: ['/opengraph-image'],
    },
  };
}

const NETWORK_BOOST_FAQS: FaqEntry[] = [
  {
    q: '这个网页体检会改动我的电脑、手机或路由器设置吗？',
    a: '不会。IPQC 网络体检与提速完全在浏览器沙箱内以只读方式运行，在点击「开始体检」之前不发起任何探测请求；体检过程中仅测量查网址耗时、连续往返延迟、双栈连通状态以及可选的渐进下载/上传与高负载延迟，绝不修改本机配置、系统 DNS 或路由器参数。所有优化步骤都由你确认后手动执行，或把脱敏提示词交给你信任的 AI 工具按只读优先规则排查。',
  },
  {
    q: '测速会消耗很多流量吗？手机热点或省流场景能不能关掉测速？',
    a: '不会消耗过多流量。默认完整 5 项体检采用渐进式快速测速与并发高负载探测，全程约消耗 10 MB 流量、耗时约 20 秒，即可测出真实下载、上传速率与满载延迟增幅。如果你正在使用按流量计费的手机热点，可在开始页取消勾选「同时测下载、上传与高负载抗压」切为省流模式（仅测网页起手、连接稳定、线路健康 3 项，零测速流量，未测项不扣分）；省流报告下方也支持手动填入已有测速的 Mbps 或 MB/s 数值，页面会自动按 1 MB/s = 8 Mbps 换算并实时刷新顶部总分。',
  },
  {
    q: '在酒店、咖啡馆或公司网络改 DNS 会不会打不开登录页或内网？',
    a: '如果酒店或公共 Wi-Fi 还没完成网页登录认证，建议先完成登录认证再尝试调整设置；公司或学校受管电脑可能锁定了网络配置，请勿强行覆盖受管策略，优先只读排查或点击页面底部的「整理给前台 / 网管」生成脱敏记录协助报修。每项提速步骤都附带「改坏了怎么还原」，离开公共网络或遇到异常时随时切回自动获取即可。',
  },
  {
    q: '把体检结果「交给 AI 帮我提速」安全吗？会泄露我的公网 IP 吗？',
    a: '默认自动生成的提示词已经过脱敏清洗，不含公网 IP、精确位置、账号密码或 Wi-Fi 名称，只在抽屉里带上已测分数、客观延迟摘要、系统类型与你的卡顿场景；你在复制前还可以自由审阅和删改全文。提示词内置四条安全护栏：先只读检查、改前说明原因并征得同意、备份原值且一次只改一项、改完回 IPQC 复测验证。',
  },
  {
    q: '附带的「安全与隐私体检」能查哪些风险？哪些是网页测不到的？',
    a: '每次体检都会同步做独立的安全与隐私只读检查（不计入 5 维流畅度分，也不给安全打百分制分），覆盖连接传输加密与防篡改、中间代理与异常代答、网址解析隐私与归属、实时通讯地址防泄露以及当前网络出口风险记录 5 项网页可见信号。受限于浏览器沙箱，网页看不到 Wi-Fi 加密方式与同名钓鱼热点、局域网设备隔离与嗅探，也看不到本机自装根证书、系统代理与开放端口；报告会明确列出这 3 项盲区，并按系统提供 1 分钟防护动作、桌面端只读自查命令以及脱敏 AI 安全深查提示词。',
  },
  {
    q: '改完之后复测分数没涨，或者分数涨了但某个网站还是慢怎么办？',
    a: '复测会自动按透明阈值核对改动效果：若分数下降或无明显改善，页面会直接提示先按步骤还原，并把「首次改动无效」自动写入 AI 提示词方便继续深查；若读数已经正常但实际体感仍慢，可在复测底条点「还是慢」并填入具体慢的网站或软件名，一键交给 AI 做定向排查，不再盲目折腾全机网络设置。',
  },
];

const NETWORK_BOOST_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/network-boost#breadcrumb',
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
          name: '网络体检与提速',
          item: 'https://ipqc.cc/network-boost',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/network-boost#app',
      name: 'IPQC 网络体检与提速',
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/network-boost',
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
        '网页起手查网址、建立连接与首包耗时检测',
        '连接稳定连续往返延迟、抖动与突增检测',
        'IPv4/IPv6 双栈连通性与代理绕行检测',
        '渐进式下载/上传带宽测速与并发高负载抗压检测（支持一键切省流模式）',
        '透明 5 维百分制加权折算与手填带宽 Mbps/MB/s 自动换算',
        '独立安全与隐私专项体检（5 项网页可见信号 + 3 项本机/无线盲区诚实明示）',
        '按 macOS、Windows、iOS、Android 匹配的 3 步可还原提速与 1 分钟防护指南',
        '脱敏 AI 提速/安全双焦点提示词抽屉与复测前后对比分享图',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/network-boost#faq',
      mainEntity: NETWORK_BOOST_FAQS.map((item) => ({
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

export default async function NetworkBoostPage({ searchParams }: NetworkBoostPageProps) {
  const params = await searchParams;
  const rawReview = Array.isArray(params.review) ? params.review[0] : params.review;
  const reviewParamEnabled = rawReview === '1';

  return (
    <PageShell>
      <JsonLd data={NETWORK_BOOST_JSON_LD} />

      <NetworkBoostWorkbench reviewParamEnabled={reviewParamEnabled} />

      {/* SSR 静态可读说明与常见问题（保障无 JS 环境下完整可读与 SEO 收录） */}
      <section
        id="guide"
        className="mt-14 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="网络体检与提速评分说明及常见问题"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          5 项透明体检维度与评分解读
        </h2>
        <p
          className="m-0 mt-3 text-[13.5px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          网络变慢的原因各不相同：有时是查网址（DNS）拖慢了打开网页的第一秒，有时是国内站点误走境外代理拉长延迟，有时是半残 IPv6 导致握手超时回退，也有时是后台上传占满上行通道。IPQC 采用透明加权折算模型（未测项不扣分，百分位基于全站匿名分数分桶与公开体验参考分布平滑计算，不记录公网 IP 或个人设备信息），按以下 5 个维度定位主瓶颈，并给出可随时还原的提速步骤：
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13.5px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              5 项体检维度与权重一览
            </h3>
            <ul className="m-0 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              {BOOST_DIMENSIONS.map((dim) => (
                <li key={dim.key}>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    {dim.label}（{dim.weight}%）
                  </strong>
                  ：{dim.description}
                </li>
              ))}
            </ul>
          </article>

          <article className="panel-surface p-5 text-[13.5px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              评级档位、网页观测边界与专项互链
            </h3>
            <ul className="m-0 mb-3 list-disc space-y-1.5 pl-4.5" style={{ color: 'var(--ink-secondary)' }}>
              {BOOST_SCORE_TIERS.map((tier) => (
                <li key={tier.tier}>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    {tier.min === 0 ? `${tier.max + 1} 分以下` : `${tier.min}–${tier.max} 分`} ·{' '}
                    {tier.label}
                  </strong>
                  ：{tier.summary}
                </li>
              ))}
            </ul>
            <p className="m-0 mb-3 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
              <strong style={{ color: 'var(--ink-primary)' }}>安全与隐私体检边界</strong>
              ：安全体检独立于 5 维流畅度分，绝不给安全打百分制分。浏览器只读核查传输加密、中间代理信号、网址解析归属、实时通讯防泄露与出口风险记录，无法读取 Wi-Fi 加密方式、同名钓鱼热点、局域网设备隔离或本机根证书与监听端口，需配合本机核对或只读自查命令复核。
            </p>
            <p className="m-0 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
              如需深入专项排查，也可配合{' '}
              <Link href="/dns-leak-test" className="font-semibold underline underline-offset-3">
                DNS 泄露检测
              </Link>
              、{' '}
              <Link href="/ipv6-test" className="font-semibold underline underline-offset-3">
                IPv6 检测
              </Link>{' '}
              与{' '}
              <Link href="/ip-outbound-test" className="font-semibold underline underline-offset-3">
                多站出口对比
              </Link>{' '}
              交叉验证。
            </p>
          </article>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">常见问题（FAQ）</h2>
          <FaqAccordion items={NETWORK_BOOST_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
