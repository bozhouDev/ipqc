import { getRuntimeExperimentsV2Config } from '@/lib/experiments/store';
import { jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 严格只读的运行时 AB 配置下发端点（双向 v1/v2 兼容，闭环关口 A P0-1）：
 * - GET /api/experiments（默认 v1）：始终返回严格 3 项投影，确保旧网页绝不因多出第 4 项触发 fail-closed 撤掉 C1 或常驻广告；
 * - GET /api/experiments?v=2：返回原始磁盘配置 + 服务端确认的 `sourceSchemaVersion: 'v1' | 'v2'`，
 *   绝不在服务端对 3 项旧盘伪补 `home_baseline: off`（仅浏览器本地可降级，管理端/报表/裁决只认原生 v2）；
 * - 配置文件损坏/超限/非法或违反双互斥时返回 503，强制客户端 fail-closed；
 * - 刻意不开放 HTTP PUT 写入（恒返 405）。
 */
export async function GET(request?: Request) {
  let requestedVersion = '1';
  if (request?.url) {
    try {
      const v = new URL(request.url).searchParams.get('v');
      if (v === '2') requestedVersion = '2';
    } catch {
      // ignore invalid URL
    }
  }

  const state = getRuntimeExperimentsV2Config();
  if (state.source === 'corrupt_fallback') {
    return jsonNoStore(
      {
        ok: false,
        error: state.error ?? 'CONFIG_CORRUPT',
        message: '运行时实验配置文件异常，已触发 fail-closed 保护',
      },
      {
        status: 503,
        headers: {
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Experiments-Source': state.source,
          'X-Experiments-Schema-Version': state.sourceSchemaVersion,
        },
      },
    );
  }

  if (requestedVersion === '2') {
    const payload =
      state.sourceSchemaVersion === 'v2' && state.rawV2
        ? { ...state.rawV2, sourceSchemaVersion: 'v2' as const }
        : { ...(state.rawV1!), sourceSchemaVersion: 'v1' as const };
    return jsonNoStore(payload, {
      status: 200,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Experiments-Source': state.source,
        'X-Experiments-Schema-Version': state.sourceSchemaVersion,
      },
    });
  }

  // 默认 v1：始终返回严格 3 项（向后兼容旧网页与旧测试）
  return jsonNoStore(state.rawV1!, {
    status: 200,
    headers: {
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Experiments-Source': state.source,
      'X-Experiments-Schema-Version': 'v1',
    },
  });
}

export async function PUT() {
  return jsonNoStore(
    {
      ok: false,
      error: 'method_not_allowed',
      message:
        '运行时实验配置禁止经 HTTP 写入，请通过受限 SSH 本地原子更新 /opt/ipqc/cache/experiments.json（或 experiments.v2.json）',
    },
    {
      status: 405,
      headers: {
        Allow: 'GET',
      },
    },
  );
}
