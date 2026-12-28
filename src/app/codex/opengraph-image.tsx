import { renderCodexOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Codex IP 检测示例，api.openai.com 分流实测与 Codex CLI 终端出口联动';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderCodexOgImage();
}
