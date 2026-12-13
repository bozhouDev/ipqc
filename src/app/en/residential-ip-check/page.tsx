import { tools } from '@/lib/tools/catalog';
import { ToolPage, toolMetadata } from '@/components/tools/ToolPage';
import { AddressTool } from '@/components/tools/AddressTool';

const id = 'en/residential-ip-check';
export const metadata = toolMetadata(id, tools[id].title, tools[id].intro);

export default async function Page({ searchParams }: { searchParams: Promise<{ ip?: string }> }) {
  const { ip } = await searchParams;
  return (
    <ToolPage id={id}>
      <AddressTool key={ip ?? 'self'} id={id} initial={ip ?? null} />
    </ToolPage>
  );
}
