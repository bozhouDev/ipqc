/**
 * L1（home_baseline）一次性跨日留存计数状态机、按臂冻结窗护栏去重、匿名投递诊断与 5 态清理引擎
 * （全面闭环关口 B B02 / B04 / B06 / B07 / B08 / P1-1）：
 *
 * - 无共享模块级假并发：全状态以严格锁 + 磁盘回读为准，真实支持跨标签独立上下文；
 * - 实时推进时钟：默认以真实经过时间推进（Date.now() 或相对启动偏移），锁等待与发送后均复检截止时刻；
 * - 首轮锚点绑定 originSnapshotId：重试确认时仅原轮次可写入自动留档，跨轮重试保留 ITT 绝不覆写为第二轮快照；
 * - 终态不可逆：expired_unknown / confirmed 一旦落盘永不复活；
 * - 统一有界重试与到期调度器（online 事件 + 定时器），覆盖 enroll / revisit / guardrail 与匿名 retention_diag；
 * - 护栏多窗发送前逐窗重验代次、实时退出、有效配置、截止时间与 tombstoned；
 * - 首轮入组后 self 结果绑定 startedAtMs > enrolledAtMs 与 roundId，防止入组前跨标签扫描抢先封账；
 * - 防重入失败保护：防重入标记写入失败时绝不删除原队列，原地以最小墓碑替换，确保重开统计绝不重复入组，且全部变更完成后再通知 UI。
 */

import {
  clearAutoBaseline,
  readBaselineStatus,
  registerHistoryClearListener,
  setAutoBaseline,
  setBaseline,
  type StorageLike,
} from '@/lib/probes/history';
import type { HomeBaselineSpec } from '@/lib/experiments/schema';
import type { FullScanState, HistoryEntry } from '@/types/ipqc';

export const RETENTION_COHORT_STORAGE_KEY = 'ipqc:retention-cohort:v1';
export const RETENTION_BLOCKED_EXPS_KEY = 'ipqc:retention-blocked-exp:v1';
export const RETENTION_DIAGNOSTICS_STORAGE_KEY = 'ipqc:retention-diagnostics:v1';
export const RETENTION_LOCK_NAME = 'ipqc:retention-cohort-lock:v1';

/** 客户端单事件最大重试窗 5 分钟（严格短于服务端 DEDUPE_TTL_MS = 10 分钟） */
export const CLIENT_RETRY_WINDOW_MS = 5 * 60 * 1000;
/** 跨午夜假次日保护最小间隔：4 小时 */
export const MIN_REVISIT_GAP_MS = 4 * 60 * 60 * 1000;
export const GUARDRAIL_60M_MS = 60 * 60 * 1000;
export const GUARDRAIL_24H_MS = 24 * 60 * 60 * 1000;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED_PROMO_VIEW_KEYS = 40;
const MAX_PENDING_DIAG_ITEMS = 24;
const MAX_SENT_DIAG_KEYS = 64;

export type BrowserGroup = 'safari_ios' | 'safari_mac' | 'chromium' | 'other';
export type RevisitSurface = 'home' | 'compare';
export type DayBucket = 'd1' | 'd2_3' | 'd4_7';
export type CompleteDayDelta = '1' | '2' | '3' | '4' | '5' | '6' | '7';
export type EventConfirmState = 'pending' | 'confirmed' | 'expired_unknown';
export type RevisitConfirmState = 'none' | EventConfirmState;

export type GuardrailKind =
  | 'promo_view'
  | 'promo_click'
  | 'next_scan_fail'
  | 'adjacent_task'
  | 'adjacent_network_boost'
  | 'adjacent_residential'
  | 'adjacent_outbound'
  | 'auto_disable';
export type GuardrailWindow = '60m' | '24h';

export interface GuardrailSlotState {
  state: EventConfirmState;
  dedupeKey?: string;
  retryDeadlineMs: number;
}

export interface RetentionCohortRecord {
  expKey: string;
  arm: 'control' | 'variant';
  cohortDay: string;
  /** 冻结的非个人上海粗小时桶 '00'..'23'（用于同入组窗 3h 实时事故精确匹配，闭环 B02/B08） */
  cohortHour: string;
  browserGroup: BrowserGroup;
  enrolledAtMs: number;
  /** 防重入写入失败时的原地最小墓碑标记（闭环 P1-1） */
  tombstoned?: boolean;
  /** B 组若已执行过首次自动留档或用户转手动/跨轮确认，记为 true，防止取消固定后复活旧自动锚点 */
  autoBaselineConsumed?: boolean;
  /** 入组后首个全新 self 扫描轮次封账态（防止第三轮失败或入组前跨标签扫描抢先封账，闭环 B08） */
  firstPostEnrollSelfRound?: 'pending' | 'succeeded' | 'failed';
  firstPostEnrollRoundId?: string;
  firstPostEnrollStartedAtMs?: number;
  /** 仅记录本机入组后曝光过的广告 viewDedupKey（绝不上传，防止跨广告串连，闭环 B08） */
  postEnrollPromoViewKeys?: string[];
  enroll: {
    state: EventConfirmState;
    dedupeKey?: string;
    retryDeadlineMs: number;
    /** 绑定首轮锚点快照 ID（闭环 B06：重试若换轮绝不补存第二轮快照） */
    originSnapshotId?: string;
  };
  revisit: {
    state: RevisitConfirmState;
    dedupeKey?: string;
    retryDeadlineMs?: number;
    frozenPayload?: {
      experiment: string;
      arm: 'control' | 'variant';
      cohort_day: string;
      day_bucket: DayBucket;
      complete_day_delta: CompleteDayDelta;
      revisit_surface: RevisitSurface;
      browser_group: BrowserGroup;
    };
  };
  guardrails?: Record<string, GuardrailSlotState>;
}

export interface RetentionDiagPayload {
  experiment: string;
  arm: 'control' | 'variant';
  cohort_day: string;
  event_type: 'enroll' | 'revisit' | 'guardrail';
  outcome: 'attempted' | 'expired_unknown';
  guardrail_kind?: GuardrailKind;
  guardrail_window?: GuardrailWindow;
}

export interface RetentionDiagnosticsCounter {
  enrollAttempted: number;
  enrollConfirmed: number;
  enrollExpiredUnknown: number;
  revisitAttempted: number;
  revisitConfirmed: number;
  revisitExpiredUnknown: number;
}

interface StoredPendingDiag {
  key: string;
  dedupeKey: string;
  createdAtMs: number;
  retryDeadlineMs: number;
  inFlightUntilMs?: number;
  leaseToken?: string;
  payload: RetentionDiagPayload;
}

interface StoredDiagnosticsEnvelope {
  counters: Record<string, RetentionDiagnosticsCounter>;
  sentDiagKeys: string[];
  pendingDiags: StoredPendingDiag[];
}

export interface L1EligibilityInput {
  page: string;
  mode: 'self' | 'lookup';
  restoredFromCache: boolean;
  isPrerendered?: boolean;
  phase: string;
  error: string | null | undefined;
  reportFailure: string | null | undefined;
  report: FullScanState['ipReport'];
  optedOut: boolean;
  storage: StorageLike | null;
}

export type ConfirmedEventSender = (
  name: 'retention_enroll' | 'retention_revisit' | 'retention_guardrail',
  data: Record<string, string | number | boolean>,
  dedupeKey: string,
) => Promise<{ confirmed: boolean }>;

export type RetentionDiagSender = (
  payload: RetentionDiagPayload,
  dedupeKey: string,
) => Promise<boolean>;

/** 文档级退出/撤销代次：每次 clearHistory / opt-out / rollback / 配置失败递增，杜绝迟到回执恢复旧状态 */
let lifecycleGeneration = 0;
const cohortListeners = new Set<() => void>();
const sessionBlockedExpKeys = new Set<string>();
let activeSchedulerStop: (() => void) | null = null;
let activeSchedulerWake: (() => void) | null = null;

export function isRetentionPendingSchedulerActive(): boolean {
  return activeSchedulerStop !== null;
}

export function wakeRetentionPendingScheduler(): void {
  if (activeSchedulerWake) {
    try {
      activeSchedulerWake();
    } catch {
      // ignore
    }
  }
}

export function subscribeRetentionCohortChange(listener: () => void): () => void {
  cohortListeners.add(listener);
  return () => {
    cohortListeners.delete(listener);
  };
}

function notifyCohortListeners(): void {
  for (const fn of [...cohortListeners]) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function getRetentionLifecycleGenerationForTests(): number {
  return lifecycleGeneration;
}

export function resetRetentionLifecycleForTests(): void {
  lifecycleGeneration = 0;
  sessionBlockedExpKeys.clear();
  stopRetentionPendingScheduler();
}

export function stopRetentionPendingScheduler(): void {
  activeSchedulerWake = null;
  if (activeSchedulerStop) {
    try {
      activeSchedulerStop();
    } catch {
      // ignore
    }
    activeSchedulerStop = null;
  }
}

export function bumpRetentionLifecycleGeneration(options?: { notify?: boolean }): number {
  lifecycleGeneration += 1;
  if (options?.notify !== false) {
    notifyCohortListeners();
  }
  return lifecycleGeneration;
}

/** 构造推进时钟：启动与首锁基于 nowMs 随真实经过时间推进；提交时刻优先用 getCommitNowMs，否则同样随真实时间推进（闭环 B06） */
function createPhaseClocks(
  baseNowMs?: number,
  explicitGetCommitNowMs?: () => number,
): { getLockNowMs: () => number; getCommitNowMs: () => number } {
  const realStartMs = Date.now();
  const getLockNowMs =
    baseNowMs !== undefined
      ? () => baseNowMs + Math.max(0, Date.now() - realStartMs)
      : () => Date.now();
  const getCommitNowMs = explicitGetCommitNowMs ?? getLockNowMs;
  return { getLockNowMs, getCommitNowMs };
}

export function getSafeLocalStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isStorageOptedOut(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    const val = storage.getItem('umami.disabled');
    if (!val) return false;
    const norm = val.trim().toLowerCase();
    return norm !== '' && norm !== '0' && norm !== 'false';
  } catch {
    return false;
  }
}

export function isValidCalendarDay(day: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day)) return false;
  const [yStr, mStr, dStr] = day.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function toShanghaiDay(ms: number): string {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toShanghaiHour(ms: number): string {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  return String(shifted.getUTCHours()).padStart(2, '0');
}

export function shanghaiMidnightMs(day: string): number {
  if (!isValidCalendarDay(day)) return NaN;
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - SHANGHAI_OFFSET_MS;
}

export function addShanghaiDays(day: string, offsetDays: number): string {
  const base = shanghaiMidnightMs(day);
  if (!Number.isFinite(base)) return '';
  return toShanghaiDay(base + offsetDays * ONE_DAY_MS);
}

export function shanghaiDayDiff(cohortDay: string, targetDay: string): number {
  const a = shanghaiMidnightMs(cohortDay);
  const b = shanghaiMidnightMs(targetDay);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.round((b - a) / ONE_DAY_MS);
}

export function toDayBucket(dayDelta: number): DayBucket | null {
  if (dayDelta === 1) return 'd1';
  if (dayDelta === 2 || dayDelta === 3) return 'd2_3';
  if (dayDelta >= 4 && dayDelta <= 7) return 'd4_7';
  return null;
}

export function toCompleteDayDelta(dayDelta: number): CompleteDayDelta | null {
  if (!Number.isInteger(dayDelta) || dayDelta < 1 || dayDelta > 7) return null;
  return String(dayDelta) as CompleteDayDelta;
}

export function detectBrowserGroup(userAgent?: string): BrowserGroup {
  const ua = (
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  if (!ua) return 'other';
  const isIos = /iphone|ipad|ipod/.test(ua);
  const isSafari = ua.includes('safari') && !/(chrome|chromium|crios|fxios|edg|opr|opera)/.test(ua);
  if (isIos && (isSafari || !ua.includes('chrome'))) return 'safari_ios';
  if (ua.includes('macintosh') && isSafari) return 'safari_mac';
  if (/(chrome|chromium|crios|edg|brave|opr)/.test(ua)) return 'chromium';
  return 'other';
}

export function generateRandomDedupeKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `dk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}${Math.random().toString(36).slice(2, 10)}`;
}

export function formatHomeBaselineExpKey(spec: Pick<HomeBaselineSpec, 'mode' | 'runId'> | null | undefined): string | null {
  if (!spec || (spec.mode !== 'aa' && spec.mode !== 'ab')) return null;
  const run = spec.runId.trim();
  return run ? `home_baseline_${spec.mode}_${run}` : `home_baseline_${spec.mode}`;
}

export function probeStorageWritable(storage: StorageLike | null): boolean {
  if (!storage) return false;
  const probeKey = 'ipqc:__storage_probe__';
  try {
    storage.setItem(probeKey, '1');
    const ok = storage.getItem(probeKey) === '1';
    storage.removeItem(probeKey);
    return ok;
  } catch {
    return false;
  }
}

export function isL1EnrollmentEligible(input: L1EligibilityInput): boolean {
  if (input.page !== 'home' || input.mode !== 'self') return false;
  if (input.restoredFromCache || input.isPrerendered) return false;
  if (input.phase !== 'complete') return false;
  if (input.error || input.reportFailure) return false;
  const report = input.report;
  if (!report || report.isPrivate) return false;
  if (report.dataFreshness?.degraded) return false;
  const scoreVal = report.score?.value;
  if (typeof scoreVal !== 'number' || !Number.isFinite(scoreVal)) return false;
  if (report.score?.insufficientEvidence) return false;
  if (input.optedOut) return false;
  if (!probeStorageWritable(input.storage)) return false;
  const baselineStatus = readBaselineStatus(input.storage);
  if (baselineStatus.status !== 'absent') return false;
  return true;
}

export function readBlockedExpKeys(storage: StorageLike | null): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RETENTION_BLOCKED_EXPS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64);
  } catch {
    return [];
  }
}

export function addBlockedExpKey(expKey: string, storage: StorageLike | null): boolean {
  if (!storage || !expKey) return false;
  try {
    const cur = readBlockedExpKeys(storage);
    if (!cur.includes(expKey)) {
      const next = [...cur.slice(-15), expKey];
      storage.setItem(RETENTION_BLOCKED_EXPS_KEY, JSON.stringify(next));
      return readBlockedExpKeys(storage).includes(expKey);
    }
    return true;
  } catch {
    return false;
  }
}

export function pruneBlockedExpKeysExcept(activeExpKeys: readonly string[], storage: StorageLike | null): boolean {
  if (!storage) return false;
  for (const k of [...sessionBlockedExpKeys]) {
    if (!activeExpKeys.includes(k)) sessionBlockedExpKeys.delete(k);
  }
  try {
    const kept = readBlockedExpKeys(storage).filter((k) => activeExpKeys.includes(k));
    if (kept.length === 0) storage.removeItem(RETENTION_BLOCKED_EXPS_KEY);
    else storage.setItem(RETENTION_BLOCKED_EXPS_KEY, JSON.stringify(kept));
    const curCohort = readRetentionCohort(storage);
    if (curCohort?.tombstoned && !activeExpKeys.includes(curCohort.expKey)) {
      storage.removeItem(RETENTION_COHORT_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

export function isExpKeyBlocked(expKey: string, storage: StorageLike | null): boolean {
  if (!expKey) return false;
  if (readBlockedExpKeys(storage).includes(expKey)) return true;
  const cohort = readRetentionCohort(storage);
  if (cohort?.tombstoned && cohort.expKey === expKey) return true;
  return false;
}

function readDiagnosticsEnvelope(storage: StorageLike | null): StoredDiagnosticsEnvelope {
  const empty: StoredDiagnosticsEnvelope = { counters: {}, sentDiagKeys: [], pendingDiags: [] };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(RETENTION_DIAGNOSTICS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<StoredDiagnosticsEnvelope> &
      Record<string, Partial<RetentionDiagnosticsCounter>>;
    if (parsed && typeof parsed.counters === 'object' && parsed.counters !== null) {
      const pending = Array.isArray(parsed.pendingDiags)
        ? parsed.pendingDiags
            .filter((item): item is StoredPendingDiag => Boolean(item && typeof item.key === 'string' && item.payload))
            .map((item) => {
              const created =
                typeof item.createdAtMs === 'number' && Number.isFinite(item.createdAtMs)
                  ? item.createdAtMs
                  : 0;
              const deadline =
                typeof item.retryDeadlineMs === 'number' && Number.isFinite(item.retryDeadlineMs)
                  ? item.retryDeadlineMs
                  : created > 0
                    ? created + CLIENT_RETRY_WINDOW_MS
                    : Date.now() + CLIENT_RETRY_WINDOW_MS;
              return {
                key: item.key,
                dedupeKey:
                  typeof item.dedupeKey === 'string' && item.dedupeKey.length >= 12
                    ? item.dedupeKey
                    : generateRandomDedupeKey(),
                createdAtMs: created,
                retryDeadlineMs: deadline,
                ...(typeof item.inFlightUntilMs === 'number' && Number.isFinite(item.inFlightUntilMs)
                  ? { inFlightUntilMs: item.inFlightUntilMs }
                  : {}),
                ...(typeof item.leaseToken === 'string' && item.leaseToken.length > 0
                  ? { leaseToken: item.leaseToken }
                  : {}),
                payload: item.payload,
              };
            })
            .slice(-MAX_PENDING_DIAG_ITEMS)
        : [];
      return {
        counters: parsed.counters as Record<string, RetentionDiagnosticsCounter>,
        sentDiagKeys: Array.isArray(parsed.sentDiagKeys) ? parsed.sentDiagKeys.slice(-MAX_SENT_DIAG_KEYS) : [],
        pendingDiags: pending,
      };
    }
    return empty;
  } catch {
    return empty;
  }
}

function writeDiagnosticsEnvelope(env: StoredDiagnosticsEnvelope, storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.setItem(RETENTION_DIAGNOSTICS_STORAGE_KEY, JSON.stringify(env));
  } catch {
    // ignore quota errors for diagnostics
  }
}

export function readRetentionDiagnostics(
  expKey: string,
  storage: StorageLike | null,
): RetentionDiagnosticsCounter {
  const empty: RetentionDiagnosticsCounter = {
    enrollAttempted: 0,
    enrollConfirmed: 0,
    enrollExpiredUnknown: 0,
    revisitAttempted: 0,
    revisitConfirmed: 0,
    revisitExpiredUnknown: 0,
  };
  if (!storage || !expKey) return empty;
  const env = readDiagnosticsEnvelope(storage);
  const c = env.counters[expKey];
  if (!c) return empty;
  return {
    enrollAttempted: Number(c.enrollAttempted) || 0,
    enrollConfirmed: Number(c.enrollConfirmed) || 0,
    enrollExpiredUnknown: Number(c.enrollExpiredUnknown) || 0,
    revisitAttempted: Number(c.revisitAttempted) || 0,
    revisitConfirmed: Number(c.revisitConfirmed) || 0,
    revisitExpiredUnknown: Number(c.revisitExpiredUnknown) || 0,
  };
}

function clearPendingRetentionDiagnostics(storage: StorageLike | null): void {
  if (!storage) return;
  const env = readDiagnosticsEnvelope(storage);
  if (env.pendingDiags.length === 0) return;
  env.pendingDiags = [];
  writeDiagnosticsEnvelope(env, storage);
}

function recordRetentionDiagnostic(
  expKey: string,
  field: keyof RetentionDiagnosticsCounter | null,
  storage: StorageLike | null,
  diagPayload?: RetentionDiagPayload,
  diagKeySuffix?: string,
  nowMs: number = Date.now(),
): void {
  if (!storage || !expKey) return;
  const env = readDiagnosticsEnvelope(storage);
  if (field) {
    const cur = readRetentionDiagnostics(expKey, storage);
    cur[field] += 1;
    env.counters[expKey] = cur;
  }

  // 去重入队匿名 retention_diag，每条冻结独立短期 dedupeKey 与 5m 总截止（严格短于服务端 10m 去重窗，闭环 B02/B06）
  if (diagPayload) {
    const diagKey = `${diagPayload.experiment}|${diagPayload.cohort_day}|${diagPayload.event_type}|${diagPayload.outcome}${diagKeySuffix ? `|${diagKeySuffix}` : ''}`;
    const alreadyQueuedOrSent =
      env.sentDiagKeys.includes(diagKey) || env.pendingDiags.some((item) => item.key === diagKey);
    if (!alreadyQueuedOrSent) {
      env.pendingDiags = [
        ...env.pendingDiags,
        {
          key: diagKey,
          dedupeKey: generateRandomDedupeKey(),
          createdAtMs: nowMs,
          retryDeadlineMs: nowMs + CLIENT_RETRY_WINDOW_MS,
          payload: diagPayload,
        },
      ].slice(-MAX_PENDING_DIAG_ITEMS);
    }
  }
  writeDiagnosticsEnvelope(env, storage);
  if (diagPayload) wakeRetentionPendingScheduler();
}

function parseGuardrailSlotKey(slotKey: string): { kind?: GuardrailKind; win?: GuardrailWindow } {
  const idx = slotKey.lastIndexOf(':');
  if (idx <= 0) return {};
  const kind = slotKey.slice(0, idx) as GuardrailKind;
  const win = slotKey.slice(idx + 1) as GuardrailWindow;
  if (win !== '60m' && win !== '24h') return {};
  return { kind, win };
}

/** 统一所有 guardrail pending -> expired_unknown 的转移函数（闭环 B02/B06：任何超时路径必写唯一按指标/窗口隔离的失败诊断） */
function markGuardrailSlotExpired(
  cohort: RetentionCohortRecord,
  slotKey: string,
  retryDeadlineMs: number,
  storage: StorageLike | null,
  nowMs: number,
): void {
  if (!cohort.guardrails) cohort.guardrails = {};
  cohort.guardrails[slotKey] = { state: 'expired_unknown', retryDeadlineMs };
  const parsed = parseGuardrailSlotKey(slotKey);
  recordRetentionDiagnostic(
    cohort.expKey,
    null,
    storage,
    {
      experiment: cohort.expKey,
      arm: cohort.arm,
      cohort_day: cohort.cohortDay,
      event_type: 'guardrail',
      outcome: 'expired_unknown',
      ...(parsed.kind ? { guardrail_kind: parsed.kind } : {}),
      ...(parsed.win ? { guardrail_window: parsed.win } : {}),
    },
    slotKey,
    nowMs,
  );
}

/** 统一写后通知（普通入组确认与后台重试确认共用，闭环 R5 P0-4） */
function finalizeConfirmedEnrollNotification(): void {
  notifyCohortListeners();
}

/** 锁内逐项动态时钟核验并冲洗匿名 retention_diag（闭环 B02/B06/R5 P0-3：防批量挂起跨过 5m 截止双写、防并发双发） */
export async function flushRetentionDiagnostics(
  storage: StorageLike | null,
  diagSender: RetentionDiagSender,
  options?: {
    optedOut?: boolean;
    isCurrentlyOptedOut?: () => boolean;
    nowMs?: number;
    getNowMs?: () => number;
    lockRunner?: StrictLockRunner;
  },
): Promise<number> {
  const isOptedOutNow = (): boolean =>
    Boolean(
      options?.optedOut ||
        (options?.isCurrentlyOptedOut ? options.isCurrentlyOptedOut() : false) ||
        isStorageOptedOut(storage),
    );
  if (!storage || isOptedOutNow()) return 0;
  const genAtStart = lifecycleGeneration;
  const getNowMs =
    typeof options?.getNowMs === 'function'
      ? options.getNowMs
      : typeof options?.nowMs === 'number'
        ? () => options.nowMs as number
        : () => Date.now();
  const DIAG_CLAIM_LEASE_MS = 15_000;

  // 第一步：锁内清理已超 5m 总截止项并收集本轮候选 key（绝不把整个批次冻结在进入时刻！）
  const listStep = await runWithStrictRetentionLock(() => {
    const now = getNowMs();
    if (lifecycleGeneration !== genAtStart || isOptedOutNow()) {
      return [] as string[];
    }
    const env = readDiagnosticsEnvelope(storage);
    const candidateKeys: string[] = [];
    const kept: StoredPendingDiag[] = [];
    let mutated = false;
    for (const item of env.pendingDiags) {
      if (env.sentDiagKeys.includes(item.key)) {
        mutated = true;
        continue;
      }
      if (now > item.retryDeadlineMs) {
        if (!env.sentDiagKeys.includes(item.key)) {
          env.sentDiagKeys = [...env.sentDiagKeys, item.key].slice(-MAX_SENT_DIAG_KEYS);
        }
        mutated = true;
        continue;
      }
      kept.push(item);
      if (!item.inFlightUntilMs || item.inFlightUntilMs <= now) {
        candidateKeys.push(item.key);
      }
    }
    if (mutated) {
      env.pendingDiags = kept;
      writeDiagnosticsEnvelope(env, storage);
    }
    return candidateKeys;
  }, options?.lockRunner);

  if (!listStep.acquired || listStep.value.length === 0) return 0;

  let sentCount = 0;
  for (const key of listStep.value) {
    if (lifecycleGeneration !== genAtStart || isOptedOutNow()) break;

    // 第二步：逐项发送前重新拿锁、读取当前实时时钟、核验代次/退出/租期/5m 截止，再原子加租期
    const claimItemStep = await runWithStrictRetentionLock(() => {
      const preNow = getNowMs();
      if (lifecycleGeneration !== genAtStart || isOptedOutNow()) return null;
      const env = readDiagnosticsEnvelope(storage);
      if (env.sentDiagKeys.includes(key)) {
        const filtered = env.pendingDiags.filter((x) => x.key !== key);
        if (filtered.length !== env.pendingDiags.length) {
          env.pendingDiags = filtered;
          writeDiagnosticsEnvelope(env, storage);
        }
        return null;
      }
      const target = env.pendingDiags.find((x) => x.key === key);
      if (!target) return null;
      if (preNow > target.retryDeadlineMs) {
        if (!env.sentDiagKeys.includes(target.key)) {
          env.sentDiagKeys = [...env.sentDiagKeys, target.key].slice(-MAX_SENT_DIAG_KEYS);
        }
        env.pendingDiags = env.pendingDiags.filter((x) => x.key !== target.key);
        writeDiagnosticsEnvelope(env, storage);
        return null;
      }
      if (target.inFlightUntilMs && target.inFlightUntilMs > preNow) {
        return null;
      }
      const leaseToken = generateRandomDedupeKey();
      const claimed: StoredPendingDiag = {
        ...target,
        inFlightUntilMs: preNow + DIAG_CLAIM_LEASE_MS,
        leaseToken,
      };
      env.pendingDiags = env.pendingDiags.map((x) => (x.key === key ? claimed : x));
      writeDiagnosticsEnvelope(env, storage);
      const readback = readDiagnosticsEnvelope(storage).pendingDiags.find((x) => x.key === key);
      if (!readback || readback.leaseToken !== leaseToken) return null;
      return claimed;
    }, options?.lockRunner);

    if (!claimItemStep.acquired || !claimItemStep.value) continue;
    const item = claimItemStep.value;

    let ok = false;
    try {
      ok = Boolean(await diagSender(item.payload, item.dedupeKey));
    } catch {
      ok = false;
    }

    // 第三步：锁内用最新时钟重读队列，按 key + dedupeKey + leaseToken 提交确认/淘汰/释放租期
    await runWithStrictRetentionLock(() => {
      const commitNow = getNowMs();
      if (lifecycleGeneration !== genAtStart) return;
      const latestEnv = readDiagnosticsEnvelope(storage);
      const current = latestEnv.pendingDiags.find(
        (x) => x.key === item.key && x.dedupeKey === item.dedupeKey && x.leaseToken === item.leaseToken,
      );
      if (!current) return;
      if (ok || commitNow > current.retryDeadlineMs) {
        if (!latestEnv.sentDiagKeys.includes(current.key)) {
          latestEnv.sentDiagKeys = [...latestEnv.sentDiagKeys, current.key].slice(-MAX_SENT_DIAG_KEYS);
        }
        latestEnv.pendingDiags = latestEnv.pendingDiags.filter((x) => x.key !== current.key);
        writeDiagnosticsEnvelope(latestEnv, storage);
        if (ok) sentCount += 1;
      } else {
        latestEnv.pendingDiags = latestEnv.pendingDiags.map((x) =>
          x.key === current.key && x.dedupeKey === current.dedupeKey && x.leaseToken === current.leaseToken
            ? {
                key: x.key,
                dedupeKey: x.dedupeKey,
                createdAtMs: x.createdAtMs,
                retryDeadlineMs: x.retryDeadlineMs,
                payload: x.payload,
              }
            : x,
        );
        writeDiagnosticsEnvelope(latestEnv, storage);
      }
    }, options?.lockRunner);
  }

  return sentCount;
}

export function readRetentionCohort(storage: StorageLike | null): RetentionCohortRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RETENTION_COHORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RetentionCohortRecord>;
    if (
      !parsed ||
      typeof parsed.expKey !== 'string' ||
      (parsed.arm !== 'control' && parsed.arm !== 'variant') ||
      typeof parsed.cohortDay !== 'string' ||
      !isValidCalendarDay(parsed.cohortDay) ||
      typeof parsed.enrolledAtMs !== 'number' ||
      !Number.isFinite(parsed.enrolledAtMs) ||
      !parsed.enroll ||
      !['pending', 'confirmed', 'expired_unknown'].includes(String(parsed.enroll.state)) ||
      !parsed.revisit ||
      !['none', 'pending', 'confirmed', 'expired_unknown'].includes(String(parsed.revisit.state))
    ) {
      return null;
    }
    const browserGroup: BrowserGroup =
      parsed.browserGroup === 'safari_ios' ||
      parsed.browserGroup === 'safari_mac' ||
      parsed.browserGroup === 'chromium' ||
      parsed.browserGroup === 'other'
        ? parsed.browserGroup
        : 'other';
    const cohortHour =
      typeof parsed.cohortHour === 'string' && /^(?:[01]\d|2[0-3])$/.test(parsed.cohortHour)
        ? parsed.cohortHour
        : toShanghaiHour(parsed.enrolledAtMs);
    return {
      expKey: parsed.expKey,
      arm: parsed.arm,
      cohortDay: parsed.cohortDay,
      cohortHour,
      browserGroup,
      enrolledAtMs: parsed.enrolledAtMs,
      ...(parsed.tombstoned === true ? { tombstoned: true } : {}),
      ...(parsed.autoBaselineConsumed === true ? { autoBaselineConsumed: true } : {}),
      ...(parsed.firstPostEnrollSelfRound === 'pending' ||
      parsed.firstPostEnrollSelfRound === 'succeeded' ||
      parsed.firstPostEnrollSelfRound === 'failed'
        ? { firstPostEnrollSelfRound: parsed.firstPostEnrollSelfRound }
        : {}),
      ...(typeof parsed.firstPostEnrollRoundId === 'string' && parsed.firstPostEnrollRoundId.length > 0
        ? { firstPostEnrollRoundId: parsed.firstPostEnrollRoundId }
        : {}),
      ...(typeof parsed.firstPostEnrollStartedAtMs === 'number' &&
      Number.isFinite(parsed.firstPostEnrollStartedAtMs)
        ? { firstPostEnrollStartedAtMs: parsed.firstPostEnrollStartedAtMs }
        : {}),
      ...(Array.isArray(parsed.postEnrollPromoViewKeys)
        ? {
            postEnrollPromoViewKeys: parsed.postEnrollPromoViewKeys
              .filter((k): k is string => typeof k === 'string' && k.length > 0)
              .slice(-MAX_TRACKED_PROMO_VIEW_KEYS),
          }
        : {}),
      enroll: {
        state: parsed.enroll.state,
        ...(typeof parsed.enroll.dedupeKey === 'string' ? { dedupeKey: parsed.enroll.dedupeKey } : {}),
        retryDeadlineMs: Number(parsed.enroll.retryDeadlineMs) || 0,
        ...(typeof parsed.enroll.originSnapshotId === 'string' && parsed.enroll.originSnapshotId.length > 0
          ? { originSnapshotId: parsed.enroll.originSnapshotId }
          : {}),
      },
      revisit: {
        state: parsed.revisit.state,
        ...(typeof parsed.revisit.dedupeKey === 'string' ? { dedupeKey: parsed.revisit.dedupeKey } : {}),
        ...(typeof parsed.revisit.retryDeadlineMs === 'number'
          ? { retryDeadlineMs: parsed.revisit.retryDeadlineMs }
          : {}),
        ...(parsed.revisit.frozenPayload ? { frozenPayload: parsed.revisit.frozenPayload } : {}),
      },
      ...(parsed.guardrails && typeof parsed.guardrails === 'object'
        ? { guardrails: parsed.guardrails }
        : {}),
    };
  } catch {
    return null;
  }
}

function writeRetentionCohortAndVerify(
  record: RetentionCohortRecord,
  storage: StorageLike | null,
): boolean {
  if (!storage) return false;
  try {
    const serialized = JSON.stringify(record);
    storage.setItem(RETENTION_COHORT_STORAGE_KEY, serialized);
    const verify = readRetentionCohort(storage);
    return (
      verify !== null &&
      verify.expKey === record.expKey &&
      verify.cohortDay === record.cohortDay &&
      verify.enroll.state === record.enroll.state &&
      verify.revisit.state === record.revisit.state &&
      Boolean(verify.tombstoned) === Boolean(record.tombstoned)
    );
  } catch {
    return false;
  }
}

export type StrictLockRunner = <T>(
  name: string,
  fn: () => Promise<T> | T,
) => Promise<{ acquired: true; value: T } | { acquired: false }>;

export async function runWithStrictRetentionLock<T>(
  fn: () => Promise<T> | T,
  customLock?: StrictLockRunner,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  if (customLock) {
    return customLock(RETENTION_LOCK_NAME, fn);
  }
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    try {
      const value = await navigator.locks.request(RETENTION_LOCK_NAME, async () => fn());
      return { acquired: true, value };
    } catch {
      return { acquired: false };
    }
  }
  return { acquired: false };
}

/** 内部：安全清理队列、取消未发历史诊断并写入防重入标记或原地最小墓碑；严格区分退出统计（保留用户快照）与清空历史（闭环 P1-1/P1-2） */
function teardownCohortWithAntiReentry(
  storage: StorageLike | null,
  options: { deleteAutoBaseline: boolean },
): boolean {
  // 先递增代次阻止在途回调与定时器，暂不通知 UI，等存储落盘后再刷新 UI
  bumpRetentionLifecycleGeneration({ notify: false });
  stopRetentionPendingScheduler();
  if (!storage) {
    notifyCohortListeners();
    return false;
  }

  // 取消未发的历史队列诊断，防止恢复统计后补送旧队列诊断（闭环 B02/B06）
  clearPendingRetentionDiagnostics(storage);

  const existing = readRetentionCohort(storage);
  let antiReentryPersisted = true;

  if (existing?.expKey) {
    sessionBlockedExpKeys.add(existing.expKey);
    // 仅 clearHistory 允许删除用户本地自动留档；?aoff=1 退出统计必须保留用户可控的本机对照快照（设计第 245 行）
    if (options.deleteAutoBaseline) {
      try {
        clearAutoBaseline({ disableFuture: false, storage });
      } catch {
        // ignore
      }
    }

    const blockedOk = addBlockedExpKey(existing.expKey, storage);
    if (blockedOk) {
      try {
        storage.removeItem(RETENTION_COHORT_STORAGE_KEY);
      } catch {
        // ignore
      }
    } else {
      // 防重入独立键写入失败时：严禁删除原队列！原地以最小墓碑替换，确保 ?aoff=0 重开后绝不重复入组
      const tombstone: RetentionCohortRecord = {
        expKey: existing.expKey,
        arm: existing.arm,
        cohortDay: existing.cohortDay,
        cohortHour: existing.cohortHour,
        browserGroup: 'other',
        enrolledAtMs: existing.enrolledAtMs,
        tombstoned: true,
        autoBaselineConsumed: true,
        enroll: { state: 'expired_unknown', retryDeadlineMs: 0 },
        revisit: { state: 'none' },
      };
      antiReentryPersisted = writeRetentionCohortAndVerify(tombstone, storage);
    }
  } else {
    try {
      storage.removeItem(RETENTION_COHORT_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  notifyCohortListeners();
  return antiReentryPersisted;
}

/** 5 态清理转移 1：清除并停用自动留档（先验存储写成功，失败返回 false 绝不假报成功） */
export function handleClearOrDisableAutoBaseline(storage: StorageLike | null): boolean {
  const ok = clearAutoBaseline({ disableFuture: true, storage });
  if (ok) notifyCohortListeners();
  return ok;
}

/** 统一清除停用 + auto_disable 护栏上报（HomeTasks 与 CompareTool 共用，闭环 B08） */
export async function disableAutoBaselineWithTracking(params: {
  spec: HomeBaselineSpec | null | undefined;
  getLatestSpec?: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut?: () => boolean;
  optedOut: boolean;
  storage: StorageLike | null;
  sender: ConfirmedEventSender;
  nowMs?: number;
  lockRunner?: StrictLockRunner;
}): Promise<{ cleared: boolean; reported: boolean }> {
  const cleared = handleClearOrDisableAutoBaseline(params.storage);
  if (!cleared) return { cleared: false, reported: false };
  const windows = await recordL1GuardrailEvent({
    spec: params.spec,
    getLatestSpec: params.getLatestSpec,
    isCurrentlyOptedOut: params.isCurrentlyOptedOut,
    kind: 'auto_disable',
    nowMs: params.nowMs,
    optedOut: params.optedOut,
    storage: params.storage,
    sender: params.sender,
    lockRunner: params.lockRunner,
  });
  return { cleared: true, reported: windows.length > 0 };
}

/** 5 态清理转移 2：clearHistory() 联动清理（允许删工具快照 + 防重入键或原地墓碑写盘 -> 通知 UI） */
export function handleClearHistoryForRetention(storage: StorageLike | null): boolean {
  return teardownCohortWithAntiReentry(storage, { deleteAutoBaseline: true });
}

/** 5 态清理转移 3：?aoff=1 退出统计联动（保留用户可控本机对照快照、清匿名待办与诊断、防重入写盘 -> 通知 UI） */
export function handleOptOutForRetention(storage: StorageLike | null): boolean {
  return teardownCohortWithAntiReentry(storage, { deleteAutoBaseline: false });
}

/** 5 态清理转移 4：B 组转手动固定（删自动快照永不复活，并标记 autoBaselineConsumed 防取消固定后回填） */
export function handleConvertAutoToManualBaseline(
  entry: HistoryEntry,
  storage: StorageLike | null,
): boolean {
  const ok = setBaseline(entry, storage);
  if (!ok) return false;
  const cohort = readRetentionCohort(storage);
  if (cohort && !cohort.autoBaselineConsumed) {
    cohort.autoBaselineConsumed = true;
    writeRetentionCohortAndVerify(cohort, storage);
  }
  notifyCohortListeners();
  return true;
}

/** 5 态清理转移 5：批次回滚 / 配置失败撤销待办（同时处理 pending enroll / revisit / guardrail，完成后通知 UI） */
export function handleRollbackRetentionBatch(expKey: string, storage: StorageLike | null): void {
  bumpRetentionLifecycleGeneration({ notify: false });
  stopRetentionPendingScheduler();
  if (!storage) {
    notifyCohortListeners();
    return;
  }
  const existing = readRetentionCohort(storage);
  if (existing && (!expKey || existing.expKey === expKey)) {
    let changed = false;
    if (existing.enroll.state === 'pending') {
      existing.enroll.state = 'expired_unknown';
      delete existing.enroll.dedupeKey;
      changed = true;
    }
    if (existing.revisit.state === 'pending') {
      existing.revisit.state = 'expired_unknown';
      delete existing.revisit.dedupeKey;
      changed = true;
    }
    if (existing.guardrails) {
      for (const [k, slot] of Object.entries(existing.guardrails)) {
        if (slot.state === 'pending') {
          existing.guardrails[k] = { state: 'expired_unknown', retryDeadlineMs: slot.retryDeadlineMs };
          changed = true;
        }
      }
    }
    if (changed) {
      writeRetentionCohortAndVerify(existing, storage);
    }
  }
  notifyCohortListeners();
}

export function getAllowedAutoBaselineExpKeys(
  spec: HomeBaselineSpec | null | undefined,
  storage: StorageLike | null,
): string[] {
  if (!spec || spec.mode !== 'ab') return [];
  if (spec.phase !== 'recruiting' && spec.phase !== 'followup_only') return [];
  if (!spec.variant.autoSaveBaseline) return [];
  const activeExpKey = formatHomeBaselineExpKey(spec);
  if (!activeExpKey) return [];
  if (isExpKeyBlocked(activeExpKey, storage)) return [];
  const cohort = readRetentionCohort(storage);
  if (!cohort || cohort.tombstoned) return [];
  if (cohort.expKey !== activeExpKey) return [];
  if (cohort.arm !== 'variant') return [];
  if (cohort.enroll.state !== 'confirmed') return [];
  return [activeExpKey];
}

export interface EnrollL1Result {
  status:
    | 'confirmed'
    | 'already_confirmed'
    | 'pending'
    | 'expired_unknown'
    | 'ineligible'
    | 'blocked_reentry'
    | 'lock_unavailable'
    | 'not_recruiting';
  arm: 'control' | 'variant' | null;
  expKey: string | null;
  autoSaved: boolean;
}

function isRecruitDay(spec: HomeBaselineSpec, day: string): boolean {
  return (!spec.recruitStartDay || day >= spec.recruitStartDay) &&
    (!spec.recruitEndDay || day <= spec.recruitEndDay);
}

/**
 * L1 一次性入组占位、分母确认与 B 组受控自动留档（彻底闭环 B04 / B06 / P1-1）：
 * - 强制 trafficPercent > 0 且处于 recruiting 与招募自然日内；
 * - 默认实时推进时钟（锁等待与发送耗时均实时计入 5m 截止判断）；
 * - 绑定首轮锚点 originSnapshotId：后续轮次重试确认只保留 ITT 绝不补存下一轮快照；
 * - 终态不可逆：提交时锁内复核最新 spec、实时退出、代次、pending、dedupeKey、当前时刻 <= retryDeadlineMs 与写盘回读。
 */
export async function enrollL1Cohort(params: {
  spec: HomeBaselineSpec;
  getLatestSpec?: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut?: () => boolean;
  eligibility: L1EligibilityInput;
  snapshotEntry: HistoryEntry | null;
  sender: ConfirmedEventSender;
  diagSender?: RetentionDiagSender;
  nowMs?: number;
  getCommitNowMs?: () => number;
  userAgent?: string;
  randomFn?: () => number;
  lockRunner?: StrictLockRunner;
}): Promise<EnrollL1Result> {
  const { spec, eligibility, snapshotEntry, sender } = params;
  const storage = eligibility.storage;
  const { getLockNowMs, getCommitNowMs } = createPhaseClocks(params.nowMs, params.getCommitNowMs);
  const startNowMs = getLockNowMs();
  const expKey = formatHomeBaselineExpKey(spec);

  if (!expKey || spec.phase !== 'recruiting' || !Number.isFinite(spec.trafficPercent) || spec.trafficPercent <= 0) {
    return { status: 'not_recruiting', arm: null, expKey, autoSaved: false };
  }
  if (!isL1EnrollmentEligible(eligibility)) {
    return { status: 'ineligible', arm: null, expKey, autoSaved: false };
  }
  if (!isRecruitDay(spec, toShanghaiDay(startNowMs))) {
    return { status: 'not_recruiting', arm: null, expKey, autoSaved: false };
  }

  const genAtStart = lifecycleGeneration;

  const lockStep = await runWithStrictRetentionLock(() => {
    const lockNowMs = getLockNowMs();
    const liveSpec = params.getLatestSpec ? params.getLatestSpec() : spec;
    const liveOptOut =
      (params.isCurrentlyOptedOut ? params.isCurrentlyOptedOut() : eligibility.optedOut) ||
      isStorageOptedOut(storage);
    if (
      lifecycleGeneration !== genAtStart ||
      liveOptOut ||
      !liveSpec ||
      formatHomeBaselineExpKey(liveSpec) !== expKey ||
      liveSpec.phase !== 'recruiting' ||
      liveSpec.trafficPercent <= 0
    ) {
      return { action: 'abort' as const };
    }
    if (isExpKeyBlocked(expKey, storage)) {
      return { action: 'blocked' as const };
    }
    const existing = readRetentionCohort(storage);
    if (existing && existing.expKey === expKey) {
      if (existing.tombstoned) {
        return { action: 'blocked' as const };
      }
      if (existing.enroll.state === 'confirmed') {
        return { action: 'already_confirmed' as const, record: existing };
      }
      if (existing.enroll.state === 'expired_unknown') {
        return { action: 'expired_unknown' as const, record: existing };
      }
      if (lockNowMs > existing.enroll.retryDeadlineMs || !existing.enroll.dedupeKey) {
        existing.enroll.state = 'expired_unknown';
        delete existing.enroll.dedupeKey;
        writeRetentionCohortAndVerify(existing, storage);
        recordRetentionDiagnostic(
          expKey,
          'enrollExpiredUnknown',
          storage,
          {
            experiment: existing.expKey,
            arm: existing.arm,
            cohort_day: existing.cohortDay,
            event_type: 'enroll',
            outcome: 'expired_unknown',
          },
          undefined,
          lockNowMs,
        );
        return { action: 'expired_unknown' as const, record: existing };
      }
      return { action: 'send_pending' as const, record: existing };
    }

    if (readBaselineStatus(storage).status !== 'absent') {
      return { action: 'ineligible' as const };
    }
    // 等待跨标签锁可能跨过上海午夜。仅在创建新队列前重查，已有待确认记录沿用原入组日。
    const cohortDay = toShanghaiDay(lockNowMs);
    if (!isRecruitDay(liveSpec, cohortDay)) return { action: 'not_recruiting' as const };
    const rand = (params.randomFn ?? Math.random)();
    const arm: 'control' | 'variant' = rand < 1 - liveSpec.variantRatio ? 'control' : 'variant';
    const cohortHour = toShanghaiHour(lockNowMs);
    const record: RetentionCohortRecord = {
      expKey,
      arm,
      cohortDay,
      cohortHour,
      browserGroup: detectBrowserGroup(params.userAgent),
      enrolledAtMs: lockNowMs,
      firstPostEnrollSelfRound: 'pending',
      enroll: {
        state: 'pending',
        dedupeKey: generateRandomDedupeKey(),
        retryDeadlineMs: lockNowMs + CLIENT_RETRY_WINDOW_MS,
        ...(snapshotEntry?.id ? { originSnapshotId: snapshotEntry.id } : {}),
      },
      revisit: { state: 'none' },
    };
    if (!writeRetentionCohortAndVerify(record, storage)) {
      return { action: 'ineligible' as const };
    }
    recordRetentionDiagnostic(
      expKey,
      'enrollAttempted',
      storage,
      {
        experiment: record.expKey,
        arm: record.arm,
        cohort_day: record.cohortDay,
        event_type: 'enroll',
        outcome: 'attempted',
      },
      undefined,
      lockNowMs,
    );
    return { action: 'send_pending' as const, record };
  }, params.lockRunner);

  if (!lockStep.acquired) {
    return { status: 'lock_unavailable', arm: null, expKey, autoSaved: false };
  }

  const decision = lockStep.value;
  if (decision.action === 'not_recruiting') {
    return { status: 'not_recruiting', arm: null, expKey, autoSaved: false };
  }
  if (decision.action === 'abort' || decision.action === 'ineligible') {
    return { status: 'ineligible', arm: null, expKey, autoSaved: false };
  }
  if (decision.action === 'blocked') {
    return { status: 'blocked_reentry', arm: null, expKey, autoSaved: false };
  }
  if (decision.action === 'expired_unknown') {
    if (params.diagSender) {
      void flushRetentionDiagnostics(storage, params.diagSender, {
        nowMs: getCommitNowMs(),
        lockRunner: params.lockRunner,
      });
    }
    return { status: 'expired_unknown', arm: decision.record.arm, expKey, autoSaved: false };
  }
  if (decision.action === 'already_confirmed') {
    return { status: 'already_confirmed', arm: decision.record.arm, expKey, autoSaved: false };
  }

  const rec = decision.record;
  const sentDedupeKey = rec.enroll.dedupeKey!;
  const payload = {
    experiment: rec.expKey,
    arm: rec.arm,
    cohort_day: rec.cohortDay,
    cohort_hour: rec.cohortHour,
    browser_group: rec.browserGroup,
  };

  let confirmed = false;
  try {
    const res = await sender('retention_enroll', payload, sentDedupeKey);
    confirmed = Boolean(res?.confirmed);
  } catch {
    confirmed = false;
  }

  const commitStep = await runWithStrictRetentionLock(() => {
    const commitNowMs = getCommitNowMs();
    const liveSpec = params.getLatestSpec ? params.getLatestSpec() : spec;
    const liveOptOut =
      (params.isCurrentlyOptedOut ? params.isCurrentlyOptedOut() : eligibility.optedOut) ||
      isStorageOptedOut(storage);
    if (
      lifecycleGeneration !== genAtStart ||
      liveOptOut ||
      isExpKeyBlocked(expKey, storage) ||
      !liveSpec ||
      formatHomeBaselineExpKey(liveSpec) !== expKey ||
      liveSpec.mode === 'off'
    ) {
      return { finalState: 'aborted' as const, autoSaved: false };
    }
    const latest = readRetentionCohort(storage);
    if (!latest || latest.expKey !== expKey || latest.tombstoned) {
      return { finalState: 'aborted' as const, autoSaved: false };
    }
    // 闭环 B06：终态不可逆！若另一标签已置 expired_unknown 或 dedupeKey 不匹配，严禁迟到回执复活
    if (latest.enroll.state === 'expired_unknown') {
      return { finalState: 'expired_unknown' as const, autoSaved: false };
    }
    if (latest.enroll.state === 'confirmed') {
      return { finalState: 'already_confirmed' as const, autoSaved: false };
    }
    if (latest.enroll.dedupeKey !== sentDedupeKey) {
      return { finalState: 'aborted' as const, autoSaved: false };
    }
    if (commitNowMs > latest.enroll.retryDeadlineMs) {
      latest.enroll.state = 'expired_unknown';
      delete latest.enroll.dedupeKey;
      writeRetentionCohortAndVerify(latest, storage);
      recordRetentionDiagnostic(
        expKey,
        'enrollExpiredUnknown',
        storage,
        {
          experiment: latest.expKey,
          arm: latest.arm,
          cohort_day: latest.cohortDay,
          event_type: 'enroll',
          outcome: 'expired_unknown',
        },
        undefined,
        commitNowMs,
      );
      return { finalState: 'expired_unknown' as const, autoSaved: false };
    }
    if (!confirmed) {
      wakeRetentionPendingScheduler();
      return { finalState: 'pending' as const, autoSaved: false };
    }

    // 闭环 B06：仅当首轮原锚点匹配 originSnapshotId 时才保存自动快照；跨轮重试保留 ITT 绝不写入第二轮快照
    const isOriginSnapshotMatch =
      snapshotEntry !== null &&
      typeof latest.enroll.originSnapshotId === 'string' &&
      snapshotEntry.id === latest.enroll.originSnapshotId;

    latest.enroll.state = 'confirmed';
    delete latest.enroll.dedupeKey;
    const shouldAutoSave =
      liveSpec.mode === 'ab' &&
      latest.arm === 'variant' &&
      liveSpec.variant.autoSaveBaseline &&
      !latest.autoBaselineConsumed &&
      isOriginSnapshotMatch;
    // 一旦确认，无论是否跨轮，都封存首轮锚点消费态，绝不让后续扫描篡改首轮锚点
    latest.autoBaselineConsumed = true;

    if (!writeRetentionCohortAndVerify(latest, storage)) {
      return { finalState: 'pending' as const, autoSaved: false };
    }
    recordRetentionDiagnostic(expKey, 'enrollConfirmed', storage);

    const autoSaved = shouldAutoSave
      ? setAutoBaseline(
          snapshotEntry!,
          { expKey, savedDay: latest.cohortDay, savedAtMs: commitNowMs, overwrite: false },
          storage,
        )
      : false;
    return { finalState: 'confirmed' as const, autoSaved };
  }, params.lockRunner);

  // 闭环 P1-1 / R5 P0-4：锁释放后再触发统一写后通知，彻底杜绝 Web Locks 重入死锁
  if (commitStep.acquired && commitStep.value.finalState === 'confirmed') {
    finalizeConfirmedEnrollNotification();
  }

  if (params.diagSender) {
    void flushRetentionDiagnostics(storage, params.diagSender, {
      getNowMs: getCommitNowMs,
      isCurrentlyOptedOut: params.isCurrentlyOptedOut,
      lockRunner: params.lockRunner,
    });
  }

  if (!commitStep.acquired || commitStep.value.finalState === 'aborted') {
    return { status: 'ineligible', arm: null, expKey, autoSaved: false };
  }
  return {
    status: commitStep.value.finalState,
    arm: rec.arm,
    expKey,
    autoSaved: commitStep.value.autoSaved,
  };
}

export interface RevisitCheckResult {
  status:
    | 'confirmed'
    | 'already_confirmed'
    | 'pending'
    | 'expired_unknown'
    | 'not_eligible'
    | 'lock_unavailable';
  dayBucket?: DayBucket;
  completeDayDelta?: CompleteDayDelta;
}

/**
 * 跨日全新实时自检回访分子上报（闭环 B06 + B07 + P1-4）：
 * - 隐藏/预渲染页签（isPrerendered=true）拒绝新冻结回访分子；
 * - 冻结开始日桶 day_bucket + 粗粒度完成日证明 complete_day_delta ∈ ['1'..'7']；
 * - reconciling 阶段允许补完在 D1-D7 窗内已冻结且未超 5m 的 pending 分子，绝不新冻结窗外事件；
 * - 终态不可逆、默认实时推进时钟、锁内全量复核。
 */
export async function checkAndReportL1Revisit(params: {
  spec: HomeBaselineSpec;
  getLatestSpec?: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut?: () => boolean;
  surface: RevisitSurface;
  scanStartMs: number;
  scanCompleteMs: number;
  restoredFromCache: boolean;
  isPrerendered?: boolean;
  phase: string;
  error: string | null | undefined;
  degraded: boolean;
  optedOut: boolean;
  storage: StorageLike | null;
  sender: ConfirmedEventSender;
  diagSender?: RetentionDiagSender;
  nowMs?: number;
  getCommitNowMs?: () => number;
  lockRunner?: StrictLockRunner;
}): Promise<RevisitCheckResult> {
  const { spec, surface, scanStartMs, scanCompleteMs, storage, sender } = params;
  const { getLockNowMs, getCommitNowMs } = createPhaseClocks(
    params.nowMs ?? scanCompleteMs,
    params.getCommitNowMs,
  );
  const expKey = formatHomeBaselineExpKey(spec);

  if (!expKey || (spec.phase !== 'recruiting' && spec.phase !== 'followup_only' && spec.phase !== 'reconciling')) {
    return { status: 'not_eligible' };
  }
  if (
    params.restoredFromCache ||
    params.isPrerendered ||
    params.phase !== 'complete' ||
    params.error ||
    params.degraded ||
    params.optedOut
  ) {
    return { status: 'not_eligible' };
  }

  const genAtStart = lifecycleGeneration;

  const lockStep = await runWithStrictRetentionLock(() => {
    const lockNowMs = getLockNowMs();
    const liveSpec = params.getLatestSpec ? params.getLatestSpec() : spec;
    const liveOptOut =
      (params.isCurrentlyOptedOut ? params.isCurrentlyOptedOut() : params.optedOut) ||
      isStorageOptedOut(storage);
    if (
      lifecycleGeneration !== genAtStart ||
      liveOptOut ||
      isExpKeyBlocked(expKey, storage) ||
      !liveSpec ||
      formatHomeBaselineExpKey(liveSpec) !== expKey
    ) {
      return { action: 'not_eligible' as const };
    }
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.expKey !== expKey || cohort.tombstoned) {
      return { action: 'not_eligible' as const };
    }
    if (cohort.enroll.state !== 'confirmed') {
      return { action: 'not_eligible' as const };
    }
    if (cohort.revisit.state === 'confirmed') {
      return { action: 'already_confirmed' as const };
    }
    if (cohort.revisit.state === 'expired_unknown') {
      return { action: 'expired_unknown' as const };
    }

    if (cohort.revisit.state === 'pending') {
      if (
        !cohort.revisit.dedupeKey ||
        !cohort.revisit.frozenPayload ||
        lockNowMs > (cohort.revisit.retryDeadlineMs ?? 0)
      ) {
        cohort.revisit.state = 'expired_unknown';
        delete cohort.revisit.dedupeKey;
        writeRetentionCohortAndVerify(cohort, storage);
        recordRetentionDiagnostic(
          expKey,
          'revisitExpiredUnknown',
          storage,
          {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            event_type: 'revisit',
            outcome: 'expired_unknown',
          },
          undefined,
          lockNowMs,
        );
        return { action: 'expired_unknown' as const };
      }
      return {
        action: 'send' as const,
        dedupeKey: cohort.revisit.dedupeKey,
        payload: cohort.revisit.frozenPayload,
      };
    }

    // reconciling 仅允许补完已冻结 pending，严禁新冻结事件
    if (liveSpec.phase === 'reconciling') {
      return { action: 'not_eligible' as const };
    }

    if (scanStartMs - cohort.enrolledAtMs < MIN_REVISIT_GAP_MS) {
      return { action: 'not_eligible' as const };
    }
    const startDay = toShanghaiDay(scanStartMs);
    const startDelta = shanghaiDayDiff(cohort.cohortDay, startDay);
    const dayBucket = toDayBucket(startDelta);
    if (!dayBucket) {
      return { action: 'not_eligible' as const };
    }
    const cohortD8MidnightMs = shanghaiMidnightMs(addShanghaiDays(cohort.cohortDay, 8));
    if (!Number.isFinite(cohortD8MidnightMs) || scanCompleteMs >= cohortD8MidnightMs) {
      return { action: 'not_eligible' as const };
    }
    const completeDay = toShanghaiDay(scanCompleteMs);
    const completeDayDelta = toCompleteDayDelta(shanghaiDayDiff(cohort.cohortDay, completeDay));
    if (!completeDayDelta) {
      return { action: 'not_eligible' as const };
    }

    const dedupeKey = generateRandomDedupeKey();
    const frozenPayload = {
      experiment: cohort.expKey,
      arm: cohort.arm,
      cohort_day: cohort.cohortDay,
      day_bucket: dayBucket,
      complete_day_delta: completeDayDelta,
      revisit_surface: surface,
      browser_group: cohort.browserGroup,
    };
    cohort.revisit = {
      state: 'pending',
      dedupeKey,
      retryDeadlineMs: lockNowMs + CLIENT_RETRY_WINDOW_MS,
      frozenPayload,
    };
    if (!writeRetentionCohortAndVerify(cohort, storage)) {
      return { action: 'not_eligible' as const };
    }
    recordRetentionDiagnostic(
      expKey,
      'revisitAttempted',
      storage,
      {
        experiment: cohort.expKey,
        arm: cohort.arm,
        cohort_day: cohort.cohortDay,
        event_type: 'revisit',
        outcome: 'attempted',
      },
      undefined,
      lockNowMs,
    );
    return { action: 'send' as const, dedupeKey, payload: frozenPayload };
  }, params.lockRunner);

  if (!lockStep.acquired) {
    return { status: 'lock_unavailable' };
  }
  const decision = lockStep.value;
  if (decision.action !== 'send') {
    if (decision.action === 'expired_unknown' && params.diagSender) {
      void flushRetentionDiagnostics(storage, params.diagSender, {
        nowMs: getCommitNowMs(),
        lockRunner: params.lockRunner,
      });
    }
    return { status: decision.action };
  }

  let confirmed = false;
  try {
    const res = await sender('retention_revisit', decision.payload, decision.dedupeKey);
    confirmed = Boolean(res?.confirmed);
  } catch {
    confirmed = false;
  }

  const commitStep = await runWithStrictRetentionLock(() => {
    const commitNowMs = getCommitNowMs();
    const liveSpec = params.getLatestSpec ? params.getLatestSpec() : spec;
    const liveOptOut =
      (params.isCurrentlyOptedOut ? params.isCurrentlyOptedOut() : params.optedOut) ||
      isStorageOptedOut(storage);
    if (
      lifecycleGeneration !== genAtStart ||
      liveOptOut ||
      isExpKeyBlocked(expKey, storage) ||
      !liveSpec ||
      formatHomeBaselineExpKey(liveSpec) !== expKey ||
      liveSpec.mode === 'off'
    ) {
      return 'not_eligible' as const;
    }
    const latest = readRetentionCohort(storage);
    if (!latest || latest.expKey !== expKey || latest.tombstoned) return 'not_eligible' as const;
    if (latest.revisit.state === 'expired_unknown') return 'expired_unknown' as const;
    if (latest.revisit.state === 'confirmed') return 'already_confirmed' as const;
    if (latest.revisit.dedupeKey !== decision.dedupeKey) return 'not_eligible' as const;
    if (commitNowMs > (latest.revisit.retryDeadlineMs ?? 0)) {
      latest.revisit.state = 'expired_unknown';
      delete latest.revisit.dedupeKey;
      writeRetentionCohortAndVerify(latest, storage);
      recordRetentionDiagnostic(
        expKey,
        'revisitExpiredUnknown',
        storage,
        {
          experiment: latest.expKey,
          arm: latest.arm,
          cohort_day: latest.cohortDay,
          event_type: 'revisit',
          outcome: 'expired_unknown',
        },
        undefined,
        commitNowMs,
      );
      return 'expired_unknown' as const;
    }
    if (!confirmed) {
      wakeRetentionPendingScheduler();
      return 'pending' as const;
    }
    latest.revisit.state = 'confirmed';
    delete latest.revisit.dedupeKey;
    if (!writeRetentionCohortAndVerify(latest, storage)) return 'pending' as const;
    recordRetentionDiagnostic(expKey, 'revisitConfirmed', storage, undefined, undefined, commitNowMs);
    return 'confirmed' as const;
  }, params.lockRunner);

  if (params.diagSender) {
    void flushRetentionDiagnostics(storage, params.diagSender, {
      getNowMs: getCommitNowMs,
      isCurrentlyOptedOut: params.isCurrentlyOptedOut,
      lockRunner: params.lockRunner,
    });
  }
  if (!commitStep.acquired) return { status: 'lock_unavailable' };
  return {
    status: commitStep.value,
    dayBucket: decision.payload.day_bucket,
    completeDayDelta: decision.payload.complete_day_delta,
  };
}

/**
 * 闭环 B08 + R5 P0-4：按同一 viewDedupKey 记录入组确认后的首次广告曝光（绝不上传 viewDedupKey）：
 * - 支持冻结原始曝光达标时点（observedAtMs）与原始队列标识（expectedCohortExpKey / expectedEnrolledAtMs），
 *   严禁将入组前已达标并消失的旧曝光在迟确认时追认为入组后冻结臂曝光；
 * - 严格要求 observedAtMs >= cohort.enrolledAtMs 且在 60m 观察窗内。
 */
export async function markPromoViewAfterEnrollment(params: {
  spec: HomeBaselineSpec | null | undefined;
  viewDedupKey: string;
  nowMs?: number;
  observedAtMs?: number;
  expectedCohortExpKey?: string;
  expectedEnrolledAtMs?: number;
  storage: StorageLike | null;
  lockRunner?: StrictLockRunner;
}): Promise<boolean> {
  const { spec, viewDedupKey, storage } = params;
  const activeExpKey = formatHomeBaselineExpKey(spec);
  if (!activeExpKey || !viewDedupKey || !storage) return false;
  const effObservedMs = params.observedAtMs ?? params.nowMs ?? Date.now();
  const res = await runWithStrictRetentionLock(() => {
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.tombstoned || cohort.expKey !== activeExpKey || cohort.enroll.state !== 'confirmed') {
      return false;
    }
    if (params.expectedCohortExpKey && cohort.expKey !== params.expectedCohortExpKey) {
      return false;
    }
    if (
      typeof params.expectedEnrolledAtMs === 'number' &&
      Number.isFinite(params.expectedEnrolledAtMs) &&
      cohort.enrolledAtMs !== params.expectedEnrolledAtMs
    ) {
      return false;
    }
    // 闭环 R6 P1-2：本地有序曝光资格保留到 24h（严格 < 24h）以支持 60m 后首次曝光触发的 24h 商业点击；
    // 60m 广告可见率事件仍由 recordL1GuardrailEvent('promo_view') 独立限定在 < 60m 窗口内。
    if (effObservedMs < cohort.enrolledAtMs || effObservedMs - cohort.enrolledAtMs >= GUARDRAIL_24H_MS) {
      return false;
    }
    const keys = cohort.postEnrollPromoViewKeys ?? [];
    if (keys.includes(viewDedupKey)) return true;
    cohort.postEnrollPromoViewKeys = [...keys, viewDedupKey].slice(-MAX_TRACKED_PROMO_VIEW_KEYS);
    return writeRetentionCohortAndVerify(cohort, storage);
  }, params.lockRunner);
  return res.acquired && res.value;
}

/**
 * 闭环 B08：为入组后首个全新 self 扫描轮次绑定起始时间与 roundId，防止多标签中入组前启动的旧扫描抢先封账。
 */
export async function registerFirstPostEnrollSelfStart(params: {
  spec: HomeBaselineSpec | null | undefined;
  roundId: string;
  startedAtMs: number;
  storage: StorageLike | null;
  lockRunner?: StrictLockRunner;
}): Promise<boolean> {
  const { spec, roundId, startedAtMs, storage } = params;
  const activeExpKey = formatHomeBaselineExpKey(spec);
  if (!activeExpKey || !roundId || !Number.isFinite(startedAtMs) || !storage) return false;
  const res = await runWithStrictRetentionLock(() => {
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.tombstoned || cohort.expKey !== activeExpKey || cohort.enroll.state !== 'confirmed') {
      return false;
    }
    if (startedAtMs <= cohort.enrolledAtMs) return false;
    if (cohort.firstPostEnrollSelfRound && cohort.firstPostEnrollSelfRound !== 'pending') {
      return false;
    }
    if (
      !cohort.firstPostEnrollRoundId ||
      (cohort.firstPostEnrollStartedAtMs !== undefined && startedAtMs < cohort.firstPostEnrollStartedAtMs)
    ) {
      cohort.firstPostEnrollRoundId = roundId;
      cohort.firstPostEnrollStartedAtMs = startedAtMs;
      return writeRetentionCohortAndVerify(cohort, storage);
    }
    return true;
  }, params.lockRunner);
  return res.acquired && res.value;
}

/**
 * 闭环 B08：记录入组后首个全新 self 扫描轮次结果：
 * - 强制要求 startedAtMs > cohort.enrolledAtMs（入组前已启动的跨标签扫描绝不可抢先封账）；
 * - 若已绑定 firstPostEnrollRoundId，仅允许同轮次（或更早启动的合法新轮次）封账；
 * - 成功或失败均立刻封账，防止第三轮失败误算为“下一轮失败”。
 */
export async function recordFirstPostEnrollSelfOutcome(params: {
  spec: HomeBaselineSpec | null | undefined;
  getLatestSpec?: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut?: () => boolean;
  outcome: 'succeeded' | 'failed';
  roundId: string;
  startedAtMs: number;
  nowMs?: number;
  optedOut: boolean;
  storage: StorageLike | null;
  sender: ConfirmedEventSender;
  lockRunner?: StrictLockRunner;
}): Promise<boolean> {
  const { spec, outcome, storage, roundId, startedAtMs } = params;
  const activeExpKey = formatHomeBaselineExpKey(spec);
  if (!activeExpKey || params.optedOut || !storage) return false;
  // 闭环 B08：必须提供合法的轮次 ID 与真实扫描开始时刻，缺任一字段一律拒绝封账
  if (typeof roundId !== 'string' || !roundId.trim() || typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs)) {
    return false;
  }
  const nowMs = params.nowMs ?? Date.now();
  const lockRes = await runWithStrictRetentionLock(() => {
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.tombstoned || cohort.expKey !== activeExpKey || cohort.enroll.state !== 'confirmed') {
      return false;
    }
    // 严禁入组前（或当轮）启动的扫描抢先封账（闭环 B08 多标签竞态）
    if (startedAtMs <= cohort.enrolledAtMs) {
      return false;
    }
    if (cohort.firstPostEnrollSelfRound && cohort.firstPostEnrollSelfRound !== 'pending') {
      return false;
    }
    if (cohort.firstPostEnrollRoundId && cohort.firstPostEnrollRoundId !== roundId) {
      // 仅当本轮启动严格早于已绑定轮次时才允许替换，否则忽略后发轮次
      if (
        cohort.firstPostEnrollStartedAtMs === undefined ||
        startedAtMs >= cohort.firstPostEnrollStartedAtMs
      ) {
        return false;
      }
    }
    cohort.firstPostEnrollSelfRound = outcome;
    cohort.firstPostEnrollRoundId = roundId;
    cohort.firstPostEnrollStartedAtMs = startedAtMs;
    return writeRetentionCohortAndVerify(cohort, storage);
  }, params.lockRunner);

  if (!lockRes.acquired || !lockRes.value) return false;
  if (outcome === 'failed') {
    const sent = await recordL1GuardrailEvent({
      spec,
      getLatestSpec: params.getLatestSpec,
      isCurrentlyOptedOut: params.isCurrentlyOptedOut,
      kind: 'next_scan_fail',
      nowMs,
      optedOut: params.optedOut,
      storage,
      sender: params.sender,
      lockRunner: params.lockRunner,
    });
    return sent.length > 0;
  }
  return true;
}

/**
 * 闭环 B06 + B08：按臂冻结窗去重护栏事件上报（持锁占位 + 每次发送前复核退出/代次/配置/截止 + 显式确认）：
 * - 两窗（60m / 24h）之间若发生退出统计或配置切 off，第二窗发送前立即拦截，绝不调用 sender；
 * - promo_click 严格匹配同一 viewDedupKey（必须在入组后曝光过同一广告）；
 * - 默认实时推进时钟，超时落盘 expired_unknown。
 */
export async function recordL1GuardrailEvent(params: {
  spec: HomeBaselineSpec | null | undefined;
  getLatestSpec?: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut?: () => boolean;
  kind: GuardrailKind;
  viewDedupKey?: string;
  eventOccurredAtMs?: number;
  nowMs?: number;
  getCommitNowMs?: () => number;
  optedOut: boolean;
  storage: StorageLike | null;
  sender: ConfirmedEventSender;
  lockRunner?: StrictLockRunner;
}): Promise<GuardrailWindow[]> {
  const { spec, kind, storage, sender } = params;
  const activeExpKey = formatHomeBaselineExpKey(spec);
  if (!activeExpKey || !spec || (spec.phase !== 'recruiting' && spec.phase !== 'followup_only')) {
    return [];
  }
  if (params.optedOut || !storage) return [];

  const { getLockNowMs, getCommitNowMs } = createPhaseClocks(params.nowMs, params.getCommitNowMs);
  const genAtStart = lifecycleGeneration;

  const isRevokedNow = (): boolean => {
    if (lifecycleGeneration !== genAtStart) return true;
    const liveOptOut =
      (params.isCurrentlyOptedOut ? params.isCurrentlyOptedOut() : params.optedOut) ||
      isStorageOptedOut(storage);
    if (liveOptOut) return true;
    if (isExpKeyBlocked(activeExpKey, storage)) return true;
    const liveSpec = params.getLatestSpec ? params.getLatestSpec() : spec;
    if (
      !liveSpec ||
      formatHomeBaselineExpKey(liveSpec) !== activeExpKey ||
      (liveSpec.phase !== 'recruiting' && liveSpec.phase !== 'followup_only')
    ) {
      return true;
    }
    return false;
  };

  const lockStep = await runWithStrictRetentionLock(() => {
    const lockNowMs = getLockNowMs();
    if (isRevokedNow()) return [];
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.tombstoned || cohort.expKey !== activeExpKey || cohort.enroll.state !== 'confirmed') {
      return [];
    }
    if (kind === 'promo_click') {
      const key = params.viewDedupKey;
      if (!key || !(cohort.postEnrollPromoViewKeys ?? []).includes(key)) {
        return [];
      }
    }
    const occurredAtMs =
      typeof params.eventOccurredAtMs === 'number' && Number.isFinite(params.eventOccurredAtMs)
        ? params.eventOccurredAtMs
        : lockNowMs;
    const elapsed = occurredAtMs - cohort.enrolledAtMs;
    if (elapsed < 0) return [];

    const candidateWindows: GuardrailWindow[] = [];
    if (elapsed < GUARDRAIL_60M_MS) candidateWindows.push('60m');
    if (kind === 'promo_click' && elapsed < GUARDRAIL_24H_MS) candidateWindows.push('24h');
    if (candidateWindows.length === 0) return [];

    const slots = { ...(cohort.guardrails ?? {}) };
    const toSend: Array<{
      window: GuardrailWindow;
      dedupeKey: string;
      payload: Record<string, string>;
    }> = [];
    let mutated = false;

    for (const win of candidateWindows) {
      const slotKey = `${kind}:${win}`;
      const existing = slots[slotKey];
      if (existing) {
        if (existing.state === 'confirmed' || existing.state === 'expired_unknown') continue;
        if (lockNowMs > existing.retryDeadlineMs || !existing.dedupeKey) {
          cohort.guardrails = slots;
          markGuardrailSlotExpired(cohort, slotKey, existing.retryDeadlineMs, storage, lockNowMs);
          mutated = true;
          continue;
        }
        toSend.push({
          window: win,
          dedupeKey: existing.dedupeKey,
          payload: {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            cohort_hour: cohort.cohortHour,
            guardrail_kind: kind,
            guardrail_window: win,
            browser_group: cohort.browserGroup,
          },
        });
      } else {
        const dedupeKey = generateRandomDedupeKey();
        slots[slotKey] = {
          state: 'pending',
          dedupeKey,
          retryDeadlineMs: lockNowMs + CLIENT_RETRY_WINDOW_MS,
        };
        mutated = true;
        recordRetentionDiagnostic(
          activeExpKey,
          null,
          storage,
          {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            event_type: 'guardrail',
            outcome: 'attempted',
            guardrail_kind: kind,
            guardrail_window: win,
          },
          slotKey,
          lockNowMs,
        );
        toSend.push({
          window: win,
          dedupeKey,
          payload: {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            cohort_hour: cohort.cohortHour,
            guardrail_kind: kind,
            guardrail_window: win,
            browser_group: cohort.browserGroup,
          },
        });
      }
    }

    if (mutated) {
      cohort.guardrails = slots;
      if (!writeRetentionCohortAndVerify(cohort, storage)) return [];
    }
    return toSend;
  }, params.lockRunner);

  if (!lockStep.acquired || lockStep.value.length === 0) return [];

  const confirmedWindows: GuardrailWindow[] = [];
  for (const job of lockStep.value) {
    // 闭环 B06/B08：每一窗发送前在锁内重读代次、退出态、有效配置、key 与截止时间，杜绝退出/切 off 后仍发第二窗
    const preSendCheck = await runWithStrictRetentionLock(() => {
      if (isRevokedNow()) return false;
      const latest = readRetentionCohort(storage);
      if (!latest || latest.tombstoned || latest.expKey !== activeExpKey || latest.enroll.state !== 'confirmed') {
        return false;
      }
      const slotKey = `${kind}:${job.window}`;
      const slot = latest.guardrails?.[slotKey];
      if (!slot || slot.state !== 'pending' || slot.dedupeKey !== job.dedupeKey) {
        return false;
      }
      const preNow = getCommitNowMs();
      if (preNow > slot.retryDeadlineMs) {
        markGuardrailSlotExpired(latest, slotKey, slot.retryDeadlineMs, storage, preNow);
        writeRetentionCohortAndVerify(latest, storage);
        return false;
      }
      return true;
    }, params.lockRunner);

    if (!preSendCheck.acquired || !preSendCheck.value) {
      if (isRevokedNow()) break;
      continue;
    }

    let ok = false;
    try {
      const res = await sender('retention_guardrail', job.payload, job.dedupeKey);
      ok = Boolean(res?.confirmed);
    } catch {
      ok = false;
    }

    await runWithStrictRetentionLock(() => {
      if (isRevokedNow()) return;
      const commitNowMs = getCommitNowMs();
      const latest = readRetentionCohort(storage);
      if (!latest || latest.tombstoned || latest.expKey !== activeExpKey) return;
      const slotKey = `${kind}:${job.window}`;
      const slot = latest.guardrails?.[slotKey];
      if (!slot || slot.state !== 'pending' || slot.dedupeKey !== job.dedupeKey) return;
      if (commitNowMs > slot.retryDeadlineMs) {
        markGuardrailSlotExpired(latest, slotKey, slot.retryDeadlineMs, storage, commitNowMs);
        writeRetentionCohortAndVerify(latest, storage);
        return;
      }
      if (ok) {
        latest.guardrails![slotKey] = { state: 'confirmed', retryDeadlineMs: slot.retryDeadlineMs };
        if (writeRetentionCohortAndVerify(latest, storage)) {
          confirmedWindows.push(job.window);
        }
      } else {
        wakeRetentionPendingScheduler();
      }
    }, params.lockRunner);
  }

  return confirmedWindows;
}

/**
 * 闭环 B06：统一有界重试与到期对账入口（覆盖 enroll / revisit / guardrail 三类事件与 retention_diag）：
 * - 不依赖新业务事件触发，供 online 恢复事件与定时器调用；
 * - 对账期（reconciling）允许补送在 D1–D7 窗内已冻结且未超 5m 的 pending revisit；
 * - 任何超时 pending 均立即转入不可逆终态 expired_unknown 并记录匿名诊断。
 */
export async function reconcilePendingRetentionTasks(params: {
  storage: StorageLike | null;
  getLatestSpec: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut: () => boolean;
  sender: ConfirmedEventSender;
  diagSender?: RetentionDiagSender;
  nowMs?: number;
  lockRunner?: StrictLockRunner;
}): Promise<{ retried: number; expired: number; flushedDiags: number }> {
  const { storage, getLatestSpec, isCurrentlyOptedOut, sender, diagSender, lockRunner } = params;
  if (!storage || isCurrentlyOptedOut() || isStorageOptedOut(storage)) {
    return { retried: 0, expired: 0, flushedDiags: 0 };
  }
  const liveSpec = getLatestSpec();
  const activeExpKey = formatHomeBaselineExpKey(liveSpec);
  if (!liveSpec || !activeExpKey) {
    return { retried: 0, expired: 0, flushedDiags: 0 };
  }

  const { getLockNowMs, getCommitNowMs } = createPhaseClocks(params.nowMs);
  const genAtStart = lifecycleGeneration;
  let retried = 0;
  let expired = 0;

  type PendingJob =
    | { type: 'enroll'; dedupeKey: string; payload: Record<string, string> }
    | { type: 'revisit'; dedupeKey: string; payload: Record<string, string> }
    | { type: 'guardrail'; slotKey: string; dedupeKey: string; payload: Record<string, string> };

  const scanRes = await runWithStrictRetentionLock(() => {
    const nowMs = getLockNowMs();
    if (lifecycleGeneration !== genAtStart || isCurrentlyOptedOut() || isExpKeyBlocked(activeExpKey, storage)) {
      return [] as PendingJob[];
    }
    const cohort = readRetentionCohort(storage);
    if (!cohort || cohort.tombstoned || cohort.expKey !== activeExpKey) return [] as PendingJob[];

    const jobs: PendingJob[] = [];
    let mutated = false;

    if (cohort.enroll.state === 'pending') {
      if (nowMs > cohort.enroll.retryDeadlineMs || !cohort.enroll.dedupeKey) {
        cohort.enroll.state = 'expired_unknown';
        delete cohort.enroll.dedupeKey;
        mutated = true;
        expired += 1;
        recordRetentionDiagnostic(
          activeExpKey,
          'enrollExpiredUnknown',
          storage,
          {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            event_type: 'enroll',
            outcome: 'expired_unknown',
          },
          undefined,
          nowMs,
        );
      } else if (liveSpec.phase === 'recruiting') {
        jobs.push({
          type: 'enroll',
          dedupeKey: cohort.enroll.dedupeKey,
          payload: {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            cohort_hour: cohort.cohortHour,
            browser_group: cohort.browserGroup,
          },
        });
      }
    }

    if (cohort.revisit.state === 'pending') {
      if (
        nowMs > (cohort.revisit.retryDeadlineMs ?? 0) ||
        !cohort.revisit.dedupeKey ||
        !cohort.revisit.frozenPayload
      ) {
        cohort.revisit.state = 'expired_unknown';
        delete cohort.revisit.dedupeKey;
        mutated = true;
        expired += 1;
        recordRetentionDiagnostic(
          activeExpKey,
          'revisitExpiredUnknown',
          storage,
          {
            experiment: cohort.expKey,
            arm: cohort.arm,
            cohort_day: cohort.cohortDay,
            event_type: 'revisit',
            outcome: 'expired_unknown',
          },
          undefined,
          nowMs,
        );
      } else if (
        liveSpec.phase === 'recruiting' ||
        liveSpec.phase === 'followup_only' ||
        liveSpec.phase === 'reconciling'
      ) {
        jobs.push({
          type: 'revisit',
          dedupeKey: cohort.revisit.dedupeKey,
          payload: cohort.revisit.frozenPayload,
        });
      }
    }

    if (cohort.guardrails && cohort.enroll.state === 'confirmed') {
      for (const [slotKey, slot] of Object.entries(cohort.guardrails)) {
        if (slot.state !== 'pending') continue;
        if (nowMs > slot.retryDeadlineMs || !slot.dedupeKey) {
          markGuardrailSlotExpired(cohort, slotKey, slot.retryDeadlineMs, storage, nowMs);
          mutated = true;
          expired += 1;
        } else if (liveSpec.phase === 'recruiting' || liveSpec.phase === 'followup_only') {
          const [kind, win] = slotKey.split(':');
          if (kind && (win === '60m' || win === '24h')) {
            jobs.push({
              type: 'guardrail',
              slotKey,
              dedupeKey: slot.dedupeKey,
              payload: {
                experiment: cohort.expKey,
                arm: cohort.arm,
                cohort_day: cohort.cohortDay,
                cohort_hour: cohort.cohortHour,
                guardrail_kind: kind,
                guardrail_window: win,
                browser_group: cohort.browserGroup,
              },
            });
          }
        }
      }
    }

    if (mutated) {
      writeRetentionCohortAndVerify(cohort, storage);
    }
    return jobs;
  }, lockRunner);

  if (scanRes.acquired) {
    for (const job of scanRes.value) {
      // 闭环 B06：每次实际发送前锁内逐项重查键、截止、阶段、退出、代次与批次，防止长挂起后误发过期任务
      const preCheck = await runWithStrictRetentionLock(() => {
        const preNowMs = getCommitNowMs();
        if (
          lifecycleGeneration !== genAtStart ||
          isCurrentlyOptedOut() ||
          isStorageOptedOut(storage) ||
          isExpKeyBlocked(activeExpKey, storage)
        ) {
          return { ok: false as const, abortAll: true };
        }
        const freshSpec = getLatestSpec();
        if (!freshSpec || formatHomeBaselineExpKey(freshSpec) !== activeExpKey) {
          return { ok: false as const, abortAll: true };
        }
        const latest = readRetentionCohort(storage);
        if (!latest || latest.tombstoned || latest.expKey !== activeExpKey) {
          return { ok: false as const, abortAll: true };
        }
        if (job.type === 'enroll') {
          if (freshSpec.phase !== 'recruiting') return { ok: false as const, abortAll: false };
          if (latest.enroll.state !== 'pending' || latest.enroll.dedupeKey !== job.dedupeKey) {
            return { ok: false as const, abortAll: false };
          }
          if (preNowMs > latest.enroll.retryDeadlineMs) {
            latest.enroll.state = 'expired_unknown';
            delete latest.enroll.dedupeKey;
            writeRetentionCohortAndVerify(latest, storage);
            expired += 1;
            recordRetentionDiagnostic(activeExpKey, 'enrollExpiredUnknown', storage, {
              experiment: latest.expKey,
              arm: latest.arm,
              cohort_day: latest.cohortDay,
              event_type: 'enroll',
              outcome: 'expired_unknown',
            });
            return { ok: false as const, abortAll: false };
          }
          return { ok: true as const, abortAll: false };
        }
        if (job.type === 'revisit') {
          if (
            freshSpec.phase !== 'recruiting' &&
            freshSpec.phase !== 'followup_only' &&
            freshSpec.phase !== 'reconciling'
          ) {
            return { ok: false as const, abortAll: false };
          }
          if (latest.revisit.state !== 'pending' || latest.revisit.dedupeKey !== job.dedupeKey) {
            return { ok: false as const, abortAll: false };
          }
          if (preNowMs > (latest.revisit.retryDeadlineMs ?? 0)) {
            latest.revisit.state = 'expired_unknown';
            delete latest.revisit.dedupeKey;
            writeRetentionCohortAndVerify(latest, storage);
            expired += 1;
            recordRetentionDiagnostic(activeExpKey, 'revisitExpiredUnknown', storage, {
              experiment: latest.expKey,
              arm: latest.arm,
              cohort_day: latest.cohortDay,
              event_type: 'revisit',
              outcome: 'expired_unknown',
            });
            return { ok: false as const, abortAll: false };
          }
          return { ok: true as const, abortAll: false };
        }
        if (freshSpec.phase !== 'recruiting' && freshSpec.phase !== 'followup_only') {
          return { ok: false as const, abortAll: false };
        }
        const slot = latest.guardrails?.[job.slotKey];
        if (!slot || slot.state !== 'pending' || slot.dedupeKey !== job.dedupeKey) {
          return { ok: false as const, abortAll: false };
        }
        if (preNowMs > slot.retryDeadlineMs) {
          markGuardrailSlotExpired(latest, job.slotKey, slot.retryDeadlineMs, storage, preNowMs);
          writeRetentionCohortAndVerify(latest, storage);
          expired += 1;
          return { ok: false as const, abortAll: false };
        }
        return { ok: true as const, abortAll: false };
      }, lockRunner);

      if (!preCheck.acquired || !preCheck.value.ok) {
        if (preCheck.acquired && preCheck.value.abortAll) break;
        continue;
      }

      const eventName =
        job.type === 'enroll'
          ? 'retention_enroll'
          : job.type === 'revisit'
            ? 'retention_revisit'
            : 'retention_guardrail';
      let confirmed = false;
      try {
        const res = await sender(eventName, job.payload, job.dedupeKey);
        confirmed = Boolean(res?.confirmed);
      } catch {
        confirmed = false;
      }
      retried += 1;

      let enrollConfirmedInReconcile = false;
      await runWithStrictRetentionLock(() => {
        const commitNowMs = getCommitNowMs();
        if (lifecycleGeneration !== genAtStart || isCurrentlyOptedOut() || isExpKeyBlocked(activeExpKey, storage)) {
          return;
        }
        const latest = readRetentionCohort(storage);
        if (!latest || latest.tombstoned || latest.expKey !== activeExpKey) return;

        if (job.type === 'enroll') {
          if (latest.enroll.state !== 'pending' || latest.enroll.dedupeKey !== job.dedupeKey) return;
          if (commitNowMs > latest.enroll.retryDeadlineMs) {
            latest.enroll.state = 'expired_unknown';
            delete latest.enroll.dedupeKey;
            writeRetentionCohortAndVerify(latest, storage);
            expired += 1;
            recordRetentionDiagnostic(activeExpKey, 'enrollExpiredUnknown', storage, {
              experiment: latest.expKey,
              arm: latest.arm,
              cohort_day: latest.cohortDay,
              event_type: 'enroll',
              outcome: 'expired_unknown',
            });
          } else if (confirmed) {
            // 断网恢复确认仅保留 ITT，不补写新轮次快照；锁释放后复用同一写后通知唤醒等待确认的广告曝光（闭环 B06 + R5 P0-4）
            latest.enroll.state = 'confirmed';
            latest.autoBaselineConsumed = true;
            delete latest.enroll.dedupeKey;
            if (writeRetentionCohortAndVerify(latest, storage)) {
              recordRetentionDiagnostic(activeExpKey, 'enrollConfirmed', storage, undefined, undefined, commitNowMs);
              enrollConfirmedInReconcile = true;
            }
          }
        } else if (job.type === 'revisit') {
          if (latest.revisit.state !== 'pending' || latest.revisit.dedupeKey !== job.dedupeKey) return;
          if (commitNowMs > (latest.revisit.retryDeadlineMs ?? 0)) {
            latest.revisit.state = 'expired_unknown';
            delete latest.revisit.dedupeKey;
            writeRetentionCohortAndVerify(latest, storage);
            expired += 1;
            recordRetentionDiagnostic(activeExpKey, 'revisitExpiredUnknown', storage, {
              experiment: latest.expKey,
              arm: latest.arm,
              cohort_day: latest.cohortDay,
              event_type: 'revisit',
              outcome: 'expired_unknown',
            });
          } else if (confirmed) {
            latest.revisit.state = 'confirmed';
            delete latest.revisit.dedupeKey;
            writeRetentionCohortAndVerify(latest, storage);
            recordRetentionDiagnostic(activeExpKey, 'revisitConfirmed', storage);
          }
        } else if (job.type === 'guardrail' && latest.guardrails) {
          const slot = latest.guardrails[job.slotKey];
          if (!slot || slot.state !== 'pending' || slot.dedupeKey !== job.dedupeKey) return;
          if (commitNowMs > slot.retryDeadlineMs) {
            markGuardrailSlotExpired(latest, job.slotKey, slot.retryDeadlineMs, storage, commitNowMs);
            writeRetentionCohortAndVerify(latest, storage);
            expired += 1;
          } else if (confirmed) {
            latest.guardrails[job.slotKey] = { state: 'confirmed', retryDeadlineMs: slot.retryDeadlineMs };
            writeRetentionCohortAndVerify(latest, storage);
          }
        }
      }, lockRunner);
      if (enrollConfirmedInReconcile) {
        finalizeConfirmedEnrollNotification();
      }
    }
  }

  const flushedDiags = diagSender
    ? await flushRetentionDiagnostics(storage, diagSender, {
        isCurrentlyOptedOut,
        getNowMs: getCommitNowMs,
        lockRunner,
      })
    : 0;

  return { retried, expired, flushedDiags };
}

/**
 * 启动文档级可唤醒、可重启的有界后台重试与到期调度器（闭环 B06）：
 * - 空闲停表后，任何新 pending 入队或 wakeRetentionPendingScheduler() 会立即唤醒排程最近截止；
 * - stopRetentionPendingScheduler() 清除全部句柄并复位状态，之后可随时重启。
 */
export function startRetentionPendingScheduler(params: {
  storage?: StorageLike | null;
  getLatestSpec: () => HomeBaselineSpec | null | undefined;
  isCurrentlyOptedOut: () => boolean;
  sender: ConfirmedEventSender;
  diagSender?: RetentionDiagSender;
  intervalMs?: number;
  lockRunner?: StrictLockRunner;
}): () => void {
  stopRetentionPendingScheduler();
  if (typeof window === 'undefined') return () => {};

  const intervalMs = Math.max(5_000, params.intervalMs ?? 30_000);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let runningTick = false;

  const scheduleTimer = (delayMs: number) => {
    if (stopped || timer !== null) return;
    timer = globalThis.setTimeout(() => {
      timer = null;
      tick();
    }, delayMs);
    if (typeof timer === 'object' && timer && 'unref' in timer) {
      (timer as { unref: () => void }).unref();
    }
  };

  const hasWork = (storage: StorageLike | null): boolean => {
    const cohort = readRetentionCohort(storage);
    const hasPending =
      Boolean(cohort && !cohort.tombstoned) &&
      (cohort!.enroll.state === 'pending' ||
        cohort!.revisit.state === 'pending' ||
        Object.values(cohort!.guardrails ?? {}).some((s) => s.state === 'pending'));
    const hasDiag = readDiagnosticsEnvelope(storage).pendingDiags.length > 0;
    return hasPending || hasDiag;
  };

  const tick = () => {
    if (stopped || runningTick) return;
    runningTick = true;
    const storage = params.storage ?? getSafeLocalStorage();
    void reconcilePendingRetentionTasks({
      storage,
      getLatestSpec: params.getLatestSpec,
      isCurrentlyOptedOut: params.isCurrentlyOptedOut,
      sender: params.sender,
      diagSender: params.diagSender,
      lockRunner: params.lockRunner,
    }).finally(() => {
      runningTick = false;
      if (stopped) return;
      if (hasWork(storage)) {
        scheduleTimer(intervalMs);
      }
    });
  };

  const wake = () => {
    if (stopped) return;
    const storage = params.storage ?? getSafeLocalStorage();
    if (hasWork(storage)) {
      scheduleTimer(intervalMs);
    }
  };

  const onOnline = () => {
    if (!stopped) tick();
  };

  window.addEventListener('online', onOnline);
  scheduleTimer(1_500);

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      globalThis.clearTimeout(timer);
      timer = null;
    }
    try {
      window.removeEventListener('online', onOnline);
    } catch {
      // ignore
    }
  };
  activeSchedulerStop = stop;
  activeSchedulerWake = wake;
  return stop;
}

registerHistoryClearListener((storage) => {
  handleClearHistoryForRetention(storage);
});
