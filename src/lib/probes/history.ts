/**
 * 本地检测历史记录（localStorage）、前后对比 diff 与回访指标
 * 隐私原则：历史记录仅存于用户浏览器本地，绝不上传至服务器。
 *
 * P1 升级：
 * - 持久化维度摘要（webrtcHasExtraIp、hasSplitEgress、ipTypeLabel、countryName）；
 * - computeHistoryDiff 明确标注 baselineLabel（「对比上一个不同出口」/「对比上一次检测」），
 *   并产出 1–2 项真实可证的 dimensionChanges（旧记录缺失该字段时跳过，绝不臆测）。
 */

import { clearLocalExitObservationState } from '@/lib/analytics/exit-observation-store';
import { SCORING_MODEL_VERSION } from '@/lib/scoring/rules-metadata';
import { isPublicIp } from './utils';
import type {
  FullScanState,
  HistoryDiff,
  HistoryEntry,
  IpReport,
  PlatformStatus,
  ProbeStatus,
} from '@/types/ipqc';

export const HISTORY_STORAGE_KEY = 'ipqc:history:v1';
export const BASELINE_STORAGE_KEY = 'ipqc:normal:v1';
export const AUTO_BASELINE_STORAGE_KEY = 'ipqc:auto-baseline:v1';
export const AUTO_BASELINE_DISABLED_KEY = 'ipqc:auto-baseline-disabled:v1';
export const AUTO_BASELINE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_HISTORY_ENTRIES = 30;

export type BaselineReadStatus =
  | { status: 'present'; value: HistoryEntry }
  | { status: 'absent'; value: null }
  | { status: 'corrupt_or_unreadable'; value: null };

export interface AutoBaselineRecord {
  entry: HistoryEntry;
  savedAtMs: number;
  expKey: string;
  savedDay: string;
}

export interface EffectiveBaselineResult {
  kind: 'manual' | 'auto' | 'none';
  entry: HistoryEntry | null;
  savedDay?: string;
  expKey?: string;
}

const historyClearListeners = new Set<(storage: StorageLike | null) => boolean | void>();

/** 允许留存队列模块注册 clearHistory 联动清理钩子（避免循环依赖） */
export function registerHistoryClearListener(
  listener: (storage: StorageLike | null) => boolean | void,
): () => void {
  historyClearListeners.add(listener);
  return () => {
    historyClearListeners.delete(listener);
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidHistoryEntry(item: unknown): item is HistoryEntry {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.timestamp === 'string' &&
    typeof candidate.ip === 'string' && isPublicIp(candidate.ip) &&
    (candidate.score == null || (typeof candidate.score === 'number' && Number.isFinite(candidate.score))) &&
    (candidate.ipTypeLabel == null || typeof candidate.ipTypeLabel === 'string') &&
    (candidate.countryName == null || typeof candidate.countryName === 'string') &&
    (candidate.countryCode == null || typeof candidate.countryCode === 'string') &&
    (candidate.asnOrg == null || typeof candidate.asnOrg === 'string') &&
    (candidate.modelVersion == null || typeof candidate.modelVersion === 'string') &&
    (candidate.comparisonProfile == null || candidate.comparisonProfile === 'home' || candidate.comparisonProfile === 'ai') &&
    typeof candidate.grade === 'string' &&
    typeof candidate.ipType === 'string'
  );
}

/**
 * 读取本地历史记录（按时间倒序，最新在前）
 */
export function readHistoryState(storage: StorageLike | null = getDefaultStorage()): {
  status: 'enabled' | 'paused' | 'unavailable';
  entries: HistoryEntry[];
} {
  if (!storage) return { status: 'unavailable', entries: [] };
  try {
    const status = storage.getItem(AUTO_BASELINE_DISABLED_KEY) === '1' ? 'paused' : 'enabled';
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    if (raw === null) return { status, entries: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { status: 'unavailable', entries: [] };
    const entries = parsed
      .filter(isValidHistoryEntry)
      .filter((entry) => Number.isFinite(Date.parse(entry.timestamp)))
      .map((entry) =>
        (entry.ipTypeLabel as unknown) === '骨干网 · 非家宽'
          ? { ...entry, ipTypeLabel: '骨干网' as const }
          : entry,
      )
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .slice(0, MAX_HISTORY_ENTRIES);
    return { status, entries };
  } catch {
    return { status: 'unavailable', entries: [] };
  }
}

// 空数组与不可读、被过滤的历史不同。只在判断首份留档时读取，绝不为统计重写记录。
export function hasEmptyHistory(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    return (raw === null || /^\s*\[\s*\]\s*$/.test(raw)) &&
      storage.getItem(BASELINE_STORAGE_KEY) === null &&
      storage.getItem(AUTO_BASELINE_STORAGE_KEY) === null;
  } catch {
    return false;
  }
}

export function loadHistory(storage: StorageLike | null = getDefaultStorage()): HistoryEntry[] {
  return readHistoryState(storage).entries;
}

/**
 * 从当前扫描结果构造一条可持久化的历史记录（含维度摘要）
 */
export function createHistoryEntry(
  ipReport: IpReport,
  options?: {
    envStatus?: ProbeStatus;
    claudeStatus?: PlatformStatus;
    webrtcHasExtraIp?: boolean;
    hasSplitEgress?: boolean;
    timestamp?: string;
    id?: string;
  },
): HistoryEntry {
  const timestamp = options?.timestamp ?? new Date().toISOString();
  const id =
    options?.id ??
    `scan_${Date.parse(timestamp) || Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
    timestamp,
    ip: ipReport.ip,
    score: ipReport.score.value,
    grade: ipReport.score.grade,
    ipType: ipReport.ipType,
    ipTypeLabel: ipReport.ipTypeLabel,
    countryCode: ipReport.geo.primary.countryCode,
    countryName: ipReport.geo.primary.countryName,
    asn: ipReport.asn.asn,
    asnOrg: ipReport.asn.org,
    modelVersion: ipReport.score.modelVersion ?? SCORING_MODEL_VERSION,
    envStatus: options?.envStatus,
    claudeStatus: options?.claudeStatus,
    ...(typeof options?.webrtcHasExtraIp === 'boolean'
      ? { webrtcHasExtraIp: options.webrtcHasExtraIp }
      : {}),
    ...(typeof options?.hasSplitEgress === 'boolean'
      ? { hasSplitEgress: options.hasSplitEgress }
      : {}),
  };
}

export function createHistoryEntryFromScan(state: FullScanState): HistoryEntry | null {
  if (!state.ipReport) return null;
  const webrtcHasExtraIp = state.webrtc?.data
    ? state.webrtc.data.leakedIps.length > 0
    : undefined;
  const hasSplitEgress = state.egress?.data
    ? state.egress.data.splitRoutingDetected
    : undefined;

  return createHistoryEntry(state.ipReport, {
    envStatus: state.environment?.status,
    claudeStatus: state.platforms.claude?.status,
    webrtcHasExtraIp,
    hasSplitEgress,
    timestamp: state.completedAt ?? state.startedAt ?? new Date().toISOString(),
  });
}

/**
 * 保存新记录到本地历史。
 * 同一轮重复回调只保存一次。完整自检即便 IP 和分数相同，DNS、分流也可能改变。
 * 仅无档位标记的旧摘要保留原两分钟合并规则。
 */
export function saveHistoryEntry(
  entry: HistoryEntry,
  storage: StorageLike | null = getDefaultStorage(),
): HistoryEntry[] {
  const { entries: existing, status } = readHistoryState(storage);
  if (!storage || status !== 'enabled' || !Number.isFinite(Date.parse(entry.timestamp))) return existing;
  if (existing.some((row) => row.id === entry.id ||
    (row.timestamp === entry.timestamp && row.ip === entry.ip && row.comparisonProfile === entry.comparisonProfile))) {
    return existing;
  }
  const latest = existing[0];
  let next: HistoryEntry[];

  const latestTs = latest ? Date.parse(latest.timestamp) : NaN;
  const currentTs = Date.parse(entry.timestamp);
  const isDuplicateBurst =
    latest &&
    !entry.comparisonProfile && !latest.comparisonProfile &&
    latest.ip === entry.ip &&
    latest.score === entry.score &&
    !Number.isNaN(latestTs) &&
    !Number.isNaN(currentTs) &&
    Math.abs(currentTs - latestTs) < 2 * 60 * 1000;

  if (isDuplicateBurst) {
    next = [{ ...latest, ...entry, id: latest.id }, ...existing.slice(1)];
  } else {
    next = [entry, ...existing]
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .slice(0, MAX_HISTORY_ENTRIES);
  }

  try {
    storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    return loadHistory(storage);
  } catch {
    return existing;
  }
}

/**
 * 严格三态读取手动基线（闭环关口 A P0-2）：
 * 精确区分「确无基线 absent」「存在合法手动基线 present」「读取抛错或 JSON 损坏 corrupt_or_unreadable」。
 */
export function readBaselineStatus(
  storage: StorageLike | null = getDefaultStorage(),
): BaselineReadStatus {
  if (!storage) return { status: 'corrupt_or_unreadable', value: null };
  let raw: string | null;
  try {
    raw = storage.getItem(BASELINE_STORAGE_KEY);
  } catch {
    return { status: 'corrupt_or_unreadable', value: null };
  }
  // 闭环 P1-1：仅 null 视为确无基线；空字符串 '' 视为损坏值，走 fail-closed
  if (raw === null) return { status: 'absent', value: null };
  if (raw === '') return { status: 'corrupt_or_unreadable', value: null };
  try {
    const value: unknown = JSON.parse(raw);
    if (isValidHistoryEntry(value) && Number.isFinite(Date.parse(value.timestamp))) {
      return { status: 'present', value };
    }
    return { status: 'corrupt_or_unreadable', value: null };
  } catch {
    return { status: 'corrupt_or_unreadable', value: null };
  }
}

export function readBaseline(storage: StorageLike | null = getDefaultStorage()): HistoryEntry | null {
  const res = readBaselineStatus(storage);
  return res.status === 'present' ? res.value : null;
}

export function isAutoBaselineDisabled(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(AUTO_BASELINE_DISABLED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAutoBaselineDisabled(
  disabled: boolean,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (disabled) {
      storage.setItem(AUTO_BASELINE_DISABLED_KEY, '1');
      storage.removeItem(AUTO_BASELINE_STORAGE_KEY);
    } else {
      storage.removeItem(AUTO_BASELINE_DISABLED_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

function isValidAutoBaselineRecord(value: unknown): value is AutoBaselineRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    isValidHistoryEntry(r.entry) &&
    Number.isFinite(Date.parse(r.entry.timestamp)) &&
    typeof r.savedAtMs === 'number' &&
    Number.isFinite(r.savedAtMs) &&
    typeof r.expKey === 'string' &&
    r.expKey.length > 0 &&
    typeof r.savedDay === 'string' &&
    /^20\d{2}-\d{2}-\d{2}$/.test(r.savedDay)
  );
}

/**
 * 读取本机自动留作对照快照（含 30 天访问前惰性过期清理、停用状态检查与允许批次白名单校验）：
 * - 若已停用自动留档，直接返回 null；
 * - 若超过 30 天（savedAtMs + 30d <= nowMs），先惰性清理再返回 null；
 * - 若传入 allowedExpKeys（例如只允许当前活跃有效批次，排除失败/回滚/A 组/off 批次），不匹配则拒绝读取。
 */
export function readAutoBaseline(options: {
  storage?: StorageLike | null;
  nowMs?: number;
  allowedExpKeys?: readonly string[] | null;
} = {}): AutoBaselineRecord | null {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const nowMs = options.nowMs ?? Date.now();
  if (!storage) return null;
  if (isAutoBaselineDisabled(storage)) return null;
  try {
    const raw = storage.getItem(AUTO_BASELINE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidAutoBaselineRecord(parsed)) return null;
    if (parsed.savedAtMs + AUTO_BASELINE_TTL_MS <= nowMs) {
      try {
        storage.removeItem(AUTO_BASELINE_STORAGE_KEY);
      } catch {
        // ignore
      }
      return null;
    }
    if (options.allowedExpKeys !== undefined && options.allowedExpKeys !== null) {
      if (!options.allowedExpKeys.includes(parsed.expKey)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 写入本机自动留作对照快照（写入后必须回读校验成功才返回 true）：
 * - 永不覆盖已有手动基线；
 * - 若用户已停用自动留档则拒绝写入；
 * - 默认首次有效锚点不覆写（仅同批次已存在且非 overwrite 时保持旧锚点；跨批次旧值绝不静默返回 true 误报写入成功，闭环 P1-1）。
 */
export function setAutoBaseline(
  entry: HistoryEntry,
  meta: { expKey: string; savedDay: string; savedAtMs?: number; overwrite?: boolean },
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) return false;
  if (isAutoBaselineDisabled(storage)) return false;
  const manualStatus = readBaselineStatus(storage);
  if (manualStatus.status !== 'absent') return false;

  const nowMs = meta.savedAtMs ?? Date.now();
  if (!meta.overwrite) {
    const existingSameExp = readAutoBaseline({
      storage,
      nowMs,
      allowedExpKeys: [meta.expKey],
    });
    if (existingSameExp) return true;
  }

  const record: AutoBaselineRecord = {
    entry,
    savedAtMs: nowMs,
    expKey: meta.expKey,
    savedDay: meta.savedDay,
  };
  try {
    const serialized = JSON.stringify(record);
    storage.setItem(AUTO_BASELINE_STORAGE_KEY, serialized);
    const readback = storage.getItem(AUTO_BASELINE_STORAGE_KEY);
    if (!readback) return false;
    const parsed: unknown = JSON.parse(readback);
    return (
      isValidAutoBaselineRecord(parsed) &&
      parsed.entry.id === entry.id &&
      parsed.expKey === meta.expKey
    );
  } catch {
    return false;
  }
}

export function clearAutoBaseline(
  options: { disableFuture?: boolean; storage?: StorageLike | null } = {},
): boolean {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  if (!storage) return false;
  try {
    storage.removeItem(AUTO_BASELINE_STORAGE_KEY);
    if (options.disableFuture) {
      storage.setItem(AUTO_BASELINE_DISABLED_KEY, '1');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 统一读取当前生效的对照基线（供首页灰条、历史抽屉、/compare 共用，避免多处参考冲突）：
 * 优先级：手动固定基准 > 有效自动对照快照（受 allowedExpKeys 门控） > none。
 */
export function readEffectiveBaseline(options: {
  storage?: StorageLike | null;
  nowMs?: number;
  allowedAutoExpKeys?: readonly string[] | null;
} = {}): EffectiveBaselineResult {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const manual = readBaseline(storage);
  if (manual) {
    return { kind: 'manual', entry: manual };
  }
  const auto = readAutoBaseline({
    storage,
    nowMs: options.nowMs,
    allowedExpKeys: options.allowedAutoExpKeys,
  });
  if (auto) {
    return {
      kind: 'auto',
      entry: auto.entry,
      savedDay: auto.savedDay,
      expKey: auto.expKey,
    };
  }
  return { kind: 'none', entry: null };
}

export function setBaseline(entry: HistoryEntry | null, storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    if (entry) {
      if (!isValidHistoryEntry(entry) || !Number.isFinite(Date.parse(entry.timestamp))) return false;
      storage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(entry));
      if (readBaseline(storage)?.id !== entry.id) return false;
      // 转手动固定后同步清除旧自动快照，永不复活
      storage.removeItem(AUTO_BASELINE_STORAGE_KEY);
    } else {
      storage.removeItem(BASELINE_STORAGE_KEY);
      if (readBaselineStatus(storage).status !== 'absent') return false;
    }
    return true;
  } catch { return false; }
}

export function clearHistory(storage: StorageLike | null = getDefaultStorage()): boolean {
  clearLocalExitObservationState();
  let storageOk = false;
  if (storage) {
    try {
      storage.removeItem(HISTORY_STORAGE_KEY);
      storage.removeItem(BASELINE_STORAGE_KEY);
      storage.removeItem(AUTO_BASELINE_STORAGE_KEY);
      // 刻意保留 AUTO_BASELINE_DISABLED_KEY（保留用户的停用选择，闭环 P1-3）
      storageOk = [HISTORY_STORAGE_KEY, BASELINE_STORAGE_KEY, AUTO_BASELINE_STORAGE_KEY]
        .every((key) => storage.getItem(key) === null);
    } catch {
      storageOk = false;
    }
  }
  // 闭环 P1-1：先删存储释放配额再通知联动监听器写入防重入标记并刷新 UI，且不丢弃监听器失败状态
  let listenersOk = true;
  for (const listener of [...historyClearListeners]) {
    try {
      const res = listener(storage);
      if (res === false) listenersOk = false;
    } catch {
      listenersOk = false;
    }
  }
  return storageOk && listenersOk;
}

/**
 * 统一解析当前对照参考来源（闭环 P1-3：首页灰条、/compare 与 HistoryDrawer 共用同一优先级）：
 * 1. 用户手动固定（manual）
 * 2. 当前活跃实验自动留作对照（auto）
 * 3. 新版自检使用同档上一次记录；无档位的旧调用保留原不同出口回退逻辑。
 */
export function resolveComparisonReference(params: {
  current: HistoryEntry | null;
  effectiveBaseline: EffectiveBaselineResult;
  historyList: HistoryEntry[];
}): {
  kind: 'manual' | 'auto' | 'history' | 'none';
  entry: HistoryEntry | null;
  savedDay?: string;
} {
  const { current, effectiveBaseline, historyList } = params;
  if (effectiveBaseline.kind !== 'none' && effectiveBaseline.entry) {
    return {
      kind: effectiveBaseline.kind,
      entry: effectiveBaseline.entry,
      ...(effectiveBaseline.savedDay ? { savedDay: effectiveBaseline.savedDay } : {}),
    };
  }
  const prior = historyList.filter(
    (h) =>
      !current ||
      ((!current.comparisonProfile || !h.comparisonProfile || h.comparisonProfile === current.comparisonProfile) &&
        h.id !== current.id &&
        h.timestamp !== current.timestamp &&
        Date.parse(h.timestamp) < Date.parse(current.timestamp)),
  );
  if (prior.length === 0) return { kind: 'none', entry: null };
  const ref = current && !current.comparisonProfile
    ? findComparisonBaseline(prior, current.ip) ?? prior[0] : prior[0];
  return { kind: 'history', entry: ref };
}

/**
 * 计算与基线历史记录的前后对比 diff（严格只比较新旧记录均具备的真实维度，旧记录缺字段时绝不瞎猜）
 */
export function computeHistoryDiff(
  current: HistoryEntry,
  previous: HistoryEntry | null | undefined,
  options?: { baselineLabelOverride?: string },
): HistoryDiff | null {
  if (!previous) return null;

  const scoreDelta =
    current.score !== null && previous.score !== null
      ? current.score - previous.score
      : null;

  const ipChanged = current.ip !== previous.ip;
  const countryChanged =
    Boolean(current.countryCode || previous.countryCode) &&
    (current.countryCode ?? '').toUpperCase() !==
      (previous.countryCode ?? '').toUpperCase();
  const typeChanged = current.ipType !== previous.ipType;

  const prevMs = Date.parse(previous.timestamp);
  const currMs = Date.parse(current.timestamp);
  const rawDays =
    !Number.isNaN(prevMs) && !Number.isNaN(currMs) && currMs >= prevMs
      ? (currMs - prevMs) / (1000 * 60 * 60 * 24)
      : 0;
  const daysSinceLast = Number(rawDays.toFixed(2));

  const baselineLabel =
    options?.baselineLabelOverride ?? (ipChanged ? '对比上一个不同出口' : '对比上一次检测');

  // 提取 1–2 项真实可证的维度变化（仅双方字段均存在时才纳入）
  const dimensionChanges: string[] = [];

  if (typeChanged) {
    dimensionChanges.push(`类型：${previous.ipTypeLabel} → ${current.ipTypeLabel}`);
  } else if (ipChanged) {
    dimensionChanges.push(`仍为${current.ipTypeLabel}`);
  }

  if (countryChanged) {
    const prevPlace = previous.countryName || previous.countryCode || '未知';
    const currPlace = current.countryName || current.countryCode || '未知';
    dimensionChanges.push(`地区：${prevPlace} → ${currPlace}`);
  }

  if (
    typeof previous.webrtcHasExtraIp === 'boolean' &&
    typeof current.webrtcHasExtraIp === 'boolean' &&
    previous.webrtcHasExtraIp !== current.webrtcHasExtraIp
  ) {
    dimensionChanges.push(
      current.webrtcHasExtraIp
        ? '新增 WebRTC 额外公网地址'
        : 'WebRTC 额外公网地址已消失',
    );
  }

  if (
    typeof previous.hasSplitEgress === 'boolean' &&
    typeof current.hasSplitEgress === 'boolean' &&
    previous.hasSplitEgress !== current.hasSplitEgress
  ) {
    dimensionChanges.push(
      current.hasSplitEgress ? '出现多站出口分流' : '多站出口已统一',
    );
  }

  const topChanges = dimensionChanges.slice(0, 2);

  const prevVersion = previous.modelVersion?.trim() || 'v1.3';
  const currVersion = current.modelVersion?.trim() || SCORING_MODEL_VERSION;
  const modelVersionChanged = prevVersion !== currVersion;

  const parts: string[] = [];
  if (scoreDelta !== null) {
    const sign = scoreDelta > 0 ? `+${scoreDelta}` : String(scoreDelta);
    parts.push(
      scoreDelta === 0
        ? `${ipChanged ? '' : 'IP 未变化，'}纯净度持平（${current.score} 分）`
        : `纯净度 ${previous.score} → ${current.score} 分 (${sign})`,
    );
  } else if (ipChanged) {
    parts.push('出口已切换');
  }
  parts.push(...topChanges);
  if (!parts.length) parts.push('暂无明显变化');
  if (modelVersionChanged) parts.push('评分规则已更新，分差可能来自规则调整');
  const summary = `${baselineLabel}：${parts.join(' · ')}`;

  return {
    previous,
    scoreDelta,
    ipChanged,
    countryChanged,
    typeChanged,
    modelVersionChanged,
    previousModelVersion: prevVersion,
    currentModelVersion: currVersion,
    baselineLabel,
    dimensionChanges: topChanges,
    summary,
    daysSinceLast,
  };
}

/**
 * 选取最适合对比的基线记录：
 * 优先取与本次 IP 不同的最近一次（方便换节点复测对比），若历史中全是同一 IP 则取最近一次。
 */
export function findComparisonBaseline(
  history: HistoryEntry[],
  currentIp: string,
  excludeId?: string,
): HistoryEntry | null {
  const candidates = history.filter((item) => item.id !== excludeId);
  if (candidates.length === 0) return null;
  const latest = candidates[0];
  if (latest.ip !== currentIp) return latest;
  const previousDifferentIp = candidates.find((item) => item.ip !== currentIp);
  return previousDifferentIp ?? latest;
}

/**
 * 从本轮开始时读出的自检历史计算回访间隔。指定 IP 查询不写入这份历史。
 */
export function getRevisitDays(history: HistoryEntry[], startedMs: number): number | null {
  let latestMs = -Infinity;
  for (const entry of history) {
    const timestamp = Date.parse(entry.timestamp);
    if (timestamp <= startedMs && timestamp > latestMs) {
      latestMs = timestamp;
    }
  }
  return Number.isFinite(latestMs) ? (startedMs - latestMs) / (24 * 60 * 60 * 1000) : null;
}

/**
 * 为历史抽屉生成单条记录的提示徽章（仅在内部比较 modelVersion，对外文案绝不暴露版本号）。
 */
export function getHistoryEntryEnvBadges(
  entry: HistoryEntry,
  isOlderThanLatest: boolean,
  latestModelVersion: string,
): string[] {
  const entryModelVersion = entry.modelVersion?.trim() || 'v1.3';
  const isCrossVersion = isOlderThanLatest && entryModelVersion !== latestModelVersion;

  const envBadges: string[] = [];
  if (isCrossVersion) {
    envBadges.push('评分规则已更新（分差可能来自规则调整）');
  }
  if (entry.webrtcHasExtraIp === true) envBadges.push('WebRTC 见额外 IP');
  if (entry.hasSplitEgress === true) envBadges.push('多站出口不一致');
  return envBadges;
}
