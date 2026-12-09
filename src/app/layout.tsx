import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Mono, Inter } from 'next/font/google';
import Script from 'next/script';
import type { ReactNode } from 'react';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-inter',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-ibm-plex-mono',
});

const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc';
const umamiWebsiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID;
const umamiScriptUrl = process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL;

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl),
  title: {
    default: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
    template: '%s | IPQC',
  },
  description:
    '打开即测的 IP 纯净度检测与查询工具：全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽或机房、原生或广播、WebRTC/DNS 泄露与 AI 平台风险。',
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
    images: [
      {
        url: '/og/og-home.png',
        width: 1200,
        height: 630,
        alt: 'IPQC 中文 IP 纯净度检测与网络环境质检报告',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'IP 纯净度检测与查询 - IP 风险、家宽机房与分流测试 | IPQC',
    description:
      '全透明公开评分算法，免登录免验证，一键查清出口 IP 纯净度、家宽/机房、原生/广播与网络泄露风险。',
    images: ['/og/og-home.png'],
  },
  alternates: {
    canonical: '/',
  },
  // 浏览器标签页图标用 SVG；iOS 主屏不支持 SVG，单独给 180px 满铺 PNG
  icons: {
    icon: { url: '/icon.svg', type: 'image/svg+xml' },
    apple: { url: '/apple-icon.png', sizes: '180x180' },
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

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="zh-CN"
      className={`${inter.variable} ${ibmPlexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased selection:bg-teal-200/60 dark:selection:bg-teal-500/30">
        {children}
        {umamiWebsiteId && umamiScriptUrl ? (
          <Script
            src={umamiScriptUrl}
            data-website-id={umamiWebsiteId}
            strategy="afterInteractive"
          />
        ) : null}
      </body>
    </html>
  );
}
