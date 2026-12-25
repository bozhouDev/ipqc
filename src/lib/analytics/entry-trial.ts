import {
  buildDefaultHomeBaselineSpec,
  buildDefaultRuntimeV2Config,
  EXPERIMENT_TEST_IDS,
  type ExperimentTestId,
  type RuntimeExperimentSpec,
  type RuntimeExperimentsConfig,
  type RuntimeExperimentsV2Config,
} from '@/lib/experiments/schema';

export type EntryTest = ExperimentTestId;
export type TrialMode = 'aa' | 'ab';
export type AssignmentArm = 'control' | 'variant' | 'excluded';

export type Assignment = {
  test: EntryTest;
  mode: TrialMode;
  runId: string;
  arm: AssignmentArm;
  expires: number;
  /** 0-99 稳定灰度桶（仅小流量灰度时落盘，用于同批次扩量时无偏放行 excluded） */
  bucket?: number;
};

export const ENTRY_TRIAL_STORAGE_KEY = 'ipqc:entry-trial:v1';

let runtimeOverrideConfig: RuntimeExperimentsV2Config | null = null;
/** 每次非空运行时配置成功落地时单调递增，供 client.ts 防止首次加载队列跨越两次配置落地重绑（回应 Codex R3 P1-1） */
let resolvedConfigSeq = 0;
/** 运行时配置拉取或复检失败标志：为 true 时强制 trialFields() 返回 null，与 UI 降级严格一致（回应 P0-R2-02 / P0-R2-04） */
let runtimeConfigFailed = false;
/** 文档级快照：保证同一文档内渲染臂与 trialFields 上报臂严格一致（防跨标签页竞争串组） */
let pinnedDocumentAssignment: Assignment | null = null;
const runtimeConfigListeners = new Set<() => void>();

export function getResolvedConfigSeq(): number {
  return resolvedConfigSeq;
}

/** 注入客户端从 /api/experiments?v=2 拉取到的运行时配置（测试中可传 null 复位；兼容 v1 传入并仅在本地降级 home_baseline=off） */
export function setActiveRuntimeConfig(
  config: RuntimeExperimentsV2Config | RuntimeExperimentsConfig | null,
): void {
  if (!config) {
    runtimeOverrideConfig = null;
  } else if ('home_baseline' in config.experiments) {
    runtimeOverrideConfig = config as RuntimeExperimentsV2Config;
  } else {
    runtimeOverrideConfig = {
      ...config,
      experiments: {
        ...config.experiments,
        home_baseline: buildDefaultHomeBaselineSpec(),
      },
    };
  }
  if (config !== null) {
    runtimeConfigFailed = false;
    resolvedConfigSeq += 1;
  }
  if (pinnedDocumentAssignment && !isAssignmentActiveForCurrentSpec(pinnedDocumentAssignment, Date.now())) {
    pinnedDocumentAssignment = null;
  }
  for (const listener of runtimeConfigListeners) {
    try {
      listener();
    } catch {
      // ignore
    }
  }
}

export function setRuntimeConfigFailed(failed: boolean): void {
  runtimeConfigFailed = failed;
  if (failed) {
    runtimeOverrideConfig = null;
    pinnedDocumentAssignment = null;
  }
}

export function isRuntimeConfigFailed(): boolean {
  return runtimeConfigFailed;
}

export function subscribeActiveRuntimeConfig(listener: () => void): () => void {
  runtimeConfigListeners.add(listener);
  return () => {
    runtimeConfigListeners.delete(listener);
  };
}

/** 测试用：重置文档级分流快照、失败状态与覆盖配置 */
export function resetEntryTrialStateForTests(): void {
  pinnedDocumentAssignment = null;
  runtimeOverrideConfig = null;
  runtimeConfigFailed = false;
  resolvedConfigSeq = 0;
}

export function hasRuntimeConfigOverride(): boolean {
  return runtimeOverrideConfig !== null;
}

export function getActiveRuntimeConfig(): RuntimeExperimentsV2Config {
  return runtimeOverrideConfig ?? buildDefaultRuntimeV2Config();
}

export function getActiveExperimentSpec<T extends EntryTest>(
  test: T,
): RuntimeExperimentsV2Config['experiments'][T] {
  return getActiveRuntimeConfig().experiments[test];
}

/** 是否允许给新浏览器做分流分配（home_baseline 仅在 phase==='recruiting' 允许新分配） */
export function isSpecAllocatable(spec: RuntimeExperimentSpec): boolean {
  if (spec.mode !== 'aa' && spec.mode !== 'ab') return false;
  if (!Number.isFinite(spec.trafficPercent) || spec.trafficPercent <= 0) return false;
  if (spec.id === 'ipsteady_promo' && !spec.enabled) return false;
  if (spec.id === 'home_baseline' && spec.phase !== 'recruiting') return false;
  return true;
}

/** 已分配浏览器在停招随访期（followup_only）仍须保持原臂有效（闭环 P1-1） */
export function isSpecReadableForExistingAssignment(spec: RuntimeExperimentSpec): boolean {
  if (spec.mode !== 'aa' && spec.mode !== 'ab') return false;
  if (!Number.isFinite(spec.trafficPercent) || spec.trafficPercent <= 0) return false;
  if (spec.id === 'ipsteady_promo' && !spec.enabled) return false;
  if (spec.id === 'home_baseline' && spec.phase === 'reconciling') return false;
  return true;
}

function isAssignmentActiveForCurrentSpec(item: Assignment, now: number): boolean {
  if (!Number.isFinite(item.expires) || item.expires <= now) return false;
  const spec = getActiveExperimentSpec(item.test);
  if (!isSpecReadableForExistingAssignment(spec)) return false;
  if (spec.mode !== item.mode || spec.runId !== item.runId) return false;
  return true;
}

/**
 * 将批次 runId 编码进现有 experiment 枚举（保持总附着字段恒为 2 个，绝不突破 12 键上限）：
 * - 空 runId（兼容探索期）：`home_mobile_ab`
 * - 带 runId（正式批次）：`home_mobile_ab_r002`
 */
export function formatExperimentKey(test: EntryTest, mode: TrialMode, runId: string): string {
  const cleanRun = runId.trim();
  return cleanRun ? `${test}_${mode}_${cleanRun}` : `${test}_${mode}`;
}

export function trialMode(test: EntryTest): TrialMode | null {
  const spec = getActiveExperimentSpec(test);
  return isSpecAllocatable(spec) ? (spec.mode as TrialMode) : null;
}

function isValidTestId(raw: unknown): raw is EntryTest {
  return typeof raw === 'string' && (EXPERIMENT_TEST_IDS as readonly string[]).includes(raw);
}

// No user identifier. One expiring choice across all tests, never a URL or a target address.
export function readAssignment(storage: Storage, now: number): Assignment | null {
  const saved = storage.getItem(ENTRY_TRIAL_STORAGE_KEY);
  if (!saved) return null;
  let item: Partial<Assignment>;
  try {
    item = JSON.parse(saved);
  } catch {
    return null;
  }
  if (
    !item ||
    !isValidTestId(item.test) ||
    !['control', 'variant', 'excluded'].includes(String(item.arm)) ||
    !Number.isFinite(item.expires) ||
    (item.expires as number) <= now ||
    (item.mode !== 'aa' && item.mode !== 'ab')
  ) {
    return null;
  }
  const spec = getActiveExperimentSpec(item.test);
  const itemRunId = typeof item.runId === 'string' ? item.runId : '';
  if (!isSpecReadableForExistingAssignment(spec) || spec.mode !== item.mode || spec.runId !== itemRunId) {
    return null;
  }
  const parsed: Assignment = {
    test: item.test,
    mode: item.mode,
    runId: itemRunId,
    arm: item.arm as AssignmentArm,
    expires: item.expires as number,
    ...(typeof item.bucket === 'number' && Number.isInteger(item.bucket) && item.bucket >= 0 && item.bucket < 100
      ? { bucket: item.bucket }
      : {}),
  };
  return parsed;
}

export function getPinnedDocumentAssignment(now = Date.now()): Assignment | null {
  if (!pinnedDocumentAssignment) return null;
  if (!isAssignmentActiveForCurrentSpec(pinnedDocumentAssignment, now)) {
    pinnedDocumentAssignment = null;
    return null;
  }
  return pinnedDocumentAssignment;
}

export function assignEntry(
  test: EntryTest,
  storage: Storage,
  now = Date.now(),
): Assignment | null {
  const spec = getActiveExperimentSpec(test);
  if (!isSpecAllocatable(spec)) {
    if (pinnedDocumentAssignment?.test === test) pinnedDocumentAssignment = null;
    return null;
  }

  // 若当前文档已经为该实验固定了有效分流快照（且并非可随扩量升级的 excluded），保持页内一致
  const pinned = getPinnedDocumentAssignment(now);
  if (pinned) {
    if (pinned.test !== test) return null;
    if (pinned.arm !== 'excluded') return pinned;
    const canUpgradePinned =
      spec.trafficPercent >= 100 ||
      (typeof pinned.bucket === 'number' && pinned.bucket < spec.trafficPercent);
    if (!canUpgradePinned) return pinned;
  }

  const prior = readAssignment(storage, now);
  // 跨实验互斥：若浏览器已持有另一有效激活实验的分配，则不进入当前实验
  if (prior) {
    if (prior.test !== test) {
      pinnedDocumentAssignment = prior;
      return null;
    }
    if (prior.arm !== 'excluded') {
      pinnedDocumentAssignment = prior;
      return prior;
    }
    // 同 runId 渐进扩量（P1-06）：原 excluded 用户若已落入新 trafficPercent 灰度桶，允许无偏入组
    const canUpgradePrior =
      spec.trafficPercent >= 100 ||
      (typeof prior.bucket === 'number' && prior.bucket < spec.trafficPercent);
    if (!canUpgradePrior) {
      pinnedDocumentAssignment = prior;
      return prior;
    }
    const upgradedArm: AssignmentArm =
      Math.random() < 1 - spec.variantRatio ? 'control' : 'variant';
    const upgraded: Assignment = {
      ...prior,
      arm: upgradedArm,
    };
    storage.setItem(ENTRY_TRIAL_STORAGE_KEY, JSON.stringify(upgraded));
    const converged = readAssignment(storage, now) ?? upgraded;
    pinnedDocumentAssignment = converged;
    return converged;
  }

  let arm: AssignmentArm;
  let bucket: number | undefined;
  if (spec.trafficPercent < 100) {
    bucket = Math.floor(Math.random() * 100);
    if (bucket >= spec.trafficPercent) {
      arm = 'excluded';
    } else {
      arm = Math.random() < 1 - spec.variantRatio ? 'control' : 'variant';
    }
  } else {
    arm = Math.random() < 1 - spec.variantRatio ? 'control' : 'variant';
  }

  const assignment: Assignment = {
    test,
    mode: spec.mode as TrialMode,
    runId: spec.runId,
    arm,
    expires: now + spec.ttlDays * 86_400_000,
    ...(bucket !== undefined ? { bucket } : {}),
  };
  storage.setItem(ENTRY_TRIAL_STORAGE_KEY, JSON.stringify(assignment));
  // 立即回读收敛，若并发标签页同时落盘则统一采用同一最终值并钉入文档快照
  const converged = readAssignment(storage, now) ?? assignment;
  pinnedDocumentAssignment = converged;
  return converged.test === test ? converged : null;
}

/** 跨标签页互斥锁：优先使用浏览器 Web Locks API 串行化 localStorage 分组落盘 */
export async function runWithCrossTabAssignmentLock<T>(fn: () => T): Promise<T> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    try {
      return await navigator.locks.request(ENTRY_TRIAL_STORAGE_KEY, () => fn());
    } catch {
      return fn();
    }
  }
  return fn();
}

export const RELATED_EVENTS = new Set([
  'scan_result',
  'scan_error',
  'ai_nav_click',
  'home_task_click',
  'tool_action',
  'tool_result',
  'boost_scan_done',
  'connectivity_pack_import',
  'workbench_tab_switch',
  'cli_cmd_copy',
  'cli_linkage_result',
  'exit_terminal_click',
  'error_matcher_run',
  'availability_details',
  'panel_view',
  'promo_view',
  'promo_click',
  'retest_click',
  'share_modal_open',
]);

export function trialFields(name: string): { experiment: string; arm: string } | null {
  if (!RELATED_EVENTS.has(name)) return null;
  if (runtimeConfigFailed) return null;
  const activeAny = EXPERIMENT_TEST_IDS.some((id) =>
    isSpecReadableForExistingAssignment(getActiveExperimentSpec(id)),
  );
  if (!activeAny) return null;
  const now = Date.now();
  const pinned = getPinnedDocumentAssignment(now);
  if (pinned) {
    if (pinned.arm === 'excluded') return null;
    return {
      experiment: formatExperimentKey(pinned.test, pinned.mode, pinned.runId),
      arm: pinned.arm,
    };
  }
  try {
    const choice = readAssignment(window.localStorage, now);
    if (!choice) return null;
    pinnedDocumentAssignment = choice;
    if (choice.arm === 'excluded') return null;
    return {
      experiment: formatExperimentKey(choice.test, choice.mode, choice.runId),
      arm: choice.arm,
    };
  } catch {
    return null;
  }
}
