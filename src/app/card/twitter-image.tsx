import { renderCardOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC 访客 IP 信息卡片 - 免费嵌入式 IP 纯净度 SVG 徽章';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderCardOgImage();
}
