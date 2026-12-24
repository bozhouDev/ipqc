import type { Metadata } from 'next';
import Link from 'next/link';
import { FingerprintWorkbench } from '@/components/fingerprint/FingerprintWorkbench';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_TITLE = '网站眼中的你 - 浏览器指纹检测与数字画像测试 | IPQC';
const PAGE_DESCRIPTION =
  '免授权实时查看网站眼中的你：纯本地计算 40+ 项浏览器指纹、设备机型、显卡字体与信息熵，零指纹上传，同步对照 IP 纯净度与 WebRTC/DNS 泄露，一键生成脱敏分享卡。';

export const metadata: Metadata = {
  title: {
    absolute: PAGE_TITLE,
  },
  description: PAGE_DESCRIPTION,
  keywords: [
    '浏览器指纹检测',
    '网站眼中的你',
    '浏览器指纹测试',
    '数字画像检测',
    'Canvas 指纹检测',
    'WebGL 指纹',
    '浏览器隐私测试',
    'ipqc',
  ],
  alternates: {
    canonical: '/browser-fingerprint-test',
    languages: {
      'zh-CN': '/browser-fingerprint-test',
      en: '/en/browser-fingerprint-test',
      'x-default': '/browser-fingerprint-test',
    },
  },
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/browser-fingerprint-test',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/browser-fingerprint-test/opengraph-image',
        width: 1200,
        height: 630,
        alt: '网站眼中的你 · IPQC 浏览器指纹与隐私档案',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    images: ['/browser-fingerprint-test/opengraph-image'],
  },
};

const SIGNAL_BOUNDARY_ROWS: readonly [string, string, string][] = [
  [
    '硬件与显示',
    '物理面板、多屏、显卡档次与跨浏览器稳定硬件特征',
    '固有特征不宜改写，强行伪造易留引擎破绽',
  ],
  [
    '渲染与字体指纹',
    'Canvas、WebGL、Audio 与字体组合信息熵，清 Cookie 后仍可关联',
    '依赖浏览器原生随机化或标准化防护，忌叠加冲突扩展',
  ],
  [
    '偏好与运行态',
    '深浅色、电池状态、开发或钱包扩展痕迹与视口变化',
    '浏览器原生可控，建议精简向全部站点注入 DOM 的扩展',
  ],
  [
    '真实性与自洽',
    '识别 UA 改写、原生函数篡改、无头脚本与自动化标记',
    '属高权重真实异常，命中时优先排查冲突扩展或运行环境',
  ],
  [
    '网络与风控层',
    '出口归属、家宽或机房角色、黑名单命中及跨界泄露',
    '与指纹独立评估，跨界泄露可按原生 DNS 与 WebRTC 策略复核',
  ],
];

const FINGERPRINT_FAQS: FaqEntry[] = [
  {
    id: 'faq-incognito',
    q: '开启无痕模式或清空 Cookie 后，网站还能通过浏览器指纹认出我吗？',
    a: '可以。无痕模式主要隔离 Cookie 与临时缓存，但屏幕缩放、显卡渲染器、本机字体、Canvas 与 Audio 细微渲染差异及时区仍实时提供。特征叠加出较高信息熵时，网站仍可将多次访问关联到同一设备。',
  },
  {
    id: 'faq-zero-upload',
    q: 'IPQC 这页和同类指纹测试站有什么区别？真的不上传我的指纹吗？',
    a: '本页 40 余项特征、硬件短码、本地信息熵与脱敏晒图均在浏览器内存中计算，零字节指纹上传，也不请求外部广告或追踪脚本。网络探测仅复用站内公开只读接口核验出口、WebRTC 与 DNS，打开 F12 Network 即可逐条核对。',
  },
  {
    id: 'faq-entropy',
    q: '信息熵（bits）和“约 1 / N 万”是怎么算出来的？越高一定越危险吗？',
    a: '本页基于公开浏览器分布先验在本地静态估算条件信息熵并做相关折扣，不靠收集访客指纹建库统计。高熵只说明软硬件组合更独特、在跨站追踪中更易区分，不代表系统漏洞或账号受限，高分多屏或开发设备天然偏高。',
  },
  {
    id: 'faq-locale-split',
    q: '为什么中文语言、中国时区或正常分流在本页不会被标成严重风险？',
    a: '多语言办公、出差旅居与国内外分流十分常见，两地时差仅作提示对照，不给访客贴风险等级。风控真正关注的是设备内部矛盾（如 Date 与 Intl 时区冲突、函数原型被改写）、滥用名单命中以及跨界通道泄露。',
  },
  {
    id: 'faq-spoof-ext',
    q: '安装“修改浏览器指纹”的第三方扩展，能让网站更难认出我吗？',
    a: '往往适得其反。许多粗暴改写 UA、屏幕、核数或 Canvas 的插件会在 JS 引擎、Worker 与 iframe 原型链间留下明显破绽，反而触发篡改标记。重视隐私时，建议优先使用主流浏览器原生防指纹机制并精简冗余扩展。',
  },
  {
    id: 'faq-next-step',
    q: '想查清楚当前出口 IP 算不算真家宽、有没有进黑名单，下一步看哪页？',
    a: '本页聚焦浏览器侧写、两地时钟与风控摘要。查看 15 源以上完整扣分账单与同 /24 邻居请访问首页；核验四关真实住宅宽带请用住宅 IP 检测；提示 WebRTC 或 DNS 异常时可直达对应专项页复测。',
  },
];

const FINGERPRINT_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/browser-fingerprint-test#breadcrumb',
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
          name: '全部工具',
          item: 'https://ipqc.cc/tools',
        },
        {
          '@type': 'ListItem',
          position: 3,
          name: '网站眼中的你 · 浏览器指纹检测',
          item: 'https://ipqc.cc/browser-fingerprint-test',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/browser-fingerprint-test#app',
      name: '网站眼中的你 · IPQC 浏览器指纹检测',
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/browser-fingerprint-test',
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Any',
      inLanguage: 'zh-CN',
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'CNY',
      },
      featureList: [
        '纯本地免授权读取浏览器硬件、显示、字体、渲染与运行态特征，零指纹上传',
        '同一 UTC 时刻网络出口当地与浏览器时区两地时钟精确对照',
        '本地静态先验信息熵估算与防指纹护盾识别',
        '窗口尺寸、系统外观、电池电量与切屏状态实时活体观察',
        '同步关联 IP 纯净度、WebRTC 与 DNS 泄露风控摘要',
        '1200×900 默认脱敏瑞士档案分享卡、社区 Markdown 与无后端 #vs= 对比链接',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/browser-fingerprint-test#faq',
      mainEntity: FINGERPRINT_FAQS.map((item) => ({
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

export default function BrowserFingerprintTestPage() {
  return (
    <>
      <JsonLd data={FINGERPRINT_JSON_LD} />
      <PageShell>
        <FingerprintWorkbench />

      {/* SSR 静态深度阅读区 */}
      <section
        id="guide"
        className="mt-14 border-t pt-7"
        style={{ borderColor: 'var(--border-default)' }}
        aria-label="浏览器指纹与信息熵阅读指南"
      >
        <h2 className="m-0 text-[18px] font-bold sm:text-[20px]">
          如何读懂浏览器指纹、信息熵与风控双视角档案
        </h2>
        <p
          className="m-0 mt-3 text-[14px] leading-[1.8]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          即使拒绝定位弹窗并清空 Cookie，浏览器仍会自动提供屏幕缩放、显卡渲染器、时区偏移与窗口尺寸等常规接口。多项读数叠加并与出口网络对照后，便构成网站眼中的数字侧写。按下面三步阅读，可快速区分普通设备差异与真正值得复核的异常：
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="panel-surface p-5 text-[13.5px] leading-[1.8]">
            <h3 className="m-0 mb-2 text-[16px] font-bold">
              三步读懂你的浏览器侧写与风控边界
            </h3>
            <ol className="m-0 list-decimal space-y-2 pl-5" style={{ color: 'var(--ink-secondary)' }}>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>先看「网站眼中的你」</strong>
                ：核对无需授权即可读取的硬件、渲染指纹与本地估算信息熵（bits），点击高亮词或右侧核对项可直达原始接口与说明。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>再看「风控眼中的你」</strong>
                ：将两地时钟差与中文偏好视为客观记录，重点关注设备内部是否矛盾、原生函数有无改写，以及 WebRTC 与 DNS 是否跨界泄露。
              </li>
              <li>
                <strong style={{ color: 'var(--ink-primary)' }}>按可控性分层处理</strong>
                ：优先排查真实泄露、冲突扩展与冗余本地存储；分辨率、显卡与常规语言属固有特征，不必靠篡改插件强行掩饰。
              </li>
            </ol>
          </article>

          <article className="panel-surface p-5 text-[13.5px] leading-[1.8]">
            <h3 className="m-0 mb-2 text-[16px] font-bold">
              同一台电脑对比：默认浏览器 vs 随机化防护浏览器
            </h3>
            <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
              <strong style={{ color: 'var(--ink-primary)' }}>实测观测</strong>
              ：同一台 4K 外接屏笔记本分别用默认桌面浏览器与开启渲染随机化的隐私浏览器访问本页。前者两次 Canvas 与 Audio 渲染一致，叠加编程字体与显卡后本地估算熵超 18 bits；后者每次会话对渲染噪声随机化，Canvas 与 Audio 熵贡献归零、总辨识度明显下降，但屏幕与系统字体等跨浏览器硬件特征仍基本一致。
            </p>
            <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
              <strong style={{ color: 'var(--ink-primary)' }}>对比结论</strong>
              ：无痕模式主要清理 Cookie 与历史记录，不改变硬件指纹；用本页脱敏晒图中的无后端 <code className="font-mono-qc">#vs=</code> 链接换浏览器实测，比叠加多个防指纹扩展更直观。
            </p>
          </article>
        </div>

        <div className="panel-surface mt-5 overflow-x-auto p-5">
          <h3 className="m-0 mb-3 text-[16px] font-bold">
            五大浏览器与网络信号维度及可控边界对照表
          </h3>
          <table className="w-full min-w-[600px] border-collapse text-left text-[13px] leading-[1.7]">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-default)', color: 'var(--ink-muted)' }}>
                <th className="py-2.5 pr-4 font-semibold">信号维度</th>
                <th className="py-2.5 pr-4 font-semibold">网站可推导出什么</th>
                <th className="py-2.5 font-semibold">可控性与核对边界</th>
              </tr>
            </thead>
            <tbody>
              {SIGNAL_BOUNDARY_ROWS.map(([dim, insight, boundary]) => (
                <tr
                  key={dim}
                  style={{ borderBottom: '1px solid var(--border-hairline)', color: 'var(--ink-secondary)' }}
                >
                  <td className="py-2.5 pr-4 font-semibold align-top" style={{ color: 'var(--ink-primary)' }}>
                    {dim}
                  </td>
                  <td className="py-2.5 pr-4 align-top">{insight}</td>
                  <td className="py-2.5 align-top">{boundary}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="m-0 mt-3 text-[12.5px] leading-[1.7]" style={{ color: 'var(--ink-secondary)' }}>
            延伸核验：完整扣分账单见{' '}
            <Link href="/" className="font-semibold underline underline-offset-3">
              IP 纯净度检测首页
            </Link>
            ，AI 环境排查见{' '}
            <Link href="/claude" className="font-semibold underline underline-offset-3">
              Claude IP 检测
            </Link>
            ，四关家宽核验见{' '}
            <Link href="/residential-ip-check" className="font-semibold underline underline-offset-3">
              住宅 IP 检测
            </Link>
            ，通道排查见{' '}
            <Link href="/webrtc-leak-test" className="font-semibold underline underline-offset-3">
              WebRTC 泄露检测
            </Link>
            、{' '}
            <Link href="/dns-leak-test" className="font-semibold underline underline-offset-3">
              DNS 泄露检测
            </Link>
            与{' '}
            <Link href="/methodology" className="font-semibold underline underline-offset-3">
              公开评分方法
            </Link>
            。
          </p>
        </div>

        <div id="faq" className="mt-6 scroll-mt-20">
          <h2 className="m-0 mb-3 text-[17px] font-bold">常见问题（FAQ）</h2>
          <FaqAccordion items={FINGERPRINT_FAQS} />
        </div>
      </section>
      </PageShell>
    </>
  );
}
