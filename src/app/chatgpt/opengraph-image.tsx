import { renderChatGptOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC ChatGPT 检测示例，环境评分 84 分与网页、Codex 终端出口核对';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderChatGptOgImage();
}
