'use client';

/**
 * React Hook 封装：供 @frontend 在首页、/claude、/chatgpt、/gemini 直接一行接入全维流式检测
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiPlatformKey,
  CliLinkageFeedback,
  FullScanState,
  HistoryEntry,
} from '@/types/ipqc';
import {
  clearHistory,
  getRevisitMetrics,
  loadHistory,
  type RevisitMetrics,
} from './history';
import {
  createInitialScanState,
  createScanOrchestrator,
  type ScanOrchestrator,
  type ScanRunOptions,
} from './orchestrator';

export interface UseIpqcScanOptions {
  /** 初始指定查询 IP（如来自 URL `/?ip=45.76.1.1`），不传则自动执行当前出口全检 */
  initialLookupIp?: string | null;
  /** 挂载后是否自动开始检测，默认 true */
  autoStart?: boolean;
  /** 可选传递给 startSelfScan 的控制参数 */
  scanOptions?: ScanRunOptions;
}

export interface UseIpqcScanResult {
  state: FullScanState;
  history: HistoryEntry[];
  revisitMetrics: RevisitMetrics;
  startSelfScan: (opts?: ScanRunOptions) => Promise<FullScanState>;
  lookupIp: (ip: string, opts?: { refresh?: boolean }) => Promise<FullScanState>;
  rescan: (opts?: ScanRunOptions) => Promise<FullScanState>;
  updateCliLinkage: (
    platform: AiPlatformKey,
    feedback: CliLinkageFeedback,
  ) => FullScanState;
  clearPlatformStability: (platform?: AiPlatformKey) => FullScanState;
  clearLocalHistory: () => void;
  abort: () => void;
}

export function useIpqcScan(options: UseIpqcScanOptions = {}): UseIpqcScanResult {
  const { initialLookupIp = null, autoStart = true } = options;
  const initialMode = initialLookupIp ? 'lookup' : 'self';

  const [state, setState] = useState<FullScanState>(() =>
    createInitialScanState(initialMode, initialLookupIp),
  );
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [revisitMetrics, setRevisitMetrics] = useState<RevisitMetrics>({
    has_history: false,
    days_since_last: null,
    total_scans: 0,
  });

  const orchestratorRef = useRef<ScanOrchestrator | null>(null);
  const scanOptionsRef = useRef<ScanRunOptions | undefined>(options.scanOptions);
  scanOptionsRef.current = options.scanOptions;

  const refreshHistoryFromStorage = useCallback(() => {
    setHistory(loadHistory());
    setRevisitMetrics(getRevisitMetrics());
  }, []);

  if (!orchestratorRef.current) {
    orchestratorRef.current = createScanOrchestrator({
      onUpdate: (nextState) => {
        setState(nextState);
        if (nextState.phase === 'complete') {
          setHistory(loadHistory());
          setRevisitMetrics(getRevisitMetrics());
        }
      },
    });
  }

  useEffect(() => {
    refreshHistoryFromStorage();
    const orch = orchestratorRef.current;
    if (!orch) return;

    if (autoStart) {
      if (initialLookupIp) {
        void orch.lookupIp(initialLookupIp);
      } else {
        void orch.startSelfScan(scanOptionsRef.current);
      }
    }

    return () => {
      orch.abort();
    };
  }, [autoStart, initialLookupIp, refreshHistoryFromStorage]);

  const startSelfScan = useCallback(async (opts?: ScanRunOptions) => {
    const orch = orchestratorRef.current!;
    const mergedOpts =
      scanOptionsRef.current || opts ? { ...scanOptionsRef.current, ...opts } : undefined;
    const result = await orch.startSelfScan(mergedOpts);
    refreshHistoryFromStorage();
    return result;
  }, [refreshHistoryFromStorage]);

  const lookupIp = useCallback(async (ip: string, opts?: { refresh?: boolean }) => {
    const orch = orchestratorRef.current!;
    return orch.lookupIp(ip, opts);
  }, []);

  const rescan = useCallback(async (opts?: ScanRunOptions) => {
    const orch = orchestratorRef.current!;
    const mergedOpts =
      scanOptionsRef.current || opts ? { ...scanOptionsRef.current, ...opts } : undefined;
    const result = await orch.rescan(mergedOpts);
    refreshHistoryFromStorage();
    return result;
  }, [refreshHistoryFromStorage]);

  const updateCliLinkage = useCallback(
    (platform: AiPlatformKey, feedback: CliLinkageFeedback) => {
      const orch = orchestratorRef.current!;
      return orch.updateCliLinkage(platform, feedback);
    },
    [],
  );

  const clearPlatformStability = useCallback((platform?: AiPlatformKey) => {
    const orch = orchestratorRef.current!;
    return orch.clearPlatformStability(platform);
  }, []);

  const clearLocalHistory = useCallback(() => {
    clearHistory();
    refreshHistoryFromStorage();
  }, [refreshHistoryFromStorage]);

  const abort = useCallback(() => {
    orchestratorRef.current?.abort();
  }, []);

  return {
    state,
    history,
    revisitMetrics,
    startSelfScan,
    lookupIp,
    rescan,
    updateCliLinkage,
    clearPlatformStability,
    clearLocalHistory,
    abort,
  };
}
