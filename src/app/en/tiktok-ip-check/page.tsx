import type { Metadata } from 'next';
import { ToolPage, toolPageMetadata } from '@/components/tools/ToolPage';
import { TikTokWorkbench } from '@/components/tools/TikTokWorkbench';

const id = 'en/tiktok-ip-check';

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ ip?: string | string[] }>;
}): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const hasIp = Boolean(rawIp && rawIp.trim().length > 0);
  return toolPageMetadata(id, {
    noindex: hasIp,
    ogImage: '/en/tiktok-ip-check/opengraph-image',
  });
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ ip?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const ip = rawIp?.trim() || null;
  return (
    <ToolPage id={id} layout="full">
      <TikTokWorkbench key={ip ?? 'self'} id={id} initial={ip} />
    </ToolPage>
  );
}
