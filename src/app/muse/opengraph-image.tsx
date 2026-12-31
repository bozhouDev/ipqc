import { renderMuseOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Muse IP 检测与环境自查，开放地区快照、4 关住宅核验与公开扣分账单';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderMuseOgImage();
}
