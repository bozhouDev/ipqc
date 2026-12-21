'use client';

import { useEffect, useState } from 'react';
import type { ExperimentArmParams } from '@/lib/experiments/schema';
import {
  hasRecentConfirmedEnterInSession,
  isAnalyticsEnabledOnClient,
  trackEvent,
} from './client';
import {
  assignEntry,
  formatExperimentKey,
  getActiveExperimentSpec,
  isRuntimeConfigFailed,
  isSpecAllocatable,
  runWithCrossTabAssignmentLock,
  type EntryTest,
} from './entry-trial';
import {
  beginPendingEnrollment,
  endPendingEnrollment,
  loadRuntimeExperiments,
  subscribeRuntimeExperimentsState,
} from './runtime-experiments';

export interface ExperimentDecision {
  ready: boolean;
  /** 运行时配置拉取或复检失败/超时时为 true（供推广位等执行 fail-closed） */
  failed: boolean;
  enrolled: boolean;
  isVariant: boolean;
  arm: 'control' | 'variant' | 'excluded' | 'off';
  experimentKey: string | null;
  params: ExperimentArmParams;
}

export function unreadyExperimentDecision(test: EntryTest): ExperimentDecision {
  const spec = getActiveExperimentSpec(test);
  return {
    ready: false,
    failed: false,
    enrolled: false,
    isVariant: false,
    arm: 'off',
    experimentKey: null,
    params: spec.control,
  };
}

export interface ExperimentControllerOptions {
  /** 仅用于 ipsteady_promo：是否命中问题/低分场景（当 triggerMode='issue_only' 时，false 不入组不发 experiment_enter） */
  isIssueScenario?: boolean;
}

export interface ExperimentController {
  setEligible: (eligible: boolean) => void;
  getDecision: () => ExperimentDecision;
  subscribe: (listener: (decision: ExperimentDecision) => void) => () => void;
  dispose: () => void;
}

function resolveExperimentViewport(): 'mobile' | 'desktop' {
  if (typeof window === 'undefined') return 'desktop';
  if (typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop';
    } catch {
      // ignore
    }
  }
  const w = window.screen?.width;
  return typeof w === 'number' && Number.isFinite(w) && w > 0 && w <= 767 ? 'mobile' : 'desktop';
}

/**
 * 真实的实验决策状态机控制器（由 useExperiment 直接驱动，同时支持离线全链路异步时序测试）：
 * - 精确处理 eligible: false -> true（重测/首帧未完成前绝不闪出旧 control 决策，P0-05）
 * - 订阅统一运行时配置状态（60s TTL 定时复检、visibilitychange 复检、503 fail-closed 立即撤销，P0-R2-02）
 * - 联动 client.ts pendingEnrollment 屏障与 Web Locks 跨标签页收敛（P0-07 / P0-R2-04）
 */
export function createExperimentController(
  test: EntryTest,
  initialEligible = false,
  options?: ExperimentControllerOptions,
): ExperimentController {
  let eligible = initialEligible;
  let disposed = false;
  let runSeq = 0;
  let activePending = false;
  let enteredKey: string | null = null;
  let decision: ExperimentDecision = unreadyExperimentDecision(test);
  let cleanupRun: (() => void) | null = null;
  const listeners = new Set<(d: ExperimentDecision) => void>();

  const emit = (next: ExperimentDecision) => {
    decision = next;
    for (const fn of [...listeners]) {
      try {
        fn(next);
      } catch {
        // ignore
      }
    }
  };

  const finishPending = () => {
    if (!activePending) return;
    activePending = false;
    endPendingEnrollment();
  };

  const stopActiveRun = () => {
    runSeq += 1;
    if (cleanupRun) {
      cleanupRun();
      cleanupRun = null;
    }
    finishPending();
  };

  const startRun = () => {
    stopActiveRun();
    if (disposed || !eligible) {
      emit(unreadyExperimentDecision(test));
      return;
    }

    // eligible 从 false 切为 true 时，立刻回到 unready（ready: false），绝不先闪出旧 control 决策
    emit(unreadyExperimentDecision(test));

    const mySeq = runSeq;
    let evalSeq = 0;
    activePending = true;
    beginPendingEnrollment();

    const isDevLocal =
      process.env.NODE_ENV === 'development' &&
      typeof window !== 'undefined' &&
      ['localhost', '127.0.0.1'].includes(window.location.hostname);

    const needsViewportCheck = test === 'home_mobile' || test === 'claude_desktop';
    const media =
      needsViewportCheck && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 767px)')
        : null;

    const commit = (myEvalSeq: number, next: ExperimentDecision) => {
      if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible) return;
      emit(next);
    };

    const evaluate = async (loadOk: boolean) => {
      const myEvalSeq = ++evalSeq;
      if (disposed || mySeq !== runSeq || !eligible) return;
      const spec = getActiveExperimentSpec(test);

      if ((!loadOk || isRuntimeConfigFailed()) && !isDevLocal) {
        commit(myEvalSeq, {
          ready: true,
          failed: true,
          enrolled: false,
          isVariant: false,
          arm: 'off',
          experimentKey: null,
          params: spec.control,
        });
        return;
      }

      if (needsViewportCheck) {
        if (!media || (test === 'home_mobile') !== media.matches) {
          commit(myEvalSeq, {
            ready: true,
            failed: !loadOk || isRuntimeConfigFailed(),
            enrolled: false,
            isVariant: false,
            arm: 'off',
            experimentKey: null,
            params: spec.control,
          });
          return;
        }
      }

      if (isDevLocal) {
        const preview = new URLSearchParams(window.location.search).get('preview');
        const isVar = preview === 'variant';
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          enrolled: false,
          isVariant: isVar,
          arm: isVar ? 'variant' : 'control',
          experimentKey: null,
          params: isVar ? spec.variant : spec.control,
        });
        return;
      }

      if (
        test === 'ipsteady_promo' &&
        'triggerMode' in spec &&
        spec.triggerMode === 'issue_only' &&
        options?.isIssueScenario === false
      ) {
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          enrolled: false,
          isVariant: false,
          arm: 'off',
          experimentKey: null,
          params: spec.control,
        });
        return;
      }

      if (!isSpecAllocatable(spec) || !isAnalyticsEnabledOnClient()) {
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          enrolled: false,
          isVariant: false,
          arm: 'off',
          experimentKey: null,
          params: spec.control,
        });
        return;
      }

      try {
        // P0-R2-02：在 Web Lock 回调执行前、中、后均核对 evalSeq 与 isRuntimeConfigFailed()，
        // 彻底杜绝 503 失败后被延迟返回的旧异步分组任务覆盖并重新显示推广
        const value = await runWithCrossTabAssignmentLock(() => {
          if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible || isRuntimeConfigFailed()) {
            return null;
          }
          return assignEntry(test, window.localStorage);
        });
        if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible) return;
        if (isRuntimeConfigFailed()) {
          commit(myEvalSeq, {
            ready: true,
            failed: true,
            enrolled: false,
            isVariant: false,
            arm: 'off',
            experimentKey: null,
            params: getActiveExperimentSpec(test).control,
          });
          return;
        }
        const liveSpec = getActiveExperimentSpec(test);
        if (
          !value ||
          value.arm === 'excluded' ||
          value.runId !== liveSpec.runId ||
          value.mode !== liveSpec.mode
        ) {
          commit(myEvalSeq, {
            ready: true,
            failed: false,
            enrolled: false,
            isVariant: false,
            arm: value && value.arm === 'excluded' && value.runId === liveSpec.runId ? 'excluded' : 'off',
            experimentKey: null,
            params: liveSpec.control,
          });
          return;
        }
        const expKey = formatExperimentKey(value.test, value.mode, value.runId);
        if (enteredKey !== expKey) {
          if (!hasRecentConfirmedEnterInSession(expKey, value.arm)) {
            trackEvent('experiment_enter', {
              experiment: expKey,
              arm: value.arm,
              viewport: resolveExperimentViewport(),
            });
          }
          enteredKey = expKey;
        }
        const showVariant = value.mode === 'ab' && value.arm === 'variant';
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          enrolled: true,
          isVariant: showVariant,
          arm: value.arm,
          experimentKey: expKey,
          params: showVariant ? liveSpec.variant : liveSpec.control,
        });
      } catch {
        commit(myEvalSeq, {
          ready: true,
          failed: isRuntimeConfigFailed(),
          enrolled: false,
          isVariant: false,
          arm: 'off',
          experimentKey: null,
          params: getActiveExperimentSpec(test).control,
        });
      }
    };

    let initialDone = false;
    void loadRuntimeExperiments()
      .then((res) => {
        initialDone = true;
        return evaluate(res.ok);
      })
      .finally(() => {
        if (mySeq === runSeq) finishPending();
      });

    const onMediaChange = () => {
      void loadRuntimeExperiments().then((res) => evaluate(res.ok));
    };
    const unsubState = subscribeRuntimeExperimentsState((snap) => {
      if (!initialDone || disposed || mySeq !== runSeq) return;
      if (snap.status === 'failed') {
        void evaluate(false);
      } else if (snap.status === 'ready') {
        void evaluate(true);
      }
    });

    if (media?.addEventListener) {
      media.addEventListener('change', onMediaChange);
    }

    cleanupRun = () => {
      unsubState();
      if (media?.removeEventListener) {
        media.removeEventListener('change', onMediaChange);
      }
    };
  };

  if (eligible) {
    startRun();
  }

  return {
    setEligible(nextEligible: boolean) {
      if (disposed || nextEligible === eligible) return;
      eligible = nextEligible;
      startRun();
    },
    getDecision() {
      return eligible ? decision : unreadyExperimentDecision(test);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      stopActiveRun();
      listeners.clear();
    },
  };
}

interface HookDecisionState {
  forTest: EntryTest;
  forEligible: boolean;
  forIssue: boolean | undefined;
  decision: ExperimentDecision;
}

export function useExperiment(
  test: EntryTest,
  eligible: boolean,
  options?: ExperimentControllerOptions,
): ExperimentDecision {
  const isIssueScenario = options?.isIssueScenario;
  const [state, setState] = useState<HookDecisionState>(() => ({
    forTest: test,
    forEligible: false,
    forIssue: isIssueScenario,
    decision: unreadyExperimentDecision(test),
  }));

  useEffect(() => {
    if (!eligible) {
      setState({
        forTest: test,
        forEligible: false,
        forIssue: isIssueScenario,
        decision: unreadyExperimentDecision(test),
      });
      return;
    }

    const controller = createExperimentController(test, true, { isIssueScenario });
    const unsub = controller.subscribe((next) => {
      setState({
        forTest: test,
        forEligible: true,
        forIssue: isIssueScenario,
        decision: next,
      });
    });
    return () => {
      unsub();
      controller.dispose();
    };
  }, [test, eligible, isIssueScenario]);

  if (
    !eligible ||
    state.forTest !== test ||
    state.forEligible !== eligible ||
    state.forIssue !== isIssueScenario
  ) {
    return unreadyExperimentDecision(test);
  }
  return state.decision;
}

/** 保持现有布尔调用兼容（用于仅需判断是否为实验变体的位置） */
export function useEntryTrial(test: EntryTest, eligible: boolean): boolean {
  return useExperiment(test, eligible).isVariant;
}
