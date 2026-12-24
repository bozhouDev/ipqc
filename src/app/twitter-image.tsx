import { renderHomeOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC 纯净度检测示例报告，美国原生家宽 IP，100 分，未命中公开黑名单';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderHomeOgImage();
}
