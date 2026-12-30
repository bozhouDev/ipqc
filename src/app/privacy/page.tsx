import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { ContactEmail } from '@/components/ui/ContactEmail';

const PAGE_TITLE = '隐私政策';
const PAGE_DESCRIPTION =
  'IPQC 隐私政策说明：绝不出售用户数据，浏览器端本机信号仅本地处理不上传；明示三类服务端数据流、第三方核验边界与最长 72 小时共用缓存过期规则。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: ['ipqc隐私政策', '本地webrtc检测', '浏览器本地计算', 'ip查询缓存政策', 'ipqc'],
  alternates: {
    canonical: '/privacy',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/privacy',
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

const PRIVACY_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/privacy#breadcrumb',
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
          item: 'https://ipqc.cc/privacy',
        },
      ],
    },
    {
      '@type': 'WebPage',
      '@id': 'https://ipqc.cc/privacy#webpage',
      name: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/privacy',
      inLanguage: 'zh-CN',
      dateModified: '2026-12-30',
      breadcrumb: {
        '@id': 'https://ipqc.cc/privacy#breadcrumb',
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

const DATA_FLOW_ROWS: ReadonlyArray<{
  category: string;
  recipient: string;
  purpose: string;
  storage: string;
  retention: string;
}> = [
  {
    category: '1. 访客自查与指定 IP 查询（含公开工具接口）',
    recipient:
      '明确列明的已启用第三方核验服务（如 ipquery、proxycheck、公开 DNSBL、五大 RIR 官方 RDAP、Cloudflare DoH/Radar 等）',
    purpose: '代理 / VPN、黑名单与网段归属核验；仅发送纯公网 IP 或 ASN，绝不附带访客 Cookie、浏览器指纹或个人身份信息',
    storage: '引擎情报缓存、主站报告缓存',
    retention:
      '引擎缓存与主站报告缓存共享同一绝对到期时间：自上游观测时间起最长 72 小时，到期即失效，主站缓存不累加续期；自有名单已可直接下结论时按策略跳过外部代理源',
  },
  {
    category: '2. 用户主动提交的反馈 / 纠错',
    recipient: '不发给第三方',
    purpose: '仅用于站内纠错流程与评分规则复核',
    storage: '站内纠错与反馈存储',
    retention: '仅在主动提交时记录当前会话测得公网 IP、所选分类 / 说明与提交时间，按站内既有规则留存，不关联个人身份',
  },
  {
    category: '3. 自有库采集观测',
    recipient: '不发给第三方',
    purpose: '维护独立公开证据库（VPN 公开主机名解析、许可明确的公开代理回显验证、附带注册局证据的人工复核名单）',
    storage: '自有库独立观测表（与用户查询彻底隔离）',
    retention:
      '不依赖也不记录任何用户查询流量；按观测类型定时过期（公开代理 7 天、动态住宅 14 天、未知类型 14 天、VPN 入口 30 天、静态 ISP/机房 60 天，人工名单超复核期限自动降级）',
  },
];

export default function PrivacyPage() {
  return (
    <PageShell>
      <JsonLd data={PRIVACY_JSON_LD} />
      <div className="mx-auto max-w-[820px] py-6">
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

        <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
          隐私政策
        </h1>
        <p className="font-mono-qc m-0 mt-1.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          生效与更新日期：2026-12-30 · 适用站点：ipqc.cc
        </p>

        <div
          className="mt-5 rounded-[12px] border px-4 py-3 text-[13px] leading-[1.72]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-secondary)',
          }}
        >
          <strong style={{ color: 'var(--ink-primary)' }}>核心数据边界声明：</strong>
          IPQC <strong style={{ color: 'var(--ink-primary)' }}>绝不出售用户数据</strong>，不建立个人追踪画像，也
          <strong style={{ color: 'var(--ink-primary)' }}>不将用户查询记录用于构建自有 IP 库或生成「共享人数」统计</strong>
          。为完成公开 IP 核验，服务端会按需将待查纯公网 IP 地址发送给下文明确列明的第三方核验服务（不附带访客 Cookie、浏览器指纹或个人身份信息）；浏览器端读取的系统时区、字体、语音、货币格式等本机信号全部仅在本地运算，绝不上传服务器。
        </div>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              1. 浏览器端环境检测、本机信号与节点链接脱敏：100% 本地处理，绝不上传
            </h2>
            <p className="m-0">
              你在本站触发的 WebRTC 候选地址探测、系统时区、首选语言、Intl 区域格式、
              <strong style={{ color: 'var(--ink-primary)' }}>
                候选中文字体 Canvas 测宽、浏览器语音列表、货币格式样例（CNY / USD）、国旗 Emoji 字宽比对
              </strong>
              、Canvas 2D 与 OfflineAudioContext 两次渲染一致性比对、WebGPU 适配器基本非敏感信息以及本地历史对比记录，全部仅在你的浏览器本地内存中实时运算处理，绝不上传本站服务器；历史对比记录仅存储在浏览器本地{' '}
              <code className="font-mono-qc">localStorage</code> 中（同时在启用匿名统计的当前标签页内，浏览器可能将最近一次主站自检出口临时存放在标签页级{' '}
              <code className="font-mono-qc">sessionStorage</code> 中，仅用于本地识别出口切换与去重，绝不上传，关闭标签页、开启{' '}
              <code className="font-mono-qc">?aoff=1</code> 或清空历史时即同步清除）。完成有效本机自检后，浏览器默认保存最近 30 次本机记录，包括出口 IP、地区、网络归属与类型、评分和规则版本、IPv6 回显、多站分流、WebRTC 状态和 DNS 服务商摘要。指定 IP 查询、缓存恢复和失败检测不会新增这类记录。你可以在顶部「历史对比」中关闭自动留档或清空记录。关闭后仅停止新增，已存记录会保留。你主动固定的对照单独保留一份，直到替换、取消固定或清空历史。在参与本机对照功能试验时，浏览器也可能在本地 <code className="font-mono-qc">localStorage</code> 中为你自动保存一份对照记录（仅存于当前浏览器本地、含出口 IP 与网络信号摘要、访问前按 30 天惰性过期自动清理，可随时一键清除、转为手动固定或停用自动留档；清空历史也会同步删除）；该本地对照记录与用于产品统计的匿名聚合计数严格区分，绝不将你的历史记录或对照原文上传服务器。当你在搜索框粘贴代理分享链接（如{' '}
              <code className="font-mono-qc">vless://</code>、<code className="font-mono-qc">trojan://</code>、
              <code className="font-mono-qc">vmess://</code>、<code className="font-mono-qc">ss://</code>、
              <code className="font-mono-qc">socks5://</code>、<code className="font-mono-qc">hysteria2://</code>）或带参数的网页 URL 时，浏览器会在本地内存中先剥离并彻底丢弃密码、UUID、查询参数与备注，仅提取纯 IP 或纯公网域名用于后续查询，绝不将节点凭据写入页面标题、历史记录或发往服务端。本站服务器不会收集、上传或关联你的设备指纹档案，也不会在{' '}
              <code className="font-mono-qc">/cli</code> 终端联动中上传终端系统时区。
            </p>
          </section>

          <section className="panel-surface overflow-hidden">
            <div className="p-5 sm:p-6">
              <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
                2. 服务端三类数据流、第三方核验服务与缓存过期规则
              </h2>
              <p className="m-0">
                为如实区分「向第三方核验纯 IP」与「不出售、不建库」的边界，下表按数据类别分别说明服务端数据流向、用途、存储位置与过期时间。凡条款明确禁止公开展示或对外回答单条查询的第三方数据源，本站一律不接入（已彻底停用{' '}
                <code className="font-mono-qc">ipapi.is</code> 的在线请求与缓存读取）。
              </p>
            </div>

            <div className="overflow-x-auto border-y" style={{ borderColor: 'var(--border-default)' }}>
              <table className="w-full border-collapse text-[12.5px] leading-[1.65]">
                <thead>
                  <tr
                    className="border-b text-left text-[11.5px]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">数据类别</th>
                    <th className="px-4 py-2.5 font-semibold">发送对象</th>
                    <th className="px-4 py-2.5 font-semibold">用途</th>
                    <th className="px-4 py-2.5 font-semibold whitespace-nowrap">存储位置</th>
                    <th className="px-4 py-2.5 font-semibold">过期与留存规则</th>
                  </tr>
                </thead>
                <tbody>
                  {DATA_FLOW_ROWS.map((row) => (
                    <tr
                      key={row.category}
                      className="border-t align-top"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-4 py-3 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {row.category}
                      </td>
                      <td className="px-4 py-3">{row.recipient}</td>
                      <td className="px-4 py-3">{row.purpose}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{row.storage}</td>
                      <td className="px-4 py-3">{row.retention}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-5 sm:p-6">
              <ul className="m-0 list-disc space-y-2 pl-5">
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>公网 IP 精确风险缓存与两层共用到期</strong>：服务端按网段（IPv4 <code className="font-mono-qc">/24</code>、IPv6 <code className="font-mono-qc">/48</code>）缓存归属地与 ASN 静态属性，按精确单 IP（IPv4 <code className="font-mono-qc">/32</code>、IPv6 <code className="font-mono-qc">/128</code>）缓存风险核验结果；其中外部情报（如 <code className="font-mono-qc">ipquery</code>、<code className="font-mono-qc">proxycheck</code>）在引擎情报缓存与主站报告缓存之间<strong>共享同一绝对到期时间</strong>（自上游观测时间起最长 72 小时，绝不因主站再次写入而累加续期），也不回写进自有库。按需触发同网段 PTR 模板采样（<code className="font-mono-qc">/api/ip/neighbors</code>）时仅缓存聚合计数，绝不保存或返回邻居主机名。
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>服务端 RDAP 机构级脱敏缓存</strong>：为减少访客浏览器直连超时并准确核验运营商子段转租情况，服务端会向五大 RIR 官方 RDAP（ARIN / RIPE / APNIC / LACNIC / Registro.br / AFRINIC）发起受 SSRF 校验保护的只读请求，仅按子网索引（IPv4 <code className="font-mono-qc">/24</code>、IPv6 <code className="font-mono-qc">/48</code>）与网段对象句柄缓存脱敏后的机构级字段（所属注册局、句柄、网段名称、原始分配类型、记录状态、起止范围、顶层组织实体名称与关键词标签），<strong>绝不保存或展示任何个人实体、联系人姓名、电话、邮箱、物理地址、完整 vCard 或 remarks 原文</strong>。
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>多源 IP 核验与域名解析接口</strong>：为完成核验，服务端按需将待查纯公网 IP 或 ASN 发送给公开 DNSBL（含 Spamhaus ZEN、Blocklist.de、DroneBL 等）及已启用的第三方核验服务（如 <code className="font-mono-qc">ipquery</code>、<code className="font-mono-qc">proxycheck</code>、Cloudflare DoH / Radar、Shodan InternetDB）；上述服务端请求均不附带访客 Cookie、浏览器指纹或个人身份信息。查询域名入口（<code className="font-mono-qc">/api/resolve-target</code>）时仅经 Cloudflare DoH 解析公网 A/AAAA 记录并即刻返回，不连接目标端口、不保存查询记录。
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>网页 vs 终端联动令牌（/cli）</strong>：你主动生成联动命令时，临时令牌与对应两端出口 IP 仅短暂保留 2 分钟，过期后自动失效清理；联动过程不上传终端系统时区或其他本机设备信息。
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>用户主动提交的反馈与纠错</strong>：仅当你主动点击页面反馈按钮或提交纠错样本时，服务端才会记录你当前会话测得的公网 IP、所选分类 / 纠错说明与提交时间；该类数据<strong>绝不发给任何第三方</strong>，仅用于站内纠错流程与评分规则复核，不记录个人身份信息。
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>自有库独立采集观测</strong>：本站自有公开证据库仅来源于独立执行的 VPN 公开主机名 DoH 解析、经许可的公开代理回显验证与附带注册局证据的人工复核名单，<strong>不依赖也不记录任何用户查询流量</strong>，也不对外分发商业源缓存或内部编号。
                </li>
              </ul>
            </div>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              3. Claude 官方服务状态抓取说明（仅服务端拉取，零访客信息转发）
            </h2>
            <p className="m-0">
              在 <code className="font-mono-qc">/claude</code> 专页展示官方服务状态时，数据由<strong>本站服务端</strong>定时向固定官方公开状态地址（
              <code className="font-mono-qc">https://status.claude.com/api/v2/summary.json</code>
              ）发起只读拉取，并在进程内存中缓存与合并并发请求（单个持续运行实例每 60 秒最多向上游发起一次请求，含失败冷却）。你的浏览器仅请求本站自有接口（
              <code className="font-mono-qc">/api/claude-status</code>），<strong>绝不直连 <code className="font-mono-qc">status.claude.com</code></strong>；服务端向上游拉取固定状态页时，<strong>绝不转发访客 IP、Cookie、User-Agent 或任何本机信号</strong>。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              4. 浏览器端第三方只读探测端点说明
            </h2>
            <p className="m-0">
              为了如实测出不同目标站看到的出口 IP 与连通状态，你的浏览器会在不同页面向对应公开第三方只读端点发起探测：首页通用检测向全品类公开站点（社交、跨境电商、自由职业、加密金融、办公教育与开发云服务，例如{' '}
              <code className="font-mono-qc">api64.ipify.org</code>、<code className="font-mono-qc">x.com/cdn-cgi/trace</code>、
              <code className="font-mono-qc">www.shopify.com/cdn-cgi/trace</code>、<code className="font-mono-qc">gitlab.com/cdn-cgi/trace</code> 等）及大平台公开静态资源发起只读请求；当服务端未直接返回网段登记信息且你主动点开「网段登记（注册局）」折叠区块时，浏览器会向对应 RIR 官方 RDAP（
              <code className="font-mono-qc">rdap.arin.net</code>、<code className="font-mono-qc">rdap.db.ripe.net</code>、
              <code className="font-mono-qc">rdap.apnic.net</code>、<code className="font-mono-qc">rdap.lacnic.net</code> /{' '}
              <code className="font-mono-qc">rdap.registro.br</code>、<code className="font-mono-qc">rdap.afrinic.net</code>）发起一次不缓存、不落盘的只读查询；Claude / ChatGPT / Gemini 专页还会按需向各自平台公开接口端点探测；同时包含公共 STUN（Google / Cloudflare 与 Bilibili / 小米 / 芒果 TV 节点）与公共 DNS 解析器回显接口。上述第三方探测请求均直接由你的浏览器发出，不经本站记录个人身份，受对应第三方公开服务自身隐私条款约束（<code className="font-mono-qc">status.claude.com</code> 官方状态不包含在浏览器直连端点内）。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              5. DNS 测试的数据流向
            </h2>
            <p>
              检测时，浏览器会查询 d.ipqc.cc 下的一次性随机名称。IPQC 的权威节点会看到发起查询的递归解析器公网地址，直接递归时可能与用户的出口相同。节点仅在内存中短暂保存，与随机会话关联，读取后删除，未读取的记录约 20 秒过期。本站用离线库补充这些地址的网络归属与地区，不把解析器明细写入查询历史、统计事件或数据库。
            </p>
            <p className="mt-2">
              浏览器同时向 BrowserLeaks、Fastly 等公共回显服务查询，必要时使用 Surfshark 补充。第三方会看到访问其服务的网络请求。结果在浏览器内合并。自检留档只保存 DNS 服务商摘要，不保存解析器原始地址，清空历史会同时移除。
            </p>
          </section>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              6. 不出售数据、匿名访问统计与独立推广说明
            </h2>
            <p className="m-0">
              本站不接入第三方广告联盟，不放置跨站追踪像素，<strong>绝不出售用户数据</strong>，也不将查询记录上传用于跨站画像、构建自有 IP 库或生成「共享人数」。站内如展示明确标注「推广」的内容（含同运营主体关联服务{' '}
              <code className="font-mono-qc">ipsteady</code>
              ），均独立于评分与检测体系，相关场景匹配仅在你的浏览器本地完成；<strong>推广链接本身不携带被测 IP 地址、纯净度分数或完整检测报告</strong>，仅附带通用渠道、版本样式与匿名实验分组参数（如{' '}
              <code className="font-mono-qc">utm_campaign</code> / <code className="font-mono-qc">utm_content</code>
              ）用于同主体页面展示效果统计（当你主动点击跳转后，目标网站仍会按正常网页访问收到你的网络请求）。除第 2 节为完成公网 IP 核验而向列明第三方核验服务发送纯公网 IP / ASN 外，本站不会向第三方披露你的其他数据。本站自建无 Cookie 统计（Umami）仅用于了解页面访问趋势、功能使用率、检测耗时与推广展示效果；在自检与指定 IP 查验的推广展示/点击统计中仅记录低基数场景枚举与检测模式（自检入组额外记录粗粒度地区归属，如中国内地 / 境外 / 未知；指定 IP 查验的地区归属恒记未知，绝不上传被测 IP、城市、分数或完整报告），你可随时通过{' '}
              <code className="font-mono-qc">?aoff=1</code> 关闭站内匿名统计。
            </p>
            <p className="mt-2">
              手机首页实时自检时，我们按时间区间统计首份报告返回后到检测结束或中断的等待时长。对于在前台完成的检测，浏览器会随机抽取一项网络检测，并记录最后结束的一项，用固定项目代号、排队和执行耗时区间、超时次数及是否取得结果来排查延迟。计时数据不包含被测 IP、具体请求地址、响应内容或完整检测明细。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              7. 隐私咨询与联系方式
            </h2>
            <p className="m-0">
              如你对本隐私政策、服务端数据流向、缓存到期机制或纠错记录处理有任何疑问，请通过官方邮箱{' '}
              <ContactEmail subject="IPQC 隐私政策咨询" /> 联系我们。
            </p>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-[12.5px]">
            <span style={{ color: 'var(--ink-muted)' }}>
              想了解各外部核验源的映射口径、自有库隔离原则与评分规则？
            </span>
            <Link
              href="/methodology"
              className="font-semibold underline underline-offset-4"
              style={{ color: 'var(--ink-primary)' }}
            >
              查看公开评分方法与数据源说明 →
            </Link>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
