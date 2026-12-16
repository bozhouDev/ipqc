import { handleReplayConfigRequest } from '@/lib/analytics/replay-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ websiteId: string }> },
) {
  const { websiteId } = await context.params;
  return handleReplayConfigRequest(request, websiteId);
}
