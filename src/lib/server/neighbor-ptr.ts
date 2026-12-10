/**
 * 同网段邻居 PTR 抽样器（仅公网 IPv4，按需触发，绝不进 /api/ip 首屏）。
 *
 * 设计要点（方案 2.1 & 批次 5）：
 * 1. 利用离线 asn-v4.bin / reg-v4.bin 界定同一分配段边界，处理比 /24 更小的分配段并排除网络/广播地址；
 * 2. 在所属有效区间内选取固定抽样点位，并发查询 Cloudflare DoH PTR；
 * 3. 在 neighborPtrCache 按 /24（及子网段边界）持久化 7 天“规范化模板计数分布”，绝不存储/返回任何邻居原始主机名；
 * 4. 每次针对当前目标 IP 动态重算同模板一致数（正确处理目标 IP 恰好落在固定抽样点位中的情况）；
 * 5. 全程接入 heavy-guard.ts（同 /24 并发合并、全局并发信号量与超时降级）。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  decodeRangeIndexV4,
  type RangeIndexV4,
} from '@/lib/datasets/binary-format';
import {
  getPtrCacheKey,
  intToIpv4,
  ipToReverseArpaName,
  parseIp,
  type ParsedIp,
} from '@/lib/datasets/ip-utils';
import { getDatasetStore, type DatasetStore } from '@/lib/datasets/store';
import { runWithHeavyGuard } from '@/lib/server/heavy-guard';
import { lookupPtrWithCache } from '@/lib/server/ptr';
import { extractPtrTemplate } from '@/lib/server/ptr-template';
import {
  getStorage,
  type NeighborPtrCacheRecord,
  type NeighborPtrSamplePoint,
  type StorageService,
} from '@/lib/server/storage';
import type { NeighborPtrSummary, PtrInfo } from '@/types/ipqc';

const USER_AGENT = 'ipqc.cc/1.0 (+https://ipqc.cc)';
const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const DEFAULT_NEIGHBOR_TIMEOUT_MS = 1200;

/** 固定抽样点位（全 /24 场景下固定选 8 个分布点，确保缓存可跨目标 IP 复用） */
export const FIXED_NEIGHBOR_SAMPLE_OCTETS = [1, 10, 25, 50, 100, 150, 200, 250] as const;

export interface RangeIntervalV4 {
  start: number;
  end: number;
  value: number;
}

export function findRangeIntervalV4(
  index: RangeIndexV4 | null | undefined,
  ipInt: number,
): RangeIntervalV4 | null {
  if (!index || index.count === 0) return null;
  const { starts, ends, values, count } = index;
  const target = ipInt >>> 0;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = starts[mid];
    if (target < s) {
      hi = mid - 1;
    } else if (target > ends[mid]) {
      lo = mid + 1;
    } else {
      return { start: s, end: ends[mid], value: values[mid] };
    }
  }
  return null;
}

interface FallbackRangeCache {
  fingerprint: string;
  asnV4: RangeIndexV4 | null;
  regV4: RangeIndexV4 | null;
}

let fallbackRangeCache: FallbackRangeCache | null = null;

function readRangeIndexFileIfExists(filePath: string): RangeIndexV4 | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.byteLength < 16) return null;
    return decodeRangeIndexV4(buf);
  } catch {
    return null;
  }
}

function resolveRangeIndices(
  store: DatasetStore,
  options: Pick<SampleNeighborPtrOptions, 'asnIndex' | 'regIndex'>,
): { asnV4: RangeIndexV4 | null; regV4: RangeIndexV4 | null } {
  if (options.asnIndex !== undefined || options.regIndex !== undefined) {
    return {
      asnV4: options.asnIndex ?? null,
      regV4: options.regIndex ?? null,
    };
  }

  // 触发 store 热加载/版本检查，并优先零拷贝复用内存中已加载的 asnV4 / regV4
  const meta = store.getMetadata();
  const internalBundle = (
    store as unknown as {
      bundle?: { asnV4?: RangeIndexV4 | null; regV4?: RangeIndexV4 | null } | null;
    }
  ).bundle;
  if (internalBundle) {
    return {
      asnV4: internalBundle.asnV4 ?? null,
      regV4: internalBundle.regV4 ?? null,
    };
  }

  const dataDir =
    process.env.IPQC_DATA_DIR?.trim() || path.join(process.cwd(), 'data');
  const fingerprint = `${dataDir}|${meta.builtAt ?? 'none'}`;
  if (fallbackRangeCache && fallbackRangeCache.fingerprint === fingerprint) {
    return {
      asnV4: fallbackRangeCache.asnV4,
      regV4: fallbackRangeCache.regV4,
    };
  }

  const asnV4 = readRangeIndexFileIfExists(path.join(dataDir, 'asn-v4.bin'));
  const regV4 = readRangeIndexFileIfExists(path.join(dataDir, 'reg-v4.bin'));
  fallbackRangeCache = { fingerprint, asnV4, regV4 };
  return { asnV4, regV4 };
}

export interface NeighborAllocationBounds {
  cidr24: string;
  net24Base: number;
  segmentStart: number;
  segmentEnd: number;
  usableStartOctet: number;
  usableEndOctet: number;
  asnFromIndex: number | null;
  hasUsableNeighbors: boolean;
}

/**
 * 结合 /24 边界与离线 asn-v4.bin / reg-v4.bin 分配段边界，
 * 处理比 /24 更小的分配段并严格排除网络地址与广播地址。
 */
export function resolveNeighborAllocationBounds(
  parsed: ParsedIp,
  asnIndex: RangeIndexV4 | null,
  regIndex: RangeIndexV4 | null,
): NeighborAllocationBounds | null {
  if (parsed.version !== 4 || parsed.ipv4Int === null || !parsed.cidr24) {
    return null;
  }
  const ipInt = parsed.ipv4Int >>> 0;
  const net24Base = (ipInt & 0xffffff00) >>> 0;
  const cidr24Start = net24Base;
  const cidr24End = (net24Base | 0xff) >>> 0;

  const asnInterval = findRangeIntervalV4(asnIndex, ipInt);
  const regInterval = findRangeIntervalV4(regIndex, ipInt);

  let segStart = cidr24Start;
  let segEnd = cidr24End;
  if (asnInterval) {
    segStart = Math.max(segStart, asnInterval.start);
    segEnd = Math.min(segEnd, asnInterval.end);
  }
  if (regInterval) {
    segStart = Math.max(segStart, regInterval.start);
    segEnd = Math.min(segEnd, regInterval.end);
  }

  const segmentSize = segEnd >= segStart ? segEnd - segStart + 1 : 0;
  if (segmentSize <= 2) {
    return {
      cidr24: parsed.cidr24,
      net24Base,
      segmentStart: segStart,
      segmentEnd: segEnd,
      usableStartOctet: 1,
      usableEndOctet: 0,
      asnFromIndex: asnInterval?.value ?? null,
      hasUsableNeighbors: false,
    };
  }

  // 严格排除分配段首尾（网络地址与广播地址）及 /24 的 .0 / .255
  const usableStartIp = Math.max(cidr24Start + 1, segStart + 1);
  const usableEndIp = Math.min(cidr24End - 1, segEnd - 1);
  const usableStartOctet = usableStartIp - net24Base;
  const usableEndOctet = usableEndIp - net24Base;

  const targetOctet = ipInt & 0xff;
  const usableSpan = usableEndOctet >= usableStartOctet
    ? usableEndOctet - usableStartOctet + 1
    : 0;
  const targetInsideUsable =
    targetOctet >= usableStartOctet && targetOctet <= usableEndOctet;
  const neighborCandidateCount = targetInsideUsable ? Math.max(0, usableSpan - 1) : usableSpan;

  return {
    cidr24: parsed.cidr24,
    net24Base,
    segmentStart: segStart,
    segmentEnd: segEnd,
    usableStartOctet,
    usableEndOctet,
    asnFromIndex: asnInterval?.value ?? null,
    hasUsableNeighbors: usableSpan > 0 && neighborCandidateCount > 0,
  };
}

/**
 * 为有效宿主区间 [usableStartOctet, usableEndOctet] 生成确定性固定抽样点位，
 * 不依赖当前查询的目标 IP。
 */
export function pickFixedSampleOctets(
  usableStartOctet: number,
  usableEndOctet: number,
): number[] {
  if (usableEndOctet < usableStartOctet) return [];
  if (usableStartOctet === 1 && usableEndOctet === 254) {
    return [...FIXED_NEIGHBOR_SAMPLE_OCTETS];
  }

  const span = usableEndOctet - usableStartOctet + 1;
  const targetCount = Math.min(FIXED_NEIGHBOR_SAMPLE_OCTETS.length, span);
  if (span <= targetCount) {
    const all: number[] = [];
    for (let o = usableStartOctet; o <= usableEndOctet; o++) {
      all.push(o);
    }
    return all;
  }

  const chosen = new Set<number>();
  for (const fixed of FIXED_NEIGHBOR_SAMPLE_OCTETS) {
    if (fixed >= usableStartOctet && fixed <= usableEndOctet) {
      chosen.add(fixed);
    }
  }

  if (chosen.size < targetCount) {
    for (let i = 0; i < targetCount && chosen.size < targetCount; i++) {
      const candidate = Math.round(
        usableStartOctet + (i * (span - 1)) / Math.max(1, targetCount - 1),
      );
      if (candidate >= usableStartOctet && candidate <= usableEndOctet) {
        chosen.add(candidate);
      }
    }
    for (let o = usableStartOctet; o <= usableEndOctet && chosen.size < targetCount; o++) {
      chosen.add(o);
    }
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .slice(0, targetCount);
}

export function buildNeighborCacheKey(bounds: NeighborAllocationBounds): string {
  if (bounds.usableStartOctet === 1 && bounds.usableEndOctet === 254) {
    return `nbptr4:${bounds.cidr24}`;
  }
  return `nbptr4:${bounds.cidr24}:${bounds.usableStartOctet}-${bounds.usableEndOctet}`;
}

export function computeNeighborSummaryForTarget(
  record: NeighborPtrCacheRecord,
  targetOctet: number,
  targetTemplate: string | null,
  cached: boolean,
): NeighborPtrSummary {
  const neighborPoints = record.points.filter((p) => p.octet !== targetOctet);
  const sampled = neighborPoints.length;
  let found = 0;
  let sameTemplate = 0;

  for (const pt of neighborPoints) {
    if (pt.status === 'found') {
      found += 1;
      if (targetTemplate && pt.template && pt.template === targetTemplate) {
        sameTemplate += 1;
      }
    }
  }

  return {
    applicable: true,
    sampled,
    found,
    sameTemplate,
    template: targetTemplate,
    cidr24: record.cidr24,
    cached,
  };
}

interface DohJsonResponse {
  Status?: number;
  Answer?: Array<{ type?: number; data?: string }>;
}

async function querySingleHostPtr(
  ipStr: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ status: 'found' | 'nxdomain' | 'error'; hostname: string | null }> {
  const parsed = parseIp(ipStr);
  if (!parsed) return { status: 'error', hostname: null };
  const arpaName = ipToReverseArpaName(parsed);
  if (!arpaName || signal?.aborted) return { status: 'error', hostname: null };

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `${DOH_ENDPOINT}?name=${encodeURIComponent(arpaName)}&type=12`;
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/dns-json',
      },
      cache: 'no-store',
    });
    if (!res.ok) return { status: 'error', hostname: null };
    const data = (await res.json()) as DohJsonResponse;
    if (!data || typeof data.Status !== 'number') {
      return { status: 'error', hostname: null };
    }
    if (data.Status === 3) {
      return { status: 'nxdomain', hostname: null };
    }
    if (data.Status !== 0) {
      return { status: 'error', hostname: null };
    }
    const ans = Array.isArray(data.Answer)
      ? data.Answer.find((a) => a.type === 12 && typeof a.data === 'string' && a.data.trim())
      : undefined;
    if (!ans?.data) {
      return { status: 'nxdomain', hostname: null };
    }
    const clean = ans.data.trim().toLowerCase().replace(/\.+$/, '');
    return clean ? { status: 'found', hostname: clean } : { status: 'nxdomain', hostname: null };
  } catch {
    return { status: 'error', hostname: null };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export interface SampleNeighborPtrOptions {
  targetPtr?: PtrInfo | null;
  asn?: number | null;
  refresh?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  storage?: StorageService;
  store?: DatasetStore;
  asnIndex?: RangeIndexV4 | null;
  regIndex?: RangeIndexV4 | null;
  signal?: AbortSignal;
}

/**
 * 按需对公网 IPv4 所属分配段执行固定点位邻居 PTR 抽样，并返回不含任何邻居主机名的聚合统计。
 */
export async function sampleNeighborPtr(
  ipOrParsed: string | ParsedIp,
  options: SampleNeighborPtrOptions = {},
): Promise<NeighborPtrSummary> {
  const parsed =
    typeof ipOrParsed === 'string' ? parseIp(ipOrParsed) : ipOrParsed;
  if (!parsed) {
    return {
      applicable: false,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: null,
      cidr24: null,
      cached: false,
      reason: '无效的 IP 地址',
    };
  }

  if (parsed.isPrivate || parsed.isBogon || parsed.version !== 4 || parsed.ipv4Int === null) {
    return {
      applicable: false,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: null,
      cidr24: parsed.cidr24,
      cached: false,
      reason:
        parsed.version === 6
          ? 'IPv6 暂不适用同网段邻居 PTR 抽样'
          : '内网或保留地址不适用邻居 PTR 抽样',
    };
  }

  const store = options.store ?? getDatasetStore();
  const storage = options.storage ?? getStorage();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_NEIGHBOR_TIMEOUT_MS;
  const { asnV4, regV4 } = resolveRangeIndices(store, options);
  const bounds = resolveNeighborAllocationBounds(parsed, asnV4, regV4);
  const effectiveAsn =
    options.asn !== undefined
      ? options.asn
      : bounds?.asnFromIndex ?? store.lookup(parsed).asn.asn;

  let resolvedTargetPtr: PtrInfo;
  if (options.targetPtr) {
    resolvedTargetPtr = options.targetPtr;
  } else {
    const ptrKey = getPtrCacheKey(parsed);
    const cachedTargetPtr = !options.refresh ? await storage.getPtrCache(ptrKey) : null;
    if (cachedTargetPtr) {
      resolvedTargetPtr = (
        await lookupPtrWithCache(parsed, {
          refresh: false,
          timeoutMs: Math.min(timeoutMs, 900),
          fetchImpl,
          storage,
          signal: options.signal,
          asn: effectiveAsn,
        })
      ).ptr;
    } else {
      const ptrGuard = await runWithHeavyGuard(
        {
          coalesceKey: `ptr:${ptrKey}${options.refresh ? ':refresh' : ''}`,
          timeoutMs: Math.min(timeoutMs, 900) + 150,
          signal: options.signal,
        },
        async (guardSignal) =>
          (
            await lookupPtrWithCache(parsed, {
              refresh: options.refresh,
              timeoutMs: Math.min(timeoutMs, 900),
              fetchImpl,
              storage,
              signal: guardSignal,
              asn: effectiveAsn,
            })
          ).ptr,
      );
      resolvedTargetPtr = ptrGuard.ok
        ? ptrGuard.value
        : {
            status: 'error',
            hostname: null,
            forwardConfirmed: false,
            ownershipVerified: false,
            queriedAt: new Date().toISOString(),
            source: 'Cloudflare DoH PTR',
          };
    }
  }

  const targetTemplate =
    resolvedTargetPtr.status === 'found' && resolvedTargetPtr.hostname
      ? (resolvedTargetPtr.template !== undefined
          ? resolvedTargetPtr.template
          : extractPtrTemplate({
              ip: parsed.normalized,
              version: 4,
              hostname: resolvedTargetPtr.hostname,
              asn: effectiveAsn,
              forwardConfirmed: resolvedTargetPtr.forwardConfirmed,
              ownershipVerified: resolvedTargetPtr.ownershipVerified,
            }))
      : null;

  if (!bounds || !bounds.hasUsableNeighbors) {
    return {
      applicable: false,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: targetTemplate,
      cidr24: parsed.cidr24,
      cached: false,
      reason: '所属分配段范围过小（排除网络/广播地址后无可用邻居主机位）',
    };
  }

  const cacheKey = buildNeighborCacheKey(bounds);
  const targetOctet = parsed.ipv4Int & 0xff;

  if (options.refresh) {
    await storage.deleteNeighborPtrCache(cacheKey);
  } else {
    const cachedRecord = await storage.getNeighborPtrCache(cacheKey);
    if (cachedRecord) {
      return computeNeighborSummaryForTarget(
        cachedRecord,
        targetOctet,
        targetTemplate,
        true,
      );
    }
  }

  const guardOutcome = await runWithHeavyGuard(
    {
      coalesceKey: `nbptr:${cacheKey}${options.refresh ? ':refresh' : ''}`,
      timeoutMs: timeoutMs + 250,
      signal: options.signal,
    },
    async (guardSignal): Promise<NeighborPtrCacheRecord | null> => {
      // 并发等待合并后可能已写入缓存
      if (!options.refresh) {
        const hit = await storage.getNeighborPtrCache(cacheKey);
        if (hit) return hit;
      }

      const sampleOctets = pickFixedSampleOctets(
        bounds.usableStartOctet,
        bounds.usableEndOctet,
      );
      if (sampleOctets.length === 0) return null;

      const settled = await Promise.all(
        sampleOctets.map(async (octet) => {
          const sampleIp = intToIpv4((bounds.net24Base + octet) >>> 0);
          const res = await querySingleHostPtr(
            sampleIp,
            timeoutMs,
            fetchImpl,
            guardSignal,
          );
          if (res.status === 'error') {
            return null;
          }
          // 原始邻居主机名只在本函数局部变量中用于模板提取，提取后立即丢弃
          const tpl =
            res.status === 'found' && res.hostname
              ? extractPtrTemplate({
                  ip: sampleIp,
                  version: 4,
                  hostname: res.hostname,
                  asn: effectiveAsn,
                  allowVerifiedSuffixWithoutForward: true,
                })
              : null;
          return {
            octet,
            status: res.status,
            template: tpl,
          } satisfies NeighborPtrSamplePoint;
        }),
      );

      const validPoints = settled.filter(
        (pt): pt is NeighborPtrSamplePoint => pt !== null,
      );
      if (validPoints.length === 0) {
        return null;
      }

      const templateCounts: Record<string, number> = {};
      let foundCount = 0;
      for (const pt of validPoints) {
        if (pt.status === 'found') {
          foundCount += 1;
          if (pt.template) {
            templateCounts[pt.template] = (templateCounts[pt.template] ?? 0) + 1;
          }
        }
      }

      const record: NeighborPtrCacheRecord = {
        cidr24: bounds.cidr24,
        usableStartOctet: bounds.usableStartOctet,
        usableEndOctet: bounds.usableEndOctet,
        sampledCount: validPoints.length,
        foundCount,
        templateCounts,
        points: validPoints,
        queriedAt: new Date().toISOString(),
      };
      await storage.setNeighborPtrCache(cacheKey, record);
      return record;
    },
  );

  if (!guardOutcome.ok) {
    return {
      applicable: true,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: targetTemplate,
      cidr24: parsed.cidr24,
      cached: false,
      reason:
        guardOutcome.reason === 'overloaded'
          ? '重查询并发已达上限，暂跳过同网段邻居 PTR 抽样'
          : guardOutcome.reason === 'timeout'
            ? '同网段邻居 PTR 抽样超时降级'
            : '同网段邻居 PTR 抽样已取消',
    };
  }

  const record = guardOutcome.value;
  if (!record) {
    return {
      applicable: true,
      sampled: 0,
      found: 0,
      sameTemplate: 0,
      template: targetTemplate,
      cidr24: parsed.cidr24,
      cached: false,
      reason: '同网段邻居 PTR 查询暂不可用',
    };
  }

  return computeNeighborSummaryForTarget(
    record,
    targetOctet,
    targetTemplate,
    false,
  );
}
