import { ToolPage, toolPageMetadata } from '@/components/tools/ToolPage';
import { NetworkTool } from '@/components/tools/NetworkTool';

const id = 'ip-outbound-test';
export const metadata = toolPageMetadata(id);

export default function Page() {
  return (
    <ToolPage id={id}>
      <NetworkTool id={id} />
    </ToolPage>
  );
}
