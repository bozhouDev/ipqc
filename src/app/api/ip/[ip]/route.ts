import { parseIp } from '@/lib/datasets/ip-utils';
import { checkHeavyHttpAccess } from '@/lib/server/heavy-guard';
import { queryIpReport } from '@/lib/server/ip-service';
import { extractClientIp, jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ ip: string }> }
) {
  const { ip: rawParam } = await context.params;
  let decoded = rawParam;
  try {
    decoded = decodeURIComponent(rawParam);
  } catch {
    return jsonNoStore({ error: 'IP 参数编码无效' }, { status: 400 });
  }

  const parsed = parseIp(decoded);
  if (!parsed) {
    return jsonNoStore(
      { error: `无效的 IP 地址：${decoded}，请输入合法的 IPv4 或 IPv6 地址` },
      { status: 400 }
    );
  }

  const url = new URL(request.url);
  const refresh = url.searchParams.get('refresh') === '1';
  const offlineOnly = url.searchParams.get('offline') === '1';

  const guard = checkHeavyHttpAccess(request.headers, { refresh, offlineOnly });
  if (!guard.allowed) {
    return jsonNoStore(
      { error: guard.error, retryAfterSec: guard.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, guard.retryAfterSec)) } }
    );
  }

  const clientIp = extractClientIp(request.headers).parsed;
  const modeParam = url.searchParams.get('mode')?.trim().toLowerCase();
  const callClass =
    (!clientIp.isPrivate && clientIp.normalized === parsed.normalized) ||
    (clientIp.isPrivate && modeParam === 'self')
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
    return jsonNoStore({ error: '无法评估该 IP 地址' }, { status: 400 });
  }

  return jsonNoStore(report);
}
