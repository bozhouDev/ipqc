/**
 * IPQC 浏览器端第一方 Umami 埋点客户端。
 * 所有事件经同源 `/api/e` 转发至自托管 Umami，不加载第三方 script.js、不种追踪 Cookie、不回传 IP/PTR/指纹。
 */

import { isFeatureName, validFeatureData, type FeatureData, type FeatureName } from './feature-data';
import {
  createClientErrorTracker,
  getClientWebsiteId,
  type CaptureExceptionOptions,
  type ClientErrorTracker,
} from './error-tracker';
import {
  formatExperimentKey,
  getActiveExperimentSpec,
  getPinnedDocumentAssignment,
  getResolvedConfigSeq,
  isRuntimeConfigFailed,
  readAssignment,
  RELATED_EVENTS,
  trialFields,
} from './entry-trial';
import {
  getSafeLocalStorage,
  isRetentionPendingSchedulerActive,
  recordL1GuardrailEvent,
  startRetentionPendingScheduler,
  wakeRetentionPendingScheduler,
  type RetentionDiagPayload,
} from './retention-cohort';
import {
  clearLocalExitObservationState,
  getCachedRoundExitChange,
  readLastObservedSelfExitIp,
  setCachedRoundExitChange,
  writeLastObservedSelfExitIp,
} from './exit-observation-store';
import { getFirstTouchAttributes } from './first-touch';

export { clearLocalExitObservationState } from './exit-observation-store';
import {
  UMAMI_ERROR_INGEST_ENABLED,
  UMAMI_REPLAY_INGEST_ENABLED,
} from './ingest-flags';
import { isClientOptedOut } from './opt-out';
import { getPromoAbRuntimeSnapshot } from './promo-ab-runtime';
import { recordPromoAbGuardrailFromAnalyticsEvent } from './promo-ab-cohort';
import type { UmamiScalar } from './payload';
import {
  checkAndLatchReplayLocation,
  isReplayTerminatedForDocument,
  terminateReplayForDocument,
} from './replay-loader';
import {
  getRuntimeConfigSignature,
  getRuntimeExperimentsSnapshot,
  hasPendingEnrollments,
  isRuntimeConfigReadyAndFresh,
  onRuntimeBarrierClear,
  preloadRuntimeExperiments,
  shouldDeferRelatedAnalyticsEvent,
  subscribeRuntimeExperimentsState,
} from './runtime-experiments';
import { cleanPath, cleanQuery, cleanReferrer } from './url-clean';

export {
  checkAndLatchReplayLocation,
  isReplayTerminatedForDocument,
  terminateReplayForDocument,
} from './replay-loader';

export {
  createClientErrorTracker,
  DEFAULT_UMAMI_WEBSITE_ID,
  getClientRelease,
  getClientWebsiteId,
  isDoNotTrackEnabled,
  isProductionIpqcHost,
  type CaptureExceptionOptions,
  type ClientErrorTracker,
  type ErrorTrackerConfig,
} from './error-tracker';

export const UMAMI_CACHE_STORAGE_KEY = 'ipqc:umami-cache';

export interface UmamiWindowBridge {
  getSession: () => { cache: string | undefined; website: string };
  captureException: (error: unknown, options?: CaptureExceptionOptions) => boolean;
}

declare global {
  interface Window {
    umami?: UmamiWindowBridge;
  }
}

export type AnalyticsPageId =
  | 'home'
  | 'en_home'
  | 'en_claude'
  | 'tools'
  | 'compare'
  | 'benchmarks'
  | 'residential_ip_check'
  | 'native_ip_check'
  | 'ip_blacklist_check'
  | 'vps_ip_check'
  | 'tiktok_ip_check'
  | 'muse'
  | 'ip_outbound_test'
  | 'webrtc_leak_test'
  | 'dns_leak_test'
  | 'ipv6_test'
  | 'network_boost'
  | 'browser_fingerprint_test'
  | 'en_browser_fingerprint_test'
  | 'en_residential_ip_check'
  | 'en_ip_blacklist_check'
  | 'en_ip_fraud_score'
  | 'en_tiktok_ip_check'
  | 'en_ip_leak_test'
  | 'en_ipv6_test'
  | 'en_benchmarks'
  | 'claude'
  | 'chatgpt'
  | 'codex'
  | 'gemini'
  | 'cli'
  | 'card'
  | 'guide'
  | 'methodology'
  | 'changelog'
  | 'corrections'
  | 'about'
  | 'privacy'
  | 'terms'
  | 'other';

function getAllowedHosts(): Set<string> {
  try {
    const raw = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipqc.cc';
    const host = new URL(raw).hostname;
    if (!host || host === 'localhost' || host === '127.0.0.1') {
      return new Set();
    }
    const bare = host.replace(/^www\./, '');
    return new Set([bare, `www.${bare}`]);
  } catch {
    return new Set(['ipqc.cc', 'www.ipqc.cc']);
  }
}

export function isAnalyticsEnabledOnClient(): boolean {
  if (typeof window === 'undefined') return false;
  if (process.env.NODE_ENV !== 'production') return false;
  if (isClientOptedOut()) return false;
  return getAllowedHosts().has(window.location.hostname);
}

export function resolveAnalyticsPage(pathname: string): AnalyticsPageId {
  const clean = cleanPath(pathname);
  switch (clean) {
    case '/':
      return 'home';
    case '/en':
      return 'en_home';
    case '/en/claude':
      return 'en_claude';
    case '/tools':
      return 'tools';
    case '/compare':
      return 'compare';
    case '/benchmarks':
      return 'benchmarks';
    case '/residential-ip-check':
      return 'residential_ip_check';
    case '/native-ip-check':
      return 'native_ip_check';
    case '/ip-blacklist-check':
      return 'ip_blacklist_check';
    case '/vps-ip-check':
      return 'vps_ip_check';
    case '/tiktok-ip-check':
      return 'tiktok_ip_check';
    case '/muse':
      return 'muse';
    case '/ip-outbound-test':
      return 'ip_outbound_test';
    case '/webrtc-leak-test':
      return 'webrtc_leak_test';
    case '/dns-leak-test':
      return 'dns_leak_test';
    case '/ipv6-test':
      return 'ipv6_test';
    case '/network-boost':
      return 'network_boost';
    case '/browser-fingerprint-test':
      return 'browser_fingerprint_test';
    case '/en/browser-fingerprint-test':
      return 'en_browser_fingerprint_test';
    case '/en/residential-ip-check':
      return 'en_residential_ip_check';
    case '/en/ip-blacklist-check':
      return 'en_ip_blacklist_check';
    case '/en/ip-fraud-score':
      return 'en_ip_fraud_score';
    case '/en/tiktok-ip-check':
      return 'en_tiktok_ip_check';
    case '/en/ip-leak-test':
      return 'en_ip_leak_test';
    case '/en/ipv6-test':
      return 'en_ipv6_test';
    case '/en/benchmarks':
      return 'en_benchmarks';
    case '/claude':
      return 'claude';
    case '/chatgpt':
      return 'chatgpt';
    case '/codex':
      return 'codex';
    case '/gemini':
      return 'gemini';
    case '/cli':
      return 'cli';
    case '/card':
      return 'card';
    case '/methodology':
      return 'methodology';
    case '/changelog':
      return 'changelog';
    case '/corrections':
      return 'corrections';
    case '/about':
      return 'about';
    case '/privacy':
      return 'privacy';
    case '/terms':
      return 'terms';
    default:
      return clean.startsWith('/guides/') ? 'guide' : 'other';
  }
}

export function bucketFirstPaintMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 500) return '<500ms';
  if (ms < 1000) return '500ms-1s';
  if (ms < 2000) return '1-2s';
  if (ms < 4000) return '2-4s';
  return '>4s';
}

export function bucketScanLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 1000) return '<1s';
  if (ms < 3000) return '1-3s';
  if (ms < 6000) return '3-6s';
  return '>6s';
}

export function bucketScanTotalMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 3000) return '<3s';
  if (ms < 5000) return '3-5s';
  if (ms < 8000) return '5-8s';
  if (ms < 12000) return '8-12s';
  return '12s+';
}

export function bucketHistoryCount(count: number): string {
  if (count <= 0) return '0';
  if (count <= 3) return '1-3';
  if (count <= 10) return '4-10';
  return '10+';
}

export function bucketRevisitDays(daysSinceLast: number | null): string {
  if (daysSinceLast === null || !Number.isFinite(daysSinceLast)) return 'first';
  if (daysSinceLast < 1) return '<1d';
  if (daysSinceLast <= 7) return '1-7d';
  return '7d+';
}

let memoryCacheToken: string | undefined;
const cacheListeners = new Set<(token: string) => void>();

export function getUmamiCacheToken(): string | undefined {
  if (memoryCacheToken) return memoryCacheToken;
  if (typeof window === 'undefined') return undefined;
  try {
    const stored = window.sessionStorage.getItem(UMAMI_CACHE_STORAGE_KEY) ?? undefined;
    if (stored) {
      memoryCacheToken = stored;
    }
    return stored;
  } catch {
    return undefined;
  }
}

export function setUmamiCacheToken(token: string): void {
  const trimmed = token.trim();
  if (!trimmed) return;
  memoryCacheToken = trimmed;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(UMAMI_CACHE_STORAGE_KEY, trimmed);
    } catch {
      // ignore
    }
  }
  for (const listener of cacheListeners) {
    try {
      listener(trimmed);
    } catch {
      // ignore
    }
  }
}

export function onUmamiCacheChange(listener: (token: string) => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

let pendingFirstReferrer = true;

interface RelayPostResult {
  ok: boolean;
  aborted: boolean;
}

function postToRelayDetailed(
  payload: Record<string, unknown>,
  options?: { signal?: AbortSignal },
): Promise<RelayPostResult> {
  try {
    if (!isAnalyticsEnabledOnClient()) return Promise.resolve({ ok: false, aborted: false });
    const cache = getUmamiCacheToken();
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cache) {
      headers['x-umami-cache'] = cache;
    }
    return fetch('/api/e', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'event',
        hostname: window.location.hostname,
        language: navigator.language,
        screen: `${window.screen.width}x${window.screen.height}`,
        ...payload,
        ...(cache ? { cache } : {}),
      }),
      keepalive: true,
      ...(options?.signal ? { signal: options.signal } : {}),
    })
      .then(async (res): Promise<RelayPostResult> => {
        // P0-R2-04：真实 /api/e 在上游 Umami 失败/超时/未配置时降级返回 HTTP 204；仅 HTTP 200 + 明确 ok/cache 才视为确认落地
        if (res.status !== 200) return { ok: false, aborted: false };
        const json = (await res.json().catch(() => null)) as { ok?: unknown; cache?: unknown } | null;
        if (typeof json?.cache === 'string' && json.cache) {
          setUmamiCacheToken(json.cache);
          return { ok: true, aborted: false };
        }
        return { ok: json?.ok === true, aborted: false };
      })
      .catch((err: unknown): RelayPostResult => {
        const isAbort =
          Boolean(options?.signal?.aborted) ||
          (err instanceof Error && err.name === 'AbortError');
        return { ok: false, aborted: isAbort };
      });
  } catch {
    return Promise.resolve({ ok: false, aborted: false });
  }
}

function postToRelay(payload: Record<string, unknown>): Promise<boolean> {
  return postToRelayDetailed(payload).then((r) => r.ok);
}

export function sendPageview(pathname: string): void {
  if (typeof window === 'undefined') return;
  try {
    let referrer = '';
    if (pendingFirstReferrer) {
      referrer = cleanReferrer(document.referrer, window.location.host);
      pendingFirstReferrer = false;
    }
    postToRelay({
      url: cleanPath(pathname) + cleanQuery(window.location.search),
      referrer,
      title: '',
    });
  } catch {
    // ignore
  }
}

interface QueuedTrackEvent {
  name: string;
  data: Record<string, UmamiScalar>;
  includeFirstTouch: boolean;
  url: string;
  /** 入队时刻固化的活跃实验键与臂快照（r004 P0-3/P0-6：防热切批次后把旧队列事件重绑到新批次） */
  enqueuedTrial: { experiment: string; arm: string } | null;
  /** 入队时刻配置批次签名（'__loading__' 仅允许首次配置落地 seq===1 对齐，禁止跨多次配置落地重绑） */
  enqueuedConfigSignature: string;
  /** 入队时刻已落地配置序号 */
  enqueuedConfigSeq: number;
  /** 入队时刻浏览器本地分组状态（excluded 严禁事后补绑） */
  enqueuedAssignmentState: 'assigned' | 'excluded' | 'none';
  /** 入队时刻的本地会话确认代次（出口变化后严禁把旧代次事件补绑到新代次入组） */
  enqueuedEpoch: number;
}

const MAX_QUEUED_RELATED_EVENTS = 24;
const ENTER_SETTLE_CAP_MS = 1_200;
export const ENTER_REQUEST_TIMEOUT_MS = 2_500;
export const ENTER_RETRY_BACKOFF_MS = 250;
export const MAX_ENTER_ATTEMPTS_PER_EPOCH = 2;
export const ENTER_CONFIRMED_SESSION_KEY = 'ipqc:entered-exp:v1';
export const ENTER_EPOCH_SESSION_KEY = 'ipqc:enter-epoch:v1';
export const ENTER_CONFIRMED_SESSION_TTL_MS = 20 * 60_000;
const queuedRelatedEvents: QueuedTrackEvent[] = [];
let queueFlushListenersInstalled = false;
let queueSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let pendingEnterCount = 0;

/** 本标签页会话确认代次（检测到本机自检出口 IP 变化时递增并失效旧会话确认，保留 localStorage 原臂） */
let enterConfirmationEpochMemory: number | null = null;

/** P0-R2-04 / r004 P0-2 / R4 P0-A：按 (experiment|arm|epoch) 共享发起、带时效内存降级确认、在途、重试预算与不确定超时状态 */
const initiatedEnterKeys = new Set<string>();
const initiatedEnterEpochKeys = new Set<string>();
/** 仅在 sessionStorage 不可用（抛错）时的带时间戳内存降级确认；sessionStorage 可用时以 sessionStorage 为唯一真源 */
const memoryFallbackConfirmations = new Map<string, { confirmedAt: number; epoch: number }>();
const enterAttemptCountsByEpoch = new Map<string, number>();
const timedOutEnterEpochKeys = new Set<string>();
interface SingleEnterAttemptResult {
  ok: boolean;
  timedOut: boolean;
}
const inFlightEnterByEpoch = new Map<string, Promise<SingleEnterAttemptResult>>();

function enterPairKey(experiment: unknown, arm: unknown): string {
  return `${String(experiment ?? '')}|${String(arm ?? '')}`;
}

function enterEpochKey(experiment: unknown, arm: unknown, epoch: number): string {
  return `${String(experiment ?? '')}|${String(arm ?? '')}|${epoch}`;
}

export function getEnterConfirmationEpoch(): number {
  if (enterConfirmationEpochMemory !== null) return enterConfirmationEpochMemory;
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.sessionStorage?.getItem(ENTER_EPOCH_SESSION_KEY);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        enterConfirmationEpochMemory = parsed;
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  enterConfirmationEpochMemory = 0;
  return 0;
}

/**
 * 自检出口 IP 变化时失效旧会话确认（r004 P0-1）：
 * - 仅清除会话级确认并递增代次，绝不修改或清除 localStorage 中的既有实验臂；
 * - 随后在问题基线轮次不发实验 enter，待下一次真正合格（clean_eligible）时仅补报一次 enter。
 */
export function invalidateSessionEnterConfirmationOnExitChange(): number {
  const nextEpoch = getEnterConfirmationEpoch() + 1;
  enterConfirmationEpochMemory = nextEpoch;
  memoryFallbackConfirmations.clear();
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.setItem(ENTER_EPOCH_SESSION_KEY, String(nextEpoch));
      window.sessionStorage?.removeItem(ENTER_CONFIRMED_SESSION_KEY);
    }
  } catch {
    // ignore
  }
  return nextEpoch;
}

/**
 * 统一观测本机主站自检出口 IP 变化（纯浏览器本地，绝不上传 IP 或哈希）：
 * - 仅由拥有主站自检报告的上游组件在已提交生命周期内调用（首页与 AI 专页由 InspectionWorkbench 调用，
 *   4 个中文地址工具由 AddressTool 调用；IpsteadyPromo 与 lookup 模式绝不调用）；
 * - 若用户已退出统计（?aoff=1）或运行时配置已明确推广关闭待机，不写入 sessionStorage；
 * - 仅当同一标签页内前后两次主站自检出口 IP 确实不同时触发一次 `invalidateSessionEnterConfirmationOnExitChange()` 并返回 true。
 */
export function observeSelfScanExitForRound(
  roundKey: string,
  ip: string | null | undefined,
): boolean {
  if (typeof window === 'undefined') return false;
  if (isClientOptedOut()) return false;
  const runtimeSnap = getRuntimeExperimentsSnapshot();
  if (runtimeSnap.status === 'ready' && !getActiveExperimentSpec('ipsteady_promo').enabled) {
    return false;
  }
  const cleanIp = typeof ip === 'string' ? ip.trim() : '';
  if (!cleanIp) return false;
  const cacheKey = `${roundKey || 'round'}|${cleanIp}`;
  const cached = getCachedRoundExitChange(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const prev = readLastObservedSelfExitIp();
  let changed = false;
  if (prev === null) {
    writeLastObservedSelfExitIp(cleanIp);
  } else if (prev !== cleanIp) {
    writeLastObservedSelfExitIp(cleanIp);
    invalidateSessionEnterConfirmationOnExitChange();
    changed = true;
  }
  setCachedRoundExitChange(cacheKey, changed);
  return changed;
}

function readSessionConfirmedEnterWithAvailability(
  now = Date.now(),
): { available: boolean; entry: { k: string; e: number; t: number } | null } {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return { available: false, entry: null };
  }
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(ENTER_CONFIRMED_SESSION_KEY);
  } catch {
    return { available: false, entry: null };
  }
  if (!raw) return { available: true, entry: null };
  try {
    const parsed = JSON.parse(raw) as { k?: unknown; e?: unknown; t?: unknown };
    if (
      typeof parsed?.k !== 'string' ||
      typeof parsed?.t !== 'number' ||
      !Number.isFinite(parsed.t)
    ) {
      return { available: true, entry: null };
    }
    if (now - parsed.t < 0 || now - parsed.t >= ENTER_CONFIRMED_SESSION_TTL_MS) {
      return { available: true, entry: null };
    }
    const epoch =
      typeof parsed.e === 'number' && Number.isInteger(parsed.e) && parsed.e >= 0 ? parsed.e : 0;
    return { available: true, entry: { k: parsed.k, e: epoch, t: parsed.t } };
  } catch {
    return { available: true, entry: null };
  }
}

function writeSessionConfirmedEnter(
  pairKey: string,
  epoch: number,
  now = Date.now(),
): void {
  const ek = `${pairKey}|${epoch}`;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.setItem(
        ENTER_CONFIRMED_SESSION_KEY,
        JSON.stringify({ k: pairKey, e: epoch, t: now }),
      );
      // sessionStorage 可用时以其为唯一真源，清除降级内存避免清空 sessionStorage 后仍由内存放行（回应 R4 P0-A）
      memoryFallbackConfirmations.delete(ek);
      return;
    } catch {
      // 无痕/受限模式写入抛错时落入带时间戳的内存降级确认
    }
  }
  memoryFallbackConfirmations.set(ek, { confirmedAt: now, epoch });
}

/**
 * 唯一会话确认有效性判据（回应 R4 P0-A）：
 * - sessionStorage 可读时以 sessionStorage 内记录为准（严格 `< 20m` 到期，清空或删键立即失效）；
 * - 仅在 sessionStorage 不可用/抛错时降级读取带 20m 时效的 memoryFallbackConfirmations；
 * - 控制器、TTL 复检与事件派发全部统一调用此函数，杜绝无时间戳内存捷径。
 */
export function hasRecentConfirmedEnterInSession(
  experiment: string,
  arm: string,
  now = Date.now(),
): boolean {
  const epoch = getEnterConfirmationEpoch();
  const pk = enterPairKey(experiment, arm);
  const ek = enterEpochKey(experiment, arm, epoch);
  const stored = readSessionConfirmedEnterWithAvailability(now);
  if (stored.available) {
    memoryFallbackConfirmations.delete(ek);
    return stored.entry !== null && stored.entry.k === pk && stored.entry.e === epoch;
  }
  const fallback = memoryFallbackConfirmations.get(ek);
  if (!fallback) return false;
  if (
    fallback.epoch !== epoch ||
    now - fallback.confirmedAt < 0 ||
    now - fallback.confirmedAt >= ENTER_CONFIRMED_SESSION_TTL_MS
  ) {
    memoryFallbackConfirmations.delete(ek);
    return false;
  }
  return true;
}

function readCurrentAssignmentState(): 'assigned' | 'excluded' | 'none' {
  try {
    const pinned = getPinnedDocumentAssignment();
    if (pinned) return pinned.arm === 'excluded' ? 'excluded' : 'assigned';
    if (typeof window !== 'undefined' && window.localStorage) {
      const stored = readAssignment(window.localStorage, Date.now());
      if (stored) return stored.arm === 'excluded' ? 'excluded' : 'assigned';
    }
  } catch {
    // ignore
  }
  return 'none';
}

function dispatchTrackEventNow(
  item: QueuedTrackEvent,
  options?: { signal?: AbortSignal },
): Promise<RelayPostResult> {
  if (!isAnalyticsEnabledOnClient()) return Promise.resolve({ ok: false, aborted: false });
  const merged: Record<string, UmamiScalar> = { ...item.data };
  // 事件自身字段排在前面，避免 cleanData 的 12 键上限把 latency_bucket / revisit_bucket 截掉；
  // P0-R2-04 / r004 P0-1/P0-2/P0-3：
  // 1) 配置新鲜、无 pending 入组且无在途 enter；
  // 2) 未发生跨批次热切或出口变化代次切换（空快照仅允许同批次或首次加载对齐，excluded 绝不事后补绑）；
  // 3) 若本页发起过该 enter 或处于出口变化后的新代次，必须已获当前代次 HTTP 200 确认才附着实验字段。
  if (
    item.name !== 'experiment_enter' &&
    Object.keys(merged).length <= 10 &&
    isRuntimeConfigReadyAndFresh() &&
    !hasPendingEnrollments() &&
    pendingEnterCount === 0
  ) {
    const currentSig = getRuntimeConfigSignature();
    const currentSeq = getResolvedConfigSeq();
    const currentEpoch = getEnterConfirmationEpoch();
    const liveTf = trialFields(item.name);
    // R3 P1-1：首次加载 '__loading__' 仅允许对齐第一次配置落地（enqueuedConfigSeq===0 && currentSeq===1），
    // 绝不允许跨越 r004 -> r005 两次配置落地后把旧事件补绑到新批次；'__reloading__' / '__failed__' 永不跨批通配
    const sigMatches =
      item.enqueuedConfigSignature === '__loading__'
        ? item.enqueuedConfigSeq === 0 && currentSeq === 1 && currentSig !== '__failed__'
        : item.enqueuedConfigSignature !== '__reloading__' &&
          item.enqueuedConfigSignature !== '__failed__' &&
          item.enqueuedConfigSignature === currentSig;
    const epochMatches = item.enqueuedEpoch === currentEpoch;
    const batchStillMatches =
      item.enqueuedTrial !== null
        ? liveTf !== null &&
          liveTf.experiment === item.enqueuedTrial.experiment &&
          liveTf.arm === item.enqueuedTrial.arm &&
          sigMatches &&
          epochMatches
        : item.enqueuedAssignmentState !== 'excluded' &&
          liveTf !== null &&
          sigMatches &&
          epochMatches;
    const tf = item.enqueuedTrial ?? liveTf;
    if (tf && batchStillMatches) {
      const ek = enterEpochKey(tf.experiment, tf.arm, currentEpoch);
      const pk = enterPairKey(tf.experiment, tf.arm);
      // R3 P0-2：ipsteady_promo 实验（含 epoch=0 新标签页/回访）一律要求当前代次存在明确 HTTP 200 会话确认，
      // 彻底禁止仅凭 28 天 localStorage 旧臂给无入组问题基线事件贴臂；同时保留 home_mobile/claude_desktop 既有单测兼容
      const isPromoExp = tf.experiment.startsWith('ipsteady_promo_');
      const needsConfirm =
        isPromoExp ||
        initiatedEnterEpochKeys.has(ek) ||
        initiatedEnterKeys.has(pk) ||
        currentEpoch > 0;
      const isConfirmed = hasRecentConfirmedEnterInSession(tf.experiment, tf.arm);
      if (!needsConfirm || isConfirmed) {
        Object.assign(merged, tf);
      }
    }
  }
  if (item.includeFirstTouch) {
    for (const [k, v] of Object.entries(getFirstTouchAttributes())) {
      if (!(k in merged)) {
        merged[k] = v;
      }
    }
  }

  return postToRelayDetailed(
    {
      url: item.url,
      name: item.name,
      ...(Object.keys(merged).length > 0 ? { data: merged } : {}),
    },
    options,
  );
}

export function flushPendingTrackEvents(options?: { force?: boolean }): void {
  const force = Boolean(options?.force);
  if (!force && (pendingEnterCount > 0 || shouldDeferRelatedAnalyticsEvent())) {
    return;
  }
  if (queueSafetyTimer !== null) {
    globalThis.clearTimeout(queueSafetyTimer);
    queueSafetyTimer = null;
  }
  if (queuedRelatedEvents.length === 0) return;
  const batch = queuedRelatedEvents.splice(0, queuedRelatedEvents.length);
  for (const item of batch) {
    try {
      void dispatchTrackEventNow(item);
    } catch {
      // ignore
    }
  }
}

function ensureQueueFlushListeners(): void {
  if (queueFlushListenersInstalled || typeof window === 'undefined') return;
  queueFlushListenersInstalled = true;
  onRuntimeBarrierClear(() => {
    flushPendingTrackEvents();
  });
  window.addEventListener('pagehide', () => {
    flushPendingTrackEvents({ force: true });
  });
}

/** 测试用：清空待发送事件队列、入组屏障、代次与确认集合 */
export function resetAnalyticsEventQueueForTests(): void {
  queuedRelatedEvents.length = 0;
  pendingEnterCount = 0;
  enterConfirmationEpochMemory = null;
  clearLocalExitObservationState();
  initiatedEnterKeys.clear();
  initiatedEnterEpochKeys.clear();
  memoryFallbackConfirmations.clear();
  enterAttemptCountsByEpoch.clear();
  timedOutEnterEpochKeys.clear();
  inFlightEnterByEpoch.clear();
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.removeItem(ENTER_CONFIRMED_SESSION_KEY);
      window.sessionStorage?.removeItem(ENTER_EPOCH_SESSION_KEY);
    }
  } catch {
    // ignore
  }
  queueFlushListenersInstalled = false;
  if (queueSafetyTimer !== null) {
    globalThis.clearTimeout(queueSafetyTimer);
    queueSafetyTimer = null;
  }
}

function sendSingleExperimentEnter(
  ownData: Record<string, UmamiScalar>,
  myEpoch: number,
  mySig: string,
): Promise<SingleEnterAttemptResult> {
  const expStr = String(ownData.experiment ?? '');
  const armStr = String(ownData.arm ?? '');
  const pk = enterPairKey(expStr, armStr);
  const ek = enterEpochKey(expStr, armStr, myEpoch);

  const existing = inFlightEnterByEpoch.get(ek);
  if (existing) return existing;

  ensureQueueFlushListeners();
  initiatedEnterKeys.add(pk);
  initiatedEnterEpochKeys.add(ek);
  pendingEnterCount += 1;
  let queueReleased = false;
  const releaseQueue = () => {
    if (queueReleased) return;
    queueReleased = true;
    pendingEnterCount = Math.max(0, pendingEnterCount - 1);
    flushPendingTrackEvents();
  };
  const confirmIfStillActive = () => {
    if (isRuntimeConfigFailed()) return;
    if (getEnterConfirmationEpoch() !== myEpoch) return;
    const liveSig = getRuntimeConfigSignature();
    if (mySig !== '__loading__' && liveSig !== mySig) return;
    const pinned = getPinnedDocumentAssignment();
    if (pinned) {
      if (pinned.arm === 'excluded') return;
      const activeKey = formatExperimentKey(pinned.test, pinned.mode, pinned.runId);
      if (activeKey !== expStr || pinned.arm !== armStr) return;
      writeSessionConfirmedEnter(pk, myEpoch);
      // 每次成功确认后重置该代次的重试计数，确保 20 分钟正常过期后可开启新一轮确认周期（回应 R4 P0-A）
      enterAttemptCountsByEpoch.delete(ek);
      timedOutEnterEpochKeys.delete(ek);
      return;
    }
    const tf = trialFields('scan_result');
    if (tf && (tf.experiment !== expStr || tf.arm !== armStr)) return;
    writeSessionConfirmedEnter(pk, myEpoch);
    enterAttemptCountsByEpoch.delete(ek);
    timedOutEnterEpochKeys.delete(ek);
  };
  const item: QueuedTrackEvent = {
    name: 'experiment_enter',
    data: ownData,
    includeFirstTouch: false,
    url: cleanPath(window.location.pathname) + cleanQuery(window.location.search),
    enqueuedTrial: null,
    enqueuedConfigSignature: mySig,
    enqueuedConfigSeq: getResolvedConfigSeq(),
    enqueuedAssignmentState: 'none',
    enqueuedEpoch: myEpoch,
  };

  // 1.2s 释放下游事件队列（避免长挂起拖慢普通埋点）；2.5s 强中止挂起请求释放 inFlightEnterByEpoch（回应 r004 P0-2 / R3 P0-3）
  const reqAbort = typeof AbortController === 'function' ? new AbortController() : null;
  let timedOut = false;
  const capTimer = globalThis.setTimeout(() => releaseQueue(), ENTER_SETTLE_CAP_MS);
  const abortTimer = globalThis.setTimeout(() => {
    timedOut = true;
    try {
      reqAbort?.abort();
    } catch {
      // ignore
    }
  }, ENTER_REQUEST_TIMEOUT_MS);

  const promise: Promise<SingleEnterAttemptResult> = dispatchTrackEventNow(item, {
    signal: reqAbort?.signal,
  })
    .then((res) => {
      globalThis.clearTimeout(capTimer);
      globalThis.clearTimeout(abortTimer);
      if (res.ok && !timedOut) {
        confirmIfStillActive();
        releaseQueue();
        return { ok: true, timedOut: false };
      }
      const isTimeoutOutcome = timedOut || res.aborted;
      // R3 P0-3：不确定超时终态记录在共享请求本身（先记状态再释放在途表），即使最后一个等待者提前销毁也不丢失
      if (isTimeoutOutcome) {
        timedOutEnterEpochKeys.add(ek);
      }
      releaseQueue();
      return { ok: false, timedOut: isTimeoutOutcome };
    })
    .catch(() => {
      globalThis.clearTimeout(capTimer);
      globalThis.clearTimeout(abortTimer);
      if (timedOut) {
        timedOutEnterEpochKeys.add(ek);
      }
      releaseQueue();
      return { ok: false, timedOut };
    })
    .finally(() => {
      if (inFlightEnterByEpoch.get(ek) === promise) {
        inFlightEnterByEpoch.delete(ek);
      }
    });
  inFlightEnterByEpoch.set(ek, promise);
  return promise;
}

export function trackExperimentEnter(
  data: Record<string, UmamiScalar | null | undefined>,
): Promise<boolean> {
  if (typeof window === 'undefined' || !isAnalyticsEnabledOnClient()) {
    return Promise.resolve(false);
  }
  const ownData: Record<string, UmamiScalar> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined) continue;
    ownData[k] = v;
  }
  return sendSingleExperimentEnter(
    ownData,
    getEnterConfirmationEpoch(),
    getRuntimeConfigSignature(),
  ).then((r) => r.ok);
}

export interface EnsureEnterConfirmationResult {
  ok: boolean;
  reason: 'cached' | 'confirmed' | 'aborted' | 'timeout' | 'exhausted' | 'disabled' | 'stale';
}

function waitAbortableRetryBackoff(
  ms: number,
  signal: AbortSignal | undefined,
  myEpoch: number,
  mySig: string,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (canContinue: boolean) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      unsubRuntime();
      resolve(canContinue);
    };
    const onAbort = () => done(false);
    const unsubRuntime = subscribeRuntimeExperimentsState((snap) => {
      if (
        snap.status === 'failed' ||
        getEnterConfirmationEpoch() !== myEpoch ||
        (mySig !== '__loading__' && getRuntimeConfigSignature() !== mySig)
      ) {
        done(false);
      }
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = globalThis.setTimeout(() => {
      const stillValid =
        !signal?.aborted &&
        !isRuntimeConfigFailed() &&
        getEnterConfirmationEpoch() === myEpoch &&
        (mySig === '__loading__' || getRuntimeConfigSignature() === mySig);
      done(stillValid);
    }, ms);
  });
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (!signal) {
    return promise.then((value) => ({ aborted: false as const, value }));
  }
  if (signal.aborted) {
    return Promise.resolve({ aborted: true as const });
  }
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve({ aborted: false, value });
    });
  });
}

/**
 * 控制器级入组确认协调器（回应 r004 P0-2）：
 * - 按 (experiment, arm, epoch) 跨控制器重建共享在途请求、确认状态与重试预算（上限 MAX_ENTER_ATTEMPTS_PER_EPOCH = 2）；
 * - 明确失败（503 / 204 / 网络错）在当前控制器内延迟 250ms 自动重试，销毁/关停/切批/换代次立即取消；
 * - 请求超时（2.5s 中止，落库状态不确定）不自动重发，立即返回 timeout 供调用方 fail-closed 隐藏。
 */
export async function ensureExperimentEnterConfirmed(
  data: Record<string, UmamiScalar | null | undefined>,
  options?: { signal?: AbortSignal },
): Promise<EnsureEnterConfirmationResult> {
  if (typeof window === 'undefined' || !isAnalyticsEnabledOnClient()) {
    return { ok: false, reason: 'disabled' };
  }
  const ownData: Record<string, UmamiScalar> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === null || v === undefined) continue;
    ownData[k] = v;
  }
  const expStr = String(ownData.experiment ?? '');
  const armStr = String(ownData.arm ?? '');
  const myEpoch = getEnterConfirmationEpoch();
  const mySig = getRuntimeConfigSignature();
  const ek = enterEpochKey(expStr, armStr, myEpoch);

  if (hasRecentConfirmedEnterInSession(expStr, armStr)) {
    return { ok: true, reason: 'cached' };
  }

  while (true) {
    if (options?.signal?.aborted) return { ok: false, reason: 'aborted' };
    if (
      isRuntimeConfigFailed() ||
      getEnterConfirmationEpoch() !== myEpoch ||
      (mySig !== '__loading__' && getRuntimeConfigSignature() !== mySig)
    ) {
      return { ok: false, reason: 'stale' };
    }
    if (hasRecentConfirmedEnterInSession(expStr, armStr)) {
      return { ok: true, reason: 'confirmed' };
    }

    const existing = inFlightEnterByEpoch.get(ek);
    let attemptPromise: Promise<SingleEnterAttemptResult>;
    if (existing) {
      attemptPromise = existing;
    } else {
      if (timedOutEnterEpochKeys.has(ek)) {
        return { ok: false, reason: 'timeout' };
      }
      const used = enterAttemptCountsByEpoch.get(ek) ?? 0;
      if (used >= MAX_ENTER_ATTEMPTS_PER_EPOCH) {
        return { ok: false, reason: 'exhausted' };
      }
      enterAttemptCountsByEpoch.set(ek, used + 1);
      attemptPromise = sendSingleExperimentEnter(ownData, myEpoch, mySig);
    }

    const raced = await raceWithAbort(attemptPromise, options?.signal);
    if (raced.aborted) return { ok: false, reason: 'aborted' };
    const result = raced.value;
    if (result.ok) {
      if (hasRecentConfirmedEnterInSession(expStr, armStr)) {
        return { ok: true, reason: 'confirmed' };
      }
      return { ok: false, reason: 'stale' };
    }
    if (result.timedOut) {
      // 超时无法确认上游是否已落库：记入 timedOutEnterEpochKeys 停止同代次重发，由调用方隐藏实验位
      timedOutEnterEpochKeys.add(ek);
      return { ok: false, reason: 'timeout' };
    }

    const usedAfter = enterAttemptCountsByEpoch.get(ek) ?? 0;
    if (usedAfter >= MAX_ENTER_ATTEMPTS_PER_EPOCH) {
      return { ok: false, reason: 'exhausted' };
    }

    const canRetry = await waitAbortableRetryBackoff(
      ENTER_RETRY_BACKOFF_MS,
      options?.signal,
      myEpoch,
      mySig,
    );
    if (!canRetry) {
      return { ok: false, reason: options?.signal?.aborted ? 'aborted' : 'stale' };
    }
  }
}

export async function sendRetentionDiagEvent(
  payload: RetentionDiagPayload,
  dedupeKey: string,
  options?: { timeoutMs?: number; fetcher?: typeof fetch },
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!isAnalyticsEnabledOnClient()) return false;
  if (!dedupeKey) return false;
  const fetcher = options?.fetcher ?? fetch;
  if (typeof fetcher !== 'function') return false;
  const timeoutMs = options?.timeoutMs ?? 2_500;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = cleanPath(window.location.pathname) + cleanQuery(window.location.search);
    const cache = getUmamiCacheToken();
    const res = await fetcher('/api/e', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cache ? { 'x-umami-cache': cache } : {}),
      },
      body: JSON.stringify({
        type: 'event',
        name: 'retention_diag',
        url,
        hostname: window.location.hostname || 'ipqc.cc',
        language: navigator.language || 'zh-CN',
        screen: `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}`,
        title: document.title || 'IPQC',
        data: payload,
        dedupe_key: dedupeKey,
        ...(cache ? { cache } : {}),
      }),
      keepalive: true,
      signal: controller.signal,
    });
    // 闭环 B02/B06：诊断事件绝不把 204（未配置/降级）当成功，仅认精确 HTTP 200 + confirmed=true
    if (res.status !== 200) return false;
    const json = (await res.json().catch(() => null)) as { ok?: unknown; confirmed?: unknown } | null;
    return Boolean(json?.ok === true && json?.confirmed === true);
  } catch {
    return false;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export function ensureRetentionPendingSchedulerStarted(): void {
  if (typeof window === 'undefined') return;
  if (isRetentionPendingSchedulerActive()) {
    wakeRetentionPendingScheduler();
    return;
  }
  startRetentionPendingScheduler({
    getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
    isCurrentlyOptedOut: isClientOptedOut,
    sender: sendConfirmedAnalyticsEvent,
    diagSender: sendRetentionDiagEvent,
  });
}

export async function sendConfirmedAnalyticsEvent(
  name:
    | 'retention_enroll'
    | 'retention_revisit'
    | 'retention_guardrail'
    | 'promo_ab_enroll'
    | 'promo_ab_outcome'
    | 'promo_ab_diag',
  data: Record<string, UmamiScalar>,
  dedupeKey: string,
  options?: { timeoutMs?: number; fetcher?: typeof fetch },
): Promise<{ confirmed: boolean }> {
  if (typeof window === 'undefined') return { confirmed: false };
  if (!isAnalyticsEnabledOnClient()) return { confirmed: false };
  const fetcher = options?.fetcher ?? fetch;
  if (typeof fetcher !== 'function') return { confirmed: false };

  const timeoutMs = options?.timeoutMs ?? 2_500;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = cleanPath(window.location.pathname) + cleanQuery(window.location.search);
    const cache = getUmamiCacheToken();
    const res = await fetcher('/api/e', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cache ? { 'x-umami-cache': cache } : {}),
      },
      body: JSON.stringify({
        type: 'event',
        name,
        url,
        hostname: window.location.hostname || 'ipqc.cc',
        language: navigator.language || 'zh-CN',
        screen: `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}`,
        title: document.title || 'IPQC',
        // 使用队列冻结的 experiment/arm，绝不被页面实时 trialFields() 覆写
        data,
        dedupe_key: dedupeKey,
        ...(cache ? { cache } : {}),
      }),
      keepalive: true,
      signal: controller.signal,
    });

    // 严格要求精确 HTTP 200 + { ok: true, confirmed: true }，绝不将 204/201/202 当成确认（闭环 B05）
    if (res.status !== 200) return { confirmed: false };
    const json = (await res.json().catch(() => null)) as {
      ok?: unknown;
      confirmed?: unknown;
      cache?: unknown;
    } | null;
    if (json && typeof json.cache === 'string') {
      setUmamiCacheToken(json.cache);
    }
    return { confirmed: Boolean(json?.ok === true && json?.confirmed === true) };
  } catch {
    return { confirmed: false };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

// 站内功能基线独立于预注册实验统计。复用同一隐私开关和中继，不附带查询参数、来源或分组。
export function trackFeature<N extends FeatureName>(name: N, data: FeatureData<N>): void {
  try {
    if (!isAnalyticsEnabledOnClient() || !isFeatureName(name) || !validFeatureData(name, data)) return;
    void postToRelayDetailed({ name, data, url: cleanPath(window.location.pathname) });
  } catch {
    // 统计失败不应打断本机检测或剪贴板操作。
  }
}

export function trackEvent(
  name: string,
  data: Record<string, UmamiScalar | null | undefined> = {},
  options: { includeFirstTouch?: boolean } = {},
): void {
  if (typeof window === 'undefined') return;
  if (
    name === 'ip_lookup_submit' ||
    (name === 'tool_action' && data.action === 'lookup')
  ) {
    terminateReplayForDocument();
  }
  if (!isAnalyticsEnabledOnClient()) return;
  try {
    if (name === 'experiment_enter') {
      void trackExperimentEnter(data);
      return;
    }

    const ownData: Record<string, UmamiScalar> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === null || v === undefined) continue;
      ownData[k] = v;
    }

    // L1（home_baseline）按臂冻结窗去重护栏精准桥接（闭环 B08：promo_click/promo_view 在 IpsteadyPromo 触发，next_scan_fail 在首页/对比页按轮次 ID 与真实 startedAtMs 触发）
    try {
      const storage = getSafeLocalStorage();
      const hbSpec = getActiveExperimentSpec('home_baseline');
      if (hbSpec && hbSpec.mode !== 'off' && storage) {
        ensureRetentionPendingSchedulerStarted();
        const latestHbSpec = () => getActiveExperimentSpec('home_baseline');
        if (
          name === 'tool_result' &&
          ownData.tool === 'residential-ip-check' &&
          ownData.mode === 'self' &&
          ownData.state === 'ready'
        ) {
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_residential',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_task',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
        } else if (
          name === 'tool_result' &&
          ownData.tool === 'ip-outbound-test' &&
          ownData.state === 'finished'
        ) {
          // NetworkTool 不传 mode，此处精准识别查分流完成（闭环 B08，不误计 VPS）
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_outbound',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_task',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
        } else if (name === 'boost_scan_done' && ownData.origin === 'live') {
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_network_boost',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
          void recordL1GuardrailEvent({
            spec: hbSpec,
            getLatestSpec: latestHbSpec,
            isCurrentlyOptedOut: isClientOptedOut,
            kind: 'adjacent_task',
            optedOut: false,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
        }
      }
    } catch {
      // ignore storage access errors
    }

    // 商业变现实验 v3 护栏轻量桥接（无活跃队列时零锁开销直接短路返回）
    try {
      const promoAbSnap = getPromoAbRuntimeSnapshot();
      if (promoAbSnap.status === 'ready' && promoAbSnap.config?.enabled) {
        recordPromoAbGuardrailFromAnalyticsEvent({
          eventName: name,
          eventData: ownData,
          config: promoAbSnap.config,
          storage: getSafeLocalStorage(),
          sender: sendConfirmedAnalyticsEvent,
          optedOut: isClientOptedOut(),
        });
      }
    } catch {
      // ignore storage access errors
    }
    const snapshotTrial = RELATED_EVENTS.has(name) ? trialFields(name) : null;
    const item: QueuedTrackEvent = {
      name,
      data: ownData,
      includeFirstTouch: Boolean(options.includeFirstTouch),
      url: cleanPath(window.location.pathname) + cleanQuery(window.location.search),
      enqueuedTrial: snapshotTrial,
      enqueuedConfigSignature: getRuntimeConfigSignature(),
      enqueuedConfigSeq: getResolvedConfigSeq(),
      enqueuedAssignmentState: snapshotTrial ? 'assigned' : readCurrentAssignmentState(),
      enqueuedEpoch: getEnterConfirmationEpoch(),
    };

    // P0-07 / P0-R2-04：在运行时配置、入组或 experiment_enter 请求未落地前，对实验相关事件做有界内存排队
    if (RELATED_EVENTS.has(name) && (pendingEnterCount > 0 || shouldDeferRelatedAnalyticsEvent())) {
      ensureQueueFlushListeners();
      if (queuedRelatedEvents.length >= MAX_QUEUED_RELATED_EVENTS) {
        queuedRelatedEvents.shift();
      }
      queuedRelatedEvents.push(item);
      if (queueSafetyTimer === null) {
        queueSafetyTimer = globalThis.setTimeout(() => {
          queueSafetyTimer = null;
          flushPendingTrackEvents({ force: true });
        }, 1800);
      }
      if (shouldDeferRelatedAnalyticsEvent()) {
        void preloadRuntimeExperiments();
      }
      return;
    }

    void dispatchTrackEventNow(item);
  } catch {
    // ignore
  }
}

let sharedErrorTracker: ClientErrorTracker | null = null;

function getSharedErrorTracker(): ClientErrorTracker {
  if (!sharedErrorTracker) {
    sharedErrorTracker = createClientErrorTracker({
      getCache: getUmamiCacheToken,
    });
  }
  return sharedErrorTracker;
}

export function captureException(
  error: unknown,
  options?: CaptureExceptionOptions,
): boolean {
  if (!UMAMI_ERROR_INGEST_ENABLED) return false;
  if (typeof window === 'undefined') return false;
  return getSharedErrorTracker().captureException(error, options);
}

let globalErrorBridgeInstalled = false;
let replayNavGuardInstalled = false;

function checkHistoryTargetUrl(url: string | URL | null | undefined): void {
  if (url === null || url === undefined || url === '') return;
  try {
    const base =
      window.location.href && /^https?:\/\//i.test(window.location.href)
        ? window.location.href
        : `https://${window.location.hostname || 'ipqc.cc'}${window.location.pathname || '/'}`;
    const parsed = new URL(String(url), base);
    checkAndLatchReplayLocation(parsed.pathname, parsed.search);
  } catch {
    const raw = String(url);
    const qIdx = raw.indexOf('?');
    const pathname = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    const search = qIdx >= 0 ? raw.slice(qIdx).replace(/#.*$/, '') : '';
    checkAndLatchReplayLocation(pathname, search);
  }
}

/**
 * 根级挂载 `window.umami` 桥接对象、不可逆回放路由熔断监听（pushState / replaceState / popstate）
 * 与全局 JS 报错监听（error / unhandledrejection）。
 * 幂等安装，返回清理函数。
 */
export function installUmamiErrorBridge(options?: {
  forceEnabledForTest?: boolean;
}): () => void {
  if (typeof window === 'undefined') return () => {};

  const errorEnabled = UMAMI_ERROR_INGEST_ENABLED || Boolean(options?.forceEnabledForTest);
  const replayEnabled = UMAMI_REPLAY_INGEST_ENABLED || Boolean(options?.forceEnabledForTest);

  if (!errorEnabled && !replayEnabled) {
    return () => {};
  }

  // 初始落地页检查：敏感路由或任意 query 立即触发文档级不可逆熔断
  checkAndLatchReplayLocation(window.location.pathname, window.location.search);

  const tracker = getSharedErrorTracker();
  window.umami = {
    getSession: () => {
      const terminated = checkAndLatchReplayLocation(
        window.location.pathname,
        window.location.search,
      );
      const blocked = !replayEnabled || terminated || isReplayTerminatedForDocument();
      return {
        cache: blocked ? undefined : getUmamiCacheToken(),
        website: getClientWebsiteId(),
      };
    },
    captureException: (error: unknown, captureOptions?: CaptureExceptionOptions) =>
      errorEnabled ? tracker.captureException(error, captureOptions) : false,
  };

  const cleanups: Array<() => void> = [];

  if (replayEnabled && !replayNavGuardInstalled) {
    replayNavGuardInstalled = true;
    const hist = window.history;
    const origPushState =
      hist && typeof hist.pushState === 'function' ? hist.pushState : null;
    const origReplaceState =
      hist && typeof hist.replaceState === 'function' ? hist.replaceState : null;

    if (hist && origPushState) {
      hist.pushState = function patchedPushState(
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ) {
        checkHistoryTargetUrl(url);
        const result = origPushState.call(this, data, unused, url);
        checkAndLatchReplayLocation(window.location.pathname, window.location.search);
        return result;
      };
    }

    if (hist && origReplaceState) {
      hist.replaceState = function patchedReplaceState(
        data: unknown,
        unused: string,
        url?: string | URL | null,
      ) {
        checkHistoryTargetUrl(url);
        const result = origReplaceState.call(this, data, unused, url);
        checkAndLatchReplayLocation(window.location.pathname, window.location.search);
        return result;
      };
    }

    const onPopState = () => {
      checkAndLatchReplayLocation(window.location.pathname, window.location.search);
    };
    window.addEventListener('popstate', onPopState);

    cleanups.push(() => {
      replayNavGuardInstalled = false;
      if (hist && origPushState) {
        hist.pushState = origPushState;
      }
      if (hist && origReplaceState) {
        hist.replaceState = origReplaceState;
      }
      window.removeEventListener('popstate', onPopState);
    });
  }

  if (errorEnabled && !globalErrorBridgeInstalled) {
    globalErrorBridgeInstalled = true;

    const onError = (event: ErrorEvent) => {
      tracker.handleWindowError({
        error: event.error,
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      tracker.handleUnhandledRejection({ reason: event.reason });
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    cleanups.push(() => {
      globalErrorBridgeInstalled = false;
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    });
  }

  return () => {
    for (const fn of cleanups) {
      fn();
    }
  };
}
