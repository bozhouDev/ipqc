import { getClaudeServiceStatus } from '@/lib/server/claude-status';
import { jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/claude-status
 *
 * 由本站服务端代理拉取固定地址 https://status.claude.com/api/v2/summary.json，
 * 不转发任何访客请求头、Cookie 或 IP；单实例内带 60 秒内存缓存与并发合并（含失败 60 秒冷却）。
 */
export async function GET() {
  const payload = await getClaudeServiceStatus();
  return jsonNoStore(payload);
}
