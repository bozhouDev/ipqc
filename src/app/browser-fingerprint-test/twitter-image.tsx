import renderOgImage from './opengraph-image';

export const alt = '网站眼中的你 - IPQC 浏览器指纹与隐私档案（纯本地计算、零指纹上传）';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image() {
  return renderOgImage();
}
