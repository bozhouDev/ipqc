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
const DEFAULT_PTR_TIMEOUT_MS = 900;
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

export interface PtrQueryResult {
  status: PtrStatus;
  hostname: string | null;
  forwardConfirmed: boolean;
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
  try {
    const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${rrType}`;
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/dns-json',
      },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as DohJsonResponse;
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_PTR_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  const ptrJson = await fetchDohJson(arpaName, 12, timeoutMs, fetchImpl, options.signal);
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

  const ttlSec = clampTtl(ptrAnswer?.TTL, 6 * 3600);
  const remainingMs = deadline - Date.now();
  let forwardConfirmed = false;

  if (remainingMs > 20) {
    const fwdType = parsed.version === 4 ? 1 : 28;
    const fwdJson = await fetchDohJson(hostname, fwdType, remainingMs, fetchImpl, options.signal);
    if (fwdJson && fwdJson.Status === 0 && Array.isArray(fwdJson.Answer)) {
      forwardConfirmed = fwdJson.Answer.some((ans) => {
        if (ans.type !== fwdType || typeof ans.data !== 'string') return false;
        const resolved = parseIp(ans.data);
        return Boolean(resolved && resolved.normalized === parsed.normalized);
      });
    }
  }

  return {
    status: 'found',
    hostname,
    forwardConfirmed,
    ttlSec,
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
    if (cached) {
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
  }

  const live = await queryPtrViaDoh(parsed, {
    timeoutMs: options.timeoutMs ?? DEFAULT_PTR_TIMEOUT_MS,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });

  if (live.status === 'found' || live.status === 'nxdomain') {
    const record: PtrCacheRecord = {
      status: live.status,
      hostname: live.hostname,
      forwardConfirmed: live.forwardConfirmed,
      queriedAt: live.queriedAt,
      ttlSec: live.ttlSec,
    };
    await storage.setPtrCache(ptrKey, record);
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
