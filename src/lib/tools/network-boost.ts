/**
 * IPQC「网络体检与提速」真实浏览器探测编排器 + 渐进式真实测速 & 并发高负载抗压 + 手填带宽重算 + 独立脱敏本地历史
 *
 * 工程守则：
 * - 零预发包：模块加载时不发起任何网络请求，仅在用户主动点击后调用 runNetworkBoostScan；
 * - 省流可控：默认启用 5 项全真测（约 8–12 MB，总耗时 6–10 秒），用户关闭测速开关时 0 请求发往测速节点；
 * - 同节点基线铁律：满载延迟严格减去同一测速节点的空闲基线延迟，绝不跨节点相减；
 * - 切后台保护：监听 document.visibilitychange，切后台立即中断所有在途请求并标记受干扰，不把挂起记为超时；
 * - 隐私隔离：不把任何公网 IP 写入返回报告或 localStorage（独立键 ipqc:network-boost:v1）。
 */

import { containsIpLiteral } from '@/lib/analytics/payload';
import {
  deduplicateResolvers,
  evaluateDnsResolvers,
  reevaluateDnsProbe,
  resolveDnsProviderName,
  runDnsLeakProbe,
} from '@/lib/probes/dns';
import {
  observeDnsDetailed,
  type ObserveDnsDetailedResult,
} from '@/lib/probes/dns-observer';
import {
  type EgressProbeBundle,
  getObservedIpv6Detail,
  resolveFastPublicIpv4,
  runEgressProbe,
} from '@/lib/probes/egress';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { fetchWithTimeout, isPublicIp, perfNow } from '@/lib/probes/utils';
import { reevaluateWebRtcProbe, runWebRtcProbe } from '@/lib/probes/webrtc';
import {
  BOOST_DIMENSIONS,
  type BoostSafetyApiOutcome,
  applyEnvToSafetyReport,
  buildSafetyRetestSummary,
  classifyRetestOutcome,
  computeBlendedPercentile,
  computeWeightedSummary,
  evaluateBoostSafety,
  evaluateManualBandwidth,
  scoreBufferbloat,
  scoreManualBandwidth,
  scorePageStart,
  scoreRouteHealth,
  scoreStability,
} from '@/lib/scoring/network-boost-rules';
import { currentAddress, publicAddress } from '@/lib/tools/address';
import {
  BOTTLENECK_TO_SCENARIO,
  getEnvOption,
  getGuideForReport,
  sanitizeBoostText,
} from '@/lib/tools/network-boost-presets';
import type {
  BoostBottleneckKind,
  BoostBrowser,
  BoostClientEnv,
  BoostDimensionKey,
  BoostDimensionResult,
  BoostEnvId,
  BoostHistoryRecord,
  BoostManualBandwidthInput,
  BoostOs,
  BoostPercentileInfo,
  BoostReport,
  BoostReportChart,
  BoostRetestComparison,
  BoostSafetyApiResponse,
  BoostSafetyReport,
  BoostScanMetrics,
  BoostScanOptions,
  BoostScanProgress,
  BoostScanStepKey,
  BoostScanStepProgress,
} from '@/lib/tools/network-boost-types';
import type { DnsLeakReport, EgressReport, ProbeResult, WebRtcReport, WhoamiResponse } from '@/types/ipqc';

export const BOOST_HISTORY_STORAGE_KEY = 'ipqc:network-boost:v1';
export const BOOST_HISTORY_MAX_ITEMS = 15;

// ============================================================================
// 客户端 OS / 浏览器静默识别（SSR 安全）
// ============================================================================

interface NavigatorWithUaData extends Navigator {
  userAgentData?: {
    platform?: string;
    mobile?: boolean;
  };
}

export function detectClientEnv(uaOverride?: string, platformOverride?: string): BoostClientEnv {
  const hasNav = typeof navigator !== 'undefined';
  const nav = hasNav ? (navigator as NavigatorWithUaData) : null;
  const ua = uaOverride ?? nav?.userAgent ?? '';
  const platform = platformOverride ?? nav?.userAgentData?.platform ?? nav?.platform ?? '';
  const combined = `${platform} ${ua}`.toLowerCase();

  let os: BoostOs = 'macOS';
  if (/iphone|ipad|ipod|ios/.test(combined)) {
    os = 'iOS';
  } else if (
    !uaOverride &&
    !platformOverride &&
    hasNav &&
    /mac/i.test(platform) &&
    (navigator.maxTouchPoints ?? 0) > 1
  ) {
    // iPadOS Safari 默认伪装为 Macintosh
    os = 'iOS';
  } else if (/android/.test(combined)) {
    os = 'Android';
  } else if (/win/.test(combined)) {
    os = 'Windows';
  } else if (/mac/.test(combined)) {
    os = 'macOS';
  }

  let browser: BoostBrowser = '浏览器';
  if (/Edg(?:e|A|iOS)?\//i.test(ua)) {
    browser = 'Edge';
  } else if (/Firefox|FxiOS/i.test(ua)) {
    browser = 'Firefox';
  } else if (/(?:Chrome|CriOS)\//i.test(ua) && !/Edg/i.test(ua)) {
    browser = 'Chrome';
  } else if (/Safari\//i.test(ua) && !/Chrome|CriOS|Android/i.test(ua)) {
    browser = 'Safari';
  }

  return {
    os,
    browser,
    isDesktop: os === 'macOS' || os === 'Windows',
  };
}

// ============================================================================
// 数学与统计辅助函数
// ============================================================================

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]);
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function percentileOf(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

function jitterOf(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  let diffSum = 0;
  for (let i = 1; i < values.length; i += 1) {
    diffSum += Math.abs(values[i] - values[i - 1]);
  }
  return Math.round(diffSum / (values.length - 1));
}

function countSpikes(values: readonly number[], medianMs: number | null): number {
  if (medianMs === null || values.length === 0) return 0;
  return values.filter((ms) => ms > medianMs * 2 && ms - medianMs >= 100).length;
}

function randomNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function makeAbortError(): Error {
  const err = new Error('体检已取消');
  err.name = 'AbortError';
  return err;
}

function readResourceTiming(urlFragment: string): {
  dnsMs: number | null;
  connectMs: number | null;
  ttfbMs: number | null;
  hasExactDns: boolean;
} {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return { dnsMs: null, connectMs: null, ttfbMs: null, hasExactDns: false };
  }
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (!entry?.name || !entry.name.includes(urlFragment)) continue;
      const dnsDelta =
        entry.domainLookupEnd > 0 && entry.domainLookupStart > 0
          ? Math.round(entry.domainLookupEnd - entry.domainLookupStart)
          : 0;
      const connectDelta =
        entry.connectEnd > 0 && entry.connectStart > 0
          ? Math.round(entry.connectEnd - entry.connectStart)
          : 0;
      const ttfbDelta =
        entry.responseStart > 0 && entry.requestStart > 0
          ? Math.max(1, Math.round(entry.responseStart - entry.requestStart))
          : null;

      return {
        // 诚实原则：同源复用或浏览器隐藏时 domainLookup 差值为 0，绝不把 0 伪装成真实 0ms DNS
        dnsMs: dnsDelta > 0 ? dnsDelta : null,
        connectMs: connectDelta > 0 ? connectDelta : null,
        ttfbMs: ttfbDelta,
        hasExactDns: dnsDelta > 0,
      };
    }
  } catch {
    // 忽略部分旧浏览器不支持 getEntriesByType
  }
  return { dnsMs: null, connectMs: null, ttfbMs: null, hasExactDns: false };
}

async function resolveCurrentAddressWithFetch(
  signal: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<{ ip: string; country?: string | null; source: 'site' | 'echo' } | null> {
  if (!fetchImpl) {
    return currentAddress(signal);
  }
  try {
    const { response } = await fetchWithTimeout(
      '/api/whoami',
      { signal, timeoutMs: 3000 },
      fetchImpl,
    );
    if (response.ok) {
      const who = (await response.json()) as WhoamiResponse;
      const ip = !who.isPrivate && publicAddress(who.ip);
      if (ip) return { ip, country: who.cfCountry, source: 'site' };
    }
  } catch {
    if (signal.aborted) return null;
  }
  const fallback = await resolveFastPublicIpv4({ signal, fetchImpl, timeoutMs: 3200 });
  const ip = fallback ? publicAddress(fallback.ip) : null;
  return ip ? { ip, country: fallback?.country ?? null, source: 'echo' } : null;
}

function summarizeResolverNames(dnsReport: DnsLeakReport | null | undefined): string[] {
  if (!dnsReport || !dnsReport.resolvers.length) return [];
  const names = new Set<string>();
  for (const resolver of dnsReport.resolvers) {
    const label = sanitizeBoostText(resolveDnsProviderName(resolver));
    if (label && !containsIpLiteral(label)) {
      names.add(label);
    }
  }
  return [...names].slice(0, 3);
}

// ============================================================================
// 真实渐进式测速 + 并发高负载抗压子引擎
// ============================================================================

const SPEED_DOWN_SEQUENCE: readonly number[] = [
  256 * 1024,
  1024 * 1024,
  2 * 1024 * 1024,
  4 * 1024 * 1024,
];
const SPEED_DOWN_FAST_EXTRA = 6 * 1024 * 1024;
const SPEED_DOWN_FAST_THRESHOLD_MS = 220;
const SPEED_DOWN_MAX_TOTAL_BYTES = 13_893_632; // 13.25 MiB 硬上限

const SPEED_UP_SEQUENCE: readonly number[] = [
  256 * 1024,
  512 * 1024,
  1024 * 1024,
  2 * 1024 * 1024,
];
const SPEED_UP_FAST_EXTRA = 3 * 1024 * 1024;
const SPEED_UP_FAST_THRESHOLD_MS = 250;
const SPEED_UP_MAX_TOTAL_BYTES = 7_077_888; // 6.75 MiB 硬上限

const SPEED_SLOW_BLOCK_STOP_MS = 2200;
const SPEED_MIN_VALID_SAMPLE_MS = 60;
const SPEED_IDLE_PING_COUNT = 6;
const SPEED_MAX_LOAD_PINGS = 6;
const SPEED_DEFAULT_LOAD_PING_INTERVAL_MS = 260;
const SPEED_CRYPTO_CHUNK_LIMIT = 65_536;

export interface SpeedEndpointConfig {
  mode: 'custom' | 'cloudflare';
  baseUrl: string;
  pingUrl: (nonce: string) => string;
  downUrl: (bytes: number, nonce: string) => string;
  upUrl: (nonce: string) => string;
  upContentType: string;
  coloHeader: string;
  formatNodeLabel: (colo: string | null) => string;
}

export function resolveSpeedEndpointConfig(override?: string): SpeedEndpointConfig {
  const configured = (override ?? process.env.NEXT_PUBLIC_SPEED_ENDPOINT ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return {
      mode: 'custom',
      baseUrl: configured,
      pingUrl: (nonce) => `${configured}/ping?r=${encodeURIComponent(nonce)}`,
      downUrl: (bytes, nonce) =>
        `${configured}/down?bytes=${bytes}&r=${encodeURIComponent(nonce)}`,
      upUrl: (nonce) => `${configured}/up?r=${encodeURIComponent(nonce)}`,
      upContentType: 'text/plain;charset=UTF-8',
      coloHeader: 'x-edge-colo',
      formatNodeLabel: (colo) => (colo ? `自有测速节点 (${colo})` : '自有测速节点'),
    };
  }
  const cfBase = 'https://speed.cloudflare.com';
  return {
    mode: 'cloudflare',
    baseUrl: cfBase,
    pingUrl: (nonce) => `${cfBase}/__down?bytes=0&measId=${encodeURIComponent(nonce)}`,
    downUrl: (bytes, nonce) =>
      `${cfBase}/__down?bytes=${bytes}&measId=${encodeURIComponent(nonce)}`,
    upUrl: (nonce) => `${cfBase}/__up?measId=${encodeURIComponent(nonce)}`,
    upContentType: 'text/plain;charset=UTF-8',
    coloHeader: 'cf-meta-colo',
    formatNodeLabel: (colo) => (colo ? `Cloudflare 边缘 (${colo})` : 'Cloudflare 边缘'),
  };
}

function extractColoFromResponse(response: Response, primaryHeader: string): string | null {
  const candidates = [
    response.headers.get(primaryHeader),
    response.headers.get('x-edge-colo'),
    response.headers.get('cf-meta-colo'),
    response.headers.get('colo'),
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const cleaned = raw.trim().toUpperCase();
      if (/^[A-Z0-9_-]{2,16}$/.test(cleaned) && !containsIpLiteral(cleaned)) {
        return cleaned;
      }
    }
  }
  return null;
}

/** 按 64KB 分片调用 crypto.getRandomValues 生成不可压缩上传缓冲，规避 65536 字节单次上限 */
function createIncompressibleBuffer(size: number): Uint8Array<ArrayBuffer> {
  const safeSize = Math.max(0, Math.floor(size));
  const buffer = new ArrayBuffer(safeSize);
  const view = new Uint8Array(buffer);
  const hasCrypto =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function';

  if (hasCrypto) {
    for (let offset = 0; offset < safeSize; offset += SPEED_CRYPTO_CHUNK_LIMIT) {
      const end = Math.min(safeSize, offset + SPEED_CRYPTO_CHUNK_LIMIT);
      globalThis.crypto.getRandomValues(view.subarray(offset, end));
    }
  } else {
    let state = (Date.now() ^ 0x9e3779b9) >>> 0 || 1;
    for (let i = 0; i < safeSize; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      view[i] = state & 0xff;
    }
  }
  return view;
}

function readTransferTimingDurationMs(
  urlFragment: string,
  direction: 'down' | 'up',
): number | null {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return null;
  }
  try {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (!entry?.name || !entry.name.includes(urlFragment)) continue;
      if (direction === 'down') {
        if (entry.responseEnd > 0 && entry.responseStart > 0) {
          const delta = entry.responseEnd - entry.responseStart;
          if (delta >= 15) return delta;
        }
      } else if (entry.responseStart > 0 && entry.requestStart > 0) {
        const delta = entry.responseStart - entry.requestStart;
        if (delta >= 15) return delta;
      }
      break;
    }
  } catch {
    // 忽略旧浏览器异常
  }
  return null;
}

function bytesDurationToMbps(bytes: number, durationMs: number): number {
  const safeMs = Math.max(1, durationMs);
  const mbps = (bytes * 8) / (safeMs / 1000) / 1_000_000;
  return Number(Math.max(0.01, mbps).toFixed(2));
}

/** 取高分位（P80 / 次高值），避免首块 TCP 慢启动拉低真实带宽，也不被瞬时孤立尖峰虚高 */
function pickHighPercentileMbps(samples: readonly number[]): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  if (sorted.length === 1) return Number(sorted[0].toFixed(1));
  if (sorted.length === 2) return Number(sorted[1].toFixed(1));
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * 0.8)));
  return Number(sorted[idx].toFixed(1));
}

function formatEta100Mb(downMbps: number): string {
  if (!Number.isFinite(downMbps) || downMbps <= 0) return '--';
  const seconds = Math.round((100 * 8) / downMbps);
  if (seconds < 60) return `${Math.max(1, seconds)} 秒`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

async function drainResponseBytes(response: Response, signal: AbortSignal): Promise<number> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    let total = 0;
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        if (signal.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (value) total += value.byteLength;
      }
      return total;
    } finally {
      signal.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }
  }
  const buf = await response.arrayBuffer();
  return buf.byteLength;
}

interface SpeedTestRunResult {
  succeeded: boolean;
  failed: boolean;
  downMbps: number | null;
  upMbps: number | null;
  speedIdleMs: number | null;
  downloadLoadedMs: number | null;
  uploadLoadedMs: number | null;
  downloadDeltaMs: number | null;
  uploadDeltaMs: number | null;
  peakDeltaMs: number | null;
  totalDownBytes: number;
  totalUpBytes: number;
  colo: string | null;
  nodeLabel: string | null;
}

async function measureSpeedPingOnce(
  endpoint: SpeedEndpointConfig,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  timeoutMs = 2800,
): Promise<{ ms: number; colo: string | null } | null> {
  if (signal.aborted) return null;
  const nonce = `sp-${randomNonce()}`;
  const url = endpoint.pingUrl(nonce);
  const startedAt = perfNow();
  try {
    const { response } = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        timeoutMs,
        signal,
      },
      fetchImpl,
    );
    if (!response.ok) return null;
    await response.text().catch(() => '');
    const elapsed = Math.max(1, Math.round(perfNow() - startedAt));
    return {
      ms: elapsed,
      colo: extractColoFromResponse(response, endpoint.coloHeader),
    };
  } catch {
    return null;
  }
}

interface LoadPingController {
  stopAndAwait: () => Promise<void>;
}

/**
 * 在 >= 1 MB 下载块或 >= 512 KB 上传块执行期间并行采集同节点负载 RTT：
 * - 块开始立即发第 1 次，之后每隔 intervalMs 再发，整个阶段最多收集 maxSamples 次；
 * - 块结束时停止继续新发，并温和等待已在途的 1 次采样落定（受主扫描 signal 和超时保护），避免丢失真实 Bufferbloat 样本。
 */
function startConcurrentLoadPings(params: {
  endpoint: SpeedEndpointConfig;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  samples: number[];
  maxSamples: number;
  intervalMs: number;
  onSample: (ms: number, colo: string | null) => void;
}): LoadPingController {
  let transferActive = true;
  const sleepCtrl = new AbortController();

  const onMainAbort = () => {
    transferActive = false;
    sleepCtrl.abort();
  };
  params.signal.addEventListener('abort', onMainAbort, { once: true });

  const loopPromise = (async () => {
    try {
      while (
        transferActive &&
        !params.signal.aborted &&
        params.samples.length < params.maxSamples
      ) {
        const res = await measureSpeedPingOnce(
          params.endpoint,
          params.fetchImpl,
          params.signal,
          2500,
        );
        if (params.signal.aborted) break;
        if (res) {
          params.samples.push(res.ms);
          params.onSample(res.ms, res.colo);
        }
        if (
          !transferActive ||
          params.signal.aborted ||
          params.samples.length >= params.maxSamples
        ) {
          break;
        }
        try {
          await abortableDelay(params.intervalMs, sleepCtrl.signal);
        } catch {
          break;
        }
      }
    } finally {
      params.signal.removeEventListener('abort', onMainAbort);
    }
  })();

  return {
    stopAndAwait: async () => {
      transferActive = false;
      sleepCtrl.abort();
      await loopPromise.catch(() => {});
    },
  };
}

async function runRealSpeedAndLoadTest(params: {
  endpoint: SpeedEndpointConfig;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  loadPingIntervalMs: number;
  isAbortedByCaller: () => boolean;
  isInterruptedByVisibility: () => boolean;
  onUpdate: (update: {
    phase: 'idle' | 'down' | 'up';
    progressRatio: number;
    downMbps?: number | null;
    upMbps?: number | null;
    downloadDeltaMs?: number | null;
    uploadDeltaMs?: number | null;
    bandwidthReadout: string;
    bufferbloatReadout?: string;
    activeKey: BoostDimensionKey;
    activeTitle: string;
  }) => void;
}): Promise<SpeedTestRunResult> {
  const { endpoint, fetchImpl, signal, loadPingIntervalMs } = params;
  let colo: string | null = null;

  const updateColo = (next: string | null) => {
    if (next && !colo) colo = next;
  };

  // 1. 同节点空闲延迟基线（6 次 ping，丢弃第 1 次预热，取其余 5 次中位数）
  params.onUpdate({
    phase: 'idle',
    progressRatio: 0.05,
    bandwidthReadout: '校准测速节点基线…',
    activeKey: 'bandwidth',
    activeTitle: '检测可用带宽（校准测速节点）',
  });

  const allIdleSamples: number[] = [];
  let consecutiveFailures = 0;

  for (let i = 0; i < SPEED_IDLE_PING_COUNT; i += 1) {
    if (signal.aborted) break;
    const res = await measureSpeedPingOnce(endpoint, fetchImpl, signal, 2800);
    if (params.isAbortedByCaller()) throw makeAbortError();
    if (params.isInterruptedByVisibility()) break;
    if (res) {
      consecutiveFailures = 0;
      allIdleSamples.push(res.ms);
      updateColo(res.colo);
    } else {
      consecutiveFailures += 1;
      // 前两次连续完全不通时快速失败，避免用户空等
      if (allIdleSamples.length === 0 && consecutiveFailures >= 2) {
        break;
      }
    }
  }

  if (params.isAbortedByCaller()) throw makeAbortError();

  if (params.isInterruptedByVisibility()) {
    return {
      succeeded: false,
      failed: false,
      downMbps: null,
      upMbps: null,
      speedIdleMs: null,
      downloadLoadedMs: null,
      uploadLoadedMs: null,
      downloadDeltaMs: null,
      uploadDeltaMs: null,
      peakDeltaMs: null,
      totalDownBytes: 0,
      totalUpBytes: 0,
      colo,
      nodeLabel: null,
    };
  }

  if (allIdleSamples.length === 0) {
    return {
      succeeded: false,
      failed: true,
      downMbps: null,
      upMbps: null,
      speedIdleMs: null,
      downloadLoadedMs: null,
      uploadLoadedMs: null,
      downloadDeltaMs: null,
      uploadDeltaMs: null,
      peakDeltaMs: null,
      totalDownBytes: 0,
      totalUpBytes: 0,
      colo: null,
      nodeLabel: null,
    };
  }

  // 至少 2 个样本时严格丢弃第 1 次预热样本
  const effectiveIdleSamples =
    allIdleSamples.length >= 2 ? allIdleSamples.slice(1) : allIdleSamples;
  const speedIdleMs = medianOf(effectiveIdleSamples);

  // 2. 渐进下载测速 + 并发下载负载 Ping
  const validDownSamples: number[] = [];
  const allDownSamples: number[] = [];
  const downloadLoadPings: number[] = [];
  let totalDownBytes = 0;
  let lastDownMbps: number | null = null;
  let downPlan: number[] = [...SPEED_DOWN_SEQUENCE];
  let downFastExtraAdded = false;

  for (let idx = 0; idx < downPlan.length; idx += 1) {
    if (signal.aborted || params.isInterruptedByVisibility()) break;
    const targetBytes = downPlan[idx];
    if (totalDownBytes + targetBytes > SPEED_DOWN_MAX_TOTAL_BYTES) break;

    const nonce = `dl-${idx}-${randomNonce()}`;
    const url = endpoint.downUrl(targetBytes, nonce);
    const shouldLoadPing =
      targetBytes >= 1024 * 1024 && downloadLoadPings.length < SPEED_MAX_LOAD_PINGS;

    let loadCtrl: LoadPingController | null = null;
    if (shouldLoadPing) {
      loadCtrl = startConcurrentLoadPings({
        endpoint,
        fetchImpl,
        signal,
        samples: downloadLoadPings,
        maxSamples: SPEED_MAX_LOAD_PINGS,
        intervalMs: loadPingIntervalMs,
        onSample: (_ms, nextColo) => {
          updateColo(nextColo);
          const curLoaded = medianOf(downloadLoadPings);
          const curDelta =
            curLoaded !== null && speedIdleMs !== null
              ? Math.max(0, Math.round(curLoaded - speedIdleMs))
              : null;
          params.onUpdate({
            phase: 'down',
            progressRatio: 0.15 + ((idx + 0.5) / (downPlan.length + 1)) * 0.42,
            downMbps: lastDownMbps,
            downloadDeltaMs: curDelta,
            bandwidthReadout:
              lastDownMbps !== null ? `下载 ${lastDownMbps.toFixed(1)} Mbps` : '下载测速中…',
            bufferbloatReadout:
              curDelta !== null ? `下载满载 +${curDelta} ms` : '并行监测下载负载延迟…',
            activeKey: 'bandwidth',
            activeTitle: '检测可用带宽与下载抗压',
          });
        },
      });
    }

    const startedAt = perfNow();
    let blockElapsedMs = 0;
    let blockSucceeded = false;
    try {
      const { response } = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          timeoutMs: 8000,
          signal,
        },
        fetchImpl,
      );
      if (response.ok) {
        updateColo(extractColoFromResponse(response, endpoint.coloHeader));
        const received = await drainResponseBytes(response, signal);
        if (!signal.aborted && !params.isInterruptedByVisibility()) {
          blockElapsedMs = Math.max(1, perfNow() - startedAt);
          const measuredBytes = received > 0 ? received : targetBytes;
          totalDownBytes += measuredBytes;

          const timingMs = readTransferTimingDurationMs(nonce, 'down');
          const effectiveMs = timingMs ?? blockElapsedMs;
          const mbps = bytesDurationToMbps(measuredBytes, effectiveMs);
          allDownSamples.push(mbps);
          if (effectiveMs >= SPEED_MIN_VALID_SAMPLE_MS) {
            validDownSamples.push(mbps);
          }
          lastDownMbps = pickHighPercentileMbps(
            validDownSamples.length > 0 ? validDownSamples : allDownSamples,
          );
          blockSucceeded = true;
        }
      }
    } catch {
      if (params.isAbortedByCaller()) {
        await loadCtrl?.stopAndAwait();
        throw makeAbortError();
      }
    } finally {
      await loadCtrl?.stopAndAwait();
    }

    if (params.isAbortedByCaller()) throw makeAbortError();
    if (params.isInterruptedByVisibility()) break;

    if (!blockSucceeded) {
      // 首块失败说明测速下载端点不可用，直接退出下载阶段
      if (allDownSamples.length === 0) break;
      continue;
    }

    const curDlLoaded = medianOf(downloadLoadPings);
    const curDlDelta =
      curDlLoaded !== null && speedIdleMs !== null
        ? Math.max(0, Math.round(curDlLoaded - speedIdleMs))
        : null;

    params.onUpdate({
      phase: 'down',
      progressRatio: 0.15 + ((idx + 1) / (downPlan.length + 1)) * 0.42,
      downMbps: lastDownMbps,
      downloadDeltaMs: curDlDelta,
      bandwidthReadout:
        lastDownMbps !== null ? `下载 ${lastDownMbps.toFixed(1)} Mbps` : '下载测速中…',
      bufferbloatReadout:
        curDlDelta !== null ? `下载满载 +${curDlDelta} ms` : undefined,
      activeKey: 'bandwidth',
      activeTitle: '检测可用带宽（下载测速）',
    });

    // 慢网保护：某块耗时 > 2,200ms 立即停止加大块
    if (blockElapsedMs > SPEED_SLOW_BLOCK_STOP_MS) {
      break;
    }

    // 极快网络补测 1 块 6 MB 以吃满高带宽（严格不超过 13.25 MB 硬上限）
    if (
      !downFastExtraAdded &&
      targetBytes === 4 * 1024 * 1024 &&
      blockElapsedMs < SPEED_DOWN_FAST_THRESHOLD_MS &&
      totalDownBytes + SPEED_DOWN_FAST_EXTRA <= SPEED_DOWN_MAX_TOTAL_BYTES
    ) {
      downFastExtraAdded = true;
      downPlan = [...downPlan, SPEED_DOWN_FAST_EXTRA];
    }
  }

  if (params.isAbortedByCaller()) throw makeAbortError();

  const downMbps = pickHighPercentileMbps(
    validDownSamples.length > 0 ? validDownSamples : allDownSamples,
  );
  const downloadLoadedMs = medianOf(downloadLoadPings);
  const downloadDeltaMs =
    downloadLoadedMs !== null && speedIdleMs !== null
      ? Math.max(0, Math.round(downloadLoadedMs - speedIdleMs))
      : null;

  // 若下载完全失败且未切后台，不必继续上传消耗时间
  if (downMbps === null && !params.isInterruptedByVisibility()) {
    return {
      succeeded: false,
      failed: true,
      downMbps: null,
      upMbps: null,
      speedIdleMs,
      downloadLoadedMs: null,
      uploadLoadedMs: null,
      downloadDeltaMs: null,
      uploadDeltaMs: null,
      peakDeltaMs: null,
      totalDownBytes,
      totalUpBytes: 0,
      colo,
      nodeLabel: null,
    };
  }

  // 3. 渐进上传测速 + 并发上传负载 Ping（真实 Bufferbloat！）
  const validUpSamples: number[] = [];
  const allUpSamples: number[] = [];
  const uploadLoadPings: number[] = [];
  let totalUpBytes = 0;
  let lastUpMbps: number | null = null;
  let upPlan: number[] = [...SPEED_UP_SEQUENCE];
  let upFastExtraAdded = false;
  let cachedPayload: Uint8Array<ArrayBuffer> | null = null;

  const getUploadSlice = (size: number): Uint8Array<ArrayBuffer> => {
    if (!cachedPayload || cachedPayload.byteLength < size) {
      cachedPayload = createIncompressibleBuffer(size);
    }
    return cachedPayload.subarray(0, size);
  };

  for (let idx = 0; idx < upPlan.length; idx += 1) {
    if (signal.aborted || params.isInterruptedByVisibility()) break;
    const targetBytes = upPlan[idx];
    if (totalUpBytes + targetBytes > SPEED_UP_MAX_TOTAL_BYTES) break;

    const nonce = `ul-${idx}-${randomNonce()}`;
    const url = endpoint.upUrl(nonce);
    const payload = getUploadSlice(targetBytes);
    const shouldLoadPing =
      targetBytes >= 512 * 1024 && uploadLoadPings.length < SPEED_MAX_LOAD_PINGS;

    let loadCtrl: LoadPingController | null = null;
    if (shouldLoadPing) {
      loadCtrl = startConcurrentLoadPings({
        endpoint,
        fetchImpl,
        signal,
        samples: uploadLoadPings,
        maxSamples: SPEED_MAX_LOAD_PINGS,
        intervalMs: loadPingIntervalMs,
        onSample: (_ms, nextColo) => {
          updateColo(nextColo);
          const curLoaded = medianOf(uploadLoadPings);
          const curUpDelta =
            curLoaded !== null && speedIdleMs !== null
              ? Math.max(0, Math.round(curLoaded - speedIdleMs))
              : null;
          params.onUpdate({
            phase: 'up',
            progressRatio: 0.58 + ((idx + 0.5) / (upPlan.length + 1)) * 0.4,
            downMbps,
            upMbps: lastUpMbps,
            downloadDeltaMs,
            uploadDeltaMs: curUpDelta,
            bandwidthReadout:
              downMbps !== null
                ? lastUpMbps !== null
                  ? `下载 ${downMbps.toFixed(1)} · 上传 ${lastUpMbps.toFixed(1)} Mbps`
                  : `下载 ${downMbps.toFixed(1)} Mbps · 上传测速中…`
                : '上传测速中…',
            bufferbloatReadout:
              curUpDelta !== null ? `上传满载 +${curUpDelta} ms` : '并行监测上传高负载延迟…',
            activeKey: 'bufferbloat',
            activeTitle: '检测上传速率与高负载抗压',
          });
        },
      });
    }

    const startedAt = perfNow();
    let blockElapsedMs = 0;
    let blockSucceeded = false;
    try {
      const { response } = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          headers: { 'Content-Type': endpoint.upContentType },
          body: payload,
          timeoutMs: 8000,
          signal,
        },
        fetchImpl,
      );
      if (response.ok) {
        updateColo(extractColoFromResponse(response, endpoint.coloHeader));
        await response.text().catch(() => '');
        if (!signal.aborted && !params.isInterruptedByVisibility()) {
          blockElapsedMs = Math.max(1, perfNow() - startedAt);
          totalUpBytes += targetBytes;

          const timingMs = readTransferTimingDurationMs(nonce, 'up');
          const effectiveMs = timingMs ?? blockElapsedMs;
          const mbps = bytesDurationToMbps(targetBytes, effectiveMs);
          allUpSamples.push(mbps);
          if (effectiveMs >= SPEED_MIN_VALID_SAMPLE_MS) {
            validUpSamples.push(mbps);
          }
          lastUpMbps = pickHighPercentileMbps(
            validUpSamples.length > 0 ? validUpSamples : allUpSamples,
          );
          blockSucceeded = true;
        }
      }
    } catch {
      if (params.isAbortedByCaller()) {
        await loadCtrl?.stopAndAwait();
        throw makeAbortError();
      }
    } finally {
      await loadCtrl?.stopAndAwait();
    }

    if (params.isAbortedByCaller()) throw makeAbortError();
    if (params.isInterruptedByVisibility()) break;

    if (!blockSucceeded) {
      if (allUpSamples.length === 0) break;
      continue;
    }

    const curUpLoaded = medianOf(uploadLoadPings);
    const curUpDelta =
      curUpLoaded !== null && speedIdleMs !== null
        ? Math.max(0, Math.round(curUpLoaded - speedIdleMs))
        : null;

    params.onUpdate({
      phase: 'up',
      progressRatio: 0.58 + ((idx + 1) / (upPlan.length + 1)) * 0.4,
      downMbps,
      upMbps: lastUpMbps,
      downloadDeltaMs,
      uploadDeltaMs: curUpDelta,
      bandwidthReadout:
        downMbps !== null && lastUpMbps !== null
          ? `下载 ${downMbps.toFixed(1)} · 上传 ${lastUpMbps.toFixed(1)} Mbps`
          : downMbps !== null
            ? `下载 ${downMbps.toFixed(1)} Mbps`
            : '上传测速中…',
      bufferbloatReadout:
        curUpDelta !== null
          ? `上传满载 +${curUpDelta} ms`
          : downloadDeltaMs !== null
            ? `下载满载 +${downloadDeltaMs} ms`
            : undefined,
      activeKey: 'bufferbloat',
      activeTitle: '检测上传速率与高负载抗压',
    });

    if (blockElapsedMs > SPEED_SLOW_BLOCK_STOP_MS) {
      break;
    }

    if (
      !upFastExtraAdded &&
      targetBytes === 2 * 1024 * 1024 &&
      blockElapsedMs < SPEED_UP_FAST_THRESHOLD_MS &&
      totalUpBytes + SPEED_UP_FAST_EXTRA <= SPEED_UP_MAX_TOTAL_BYTES
    ) {
      upFastExtraAdded = true;
      upPlan = [...upPlan, SPEED_UP_FAST_EXTRA];
    }
  }

  if (params.isAbortedByCaller()) throw makeAbortError();

  const upMbps = pickHighPercentileMbps(
    validUpSamples.length > 0 ? validUpSamples : allUpSamples,
  );
  const uploadLoadedMs = medianOf(uploadLoadPings);
  const uploadDeltaMs =
    uploadLoadedMs !== null && speedIdleMs !== null
      ? Math.max(0, Math.round(uploadLoadedMs - speedIdleMs))
      : null;

  const hasLoadDelta = uploadDeltaMs !== null || downloadDeltaMs !== null;
  const peakDeltaMs = hasLoadDelta
    ? Math.max(uploadDeltaMs ?? 0, downloadDeltaMs ?? 0)
    : null;

  const succeeded = downMbps !== null;

  return {
    succeeded,
    failed: !succeeded && !params.isInterruptedByVisibility(),
    downMbps,
    upMbps,
    speedIdleMs,
    downloadLoadedMs,
    uploadLoadedMs,
    downloadDeltaMs,
    uploadDeltaMs,
    peakDeltaMs,
    totalDownBytes,
    totalUpBytes,
    colo,
    nodeLabel: succeeded ? endpoint.formatNodeLabel(colo) : null,
  };
}

function makeSafetyNonce(): string {
  const raw = `nb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
}

function isValidSafetyApiPayload(
  value: unknown,
  expectedNonce: string,
): value is BoostSafetyApiResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (obj.ok !== true || obj.nonce !== expectedNonce) return false;
  const transport = obj.transport as Record<string, unknown> | undefined;
  const exit = obj.exit as Record<string, unknown> | undefined;
  if (!transport || !Array.isArray(transport.proxySignals)) return false;
  if (!exit || typeof exit.level !== 'string' || typeof exit.reason !== 'string') return false;
  if (typeof obj.datasetsLoaded !== 'boolean') return false;
  return true;
}

async function fetchSafetyApi(
  safetyBaseUrl: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<BoostSafetyApiOutcome> {
  if (signal.aborted) {
    return { kind: 'unavailable', httpStatus: null };
  }
  const nonce = makeSafetyNonce();
  const sep = safetyBaseUrl.includes('?') ? '&' : '?';
  const url = `${safetyBaseUrl}${sep}n=${encodeURIComponent(nonce)}`;
  try {
    const { response } = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'manual',
        timeoutMs: 3000,
        signal,
      },
      fetchImpl,
    );

    if (
      response.type === 'opaqueredirect' ||
      (response.status >= 300 && response.status < 400)
    ) {
      return { kind: 'opaque_redirect', httpStatus: response.status };
    }
    if (response.status === 511) {
      return { kind: 'captive_portal_511', httpStatus: 511 };
    }
    if (response.status === 429) {
      return { kind: 'rate_limited', httpStatus: 429 };
    }
    if (!response.ok) {
      return { kind: 'unavailable', httpStatus: response.status };
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: 'tampered_body', httpStatus: response.status };
    }

    if (!isValidSafetyApiPayload(parsed, nonce)) {
      return { kind: 'tampered_body', httpStatus: response.status };
    }

    return {
      kind: 'ok',
      data: parsed,
      httpStatus: response.status,
    };
  } catch {
    return { kind: 'unavailable', httpStatus: null };
  }
}

function sanitizeSafetyReport(report: BoostSafetyReport): BoostSafetyReport {
  return {
    ...report,
    headline: sanitizeBoostText(report.headline),
    shortSummary: sanitizeBoostText(report.shortSummary),
    boundaryNote: sanitizeBoostText(report.boundaryNote),
    checks: report.checks.map((item) => ({
      ...item,
      label: sanitizeBoostText(item.label),
      shortReadout: sanitizeBoostText(item.shortReadout),
      detail: sanitizeBoostText(item.detail),
      boundary: sanitizeBoostText(item.boundary),
      ...(item.actionHint != null ? { actionHint: sanitizeBoostText(item.actionHint) } : {}),
    })),
    blindSpots: report.blindSpots.map((spot) => ({
      ...spot,
      label: sanitizeBoostText(spot.label),
      reason: sanitizeBoostText(spot.reason),
      envFocus: sanitizeBoostText(spot.envFocus),
    })),
  };
}

function formatSafetyStepReadout(safety: BoostSafetyReport): string {
  if (safety.overall === 'risk') {
    return `发现 ${Math.max(1, safety.counts.risk)} 项风险`;
  }
  if (safety.overall === 'warn') {
    return `发现 ${Math.max(1, safety.counts.warn)} 项提醒`;
  }
  if (safety.overall === 'ok') {
    return '未见明显异常';
  }
  return '部分受限 · 报告中查看';
}

// ============================================================================
// 真实浏览器体检主编排器
// ============================================================================

export async function runNetworkBoostScan(options: BoostScanOptions = {}): Promise<BoostReport> {
  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    throw makeAbortError();
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const pingBaseUrl = options.pingBaseUrl ?? '/api/network-boost/ping';
  const safetyBaseUrl = options.safetyBaseUrl ?? '/api/network-boost/safety';
  const pingCount = Math.max(6, Math.min(12, Math.round(options.pingCount ?? 10)));
  const pingIntervalMs = Math.max(0, options.pingIntervalMs ?? 350);
  const includeSpeedTest = options.includeSpeedTest !== false;
  const speedLoadPingIntervalMs = Math.max(
    0,
    options.speedLoadPingIntervalMs ?? SPEED_DEFAULT_LOAD_PING_INTERVAL_MS,
  );

  const scanController = new AbortController();
  let interruptedByVisibility = false;
  let abortedByCaller = false;

  const onExternalAbort = () => {
    abortedByCaller = true;
    scanController.abort();
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      interruptedByVisibility = true;
      scanController.abort();
    }
  };
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  // 安全与隐私步骤固定位于「线路健康」之后、「可用带宽」之前（完整与省流模式均展示）
  const baseSteps: BoostScanStepProgress[] = BOOST_DIMENSIONS.slice(0, 3).map((dim) => ({
    key: dim.key,
    label: dim.label,
    status: 'pending',
    readout: '等待中',
  }));
  const safetyStepInit: BoostScanStepProgress = {
    key: 'safety',
    label: '安全与隐私',
    status: 'pending',
    readout: '等待中',
  };
  const speedStepsInit: BoostScanStepProgress[] = includeSpeedTest
    ? BOOST_DIMENSIONS.slice(3).map((dim) => ({
        key: dim.key,
        label: dim.label,
        status: 'pending',
        readout: '等待中',
      }))
    : [];
  const steps: BoostScanStepProgress[] = [...baseSteps, safetyStepInit, ...speedStepsInit];
  const SAFETY_STEP_IDX = 3;
  const BANDWIDTH_STEP_IDX = 4;
  const BUFFERBLOAT_STEP_IDX = 5;

  const emitProgress = (
    percent: number,
    activeKey: BoostScanStepKey | null,
    activeTitle: string,
    telemetry?:
      | number
      | null
      | {
          latestPingMs?: number | null;
          latestDownMbps?: number | null;
          latestUpMbps?: number | null;
          latestLoadDeltaMs?: number | null;
        },
  ) => {
    if (!options.onProgress || abortedByCaller) return;
    const ext =
      typeof telemetry === 'object' && telemetry !== null
        ? telemetry
        : { latestPingMs: telemetry ?? null };
    options.onProgress({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      activeKey,
      activeTitle,
      steps: steps.map((s) => ({ ...s })),
      latestPingMs: ext.latestPingMs ?? null,
      latestDownMbps: ext.latestDownMbps ?? null,
      latestUpMbps: ext.latestUpMbps ?? null,
      latestLoadDeltaMs: ext.latestLoadDeltaMs ?? null,
      interruptedByVisibility,
    });
  };

  // 按是否开启 5 项测速动态分配进度权重，保证 0% -> 100% 平滑推进
  const pScale = includeSpeedTest ? 0.58 : 1;

  try {
    // ------------------------------------------------------------------
    // 阶段 1：网页起手（3 轮同源无缓存短请求 + Resource Timing + DNS 解析器观测）
    // ------------------------------------------------------------------
    steps[0] = { ...steps[0], status: 'running', readout: '正在发起首包探测…' };
    emitProgress(
      6 * pScale,
      'page_start',
      options.isRetest ? '重新检测网页起手' : '检测网页起手（查网址与首包）',
    );

    const shouldUseDnsObserver = !options.fetchImpl && typeof window !== 'undefined';
    const dnsTask = runDnsLeakProbe({
      signal: scanController.signal,
      fetchImpl,
      timeoutMs: 4000,
      useObserver: false,
      counts: {
        browserleaksV4: 1,
        browserleaksV6: 0,
        fastly: 1,
        surfsharkFallback: 1,
      },
    }).catch(() => null);
    const dnsObserverTask: Promise<ObserveDnsDetailedResult> = shouldUseDnsObserver
      ? observeDnsDetailed(fetchImpl, scanController.signal).catch(() => ({
          resolvers: [],
          probeRan: false,
          unexpectedHttpResponse: false,
        }))
      : Promise.resolve({
          resolvers: [],
          probeRan: false,
          unexpectedHttpResponse: false,
        });

    const exactDnsSamples: number[] = [];
    const connectSamples: number[] = [];
    const ttfbSamples: number[] = [];

    for (let i = 0; i < 3; i += 1) {
      if (scanController.signal.aborted) break;
      const nonce = `${randomNonce()}-${i}`;
      const url = `${pingBaseUrl}?r=${encodeURIComponent(nonce)}`;
      const startedAt = perfNow();
      try {
        const { response, latencyMs } = await fetchWithTimeout(
          url,
          { method: 'GET', cache: 'no-store', timeoutMs: 3000, signal: scanController.signal },
          fetchImpl,
        );
        if (response.ok) {
          await response.text().catch(() => '');
          const timing = readResourceTiming(`r=${encodeURIComponent(nonce)}`);
          if (timing.hasExactDns && timing.dnsMs !== null) {
            exactDnsSamples.push(timing.dnsMs);
          }
          if (timing.connectMs !== null) {
            connectSamples.push(timing.connectMs);
          }
          const observedTtfb = timing.ttfbMs ?? Math.max(1, latencyMs || Math.round(perfNow() - startedAt));
          ttfbSamples.push(observedTtfb);

          steps[0] = {
            ...steps[0],
            status: 'running',
            readout:
              exactDnsSamples.length > 0
                ? `查网址 ${exactDnsSamples.join(' · ')} ms`
                : `首包 ${ttfbSamples.join(' · ')} ms`,
          };
          emitProgress(
            (10 + (i + 1) * 6) * pScale,
            'page_start',
            '检测网页起手（查网址与首包）',
            observedTtfb,
          );
        }
      } catch {
        if (abortedByCaller) throw makeAbortError();
        if (interruptedByVisibility) break;
      }
      if (i < 2 && !scanController.signal.aborted) {
        try {
          await abortableDelay(Math.min(180, pingIntervalMs), scanController.signal);
        } catch {
          if (abortedByCaller) throw makeAbortError();
          break;
        }
      }
    }

    if (abortedByCaller) throw makeAbortError();

    const dnsMedianMs = medianOf(exactDnsSamples);
    const connectMedianMs = medianOf(connectSamples);
    const ttfbMedianMs = medianOf(ttfbSamples);
    const dnsExactTiming = exactDnsSamples.length > 0 && dnsMedianMs !== null;

    steps[0] = {
      ...steps[0],
      status: interruptedByVisibility ? 'interrupted' : 'done',
      readout: dnsExactTiming
        ? `查网址中位 ${dnsMedianMs} ms`
        : ttfbMedianMs !== null
          ? `首包中位 ${ttfbMedianMs} ms`
          : '首包采样未完成',
    };
    emitProgress(30 * pScale, 'stability', '检测连接稳定（连续短请求采样）');

    // ------------------------------------------------------------------
    // 阶段 2：连接稳定（10–12 次轻量 ping，流式回调跳动读数）
    // ------------------------------------------------------------------
    const pingSamples: number[] = [];
    let pingTimeouts = 0;

    if (!interruptedByVisibility) {
      steps[1] = { ...steps[1], status: 'running', readout: `采样 0/${pingCount}` };
      emitProgress(32 * pScale, 'stability', '检测连接稳定（连续短请求采样）');

      for (let i = 0; i < pingCount; i += 1) {
        if (scanController.signal.aborted) break;
        const url = `${pingBaseUrl}?n=${i + 1}&t=${encodeURIComponent(randomNonce())}`;
        const startedAt = perfNow();
        try {
          const { response, latencyMs } = await fetchWithTimeout(
            url,
            { method: 'GET', cache: 'no-store', timeoutMs: 2500, signal: scanController.signal },
            fetchImpl,
          );
          if (response.ok) {
            await response.text().catch(() => '');
            const sampleMs = Math.max(1, latencyMs || Math.round(perfNow() - startedAt));
            pingSamples.push(sampleMs);
            const recent = pingSamples.slice(-3).join(' · ');
            steps[1] = {
              ...steps[1],
              status: 'running',
              readout: `${recent} ms（${i + 1}/${pingCount}）`,
            };
            emitProgress(
              (32 + ((i + 1) / pingCount) * 34) * pScale,
              'stability',
              '检测连接稳定（连续短请求采样）',
              sampleMs,
            );
          } else {
            pingTimeouts += 1;
          }
        } catch {
          if (abortedByCaller) throw makeAbortError();
          // 切后台中断绝不记为超时！
          if (interruptedByVisibility) break;
          pingTimeouts += 1;
          steps[1] = {
            ...steps[1],
            status: 'running',
            readout: `第 ${i + 1}/${pingCount} 次超时`,
          };
          emitProgress(
            (32 + ((i + 1) / pingCount) * 34) * pScale,
            'stability',
            '检测连接稳定（连续短请求采样）',
            null,
          );
        }

        if (i < pingCount - 1 && !scanController.signal.aborted) {
          try {
            await abortableDelay(pingIntervalMs, scanController.signal);
          } catch {
            if (abortedByCaller) throw makeAbortError();
            break;
          }
        }
      }
    }

    if (abortedByCaller) throw makeAbortError();

    const pingMedianMs = medianOf(pingSamples);
    const pingP95Ms = percentileOf(pingSamples, 95);
    const pingJitterMs = jitterOf(pingSamples);
    const pingSpikes = countSpikes(pingSamples, pingMedianMs);

    steps[1] = {
      ...steps[1],
      status: interruptedByVisibility ? 'interrupted' : 'done',
      readout:
        pingMedianMs !== null
          ? `${pingMedianMs} ms · ${pingSpikes === 0 ? '零突增' : `${pingSpikes} 次突增`}`
          : interruptedByVisibility
            ? '切后台已中断'
            : '采样超时',
    };
    emitProgress(68 * pScale, 'route_health', '检测线路健康（双栈与分流状态）');

    // ------------------------------------------------------------------
    // 阶段 3：线路健康 + 安全与隐私三路并发（runEgressProbe + safetyApiTask + webrtcTask）
    // ------------------------------------------------------------------
    let egressBundle: EgressProbeBundle | null = null;
    let egressReport: EgressReport | null = null;
    let mainIp: string | null = null;
    let mainCountry: string | null = null;
    let whoResult: { ip: string; country?: string | null; source: 'site' | 'echo' } | null = null;
    let safetyApiOutcome: BoostSafetyApiOutcome | null = null;
    let rawWebRtcProbe: ProbeResult<WebRtcReport> | null = null;

    if (!interruptedByVisibility) {
      steps[2] = { ...steps[2], status: 'running', readout: '正在检测 IPv4 / IPv6 与出口路径…' };
      steps[SAFETY_STEP_IDX] = {
        ...steps[SAFETY_STEP_IDX],
        status: 'running',
        readout: '核对传输加密与泄露风险…',
      };
      emitProgress(72 * pScale, 'route_health', '检测线路健康与安全隐私');

      const safetyApiTask = fetchSafetyApi(safetyBaseUrl, fetchImpl, scanController.signal);
      const hasRtcSupport =
        typeof window !== 'undefined' &&
        Boolean(
          window.RTCPeerConnection ||
            (window as unknown as { webkitRTCPeerConnection?: typeof RTCPeerConnection })
              .webkitRTCPeerConnection,
        );
      const webrtcTask: Promise<ProbeResult<WebRtcReport> | null> = hasRtcSupport
        ? runWebRtcProbe({ timeoutMs: 2800, signal: scanController.signal }).catch(() => null)
        : Promise.resolve(null);

      whoResult = await resolveCurrentAddressWithFetch(
        scanController.signal,
        options.fetchImpl,
      ).catch(() => null);
      if (abortedByCaller) throw makeAbortError();

      mainIp = whoResult?.ip ?? null;
      mainCountry = whoResult?.country ?? null;

      if (!interruptedByVisibility) {
        try {
          egressBundle = await runEgressProbe({
            egressProfile: 'home',
            stackOnly: false,
            signal: scanController.signal,
            fetchImpl,
            timeoutMs: 3600,
            concurrency: 6,
            selfIp: whoResult?.source === 'site' ? whoResult.ip : null,
            selfCountry: whoResult?.country ?? null,
            onProgress: (partial) => {
              if (abortedByCaller || interruptedByVisibility) return;
              const reachable = partial.data?.reachableCount ?? 0;
              steps[2] = {
                ...steps[2],
                status: 'running',
                readout: reachable > 0 ? `已探测 ${reachable} 个站点…` : '双栈连通性核验中…',
              };
              emitProgress(
                Math.min(90, 74 + Math.min(16, reachable * 1.4)) * pScale,
                'route_health',
                '检测线路健康与安全隐私',
              );
            },
          });
          egressReport = egressBundle.probe.data ?? null;
        } catch {
          if (abortedByCaller) throw makeAbortError();
        }
      }

      [safetyApiOutcome, rawWebRtcProbe] = await Promise.all([safetyApiTask, webrtcTask]);
    }

    if (abortedByCaller) throw makeAbortError();

    const [dnsProbeResult, dnsObserverResult] = await Promise.all([dnsTask, dnsObserverTask]);
    const mergedDnsResolvers = deduplicateResolvers([
      ...dnsObserverResult.resolvers,
      ...(dnsProbeResult?.data?.resolvers ?? []),
    ]);

    // 确定双轨出口国家（严格仅停留在内存中比对，绝不落盘或写入报告文本）
    const safetyCountry =
      safetyApiOutcome?.kind === 'ok' ? (safetyApiOutcome.data?.exit.countryCode ?? null) : null;
    const siteExitCountry =
      (whoResult?.source === 'site' ? (whoResult.country ?? null) : null) ?? safetyCountry;
    const globalCountryEndpoint = egressReport?.endpoints.find(
      (e) => e.reachable && e.category === 'global' && Boolean(e.country),
    );
    const intlExitCountry =
      egressBundle?.traces.cloudflare?.loc ??
      globalCountryEndpoint?.country ??
      (whoResult?.source === 'echo' ? (whoResult.country ?? null) : null) ??
      siteExitCountry;
    const primaryExitIp = egressReport?.ipv4 ?? mainIp ?? null;
    const primaryCountry = intlExitCountry ?? siteExitCountry ?? mainCountry ?? null;
    const chinaExitIp = egressReport?.chinaIp ?? null;

    // 同步重算 DNS 与 WebRTC（0 额外网络请求）
    const reevaluatedDnsData: DnsLeakReport | null =
      dnsProbeResult?.data && dnsObserverResult.resolvers.length === 0
        ? (reevaluateDnsProbe(dnsProbeResult, primaryCountry).data ?? dnsProbeResult.data)
        : mergedDnsResolvers.length > 0
          ? evaluateDnsResolvers(mergedDnsResolvers, {
              exitCountry: primaryCountry,
              beta: dnsProbeResult?.data?.beta ?? false,
              latencyMs: dnsProbeResult?.latencyMs ?? 0,
            })
          : (dnsProbeResult?.data ?? null);
    const resolverNames = summarizeResolverNames(reevaluatedDnsData);

    const httpExitIps = [
      ...new Set(
        [primaryExitIp, mainIp, egressReport?.ipv4, egressReport?.ipv6].filter(
          (ip): ip is string => Boolean(ip && isPublicIp(ip)),
        ),
      ),
    ];
    const reevaluatedWebRtc = rawWebRtcProbe
      ? reevaluateWebRtcProbe(rawWebRtcProbe, {
          httpExitIps,
          primaryCountry,
          chinaIp: chinaExitIp,
        })
      : null;

    // ------------------------------------------------------------------
    // 汇总分析与脱敏报告构建（绝不在任何字段写入公网 IP）
    // ------------------------------------------------------------------
    const v6Detail = getObservedIpv6Detail(egressReport, primaryCountry);
    const splitAssessment = assessSplitRouting({
      mainIp: primaryExitIp,
      mainCountry: primaryCountry,
      webrtc: reevaluatedWebRtc?.data ?? null,
      egress: egressReport,
    });

    const ipv4Ep = egressReport?.endpoints.find((e) => e.id === 'ipv4');
    const ipv6Ep = egressReport?.endpoints.find((e) => e.id === 'ipv6');
    const chinaEp = egressReport?.endpoints.find((e) => e.id === 'china');
    const chinaCfEp = egressReport?.endpoints.find((e) => e.id === 'china_cf');
    const dualEp = egressReport?.endpoints.find((e) => e.id === 'ipify_dual');
    const intlEndpoints = (egressReport?.endpoints ?? []).filter(
      (e) => e.reachable && e.category !== 'china' && e.category !== 'self' && e.latencyMs > 0,
    );

    const hasIpv4 = Boolean(egressReport?.ipv4 || mainIp || (pingSamples.length > 0 && !egressReport));
    const hasIntlIpv6 = v6Detail.scope === 'international';
    const hasDomesticIpv6 = v6Detail.scope === 'domestic_only';
    const ipv6CrossRegion = v6Detail.hasCrossRegionConflict;

    const domesticLatencyMs =
      chinaEp?.reachable && chinaEp.latencyMs > 0
        ? chinaEp.latencyMs
        : chinaCfEp?.reachable && chinaCfEp.latencyMs > 0
          ? chinaCfEp.latencyMs
          : null;
    const intlLatencyMs = medianOf(intlEndpoints.map((e) => e.latencyMs));

    const dualVsV4Delta =
      dualEp?.reachable && ipv4Ep?.reachable
        ? dualEp.latencyMs - ipv4Ep.latencyMs
        : 0;
    const ipv6TimeoutMs =
      ipv6Ep && !ipv6Ep.reachable && ipv6Ep.latencyMs >= 1500 ? ipv6Ep.latencyMs : null;

    // 审慎判定半残 IPv6 黑洞：
    // 1. 双栈域名比纯 IPv4 慢 >= 1200ms 且国际纯 IPv6 失败；或
    // 2. 国内双栈观测到 IPv6、但国际纯 IPv6 超时 >= 1800ms 且 IPv4 正常偏快
    const ipv6Blackhole = Boolean(
      hasIpv4 &&
        !hasIntlIpv6 &&
        ((ipv6TimeoutMs !== null && dualVsV4Delta >= 1200) ||
          (hasDomesticIpv6 && ipv6TimeoutMs !== null && ipv6TimeoutMs >= 1800 && (ipv4Ep?.latencyMs ?? 999) < 350)),
    );

    // 审慎判定国内出口绕行代理：
    // 1. 国内探测站明确回显非中国国家码，或 myip.ipip.net 返回非中国归属地；或
    // 2. 主出口在海外且国内站回显与主出口完全相同（全局代理特征）；或
    // 3. 国内探测点延迟 >= 180ms 且明显高于同源直连参考
    const chinaEchoSameAsForeignExit = Boolean(
      chinaEp?.reachable &&
        chinaEp.ip &&
        egressReport?.ipv4 &&
        chinaEp.ip === egressReport.ipv4 &&
        mainCountry &&
        mainCountry !== 'CN',
    );
    const chinaEchoForeignCountry = Boolean(
      chinaEp?.reachable &&
        ((chinaEp.country && chinaEp.country !== 'CN') ||
          (chinaEp.source === 'myip.ipip.net/json' &&
            Boolean(chinaEp.note) &&
            !chinaEp.note!.includes('中国'))),
    );
    const domesticDetourSuspected = Boolean(
      chinaEchoForeignCountry ||
        chinaEchoSameAsForeignExit ||
        (domesticLatencyMs !== null &&
          domesticLatencyMs >= 180 &&
          (pingMedianMs === null || domesticLatencyMs > pingMedianMs * 1.6)),
    );

    const splitRoutingNormal = !domesticDetourSuspected && splitAssessment.ipv6 !== 'cross_border';
    const reachableEndpoints = egressReport?.reachableCount ?? (pingSamples.length > 0 ? 1 : 0);

    const traceTls =
      egressBundle?.traces.cloudflare?.tls ?? egressBundle?.traces.chinaCf?.tls ?? null;
    const hasProxyOrSplitSignal = Boolean(
      domesticDetourSuspected ||
        egressReport?.splitRoutingDetected ||
        (safetyApiOutcome?.kind === 'ok' &&
          ((safetyApiOutcome.data?.transport.proxySignals.length ?? 0) > 0 ||
            safetyApiOutcome.data?.exit.exitKind === 'vpn_or_relay')),
    );
    const pageProtocol =
      typeof window !== 'undefined' && window.location ? window.location.protocol : null;
    const pageHostname =
      typeof window !== 'undefined' && window.location ? window.location.hostname : null;
    const isSecureContext =
      typeof window !== 'undefined' && typeof window.isSecureContext === 'boolean'
        ? window.isSecureContext
        : null;

    const safetyReport = sanitizeSafetyReport(
      evaluateBoostSafety({
        env: options.env,
        pageProtocol,
        pageHostname,
        isSecureContext,
        safetyApi: safetyApiOutcome,
        traceTls,
        dnsObserver: dnsObserverResult,
        dnsResolvers: mergedDnsResolvers,
        intlExitCountry,
        siteExitCountry,
        webrtcReport: reevaluatedWebRtc?.data ?? null,
        splitAssessment,
        primaryExitIp,
        primaryCountry,
        chinaExitIp,
        hasProxyOrSplitSignal,
      }),
    );

    steps[2] = {
      ...steps[2],
      status: interruptedByVisibility ? 'interrupted' : 'done',
      readout: domesticDetourSuspected
        ? '疑似经海外绕行'
        : ipv6Blackhole
          ? 'IPv6 超时异常'
          : hasIntlIpv6 || hasDomesticIpv6
            ? '双栈正常'
            : hasIpv4
              ? 'IPv4 正常'
              : '未完成探测',
    };

    steps[SAFETY_STEP_IDX] = {
      ...steps[SAFETY_STEP_IDX],
      status: interruptedByVisibility ? 'interrupted' : 'done',
      readout: interruptedByVisibility ? '切后台已中断' : formatSafetyStepReadout(safetyReport),
    };
    emitProgress(
      95 * pScale,
      includeSpeedTest ? 'bandwidth' : 'safety',
      includeSpeedTest ? '准备可用带宽与高负载抗压测速' : '完成安全与隐私体检',
    );

    // ------------------------------------------------------------------
    // 阶段 4 & 5：真实渐进下载/上传测速 + 同节点并发高负载抗压（默认开启；关闭时 0 测速请求）
    // ------------------------------------------------------------------
    let speedResult: SpeedTestRunResult | null = null;

    if (includeSpeedTest) {
      if (interruptedByVisibility) {
        steps[BANDWIDTH_STEP_IDX] = {
          ...steps[BANDWIDTH_STEP_IDX],
          status: 'interrupted',
          readout: '切后台已中断',
        };
        steps[BUFFERBLOAT_STEP_IDX] = {
          ...steps[BUFFERBLOAT_STEP_IDX],
          status: 'interrupted',
          readout: '切后台已中断',
        };
      } else {
        const endpoint = resolveSpeedEndpointConfig(options.speedEndpoint);
        steps[BANDWIDTH_STEP_IDX] = {
          ...steps[BANDWIDTH_STEP_IDX],
          status: 'running',
          readout: '准备下载与上传测速…',
        };
        steps[BUFFERBLOAT_STEP_IDX] = {
          ...steps[BUFFERBLOAT_STEP_IDX],
          status: 'pending',
          readout: '等待高负载并发采样',
        };
        emitProgress(60, 'bandwidth', '检测可用带宽与高负载抗压');

        speedResult = await runRealSpeedAndLoadTest({
          endpoint,
          fetchImpl,
          signal: scanController.signal,
          loadPingIntervalMs: speedLoadPingIntervalMs,
          isAbortedByCaller: () => abortedByCaller,
          isInterruptedByVisibility: () => interruptedByVisibility,
          onUpdate: (upd) => {
            if (abortedByCaller || interruptedByVisibility) return;
            steps[BANDWIDTH_STEP_IDX] = {
              ...steps[BANDWIDTH_STEP_IDX],
              status: upd.phase === 'up' && upd.downMbps !== null ? 'running' : 'running',
              readout: upd.bandwidthReadout,
            };
            if (upd.bufferbloatReadout) {
              steps[BUFFERBLOAT_STEP_IDX] = {
                ...steps[BUFFERBLOAT_STEP_IDX],
                status: 'running',
                readout: upd.bufferbloatReadout,
              };
            }
            const curPeakDelta =
              upd.uploadDeltaMs !== undefined && upd.uploadDeltaMs !== null
                ? Math.max(upd.uploadDeltaMs, upd.downloadDeltaMs ?? 0)
                : (upd.downloadDeltaMs ?? null);
            emitProgress(60 + upd.progressRatio * 38, upd.activeKey, upd.activeTitle, {
              latestDownMbps: upd.downMbps ?? null,
              latestUpMbps: upd.upMbps ?? null,
              latestLoadDeltaMs: curPeakDelta,
            });
          },
        });

        if (abortedByCaller) throw makeAbortError();

        if (interruptedByVisibility) {
          steps[BANDWIDTH_STEP_IDX] = {
            ...steps[BANDWIDTH_STEP_IDX],
            status: 'interrupted',
            readout: '切后台已中断',
          };
          steps[BUFFERBLOAT_STEP_IDX] = {
            ...steps[BUFFERBLOAT_STEP_IDX],
            status: 'interrupted',
            readout: '切后台已中断',
          };
        } else if (speedResult.succeeded && speedResult.downMbps !== null) {
          steps[BANDWIDTH_STEP_IDX] = {
            ...steps[BANDWIDTH_STEP_IDX],
            status: 'done',
            readout:
              speedResult.upMbps !== null
                ? `${speedResult.downMbps.toFixed(1)} / ${speedResult.upMbps.toFixed(1)} Mbps`
                : `下载 ${speedResult.downMbps.toFixed(1)} Mbps`,
          };
          if (speedResult.peakDeltaMs !== null) {
            const dominantLabel =
              speedResult.uploadDeltaMs !== null &&
              speedResult.uploadDeltaMs >= (speedResult.downloadDeltaMs ?? 0)
                ? `上传 +${speedResult.uploadDeltaMs} ms`
                : `下载 +${speedResult.downloadDeltaMs ?? speedResult.peakDeltaMs} ms`;
            steps[BUFFERBLOAT_STEP_IDX] = {
              ...steps[BUFFERBLOAT_STEP_IDX],
              status: 'done',
              readout: dominantLabel,
            };
          } else {
            steps[BUFFERBLOAT_STEP_IDX] = {
              ...steps[BUFFERBLOAT_STEP_IDX],
              status: 'skipped',
              readout: '未取得并发负载样本',
            };
          }
        } else {
          steps[BANDWIDTH_STEP_IDX] = {
            ...steps[BANDWIDTH_STEP_IDX],
            status: 'skipped',
            readout: '测速节点暂不可达',
          };
          steps[BUFFERBLOAT_STEP_IDX] = {
            ...steps[BUFFERBLOAT_STEP_IDX],
            status: 'skipped',
            readout: '测速节点暂不可达',
          };
        }
      }
    }

    emitProgress(100, null, interruptedByVisibility ? '检测已因切后台暂停' : '体检完成', {
      latestDownMbps: speedResult?.downMbps ?? null,
      latestUpMbps: speedResult?.upMbps ?? null,
      latestLoadDeltaMs: speedResult?.peakDeltaMs ?? null,
    });

    // 计算已测维度分（3 项基础 + 2 项真实测速/高负载抗压）
    const pageStartMeasured = ttfbMedianMs !== null || dnsMedianMs !== null;
    const protocolFallbackMs = ipv6Blackhole ? (ipv6TimeoutMs ?? 2000) : null;
    const pageStartScore = pageStartMeasured
      ? scorePageStart({
          dnsMs: dnsExactTiming ? dnsMedianMs : null,
          ttfbMs: ttfbMedianMs,
          connectMs: connectMedianMs,
          protocolFallbackMs,
        })
      : null;

    const stabilityMeasured = pingSamples.length > 0 || pingTimeouts > 0;
    const stabilityScore = stabilityMeasured
      ? scoreStability({
          medianMs: pingMedianMs ?? 2500,
          jitterMs: pingJitterMs,
          spikes: pingSpikes,
          timeouts: pingTimeouts,
          totalSamples: Math.max(1, pingSamples.length + pingTimeouts),
        })
      : null;

    const routeMeasured = egressReport !== null || hasIpv4;
    const routeScore = routeMeasured
      ? scoreRouteHealth({
          hasIpv4,
          hasIntlIpv6,
          hasDomesticIpv6,
          ipv6Blackhole,
          ipv6CrossRegion,
          domesticDetour: domesticDetourSuspected,
          splitRoutingNormal,
          reachableEndpoints,
        })
      : null;

    const speedTestSkipped = !includeSpeedTest;
    const speedTestFailed = Boolean(
      includeSpeedTest && !interruptedByVisibility && (!speedResult || speedResult.failed),
    );
    const speedSucceeded = Boolean(includeSpeedTest && speedResult?.succeeded);

    const bandwidthScore =
      speedSucceeded && speedResult?.downMbps !== null && speedResult?.downMbps !== undefined
        ? scoreManualBandwidth(speedResult.downMbps, speedResult.upMbps, 'Mbps')
        : null;

    const bufferbloatScore =
      speedSucceeded &&
      speedResult?.peakDeltaMs !== null &&
      speedResult?.peakDeltaMs !== undefined
        ? scoreBufferbloat(speedResult.peakDeltaMs)
        : null;

    const speedNodeLabel = speedSucceeded ? (speedResult?.nodeLabel ?? null) : null;

    const metrics: BoostScanMetrics = {
      dnsMs: dnsExactTiming ? dnsMedianMs : null,
      dnsExactTiming,
      connectMs: connectMedianMs,
      ttfbMs: ttfbMedianMs,
      firstByteSamplesMs: ttfbSamples,
      resolverNames,
      pingSamplesMs: pingSamples,
      pingMedianMs,
      pingP95Ms,
      pingJitterMs,
      pingSpikes,
      pingTimeouts,
      hasIpv4,
      hasIntlIpv6,
      hasDomesticIpv6,
      ipv6TimeoutMs,
      ipv6CrossRegion,
      domesticLatencyMs,
      intlLatencyMs,
      domesticDetourSuspected,
      splitRoutingNormal,
      reachableEndpoints,
      downMbps: speedSucceeded ? (speedResult?.downMbps ?? null) : null,
      upMbps: speedSucceeded ? (speedResult?.upMbps ?? null) : null,
      loadDeltaMs: speedSucceeded ? (speedResult?.peakDeltaMs ?? null) : null,
      speedIdleMs: speedSucceeded ? (speedResult?.speedIdleMs ?? null) : null,
      downloadLoadedMs: speedSucceeded ? (speedResult?.downloadLoadedMs ?? null) : null,
      uploadLoadedMs: speedSucceeded ? (speedResult?.uploadLoadedMs ?? null) : null,
      downloadDeltaMs: speedSucceeded ? (speedResult?.downloadDeltaMs ?? null) : null,
      uploadDeltaMs: speedSucceeded ? (speedResult?.uploadDeltaMs ?? null) : null,
      speedDownBytes: speedResult?.totalDownBytes ?? 0,
      speedUpBytes: speedResult?.totalUpBytes ?? 0,
      speedColo: speedSucceeded ? (speedResult?.colo ?? null) : null,
    };

    const dimensions = buildLiveDimensions(
      {
        pageStartScore,
        stabilityScore,
        routeScore,
        bandwidthScore,
        bufferbloatScore,
      },
      metrics,
      {
        interruptedByVisibility,
        protocolFallbackMs,
        speedTestSkipped,
        speedTestFailed,
        speedNodeLabel,
      },
    );

    const weighted = computeWeightedSummary(dimensions);
    const { bottleneck, primaryKey, isUploadBloatPrimary } = classifyLiveBottleneck({
      pageStartScore,
      stabilityScore,
      routeScore,
      bandwidthScore,
      bufferbloatScore,
      totalScore: weighted.totalScore,
      domesticDetourSuspected,
      ipv6Blackhole,
      ipv6CrossRegion,
      speedIdleMs: metrics.speedIdleMs ?? null,
      uploadLoadedMs: metrics.uploadLoadedMs ?? null,
      uploadDeltaMs: metrics.uploadDeltaMs ?? null,
    });

    const scenarioId = BOTTLENECK_TO_SCENARIO[bottleneck];
    const narrative = buildLiveNarrative(
      bottleneck,
      metrics,
      { pageStartScore, stabilityScore, routeScore, bandwidthScore, bufferbloatScore },
      {
        primaryKey,
        interruptedByVisibility,
        speedTestSkipped,
        speedTestFailed,
        speedNodeLabel,
        isUploadBloatPrimary,
      },
    );

    return {
      id: `live-${randomNonce()}`,
      createdAt: new Date().toISOString(),
      origin: 'live',
      scenarioId,
      bottleneck,
      primaryKey,
      bottleneckLabel: narrative.bottleneckLabel,
      headline: sanitizeBoostText(narrative.headline),
      summary: sanitizeBoostText(narrative.summary),
      totalScore: weighted.totalScore,
      tier: weighted.tier,
      percentile:
        weighted.totalScore !== null ? computeBlendedPercentile(weighted.totalScore, [], 0) : null,
      measuredCount: weighted.measuredCount,
      measuredWeight: weighted.measuredWeight,
      dimensions,
      chart: narrative.chart,
      shareRows: narrative.shareRows.map(
        ([k, v]) => [sanitizeBoostText(k), sanitizeBoostText(v)] as const,
      ),
      includesSpeedTest: bandwidthScore !== null,
      speedTestSkipped,
      speedTestFailed,
      speedNodeLabel,
      manualBandwidth: null,
      interruptedByVisibility,
      defaultEnvLabel: getEnvOption(options.env)?.label ?? '当前网络',
      metrics,
      safety: safetyReport,
    };
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  }
}

function buildLiveDimensions(
  scores: {
    pageStartScore: number | null;
    stabilityScore: number | null;
    routeScore: number | null;
    bandwidthScore: number | null;
    bufferbloatScore: number | null;
  },
  metrics: BoostScanMetrics,
  ctx: {
    interruptedByVisibility: boolean;
    protocolFallbackMs: number | null;
    speedTestSkipped: boolean;
    speedTestFailed: boolean;
    speedNodeLabel: string | null;
  },
): BoostDimensionResult[] {
  const { interruptedByVisibility, protocolFallbackMs, speedTestSkipped, speedTestFailed } = ctx;
  const nodeLabel = ctx.speedNodeLabel ?? '测速边缘节点';
  const resolverLabel =
    metrics.resolverNames.length > 0 ? `当前解析服务商：${metrics.resolverNames.join('、')}` : '';
  const hasProtocolFallback =
    typeof protocolFallbackMs === 'number' &&
    Number.isFinite(protocolFallbackMs) &&
    protocolFallbackMs >= 1500;
  const fallbackSecLabel = hasProtocolFallback
    ? `${(protocolFallbackMs / 1000).toFixed(1)} s`
    : '';

  const pageStartShort =
    scores.pageStartScore === null
      ? '未完成采样'
      : hasProtocolFallback
        ? `双栈回退 ${fallbackSecLabel}`
        : metrics.dnsExactTiming && metrics.dnsMs !== null
          ? `查网址 ${metrics.dnsMs} ms`
          : `首包 ${metrics.ttfbMs ?? 0} ms`;

  const pageStartSummary =
    scores.pageStartScore === null
      ? interruptedByVisibility
        ? '切后台中断，未取得完整样本'
        : '首包探测超时'
      : hasProtocolFallback
        ? `检测到 IPv6 超时回退（约 ${protocolFallbackMs} ms），访问双栈网站起手会被拖慢${
            metrics.ttfbMs !== null ? ` · 同源首包 ${metrics.ttfbMs} ms` : ''
          }${resolverLabel ? ` · ${resolverLabel}` : ''}`
        : metrics.dnsExactTiming && metrics.dnsMs !== null
          ? `查网址 ${metrics.dnsMs} ms · 首包 ${metrics.ttfbMs ?? 0} ms${
              resolverLabel ? ` · ${resolverLabel}` : ''
            }`
          : `首包响应 ${metrics.ttfbMs ?? 0} ms（连接已复用，按首包评估）${
              resolverLabel ? ` · ${resolverLabel}` : ''
            }`;

  const pageStartDetail =
    scores.pageStartScore === null
      ? '本次未能完整收到网页起手响应，请保持页面在前台并确保网络连通后重新体检。'
      : hasProtocolFallback
        ? `同源短请求首包中位 ${metrics.ttfbMs ?? 0} ms${
            metrics.dnsExactTiming && metrics.dnsMs !== null
              ? `（查网址中位 ${metrics.dnsMs} ms）`
              : ''
          }，但本次同时检测到 IPv6 超时回退（约 ${protocolFallbackMs} ms），访问支持双栈的新网站时浏览器会先等待 IPv6 超时再切回 IPv4，导致网页起手阶段明显拖慢，因此本项得分受回退影响被压低。${
            resolverLabel ? `${resolverLabel}。` : ''
          }`
        : metrics.dnsExactTiming && metrics.dnsMs !== null
          ? `3 轮新鲜无缓存短请求测得查网址中位 ${metrics.dnsMs} ms${
              metrics.connectMs !== null ? `、建立连接 ${metrics.connectMs} ms` : ''
            }、首包中位 ${metrics.ttfbMs ?? 0} ms。${resolverLabel ? `${resolverLabel}。` : ''}`
          : `3 轮同源无缓存短请求首包中位 ${metrics.ttfbMs ?? 0} ms（样本：${metrics.firstByteSamplesMs.join(
              ' / ',
            )} ms）。因浏览器复用已有连接或未暴露独立查网址计时，本项诚实按首包响应综合评估，不伪造 0 ms。${
              resolverLabel ? `${resolverLabel}。` : ''
            }`;

  const stabilityShort =
    scores.stabilityScore === null
      ? '未完成采样'
      : metrics.pingMedianMs !== null
        ? `${metrics.pingMedianMs} ms · ${
            metrics.pingTimeouts > 0
              ? `${metrics.pingTimeouts} 次超时`
              : metrics.pingSpikes === 0
                ? '零突增'
                : `${metrics.pingSpikes} 次突增`
          }`
        : `${metrics.pingTimeouts} 次超时`;

  const stabilitySummary =
    scores.stabilityScore === null
      ? '连续短请求未取得有效样本'
      : metrics.pingMedianMs !== null
        ? `中位 ${metrics.pingMedianMs} ms · P95 ${metrics.pingP95Ms ?? metrics.pingMedianMs} ms · 抖动 ${
            metrics.pingJitterMs ?? 0
          } ms · ${metrics.pingSpikes} 次突增${
            metrics.pingTimeouts > 0 ? ` · ${metrics.pingTimeouts} 次超时` : ''
          }`
        : `连续短请求全部超时（${metrics.pingTimeouts} 次）`;

  const stabilityDetail =
    scores.stabilityScore === null
      ? '未能采集到连续短请求样本。'
      : `连续向同源极轻接口发送 ${
          metrics.pingSamplesMs.length + metrics.pingTimeouts
        } 次短请求：有效返回 ${metrics.pingSamplesMs.length} 次，中位 ${
          metrics.pingMedianMs ?? 0
        } ms，P95 ${metrics.pingP95Ms ?? 0} ms，平均抖动 ${
          metrics.pingJitterMs ?? 0
        } ms，明显突增 ${metrics.pingSpikes} 次，超时 ${metrics.pingTimeouts} 次。${
          interruptedByVisibility ? '（途中切后台已主动停止后续发包，未将挂起记为超时。）' : ''
        }`;

  const routeShort =
    scores.routeScore === null
      ? '未完成采样'
      : metrics.domesticDetourSuspected
        ? '疑似海外绕行'
        : metrics.ipv6TimeoutMs !== null && !metrics.hasIntlIpv6 && scores.routeScore < 50
          ? 'IPv6 超时'
          : metrics.hasIntlIpv6 || metrics.hasDomesticIpv6
            ? metrics.ipv6CrossRegion
              ? '双栈跨区'
              : '双栈正常'
            : metrics.hasIpv4
              ? 'IPv4 正常'
              : '连通受限';

  const routeSummary =
    scores.routeScore === null
      ? '线路探测未完成'
      : metrics.domesticDetourSuspected
        ? `国内探测点响应偏慢或走海外出口${
            metrics.domesticLatencyMs !== null ? `（国内 ${metrics.domesticLatencyMs} ms）` : ''
          }`
        : !metrics.hasIntlIpv6 && metrics.ipv6TimeoutMs !== null && scores.routeScore < 50
          ? `IPv4 正常，但 IPv6 探测超时（${metrics.ipv6TimeoutMs} ms）`
          : metrics.hasIntlIpv6
            ? metrics.ipv6CrossRegion
              ? 'IPv4 与国际 IPv6 均可达，但双栈出口归属不同地区'
              : 'IPv4 / IPv6 双栈直通 · 分流一致'
            : metrics.hasDomesticIpv6
              ? 'IPv4 正常 · 国内双栈可用 · 国际 IPv6 本次未测得'
              : 'IPv4 通道正常 · 本次未测得 IPv6 出口';

  const routeDetail =
    scores.routeScore === null
      ? '未能获取到外部双栈与多站出口回显。'
      : `本次共探测连通 ${metrics.reachableEndpoints} 个节点。${routeSummary}。${
          metrics.domesticLatencyMs !== null ? `国内探测点响应约 ${metrics.domesticLatencyMs} ms；` : ''
        }${metrics.intlLatencyMs !== null ? `国际节点中位约 ${metrics.intlLatencyMs} ms。` : ''}`;

  return [
    {
      key: 'page_start',
      label: BOOST_DIMENSIONS[0].label,
      weight: BOOST_DIMENSIONS[0].weight,
      measured: scores.pageStartScore !== null,
      score: scores.pageStartScore,
      source: scores.pageStartScore !== null ? 'auto' : 'skip',
      shortReadout: sanitizeBoostText(pageStartShort),
      summary: sanitizeBoostText(pageStartSummary),
      detail: sanitizeBoostText(pageStartDetail),
      boundary:
        '网页观测边界：同源复用的连接可能不暴露独立查网址耗时；本页仅做只读观测，不会读取或改写系统 DNS 设置。',
    },
    {
      key: 'stability',
      label: BOOST_DIMENSIONS[1].label,
      weight: BOOST_DIMENSIONS[1].weight,
      measured: scores.stabilityScore !== null,
      score: scores.stabilityScore,
      source: scores.stabilityScore !== null ? 'auto' : 'skip',
      shortReadout: sanitizeBoostText(stabilityShort),
      summary: sanitizeBoostText(stabilitySummary),
      detail: sanitizeBoostText(stabilityDetail),
      boundary:
        '网页观测边界：反映当前浏览器到探测点的往返稳定性，不包含本机后台进程名单或路由器无线信道强度。',
    },
    {
      key: 'route_health',
      label: BOOST_DIMENSIONS[2].label,
      weight: BOOST_DIMENSIONS[2].weight,
      measured: scores.routeScore !== null,
      score: scores.routeScore,
      source: scores.routeScore !== null ? 'auto' : 'skip',
      shortReadout: sanitizeBoostText(routeShort),
      summary: sanitizeBoostText(routeSummary),
      detail: sanitizeBoostText(routeDetail),
      boundary:
        '网页观测边界：仅基于浏览器对外发出的只读探测判断出口与双栈状态，不读取本机代理配置，也不展示或留存公网地址。',
    },
    buildLiveBandwidthDimension(scores.bandwidthScore, metrics, {
      nodeLabel,
      speedTestSkipped,
      speedTestFailed,
      interruptedByVisibility,
    }),
    buildLiveBufferbloatDimension(scores.bufferbloatScore, metrics, {
      nodeLabel,
      speedTestSkipped,
      speedTestFailed,
      interruptedByVisibility,
    }),
  ];
}

function buildLiveBandwidthDimension(
  score: number | null,
  metrics: BoostScanMetrics,
  ctx: {
    nodeLabel: string;
    speedTestSkipped: boolean;
    speedTestFailed: boolean;
    interruptedByVisibility: boolean;
  },
): BoostDimensionResult {
  const meta = BOOST_DIMENSIONS[3];
  if (score !== null && metrics.downMbps !== null) {
    const downStr = metrics.downMbps.toFixed(1);
    const hasUp = metrics.upMbps !== null;
    const upStr = hasUp ? metrics.upMbps!.toFixed(1) : null;
    const totalMb = (
      ((metrics.speedDownBytes ?? 0) + (metrics.speedUpBytes ?? 0)) /
      (1024 * 1024)
    ).toFixed(1);
    const shortReadout = hasUp ? `${downStr} / ${upStr} Mbps` : `下载 ${downStr} Mbps`;
    const summary = hasUp
      ? `下载 ${downStr} Mbps · 上传 ${upStr} Mbps · ${ctx.nodeLabel}`
      : `下载 ${downStr} Mbps · ${ctx.nodeLabel}`;
    const detail = `通过 ${ctx.nodeLabel} 渐进实测：下载约 ${downStr} Mbps（下 100 MB 文件约 ${formatEta100Mb(
      metrics.downMbps,
    )}）${hasUp ? `，上传约 ${upStr} Mbps` : '，本次未取得有效上传样本'}，本轮测速共消耗约 ${totalMb} MB 流量。`;
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: true,
      score,
      source: 'auto',
      shortReadout: sanitizeBoostText(shortReadout),
      summary: sanitizeBoostText(summary),
      detail: sanitizeBoostText(detail),
      boundary: sanitizeBoostText(
        `网页观测边界：反映到 ${ctx.nodeLabel} 的实时可用吞吐，受时段、Wi-Fi 频段与跨区线路影响，不代表单一下载站或网盘限速。`,
      ),
    };
  }

  if (ctx.speedTestFailed) {
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: false,
      score: null,
      source: 'skip',
      shortReadout: '节点暂不可达',
      summary: '本次测速节点暂不可达 · 已按其余项目评分',
      detail:
        '本次测速节点暂不可达，已按其余项目评分，绝不以 0 Mbps 扣分；你可手填已有测速结果自动换算并重算总分。',
      boundary: '网页观测边界：部分办公网或防火墙会拦截测速节点；手填速率按 1 MB/s = 8 Mbps 统一换算。',
    };
  }

  if (ctx.interruptedByVisibility && !ctx.speedTestSkipped) {
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: false,
      score: null,
      source: 'skip',
      shortReadout: '切后台中断',
      summary: '切后台已中断 · 未计入总分',
      detail: '体检中途切到后台已停止测速发包，未计入总分也不扣分；保持在前台重测即可获取完整读数。',
      boundary: '网页观测边界：切后台会中止所有在途请求，避免把浏览器挂起误算为低带宽。',
    };
  }

  return {
    key: meta.key,
    label: meta.label,
    weight: meta.weight,
    measured: false,
    score: null,
    source: 'skip',
    shortReadout: '填测速结果 →',
    summary: '省流模式未测 · 不计入总分（可手填换算）',
    detail:
      '本轮以省流模式运行，未消耗测速流量，因此该项不计入总分也不扣分；你可开启完整 5 项重测，或手填已有测速结果自动换算。',
    boundary: '网页观测边界：手填速率按 1 MB/s = 8 Mbps 统一换算，并按已测项权重实时折算。',
  };
}

function buildLiveBufferbloatDimension(
  score: number | null,
  metrics: BoostScanMetrics,
  ctx: {
    nodeLabel: string;
    speedTestSkipped: boolean;
    speedTestFailed: boolean;
    interruptedByVisibility: boolean;
  },
): BoostDimensionResult {
  const meta = BOOST_DIMENSIONS[4];
  const idle = metrics.speedIdleMs ?? null;
  const dlLoaded = metrics.downloadLoadedMs ?? null;
  const ulLoaded = metrics.uploadLoadedMs ?? null;
  const dlDelta = metrics.downloadDeltaMs ?? null;
  const ulDelta = metrics.uploadDeltaMs ?? null;
  const peak = metrics.loadDeltaMs ?? null;

  if (score !== null && peak !== null && idle !== null) {
    const uploadDominant = ulDelta !== null && ulDelta >= (dlDelta ?? 0);
    const shortReadout = uploadDominant
      ? `上传 +${ulDelta} ms`
      : `下载 +${dlDelta ?? peak} ms`;

    const loadParts: string[] = [];
    if (ulLoaded !== null && ulDelta !== null) {
      loadParts.push(`上传满载 ${ulLoaded} ms（+${ulDelta} ms）`);
    }
    if (dlLoaded !== null && dlDelta !== null) {
      loadParts.push(`下载满载 ${dlLoaded} ms（+${dlDelta} ms）`);
    }
    const summary = `空闲 ${idle} ms → ${loadParts.join(' · ')}`;
    const detail = `在同一测速节点（${ctx.nodeLabel}）先测得空闲基线延迟 ${idle} ms；${
      dlLoaded !== null && dlDelta !== null
        ? `下载满载并发延迟中位 ${dlLoaded} ms（额外 +${dlDelta} ms）；`
        : ''
    }${
      ulLoaded !== null && ulDelta !== null
        ? `上传满载并发延迟中位 ${ulLoaded} ms（额外 +${ulDelta} ms）；`
        : ''
    }按峰值额外增幅 +${peak} ms 评估高负载抗压表现。`;

    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: true,
      score,
      source: 'auto',
      shortReadout: sanitizeBoostText(shortReadout),
      summary: sanitizeBoostText(summary),
      detail: sanitizeBoostText(detail),
      boundary:
        '网页观测边界：满载延迟严格减去同一测速节点的空闲基线，反映并发传输下的排队拥堵程度；同局域网其他设备同时传文件也会抬高该数值。',
    };
  }

  if (ctx.speedTestFailed) {
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: false,
      score: null,
      source: 'skip',
      shortReadout: '节点暂不可达',
      summary: '本次测速节点暂不可达 · 已按其余项目评分',
      detail:
        '高负载抗压需要在上下行满载传输期间同步采样；本次测速节点暂不可达，已按其余项目评分，绝不拿空闲延迟替代。',
      boundary: '网页观测边界：空闲延迟无法反推满载时的额外排队延迟。',
    };
  }

  if (ctx.interruptedByVisibility && !ctx.speedTestSkipped) {
    return {
      key: meta.key,
      label: meta.label,
      weight: meta.weight,
      measured: false,
      score: null,
      source: 'skip',
      shortReadout: '切后台中断',
      summary: '切后台已中断 · 未计入总分',
      detail: '体检中途切到后台已停止高负载采样，未计入总分也不扣分；保持在前台重测即可获取完整读数。',
      boundary: '网页观测边界：切后台会中止并发采样，不把浏览器挂起算作延迟飙升。',
    };
  }

  return {
    key: meta.key,
    label: meta.label,
    weight: meta.weight,
    measured: false,
    score: null,
    source: 'skip',
    shortReadout: '省流未测',
    summary: '省流模式未测 · 不计入总分',
    detail:
      '高负载抗压需要与下载和上传满载测速同步采样；本轮处于省流模式，未计入总分也不扣分，开启完整 5 项体检即可实测。',
    boundary: '网页观测边界：空闲延迟无法反推满载时的延迟增幅。',
  };
}

function classifyLiveBottleneck(input: {
  pageStartScore: number | null;
  stabilityScore: number | null;
  routeScore: number | null;
  bandwidthScore: number | null;
  bufferbloatScore: number | null;
  totalScore: number | null;
  domesticDetourSuspected: boolean;
  ipv6Blackhole: boolean;
  ipv6CrossRegion: boolean;
  speedIdleMs: number | null;
  uploadLoadedMs: number | null;
  uploadDeltaMs: number | null;
}): {
  bottleneck: BoostBottleneckKind;
  primaryKey: BoostDimensionKey;
  isUploadBloatPrimary: boolean;
} {
  const {
    pageStartScore,
    stabilityScore,
    routeScore,
    bandwidthScore,
    bufferbloatScore,
    domesticDetourSuspected,
    ipv6Blackhole,
    ipv6CrossRegion,
    speedIdleMs,
    uploadLoadedMs,
    uploadDeltaMs,
  } = input;

  if (domesticDetourSuspected && (routeScore ?? 100) < 75) {
    return { bottleneck: 'proxy', primaryKey: 'route_health', isUploadBloatPrimary: false };
  }
  if (ipv6Blackhole && (routeScore ?? 100) < 75) {
    return { bottleneck: 'ipv6', primaryKey: 'route_health', isUploadBloatPrimary: false };
  }

  // 判断前 3 项是否存在更致命断网/重度阻塞（任一项 < 50）
  const hasSevereCoreFailure =
    (pageStartScore !== null && pageStartScore < 50) ||
    (stabilityScore !== null && stabilityScore < 50) ||
    (routeScore !== null && routeScore < 50);

  // 真实上传高负载拥堵判定：uploadDeltaMs >= 100 && uploadLoadedMs >= speedIdleMs * 1.8
  const hasRealUploadBloat = Boolean(
    uploadDeltaMs !== null &&
      uploadLoadedMs !== null &&
      speedIdleMs !== null &&
      uploadDeltaMs >= 100 &&
      uploadLoadedMs >= speedIdleMs * 1.8,
  );

  if (hasRealUploadBloat && !hasSevereCoreFailure) {
    const primaryKey: BoostDimensionKey =
      bufferbloatScore !== null && (stabilityScore === null || bufferbloatScore <= stabilityScore)
        ? 'bufferbloat'
        : 'stability';
    return { bottleneck: 'stability', primaryKey, isUploadBloatPrimary: true };
  }

  const coreScores = [pageStartScore, stabilityScore, routeScore].filter(
    (s): s is number => s !== null,
  );
  const allCoreHealthy =
    coreScores.length > 0 &&
    coreScores.every((s) => s >= 82) &&
    !domesticDetourSuspected &&
    !ipv6Blackhole;

  if (allCoreHealthy) {
    // 核心 3 项均健康，仅高负载抗压偏低 -> 诚实归入高负载抗压，绝不误判为代理绕行
    if (bufferbloatScore !== null && bufferbloatScore < 65) {
      return { bottleneck: 'stability', primaryKey: 'bufferbloat', isUploadBloatPrimary: true };
    }
    // 核心 3 项均健康，仅可用带宽偏低（如跨境测速或套餐限速）-> 诚实指向可用带宽，不弹误导性的改代理指引
    if (bandwidthScore !== null && bandwidthScore < 60) {
      return { bottleneck: 'healthy', primaryKey: 'bandwidth', isUploadBloatPrimary: false };
    }
    return { bottleneck: 'healthy', primaryKey: 'page_start', isUploadBloatPrimary: false };
  }

  const candidates: Array<{ key: BoostDimensionKey; score: number }> = [];
  if (pageStartScore !== null) candidates.push({ key: 'page_start', score: pageStartScore });
  if (stabilityScore !== null) candidates.push({ key: 'stability', score: stabilityScore });
  if (routeScore !== null) candidates.push({ key: 'route_health', score: routeScore });

  candidates.sort((a, b) => a.score - b.score);
  const worst = candidates[0];
  if (!worst) {
    return {
      bottleneck: 'stability',
      primaryKey: 'stability',
      isUploadBloatPrimary: hasRealUploadBloat,
    };
  }
  if (worst.key === 'page_start') {
    return { bottleneck: 'dns', primaryKey: 'page_start', isUploadBloatPrimary: false };
  }
  if (worst.key === 'stability') {
    return {
      bottleneck: 'stability',
      primaryKey: 'stability',
      isUploadBloatPrimary: hasRealUploadBloat,
    };
  }
  if (ipv6CrossRegion || ipv6Blackhole) {
    return { bottleneck: 'ipv6', primaryKey: 'route_health', isUploadBloatPrimary: false };
  }
  // 守卫：绝不在未检出国内绕行且线路健康分 >= 75 时误报 proxy 绕行
  if (!domesticDetourSuspected && (routeScore ?? 0) >= 75) {
    const nonRouteWorst = candidates.find((c) => c.key !== 'route_health' && c.score < 82);
    if (nonRouteWorst?.key === 'page_start') {
      return { bottleneck: 'dns', primaryKey: 'page_start', isUploadBloatPrimary: false };
    }
    if (nonRouteWorst?.key === 'stability') {
      return {
        bottleneck: 'stability',
        primaryKey: 'stability',
        isUploadBloatPrimary: hasRealUploadBloat,
      };
    }
    if (bufferbloatScore !== null && bufferbloatScore < 65) {
      return { bottleneck: 'stability', primaryKey: 'bufferbloat', isUploadBloatPrimary: true };
    }
    if (bandwidthScore !== null && bandwidthScore < 60) {
      return { bottleneck: 'healthy', primaryKey: 'bandwidth', isUploadBloatPrimary: false };
    }
    return { bottleneck: 'healthy', primaryKey: 'page_start', isUploadBloatPrimary: false };
  }
  return { bottleneck: 'proxy', primaryKey: 'route_health', isUploadBloatPrimary: false };
}

function formatBandwidthShareValue(
  metrics: BoostScanMetrics,
  ctx: { speedTestSkipped: boolean; speedTestFailed: boolean },
): string {
  if (metrics.downMbps !== null) {
    return metrics.upMbps !== null
      ? `${metrics.downMbps.toFixed(1)} / ${metrics.upMbps.toFixed(1)} Mbps`
      : `下载 ${metrics.downMbps.toFixed(1)} Mbps`;
  }
  if (ctx.speedTestFailed) return '节点暂不可达';
  if (ctx.speedTestSkipped) return '省流模式未测';
  return '未测速（可手填）';
}

function buildLiveNarrative(
  bottleneck: BoostBottleneckKind,
  metrics: BoostScanMetrics,
  scores: {
    pageStartScore: number | null;
    stabilityScore: number | null;
    routeScore: number | null;
    bandwidthScore: number | null;
    bufferbloatScore: number | null;
  },
  ctx: {
    primaryKey: BoostDimensionKey;
    interruptedByVisibility: boolean;
    speedTestSkipped: boolean;
    speedTestFailed: boolean;
    speedNodeLabel: string | null;
    isUploadBloatPrimary: boolean;
  },
): {
  bottleneckLabel: string;
  headline: string;
  summary: string;
  chart: BoostReportChart;
  shareRows: ReadonlyArray<readonly [string, string]>;
} {
  const {
    primaryKey,
    interruptedByVisibility,
    speedTestSkipped,
    speedTestFailed,
    isUploadBloatPrimary,
  } = ctx;
  const visPrefix = interruptedByVisibility
    ? '提示：检测途中页面切到了后台，以下基于切后台前的部分采样；建议保持在前台重测。'
    : '';
  const bwShare = formatBandwidthShareValue(metrics, { speedTestSkipped, speedTestFailed });

  if (bottleneck === 'proxy') {
    const domMs = metrics.domesticLatencyMs ?? metrics.pingMedianMs ?? 200;
    const refMs = Math.min(40, Math.max(20, metrics.pingMedianMs ?? 35));
    return {
      bottleneckLabel: '核心瓶颈 · 线路健康',
      headline: `国内探测点疑似经海外绕行，响应约 ${domMs} ms`,
      summary: `${visPrefix}国内站点出口或延迟特征显示流量可能走了远程代理，切回规则分流让国内直连通常最先见效。`,
      chart: {
        kind: 'compare',
        title: '国内探测点响应与直连参考对照',
        highlight: `${domMs} ms`,
        bars: [
          { label: '当前国内探测', value: domMs, unit: 'ms', tone: 'warn', percent: 100 },
          {
            label: '常规直连参考',
            value: refMs,
            unit: 'ms',
            tone: 'ok',
            percent: Math.max(8, Math.round((refMs / Math.max(domMs, 1)) * 100)),
          },
        ],
      },
      shareRows: [
        ['国内探测响应', `${domMs} ms（疑似绕行）`],
        ['连接稳定', metrics.pingMedianMs !== null ? `${metrics.pingMedianMs} ms` : '未完整采样'],
        ['可用带宽', bwShare],
      ],
    };
  }

  if (bottleneck === 'ipv6') {
    const v6Ms = metrics.ipv6TimeoutMs ?? 2000;
    const v4Ms = metrics.pingMedianMs ?? 35;
    return {
      bottleneckLabel: '核心瓶颈 · 线路健康',
      headline: 'IPv6 通道异常，访问双栈网站容易先卡顿再加载',
      summary: `${visPrefix}IPv4 本身响应正常（约 ${v4Ms} ms），但 IPv6 探测超时或跨区冲突，临时改为 IPv4 优先通常可消除起手卡顿。`,
      chart: {
        kind: 'compare',
        title: 'IPv6 探测与 IPv4 正常响应对比',
        highlight: `回退 ${v6Ms} ms`,
        bars: [
          { label: 'IPv6 超时等待', value: v6Ms, unit: 'ms', tone: 'bad', percent: 100 },
          {
            label: 'IPv4 通道响应',
            value: v4Ms,
            unit: 'ms',
            tone: 'ok',
            percent: Math.max(4, Math.round((v4Ms / Math.max(v6Ms, 1)) * 100)),
          },
        ],
      },
      shareRows: [
        ['IPv6 探测', `超时约 ${v6Ms} ms`],
        ['IPv4 通道', `${v4Ms} ms`],
        ['可用带宽', bwShare],
      ],
    };
  }

  if (bottleneck === 'stability') {
    const idleMs = metrics.speedIdleMs ?? null;
    const ulLoadedMs = metrics.uploadLoadedMs ?? null;
    const ulDeltaMs = metrics.uploadDeltaMs ?? null;
    const dlLoadedMs = metrics.downloadLoadedMs ?? null;
    const dlDeltaMs = metrics.downloadDeltaMs ?? null;
    const useUploadLoad =
      ulLoadedMs !== null &&
      ulDeltaMs !== null &&
      (dlDeltaMs === null || ulDeltaMs >= dlDeltaMs);
    const activeLoadedMs = useUploadLoad ? ulLoadedMs : dlLoadedMs;
    const activeDeltaMs = useUploadLoad ? ulDeltaMs : dlDeltaMs;
    const activeDirectionLabel = useUploadLoad ? '上传' : '下载';

    if (
      isUploadBloatPrimary &&
      idleMs !== null &&
      activeLoadedMs !== null &&
      activeDeltaMs !== null
    ) {
      const speedNote = useUploadLoad
        ? metrics.upMbps !== null
          ? `，实测剩余上传 ${metrics.upMbps.toFixed(1)} Mbps`
          : ''
        : metrics.downMbps !== null
          ? `，实测下载 ${metrics.downMbps.toFixed(1)} Mbps`
          : '';
      return {
        bottleneckLabel:
          scores.stabilityScore !== null && scores.stabilityScore < 65
            ? '核心瓶颈 · 连接稳定与抗压'
            : '核心瓶颈 · 高负载抗压',
        headline: `满载${activeDirectionLabel}时延迟飙升至 ${activeLoadedMs} ms（额外 +${activeDeltaMs} ms）`,
        summary: `${visPrefix}同一测速节点空闲延迟为 ${idleMs} ms，但一跑满${activeDirectionLabel}就飙升至 ${activeLoadedMs} ms（额外 +${activeDeltaMs} ms）${speedNote}。开会语音或远程协作时容易突然卡顿掉字，建议先暂停后台上传同步或限制大流量任务带宽。`,
        chart: {
          kind: 'compare',
          title: `空闲与${activeDirectionLabel}满载延迟对比（额外多等 ${activeDeltaMs} ms）`,
          highlight: `+${activeDeltaMs} ms`,
          bars: [
            {
              label: '同节点空闲延迟',
              value: idleMs,
              unit: 'ms',
              tone: idleMs <= 60 ? 'ok' : 'good',
              percent: Math.max(10, Math.round((idleMs / Math.max(activeLoadedMs, 1)) * 100)),
            },
            {
              label: `满载${activeDirectionLabel}延迟`,
              value: activeLoadedMs,
              unit: 'ms',
              tone: 'bad',
              percent: 100,
            },
          ],
        },
        shareRows: [
          [`空闲 vs ${activeDirectionLabel}满载`, `${idleMs} → ${activeLoadedMs} ms（+${activeDeltaMs} ms）`],
          ['可用带宽', bwShare],
          [
            '连接稳定',
            metrics.pingMedianMs !== null
              ? `${metrics.pingMedianMs} ms · ${metrics.pingSpikes} 次突增`
              : '未完整采样',
          ],
        ],
      };
    }

    const med = metrics.pingMedianMs ?? 150;
    const p95 = metrics.pingP95Ms ?? med;
    return {
      bottleneckLabel: '核心瓶颈 · 连接稳定',
      headline:
        metrics.pingSpikes > 0 || metrics.pingTimeouts > 0
          ? `连接延迟波动偏大，中位 ${med} ms 且出现 ${metrics.pingSpikes} 次突增`
          : `连接往返延迟偏高（中位 ${med} ms），交互容易发卡`,
      summary: `${visPrefix}连续采样 P95 达 ${p95} ms（平均抖动 ${
        metrics.pingJitterMs ?? 0
      } ms），常见原因是后台网盘/相册上传占满上行或无线信号干扰。`,
      chart: {
        kind: 'compare',
        title: '连续采样中位延迟与高分位（P95）对比',
        highlight: `P95 ${p95} ms`,
        bars: [
          {
            label: '中位延迟',
            value: med,
            unit: 'ms',
            tone: med > 120 ? 'warn' : 'good',
            percent: Math.max(15, Math.round((med / Math.max(p95, med, 1)) * 100)),
          },
          {
            label: '95% 慢样本',
            value: p95,
            unit: 'ms',
            tone: p95 > 200 ? 'bad' : 'warn',
            percent: 100,
          },
        ],
      },
      shareRows: [
        ['连接稳定', `${med} ms · ${metrics.pingSpikes} 次突增`],
        ['95% 慢样本', `${p95} ms`],
        ['可用带宽', bwShare],
      ],
    };
  }

  if (bottleneck === 'dns') {
    const dnsMs = metrics.dnsExactTiming ? metrics.dnsMs : null;
    const connectMs = metrics.connectMs ?? 0;
    const ttfbMs = metrics.ttfbMs ?? 300;
    const waitMs = Math.max(10, ttfbMs - (dnsMs ?? 0) - connectMs);

    const chart: BoostReportChart =
      dnsMs !== null
        ? {
            kind: 'breakdown',
            title: `网页起手耗时拆解（总首包约 ${ttfbMs} ms）`,
            highlight: `查网址 ${dnsMs} ms`,
            segments: [
              { label: '查网址', value: dnsMs, unit: 'ms', tone: 'warn' },
              ...(connectMs > 0
                ? [{ label: '建立连接', value: connectMs, unit: 'ms', tone: 'ok' as const }]
                : []),
              { label: '等回应', value: waitMs, unit: 'ms', tone: 'good' },
            ],
          }
        : {
            kind: 'compare',
            title: '网页起手首包响应与流畅参考对比',
            highlight: `首包 ${ttfbMs} ms`,
            bars: [
              { label: '当前首包响应', value: ttfbMs, unit: 'ms', tone: 'warn', percent: 100 },
              {
                label: '流畅参考值',
                value: 100,
                unit: 'ms',
                tone: 'ok',
                percent: Math.max(12, Math.round((100 / Math.max(ttfbMs, 100)) * 100)),
              },
            ],
          };

    return {
      bottleneckLabel: '核心瓶颈 · 网页起手',
      headline:
        dnsMs !== null
          ? `打开网页起手偏慢，查网址耗时约 ${dnsMs} ms`
          : `打开网页首包偏慢（约 ${ttfbMs} ms），建议先核查解析与首包`,
      summary: `${visPrefix}${
        dnsMs !== null
          ? `3 轮新请求查网址中位 ${dnsMs} ms、首包 ${ttfbMs} ms。`
          : `3 轮新鲜无缓存请求首包中位 ${ttfbMs} ms。`
      }通道稳定度为 ${scores.stabilityScore ?? '--'} 分，先试临时换一个公共 DNS 通常见效最快。`,
      chart,
      shareRows: [
        ['网页起手', dnsMs !== null ? `查网址 ${dnsMs} ms` : `首包 ${ttfbMs} ms`],
        ['连接稳定', metrics.pingMedianMs !== null ? `${metrics.pingMedianMs} ms` : '未完整采样'],
        ['可用带宽', bwShare],
      ],
    };
  }

  // healthy（含基础 3 项全健康但仅可用带宽偏低的诚实说明分支）
  const startVal = metrics.dnsExactTiming && metrics.dnsMs !== null ? metrics.dnsMs : (metrics.ttfbMs ?? 50);
  const stableVal = metrics.pingMedianMs ?? 30;

  if (primaryKey === 'bandwidth' && metrics.downMbps !== null) {
    const downVal = Number(metrics.downMbps.toFixed(1));
    const upVal = metrics.upMbps !== null ? Number(metrics.upMbps.toFixed(1)) : null;
    const nodeLabel = ctx.speedNodeLabel ?? '当前测速节点';
    const maxMbps = Math.max(downVal, upVal ?? 0, 100);
    return {
      bottleneckLabel: '核心瓶颈 · 可用带宽',
      headline: `基础连接很稳，但当前可用带宽偏低（${downVal.toFixed(1)} Mbps）`,
      summary: `${visPrefix}网页起手、连接稳定与线路健康均良好；通过 ${nodeLabel} 实测下载约 ${downVal.toFixed(
        1,
      )} Mbps${
        upVal !== null ? `、上传 ${upVal.toFixed(1)} Mbps` : ''
      } 偏低，大文件下载受限多与宽带套餐、Wi-Fi 频段、网络限速或跨境测速链路有关。`,
      chart: {
        kind: 'compare',
        title: `可用带宽与流畅宽带参考对照（${nodeLabel}）`,
        highlight: `${downVal.toFixed(1)} Mbps`,
        bars: [
          {
            label: '实测下载速率',
            value: downVal,
            unit: 'Mbps',
            tone: downVal < 15 ? 'bad' : 'warn',
            percent: Math.max(8, Math.round((downVal / maxMbps) * 100)),
          },
          ...(upVal !== null
            ? [
                {
                  label: '实测上传速率',
                  value: upVal,
                  unit: 'Mbps',
                  tone:
                    upVal < 5
                      ? ('bad' as const)
                      : upVal < 15
                        ? ('warn' as const)
                        : ('good' as const),
                  percent: Math.max(8, Math.round((upVal / maxMbps) * 100)),
                },
              ]
            : []),
          {
            label: '流畅宽带参考',
            value: 100,
            unit: 'Mbps',
            tone: 'ok',
            percent: Math.max(12, Math.round((100 / maxMbps) * 100)),
          },
        ],
      },
      shareRows: [
        ['可用带宽', bwShare],
        ['网页起手', `${startVal} ms`],
        ['连接稳定', `${stableVal} ms · ${metrics.pingSpikes} 次突增`],
      ],
    };
  }

  const maxRef = Math.max(startVal, stableVal, 150);
  const speedSummaryTail =
    metrics.downMbps !== null
      ? `实测下载 ${metrics.downMbps.toFixed(1)} Mbps${
          metrics.upMbps !== null ? `、上传 ${metrics.upMbps.toFixed(1)} Mbps` : ''
        }${metrics.loadDeltaMs !== null ? `，高负载额外延迟仅 +${metrics.loadDeltaMs} ms` : ''}，`
      : '';
  return {
    bottleneckLabel: '检测结论 · 全部健康',
    headline: '当前网络流畅，未发现明显瓶颈',
    summary: `${visPrefix}网页起手响应利落（约 ${startVal} ms），连续采样中位 ${stableVal} ms 且无异常突增，${speedSummaryTail}双栈与线路健康，可直接放心使用。`,
    chart: {
      kind: 'compare',
      title: '关键链路响应耗时',
      highlight: '全项优秀',
      bars: [
        {
          label: metrics.dnsExactTiming ? '查网址起手' : '网页首包起手',
          value: startVal,
          unit: 'ms',
          tone: 'ok',
          percent: Math.max(8, Math.round((startVal / maxRef) * 100)),
        },
        {
          label: '日常连接延迟',
          value: stableVal,
          unit: 'ms',
          tone: 'ok',
          percent: Math.max(8, Math.round((stableVal / maxRef) * 100)),
        },
      ],
    },
    shareRows: [
      ['网页起手', `${startVal} ms`],
      ['连接稳定', `${stableVal} ms · ${metrics.pingSpikes} 次突增`],
      ['可用带宽', bwShare],
    ],
  };
}

// ============================================================================
// 手填第三方测速结果实时重算（支持应用与清除）
// ============================================================================

export function applyManualBandwidth(
  report: BoostReport,
  input: BoostManualBandwidthInput | null,
): BoostReport {
  if (input === null) {
    if (report.includesSpeedTest) return report;
    const dimensions = report.dimensions.map((dim) =>
      dim.key === 'bandwidth'
        ? {
            ...dim,
            measured: false,
            score: null,
            source: 'skip' as const,
            shortReadout: report.speedTestFailed ? '节点暂不可达' : '填测速结果 →',
            summary: report.speedTestFailed
              ? '本次测速节点暂不可达 · 已按其余项目评分'
              : '省流模式未测 · 不计入总分（可手填换算）',
            detail: report.speedTestFailed
              ? '本次测速节点暂不可达，已按其余项目评分，绝不以 0 Mbps 扣分；你可手填已有测速结果自动换算并重算总分。'
              : '本轮以省流模式运行，未消耗测速流量，因此该项不计入总分也不扣分；你可开启完整 5 项重测，或手填已有测速结果自动换算。',
          }
        : dim,
    );
    const weighted = computeWeightedSummary(dimensions);
    const shouldRestoreHealthy =
      report.origin === 'live' &&
      report.bottleneck === 'healthy' &&
      report.primaryKey === 'bandwidth';
    return {
      ...report,
      primaryKey: shouldRestoreHealthy ? 'page_start' : report.primaryKey,
      bottleneckLabel: shouldRestoreHealthy ? '检测结论 · 全部健康' : report.bottleneckLabel,
      headline: shouldRestoreHealthy ? '当前网络流畅，未发现明显瓶颈' : report.headline,
      totalScore: weighted.totalScore,
      tier: weighted.tier,
      percentile:
        weighted.totalScore !== null ? computeBlendedPercentile(weighted.totalScore, [], 0) : null,
      measuredCount: weighted.measuredCount,
      measuredWeight: weighted.measuredWeight,
      dimensions,
      manualBandwidth: null,
      metrics: {
        ...report.metrics,
        downMbps: null,
        upMbps: null,
      },
      shareRows: report.shareRows.map(([k, v]) =>
        k === '可用带宽' || k === '下载速率' ? ([k, '未测速'] as const) : ([k, v] as const),
      ),
    };
  }

  const applied = evaluateManualBandwidth(input);
  if (!applied) {
    return report;
  }

  const bwSummary = `手填下载 ${applied.downMbps.toFixed(1)} Mbps${
    applied.upMbps !== null ? ` · 上传 ${applied.upMbps.toFixed(1)} Mbps` : ''
  }（原填 ${applied.rawDown}${applied.rawUp !== null ? `/${applied.rawUp}` : ''} ${applied.unit}）`;

  const dimensions: BoostDimensionResult[] = report.dimensions.map((dim) =>
    dim.key === 'bandwidth'
      ? {
          ...dim,
          measured: true,
          score: applied.score,
          source: 'manual',
          shortReadout: `手填 ${applied.downMbps.toFixed(1)} Mbps`,
          summary: bwSummary,
          detail: `已按你手填的测速结果自动统一换算为 Mbps 并按带宽梯度打分（记 ${applied.score} 分），已并入总分。`,
        }
      : dim,
  );

  const weighted = computeWeightedSummary(dimensions);
  const shareValue =
    applied.upMbps !== null
      ? `${applied.downMbps.toFixed(1)} / ${applied.upMbps.toFixed(1)} Mbps`
      : `${applied.downMbps.toFixed(1)} Mbps`;

  const hasBandwidthShareRow = report.shareRows.some(
    ([k]) => k === '可用带宽' || k === '下载速率',
  );
  const nextShareRows = hasBandwidthShareRow
    ? report.shareRows.map(([k, v]) =>
        k === '可用带宽' || k === '下载速率' ? ([k, shareValue] as const) : ([k, v] as const),
      )
    : [...report.shareRows.slice(0, 2), ['可用带宽', shareValue] as const];

  // 若实时扫描原本无起手/稳定/线路瓶颈，但手填带宽明确偏低（< 60），同步更新瓶颈提示
  const manualBandwidthIsPrimary =
    report.origin === 'live' && report.bottleneck === 'healthy' && applied.score < 60;

  return {
    ...report,
    primaryKey: manualBandwidthIsPrimary ? 'bandwidth' : report.primaryKey,
    bottleneckLabel: manualBandwidthIsPrimary ? '核心瓶颈 · 可用带宽' : report.bottleneckLabel,
    headline: manualBandwidthIsPrimary
      ? `基础连接很稳，但当前可用带宽偏低（${applied.downMbps.toFixed(1)} Mbps）`
      : report.headline,
    summary: manualBandwidthIsPrimary
      ? `网页起手、连接稳定与线路健康均良好；你手填的下载速率约 ${applied.downMbps.toFixed(1)} Mbps 偏低，大文件下载受限多与当前宽带套餐、Wi-Fi 频段或网络限速有关。`
      : report.summary,
    totalScore: weighted.totalScore,
    tier: weighted.tier,
    percentile:
      weighted.totalScore !== null ? computeBlendedPercentile(weighted.totalScore, [], 0) : null,
    measuredCount: weighted.measuredCount,
    measuredWeight: weighted.measuredWeight,
    dimensions,
    manualBandwidth: applied,
    metrics: {
      ...report.metrics,
      downMbps: applied.downMbps,
      upMbps: applied.upMbps,
    },
    shareRows: nextShareRows,
  };
}

export function applySafetyEnv(
  report: BoostReport,
  env?: BoostEnvId | '',
): BoostReport {
  return {
    ...report,
    safety: applyEnvToSafetyReport(report.safety, env),
  };
}

// ============================================================================
// 真实复测对比构造器（复用单一真源 classifyRetestOutcome）
// ============================================================================

function pickPrimaryMetricMs(report: BoostReport, key: BoostDimensionKey): {
  label: string;
  value: number;
} {
  if (key === 'page_start') {
    if (report.metrics.dnsExactTiming && report.metrics.dnsMs !== null) {
      return { label: '查网址', value: report.metrics.dnsMs };
    }
    return { label: '首包响应', value: report.metrics.ttfbMs ?? 120 };
  }
  if (key === 'stability') {
    return { label: '日常延迟', value: report.metrics.pingMedianMs ?? 50 };
  }
  if (key === 'route_health') {
    if (report.bottleneck === 'ipv6') {
      return {
        label: '起手等待',
        value: report.metrics.ipv6TimeoutMs ?? report.metrics.ttfbMs ?? 120,
      };
    }
    return {
      label: '国内延迟',
      value: report.metrics.domesticLatencyMs ?? report.metrics.pingMedianMs ?? 45,
    };
  }
  if (key === 'bufferbloat') {
    return {
      label: '满载额外延迟',
      value: report.metrics.uploadDeltaMs ?? report.metrics.loadDeltaMs ?? 0,
    };
  }
  return { label: '核心响应', value: report.metrics.pingMedianMs ?? 50 };
}

function resolveReportPercentile(report: BoostReport): number | null {
  if (report.percentile) return report.percentile.percentile;
  if (report.totalScore !== null) {
    return computeBlendedPercentile(report.totalScore, [], 0).percentile;
  }
  return null;
}

export function buildRetestComparison(
  before: BoostReport,
  after: BoostReport,
  options: { env?: BoostEnvId | '' } = {},
): BoostRetestComparison {
  const primaryKey = before.primaryKey;
  const outcome = classifyRetestOutcome(before, after, primaryKey);
  const beforeTotal = before.totalScore ?? 0;
  const afterTotal = after.totalScore ?? 0;
  const totalDelta = afterTotal - beforeTotal;
  const beforePercentile = resolveReportPercentile(before);
  const afterPercentile = resolveReportPercentile(after);

  const beforePrimaryScore = before.dimensions.find((d) => d.key === primaryKey)?.score ?? 0;
  const afterPrimaryScore = after.dimensions.find((d) => d.key === primaryKey)?.score ?? 0;
  const primaryDelta = afterPrimaryScore - beforePrimaryScore;

  const guide = getGuideForReport(before);
  const beforeMetric = pickPrimaryMetricMs(before, primaryKey);
  const afterMetric = pickPrimaryMetricMs(after, primaryKey);
  const maxVal = Math.max(beforeMetric.value, afterMetric.value, 1);

  const safetyDelta =
    before.safety && after.safety
      ? buildSafetyRetestSummary(before.safety, after.safety)
      : null;

  if (before.bottleneck === 'healthy' && after.bottleneck === 'healthy') {
    return {
      before,
      after,
      outcome: 'improved',
      totalDelta,
      primaryDelta,
      beforePercentile,
      afterPercentile,
      kicker: '复测确认 · 全部健康',
      headline: '复测确认 · 网络依然保持流畅优秀',
      summary: '各项核心指标与刚才一致，链路持续平稳。如果仅某个网站或软件慢，通常是对端服务或该应用自身设置问题。',
      chart: after.chart,
      shareRows: after.shareRows,
      hasExternalLimit: false,
      safetyDelta,
    };
  }

  let kicker: string;
  let headline: string;
  let summary: string;
  let chartTitle: string;
  let chartHighlight: string;
  let afterTone: 'ok' | 'warn' | 'bad';

  if (outcome === 'improved' || outcome === 'partial') {
    kicker = `改动有效 · ${guide.shortAction || '主要瓶颈已改善'}`;
    headline = `改动有效 · 综合分从 ${beforeTotal} 提升到 ${afterTotal}（+${totalDelta}）`;
    const envName =
      options.env === 'corp' ? '办公网限速' : options.env === 'home' ? '宽带上限' : '当前网络外部限速';
    summary =
      outcome === 'partial'
        ? `${beforeMetric.label}从 ${beforeMetric.value} ms 改善至 ${afterMetric.value} ms；其余低分维度受${envName}等外部条件制约，网页这边改不了。`
        : `${beforeMetric.label}从 ${beforeMetric.value} ms 降至 ${afterMetric.value} ms，主瓶颈已明显缓解。`;
    chartTitle = '复测核心指标变化（越短越好）';
    chartHighlight = '改善明显';
    afterTone = 'ok';
  } else if (outcome === 'worse') {
    kicker = '复测结果 · 分数下降';
    headline = '改完反而更慢了，建议立刻还原';
    summary = `综合分从 ${beforeTotal} 降至 ${afterTotal}（${totalDelta}），${beforeMetric.label}变为 ${afterMetric.value} ms。建议立即恢复原设置再继续排查。`;
    chartTitle = '复测核心指标变慢了';
    chartHighlight = '出现退化';
    afterTone = 'bad';
  } else {
    kicker = '复测结果 · 无明显改善';
    headline = `这次改动没起作用：${beforeMetric.label}仍为 ${afterMetric.value} ms`;
    summary = `综合分变化微弱（${beforeTotal} → ${afterTotal}），可能是上联拥堵、网络拦截或其他环节导致。建议先还原刚才的改动，再交给 AI 深查。`;
    chartTitle = '复测核心指标几乎无变化';
    chartHighlight = '变化微弱';
    afterTone = 'warn';
  }

  const chart: BoostReportChart = {
    kind: 'compare',
    title: chartTitle,
    highlight: chartHighlight,
    bars: [
      {
        label: `改前${beforeMetric.label}`,
        value: beforeMetric.value,
        unit: 'ms',
        tone: 'warn',
        percent: Math.max(8, Math.round((beforeMetric.value / maxVal) * 100)),
      },
      {
        label: `改后${afterMetric.label}`,
        value: afterMetric.value,
        unit: 'ms',
        tone: afterTone,
        percent: Math.max(8, Math.round((afterMetric.value / maxVal) * 100)),
      },
    ],
  };

  const shareRows: ReadonlyArray<readonly [string, string]> = [
    [beforeMetric.label, `${beforeMetric.value} → ${afterMetric.value} ms`],
    ['综合体检分', `${beforeTotal} → ${afterTotal} 分`],
    [
      '复测结论',
      outcome === 'worse'
        ? '建议立刻还原'
        : outcome === 'no_change'
          ? '变化微弱，建议还原'
          : '改善明显',
    ],
  ];

  return {
    before,
    after,
    outcome,
    totalDelta,
    primaryDelta,
    beforePercentile,
    afterPercentile,
    kicker: sanitizeBoostText(kicker),
    headline: sanitizeBoostText(headline),
    summary: sanitizeBoostText(summary),
    chart,
    shareRows,
    hasExternalLimit: outcome === 'partial',
    safetyDelta,
  };
}

// ============================================================================
// 独立 localStorage 脱敏历史（ipqc:network-boost:v1，最多 15 条，绝不存 IP）
// ============================================================================

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidHistoryRecord(value: unknown): value is BoostHistoryRecord {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.id !== 'string' || typeof obj.createdAt !== 'string') return false;
  if (typeof obj.totalScore !== 'number' || !Number.isFinite(obj.totalScore)) return false;
  if (typeof obj.headline !== 'string' || containsIpLiteral(obj.headline)) return false;
  if (typeof obj.envLabel !== 'string' || containsIpLiteral(obj.envLabel)) return false;
  return true;
}

export function loadBoostHistory(): BoostHistoryRecord[] {
  const storage = getSafeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(BOOST_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidHistoryRecord).slice(0, BOOST_HISTORY_MAX_ITEMS);
  } catch {
    return [];
  }
}

export function saveBoostRecord(
  report: BoostReport,
  options: {
    env?: BoostEnvId | '';
    os?: BoostOs;
    retest?: BoostRetestComparison | null;
  } = {},
): BoostHistoryRecord[] {
  const active = options.retest ? options.retest.after : report;
  if (active.totalScore === null || active.tier === null) {
    return loadBoostHistory();
  }

  const envObj = getEnvOption(options.env);
  const record: BoostHistoryRecord = {
    id: options.retest ? `${active.id}-retest` : active.id,
    createdAt: active.createdAt,
    origin: active.origin,
    scenarioId: active.scenarioId,
    bottleneck: active.bottleneck,
    env: options.env ?? '',
    envLabel: sanitizeBoostText(envObj?.label ?? active.defaultEnvLabel),
    os: options.os ?? detectClientEnv().os,
    totalScore: active.totalScore,
    tier: active.tier,
    measuredCount: active.measuredCount,
    headline: sanitizeBoostText(options.retest ? options.retest.headline : active.headline),
    isRetest: Boolean(options.retest),
    previousScore: options.retest ? options.retest.before.totalScore : null,
    retestOutcome: options.retest ? options.retest.outcome : null,
    ...(active.safety ? { safetyLevel: active.safety.overall } : {}),
  };

  const prev = loadBoostHistory().filter((item) => item.id !== record.id);
  const next = [record, ...prev].slice(0, BOOST_HISTORY_MAX_ITEMS);

  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(BOOST_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 忽略隐私模式或配额超限
    }
  }
  return next;
}

export function clearBoostHistory(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(BOOST_HISTORY_STORAGE_KEY);
  } catch {
    // 忽略存储异常
  }
}

// ============================================================================
// 零隐私匿名分数上报（仅 POST { score }，失败静默返回 null）
// ============================================================================

function isValidPercentileInfo(value: unknown): value is BoostPercentileInfo {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.percentile === 'number' &&
    Number.isInteger(obj.percentile) &&
    obj.percentile >= 1 &&
    obj.percentile <= 99 &&
    (obj.basis === 'reference' || obj.basis === 'blended' || obj.basis === 'live') &&
    typeof obj.sampleCount === 'number' &&
    Number.isFinite(obj.sampleCount) &&
    obj.sampleCount >= 0 &&
    typeof obj.basisLabel === 'string' &&
    obj.basisLabel.length > 0
  );
}

/**
 * 将真实体检综合分匿名上报至 `/api/network-boost/stats` 并返回最新百分位信息：
 * - 请求体仅包含 `{ score }`（0–100 整数），绝不携带 Cookie、公网 IP 或设备信息；
 * - 示例报告（origin === 'preset'）绝不调用此函数；
 * - 网络异常、超时或响应异常时静默返回 null，永不阻断用户体验。
 */
export async function submitAnonymousBoostScore(
  score: number,
  options: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    statsUrl?: string;
  } = {},
): Promise<BoostPercentileInfo | null> {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    return null;
  }
  const roundedScore = Math.round(score);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return null;
  }
  const url = options.statsUrl ?? '/api/network-boost/stats';

  try {
    const { response } = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: roundedScore }),
        timeoutMs: 3000,
        signal: options.signal,
      },
      fetchImpl,
    );
    if (!response.ok) return null;
    const data: unknown = await response.json();
    return isValidPercentileInfo(data) ? data : null;
  } catch {
    return null;
  }
}
