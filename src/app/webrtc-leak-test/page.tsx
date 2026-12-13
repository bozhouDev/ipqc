import { tools } from '@/lib/tools/catalog';
import { ToolPage, toolMetadata } from '@/components/tools/ToolPage';
import { NetworkTool } from '@/components/tools/NetworkTool';

const id = 'webrtc-leak-test';
export const metadata = toolMetadata(id, tools[id].title, tools[id].intro);

export default function Page() {
  return (
    <ToolPage id={id}>
      <NetworkTool id={id} />
    </ToolPage>
  );
}
