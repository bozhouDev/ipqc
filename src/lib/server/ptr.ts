/**
 * 专用 Cloudflare DoH PTR + FCrDNS（正向 A/AAAA 回验）查询器。
 *
 * 与 DNSBL 模块完全隔离：支持 IPv4 (in-addr.arpa) 与 IPv6 (ip6.arpa)，
 * 区分 found / nxdomain / error / not_queried 四种状态，并按完整单 IP 缓存。
 */

import {
  getPtrCacheKey,
  ipToReverseArpaName,
  parseIp,
  type ParsedIp,
} from '@/lib/datasets/ip-utils';
import { getStorage, type PtrCacheRecord } from '@/lib/server/storage';
import {
  extractPtrKeywordHits,
  extractPtrTemplate,
} from '@/lib/server/ptr-template';
import type { PtrInfo, PtrStatus } from '@/types/ipqc';

const USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';
const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const DEFAULT_PTR_TIMEOUT_MS = 2400;
const MIN_FOUND_TTL_SEC = 300;
const MAX_FOUND_TTL_SEC = 24 * 3600;
const NXDOMAIN_TTL_SEC = 6 * 3600;

interface DohAnswer {
  type?: number;
  TTL?: number;
  data?: string;
}

interface DohJsonResponse {
  Status?: number;
  Answer?: DohAnswer[];
}

export interface QueryPtrOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export type PtrForwardStatus = 'confirmed' | 'mismatch' | 'error';

export interface PtrQueryResult {
  status: PtrStatus;
  hostname: string | null;
  forwardConfirmed: boolean;
  forwardStatus?: PtrForwardStatus;
  ttlSec: number;
  queriedAt: string;
  source: string;
}

export function normalizePtrHostname(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (!cleaned || /\s/.test(cleaned) || cleaned.length > 253) return null;
  return cleaned;
}

async function fetchDohJson(
  name: string,
  rrType: number,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  externalSignal?: AbortSignal,
): Promise<DohJsonResponse | null> {
  if (timeoutMs <= 0 || externalSignal?.aborted) return null;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer === 'object' && 'unref' in timer) {
    timer.unref();
  }
  try {
    const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${rrType}`;
    const abortPromise = new Promise<null>((resolve) => {
      if (controller.signal.aborted) {
        resolve(null);
        return;
      }
      controller.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    const fetchPromise = Promise.resolve()
      .then(() =>
        fetchImpl(url, {
          signal: controller.signal,
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/dns-json',
          },
          cache: 'no-store',
        }),
      )
      .catch(() => null);

    const res = await Promise.race([fetchPromise, abortPromise]);
    if (!res || !res.ok) return null;
    const jsonPromise = Promise.resolve()
      .then(() => res.json() as Promise<DohJsonResponse>)
      .catch(() => null);
    return await Promise.race([jsonPromise, abortPromise]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function clampTtl(rawTtl: number | undefined, fallback: number): number {
  if (typeof rawTtl !== 'number' || !Number.isFinite(rawTtl) || rawTtl <= 0) {
    return fallback;
  }
  return Math.max(MIN_FOUND_TTL_SEC, Math.min(MAX_FOUND_TTL_SEC, Math.round(rawTtl)));
}

/**
 * 经 Cloudflare DoH 查询单 IP 的 PTR 记录，并在命中时执行正向 A/AAAA 回验（FCrDNS）。
 */
export async function queryPtrViaDoh(
  parsed: ParsedIp,
  options: QueryPtrOptions = {},
): Promise<PtrQueryResult> {
  const queriedAt = new Date().toISOString();
  const source = 'Cloudflare DoH PTR';

  if (parsed.isPrivate || parsed.isBogon) {
    return {
      status: 'not_queried',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: 0,
      queriedAt,
      source,
    };
  }

  const arpaName = ipToReverseArpaName(parsed);
  if (!arpaName) {
    return {
      status: 'error',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: 0,
      queriedAt,
      source,
    };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rawTimeout = options.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : DEFAULT_PTR_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  // 大预算下限制首跳 PTR 上限（~65% 且 >=1500ms），避免慢 PTR 吃光正向 A/AAAA 回验时间；紧缩预算按原始 timeoutMs 执行
  const ptrLookupTimeoutMs =
    timeoutMs >= 2000
      ? Math.min(timeoutMs, Math.max(1500, Math.round(timeoutMs * 0.65)))
      : timeoutMs;

  const ptrJson = await fetchDohJson(
    arpaName,
    12,
    ptrLookupTimeoutMs,
    fetchImpl,
    options.signal,
  );
  if (!ptrJson || typeof ptrJson.Status !== 'number') {
    return {
      status: 'error',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: 0,
      queriedAt,
      source,
    };
  }

  if (ptrJson.Status === 3) {
    return {
      status: 'nxdomain',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: NXDOMAIN_TTL_SEC,
      queriedAt,
      source,
    };
  }

  if (ptrJson.Status !== 0) {
    return {
      status: 'error',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: 0,
      queriedAt,
      source,
    };
  }

  const ptrAnswer = Array.isArray(ptrJson.Answer)
    ? ptrJson.Answer.find((a) => a.type === 12 && normalizePtrHostname(a.data))
    : undefined;
  const hostname = normalizePtrHostname(ptrAnswer?.data);

  if (!hostname) {
    // Status === 0 且无 PTR Answer（NODATA）等价于确认无 PTR 记录
    return {
      status: 'nxdomain',
      hostname: null,
      forwardConfirmed: false,
      ttlSec: NXDOMAIN_TTL_SEC,
      queriedAt,
      source,
    };
  }

  const ptrTtlSec = clampTtl(ptrAnswer?.TTL, 6 * 3600);
  const remainingMs = deadline - Date.now();
  let forwardConfirmed = false;
  let forwardStatus: PtrForwardStatus = 'error';

  // 常规预算（>=500ms）且未被外部取消时，确保第二步正向回验至少获得合理时间窗口
  const minForwardBudgetMs =
    timeoutMs >= 500 ? Math.min(1100, Math.round(timeoutMs * 0.6)) : 0;
  const forwardTimeoutMs = Math.max(remainingMs, minForwardBudgetMs);

  if (!options.signal?.aborted && forwardTimeoutMs > 20) {
    const fwdType = parsed.version === 4 ? 1 : 28;
    const fwdJson = await fetchDohJson(
      hostname,
      fwdType,
      forwardTimeoutMs,
      fetchImpl,
      options.signal,
    );
    if (fwdJson && typeof fwdJson.Status === 'number') {
      if (fwdJson.Status === 0) {
        const answers = Array.isArray(fwdJson.Answer) ? fwdJson.Answer : [];
        forwardConfirmed = answers.some((ans) => {
          if (ans.type !== fwdType || typeof ans.data !== 'string') return false;
          const resolved = parseIp(ans.data);
          return Boolean(resolved && resolved.normalized === parsed.normalized);
        });
        forwardStatus = forwardConfirmed ? 'confirmed' : 'mismatch';
      } else if (fwdJson.Status === 3) {
        forwardConfirmed = false;
        forwardStatus = 'mismatch';
      } else {
        forwardConfirmed = false;
        forwardStatus = 'error';
      }
    }
  }

  return {
    status: 'found',
    hostname,
    forwardConfirmed,
    forwardStatus,
    ttlSec: forwardStatus === 'error' ? 0 : ptrTtlSec,
    queriedAt,
    source,
  };
}

export function enrichPtrMetadata(
  ptr: PtrInfo,
  parsed: ParsedIp,
  options: { asn?: number | null; ownershipVerified?: boolean } = {},
): PtrInfo {
  if (ptr.status !== 'found' || !ptr.hostname) {
    return ptr;
  }
  const template = extractPtrTemplate({
    ip: parsed.normalized,
    version: parsed.version,
    hostname: ptr.hostname,
    asn: options.asn,
    forwardConfirmed: ptr.forwardConfirmed,
    ownershipVerified: options.ownershipVerified ?? ptr.ownershipVerified,
  });
  const keywordHits = extractPtrKeywordHits(ptr.hostname);
  return {
    ...ptr,
    template,
    keywordHits,
  };
}

export function isLegacyUnverifiedPtrCacheRecord(
  record: PtrCacheRecord | null | undefined,
): boolean {
  return Boolean(
    record &&
      record.status === 'found' &&
      !record.forwardConfirmed &&
      !record.forwardStatus,
  );
}

export async function lookupPtrWithCache(
  parsed: ParsedIp,
  options: {
    refresh?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    storage?: ReturnType<typeof getStorage>;
    signal?: AbortSignal;
    asn?: number | null;
    ownershipVerified?: boolean;
  } = {},
): Promise<{ ptr: PtrInfo; cacheHit: boolean }> {
  const storage = options.storage ?? getStorage();
  const ptrKey = getPtrCacheKey(parsed);

  if (parsed.isPrivate || parsed.isBogon) {
    return {
      ptr: {
        status: 'not_queried',
        hostname: null,
        forwardConfirmed: false,
        ownershipVerified: false,
      },
      cacheHit: false,
    };
  }

  if (options.refresh) {
    await storage.deletePtrCache(ptrKey);
  } else {
    const cached = await storage.getPtrCache(ptrKey);
    const isLegacyUnverifiedFound = isLegacyUnverifiedPtrCacheRecord(cached);
    if (cached && !isLegacyUnverifiedFound) {
      const ptr = enrichPtrMetadata(
        {
          status: cached.status,
          hostname: cached.hostname,
          forwardConfirmed: cached.forwardConfirmed,
          ownershipVerified: false,
          queriedAt: cached.queriedAt,
          source: 'Cloudflare DoH PTR',
        },
        parsed,
        { asn: options.asn, ownershipVerified: options.ownershipVerified },
      );
      return {
        ptr,
        cacheHit: true,
      };
    }
    if (isLegacyUnverifiedFound) {
      await storage.deletePtrCache(ptrKey);
    }
  }

  const live = await queryPtrViaDoh(parsed, {
    timeoutMs: options.timeoutMs ?? DEFAULT_PTR_TIMEOUT_MS,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });

  if (live.status === 'nxdomain') {
    await storage.setPtrCache(ptrKey, {
      status: 'nxdomain',
      hostname: null,
      forwardConfirmed: false,
      queriedAt: live.queriedAt,
      ttlSec: live.ttlSec,
    });
  } else if (
    live.status === 'found' &&
    (live.forwardStatus === 'confirmed' || live.forwardStatus === 'mismatch')
  ) {
    await storage.setPtrCache(ptrKey, {
      status: 'found',
      hostname: live.hostname,
      forwardConfirmed: live.forwardConfirmed,
      forwardStatus: live.forwardStatus,
      queriedAt: live.queriedAt,
      ttlSec: live.ttlSec,
    });
  }

  const ptr = enrichPtrMetadata(
    {
      status: live.status,
      hostname: live.hostname,
      forwardConfirmed: live.forwardConfirmed,
      ownershipVerified: false,
      queriedAt: live.queriedAt,
      source: live.source,
    },
    parsed,
    { asn: options.asn, ownershipVerified: options.ownershipVerified },
  );

  return {
    ptr,
    cacheHit: false,
  };
}
