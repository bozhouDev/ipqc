import { renderCliOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC 网页 vs 终端 CLI 出口对比与命令行 IP 检测';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderCliOgImage();
}
