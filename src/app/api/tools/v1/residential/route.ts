import { handleToolRequest } from '@/lib/server/tools-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleToolRequest(request, 'residential');
}
