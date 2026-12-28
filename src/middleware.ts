import { NextResponse, type NextRequest } from 'next/server';
import { parseIp } from '@/lib/datasets/ip-utils';

const CLI_USER_AGENT_RE = /^(?:curl|wget|httpie|xh)(?:\/|\s|$)/i;

const CRAWLER_OR_BROWSER_RE =
  /Googlebot|Bingbot|Google-InspectionTool|AdsBot-Google|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|ChatGPT-User|OAI-SearchBot|ClaudeBot|PerplexityBot|Meta-ExternalFetcher|facebookexternalhit|Twitterbot|LinkedInBot|TelegramBot|WhatsApp|Slackbot|Discordbot|Applebot|Mozilla\/5\.0/;

function isCliClient(request: NextRequest): boolean {
  const ua = request.headers.get('user-agent')?.trim() || '';
  if (!ua || CRAWLER_OR_BROWSER_RE.test(ua)) {
    return false;
  }
  return CLI_USER_AGENT_RE.test(ua);
}

/**
 * 严格解析 URL ?ip= 查询参数：
 * - 仅放行纯 IPv4/IPv6 或可唯一归一的 host:port / [ipv6]:port
 * - 绝不从 vless:// 等节点链接或含 @/?# 凭据碎片中提取 IP，直接返回 null 交由 302 剥离
 */
function parseUrlIpQueryParam(
  raw: string,
): { ip: string; needsRedirect: boolean } | null {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 96 ||
    trimmed.includes('://') ||
    /[\s@/?#]/.test(trimmed)
  ) {
    return null;
  }

  const direct = parseIp(trimmed);
  if (direct) {
    return {
      ip: direct.normalized,
      needsRedirect: direct.normalized !== raw,
    };
  }

  const v6Bracket = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/.exec(trimmed);
  if (v6Bracket) {
    if (v6Bracket[2]) {
      const port = Number(v6Bracket[2]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    }
    const parsed = parseIp(v6Bracket[1]);
    if (parsed && parsed.version === 6) {
      return { ip: parsed.normalized, needsRedirect: true };
    }
    return null;
  }

  const v4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(trimmed);
  if (v4Port) {
    const port = Number(v4Port[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const parsed = parseIp(v4Port[1]);
    if (parsed && parsed.version === 4) {
      return { ip: parsed.normalized, needsRedirect: true };
    }
    return null;
  }

  return null;
}

function buildSanitizeRedirect(redirectUrl: URL): NextResponse {
  const redirectRes = NextResponse.redirect(redirectUrl, 302);
  redirectRes.headers.set('Vary', 'User-Agent');
  redirectRes.headers.set('Cache-Control', 'private, no-store');
  redirectRes.headers.set('Referrer-Policy', 'no-referrer');
  redirectRes.headers.set('X-Robots-Tag', 'noindex, follow');
  return redirectRes;
}

/** 已观察到的误拼入口：只匹配精确路径，目标始终使用站内常量。 */
export function getLegacyEntryRedirect(pathname: string): string | null {
  let decodedPathname = pathname;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    // 无效转义不属于已知误拼入口，继续按原路径处理。
  }

  if (decodedPathname === '/（IPQC') return '/';
  if (
    decodedPathname === '/Claude' ||
    decodedPathname === '/CLAUDE' ||
    decodedPathname === '/cdlaude'
  ) {
    return '/claude';
  }
  return null;
}

export function withLocaleHeader(request: NextRequest): Headers {
  const requestHeaders = new Headers(request.headers);
  const { pathname } = request.nextUrl;
  requestHeaders.set(
    'x-ipqc-locale',
    pathname === '/en' || pathname.startsWith('/en/') ? 'en' : 'zh-CN',
  );
  return requestHeaders;
}

export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  const legacyDestination = getLegacyEntryRedirect(pathname);
  if (legacyDestination) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = legacyDestination;
    return NextResponse.redirect(redirectUrl, 308);
  }

  // 1. curl / wget / HTTPie / xh 访问 `/`、`/cli` 或 `/en` 的路由重写由 next.config.ts beforeFiles
  //    以纯相对路径 /api/cli-text 完成；此处放行并补充防缓存与 UA 协商头，由 /api/cli-text 统一处理报错
  if ((pathname === '/' || pathname === '/cli' || pathname === '/en') && isCliClient(request)) {
    const cliRes = NextResponse.next({
      request: { headers: withLocaleHeader(request) },
    });
    cliRes.headers.set('Vary', 'User-Agent');
    cliRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    if (
      searchParams.has('ip') ||
      searchParams.has('rejected') ||
      searchParams.has('m') ||
      searchParams.has('t')
    ) {
      cliRes.headers.set('X-Robots-Tag', 'noindex, follow');
    }
    return cliRes;
  }

  // 2. 非 CLI 的 HTML / RSC 请求若携带无效、含凭据 URI、重复或非规范 ?ip= 参数，
  //    在 App Router SSR 之前直接 302 清洗，确保敏感串绝不进入 HTML 或 Flight Payload
  if (searchParams.has('ip')) {
    const allIps = searchParams.getAll('ip');
    const parsed = allIps.length === 1 ? parseUrlIpQueryParam(allIps[0]) : null;
    const isAiDedicatedPath =
      pathname === '/claude' ||
      pathname === '/en/claude' ||
      pathname === '/chatgpt' ||
      pathname === '/codex' ||
      pathname === '/gemini';

    if (!parsed) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.searchParams.delete('ip');
      if (isAiDedicatedPath) {
        redirectUrl.searchParams.set('rejected', '1');
      }
      return buildSanitizeRedirect(redirectUrl);
    }

    if (parsed.needsRedirect) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.searchParams.set('ip', parsed.ip);
      return buildSanitizeRedirect(redirectUrl);
    }
  }

  const res = NextResponse.next({
    request: { headers: withLocaleHeader(request) },
  });
  res.headers.set('Vary', 'User-Agent');

  // 3. 全站带 ?ip= 或 ?rejected= 的查询态参数页在响应头统一加 noindex, follow，与页面 metadata 形成双保险
  if (searchParams.has('ip') || searchParams.has('rejected')) {
    res.headers.set('X-Robots-Tag', 'noindex, follow');
  }

  // 4. `/cli` 页面禁 CDN 缓存防止联动串号；带 ?m= 手机同步令牌时补加 noindex
  if (pathname === '/cli') {
    res.headers.set('Cache-Control', 'no-store');
    if (searchParams.has('m') || searchParams.has('t')) {
      res.headers.set('X-Robots-Tag', 'noindex, follow');
    }
    return res;
  }

  // 5. `/en/claude` 携带 ?m= 或 ?t= 联动同步令牌时禁缓存并输出 noindex；常规 GET /en/claude 保持可索引
  if (pathname === '/en/claude' && (searchParams.has('m') || searchParams.has('t'))) {
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex, follow');
    return res;
  }

  return res;
}

export const config = {
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|manifest.webmanifest).*)',
  ],
};
