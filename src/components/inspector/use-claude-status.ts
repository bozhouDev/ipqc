'use client';

/**
 * 共享 Claude 官方服务状态 Hook：
 * 从 ClaudeStatusCard 原样抽出请求与 120 秒轮询逻辑，让 /claude 页的「官方状态卡」和
 * 「症状分诊条」共用同一份快照，避免重复请求 /api/claude-status。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClaudeServiceStatusPayload } from '@/types/ipqc';
import { isValidClaudeStatusPayload } from './ClaudeStatusCard';

const CLAUDE_STATUS_ENDPOINT = '/api/claude-status';
const DEFAULT_STATUS_PAGE_URL = 'https://status.claude.com';
const REFRESH_INTERVAL_MS = 120_000;
const FETCH_TIMEOUT_MS = 8_000;

export interface ClaudeStatusController {
  payload: ClaudeServiceStatusPayload | null;
  isLoading: boolean;
  onRefresh: () => void;
}

export function useClaudeStatus(enabled: boolean): ClaudeStatusController {
  const [payload, setPayload] = useState<ClaudeServiceStatusPayload | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const inFlightRef = useRef<AbortController | null>(null);

  const fetchStatus = useCallback(async () => {
    inFlightRef.current?.abort();
    const controller = new AbortController();
    inFlightRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    setIsLoading(true);
    try {
      const res = await fetch(CLAUDE_STATUS_ENDPOINT, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        setPayload({
          ok: false,
          sourceUrl: DEFAULT_STATUS_PAGE_URL,
          fetchedAt: new Date().toISOString(),
          officialUpdatedAt: null,
          indicator: null,
          description: null,
          components: [],
          incidents: [],
          maintenances: [],
          cached: false,
          error: `HTTP ${res.status}`,
        });
        return;
      }
      const data: unknown = await res.json();
      if (isValidClaudeStatusPayload(data)) {
        setPayload(data);
      } else {
        setPayload({
          ok: false,
          sourceUrl: DEFAULT_STATUS_PAGE_URL,
          fetchedAt: new Date().toISOString(),
          officialUpdatedAt: null,
          indicator: null,
          description: null,
          components: [],
          incidents: [],
          maintenances: [],
          cached: false,
          error: 'invalid_payload',
        });
      }
    } catch {
      if (controller.signal.aborted && inFlightRef.current !== controller) {
        return;
      }
      setPayload({
        ok: false,
        sourceUrl: DEFAULT_STATUS_PAGE_URL,
        fetchedAt: new Date().toISOString(),
        officialUpdatedAt: null,
        indicator: null,
        description: null,
        components: [],
        incidents: [],
        maintenances: [],
        cached: false,
        error: 'fetch_failed',
      });
    } finally {
      clearTimeout(timeoutId);
      if (inFlightRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void fetchStatus();
    const intervalId = setInterval(() => {
      void fetchStatus();
    }, REFRESH_INTERVAL_MS);

    return () => {
      clearInterval(intervalId);
      inFlightRef.current?.abort();
    };
  }, [enabled, fetchStatus]);

  const onRefresh = useCallback(() => {
    void fetchStatus();
  }, [fetchStatus]);

  return { payload, isLoading, onRefresh };
}
