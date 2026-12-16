import { handleReplayRecordRequest } from '@/lib/analytics/replay-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleReplayRecordRequest(request);
}
