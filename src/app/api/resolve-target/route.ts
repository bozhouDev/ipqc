import { resolvePublicHostnameViaDoh } from '@/lib/server/online-sources';
import {
  checkRateLimit,
  getRateLimitIdentity,
  jsonNoStore,
  validatePublicHostname,
} from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RESOLVE_LIMIT_PER_MIN = 20;
const RESOLVE_WINDOW_MS = 60_000;

export async function GET(request: Request) {
  const callerKey = getRateLimitIdentity(request.headers);
  const rate = checkRateLimit(
    `resolve-target:${callerKey}`,
    RESOLVE_LIMIT_PER_MIN,
    RESOLVE_WINDOW_MS,
  );
  if (!rate.allowed) {
    return jsonNoStore(
      {
        ok: false,
        error: `域名解析请求过于频繁（每分钟最多 ${RESOLVE_LIMIT_PER_MIN} 次），请稍后再试`,
        retryAfterSec: rate.retryAfterSec,
      },
      {
        status: 429,
        headers: { 'Retry-After': String(Math.max(1, rate.retryAfterSec)) },
      },
    );
  }

  const url = new URL(request.url);
  const rawHost = url.searchParams.get('host');
  const validated = validatePublicHostname(rawHost);
  if (!validated.valid) {
    return jsonNoStore(
      { ok: false, error: validated.error },
      { status: 400 },
    );
  }

  const resolved = await resolvePublicHostnameViaDoh(validated.asciiHost, {
    timeoutMs: 2500,
    signal: request.signal,
  });

  if (resolved.upstreamFailed) {
    return jsonNoStore(
      {
        ok: false,
        hostname: validated.asciiHost,
        error: '域名 DoH 解析超时或暂时不可用，请稍后重试',
      },
      { status: 502 },
    );
  }

  const ips = [...resolved.ipv4, ...resolved.ipv6];
  if (ips.length === 0) {
    if (resolved.filteredPrivateCount > 0) {
      return jsonNoStore(
        {
          ok: false,
          hostname: validated.asciiHost,
          error: '该域名仅解析到内网或保留地址，已拦截',
          ipv4: [],
          ipv6: [],
          ips: [],
        },
        { status: 422 },
      );
    }
    return jsonNoStore(
      {
        ok: false,
        hostname: validated.asciiHost,
        error: '未解析到该域名的公网 A / AAAA 记录',
        ipv4: [],
        ipv6: [],
        ips: [],
      },
      { status: 404 },
    );
  }

  return jsonNoStore({
    ok: true,
    hostname: validated.asciiHost,
    primaryIp: resolved.ipv4[0] ?? resolved.ipv6[0],
    ipv4: resolved.ipv4,
    ipv6: resolved.ipv6,
    ips,
    resolver: 'Cloudflare DoH',
    resolvedAt: new Date().toISOString(),
  });
}
