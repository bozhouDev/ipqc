/**
 * 本地检测历史记录（localStorage）、前后对比 diff 与回访指标
 * 隐私原则：历史记录仅存于用户浏览器本地，绝不上传至服务器。
 *
 * P1 升级：
 * - 持久化维度摘要（webrtcHasExtraIp、hasSplitEgress、ipTypeLabel、countryName）；
 * - computeHistoryDiff 明确标注 baselineLabel（「对比上一个不同出口」/「对比上一次检测」），
 *   并产出 1–2 项真实可证的 dimensionChanges（旧记录缺失该字段时跳过，绝不臆测）。
 */

import { SCORING_MODEL_VERSION } from '@/lib/scoring/rules-metadata';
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
export const MAX_HISTORY_ENTRIES = 30;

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
    typeof candidate.ip === 'string' &&
    typeof candidate.grade === 'string' &&
    typeof candidate.ipType === 'string'
  );
}

/**
 * 读取本地历史记录（按时间倒序，最新在前）
 */
export function loadHistory(storage: StorageLike | null = getDefaultStorage()): HistoryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidHistoryEntry)
      .map((entry) =>
        (entry.ipTypeLabel as unknown) === '骨干网 · 非家宽'
          ? { ...entry, ipTypeLabel: '骨干网' as const }
          : entry,
      )
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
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
 * 若 2 分钟内重复检测同一个 IP 且分数完全一致，则合并更新最新条目（保留更完整的维度摘要）。
 */
export function saveHistoryEntry(
  entry: HistoryEntry,
  storage: StorageLike | null = getDefaultStorage(),
): HistoryEntry[] {
  const existing = loadHistory(storage);
  const latest = existing[0];
  let next: HistoryEntry[];

  const latestTs = latest ? Date.parse(latest.timestamp) : NaN;
  const currentTs = Date.parse(entry.timestamp);
  const isDuplicateBurst =
    latest &&
    latest.ip === entry.ip &&
    latest.score === entry.score &&
    !Number.isNaN(latestTs) &&
    !Number.isNaN(currentTs) &&
    Math.abs(currentTs - latestTs) < 2 * 60 * 1000;

  if (isDuplicateBurst) {
    next = [{ ...latest, ...entry, id: latest.id }, ...existing.slice(1)];
  } else {
    next = [entry, ...existing].slice(0, MAX_HISTORY_ENTRIES);
  }

  if (storage) {
    try {
      storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // 隐私模式或配额溢出时静默降级
    }
  }
  return next;
}

export function readBaseline(storage: StorageLike | null = getDefaultStorage()): HistoryEntry | null {
  try {
    const value: unknown = JSON.parse(storage?.getItem(BASELINE_STORAGE_KEY) ?? 'null');
    return isValidHistoryEntry(value) && Number.isFinite(Date.parse(value.timestamp)) ? value : null;
  } catch { return null; }
}

export function setBaseline(entry: HistoryEntry | null, storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    if (entry) storage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(entry));
    else storage.removeItem(BASELINE_STORAGE_KEY);
    return true;
  } catch { return false; }
}

export function clearHistory(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(HISTORY_STORAGE_KEY);
    storage.removeItem(BASELINE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * 计算与基线历史记录的前后对比 diff（严格只比较新旧记录均具备的真实维度，旧记录缺字段时绝不瞎猜）
 */
export function computeHistoryDiff(
  current: HistoryEntry,
  previous: HistoryEntry | null | undefined,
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

  const baselineLabel = ipChanged ? '对比上一个不同出口' : '对比上一次检测';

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

  let summary: string;
  if (scoreDelta !== null && previous.score !== null && current.score !== null) {
    const sign = scoreDelta > 0 ? `+${scoreDelta}` : `${scoreDelta}`;
    if (ipChanged) {
      const scorePart =
        scoreDelta === 0
          ? `纯净度持平（${current.score} 分）`
          : `纯净度 ${previous.score} → ${current.score} 分 (${sign})`;
      summary = `${baselineLabel}：${scorePart}${topChanges.length ? ` · ${topChanges.join(' · ')}` : ''}`;
    } else if (scoreDelta === 0) {
      summary = `${baselineLabel}：IP 未变化，纯净度持平（${current.score} 分）`;
    } else {
      summary = `${baselineLabel}：${previous.score} 分 → ${current.score} 分 (${sign})`;
    }
  } else if (ipChanged) {
    summary = `${baselineLabel}：出口已切换${topChanges.length ? `（${topChanges.join(' · ')}）` : ''}`;
  } else if (topChanges.length > 0) {
    summary = `${baselineLabel}：${topChanges.join(' · ')}`;
  } else {
    summary = `${baselineLabel}：暂无明显变化`;
  }

  if (modelVersionChanged) {
    summary = `${summary} · 评分规则已更新，分差可能来自规则调整`;
  }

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
