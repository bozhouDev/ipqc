import { renderHomeOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC 中文 IP 纯净度检测与网络环境质检报告';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderHomeOgImage();
}
