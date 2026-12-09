import { NextResponse } from 'next/server';
import {
  recordCardRateLimit,
  recordCardRequest,
} from '@/lib/card/card-metrics';
import {
  getFallbackCardSvg,
  parseCardOptions,
  renderPrivateIpCardSvg,
  renderVisitorCardSvg,
} from '@/lib/card/render-card-svg';
import { queryIpReport } from '@/lib/server/ip-service';
import {
  checkRateLimit,
  extractClientIp,
  getRateLimitIdentity,
  isRateLimitExceeded,
} from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_URL_LENGTH = 256;
const RATE_WINDOW_MS = 60_000;
const IP_RATE_LIMIT = 30;
const REFERER_RATE_LIMIT = 180;
const GLOBAL_RATE_LIMIT = 600;

const FIRST_PARTY_HOSTS = new Set(['ipqc.cc', 'www.ipqc.cc', 'localhost', '127.0.0.1']);

const CARD_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

function extractExternalRefererHost(headers: Headers): string | null {
  const raw = headers.get('referer')?.trim();
  if (!raw || raw.length > 512) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || FIRST_PARTY_HOSTS.has(host)) return null;
    return host;
  } catch {
    return null;
  }
}

function buildSvgResponse(
  svg: string,
  opts: {
    headOnly?: boolean;
    fallbackReason?: string;
  } = {},
): NextResponse {
  const headers = new Headers();
  headers.set('Content-Type', 'image/svg+xml; charset=utf-8');
  headers.set('Cache-Control', 'private, max-age=60, must-revalidate');
  headers.set('CDN-Cache-Control', 'no-store');
  headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  headers.set('Content-Security-Policy', CARD_CSP);
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (opts.fallbackReason) {
    headers.set('X-IPQC-Card-Fallback', opts.fallbackReason);
  }
  return new NextResponse(opts.headOnly ? null : svg, {
    status: 200,
    headers,
  });
}

async function handleCardRequest(
  request: Request,
  headOnly: boolean,
): Promise<NextResponse> {
  recordCardRequest();

  // 第 4 重防护：URL 总长 <= 256 字节；超长直接返回预置静态占位 SVG，不解析恶意超长参数
  if (request.url.length > MAX_URL_LENGTH) {
    return buildSvgResponse(getFallbackCardSvg('standard', 'auto'), {
      headOnly,
      fallbackReason: 'url-too-long',
    });
  }

  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    return buildSvgResponse(getFallbackCardSvg('standard', 'auto'), {
      headOnly,
      fallbackReason: 'invalid-url',
    });
  }

  const options = parseCardOptions(searchParams);

  // 第 0 重：只读预检全站总熔断（600 req / 60s）
  // 一旦全站已熔断，直接 O(1) 返回静态占位 SVG，不再写入新的 card-ip / card-ref 内存桶键
  if (isRateLimitExceeded('card-global', GLOBAL_RATE_LIMIT, RATE_WINDOW_MS)) {
    recordCardRateLimit('global');
    return buildSvgResponse(getFallbackCardSvg(options.size, options.theme), {
      headOnly,
      fallbackReason: 'rate-limited',
    });
  }

  // 第 1 重：单 IP / IPv6 /64 限流（30 req / 60s）
  const ipIdentity = getRateLimitIdentity(request.headers);
  const ipLimit = checkRateLimit(
    `card-ip:${ipIdentity}`,
    IP_RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!ipLimit.allowed) {
    recordCardRateLimit('ip');
    return buildSvgResponse(getFallbackCardSvg(options.size, options.theme), {
      headOnly,
      fallbackReason: 'rate-limited',
    });
  }

  // 第 2 重：单外站 Referer 域限流（180 req / 60s；同域 ipqc.cc 不走此桶）
  const externalRefererHost = extractExternalRefererHost(request.headers);
  if (externalRefererHost) {
    const refLimit = checkRateLimit(
      `card-ref:${externalRefererHost}`,
      REFERER_RATE_LIMIT,
      RATE_WINDOW_MS,
    );
    if (!refLimit.allowed) {
      recordCardRateLimit('referer');
      return buildSvgResponse(getFallbackCardSvg(options.size, options.theme), {
        headOnly,
        fallbackReason: 'rate-limited',
      });
    }
  }

  // 第 3 重：全站总熔断（600 req / 60s）
  const globalLimit = checkRateLimit(
    'card-global',
    GLOBAL_RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!globalLimit.allowed) {
    recordCardRateLimit('global');
    return buildSvgResponse(getFallbackCardSvg(options.size, options.theme), {
      headOnly,
      fallbackReason: 'rate-limited',
    });
  }

  // 严格只读取当前访客出口 IP，绝不接受 ?ip= 查询指定任意 IP
  const { parsed } = extractClientIp(request.headers);

  if (parsed.isPrivate || parsed.isBogon) {
    return buildSvgResponse(renderPrivateIpCardSvg(options), { headOnly });
  }

  // 纯内存离线引擎查询（1ms，零外部请求，零 StorageService 写入）
  const report = await queryIpReport(parsed, { offlineOnly: true });
  if (!report) {
    return buildSvgResponse(getFallbackCardSvg(options.size, options.theme), {
      headOnly,
      fallbackReason: 'unavailable',
    });
  }

  const svg = renderVisitorCardSvg(report, parsed, options);
  return buildSvgResponse(svg, { headOnly });
}

export async function GET(request: Request) {
  return handleCardRequest(request, false);
}

export async function HEAD(request: Request) {
  return handleCardRequest(request, true);
}

function methodNotAllowed() {
  return new NextResponse('Method Not Allowed', {
    status: 405,
    headers: {
      Allow: 'GET, HEAD',
      'X-Robots-Tag': 'noindex, nofollow',
      'Cache-Control': 'no-store',
      'CDN-Cache-Control': 'no-store',
      'Cloudflare-CDN-Cache-Control': 'no-store',
    },
  });
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const DELETE = methodNotAllowed;
export const PATCH = methodNotAllowed;
