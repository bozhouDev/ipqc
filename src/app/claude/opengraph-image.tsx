import { renderClaudeOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC Claude IP 检测示例，环境评分 91 分和 4 个域名的连通情况';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderClaudeOgImage();
}
