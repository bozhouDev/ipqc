import { NextResponse, type NextRequest } from 'next/server';

const CLI_USER_AGENT_RE = /^(curl|wget|httpie|xh)(?:\/|\s|$)/i;

const CRAWLER_OR_BROWSER_RE =
  /Googlebot|Bingbot|Google-InspectionTool|AdsBot-Google|Baiduspider|YandexBot|DuckDuckBot|Slurp|Sogou|ChatGPT-User|OAI-SearchBot|ClaudeBot|PerplexityBot|Meta-ExternalFetcher|facebookexternalhit|Twitterbot|LinkedInBot|TelegramBot|WhatsApp|Slackbot|Discordbot|Applebot|Mozilla\/5\.0/;

function isCliClient(request: NextRequest): boolean {
  const ua = request.headers.get('user-agent')?.trim() || '';
  const accept = request.headers.get('accept') || '';
  if (CRAWLER_OR_BROWSER_RE.test(ua)) {
    return false;
  }
  // 浏览器或显式请求 HTML 的客户端始终走网页
  if (accept.includes('text/html') && !CLI_USER_AGENT_RE.test(ua)) {
    return false;
  }
  return CLI_USER_AGENT_RE.test(ua);
}

export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const res = NextResponse.next();
  res.headers.set('Vary', 'User-Agent');

  // 1. 全站带 ?ip= 的查询态参数页在响应头统一加 noindex, follow，与页面 metadata 形成双保险
  if (searchParams.has('ip')) {
    res.headers.set('X-Robots-Tag', 'noindex, follow');
  }

  // 2. curl / wget / HTTPie / xh 访问 `/` 或 `/cli` 的路由重写由 next.config.ts beforeFiles
  //    以纯相对路径 /api/cli-text 完成；此处补充响应头防缓存与 UA 协商标识
  if ((pathname === '/' || pathname === '/cli') && isCliClient(request)) {
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res;
  }

  // 3. `/cli` 页面禁 CDN 缓存防止联动串号
  if (pathname === '/cli') {
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  return res;
}

export const config = {
  matcher: ['/', '/claude', '/chatgpt', '/gemini', '/cli', '/corrections'],
};
