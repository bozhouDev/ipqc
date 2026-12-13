import type { Metadata } from 'next';
import Link from 'next/link';
import { InspectionWorkbench } from '@/components/inspector/InspectionWorkbench';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { ScoringPipelineDiagram } from '@/components/seo/ScoringPipelineDiagram';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import { extractIpFromUserInput, getTierMeta, isValidIpInput } from '@/components/ui/theme-tokens';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';

interface HomePageProps {
  searchParams: Promise<{ ip?: string | string[] }>;
}

/**
 * 仅接受严格通过校验的规范化纯 IP 写入页面元数据，防止节点链接或凭据泄漏到 HTML。
 */
function extractStrictMetadataIp(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || !isValidIpInput(trimmed)) return null;
  return extractIpFromUserInput(trimmed)?.ip ?? null;
}

function extractLookupIp(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  return extractIpFromUserInput(value)?.ip ?? null;
}

export async function generateMetadata({
  searchParams,
}: HomePageProps): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const hasIpParam = Boolean(rawIp && rawIp.trim().length > 0);

  if (hasIpParam) {
    const cleanIp = extractStrictMetadataIp(rawIp);
    if (cleanIp) {
      return {
        title: `IP 纯净度查询 ${cleanIp}`,
        description: `查看 ${cleanIp} 的 IP 纯净度分值、家宽/机房类型、原生/广播研判、同 /24 邻居污染与公开风险信号来源。`,
        robots: {
          index: false,
          follow: true,
        },
        alternates: {
          canonical: '/',
        },
      };
    }

    return {
      title: 'IP 纯净度查询 | IPQC',
      description:
        '查询任意公网 IPv4 或 IPv6 地址的纯净度分值、家宽/机房类型、原生/广播研判、同 /24 邻居污染与公开风险信号来源。',
      robots: {
        index: false,
        follow: true,
      },
      alternates: {
        canonical: '/',
      },
    };
  }

  return {
    title: {
      absolute: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
    },
    description:
      '打开即测的 IP 纯净度检测与查询工具：全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽或机房、原生或广播、WebRTC/DNS 泄露与多站分流风险。',
    keywords: [
      'ip纯净度',
      'ip纯净度检测',
      'ip纯净度查询',
      'ip纯净度测试',
      'ip检测',
      '原生ip检测',
      '家宽机房检测',
      'ip风险检测',
      'ipqc',
    ],
    alternates: {
      canonical: '/',
      languages: {
        'zh-CN': '/',
        en: '/en',
        'x-default': '/',
      },
    },
    openGraph: {
      type: 'website',
      locale: 'zh_CN',
      siteName: 'IPQC',
      url: 'https://ipqc.cc/',
      title: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
      description:
        '打开即测的 IP 纯净度检测与查询工具：全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽/机房、原生/广播与传输泄露风险。',
    },
    twitter: {
      card: 'summary_large_image',
      title: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
      description:
        '全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽/机房、原生/广播与网络泄露风险。',
    },
  };
}

const HOME_FAQS: FaqEntry[] = [
  {
    q: 'IP 纯净度怎么查？单看一个黑名单准不准？',
    a: '打开 ipqc.cc 首页即可自动完成当前出口的 IP纯净度查询，也可在上方搜索框输入任意 IPv4/IPv6 地址发起指定 IP检测。单靠一家黑名单或只看是否机房极易误判：有些新开云主机自身无滥用，同 /24 网段却聚集了大量扫描节点；也有动态住宅段被个别邮件反垃圾列表误伤。IPQC 结合 stamparm/ipsum、bitwire、Spamhaus DROP 与同网段邻居污染计算，并设立豁免规则，所有扣分均可逐笔核对来源。',
  },
  {
    q: '高分且多站分流一致，就代表在所有服务里都不会触发风控吗？',
    a: '不代表。IP 纯净度与多站分流结果仅反映当前网络出口在公开黑名单、网段邻接与多站点通道层面的客观信号；账号历史记录、身份核验、支付风控与业务行为特征均不在网络检测范围内，任何 IP 检测工具都不可能提供绝对无风控承诺。',
  },
  {
    q: '为什么 IP 纯净度高达 85 分，还是容易触发人机验证？',
    a: '因为我们将「IP 自身历史是否清白」与「网络类型是否为机房 ASN」分开评估。一台没有滥用记录的云服务器 IP 纯净度可以拿到 80 至 86 分（纯净 · 低风险），但它本质仍是数据中心机房出口，相比已确认家庭接入的住宅宽带更容易被外部网站要求完成人机验证，因此页面会同时清晰标出数据中心属性。',
  },
  {
    q: '为什么同一个 IP 在不同检测网站分数不一样？',
    a: '各站口径不同：Scamalytics 的欺诈分越低越好，主要看历史欺诈反馈；IPQC 则把机房属性、黑名单、代理标注逐项扣分。例如同一个搬瓦工洛杉矶出口，Scamalytics 欺诈分为 0，IPQC 为 72（机房属性单独扣分，但没进黑名单）。建议多站交叉查看。分档和 7 类 IP 实测见 /guides/ip-purity-score-levels。',
    sources: [
      {
        label: 'IP 纯净度多少分算干净？分档说明与 7 类 IP 实测',
        url: 'https://ipqc.cc/guides/ip-purity-score-levels',
      },
    ],
  },
  {
    q: 'IPQC 的分数准不准，怎么验证？',
    a: '你可以自己核对：评分规则全部公开，结果页每一分扣在哪、依据哪份数据都有出处；误判可在公开纠错记录（/corrections）里查看和提交；分档含义与 7 类 IP 的实测扣分账单见 /guides/ip-purity-score-levels。分数是网络层参考，建议和其他检测站交叉比对。',
    sources: [
      {
        label: '分档说明与 7 类 IP 实测',
        url: 'https://ipqc.cc/guides/ip-purity-score-levels',
      },
      { label: '公开纠错记录', url: 'https://ipqc.cc/corrections' },
      { label: '公开评分方法', url: 'https://ipqc.cc/methodology' },
    ],
  },
  {
    q: '原生 IP 和广播 IP 是怎么判定的？登记国一致就一定是原生吗？',
    a: '我们离线读取全球五大区域互联网注册机构（RIR）每日发布的 delegated 登记文件，比对 IP 段的初始登记国家与 DB-IP 等多地理库定位国家。两者不同时大概率属于跨区广播或租赁段；但登记国与定位国一致并不绝对等于原生住宅 IP，跨国云厂商或托管商同样可能在目标国本地注册并广播机房段。',
  },
  {
    q: '浏览器端检测会上传我的指纹或真实国内 IP 吗？',
    a: '不会。WebRTC 探测、系统时区、首选语言、浏览器特征以及本地检测历史均只在你的浏览器本地计算并存于本地存储，绝不回传服务器。服务端仅在查询公网 IP 信誉时按单 IP 或 /24 网段规则做短期缓存。',
  },
  {
    q: '为什么同 /24 邻居污染也会拉低我的 IP 纯净度分数？',
    a: '在威胁情报实战中，扫描器、垃圾邮件主机和共享代理通常成批出现在同一个 /24（256 个 IP）或同一个 ASN 下。如果同一 /24 邻段存在大量被 ipsum 标记的恶意主机，即使单个 IP 暂未被直接点名，许多网站的防火墙也会对整个 /24 段采取连坐降权或拦截，因此公开评分模型会按命中数量对高污染邻段扣分并封顶。',
  },
  {
    q: '为什么有些 IP 不给纯净度分数，而是显示「证据不足」？',
    a: '这是 IPQC 坚持的中立原则：当独立开源信号源返回数量低于最低阈值（例如内网保留地址、刚广播启用的冷门 IPv6 段）时，我们绝不把「没查到风险记录」包装成 100 分满分，而是如实标注「证据不足」并列出已收集到的客观事实。',
  },
  {
    q: '同一个 IP 检测次数多了，分数会变差吗？',
    a: '不会。IPQC 按公开威胁情报库（ipsum、bitwire、Spamhaus DROP）、RIR 登记信息、实时 DNSBL 与 PTR 记录的客观状态打分，服务器不保存用户查询次数或检测历史；同一个 IP 无论检测多少次，只要公开名单本身没有变化，分值都不会因为「被查过」而下降。',
  },
  {
    q: '为什么网络类型会显示「运营商网络 · 未确认家宽」？',
    a: '当目标 IP 所属的 ASN 登记为运营商（ISP），但暂时缺少可确认家庭宽带接入的实证（既不在已核实的住宅白名单内，ipverse 角色也未标注 access_provider，且未查到经过正向 A/AAAA 回验的运营商住宅 PTR 域名）时，IPQC 会保守标记为「运营商网络 · 未确认家宽」（纯净度扣 4 分，并保留单家邮件策略类 DNSBL 豁免）而不贸然猜成家宽。这只说明缺少家庭接入证据，并不代表该 IP 存在滥用或违规记录。',
  },
];

const HOME_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/#app',
      name: 'IPQC IP 纯净度检测工具',
      description:
        '打开即测的 IP 纯净度检测与查询工具：全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽或机房、原生或广播、WebRTC/DNS 泄露与多站分流风险。',
      url: 'https://ipqc.cc/',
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
        'IP 纯净度 0–100 公开加权评分',
        '家宽/住宅与数据中心机房 ASN 识别',
        '五大 RIR 登记国与地理库交叉比对（原生/广播判定）',
        '同 /24 邻居污染密度与公开黑名单溯源',
        'WebRTC / DNS / IPv6 与时区语言一致性本地检测',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/#faq',
      mainEntity: HOME_FAQS.map((item) => ({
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

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const lookupIp = extractLookupIp(params.ip);

  return (
    <PageShell>
      <JsonLd data={HOME_JSON_LD} />

      <InspectionWorkbench
        heading="IP 纯净度检测"
        subheading="IP 纯净度查询与测试：算法公开 · 免登录 · 一眼查清出口 IP 信誉、家宽机房、原生/广播与多站分流状态"
        initialLookupIp={lookupIp}
        showSearchBar
      />

      {/* ==================== Third Screen: Concise SSR Reading Guide & Collapsed FAQ ==================== */}
      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="IP 纯净度检测指南与常见问题"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[19px]">
            IP 纯净度查询与测试指南：分数怎么看、家宽与原生怎么判
          </h2>
          <Link
            href="/methodology"
            className="text-[12.5px] font-semibold underline underline-offset-4"
            style={{ color: 'var(--ink-secondary)' }}
          >
            查看完整公开评分算法 →
          </Link>
        </div>

        <p
          className="m-0 mt-3 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          进行 <strong style={{ color: 'var(--ink-primary)' }}>IP 纯净度检测</strong>
          （也常被称为 <strong style={{ color: 'var(--ink-primary)' }}>IP纯净度查询</strong> 或{' '}
          <strong style={{ color: 'var(--ink-primary)' }}>IP检测</strong>
          ）的核心目的，是核实当前公网出口在公开威胁情报库、同{' '}
          <code className="font-mono-qc">/24</code> 网段邻居以及网络属性上的客观信誉。IPQC 采用全透明的开源加权评分模型，不设黑盒系数、不做商业调分，在浏览器端与服务端把「IP 本身干不干净」「网络环境有没有泄露」「各站点分流落点」拆开呈现；如需排查特定平台连接特征，可按需前往{' '}
          <Link href="/claude" className="font-semibold underline underline-offset-3">
            Claude IP 检测
          </Link>
          、
          <Link href="/chatgpt" className="font-semibold underline underline-offset-3">
            ChatGPT 检测
          </Link>{' '}
          或{' '}
          <Link href="/gemini" className="font-semibold underline underline-offset-3">
            Gemini 检测
          </Link>{' '}
          专页，或在顶部输入框直接完成指定 IP纯净度测试。
        </p>

        <p
          className="m-0 mt-2.5 text-[13px] leading-[1.75]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          刚买到线路，可以先用{' '}
          <Link href="/residential-ip-check" className="font-semibold underline underline-offset-3">住宅 IP 检测</Link>
          核对家宽承诺，再用{' '}
          <Link href="/native-ip-check" className="font-semibold underline underline-offset-3">原生 IP 检测</Link>
          对照登记地和定位。新服务器可以直接做{' '}
          <Link href="/vps-ip-check" className="font-semibold underline underline-offset-3">VPS IP 验收</Link>
          。如果同一台设备访问不同网站显示的地址不一样，用{' '}
          <Link href="/ip-outbound-test" className="font-semibold underline underline-offset-3">多站出口对比</Link>
          查清哪些站点走了不同线路。
        </p>
        <p className="m-0 mt-2.5 text-[13px] leading-[1.75]" style={{ color: 'var(--ink-secondary)' }}>
          判定「是不是真家宽」时，IPQC 不会因为机构名里带着电信或运营商字样就直接标成住宅宽带。像{' '}
          <code className="font-mono-qc">AS2914</code>（NTT America）、
          <code className="font-mono-qc">AS3356</code>（Level 3）与{' '}
          <code className="font-mono-qc">AS174</code>（Cogent）这类纯骨干转接或批发传输网络，虽然在部分自治系统名录里归属运营商类别，但实际只承载骨干互联与政企传输、并不面向普通家庭提供宽带拨号，因此会被明确判为「骨干网」。具体网络类型会按优先级综合以下信号确定：先核对已知云段、VPN 与 Tor 名单，再核对人工核实的纯骨干 ASN 名单、已确认家宽运营商白名单、<code className="font-mono-qc">ipverse</code> 的{' '}
          <code className="font-mono-qc">access_provider</code> 角色，以及经正向 A/AAAA 回验并符合运营商域名归属的 PTR 反向解析记录；缺少家庭接入实证的运营商段会保守标为「运营商网络 · 未确认家宽」。完整样本分析见{' '}
          <Link
            href="/guides/fake-residential-backbone-ip"
            className="font-semibold underline underline-offset-3"
          >
            假家宽与骨干网 IP 实证
          </Link>
          。
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Card 1: Six-tier purity & risk legend synced directly from SCORING_TIERS */}
          <article className="panel-surface p-5">
            <h3 className="font-serif-qc m-0 mb-2 text-[15.5px] font-bold">
              六档 IP 纯净度与风控速查（纯净度 + 风控值 = 100）
            </h3>
            <p
              className="m-0 mb-3 text-[12.5px] leading-[1.68]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              纯净度越高代表公网历史越干净，对应风控值越低。评分从 100 分起算，综合公开黑名单（
              <code className="font-mono-qc">stamparm/ipsum</code>、
              <code className="font-mono-qc">bitwire</code>、
              <code className="font-mono-qc">Spamhaus DROP</code>）、Tor 出口、代理/VPN 特征、同{' '}
              <code className="font-mono-qc">/24</code> 邻居污染与网络类型并叠加强硬上限（Hard
              Cap），且遵守「独立信号源低于 2 条时标记证据不足、不出总分」的中立规则。完整分档口径与{' '}
              7 类 IP 实测账单见{' '}
              <Link
                href="/guides/ip-purity-score-levels"
                className="font-semibold underline underline-offset-3"
              >
                IP 纯净度分档说明
              </Link>
              。想知道具体哪张名单命中、哪张没有回复，可查{' '}
              <Link href="/ip-blacklist-check" className="font-semibold underline underline-offset-3">
                IP 黑名单明细
              </Link>
              ；想用 14 类网络共 68 个固定样本核对离线规则表现，可参阅{' '}
              <Link href="/benchmarks" className="font-semibold underline underline-offset-3">
                IP 评分基准测试
              </Link>
              。
            </p>
            <div className="grid gap-1.5">
              {SCORING_TIERS.map((tier) => {
                const visual = getTierMeta(tier.grade);
                return (
                  <div
                    key={tier.grade}
                    className="flex flex-col gap-1 rounded-lg px-2.5 py-2 text-[12px] sm:grid sm:grid-cols-[118px_118px_1fr] sm:items-center sm:gap-2.5"
                    style={{ background: 'var(--bg-elevated)' }}
                  >
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      <code
                        className="font-mono-qc tabular-nums-qc font-bold"
                        style={{ color: visual.toneVar }}
                      >
                        {tier.range}
                      </code>
                      <span
                        className="font-mono-qc tabular-nums-qc text-[10.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        风控 {tier.riskRange}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 whitespace-nowrap">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: visual.vividVar }}
                      />
                      <strong style={{ color: 'var(--ink-primary)' }}>{tier.label}</strong>
                      {tier.riskLabel !== tier.label ? (
                        <span
                          className="text-[11px]"
                          style={{ color: visual.toneVar }}
                        >
                          · {tier.riskLabel}
                        </span>
                      ) : null}
                    </div>
                    <span style={{ color: 'var(--ink-secondary)' }}>{tier.description}</span>
                  </div>
                );
              })}
            </div>
          </article>

          {/* Card 2: Practical Reading Guide */}
          <article className="panel-surface p-5">
            <h3 className="font-serif-qc m-0 mb-2 text-[15.5px] font-bold">
              为什么干净云机房能拿 85 分，却不是住宅家宽 IP？
            </h3>
            <p
              className="m-0 mb-2.5 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              一台刚开通且没有扫描滥用记录的云厂商 VPS（数据中心 Datacenter）或纯骨干转接网（Backbone Transit）IP，在没有任何黑名单命中时，公开规则仅对其网络属性扣 15 分，因此{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IP 纯净度</strong> 仍可达到{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>85 分（纯净 · 低风险）</strong>
              。这说明该 IP 自身历史信誉良好，但因为它的 ASN
              明确归属数据中心机房或骨干转接网络，而非能确认家庭接入的住宅宽带（并非所有运营商 ISP 段都默认判家宽），在严格识别访客来源的在线服务上依然比已确认住宅宽带更容易触发人机验证。
            </p>
            <p
              className="m-0 mb-2.5 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              做日常 <strong style={{ color: 'var(--ink-primary)' }}>IP 纯净度测试</strong>{' '}
              时建议按三步阅读上方质检报告：先看「打分账单」是否命中高危黑名单或高污染{' '}
              <code className="font-mono-qc">/24</code>{' '}
              邻段；再看「原生 / 广播」与「多库归属地」是否存在跨区登记或地理分歧；最后核对「多站出口对照」，并通过{' '}
              <Link href="/webrtc-leak-test" className="font-semibold underline underline-offset-3">
                WebRTC 泄露检测
              </Link>
              、
              <Link href="/dns-leak-test" className="font-semibold underline underline-offset-3">
                DNS 泄露检测
              </Link>{' '}
              与{' '}
              <Link href="/ipv6-test" className="font-semibold underline underline-offset-3">
                IPv6 检测
              </Link>{' '}
              排查是否漏出本地直连或跨区地址。如在桌面端遇到浏览器与命令行出口不一致，可使用{' '}
              <Link href="/cli" className="font-semibold underline underline-offset-3">
                网页 vs 终端出口对比
              </Link>{' '}
              10 秒核对。若发现某个 IP 分类或定位存在偏差，欢迎随时前往{' '}
              <Link href="/corrections" className="font-semibold underline underline-offset-3">
                误判纠错页
              </Link>{' '}
              提交核查样本，或在{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3">
                公开评分方法
              </Link>{' '}
              对照完整源码常数。
            </p>
          </article>
        </div>

        {/* Diagram */}
        <ScoringPipelineDiagram />

        {/* 9 SSR FAQ Accordions */}
        <div className="mt-6">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            IP 纯净度检测常见问题（FAQ）
          </h2>
          <FaqAccordion items={HOME_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
