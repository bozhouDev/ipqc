import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 极轻只读 GET ping 端点（约 25–30 字节 JSON）：
 * - 供「网络体检与提速」进行网页起手首包与连接稳定短请求采样；
 * - 严守零大流量测速红线，绝不承载文件下载/上传测速；
 * - 附带 Timing-Allow-Origin: * 与严格 no-store，避免缓存误判为 0ms。
 */
export async function GET() {
  return NextResponse.json(
    { ok: true, ts: Date.now() },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        'Timing-Allow-Origin': '*',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}
