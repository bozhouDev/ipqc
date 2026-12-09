import { renderClaudeOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Claude IP 检测与 9 维环境风控专检';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderClaudeOgImage();
}
