import type { Metadata } from 'next';
import Link from 'next/link';
import {
  GuideArticleShell,
  type GuideStarToolCard,
} from '@/components/guides/GuideArticleShell';
import type { FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_URL = 'https://ipqc.cc/guides/google-unusual-traffic-check';
// 注意：根 layout 的 title.template 会自动追加「 | IPQC」；标题、H1、描述严格不含「检测」二字
const PAGE_TITLE =
  '遇到 Google 提示「计算机网络存在异常流量」怎么排查 - 官方原因与普通用户自查步骤';
const PAGE_H1 = '遇到 Google 提示「计算机网络存在异常流量」怎么排查';
const PAGE_DESCRIPTION =
  '依据 Google 搜索官方帮助拆解计算机网络异常流量提示的 5 类原因、普通用户合规自查步骤，并明确区分 Google 搜索人机校验与 Gemini「不支持你所在的地区」提示。';
const PUBLISHED_AT = '2026-12-15';

const GOOGLE_HELP_ZH_URL = 'https://support.google.com/websearch/answer/86640?hl=zh-Hans';
const GOOGLE_HELP_EN_URL = 'https://support.google.com/websearch/answer/86640?hl=en';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    'Google 异常流量排查',
    '计算机网络存在异常流量',
    'Google 搜索人机验证',
    'reCAPTCHA 加载异常',
    'Google 异常流量与地区限制区别',
    'ipqc',
  ],
  alternates: { canonical: '/guides/google-unusual-traffic-check' },
  openGraph: {
    type: 'article',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: PAGE_URL,
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    publishedTime: PUBLISHED_AT,
    modifiedTime: PUBLISHED_AT,
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: PAGE_H1 }],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: ['/opengraph-image'],
  },
};

interface ComparisonRow {
  dimension: string;
  unusualTraffic: string;
  regionUnsupported: string;
}

const COMPARISON_ROWS: readonly ComparisonRow[] = [
  {
    dimension: '常见提示原文',
    unusualTraffic:
      '「我们的系统检测到您的计算机网络中存在异常流量」「从您的计算机网络检测到异常流量」（Unusual traffic from your computer network）',
    regionUnsupported: '「不支持你所在的地区」等 Gemini 产品地区可用性提示',
  },
  {
    dimension: '性质与触发机制',
    unusualTraffic: 'Google 搜索针对自动请求或共享出口触发的安全校验',
    regionUnsupported: '产品级服务区域准入政策，按支持地区名单与账号归属判定',
  },
  {
    dimension: '常见关联因素',
    unusualTraffic:
      '自动化程序/采集器、恶意软件、共享网络、VPN 或 IPv6 隧道、ISP 共享出口',
    regionUnsupported:
      '出口不在支持名单、双栈 IPv6 跨区、跨区广播滞后及账号关联地区',
  },
  {
    dimension: '能否页内验证放行',
    unusualTraffic: '出现 reCAPTCHA 时，按正常流程完成验证通常可继续搜索',
    regionUnsupported: '属于区域可用性政策，页面不会提供人机验证放行',
  },
  {
    dimension: '首要排查入口',
    unusualTraffic:
      '对照 Google 官方帮助（answer/86640）自查，可辅以黑名单与链路观察',
    regionUnsupported:
      '核对官方支持地区名单与账号归属，Gemini 场景可查看 /gemini',
  },
];

interface OfficialCauseCard {
  index: string;
  title: string;
  detail: string;
}

const OFFICIAL_CAUSES: readonly OfficialCauseCard[] = [
  {
    index: '01',
    title: '自动化请求',
    detail:
      '通过机器人、计算机程序、自动化服务、搜索采集器，或自动查询网页排名的软件向 Google 发送自动搜索请求。',
  },
  {
    index: '02',
    title: '设备或局域网内的恶意软件',
    detail:
      '当前设备或同一局域网下的其他主机感染恶意软件，在后台静默向 Google 发送自动化查询。',
  },
  {
    index: '03',
    title: '共享网络中的其他用户',
    detail:
      '在学校、公司或公共 Wi-Fi 等共享网络下，同一公网出口的其他用户向 Google 发送了自动搜索请求。',
  },
  {
    index: '04',
    title: '使用 VPN 或 IPv6 隧道服务',
    detail:
      '同一服务的其他用户发送自动请求，或某些 VPN、IPv6 隧道的工作方式使 Google 无法区分滥用与非滥用流量。',
  },
  {
    index: '05',
    title: '互联网服务提供商（ISP）共享出口',
    detail:
      '宽带或移动运营商将多个用户分配至同一共享公网出口，同出口下其他用户发出自动请求波及普通用户。',
  },
];

interface CheckStep {
  id: string;
  step: string;
  title: string;
  action: string;
  note: string;
}

const SELF_CHECK_STEPS: readonly CheckStep[] = [
  {
    id: 'step-recaptcha',
    step: '步骤 1',
    title: '按正常流程完成 reCAPTCHA 人机验证',
    action: '页面出现 reCAPTCHA 验证框时，按提示正常完成验证即可恢复常规搜索。',
    note: '若未显示验证框或加载异常，请确认浏览器受 reCAPTCHA 支持且已启用 JavaScript，并留意脚本拦截设置。',
  },
  {
    id: 'step-extensions-malware',
    step: '步骤 2',
    title: '排查浏览器扩展并清除本机恶意软件',
    action: '停用可能发起后台自动请求的扩展、脚本或排名查询插件，并用系统安全工具全面扫描清理恶意软件。',
    note: '若同路由器下连有多台设备，建议一并排查其他主机是否存在异常后台程序。',
  },
  {
    id: 'step-shared-network',
    step: '步骤 3',
    title: '公司、学校或公共 Wi-Fi 联系网络管理员',
    action: '在机构内网或公共 Wi-Fi 下持续出现时，联系 IT 人员或网络管理员定位同网异常来源。',
    note: '记录出现提示的时间与接入点，便于管理员在出口侧定位异常主机。',
  },
  {
    id: 'step-vpn-tunnel',
    step: '步骤 4',
    title: '排查或暂时停用 VPN / IPv6 隧道',
    action: '若启用了 VPN 或 IPv6 隧道，可按官方建议尝试暂时停用或切换回常规网络观察。',
    note: '每次只变更一项网络条件，便于确认提示是否源自该通道。',
  },
  {
    id: 'step-isp',
    step: '步骤 5',
    title: '家庭宽带持续出现时核查共享出口环境',
    action: '排除本机恶意软件、扩展与隧道后若仍长期触发，可核查同网络是否处于共享出口（CGNAT）或重新拨号获取新地址后观察。',
    note: '记录出现提示的时间与当前出口类型，有助于判断是本机因素还是同出口波动所致。',
  },
];

const GUIDE_FAQS: FaqEntry[] = [
  {
    q: '正常人工搜索为什么也会看到「我们的系统检测到您的计算机网络中存在异常流量」？',
    a: '除本机扩展或恶意软件外，学校/公司/公共 Wi-Fi、VPN 或 IPv6 隧道、以及宽带运营商共享出口下其他用户发送自动搜索请求，都会让同出口的普通用户看到该提示。',
  },
  {
    q: '页面没有显示 reCAPTCHA 验证框或加载失败怎么办？',
    a: '依据 Google 官方说明，先确认当前浏览器受 reCAPTCHA 支持且已启用 JavaScript，并排查是否被隐私或脚本拦截设置阻挡；若仍无法恢复，继续按扩展、隧道与网络管理员顺序排查。',
  },
  {
    q: 'Google 搜索「异常流量」和 Gemini「不支持你所在的地区」是一回事吗？',
    a: '不是。前者是 Google 搜索的反自动化与共享出口安全校验，出现 reCAPTCHA 时通常可验证通过；后者是产品地区可用性政策限制，与支持地区名单及账号归属有关，两者排查路径不同。',
  },
  {
    q: 'IP 黑名单查询和网络体检都正常，就一定不会再出现异常流量提示吗？',
    a: '不一定。只读工具仅反映公开清单与本机可读网络信号，仅供参考、不代表 Google 内部判定。即便未命中公开反垃圾清单，同共享出口短时出现大量自动请求仍可能触发校验。',
  },
  {
    q: '本指南与 Google 官方说明不一致时以哪一方为准？',
    a: '一律以 Google 搜索帮助官方原文（support.google.com/websearch/answer/86640）最新内容为准。本站坚持公开评分算法、免人机验证、不做商业调分，不编造未证实的内部权重。',
  },
];

const STAR_TOOLS: readonly GuideStarToolCard[] = [
  {
    badge: '出口清单自查',
    title: '核对公网 IP 公开黑名单',
    description: '只读核对当前出口在公开实时 DNSBL 与离线反垃圾清单中的记录（仅供参考）。',
    primaryLink: { href: '/ip-blacklist-check', label: 'IP 黑名单查询' },
  },
  {
    badge: '本地链路自查',
    title: '检查本地网络与双栈状态',
    description: '核对查网址耗时、连接稳定性、双栈连通状态与网页可见安全信号。',
    primaryLink: { href: '/network-boost', label: '网络体检与提速' },
  },
  {
    badge: 'Gemini 场景专查',
    title: '区分并核对 Gemini 地区',
    description: '仅涉及 Gemini 地区不支持提示时使用，核对网页 App 与 API 双轨地区及双栈状态。',
    primaryLink: { href: '/gemini', label: 'Gemini 网络环境页' },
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
        { '@type': 'ListItem', position: 2, name: 'Google 异常流量提示排查指南', item: PAGE_URL },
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
        'Google Search unusual traffic',
        'reCAPTCHA verification',
        'Shared network troubleshooting',
        'ISP shared egress',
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

export default function GoogleUnusualTrafficGuidePage() {
  return (
    <GuideArticleShell
      breadcrumbLabel="Google 异常流量提示排查指南"
      kicker="OFFICIAL GUIDE"
      title={PAGE_H1}
      publishedAt={PUBLISHED_AT}
      readingTimeLabel="约 4 分钟阅读"
      dataBasisLabel="依据 Google 搜索官方帮助（answer/86640）"
      protectKey="ipqc-guide-google-unusual-traffic"
      jsonLd={GUIDE_JSON_LD}
      leadLabel="核心排查结论"
      leadSummary={
        <p className="m-0">
          搜索时遇到
          <strong style={{ color: 'var(--ink-primary)' }}>
            「我们的系统检测到您的计算机网络中存在异常流量」
          </strong>
          （或「从您的计算机网络检测到异常流量」，英文{' '}
          <code className="font-mono-qc">Unusual traffic from your computer network</code>
          ），属于 Google 搜索针对自动请求或共享出口触发的安全校验，
          <strong style={{ color: 'var(--ink-primary)' }}>
            不同于 Gemini 等产品的「不支持你所在的地区」限制
          </strong>
          。按官方建议先正常完成 reCAPTCHA 验证，再依次排查扩展与恶意软件、共享网络、VPN/IPv6
          隧道或宽带运营商（ISP）。
        </p>
      }
      faqTitle="Google 异常流量提示常见问题（FAQ）"
      faqs={GUIDE_FAQS}
      starSectionTitle="辅助只读自查入口（仅供参考，不代表 Google 内部判定）"
      starTools={STAR_TOOLS}
    >
      <div className="qc-scope space-y-7">
        {/* 一、先把两类提示分清 */}
        <section id="distinction" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            一、分清两类提示：Google 搜索「异常流量」vs Gemini「不支持你所在的地区」
          </h2>
          <p
            className="m-0 mb-3.5 text-[14px] leading-[1.78]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            本文针对 Google 搜索官方提示「我们的系统检测到您的计算机网络发出了不寻常的流量」（常表述为「我们的系统检测到您的计算机网络中存在异常流量」），属于自动请求与共享网络层面的安全校验，
            <strong style={{ color: 'var(--ink-primary)' }}>
              不同于 Gemini 等产品的地区可用性限制
            </strong>
            。排查前请先对照下表区分，避免方向走偏：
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
                  <th className="qc-gd-th">Google 搜索「异常流量」提示</th>
                  <th className="qc-gd-th">Gemini 等产品「不支持你所在的地区」</th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.dimension}>
                    <td
                      className="qc-gd-td font-semibold"
                      style={{ color: 'var(--ink-primary)', whiteSpace: 'nowrap' }}
                    >
                      {row.dimension}
                    </td>
                    <td className="qc-gd-td">{row.unusualTraffic}</td>
                    <td className="qc-gd-td">{row.regionUnsupported}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 二、Google 官方列举的 5 类原因 */}
        <section id="official-causes" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            二、Google 官方列举的 5 类原因
          </h2>
          <p
            className="m-0 mb-3.5 text-[14px] leading-[1.78]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            以下 5 类原因严格依据{' '}
            <a
              href={GOOGLE_HELP_ZH_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline underline-offset-3"
              style={{ color: 'var(--tone-tier5)' }}
            >
              Google 搜索帮助官方原文（answer/86640）
            </a>
            整理，不做未证实的归因或内部权重推测：
          </p>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {OFFICIAL_CAUSES.map((cause) => (
              <article
                key={cause.index}
                className="panel-surface p-4.5 text-[13.5px] leading-[1.75]"
              >
                <div className="mb-1.5 flex items-center gap-2">
                  <span
                    className="font-mono-qc rounded-md px-2 py-0.5 text-[11px] font-bold"
                    style={{
                      background: 'var(--tone-tier5-bg)',
                      color: 'var(--tone-tier5)',
                    }}
                  >
                    原因 {cause.index}
                  </span>
                  <h3
                    className="font-serif-qc m-0 text-[15px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {cause.title}
                  </h3>
                </div>
                <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                  {cause.detail}
                </p>
              </article>
            ))}
          </div>
        </section>

        {/* 三、普通用户合规排查步骤 */}
        <section id="self-check-steps" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            三、普通用户合规排查步骤（对照官方建议）
          </h2>
          <p
            className="m-0 mb-3.5 text-[14px] leading-[1.78]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            建议从最直接的页内验证与本机排查开始，按以下步骤由近及远逐项核实：
          </p>

          <div className="space-y-3.5">
            {SELF_CHECK_STEPS.map((item) => (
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
                    建议动作
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {item.action}
                  </dd>
                  <dt className="font-semibold" style={{ color: 'var(--ink-muted)' }}>
                    核对要点
                  </dt>
                  <dd className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                    {item.note}
                  </dd>
                </dl>
              </div>
            ))}

            {/* 步骤 6：辅助只读自查 */}
            <div id="step-readonly-check" className="qc-sym">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span
                  className="font-mono-qc rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    background: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  步骤 6
                </span>
                <h3
                  className="font-serif-qc m-0 text-[15.5px] font-bold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  辅助只读自查：查看公网出口与双栈状态（仅供参考）
                </h3>
              </div>
              <p
                className="m-0 mt-2 text-[13px] leading-[1.78]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                如需确认当前公网出口是否与其他设备共用异常记录、是否命中公开反垃圾清单或本地双栈状态，可按需使用以下只读页面：
              </p>
              <ul
                className="m-0 mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-[1.75]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <li>
                  <Link
                    href="/ip-blacklist-check"
                    className="font-semibold underline underline-offset-3"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    IP 黑名单查询
                  </Link>
                  ：只读核对公网 IP 是否命中公开实时 DNSBL 与离线反垃圾清单。
                </li>
                <li>
                  <Link
                    href="/network-boost"
                    className="font-semibold underline underline-offset-3"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    网络体检与提速
                  </Link>
                  ：核对本地查网址耗时、连接稳定、双栈连通状态与网页可见安全信号。
                </li>
                <li>
                  <Link
                    href="/gemini"
                    className="font-semibold underline underline-offset-3"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    Gemini 网络环境页
                  </Link>
                  ：仅涉及 Gemini 地区不支持场景时使用，核对双轨地区与双栈状态。
                </li>
              </ul>
              <div className="qc-sym-rev">
                边界提醒：以上只读自查结果仅反映公开网络层客观信息，仅供参考、不代表 Google
                内部判定，也不保证不再出现异常流量提示。
              </div>
            </div>
          </div>
        </section>

        {/* 四、官方支持入口与中立边界 */}
        <section id="official-support" className="qc-jump">
          <h2 className="font-serif-qc m-0 mb-2 text-[19px] font-bold sm:text-[21px]">
            四、官方支持原文与本站中立边界
          </h2>
          <div
            className="rounded-2xl border p-5 text-[13.5px] leading-[1.8]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <ul className="m-0 mb-4 list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>Google 搜索帮助（简体中文）</strong>
                ：{' '}
                <a
                  href={GOOGLE_HELP_ZH_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono-qc text-[12.5px] underline underline-offset-3 break-all"
                  style={{ color: 'var(--tone-tier5)' }}
                >
                  {GOOGLE_HELP_ZH_URL}
                </a>
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>Google Search Help（English）</strong>
                ：{' '}
                <a
                  href={GOOGLE_HELP_EN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono-qc text-[12.5px] underline underline-offset-3 break-all"
                  style={{ color: 'var(--tone-tier5)' }}
                >
                  {GOOGLE_HELP_EN_URL}
                </a>
              </li>
            </ul>

            <div
              className="rounded-xl border p-4 text-[12.5px] leading-[1.75]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-secondary)',
              }}
            >
              <strong style={{ color: 'var(--ink-primary)' }}>客观与合规边界：</strong>
              IPQC 坚持公开评分算法、免人机验证、不做商业调分。本文仅依据 Google
              官方公开说明整理排查步骤，不编造内部阈值或未证实归因，不提供任何自动化验证处理或第三方网络服务推荐，也不收集个人身份或证件信息。
            </div>
          </div>
        </section>
      </div>
    </GuideArticleShell>
  );
}
