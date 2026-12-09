import type { Metadata, Viewport } from 'next';
import Script from 'next/script';
import type { ReactNode } from 'react';
import './globals.css';

const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc';
const umamiWebsiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID;
const umamiScriptUrl = process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL;

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl),
  title: {
    default: 'IPQC · 中文 IP 纯净度检测与网络环境质检报告',
    template: '%s | IPQC · IP 纯净度质检',
  },
  description:
    '打开即出的中文 IP 纯净度质检站：全透明公开评分算法、家宽/机房与原生/广播判定、同 /24 邻居污染度、Claude / ChatGPT / Gemini 网络层检测、WebRTC / 时区 / 中文痕迹排查与网页终端出口联动对比。',
  keywords: [
    'ip纯净度',
    'ip纯净度检测',
    'ip检测',
    'claude ip检测',
    'chatgpt ip检测',
    'gemini ip检测',
    '原生ip检测',
    '家宽机房检测',
    'ipqc',
  ],
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    siteName: 'IPQC',
    title: 'IPQC · 中文 IP 纯净度检测与网络环境质检报告',
    description:
      '全透明公开评分算法，无广告、免验证，一眼看清 IP 纯净度、网络类型、环境暴露与怎么改。',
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
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+SC:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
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
