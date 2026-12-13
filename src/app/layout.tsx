import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { UmamiAnalytics } from '@/components/analytics/UmamiAnalytics';
import { JsonLd } from '@/components/seo/JsonLd';
import { SITE_ENTITY_GRAPH } from '@/lib/seo/site-schema';
import './globals.css';
import './design-v2.css';

// 正文与标题：IBM Plex Sans（可变字体，不用指定字重）；中文走系统字体回退栈
const ibmPlexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-ibm-plex-sans',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-ibm-plex-mono',
});

const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc';

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl),
  title: {
    default: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
    template: '%s | IPQC',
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
  alternates: {
    canonical: '/',
  },
  // 浏览器标签页图标用 SVG；iOS 主屏不支持 SVG，单独给 180px 满铺 PNG
  icons: {
    icon: { url: '/icon.svg', type: 'image/svg+xml' },
    apple: { url: '/apple-icon.png', sizes: '180x180' },
  },
  verification: {
    other: {
      'bytedance-verification-code': '24LlRZxBxUwK4KsseY2J',
    },
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F6F7F9' },
    { media: '(prefers-color-scheme: dark)', color: '#08090B' },
  ],
};

/** 避免首次渲染闪烁主题的极简内联脚本 */
const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('ipqc-theme');var d=s==='dark'||(!s&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}})();`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  let locale: 'en' | 'zh-CN' = 'zh-CN';
  try {
    const headerList = await headers();
    if (headerList.get('x-ipqc-locale') === 'en') {
      locale = 'en';
    }
  } catch {
    // 非请求上下文（如单元测试）安全回退默认中文 lang
  }

  return (
    <html
      lang={locale === 'en' ? 'en' : 'zh-CN'}
      className={`${ibmPlexSans.variable} ${ibmPlexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased selection:bg-teal-200/60 dark:selection:bg-teal-500/30">
        <JsonLd data={SITE_ENTITY_GRAPH} />
        {children}
        <UmamiAnalytics />
      </body>
    </html>
  );
}
