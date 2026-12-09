import { getCardAggregateMetrics } from '@/lib/card/card-metrics';
import { getDatasetStore } from '@/lib/datasets/store';
import { extractClientIp, jsonNoStore } from '@/lib/server/security';
import type { VersionInfo } from '@/types/ipqc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  const store = getDatasetStore();

  // 仅允许来自本机回环直连（127.0.0.1 / localhost / [::1]）的 ?reload=1，
  // 供 deploy/update-data.sh 原子切换软链后即时触发热重载并验证新 builtAt，防公网滥用
  if (request) {
    const url = new URL(request.url);
    if (url.searchParams.get('reload') === '1') {
      const host = (request.headers.get('host') || '').toLowerCase();
      const isLoopbackHost =
        host === '127.0.0.1' ||
        host.startsWith('127.0.0.1:') ||
        host === 'localhost' ||
        host.startsWith('localhost:') ||
        host === '[::1]' ||
        host.startsWith('[::1]:');
      const caller = extractClientIp(request.headers);
      const isLoopbackClient =
        caller.detectedVia === 'local-fallback' ||
        caller.parsed.normalized === '127.0.0.1' ||
        caller.parsed.normalized === '::1';
      if (isLoopbackHost && isLoopbackClient) {
        store.forceReload();
      }
    }
  }

  const dsMeta = store.getMetadata();

  const payload: VersionInfo = {
    name: 'ipqc',
    version: '0.1.0',
    commit: process.env.APP_BUILD_COMMIT || 'unknown',
    builtAt: process.env.APP_BUILD_TIME || new Date().toISOString(),
    datasets: dsMeta,
    cardMetrics: getCardAggregateMetrics(),
  };

  return jsonNoStore(payload);
}
