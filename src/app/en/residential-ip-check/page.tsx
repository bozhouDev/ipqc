import type { Metadata } from 'next';
import { ToolPage, toolPageMetadata } from '@/components/tools/ToolPage';
import { AddressTool } from '@/components/tools/AddressTool';

const id = 'en/residential-ip-check';

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ ip?: string | string[] }>;
}): Promise<Metadata> {
  const params = await searchParams;
  const rawIp = Array.isArray(params.ip) ? params.ip[0] : params.ip;
  const hasIp = Boolean(rawIp && rawIp.trim().length > 0);
  return toolPageMetadata(id, { noindex: hasIp });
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
    <ToolPage id={id}>
      <AddressTool key={ip ?? 'self'} id={id} initial={ip} />
    </ToolPage>
  );
}
