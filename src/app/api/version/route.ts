import fs from 'node:fs';
import path from 'node:path';
import { getCardAggregateMetrics } from '@/lib/card/card-metrics';
import { getDatasetStore } from '@/lib/datasets/store';
import { extractClientIp, jsonNoStore } from '@/lib/server/security';
import type { VersionInfo } from '@/types/ipqc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ExtendedVersionInfo = VersionInfo & {
  features: {
    bgpAdjacency: boolean;
    asnAllocatedDate: boolean;
    dropV6: boolean;
    engineConfigured: boolean;
  };
};

function hasDatasetFile(dataDir: string, fileName: string): boolean {
  try {
    return fs.existsSync(path.join(dataDir, fileName));
  } catch {
    return false;
  }
}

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
  const dataDir = process.env.IPQC_DATA_DIR?.trim() || path.join(process.cwd(), 'data');
  const probeLookup = dsMeta.loaded ? store.lookup('73.158.20.5') : null;

  const bgpAdjacency = Boolean(
    dsMeta.loaded &&
      (Boolean(probeLookup?.bgpAdjacency) ||
        Boolean(dsMeta.sources['bgp-adjacency']?.records) ||
        hasDatasetFile(dataDir, 'bgp-adj.bin')),
  );
  const asnAllocatedDate = Boolean(
    dsMeta.loaded &&
      (Boolean(probeLookup?.asn?.allocatedDate) ||
        Boolean(probeLookup?.asnScale?.allocatedDate) ||
        Boolean(dsMeta.sources['rir-asn-alloc']?.records)),
  );
  const dropV6 = Boolean(
    dsMeta.loaded &&
      (Boolean(dsMeta.sources['spamhaus-dropv6']?.records) ||
        Boolean(dsMeta.sources['spamhaus-drop-v6']?.records) ||
        Boolean(dsMeta.sources['drop-v6']?.records) ||
        hasDatasetFile(dataDir, 'drop-v6.bin')),
  );
  const engineConfigured = Boolean(
    process.env.IPQC_ENGINE_URL?.trim() && process.env.IPQC_ENGINE_SECRET?.trim(),
  );

  const payload: ExtendedVersionInfo = {
    name: 'ipqc',
    version: '0.1.0',
    commit: process.env.APP_BUILD_COMMIT || 'unknown',
    builtAt: process.env.APP_BUILD_TIME || new Date().toISOString(),
    datasets: dsMeta,
    cardMetrics: getCardAggregateMetrics(),
    features: {
      bgpAdjacency,
      asnAllocatedDate,
      dropV6,
      engineConfigured,
    },
  };

  return jsonNoStore(payload);
}
