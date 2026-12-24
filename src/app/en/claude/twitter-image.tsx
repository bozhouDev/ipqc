import { renderEnClaudeOgImage } from '@/lib/en/render-en-og';

export const alt = 'IPQC sample Claude environment check — score of 91 and connectivity to four domains';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderEnClaudeOgImage();
}
