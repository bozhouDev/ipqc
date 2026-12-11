import { handleCliTextRequest } from '@/lib/server/cli-text-handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleCliTextRequest(request, 'en');
}
