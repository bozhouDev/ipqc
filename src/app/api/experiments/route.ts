import { getRuntimeExperimentsConfig } from '@/lib/experiments/store';
import { jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 严格只读的运行时 AB 配置下发端点：
 * - 统一返回 Cache-Control: no-store 与 X-Robots-Tag: noindex, nofollow
 * - 配置文件损坏/超限/非法时返回 503（而非 200 回退允许展示的内置默认），强制客户端 fail-closed 隐藏推广并停止入组（回应 P0-R2-01）
 * - 刻意不开放 HTTP PUT 写入（恒返 405）
 */
export async function GET() {
  const { config, source, error } = getRuntimeExperimentsConfig();
  if (source === 'corrupt_fallback') {
    return jsonNoStore(
      {
        ok: false,
        error: error ?? 'CONFIG_CORRUPT',
        message: '运行时实验配置文件异常，已触发 fail-closed 保护',
      },
      {
        status: 503,
        headers: {
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Experiments-Source': source,
        },
      },
    );
  }
  return jsonNoStore(config, {
    status: 200,
    headers: {
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Experiments-Source': source,
    },
  });
}

export async function PUT() {
  return jsonNoStore(
    {
      ok: false,
      error: 'method_not_allowed',
      message:
        '运行时实验配置禁止经 HTTP 写入，请通过受限 SSH 本地原子更新 /opt/ipqc/cache/experiments.json',
    },
    {
      status: 405,
      headers: {
        Allow: 'GET',
      },
    },
  );
}
