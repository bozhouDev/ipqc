import type { Metadata } from 'next';
import Link from 'next/link';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';

const PAGE_TITLE = '隐私政策';
const PAGE_DESCRIPTION =
  'IPQC 隐私政策说明：浏览器端 WebRTC、时区、语言与历史记录仅在本地计算保存不上传，服务端仅做公开 IP 短期缓存。';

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
      dateModified: '2026-12-10',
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

export default function PrivacyPage() {
  return (
    <PageShell>
      <JsonLd data={PRIVACY_JSON_LD} />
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

        <h1 className="font-serif-qc m-0 text-[24px] leading-[1.25] font-bold sm:text-[28px]">
          隐私政策
        </h1>
        <p className="font-mono-qc m-0 mt-1.5 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
          生效与更新日期：2026-12-10 · 适用站点：ipqc.cc
        </p>

        <div className="mt-6 space-y-5 text-[13.5px] leading-[1.78]" style={{ color: 'var(--ink-secondary)' }}>
          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              1. 浏览器端环境检测与节点链接脱敏：100% 本地计算，绝不上传
            </h2>
            <p className="m-0">
              你在本站触发的 WebRTC 候选地址探测、系统时区、首选语言、Intl 区域格式、中文字体检测、语音包列表、Canvas 2D 与 OfflineAudioContext 两次渲染一致性比对、WebGPU 适配器基本非敏感信息、DNS 解析回显以及本地历史对比记录，全部仅在你的浏览器内存中实时运算，历史对比记录仅存储在浏览器本地{' '}
              <code className="font-mono-qc">localStorage</code> 中（你可随时一键清空）。当你在搜索框粘贴代理分享链接（如 <code className="font-mono-qc">vless://</code>、<code className="font-mono-qc">trojan://</code>、<code className="font-mono-qc">vmess://</code>、<code className="font-mono-qc">ss://</code>、<code className="font-mono-qc">socks5://</code>、<code className="font-mono-qc">hysteria2://</code>）或带参数的网页 URL 时，浏览器会在本地内存中先剥离并彻底丢弃密码、UUID、查询参数与备注，仅提取纯 IP 或纯公网域名用于后续查询，绝不将节点凭据写入页面标题、历史记录或发往服务端。本站服务器不会收集、上传或关联你的设备指纹档案。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              2. 服务端处理、RDAP 机构级脱敏缓存与多源 IP 核验
            </h2>
            <ul className="m-0 list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>公网 IP 精确风险缓存与邻段统计</strong>：为加快查询速度并防止同段连坐，服务端按网段（IPv4 /24、IPv6 /48）缓存归属地与 ASN 静态属性，按精确单 IP（IPv4 /32、IPv6 精确 /128）短期缓存（24–72 小时）风险核验结果；按需触发同网段 PTR 模板一致性采样（<code className="font-mono-qc">/api/ip/neighbors</code>）时，服务端仅统计并短期缓存聚合计数（抽样总数、有反向解析数、同模板命中数），绝不返回或保存邻居主机名，也不将其与任何个人身份或浏览器会话绑定。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>服务端 RDAP 机构级脱敏缓存</strong>：为减少访客浏览器直连超时并准确核验运营商子段转租情况，服务端会向五大 RIR 官方 RDAP（ARIN / RIPE / APNIC / LACNIC / Registro.br / AFRINIC）发起受 SSRF 校验保护的只读请求，仅按子网索引（IPv4 /24、IPv6 /48）与网段对象句柄缓存脱敏后的机构级字段（所属注册局、句柄、网段名称、原始分配类型、记录状态、起止范围、顶层组织实体名称与关键词标签），<strong>绝不保存或展示任何个人实体、联系人姓名、电话、邮箱、物理地址、完整 vCard 或 remarks 原文</strong>。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>多源 IP 信誉核验与域名解析接口</strong>：服务端按需通过独立递归解析器查询公开 DNSBL（含 Spamhaus ZEN、Blocklist.de、DroneBL 等），并向合规第三方公开威胁情报及 ASN 流量统计源（如 Cloudflare DoH / Radar、Shodan InternetDB 与多源代理/滥用风险核验接口）查询纯 IP 或 ASN 聚合信誉事实，按精确单 IP（/32 或 /128）或 ASN 粒度做短期脱敏缓存；查询域名入口（<code className="font-mono-qc">/api/resolve-target</code>）时仅经 Cloudflare DoH 解析公网 A/AAAA 记录并即刻返回，不连接目标端口、不保存查询记录。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>网页 vs 终端联动令牌</strong>：你主动生成联动命令时，临时令牌与对应两端出口 IP 仅短暂保留 2 分钟，过期后自动失效清理。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>主动匿名回报</strong>：仅当你主动点击页面底部的「一直正常 / 遇到验证或被封」按钮时，服务端才会记录你当前会话测得的公网 IP、所选分类与提交时间，用于改进评分模型，不记录任何个人身份信息。
              </li>
            </ul>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              3. 第三方探测端点说明
            </h2>
            <p className="m-0">
              为了如实测出不同目标站看到的出口 IP 与连通状态，你的浏览器会在不同页面向对应公开第三方只读端点发起探测：首页通用检测向全品类公开站点（社交、跨境电商、自由职业、加密金融、办公教育与开发云服务，例如{' '}
              <code className="font-mono-qc">api64.ipify.org</code>、<code className="font-mono-qc">x.com/cdn-cgi/trace</code>、<code className="font-mono-qc">www.shopify.com/cdn-cgi/trace</code>、<code className="font-mono-qc">gitlab.com/cdn-cgi/trace</code> 等）及大平台公开静态资源发起只读请求；当服务端未直接返回网段登记信息且你主动点开「网段登记（注册局）」折叠区块时，浏览器会向对应 RIR 官方 RDAP（<code className="font-mono-qc">rdap.arin.net</code>、<code className="font-mono-qc">rdap.db.ripe.net</code>、<code className="font-mono-qc">rdap.apnic.net</code>、<code className="font-mono-qc">rdap.lacnic.net</code> / <code className="font-mono-qc">rdap.registro.br</code>、<code className="font-mono-qc">rdap.afrinic.net</code>）发起一次不缓存、不落盘的只读查询；Claude / ChatGPT / Gemini 专页还会按需向各自平台接口端点探测；同时包含公共 STUN 与公共 DNS 解析器回显接口。以上请求均直接由你的浏览器发出，不经本站记录个人身份，受对应第三方公开服务自身隐私条款约束。
            </p>
          </section>

          <section className="panel-surface p-5 sm:p-6">
            <h2 className="font-serif-qc m-0 mb-2 text-[17px] font-bold" style={{ color: 'var(--ink-primary)' }}>
              4. 匿名访问统计与无追踪广告
            </h2>
            <p className="m-0">
              本站不接入第三方广告网络，不放置跨站追踪像素，也不向第三方出售或共享用户数据。如站点启用自建无 Cookie 统计（Umami），仅用于了解页面访问趋势与功能使用率。
            </p>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
