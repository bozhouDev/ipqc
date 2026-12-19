import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';

const PAGE_TITLE = '更新日志';
const PAGE_DESCRIPTION =
  '记录 IPQC 影响 IP 纯净度分数与判定口径的评分规则、开源数据源和检测能力版本迭代，便于随时回溯复核。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['ipqc更新日志', 'ip纯净度规则迭代', 'ip检测规则历史', 'ip检测校准日志', 'ipqc'],
  alternates: {
    canonical: '/changelog',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/changelog',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/opengraph-image',
        width: 1200,
        height: 630,
        alt: `${PAGE_TITLE} | IPQC`,
      },
    ],
  },
};

const CHANGELOG_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/changelog#breadcrumb',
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
          name: PAGE_TITLE,
          item: 'https://ipqc.cc/changelog',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/changelog#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/changelog',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-19',
      breadcrumb: {
        '@id': 'https://ipqc.cc/changelog#breadcrumb',
      },
      isPartOf: {
        '@id': 'https://ipqc.cc/#website',
      },
      publisher: {
        '@id': 'https://ipqc.cc/#organization',
      },
    },
  ],
};

const RELEASES = [
  {
    id: '2026-12-19-gemini-backbone',
    date: '2026-12-19',
    tag: 'Gemini 环境评分单独计算骨干网属性',
    summary: '骨干转接网络从扣 8 分、最高 84 分调整为扣 6 分，取消机房上限。仅有这一项扣分时，三款 AI 工具均为 94 分。',
    changes: [
      'Gemini 网页与 API 的地区判断、DNS 和 IPv6 等检查保持不变。普通云机房仍按原规则评分。',
    ],
  },
  {
    id: '2026-12-19-backbone-ai',
    date: '2026-12-19',
    tag: 'Claude 与 ChatGPT 环境评分单独计算骨干网属性',
    summary:
      '骨干网属性在两项环境评分中均扣 6 分，取消原先沿用的机房上限。只有这一项扣分时，环境分为 94 分。',
    changes: [
      '骨干网身份本身不足以判断托管或滥用。地区限制、代理、黑名单、分流与泄露仍独立评估。Gemini 评分保持不变。',
      '以上为 IPQC 的评估规则，平台实际采用的权重未知。',
    ],
  },
  {
    id: '2026-12-19-backbone-purity',
    date: '2026-12-19',
    tag: '骨干网纯净度评分调整',
    summary:
      '纯骨干转接、批发传输和互联网交换中心的网络属性扣分从 15 分减至 6 分。没有其他扣分时，纯净度从 85 分升至 94 分。',
    changes: [
      '骨干网承担网络间的流量转接。仅凭这一角色无法判断某个地址存在托管或滥用行为，因此降低网络类型的权重，保留「骨干网」标识。',
      '黑名单、代理标记、地理分歧和 AI 平台风险规则保持不变。对比旧报告时，若只有这一项变化，增加的 9 分来自规则调整。',
    ],
  },
  {
    id: '2026-12-10-purity-egress-bgp-rdap',
    date: '2026-12-10',
    tag: '首页回归通用质检 · 9 家 DNSBL · BGP 邻接与按需 RDAP',
    summary:
      '首页聚焦通用 IP 纯净度与全品类多站分流（零 AI 域名请求），新增第一关 AS 规模与 BGP 观测邻接、9 家实时分类 DNSBL 明细、第四关 PTR 模板一致性采样及浏览器按需直连五大注册局 RDAP。',
    changes: [
      '首页（/）彻底回归通用 IP 纯净度与全品类多站分流检测：初始扫描、指定 IP、返回自检与重测均不再发出 AI 平台域名的客户端请求；分流探测采用 22 个跨社交、电商、自由职业、金融、办公与开发云品类的 /cdn-cgi/trace 节点及 11 个大平台静态资源可达节点（6 路限流并发，单站流式刷新），导出与分享同步使用通用纯净度口径；/claude、/chatgpt、/gemini 专页保留完整对应环境排查与规范入口。',
      '黑名单体系扩展为 9 家商用合规实时 DNSBL（新增 DroneBL、0spam、dan.me.uk Tor Exit、JustSpam），按「邮件策略 / 攻击扫描 / 代理滥用 / Tor 出口」四类呈现适用、成功、列入与失败统计，并逐项解释 DroneBL 等细分返回码语义。',
      '「所属网络」区块新增 AS 宣告 IPv4 规模（千分位）、RIR 登记分配日期、Tier-1 标记以及基于 Oregon RouteViews 与 RIPE NCC RIS 公开路由快照的一跳/两跳 BGP 观测邻接路径数（明确标注观测口径，不臆测商业上游或流量份额），并在 /methodology 与页脚补充官方数据源署名。',
      'PTR 反向解析新增模式模板识别与关键属性词标签，对隐藏 IP 模式同步实施模板前段严格脱敏；同 /24 邻段上线默认折叠的按需 PTR 模板一致性采样（仅返回聚合计数，绝不露出邻居主机名），并上线默认折叠的浏览器端按需直连五大 RIR RDAP 查询（支持 LACNIC 307 跳转 Registro.br，无本地存储、不缓存、不进埋点、不进导出）。',
    ],
  },
  {
    id: '2026-12-09-evidence-gate',
    date: '2026-12-09',
    tag: '家宽实证分级与反向解析校验',
    summary:
      '缺少家庭接入实证的运营商网段启用「运营商网络 · 未确认家宽」（-4 分），接入 Cloudflare DoH PTR 正向回验与运营商域名归属表，并将判定依据与流程图升级为页面直显 HTML。',
    changes: [
      '新增「运营商网络 · 未确认家宽」分类（纯净度 -4 分，干净时 96 分；AI 平台风控按中性 0 扣分），仅当命中已核实家宽白名单、ipverse 标注 access_provider 或通过正向 A/AAAA 回验的运营商住宅 PTR 域名时才标记为「住宅家宽」。',
      '新增独立 Cloudflare DoH PTR 反向解析与正向 A/AAAA 回验（按完整单 IP 键缓存，不复用 /64 风险缓存），配合经核实的运营商域名归属后缀表，拦截基础设施/路由前缀与孤立片段词，且骨干转接 ASN 永不升级为家宽。',
      '将网络类型判定依据与 PTR 状态直接呈现在结果事实表、CLI 文本及 Markdown 导出卡片中（默认隐私打码开启时同步脱敏 PTR 宿主前缀，防止反向还原 IP）。',
      '全站静态页与导出结果不再对外展示内部规则版本号（更新均按日期记录），本地历史对比跨规则迭代时统一提示「评分规则已更新」；首页与 /claude 流程图升级为响应式服务端 HTML 组件。',
    ],
  },
  {
    id: '2026-12-09-backbone-dnsbl',
    date: '2026-12-09',
    tag: '骨干识别与误报校准',
    summary:
      '独立识别纯骨干转接/批发 ASN 为「骨干网」，收窄住宅关键字误匹配与 DNSBL 单命中豁免范围，并完善本地历史跨规则对比提示。',
    changes: [
      '新增逐个核实的纯骨干/批发/IXP ASN 名单（AS2914 NTT America、AS3356 Level 3、AS174 Cogent、AS6461 Zayo、AS3257 GTT、AS1299 Arelion 等），归类为「骨干网」（扣 15 分，替代商业宽带扣分），不再因 ipverse 标注 cat=isp 或机构名关键字误判为住宅家宽，同时保留 AS701/AS3320/AS7018/AS2856 等混合家宽运营商的住宅白名单。',
      '调整分类优先级为「具体 IP/云段/Relay/VPN/已知移动或机房 ASN > 骨干名单 > 住宅白名单 > ipverse 类别 > 机构关键字」，并从住宅关键字中移除泛化词 NTT、BROADBAND、CABLE、FIBER、TELECOM，消除对商业专线与托管机房的误判。',
      '实时 DNSBL 单命中豁免严格限定为接入网段（住宅家宽、移动蜂窝、未确认家宽）且命中邮件策略类名单（Barracuda / SpamCop / UCEPROTECT L1 / S5H）；攻击/扫描类名单（如 Blocklist.de）与骨干网/机房均不豁免。',
      '同段邻居文案去除「/254」伪精度分母，统一改为「同 /24 有 X 个地址被标记」；CLI Markdown 复制命令保留指定查询的 ?ip= 参数，并修复完整报告请求失败时的前端竞态。',
    ],
  },
  {
    id: '2026-12-09-rules-calibration',
    date: '2026-12-09',
    tag: '规则与口径校准',
    summary: '减少误报与过度告警，让纯净度分值、多库归属与平台网络层结论严格对齐实测证据。',
    changes: [
      '公开评分表与评分代码改为同一份规则配置，/methodology 上的每项扣分与硬上限均可逐条对照复算。',
      '归一化多库城市名称（剥离括号内区县后缀，如 Los Angeles (Downtown Los Angeles)），消除同城不同写法引发的「各库有分歧」误报。',
      '降低普通中文语言与跨时区偏好对 AI 平台标签的影响，不再将日常使用中文浏览器的用户打成严重告警。',
      '自检遇到多出口分流时，单独核验平台回显出口的信誉，不再把访问本站出口的风险直接归因到另一条线路。',
      '默认分享的 PNG 质检图与 Markdown 评测卡统一隐藏主 IP、IPv6 及额外公网地址，验收 VPS 时可按需主动公开目标 IP。',
      '开放 /corrections 纠错表单，发现类型或归属地误判可直接提交复核。',
    ],
  },
  {
    id: '2026-12-09-initial-launch',
    date: '2026-12-09',
    tag: '初始上线',
    summary: 'IPQC 中文 IP 纯净度检测站上线，免验证、公开扣分账单。',
    changes: [
      '接入 DB-IP Lite、origin-asn、ipverse、五大 RIR delegated、stamparm/ipsum、bitwire、Spamhaus DROP、SecOps Tor、Joe12387 VPN 与 Apple Private Relay 离线索引，配合实时 DNSBL 与多库地理交叉核验。',
      '对住宅/移动宽带单家邮件类 DNSBL（如 Barracuda）与 Apple Private Relay 实施误报豁免，同时对高命中黑名单与重度污染网段设置硬上限。',
      '支持首页自检与任意 IPv4/IPv6 查询、Claude / ChatGPT / Gemini 专检、网页与终端出口对比及本地历史分差对比。',
    ],
  },
];

export default function ChangelogPage() {
  return (
    <PageShell>
      <JsonLd data={CHANGELOG_JSON_LD} />
      <div className="mx-auto max-w-[780px] py-6">
        <nav aria-label="面包屑" className="mb-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
            <li>
              <Link
                href="/"
                className="transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-3"
                style={{ color: 'var(--ink-secondary)' }}
              >
                首页
              </Link>
            </li>
            <li aria-hidden="true">&gt;</li>
            <li className="font-medium" style={{ color: 'var(--ink-primary)' }} aria-current="page">
              {PAGE_TITLE}
            </li>
          </ol>
        </nav>

        <div className="mb-6">
          <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
            更新日志
          </h1>
          <p className="m-0 mt-2 text-[13.5px] leading-[1.7]" style={{ color: 'var(--ink-secondary)' }}>
            这里重点记录会影响分数、分类和判定口径的规则与数据更新，方便核对同一 IP 在不同日期分数变化的原因。
          </p>
        </div>

        <div className="space-y-4">
          {RELEASES.map((rel) => (
            <article key={rel.id} className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <h2 className="m-0 flex items-center gap-2.5 text-[14px] font-bold">
                  <time
                    className="font-mono-qc text-[14px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {rel.date}
                  </time>{' '}
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                    style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                  >
                    {rel.tag}
                  </span>
                </h2>
              </div>
              <div className="p-5">
                <p
                  className="m-0 mb-3 text-[13.5px] font-medium leading-[1.68]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {rel.summary}
                </p>
                <ul
                  className="m-0 list-disc space-y-1.5 pl-5 text-[13px] leading-[1.7]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {rel.changes.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>

        <div className="mt-6 flex flex-wrap gap-4 text-[12.5px]">
          <Link href="/methodology" className="font-semibold underline underline-offset-4">
            查看现行评分方法 →
          </Link>
          <Link href="/corrections" className="font-semibold underline underline-offset-4">
            提交或查看纠错记录 →
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
