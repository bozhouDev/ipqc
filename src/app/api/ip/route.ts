import { parseIp } from '@/lib/datasets/ip-utils';
import { checkHeavyHttpAccess } from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  extractClientIp,
  jsonNoStore,
} from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const ipParam = url.searchParams.get('ip')?.trim();
  const refresh = url.searchParams.get('refresh') === '1';
  const offlineOnly = url.searchParams.get('offline') === '1';

  const guard = checkHeavyHttpAccess(request.headers, { refresh });
  if (!guard.allowed) {
    return jsonNoStore(
      { error: guard.error, retryAfterSec: guard.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(guard.retryAfterSec) } }
    );
  }

  const clientIp = extractClientIp(request.headers).parsed;
  const parsed = ipParam ? parseIp(ipParam) : clientIp;
  if (!parsed) {
    return jsonNoStore(
      { error: 'IP 地址格式无效，请输入合法的 IPv4 或 IPv6 地址' },
      { status: 400 }
    );
  }

  const callClass =
    !ipParam || (!clientIp.isPrivate && clientIp.normalized === parsed.normalized)
      ? 'self_check'
      : 'ip_lookup';

  const report = await queryIpReport(parsed, {
    refresh,
    offlineOnly,
    includeFeedbackToken: true,
    callClass,
    signal: request.signal,
  });

  if (!report) {
    return jsonNoStore({ error: '无法解析目标 IP 地址' }, { status: 400 });
  }

  return jsonNoStore(report);
}
