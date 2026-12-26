import type { EffectiveBaselineResult, readHistoryState } from '@/lib/probes/history';
import { compareSnapshots, earlierChecks, isFreshPair, snapshot } from './comparison';
import type { FullScanState, HistoryEntry } from '@/types/ipqc';

// 已保存的自检只传回执。清空记录、其他标签页写入或站内恢复缓存后，不能拿旧结果冒充本次。
export type HistoryRound =
  | 'running' | 'cached' | 'lookup' | 'incomplete' | 'unavailable'
  | { kind: 'saved'; id: string; timestamp: string }
  | { kind: 'paused'; entry: HistoryEntry };

export function historyRound(state: FullScanState, cached: boolean, profile: 'home' | 'ai'): HistoryRound {
  if (state.mode !== 'self') return 'lookup';
  if (cached) return 'cached';
  if (state.phase !== 'complete' && state.phase !== 'error') return 'running';
  if (state.phase === 'error' || !state.completedAt || state.error || state.reportFailure ||
    !state.ipReport || state.ipReport.isPrivate || state.ipReport.dataFreshness?.degraded) return 'incomplete';
  const record = state.localRecord;
  if (record?.status === 'saved') return { kind: 'saved', id: record.id, timestamp: state.completedAt };
  if (record?.status === 'unavailable') return 'unavailable';
  if (record?.status === 'paused') {
    const entry = snapshot(state, profile);
    if (entry) return { kind: 'paused', entry };
  }
  return 'incomplete';
}

export type LocalHistory = ReturnType<typeof readHistoryState> & {
  baseline: EffectiveBaselineResult;
  damagedPin: boolean;
};

export function historyReview(data: LocalHistory, round: HistoryRound | null, selectedId?: string) {
  const { baseline, entries, status } = data;
  const paused = status === 'paused';
  const readable = !data.damagedPin && status !== 'unavailable';
  const saved = typeof round === 'object' && round?.kind === 'saved'
    ? entries.find((e) => e.id === round.id && e.timestamp === round.timestamp) : null;
  const unsaved = typeof round === 'object' && round?.kind === 'paused' ? round.entry : null;
  // 无检测的页面允许回看最近一次留档，界面明确标为「最近一次」。
  const current = round === null ? entries[0] ?? null : saved ?? unsaved ?? null;
  const fixed = baseline.kind === 'manual' ? baseline.entry : null;
  const prior = current ? earlierChecks(entries, current) : [];
  const pin = baseline.entry;
  const compatiblePin = pin && current && isFreshPair(pin, current) &&
    (!pin.comparisonProfile || !current.comparisonProfile || pin.comparisonProfile === current.comparisonProfile)
    ? pin : null;
  const choices = compatiblePin && !prior.some((e) => e.id === compatiblePin.id)
    ? [compatiblePin, ...prior] : prior;
  const selected = choices.find((e) => e.id === selectedId);
  const automatic = compatiblePin ?? (paused || unsaved ? null : prior[0] ?? null);
  const before = readable ? selected ?? automatic : null;
  const source = before && before.id === compatiblePin?.id
    ? baseline.kind === 'manual' ? '固定对照' : '自动对照'
    : before && before.id !== prior[0]?.id ? '所选记录' : '上次';
  const rows = before && current ? compareSnapshots(before, current) : [];
  const changed = rows.filter((r) => r.changed === true).length;
  const unchanged = rows.filter((r) => r.changed === false).length;
  return {
    before, current, fixed, readable, paused, choices, source, rows, changed, unchanged,
    unknown: rows.length - changed - unchanged,
    usingPin: Boolean(before && before.id === compatiblePin?.id),
    temporary: Boolean(selected && selected.id !== automatic?.id),
    canPinCurrent: readable && Boolean(current && (!unsaved || paused || fixed?.id === current.id)),
  };
}

export type HistoryReview = ReturnType<typeof historyReview>;
