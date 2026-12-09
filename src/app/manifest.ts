import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'IPQC · 中文 IP 纯净度质检站',
    short_name: 'IPQC',
    description:
      '中立无广、公开算法的中文 IP 纯净度检测与网络环境质检站，换节点复测自动对比上次分数变化。',
    start_url: '/',
    display: 'standalone',
    background_color: '#F5F2EB',
    theme_color: '#1A1916',
    lang: 'zh-CN',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
      // 安卓安装到桌面时部分系统只认 PNG，补两档常用尺寸
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
