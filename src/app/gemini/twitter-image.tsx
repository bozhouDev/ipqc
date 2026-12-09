import { renderGeminiOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Gemini IP 检测与双轨地区 / IPv6 风险排查';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderGeminiOgImage();
}
