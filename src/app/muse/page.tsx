import type { Metadata } from 'next';
import { ToolPage, toolPageMetadata } from '@/components/tools/ToolPage';
import { MuseWorkbench } from '@/components/tools/MuseWorkbench';

const id = 'muse';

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
    ogImage: '/muse/opengraph-image',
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
      <MuseWorkbench key={ip ?? 'self'} initial={ip} />
    </ToolPage>
  );
}
