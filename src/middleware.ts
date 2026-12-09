import { NextResponse, type NextRequest } from 'next/server';

const CLI_USER_AGENT_RE =
  /^(curl|wget|httpie|xh|fetch|lwp-request|libwww-perl|python-requests|go-http-client|aria2|powershell|invoke-webrequest)/i;

function isCliClient(request: NextRequest): boolean {
  const ua = request.headers.get('user-agent')?.trim() || '';
  const accept = request.headers.get('accept') || '';
  // 浏览器或显式请求 HTML 的客户端始终走网页
  if (accept.includes('text/html') && !CLI_USER_AGENT_RE.test(ua)) {
    return false;
  }
  return CLI_USER_AGENT_RE.test(ua);
}

export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  // 1. curl / wget / HTTPie 访问 `/` 或 `/cli` 的路由重写由 next.config.ts beforeFiles
  //    以纯相对路径 /api/cli-text 完成；此处补充响应头防缓存与 UA 协商标识
  if ((pathname === '/' || pathname === '/cli') && isCliClient(request)) {
    const res = NextResponse.next();
    res.headers.set('Vary', 'User-Agent');
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res;
  }

  // 2. 查指定 IP（/?ip=x.x.x.x）在响应头同步加 noindex，配合页面 metadata 防止程序化收录
  if (pathname === '/' && searchParams.has('ip')) {
    const res = NextResponse.next();
    res.headers.set('X-Robots-Tag', 'noindex, follow');
    res.headers.set('Vary', 'User-Agent');
    return res;
  }

  // 3. `/cli` 页面禁 CDN 缓存防止联动串号
  if (pathname === '/cli') {
    const res = NextResponse.next();
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('Vary', 'User-Agent');
    return res;
  }

  const res = NextResponse.next();
  res.headers.set('Vary', 'User-Agent');
  return res;
}

export const config = {
  matcher: ['/', '/cli'],
};
