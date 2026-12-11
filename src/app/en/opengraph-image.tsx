import {
  EN_OG_CONTENT_TYPE,
  EN_OG_SIZE,
  renderEnHomeOgImage,
} from '@/lib/en/render-en-og';

export const runtime = 'nodejs';
export const alt =
  'IPQC — Free IP Purity Check, Fraud Score & Residential vs. Datacenter Audit';
export const size = EN_OG_SIZE;
export const contentType = EN_OG_CONTENT_TYPE;

export default async function Image() {
  return renderEnHomeOgImage();
}
