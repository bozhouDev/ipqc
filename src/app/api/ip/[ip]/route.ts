import { parseIp } from '@/lib/datasets/ip-utils';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  checkRateLimit,
  getRateLimitIdentity,
  jsonNoStore,
} from '@/lib/server/security';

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

  const callerKey = getRateLimitIdentity(request.headers);
  const generalLimit = checkRateLimit(`api:ip:${callerKey}`, 120, 60_000);
  if (!generalLimit.allowed) {
    return jsonNoStore(
      { error: '请求过于频繁，请稍后再试', retryAfterSec: generalLimit.retryAfterSec },
      { status: 429, headers: { 'Retry-After': String(generalLimit.retryAfterSec) } }
    );
  }

  if (refresh) {
    const refreshLimit = checkRateLimit(`api:ip:refresh:${callerKey}`, 5, 60_000);
    if (!refreshLimit.allowed) {
      return jsonNoStore(
        {
          error: '单 IP 强制刷新频率超限（每分钟最多 5 次），请稍后再试',
          retryAfterSec: refreshLimit.retryAfterSec,
        },
        { status: 429, headers: { 'Retry-After': String(refreshLimit.retryAfterSec) } }
      );
    }
  }

  const report = await queryIpReport(parsed, {
    refresh,
    offlineOnly,
    includeFeedbackToken: true,
  });

  if (!report) {
    return jsonNoStore({ error: '无法评估该 IP 地址' }, { status: 400 });
  }

  return jsonNoStore(report);
}
