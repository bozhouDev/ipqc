import { renderEnTikTokOgImage } from '@/lib/og/render-og';

export const alt = 'IPQC TikTok IP Check: residential ASN, native geo, DNSBLs, and itemized risk ledger';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderEnTikTokOgImage();
}
