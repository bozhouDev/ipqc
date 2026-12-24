import {
  EN_OG_CONTENT_TYPE,
  EN_OG_SIZE,
  renderEnHomeOgImage,
} from '@/lib/en/render-en-og';

export const runtime = 'nodejs';
export const alt = 'IPQC sample IP purity report — 100 out of 100, US residential IP, no blocklist hits';
export const size = EN_OG_SIZE;
export const contentType = EN_OG_CONTENT_TYPE;

export default async function Image() {
  return renderEnHomeOgImage();
}
