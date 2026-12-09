import type { Metadata } from 'next';
import Link from 'next/link';
import { CardBuilderClient } from '@/components/card/CardBuilderClient';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_TITLE = '访客 IP 信息卡片 - 免费嵌入式 IP 纯净度 SVG 徽章';
const PAGE_DESCRIPTION =
  '免费生成可嵌入博客、论坛签名与 README 的动态访客 IP 纯净度 SVG 卡片：纯离线引擎即时渲染，零存储不留记录，默认隐私脱敏，支持 HTML/Markdown 一键复制。';

export const metadata: Metadata = {
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  keywords: [
    '访客ip卡片',
    '嵌入式ip信息卡片',
    'ip纯净度svg徽章',
    '博客侧边栏ip卡片',
    '论坛签名ip图片',
    'readme ip badge',
    'ipqc',
  ],
  alternates: {
    canonical: '/card',
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/card',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    title: `${PAGE_TITLE} | IPQC`,
    description: PAGE_DESCRIPTION,
  },
};

const CARD_FAQS: FaqEntry[] = [
  {
    q: '嵌入这张访客 IP 卡片后，每个读者看到的都是他们自己的 IP 吗？会不会串号？',
    a: '是的，每位读者浏览器加载 /api/card 时都会实时解析该读者自己的公网出口 IP。接口强制输出 CDN-Cache-Control: no-store 与 Cloudflare-CDN-Cache-Control: no-store，物理禁止 Cloudflare CDN 与反代做共享缓存，仅允许访客本机浏览器私有短缓 60 秒（Cache-Control: private, max-age=60, must-revalidate），从机制上杜绝访客 A 看到访客 B 信息的串号风险。',
  },
  {
    q: '为什么卡片里的分数和主页完整检测偶尔会有几分差异？',
    a: '为了把单张卡片响应时间压到毫秒级且不拖慢外站页面加载，/api/card 只走常驻内存的离线二进制索引，不发起实时 DNSBL 与 PTR 反向解析网络请求。如果某个 IP 刚好被实时黑名单收录或需要 PTR 正向回验确认家宽，点击卡片进入 ipqc.cc 首页即可执行完整实时检测并查看逐笔扣分账单。',
  },
  {
    q: '挂在博客或论坛签名里会被当作追踪器或泄露访客隐私吗？',
    a: '不会。/api/card 接口与数据库、磁盘存储完全隔离，不记录任何查询日志、不生成快照、不种 Set-Cookie、不返回可用于跨站追踪的 ETag，也不触发第三方统计脚本；同时通过 Content-Security-Policy: default-src \'none\'; style-src \'unsafe-inline\'; sandbox 与严格 XML 转义，确保 SVG 纯静态展示、零脚本执行风险。',
  },
  {
    q: '为什么建议保持默认脱敏（mask=1）？什么时候适合开启完整 IP？',
    a: '默认开启 mask=1 会将 IPv4 隐藏末两段（如 203.0.x.x）、IPv6 仅保留前两组（如 2606:4700::xxxx），既能让访客直观核对自己的出口网段、归属地、网络类型与纯净度，也能防止访客在技术社区或博客截图分享时意外暴露完整家庭公网地址。仅当卡片用于站长本人私密自测仪表盘时，才建议勾选显示完整 IP（mask=0）。',
  },
  {
    q: '如果我的博客突发高流量，卡片接口触发限流会裂图吗？',
    a: '不会出现裂图。/api/card 内置单访客 IP（IPv6 按 /64）30 次/分钟、单外站 Referer 域 180 次/分钟与全站 600 次/分钟三重滑动窗口保护；一旦触及限流阈值，接口仍返回 HTTP 200 及预置在内存中的轻量化静态占位 SVG（小于 1KB，支持深浅色自适应），读者依然可以正常点击卡片跳转至 ipqc.cc 查看完整检测报告。',
  },
];

const CARD_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/card#breadcrumb',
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
          name: '访客 IP 信息卡片',
          item: 'https://ipqc.cc/card',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/card#app',
      name: 'IPQC 访客 IP 信息卡片生成器',
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/card',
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
        '纯内存离线索引即时渲染动态访客 SVG 卡片，零外部网络阻塞',
        '支持 auto 自动深浅色、light 浅色与 dark 深色三套主题',
        '支持 standard (420×120) 与 compact (320×72) 两种尺寸规格',
        '默认隐私脱敏（mask=1），零存储不写库、不种 Cookie、不留追踪标识',
        '一键复制 HTML、Markdown 与 BBCode 规范嵌入代码',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/card#faq',
      mainEntity: CARD_FAQS.map((item) => ({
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

export default function CardPage() {
  return (
    <PageShell>
      <JsonLd data={CARD_JSON_LD} />

      <nav
        aria-label="面包屑"
        className="flex items-center gap-1.5 pt-3 text-[12px] sm:pt-4"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Link href="/" className="transition-colors hover:text-[var(--ink-primary)]">
          首页
        </Link>
        <span aria-hidden="true">/</span>
        <span style={{ color: 'var(--ink-secondary)' }}>访客 IP 信息卡片</span>
      </nav>

      <section
        className="pt-3 pb-4 sm:pt-4 sm:pb-5"
        data-seo-protect="ipqc-card-builder"
      >
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="font-serif-qc m-0 text-[22px] leading-[1.24] font-bold tracking-[-0.02em] sm:text-[26px]">
              访客 IP 信息卡片
            </h1>
            <p
              className="m-0 mt-1.5 max-w-[70ch] text-[13.5px] leading-[1.68]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              免费生成可嵌入个人博客侧边栏、技术论坛签名档与 GitHub README 的动态访客 IP 纯净度
              SVG 徽章。纯离线索引瞬时渲染，默认隐藏末两段 IP，零存储、无广告、自动适配深浅色。
            </p>
          </div>
          <Link
            href="/"
            className="text-[12.5px] font-medium underline underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            前往完整 IP 纯净度检测 →
          </Link>
        </div>

        <CardBuilderClient />
      </section>

      <section
        className="mt-10 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        id="guide"
        aria-label="嵌入式访客 IP 卡片原理与隐私说明"
      >
        <h2 className="font-serif-qc m-0 text-[18px] font-bold sm:text-[20px]">
          嵌入式访客 IP 卡片原理：纯离线计算、防串号与零存储说明
        </h2>

        <p
          className="m-0 mt-3 text-[13.5px] leading-[1.78]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          许多站长与技术博主在给博客侧边栏或论坛签名挂 IP 信息挂件时，最担心的往往是三件事：外链图片响应慢把网页拖卡、中间 CDN
          缓存导致不同访客之间 IP 串号，或者挂件背后夹带代理商横幅与跨站追踪脚本。IPQC 的{' '}
          <code className="font-mono-qc">/api/card</code>{' '}
          从架构层直接面向这三类痛点做了无状态隔离设计，让每一张动态 SVG 徽章都保持克制、安全且可公开审计。
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              为什么不会拖慢你的博客或出现裂图？
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              卡片接口严格只调用常驻内存的 15 路离线二进制索引（含 DB-IP 地理库、RIR 登记国、ASN
              网络角色、云与商业 VPN 网段、IPsum 恶意黑名单与同{' '}
              <code className="font-mono-qc">/24</code>{' '}
              邻居聚合），全程零外部 HTTP、DoH 或实时 DNSBL 等待，典型服务端耗时约 1
              毫秒；响应头同时下发{' '}
              <code className="font-mono-qc">CDN-Cache-Control: no-store</code> 防共享缓存串号，以及{' '}
              <code className="font-mono-qc">Cache-Control: private, max-age=60</code>{' '}
              让读者在站内连续翻页时不重复回源。即使外站遭遇突发流量触及限流阈值，接口也会直接返回小于
              1KB 的内存静态占位 SVG（HTTP 200），绝不破坏页面排版或出现裂图。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              不存记录、不种 Cookie、默认脱敏的隐私边界
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              <code className="font-mono-qc">/api/card</code>{' '}
              在代码层面完全不导入任何存储模块，不向数据库写入访客检测记录，不在内存或磁盘保留访客
              IP 缓存，不生成快照文件，也不下发 <code className="font-mono-qc">Set-Cookie</code> 或{' '}
              <code className="font-mono-qc">ETag</code>{' '}
              跨站指纹。接口采用封闭参数白名单并明确忽略{' '}
              <code className="font-mono-qc">?ip=</code>{' '}
              防止滥用刷图；所有动态字段均经严格 XML 转义并叠加{' '}
              <code className="font-mono-qc">Content-Security-Policy: default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; sandbox</code>
              ，配合默认隐藏末两段的 <code className="font-mono-qc">mask=1</code>{' '}
              脱敏策略，让站长放心嵌入任何公开页面。
            </p>
          </article>

          <article className="panel-surface p-5 text-[13px] leading-[1.75]">
            <h3 className="font-serif-qc m-0 mb-2 text-[16px] font-bold">
              中立无广告：把读者导回透明公开的检测工具
            </h3>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              与充斥商业代理横幅的挂件不同，IPQC 坚持全站无广告、不与任何线路商绑定、不收白名单费用。读者在你的博客或
              README 看到离线快检徽章后，点击卡片即可直达{' '}
              <Link href="/" className="font-semibold underline underline-offset-3">
                IP 纯净度检测
              </Link>{' '}
              主站运行完整实时核查（含实时 DNSBL、PTR 正向回验与 WebRTC/DNS
              泄露探测），也可进一步按需排查{' '}
              <Link href="/claude" className="font-semibold underline underline-offset-3">
                Claude IP 检测
              </Link>{' '}
              环境信号，或在{' '}
              <Link href="/methodology" className="font-semibold underline underline-offset-3">
                公开评分方法
              </Link>{' '}
              逐条核对扣分细则与开源数据集许可。
            </p>
          </article>
        </div>

        <div className="mt-6">
          <h2 className="font-serif-qc m-0 mb-3 text-[17px] font-bold">
            访客 IP 信息卡片常见问题（FAQ）
          </h2>
          <FaqAccordion items={CARD_FAQS} />
        </div>
      </section>
    </PageShell>
  );
}
