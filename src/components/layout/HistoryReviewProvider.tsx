'use client';

import {
  createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode,
} from 'react';
import { getActiveExperimentSpec, subscribeActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import { OPT_OUT_STORAGE_KEY } from '@/lib/analytics/opt-out';
import {
  getAllowedAutoBaselineExpKeys, getSafeLocalStorage, RETENTION_COHORT_STORAGE_KEY,
  subscribeRetentionCohortChange,
} from '@/lib/analytics/retention-cohort';
import { subscribeRuntimeExperimentsState } from '@/lib/analytics/runtime-experiments';
import {
  AUTO_BASELINE_DISABLED_KEY, AUTO_BASELINE_STORAGE_KEY, BASELINE_STORAGE_KEY, HISTORY_STORAGE_KEY,
  readBaselineStatus, readEffectiveBaseline, readHistoryState,
} from '@/lib/probes/history';
import { historyRound, type HistoryRound, type LocalHistory } from '@/lib/tools/history-review';
import type { FullScanState } from '@/types/ipqc';
import { useUi } from './ToastProvider';

const keys = [HISTORY_STORAGE_KEY, BASELINE_STORAGE_KEY, AUTO_BASELINE_STORAGE_KEY,
  AUTO_BASELINE_DISABLED_KEY, RETENTION_COHORT_STORAGE_KEY, OPT_OUT_STORAGE_KEY];

export function readLocalHistory(): LocalHistory {
  const storage = getSafeLocalStorage();
  const allowedAutoExpKeys = getAllowedAutoBaselineExpKeys(getActiveExperimentSpec('home_baseline'), storage);
  return {
    ...readHistoryState(storage),
    baseline: readEffectiveBaseline({ storage, allowedAutoExpKeys }),
    damagedPin: readBaselineStatus(storage).status === 'corrupt_or_unreadable',
  };
}

const HistoryContext = createContext<{
  round: HistoryRound | null;
  setRound: (round: HistoryRound | null) => void;
  data: LocalHistory | null;
} | null>(null);

export function HistoryReviewProvider({ children }: { children: ReactNode }) {
  const { historyOpen, historyVersion } = useUi();
  const [round, setRound] = useState<HistoryRound | null>(null);
  const [data, setData] = useState<LocalHistory | null>(null);
  const active = historyOpen || (round !== null && typeof round === 'object');

  useLayoutEffect(() => {
    if (!active) {
      setData(null);
      return;
    }
    const sync = () => setData(readLocalHistory());
    function onStorage(event: StorageEvent) {
      if (!event.key || keys.includes(event.key)) sync();
    }
    sync();
    const config = subscribeActiveRuntimeConfig(sync);
    const experiments = subscribeRuntimeExperimentsState(sync);
    const cohort = subscribeRetentionCohortChange(sync);
    window.addEventListener('storage', onStorage);
    return () => {
      config();
      experiments();
      cohort();
      window.removeEventListener('storage', onStorage);
    };
  }, [active, round, historyVersion]);

  return <HistoryContext.Provider value={{ data, round, setRound }}>{children}</HistoryContext.Provider>;
}

export function useHistoryReview() {
  return useContext(HistoryContext);
}

export function useHistoryRound(state: FullScanState, cached: boolean, profile: 'home' | 'ai' = 'home') {
  const setRound = useHistoryReview()?.setRound;
  const round = useMemo(() => historyRound(state, cached, profile), [state, cached, profile]);
  useLayoutEffect(() => {
    setRound?.(round);
    return () => setRound?.(null);
  }, [round, setRound]);
}
