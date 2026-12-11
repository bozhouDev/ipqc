import { renderEnClaudeOgImage } from '@/lib/en/render-en-og';

export const alt =
  'IPQC Claude IP Check — Residential vs. Datacenter Purity, Supported Region & Claude Code Exit Audit';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderEnClaudeOgImage();
}
