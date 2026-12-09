import type { CardAggregateMetrics } from '@/types/ipqc';

type CardRateLimitBucketKind = 'ip' | 'referer' | 'global';

interface MutableCardMetrics {
  startedAt: string;
  requests: number;
  rateLimited: number;
  rateLimitedBy: {
    ip: number;
    referer: number;
    global: number;
  };
}

const globalForCardMetrics = globalThis as unknown as {
  __ipqcCardMetrics?: MutableCardMetrics;
};

function ensureMetrics(): MutableCardMetrics {
  if (!globalForCardMetrics.__ipqcCardMetrics) {
    globalForCardMetrics.__ipqcCardMetrics = {
      startedAt: new Date().toISOString(),
      requests: 0,
      rateLimited: 0,
      rateLimitedBy: {
        ip: 0,
        referer: 0,
        global: 0,
      },
    };
  }
  return globalForCardMetrics.__ipqcCardMetrics;
}

/**
 * 零隐私纯聚合计数：仅递增数字计数器，绝不存储任何 IP、Referer 字符串或请求明细。
 */
export function recordCardRequest(): void {
  ensureMetrics().requests += 1;
}

export function recordCardRateLimit(kind: CardRateLimitBucketKind): void {
  const m = ensureMetrics();
  m.rateLimited += 1;
  m.rateLimitedBy[kind] += 1;
}

export function getCardAggregateMetrics(): CardAggregateMetrics {
  const m = ensureMetrics();
  return {
    startedAt: m.startedAt,
    requests: m.requests,
    rateLimited: m.rateLimited,
    rateLimitedBy: {
      ip: m.rateLimitedBy.ip,
      referer: m.rateLimitedBy.referer,
      global: m.rateLimitedBy.global,
    },
  };
}

/** 仅用于单测重置进程内聚合计数器 */
export function resetCardAggregateMetrics(): void {
  globalForCardMetrics.__ipqcCardMetrics = {
    startedAt: new Date().toISOString(),
    requests: 0,
    rateLimited: 0,
    rateLimitedBy: {
      ip: 0,
      referer: 0,
      global: 0,
    },
  };
}
