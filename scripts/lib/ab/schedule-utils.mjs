/**
 * Asia/Shanghai 3 小时计划窗口对齐、连续水位推进与修订版本号计算（回应 P1-09）。
 */

import fs from 'node:fs';

const THREE_HOURS_MS = 3 * 3_600_000;

// 将任意时间向下对齐到 Asia/Shanghai 的每 3 小时第 55 分（00:55 / 03:55 / ... / 21:55）计划触发点
export function floorToScheduledSlotUtc8(nowMs) {
  const offsetMs = 8 * 3_600_000;
  const localMs = nowMs + offsetMs;
  const d = new Date(localMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();

  let slotHour = Math.floor(hour / 3) * 3;
  if (hour % 3 === 0 && minute < 55) {
    slotHour -= 3;
  }
  const slotLocalMs = Date.UTC(year, month, day, slotHour, 55, 0, 0);
  return slotLocalMs - offsetMs;
}

/** 格式化计划窗口幂等键（Asia/Shanghai：YYYY-MM-DD-HHmm） */
export function formatWindowKeyUtc8(ms) {
  const offsetMs = 8 * 3_600_000;
  const d = new Date(ms + offsetMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

/**
 * 列出上次已完成连续水位之后到当前计划窗之间的全部待跑窗口（回应 P1-09）：
 * - 若当前计划窗已完成（lastCompletedSlotMs >= currentSlotMs）且未显式传入 allowRevise，则返回空数组（禁止无故生成 r2）
 * - 若历史上尚未有已完成快照，则从 T0 之后的第一个计划槽位连续补齐至 currentSlotMs
 *
 * @param {number | null | undefined} lastCompletedSlotMs
 * @param {number} currentSlotMs
 * @param {number} t0Ms
 * @param {{ allowRevise?: boolean; completedWindowKeys?: Set<string> | null }} [options]
 */
export function listScheduledWindowsToRun(
  lastCompletedSlotMs,
  currentSlotMs,
  t0Ms,
  { allowRevise = false, completedWindowKeys = null } = {},
) {
  if (!Number.isFinite(currentSlotMs)) return [];
  const skipDone = (slots) => {
    if (allowRevise || !completedWindowKeys || completedWindowKeys.size === 0) return slots;
    return slots.filter((s) => !completedWindowKeys.has(formatWindowKeyUtc8(s)));
  };
  if (typeof lastCompletedSlotMs === 'number' && Number.isFinite(lastCompletedSlotMs)) {
    if (lastCompletedSlotMs >= currentSlotMs) {
      return allowRevise ? [currentSlotMs] : [];
    }
    const slots = [];
    for (let s = lastCompletedSlotMs + THREE_HOURS_MS; s <= currentSlotMs; s += THREE_HOURS_MS) {
      if (s > t0Ms) slots.push(s);
    }
    return skipDone(slots);
  }
  const firstSlot = floorToScheduledSlotUtc8(t0Ms);
  const startSlot = firstSlot > t0Ms ? firstSlot : firstSlot + THREE_HOURS_MS;
  if (startSlot > currentSlotMs) {
    return currentSlotMs > t0Ms ? skipDone([currentSlotMs]) : [];
  }
  const slots = [];
  for (let s = startSlot; s <= currentSlotMs; s += THREE_HOURS_MS) {
    slots.push(s);
  }
  return skipDone(slots);
}

/** 寻找该计划窗口的下一个修订号（r1, r2, ...，不覆盖已有修订版） */
export function nextRevisionNumber(reportsDir, windowKey) {
  if (!fs.existsSync(reportsDir)) return 1;
  const files = fs.readdirSync(reportsDir);
  let maxRev = 0;
  const re = new RegExp(`^${windowKey}-r(\\d+)\\.json$`);
  for (const f of files) {
    const m = f.match(re);
    if (m) maxRev = Math.max(maxRev, Number(m[1]));
  }
  return maxRev + 1;
}

export const MAX_REQUEST_BUDGET = 150;

/** 严格限制单轮请求预算上限 <= 150（回应第五节预算审查） */
export function parseBudgetArg(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return MAX_REQUEST_BUDGET;
  return Math.min(MAX_REQUEST_BUDGET, Math.max(10, Math.floor(n)));
}

/**
 * 判断一条历史快照是否已“数据完整归档”（可推进连续水位并跳过自动重跑）：
 * - runStatus === 'OK'：已完成；
 * - runStatus === 'GATE_FAIL' 且显式记录 dataIntegrityOk === true：数据对账已 100% 完整，只是实验本身命中历史 SRM/附着告警，
 *   继续原地重跑不会改变历史结果，必须推进水位避免卡死并耗尽后续窗口预算；
 * - BACKFILL_PENDING 或 dataIntegrityOk !== true 的 GATE_FAIL：数据未完整，仍需补跑。
 */
export function isArchivedCompleteSnapshot(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.runStatus === 'OK') return true;
  return s.runStatus === 'GATE_FAIL' && s.dataIntegrityOk === true;
}

/**
 * 计算真正的连续完成水位（回应 P1-R2-02）：
 * - 绝不跳过数据未完整的失败窗口（如 BACKFILL_PENDING 或对账失败）
 * - 数据已 100% 完整但实验自身为历史 GATE_FAIL（dataIntegrityOk === true）的窗口正常推进水位，不原地死循环重跑
 * - 绝不因手工修订较早历史窗口成功而导致水位回退
 */
export function computeContiguousWatermarkMs(registry, t0Ms) {
  const okSlots = new Set(
    (registry?.snapshots ?? [])
      .filter((s) => isArchivedCompleteSnapshot(s) && Number.isFinite(Number(s.scheduledRunMs)))
      .map((s) => Number(s.scheduledRunMs)),
  );
  const rawStored = registry?.contiguousCompletedWatermarkMs;
  const storedWatermark =
    typeof rawStored === 'number' && Number.isFinite(rawStored) && rawStored > 0
      ? rawStored
      : null;

  if (okSlots.size === 0) return storedWatermark;

  const firstExpectedBase = floorToScheduledSlotUtc8(t0Ms);
  const firstExpectedSlot =
    firstExpectedBase > t0Ms ? firstExpectedBase : firstExpectedBase + THREE_HOURS_MS;

  let cursor = storedWatermark !== null ? storedWatermark : firstExpectedSlot - THREE_HOURS_MS;
  while (okSlots.has(cursor + THREE_HOURS_MS)) {
    cursor += THREE_HOURS_MS;
  }

  if (storedWatermark !== null) {
    return Math.max(storedWatermark, cursor);
  }
  return cursor >= firstExpectedSlot ? cursor : null;
}

/** 同一轮跨 cohortScope 共享原始 Umami 查询缓存（回应第五节多 scope 预算审查） */
export function createRunMemoizedClient(baseClient) {
  const rangeCache = new Map();
  const countCache = new Map();
  return {
    ...baseClient,
    async getExactEventCount(eventName, startMs, endExclusiveMs) {
      const key = `${eventName}|${startMs}|${endExclusiveMs}`;
      if (countCache.has(key)) return countCache.get(key);
      const res = await baseClient.getExactEventCount(eventName, startMs, endExclusiveMs);
      if (res.ok) countCache.set(key, res);
      return res;
    },
    async fetchReconciledEventsRange(eventName, startMs, endExclusiveMs, pageSize) {
      const key = `${eventName}|${startMs}|${endExclusiveMs}|${pageSize ?? 200}`;
      if (rangeCache.has(key)) return rangeCache.get(key);
      const res = await baseClient.fetchReconciledEventsRange(
        eventName,
        startMs,
        endExclusiveMs,
        pageSize,
      );
      if (res.ok) rangeCache.set(key, res);
      return res;
    },
  };
}
