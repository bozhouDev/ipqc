import { renderChatGptOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC ChatGPT IP 检测与 OpenAI / Codex 出口风控排查';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderChatGptOgImage();
}
