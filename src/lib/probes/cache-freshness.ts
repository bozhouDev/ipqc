/**
 * Pure formatting helpers for scan completion age & 10-minute session cache freshness.
 */

function toElapsedMinutes(completedAtMs: number, nowMs: number): number | null {
  if (!Number.isFinite(completedAtMs) || !Number.isFinite(nowMs)) {
    return null;
  }
  const diffMs = Math.max(0, nowMs - completedAtMs);
  return Math.floor(diffMs / 60_000);
}

export function formatCompletedAgeZh(
  completedAtMs: number,
  nowMs: number,
  restoredFromCache: boolean,
): string {
  const mins = toElapsedMinutes(completedAtMs, nowMs);
  if (mins === null || mins < 1) {
    return restoredFromCache ? '上次检测 · 刚刚' : '检测完成 · 刚刚';
  }
  return `上次检测 · ${mins} 分钟前`;
}

export function formatCompletedAgeEn(
  completedAtMs: number,
  nowMs: number,
  restoredFromCache: boolean,
): string {
  const mins = toElapsedMinutes(completedAtMs, nowMs);
  if (mins === null || mins < 1) {
    return restoredFromCache ? 'Last checked · just now' : 'Scan complete · just now';
  }
  return `Last checked · ${mins} min ago`;
}
