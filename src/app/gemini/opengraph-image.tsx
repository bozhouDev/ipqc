import { renderGeminiOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Gemini 检测示例，环境评分 88 分与 App、API 地区核验';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderGeminiOgImage();
}
