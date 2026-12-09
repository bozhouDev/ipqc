import { renderBackboneGuideOgImage } from '@/lib/og/render-og';

export const alt = '怎么识别假家宽：骨干网 ASN、未确认运营商与 PTR 实证 | IPQC';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderBackboneGuideOgImage();
}
