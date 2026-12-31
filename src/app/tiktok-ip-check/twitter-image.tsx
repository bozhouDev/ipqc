import { renderTikTokOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC TikTok IP 检测与环境自查，4 关住宅核验、原生归属与逐项扣分账单';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderTikTokOgImage();
}
