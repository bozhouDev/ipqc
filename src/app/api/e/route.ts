import { handleUmamiProxyRequest } from '@/lib/analytics/proxy-handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleUmamiProxyRequest(request);
}
