/**
 * 商业变现实验 v3 本机一次性计数状态机（严格隔离于 L1 retention-cohort 与旧 entry-trial）。
 *
 * 闭环 Codex 审查 P0-1 / P0-3 / P0-7 / P1-1 / P1-5：
 * - 独立 localStorage 命名空间（ipqc:promo-ab-cohort:v1）与独立 Web Lock；
 * - 冻结首次入组时刻、上海自然日与小时桶（cohort_day / cohort_hour）、端别（viewport）与浏览器族；
 * - 彻底不受代理换 IP、60s 轮询、20m 会话 TTL 影响；
 * - 严格因果门控：enroll.state === 'confirmed' 才允许发送 outcome；pending 期间冻结 observedAtMs，
 *   确认后自动冲刷，超 5m 未确认进入不可逆 expired_unknown 终态并上报匿名 diag，绝不产出孤儿 outcome；
 * - 5 个独立结果槽位：first_view / first_any_click（含 <1s 快点）/ first_after_view_click /
 *   next_scan_fail / adjacent_task，60m 主窗与 24h 辅窗（仅 first_any_click）独立结算；
 * - 支持活跃 L1 队列排除（只读检查 ipqc:retention-cohort:v1，绝不改动 L1 存储）；
 * - 退出统计（?aoff=1）立即停止入组、停止重试、去 UTM 臂码并写入防重入墓碑。
 */

import {
  DEFAULT_PROMO_AB_ARM_SPEC,
  formatPromoAbExperimentKey,
  type PromoAbActiveExperiment,
  type PromoAbArmSpec,
  type PromoAbCtaEmphasis,
  type PromoAbExperimentId,
  type PromoAbV3Config,
} from '@/lib/experiments/promo-ab-schema';
import type {
  IpsteadyEligibilityGroup,
  IpsteadyPromoPage,
  IpsteadyScenarioId,
} from '@/lib/promo/ipsteady-scenarios';
import type { StorageLike } from '@/lib/probes/history';
import type { UmamiScalar } from './payload';
import {
  detectBrowserGroup,
  getSafeLocalStorage,
  RETENTION_COHORT_STORAGE_KEY,
  type BrowserGroup,
} from './retention-cohort';

export const PROMO_AB_COHORT_STORAGE_KEY = 'ipqc:promo-ab-cohort:v1';
export const PROMO_AB_BLOCKED_EXPS_KEY = 'ipqc:promo-ab-blocked-exp:v1';
export const PROMO_AB_LOCK_NAME = 'ipqc:promo-ab-cohort-lock:v1';

/** 客户端单事件重试窗 5 分钟（严格短于服务端中继去重 TTL 10 分钟） */
export const PROMO_AB_CLIENT_RETRY_WINDOW_MS = 5 * 60 * 1000;
export const PROMO_AB_WINDOW_60M_MS = 60 * 60 * 1000;
export const PROMO_AB_WINDOW_24H_MS = 24 * 60 * 60 * 1000;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_BLOCKED_EXP_KEYS = 16;

export type PromoAbViewport = 'mobile' | 'desktop';
export type PromoAbArm = 'control' | 'variant';
export type PromoAbConfirmState = 'pending' | 'confirmed' | 'expired_unknown';
export type PromoAbOutcomeKind =
  | 'first_view'
  | 'first_any_click'
  | 'first_after_view_click'
  | 'next_scan_fail'
  | 'adjacent_task';
export type PromoAbOutcomeWindow = '60m' | '24h';

export interface PromoAbOutcomeSlot {
  state: PromoAbConfirmState;
  observedAtMs: number;
  dedupeKey: string;
  retryDeadlineMs: number;
  viewport: PromoAbViewport;
  diagAttemptedSent?: boolean;
  diagExpiredSent?: boolean;
}

export interface PromoAbCohortRecord {
  expKey: string;
  runId: string;
  mode: 'aa' | 'ab';
  arm: PromoAbArm;
  cohortDay: string;
  cohortHour: string;
  viewport: PromoAbViewport;
  browserGroup: BrowserGroup;
  enrolledAtMs: number;
  expiresAtMs: number;
  tombstoned?: boolean;
  enroll: {
    state: PromoAbConfirmState;
    dedupeKey: string;
    retryDeadlineMs: number;
    diagAttemptedSent?: boolean;
    diagExpiredSent?: boolean;
  };
  /** 键格式为 `${outcomeKind}:${outcomeWindow}` */
  outcomes: Record<string, PromoAbOutcomeSlot>;
}

export type PromoAbEventSender = (
  name: 'promo_ab_enroll' | 'promo_ab_outcome' | 'promo_ab_diag',
  data: Record<string, UmamiScalar>,
  dedupeKey: string,
) => Promise<{ confirmed: boolean }>;

export type PromoAbLockRunner = <T>(name: string, fn: () => T | Promise<T>) => Promise<T>;

export interface PromoAbTargetScope {
  page?: IpsteadyPromoPage;
  placement?: string;
  mode?: 'self' | 'lookup';
  eligibilityGroup?: IpsteadyEligibilityGroup;
  scenarioId?: IpsteadyScenarioId;
}

const AI_PROMO_PAGES = new Set<IpsteadyPromoPage>(['claude', 'chatgpt', 'gemini']);

/**
 * 统一范围门控（A/B 同口径拦截：同步恢复、入组、渲染、UTM、曝光与点击回调 5 处共用）：
 * - promo_home_slot：仅中文首页 `/`（after_card / after_todos）；
 * - promo_offer_ai：仅 AI 三页自查（after_availability / after_env）；
 * - promo_offer_non_ai：严格排除 AI 三页（含 clean_price）与独立「红鼻子」专页 tiktok_ip_check / muse；
 * - 全 5 个 promo-ab-v3 实验统一排除 tiktok_ip_check 与 muse，避免通用卡片覆写其专属文案与落地页路由；
 * - 未传 scope 或 scope.page 时保持兼容（仅供离线纯状态机旧单测使用）。
 */
export function isPromoAbTargetInScope(
  experimentId: PromoAbExperimentId | null | undefined,
  scope?: PromoAbTargetScope,
): boolean {
  if (!experimentId) return false;
  if (!scope || scope.page === undefined) return true;

  if (
    scope.eligibilityGroup !== undefined &&
    scope.eligibilityGroup !== 'issue' &&
    scope.eligibilityGroup !== 'clean_eligible'
  ) {
    return false;
  }

  if (scope.page === 'tiktok_ip_check' || scope.page === 'muse') {
    return false;
  }

  switch (experimentId) {
    case 'promo_home_slot':
      if (scope.page !== 'home') return false;
      if (
        scope.placement !== undefined &&
        scope.placement !== 'after_card' &&
        scope.placement !== 'after_todos'
      ) {
        return false;
      }
      return true;
    case 'promo_offer_ai':
      if (!AI_PROMO_PAGES.has(scope.page)) return false;
      if (scope.mode === 'lookup') return false;
      if (
        scope.placement !== undefined &&
        scope.placement !== 'after_availability' &&
        scope.placement !== 'after_env'
      ) {
        return false;
      }
      return true;
    case 'promo_offer_non_ai':
      if (AI_PROMO_PAGES.has(scope.page)) return false;
      return true;
    case 'promo_big_swing':
    case 'promo_cta_ui':
    default:
      return true;
  }
}

export interface PromoAbPresentation {
  active: boolean;
  enrolled: boolean;
  experimentId: PromoAbExperimentId | null;
  mode: 'off' | 'aa' | 'ab';
  arm: 'control' | 'variant' | 'off';
  expKey: string | null;
  ctaEmphasis: PromoAbCtaEmphasis;
  armSpec: PromoAbArmSpec;
  utmRunId: string | null;
  utmArm: 'control' | 'variant' | 'off';
}

const cohortListeners = new Set<() => void>();

export function subscribePromoAbCohortChange(listener: () => void): () => void {
  cohortListeners.add(listener);
  return () => {
    cohortListeners.delete(listener);
  };
}

function notifyCohortChange(): void {
  for (const fn of [...cohortListeners]) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function formatShanghaiDayAndHour(tsMs: number): { day: string; hour: string } {
  const shifted = new Date(tsMs + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const h = String(shifted.getUTCHours()).padStart(2, '0');
  return { day: `${y}-${m}-${d}`, hour: h };
}

function generateDedupeKey(prefix: string): string {
  const bytes = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`.slice(0, 64);
}

function defaultLockRunner<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request(name, async () => fn()) as Promise<T>;
  }
  return Promise.resolve().then(fn);
}

export function readPromoAbCohort(storage: StorageLike | null): PromoAbCohortRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PROMO_AB_COHORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PromoAbCohortRecord>;
    if (
      !parsed ||
      typeof parsed.expKey !== 'string' ||
      typeof parsed.runId !== 'string' ||
      (parsed.mode !== 'aa' && parsed.mode !== 'ab') ||
      (parsed.arm !== 'control' && parsed.arm !== 'variant') ||
      typeof parsed.cohortDay !== 'string' ||
      typeof parsed.cohortHour !== 'string' ||
      (parsed.viewport !== 'mobile' && parsed.viewport !== 'desktop') ||
      typeof parsed.browserGroup !== 'string' ||
      typeof parsed.enrolledAtMs !== 'number' ||
      !Number.isFinite(parsed.enrolledAtMs) ||
      typeof parsed.expiresAtMs !== 'number' ||
      !Number.isFinite(parsed.expiresAtMs) ||
      !parsed.enroll ||
      typeof parsed.enroll.state !== 'string' ||
      typeof parsed.enroll.dedupeKey !== 'string'
    ) {
      return null;
    }
    return {
      ...(parsed as PromoAbCohortRecord),
      outcomes:
        parsed.outcomes && typeof parsed.outcomes === 'object' ? parsed.outcomes : {},
    };
  } catch {
    return null;
  }
}

function writePromoAbCohort(storage: StorageLike, record: PromoAbCohortRecord): boolean {
  try {
    storage.setItem(PROMO_AB_COHORT_STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function readBlockedExpKeys(storage: StorageLike | null): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PROMO_AB_BLOCKED_EXPS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function addBlockedExpKey(storage: StorageLike, expKey: string): boolean {
  const existing = readBlockedExpKeys(storage);
  if (existing.includes(expKey)) return true;
  const next = [...existing, expKey].slice(-MAX_BLOCKED_EXP_KEYS);
  try {
    storage.setItem(PROMO_AB_BLOCKED_EXPS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/**
 * 只读检查是否存在尚未墓碑化的活跃/随访 L1 留存队列（绝不写入或清理 L1 存储，闭环 P1-1）。
 */
export function hasActiveL1RetentionCohort(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(RETENTION_COHORT_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      tombstoned?: unknown;
      expKey?: unknown;
      enroll?: { state?: unknown };
    } | null;
    if (!parsed || typeof parsed !== 'object') return false;
    if (parsed.tombstoned === true) return false;
    if (typeof parsed.expKey !== 'string' || !parsed.expKey.startsWith('home_baseline_')) {
      return false;
    }
    const enrollState = parsed.enroll?.state;
    return enrollState === 'pending' || enrollState === 'confirmed';
  } catch {
    return false;
  }
}

export function isPromoAbConfigAllocatable(
  config: PromoAbV3Config | null | undefined,
  nowMs: number,
): config is PromoAbV3Config & { active: PromoAbActiveExperiment } {
  if (!config || !config.enabled || !config.active) return false;
  const act = config.active;
  if (act.mode !== 'aa' && act.mode !== 'ab') return false;
  if (act.phase !== 'recruiting') return false;
  const { day } = formatShanghaiDayAndHour(nowMs);
  return day >= act.recruitStartDay && day <= act.recruitEndDay;
}

export function isPromoAbConfigReadable(
  config: PromoAbV3Config | null | undefined,
): config is PromoAbV3Config & { active: PromoAbActiveExperiment } {
  if (!config || !config.enabled || !config.active) return false;
  const act = config.active;
  if (act.mode !== 'aa' && act.mode !== 'ab') return false;
  if (act.phase === 'reconciling') return false;
  return true;
}

function getExpectedActiveExpKey(config: PromoAbV3Config | null | undefined): string | null {
  if (!isPromoAbConfigReadable(config)) return null;
  const act = config.active;
  return formatPromoAbExperimentKey(act.experimentId, act.mode as 'aa' | 'ab', act.runId);
}

/** 根据当前配置和本机存储同步派生展示样式与零隐私泄露 UTM 政策码 */
export function resolvePromoAbPresentation(options: {
  config: PromoAbV3Config | null | undefined;
  storage: StorageLike | null;
  optedOut: boolean;
  nowMs?: number;
  scope?: PromoAbTargetScope;
}): PromoAbPresentation {
  const baseline: PromoAbPresentation = {
    active: false,
    enrolled: false,
    experimentId: null,
    mode: 'off',
    arm: 'off',
    expKey: null,
    ctaEmphasis: 'default',
    armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
    utmRunId: null,
    utmArm: 'off',
  };
  if (options.optedOut || !options.storage) return baseline;
  const expKey = getExpectedActiveExpKey(options.config);
  if (!expKey || !options.config?.active) return baseline;

  const act = options.config.active;
  if (!isPromoAbTargetInScope(act.experimentId, options.scope)) return baseline;
  const nowMs = options.nowMs ?? Date.now();
  const rec = readPromoAbCohort(options.storage);
  if (!rec || rec.tombstoned || rec.expKey !== expKey || rec.expiresAtMs <= nowMs) {
    return baseline;
  }
  if (rec.enroll.state === 'expired_unknown') {
    return baseline;
  }
  const armSpec: PromoAbArmSpec =
    act.mode === 'ab'
      ? rec.arm === 'variant'
        ? act.variant
        : act.control
      : DEFAULT_PROMO_AB_ARM_SPEC;
  const ctaEmphasis: PromoAbCtaEmphasis = armSpec.ctaEmphasis;

  return {
    active: true,
    enrolled: true,
    experimentId: act.experimentId,
    mode: act.mode as 'aa' | 'ab',
    arm: rec.arm,
    expKey,
    ctaEmphasis,
    armSpec,
    utmRunId: act.mode === 'ab' ? `pab_${act.runId}` : null,
    utmArm: act.mode === 'ab' ? rec.arm : 'off',
  };
}

/** 退出统计或关闭实验时：写入防重入墓碑并通知 UI 回退基线（闭环 P0-7） */
export async function handlePromoAbOptOutOrDisable(options: {
  storage: StorageLike | null;
  lockRunner?: PromoAbLockRunner;
}): Promise<void> {
  const storage = options.storage;
  if (!storage) return;
  const lock = options.lockRunner ?? defaultLockRunner;
  await lock(PROMO_AB_LOCK_NAME, () => {
    const rec = readPromoAbCohort(storage);
    if (!rec || rec.tombstoned) return;
    addBlockedExpKey(storage, rec.expKey);
    const tombstoned: PromoAbCohortRecord = {
      ...rec,
      tombstoned: true,
    };
    writePromoAbCohort(storage, tombstoned);
  });
  notifyCohortChange();
}

function outcomeSlotKey(kind: PromoAbOutcomeKind, win: PromoAbOutcomeWindow): string {
  return `${kind}:${win}`;
}

function buildEnrollPayload(rec: PromoAbCohortRecord): Record<string, UmamiScalar> {
  return {
    experiment: rec.expKey,
    arm: rec.arm,
    cohort_day: rec.cohortDay,
    cohort_hour: rec.cohortHour,
    viewport: rec.viewport,
    browser_group: rec.browserGroup,
  };
}

function buildOutcomePayload(
  rec: PromoAbCohortRecord,
  kind: PromoAbOutcomeKind,
  win: PromoAbOutcomeWindow,
  viewport: PromoAbViewport,
): Record<string, UmamiScalar> {
  return {
    experiment: rec.expKey,
    arm: rec.arm,
    cohort_day: rec.cohortDay,
    cohort_hour: rec.cohortHour,
    outcome_kind: kind,
    outcome_window: win,
    viewport,
  };
}

async function sendDiagIfNeeded(params: {
  sender: PromoAbEventSender;
  rec: PromoAbCohortRecord;
  eventType: 'enroll' | 'outcome';
  outcome: 'attempted' | 'expired_unknown';
  outcomeKind?: PromoAbOutcomeKind;
  outcomeWindow?: PromoAbOutcomeWindow;
  dedupeKey: string;
}): Promise<boolean> {
  const data: Record<string, UmamiScalar> = {
    experiment: params.rec.expKey,
    arm: params.rec.arm,
    cohort_day: params.rec.cohortDay,
    cohort_hour: params.rec.cohortHour,
    event_type: params.eventType,
    outcome: params.outcome,
  };
  if (params.eventType === 'outcome' && params.outcomeKind && params.outcomeWindow) {
    data.outcome_kind = params.outcomeKind;
    data.outcome_window = params.outcomeWindow;
  }
  const res = await params.sender('promo_ab_diag', data, params.dedupeKey).catch(() => ({
    confirmed: false,
  }));
  return res.confirmed;
}

/**
 * 冲刷已入组队列的待确认 enroll 与已冻结待发 outcome（严格 causal gating：enroll 未 confirmed 前绝不发 outcome）。
 */
export async function flushPendingPromoAbEvents(options: {
  config: PromoAbV3Config | null | undefined;
  storage: StorageLike | null;
  sender: PromoAbEventSender;
  optedOut: boolean;
  nowFn?: () => number;
  lockRunner?: PromoAbLockRunner;
}): Promise<void> {
  const { storage, sender, optedOut } = options;
  if (!storage || optedOut) return;
  const expKey = getExpectedActiveExpKey(options.config);
  if (!expKey) return;
  const nowFn = options.nowFn ?? (() => Date.now());
  const lock = options.lockRunner ?? defaultLockRunner;

  let enrollToSend: { rec: PromoAbCohortRecord; sendAttemptedDiag: boolean } | null = null;
  let enrollExpiredDiag: PromoAbCohortRecord | null = null;

  await lock(PROMO_AB_LOCK_NAME, () => {
    const rec = readPromoAbCohort(storage);
    if (!rec || rec.tombstoned || rec.expKey !== expKey) return;
    const now = nowFn();

    if (rec.enroll.state === 'pending') {
      if (now >= rec.enroll.retryDeadlineMs) {
        rec.enroll.state = 'expired_unknown';
        writePromoAbCohort(storage, rec);
        if (!rec.enroll.diagExpiredSent) enrollExpiredDiag = structuredClone(rec);
        return;
      }
      enrollToSend = {
        rec: structuredClone(rec),
        sendAttemptedDiag: !rec.enroll.diagAttemptedSent,
      };
    }
  });

  if (enrollExpiredDiag) {
    const expiredRec = enrollExpiredDiag as PromoAbCohortRecord;
    const sent = await sendDiagIfNeeded({
      sender,
      rec: expiredRec,
      eventType: 'enroll',
      outcome: 'expired_unknown',
      dedupeKey: generateDedupeKey('pad_ee'),
    });
    if (sent) {
      await lock(PROMO_AB_LOCK_NAME, () => {
        const latest = readPromoAbCohort(storage);
        if (latest && latest.expKey === expKey && latest.enroll.state === 'expired_unknown') {
          latest.enroll.diagExpiredSent = true;
          writePromoAbCohort(storage, latest);
        }
      });
    }
    notifyCohortChange();
    return;
  }

  if (enrollToSend) {
    const job = enrollToSend as { rec: PromoAbCohortRecord; sendAttemptedDiag: boolean };
    if (job.sendAttemptedDiag) {
      const sent = await sendDiagIfNeeded({
        sender,
        rec: job.rec,
        eventType: 'enroll',
        outcome: 'attempted',
        dedupeKey: generateDedupeKey('pad_ea'),
      });
      if (sent) {
        await lock(PROMO_AB_LOCK_NAME, () => {
          const latest = readPromoAbCohort(storage);
          if (latest && latest.expKey === expKey) {
            latest.enroll.diagAttemptedSent = true;
            writePromoAbCohort(storage, latest);
          }
        });
      }
    }

    const res = await sender('promo_ab_enroll', buildEnrollPayload(job.rec), job.rec.enroll.dedupeKey).catch(
      () => ({ confirmed: false }),
    );
    await lock(PROMO_AB_LOCK_NAME, () => {
      const latest = readPromoAbCohort(storage);
      if (!latest || latest.tombstoned || latest.expKey !== expKey) return;
      if (latest.enroll.state !== 'pending') return;
      if (res.confirmed) {
        latest.enroll.state = 'confirmed';
      } else if (nowFn() >= latest.enroll.retryDeadlineMs) {
        latest.enroll.state = 'expired_unknown';
      }
      writePromoAbCohort(storage, latest);
    });
    notifyCohortChange();
  }

  // enroll 确认后才发送所有已冻结的 outcome（闭环 Codex P0-1 / P0-3 因果门控）
  const pendingOutcomes: Array<{
    key: string;
    kind: PromoAbOutcomeKind;
    win: PromoAbOutcomeWindow;
    slot: PromoAbOutcomeSlot;
    rec: PromoAbCohortRecord;
  }> = [];
  const expiredOutcomeJobs: Array<{
    key: string;
    kind: PromoAbOutcomeKind;
    win: PromoAbOutcomeWindow;
    rec: PromoAbCohortRecord;
  }> = [];

  await lock(PROMO_AB_LOCK_NAME, () => {
    const latest = readPromoAbCohort(storage);
    if (!latest || latest.tombstoned || latest.expKey !== expKey) return;
    if (latest.enroll.state !== 'confirmed') return;
    const now = nowFn();
    let dirty = false;
    for (const [key, slot] of Object.entries(latest.outcomes)) {
      if (slot.state !== 'pending') continue;
      const [kind, win] = key.split(':') as [PromoAbOutcomeKind, PromoAbOutcomeWindow];
      if (now >= slot.retryDeadlineMs) {
        slot.state = 'expired_unknown';
        dirty = true;
        if (!slot.diagExpiredSent) {
          expiredOutcomeJobs.push({ key, kind, win, rec: structuredClone(latest) });
        }
        continue;
      }
      pendingOutcomes.push({ key, kind, win, slot: structuredClone(slot), rec: structuredClone(latest) });
    }
    if (dirty) writePromoAbCohort(storage, latest);
  });

  for (const job of expiredOutcomeJobs) {
    const sent = await sendDiagIfNeeded({
      sender,
      rec: job.rec,
      eventType: 'outcome',
      outcome: 'expired_unknown',
      outcomeKind: job.kind,
      outcomeWindow: job.win,
      dedupeKey: generateDedupeKey('pad_oe'),
    });
    if (sent) {
      await lock(PROMO_AB_LOCK_NAME, () => {
        const latest = readPromoAbCohort(storage);
        if (latest && latest.expKey === expKey && latest.outcomes[job.key]) {
          latest.outcomes[job.key].diagExpiredSent = true;
          writePromoAbCohort(storage, latest);
        }
      });
    }
  }

  for (const job of pendingOutcomes) {
    if (!job.slot.diagAttemptedSent) {
      const sent = await sendDiagIfNeeded({
        sender,
        rec: job.rec,
        eventType: 'outcome',
        outcome: 'attempted',
        outcomeKind: job.kind,
        outcomeWindow: job.win,
        dedupeKey: generateDedupeKey('pad_oa'),
      });
      if (sent) {
        await lock(PROMO_AB_LOCK_NAME, () => {
          const latest = readPromoAbCohort(storage);
          if (latest && latest.expKey === expKey && latest.outcomes[job.key]) {
            latest.outcomes[job.key].diagAttemptedSent = true;
            writePromoAbCohort(storage, latest);
          }
        });
      }
    }

    const res = await sender(
      'promo_ab_outcome',
      buildOutcomePayload(job.rec, job.kind, job.win, job.slot.viewport),
      job.slot.dedupeKey,
    ).catch(() => ({ confirmed: false }));

    await lock(PROMO_AB_LOCK_NAME, () => {
      const latest = readPromoAbCohort(storage);
      if (!latest || latest.tombstoned || latest.expKey !== expKey) return;
      const curSlot = latest.outcomes[job.key];
      if (!curSlot || curSlot.state !== 'pending') return;
      if (res.confirmed) {
        curSlot.state = 'confirmed';
      } else if (nowFn() >= curSlot.retryDeadlineMs) {
        curSlot.state = 'expired_unknown';
      }
      writePromoAbCohort(storage, latest);
    });
  }
}

/**
 * 尝试入组或恢复既有队列（幂等：同一浏览器同一批次严格最多入组 1 次）。
 */
export async function ensurePromoAbEnrolled(options: {
  config: PromoAbV3Config | null | undefined;
  viewport: PromoAbViewport;
  storage: StorageLike | null;
  sender: PromoAbEventSender;
  optedOut: boolean;
  scope?: PromoAbTargetScope;
  browserGroup?: BrowserGroup;
  nowFn?: () => number;
  randomFn?: () => number;
  lockRunner?: PromoAbLockRunner;
}): Promise<PromoAbPresentation> {
  const nowFn = options.nowFn ?? (() => Date.now());
  const storage = options.storage;
  if (options.optedOut) {
    await handlePromoAbOptOutOrDisable({ storage, lockRunner: options.lockRunner });
    return resolvePromoAbPresentation({
      config: options.config,
      storage,
      optedOut: true,
      nowMs: nowFn(),
      scope: options.scope,
    });
  }
  if (!storage || !isPromoAbConfigReadable(options.config)) {
    return resolvePromoAbPresentation({
      config: options.config,
      storage,
      optedOut: false,
      nowMs: nowFn(),
      scope: options.scope,
    });
  }

  const act = options.config.active;
  if (!isPromoAbTargetInScope(act.experimentId, options.scope)) {
    return resolvePromoAbPresentation({
      config: options.config,
      storage,
      optedOut: false,
      nowMs: nowFn(),
      scope: options.scope,
    });
  }
  const expKey = formatPromoAbExperimentKey(act.experimentId, act.mode as 'aa' | 'ab', act.runId);
  const lock = options.lockRunner ?? defaultLockRunner;
  const rand = options.randomFn ?? Math.random;

  await lock(PROMO_AB_LOCK_NAME, () => {
    const now = nowFn();
    const blocked = readBlockedExpKeys(storage);
    if (blocked.includes(expKey)) return;

    const existing = readPromoAbCohort(storage);
    if (existing && existing.expKey === expKey) {
      return;
    }

    // 停招随访期（followup_only）严禁新浏览器入组
    if (!isPromoAbConfigAllocatable(options.config, now)) {
      return;
    }

    // 活跃 L1 留存队列保护：若配置要求排除，则只读检测到 L1 有效/pending 队列即跳过（闭环 P1-1）
    if (act.excludeActiveL1Cohort && hasActiveL1RetentionCohort(storage)) {
      return;
    }

    const arm: PromoAbArm = rand() < 1 - act.variantRatio ? 'control' : 'variant';
    const { day, hour } = formatShanghaiDayAndHour(now);
    const rec: PromoAbCohortRecord = {
      expKey,
      runId: act.runId,
      mode: act.mode as 'aa' | 'ab',
      arm,
      cohortDay: day,
      cohortHour: hour,
      viewport: options.viewport,
      browserGroup: options.browserGroup ?? detectBrowserGroup(),
      enrolledAtMs: now,
      expiresAtMs: now + act.ttlDays * 86_400_000,
      enroll: {
        state: 'pending',
        dedupeKey: generateDedupeKey('pae'),
        retryDeadlineMs: now + PROMO_AB_CLIENT_RETRY_WINDOW_MS,
      },
      outcomes: {},
    };
    writePromoAbCohort(storage, rec);
  });

  notifyCohortChange();
  await flushPendingPromoAbEvents({
    config: options.config,
    storage,
    sender: options.sender,
    optedOut: false,
    nowFn,
    lockRunner: lock,
  });

  return resolvePromoAbPresentation({
    config: options.config,
    storage,
    optedOut: false,
    nowMs: nowFn(),
    scope: options.scope,
  });
}

/**
 * 冻结并记录一次无偏结果事件（幂等：每个 outcomeKind:window 严格最多记录 1 次）。
 */
export async function recordPromoAbOutcome(options: {
  config: PromoAbV3Config | null | undefined;
  kind: PromoAbOutcomeKind;
  windows?: PromoAbOutcomeWindow[];
  viewport?: PromoAbViewport;
  observedAtMs?: number;
  scope?: PromoAbTargetScope;
  storage: StorageLike | null;
  sender: PromoAbEventSender;
  optedOut: boolean;
  nowFn?: () => number;
  lockRunner?: PromoAbLockRunner;
}): Promise<void> {
  const { storage, optedOut } = options;
  if (!storage || optedOut) return;
  const expKey = getExpectedActiveExpKey(options.config);
  if (!expKey || !options.config?.active) return;
  if (!isPromoAbTargetInScope(options.config.active.experimentId, options.scope)) return;

  const nowFn = options.nowFn ?? (() => Date.now());
  const observedAtMs = options.observedAtMs ?? nowFn();
  const lock = options.lockRunner ?? defaultLockRunner;
  const candidateWindows: PromoAbOutcomeWindow[] =
    options.windows ?? (options.kind === 'first_any_click' ? ['60m', '24h'] : ['60m']);

  let dirty = false;
  await lock(PROMO_AB_LOCK_NAME, () => {
    const rec = readPromoAbCohort(storage);
    if (!rec || rec.tombstoned || rec.expKey !== expKey) return;
    if (rec.enroll.state === 'expired_unknown') return;
    const elapsed = observedAtMs - rec.enrolledAtMs;
    if (elapsed < 0) return;

    for (const win of candidateWindows) {
      if (win === '24h' && options.kind !== 'first_any_click') continue;
      const limitMs = win === '24h' ? PROMO_AB_WINDOW_24H_MS : PROMO_AB_WINDOW_60M_MS;
      if (elapsed >= limitMs) continue;
      const key = outcomeSlotKey(options.kind, win);
      if (rec.outcomes[key]) continue;
      rec.outcomes[key] = {
        state: 'pending',
        observedAtMs,
        dedupeKey: generateDedupeKey('pao'),
        retryDeadlineMs: observedAtMs + PROMO_AB_CLIENT_RETRY_WINDOW_MS,
        viewport: options.viewport ?? rec.viewport,
      };
      dirty = true;
    }

    if (dirty) writePromoAbCohort(storage, rec);
  });

  if (dirty) {
    await flushPendingPromoAbEvents({
      config: options.config,
      storage,
      sender: options.sender,
      optedOut: false,
      nowFn,
      lockRunner: lock,
    });
  }
}

/** 轻量护栏桥接：供 client.ts 在无额外阻塞开销下记录入组后报错或相邻工具完成 */
export function recordPromoAbGuardrailFromAnalyticsEvent(params: {
  eventName: string;
  eventData: Record<string, UmamiScalar>;
  config: PromoAbV3Config | null | undefined;
  storage: StorageLike | null;
  sender: PromoAbEventSender;
  optedOut: boolean;
}): void {
  if (!params.storage || params.optedOut || !isPromoAbConfigReadable(params.config)) return;
  // 快速短路：本机没有该批次活跃队列时零锁开销立即返回
  const quick = readPromoAbCohort(params.storage);
  const expKey = getExpectedActiveExpKey(params.config);
  if (!quick || quick.tombstoned || quick.expKey !== expKey || quick.enroll.state === 'expired_unknown') {
    return;
  }

  let kind: PromoAbOutcomeKind | null = null;
  if (params.eventName === 'scan_error' && params.eventData.mode === 'self') {
    kind = 'next_scan_fail';
  } else if (
    (params.eventName === 'tool_result' &&
      params.eventData.tool === 'residential-ip-check' &&
      params.eventData.mode === 'self' &&
      params.eventData.state === 'ready') ||
    (params.eventName === 'tool_result' &&
      params.eventData.tool === 'ip-outbound-test' &&
      params.eventData.state === 'finished') ||
    (params.eventName === 'boost_scan_done' && params.eventData.origin === 'live')
  ) {
    kind = 'adjacent_task';
  }
  if (!kind) return;

  void recordPromoAbOutcome({
    config: params.config,
    kind,
    windows: ['60m'],
    storage: params.storage,
    sender: params.sender,
    optedOut: params.optedOut,
  });
}

export function getSafePromoAbStorage(): StorageLike | null {
  return getSafeLocalStorage();
}
