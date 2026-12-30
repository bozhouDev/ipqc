import { PROMO_AB_SCHEMA_VERSION } from '@/lib/experiments/promo-ab-schema';
import { getPromoAbV3Config } from '@/lib/experiments/promo-ab-store';
import { jsonNoStore } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 严格只读的独立商业变现实验 v3 配置端点（与 /api/experiments v1/v2 完全隔离）：
 * - GET /api/experiments/promo-ab：仅下发 promo-ab-v3 快照；
 * - 损坏或 baseV2Version 错配时仅返回 503，客户端静默降级为常驻基线，绝不破坏 v1/v2 与 L1；
 * - 禁止 HTTP PUT 写入（恒返 405）。
 */
export async function GET() {
  const state = getPromoAbV3Config();
  if (state.source === 'corrupt_fallback' || !state.config) {
    return jsonNoStore(
      {
        ok: false,
        protocolVersion: PROMO_AB_SCHEMA_VERSION,
        source: 'corrupt_fallback',
        error: state.error ?? 'PROMO_AB_V3_CORRUPT',
        message: '商业变现实验 v3 配置异常，已独立降级常驻基线',
      },
      {
        status: 503,
        headers: {
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Promo-Ab-Source': 'corrupt_fallback',
          'X-Promo-Ab-Protocol': PROMO_AB_SCHEMA_VERSION,
        },
      },
    );
  }

  return jsonNoStore(
    {
      ok: true,
      protocolVersion: PROMO_AB_SCHEMA_VERSION,
      source: state.source,
      baseV2Version: state.baseV2Version,
      config: state.config,
    },
    {
      status: 200,
      headers: {
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Promo-Ab-Source': state.source,
        'X-Promo-Ab-Protocol': PROMO_AB_SCHEMA_VERSION,
      },
    },
  );
}

export async function PUT() {
  return jsonNoStore(
    {
      ok: false,
      error: 'method_not_allowed',
      message: '商业变现实验 v3 配置禁止经 HTTP 写入，请通过受控本地脚本原子更新 experiments.promo-ab.v3.json',
    },
    {
      status: 405,
      headers: {
        Allow: 'GET',
      },
    },
  );
}
