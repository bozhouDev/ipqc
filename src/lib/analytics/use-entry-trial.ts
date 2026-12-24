'use client';

import { useEffect, useRef, useState } from 'react';
import {
  CLEAN_DESKTOP_PRICE_BASELINE_PARAMS,
  ISSUE_BASELINE_PROMO_PARAMS,
  V4_PRICE_BASELINE_PROMO_PARAMS,
  type ExperimentArmParams,
} from '@/lib/experiments/schema';
import type { PromoPresentationMode } from '@/lib/experiments/promo-gate';
import {
  isAiRiskPromoTarget,
  type IpsteadyEligibilityGroup,
  type IpsteadyPromoPage,
  type IpsteadyScenarioId,
  type IpsteadyTargetRegionGroup,
} from '@/lib/promo/ipsteady-scenarios';
import {
  ensureExperimentEnterConfirmed,
  getEnterConfirmationEpoch,
  hasRecentConfirmedEnterInSession,
  isAnalyticsEnabledOnClient,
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
  /** 显式四态呈现隔离：hidden / baseline / experiment / preview（回应 r004 P0-5） */
  presentationMode: PromoPresentationMode;
  enrolled: boolean;
  isVariant: boolean;
  arm: 'control' | 'variant' | 'excluded' | 'off';
  experimentKey: string | null;
  /** 本次已确认决策绑定的真实 runId 与会话代次（回应 Codex R3 P0-4：防热切等待期间把新 campaign 配旧臂） */
  runId?: string | null;
  enterEpoch?: number;
  params: ExperimentArmParams;
}

export function unreadyExperimentDecision(test: EntryTest): ExperimentDecision {
  const spec = getActiveExperimentSpec(test);
  return {
    ready: false,
    failed: false,
    presentationMode: 'hidden',
    enrolled: false,
    isVariant: false,
    arm: 'off',
    experimentKey: null,
    runId: null,
    enterEpoch: getEnterConfirmationEpoch(),
    params: spec.control,
  };
}

export interface ExperimentControllerOptions {
  /** 仅用于 ipsteady_promo：严格互斥三态资格（issue / clean_eligible / excluded_or_unknown） */
  eligibilityGroup?: IpsteadyEligibilityGroup;
  /** 兼容旧调用：是否命中问题/低分场景 */
  isIssueScenario?: boolean;
  /** 仅用于 ipsteady_promo：自检被测出口归属（cn / non_cn / unknown） */
  regionGroup?: IpsteadyTargetRegionGroup;
  /** 仅用于 ipsteady_promo：当前页面与命中场景（用于 ai_risk_ab 等单场景精准入组隔离） */
  promoPage?: IpsteadyPromoPage;
  scenarioId?: IpsteadyScenarioId;
  /** 可选动态读取器：在异步 Web Lock 或新报告到达时始终获取当前最新地区归属 */
  getRegionGroup?: () => IpsteadyTargetRegionGroup;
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
      return !window.matchMedia('(min-width: 768px)').matches ? 'mobile' : 'desktop';
    } catch {
      // ignore
    }
  }
  const w = window.screen?.width;
  return typeof w === 'number' && Number.isFinite(w) && w > 0 && w < 768 ? 'mobile' : 'desktop';
}

function resolveNormalizedEligibility(
  test: EntryTest,
  options?: ExperimentControllerOptions,
): IpsteadyEligibilityGroup {
  if (options?.eligibilityGroup) return options.eligibilityGroup;
  if (options?.isIssueScenario === true) return 'issue';
  if (options?.isIssueScenario === false) return 'clean_eligible';
  // r004 P1 §3.2：ipsteady_promo 缺显式资格一律按 excluded_or_unknown 防御性阻断，不为旧测试放宽默认值
  return test === 'ipsteady_promo' ? 'excluded_or_unknown' : 'issue';
}

function resolveBaselinePromoParams(
  spec: ReturnType<typeof getActiveExperimentSpec<'ipsteady_promo'>>,
  baseParams: typeof ISSUE_BASELINE_PROMO_PARAMS = ISSUE_BASELINE_PROMO_PARAMS,
): ExperimentArmParams {
  // 常驻基线与实验臂（cleanAngle/文案/CTA/样式）完全解耦；仅当两臂一致调价时允许同步站内统一价格锚点
  const cPrice = typeof spec.control.priceAnchor === 'string' ? spec.control.priceAnchor.trim() : '';
  const vPrice = typeof spec.variant.priceAnchor === 'string' ? spec.variant.priceAnchor.trim() : '';
  if (cPrice && cPrice === vPrice && cPrice !== baseParams.priceAnchor) {
    return {
      ...baseParams,
      priceAnchor: cPrice,
    };
  }
  return baseParams;
}

/**
 * 真实的实验决策状态机控制器（由 useExperiment 直接驱动，同时支持离线全链路异步时序测试）：
 * - 显式四态呈现隔离：hidden / baseline / experiment / preview（根除未入组漏展 A 臂）
 * - 首次分配与入组上报确认严格分离：未获当前代次 HTTP 200 确认前保持待定，确认失败耗尽或超时则 fail-closed 隐藏（r004 P0-2）
 * - 跨控制器重建共享重试预算与会话确认代次；出口 IP 变化使旧会话确认失效并保留原臂，在下一次真正合格时仅补报一次（r004 P0-1）
 * - 订阅统一运行时配置状态（60s TTL 定时复检、visibilitychange 复检、503 fail-closed 立即撤销，P0-R2-02）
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
  let decision: ExperimentDecision = unreadyExperimentDecision(test);
  let cleanupRun: (() => void) | null = null;
  const listeners = new Set<(d: ExperimentDecision) => void>();
  const eligibilityGroup = resolveNormalizedEligibility(test, options);
  const promoPage = options?.promoPage;
  const scenarioId = options?.scenarioId;
  const readRegionGroup = (): IpsteadyTargetRegionGroup =>
    options?.getRegionGroup ? options.getRegionGroup() : (options?.regionGroup ?? 'unknown');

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

  const makeHiddenDecision = (
    params: ExperimentArmParams,
    opts: { failed?: boolean; arm?: 'off' | 'excluded' } = {},
  ): ExperimentDecision => ({
    ready: true,
    failed: Boolean(opts.failed),
    presentationMode: 'hidden',
    enrolled: false,
    isVariant: false,
    arm: opts.arm ?? 'off',
    experimentKey: null,
    params,
  });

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
    let activeEvalAbort: AbortController | null = null;
    activePending = true;
    beginPendingEnrollment();

    const abortActiveEval = () => {
      if (activeEvalAbort) {
        try {
          activeEvalAbort.abort();
        } catch {
          // ignore
        }
        activeEvalAbort = null;
      }
    };

    const isDevLocal =
      process.env.NODE_ENV === 'development' &&
      typeof window !== 'undefined' &&
      ['localhost', '127.0.0.1'].includes(window.location.hostname);

    const needsViewportCheck = test === 'home_mobile' || test === 'claude_desktop';
    const observeViewportMedia = needsViewportCheck || test === 'ipsteady_promo';
    const media =
      observeViewportMedia && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? (() => {
            try {
              return window.matchMedia('(min-width: 768px)');
            } catch {
              return null;
            }
          })()
        : null;

    const commit = (myEvalSeq: number, next: ExperimentDecision) => {
      if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible) return;
      emit(next);
    };

    const evaluate = async (loadOk: boolean) => {
      const myEvalSeq = ++evalSeq;
      abortActiveEval();
      const myAbort = typeof AbortController === 'function' ? new AbortController() : null;
      activeEvalAbort = myAbort;
      if (disposed || mySeq !== runSeq || !eligible) return;
      const spec = getActiveExperimentSpec(test);
      const currentEpoch = getEnterConfirmationEpoch();

      // R3 P0-4：若当前已展示 experiment，但收到新批次/新代次/停用配置，须在任何异步等待前同步撤销旧实验态；
      // 若仍为同批次、同代次且已确认（如正常 60s TTL 复检），则维持原展示避免周期闪烁
      if (decision.presentationMode === 'experiment') {
        const expectedKey =
          loadOk && !isRuntimeConfigFailed() && isSpecAllocatable(spec)
            ? formatExperimentKey(test, spec.mode as 'aa' | 'ab', spec.runId)
            : null;
        const stillConfirmedSameBatch =
          expectedKey !== null &&
          decision.experimentKey === expectedKey &&
          decision.runId === spec.runId &&
          decision.enterEpoch === currentEpoch &&
          (decision.arm === 'control' || decision.arm === 'variant') &&
          hasRecentConfirmedEnterInSession(expectedKey, decision.arm);
        if (!stillConfirmedSameBatch) {
          commit(myEvalSeq, unreadyExperimentDecision(test));
        }
      }

      if ((!loadOk || isRuntimeConfigFailed()) && !isDevLocal) {
        commit(myEvalSeq, makeHiddenDecision(spec.control, { failed: true }));
        return;
      }

      if (needsViewportCheck) {
        const isMobile = media ? !media.matches : false;
        if (!media || (test === 'home_mobile') !== isMobile) {
          commit(
            myEvalSeq,
            makeHiddenDecision(spec.control, {
              failed: !loadOk || isRuntimeConfigFailed(),
            }),
          );
          return;
        }
      }

      const promoTriggerMode =
        test === 'ipsteady_promo' && 'triggerMode' in spec ? spec.triggerMode : undefined;
      const promoEnabled =
        test === 'ipsteady_promo' && 'enabled' in spec ? spec.enabled === true : true;

      if (test === 'ipsteady_promo' && !promoEnabled && !isDevLocal) {
        commit(myEvalSeq, makeHiddenDecision(spec.control));
        return;
      }

      if (test === 'ipsteady_promo' && eligibilityGroup === 'excluded_or_unknown') {
        commit(myEvalSeq, makeHiddenDecision(spec.control));
        return;
      }

      if (isDevLocal) {
        const preview = new URLSearchParams(window.location.search).get('preview');
        if (test === 'ipsteady_promo' && promoTriggerMode === 'all_clean_ab') {
          if (eligibilityGroup === 'issue' || preview === 'baseline') {
            commit(myEvalSeq, {
              ready: true,
              failed: false,
              presentationMode: 'preview',
              enrolled: false,
              isVariant: false,
              arm: 'off',
              experimentKey: null,
              params: resolveBaselinePromoParams(getActiveExperimentSpec('ipsteady_promo')),
            });
            return;
          }
        }
        if (test === 'ipsteady_promo' && promoTriggerMode === 'ai_risk_ab') {
          const isAiRiskTarget = isAiRiskPromoTarget(promoPage, scenarioId, eligibilityGroup);
          if (!isAiRiskTarget || preview === 'baseline') {
            commit(myEvalSeq, {
              ready: true,
              failed: false,
              presentationMode: 'preview',
              enrolled: false,
              isVariant: false,
              arm: 'off',
              experimentKey: null,
              params: resolveBaselinePromoParams(
                getActiveExperimentSpec('ipsteady_promo'),
                V4_PRICE_BASELINE_PROMO_PARAMS,
              ),
            });
            return;
          }
        }
        const isVar = preview === 'variant';
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          presentationMode: 'preview',
          enrolled: false,
          isVariant: isVar,
          arm: isVar ? 'variant' : 'control',
          experimentKey: null,
          params: isVar ? spec.variant : spec.control,
        });
        return;
      }

      // 分层隔离门控：
      // 1) issue_only：高分纯净不入组、不展示（hidden）
      if (
        test === 'ipsteady_promo' &&
        promoTriggerMode === 'issue_only' &&
        eligibilityGroup !== 'issue'
      ) {
        commit(myEvalSeq, makeHiddenDecision(spec.control));
        return;
      }

      // 2) all_clean_ab / mobile_clean_ab：
      //    - 问题人群全端走独立常驻基线（baseline，responsive），不写 localStorage、不发 experiment_enter；
      //    - mobile_clean_ab 下，电脑端（>=768px）高分人群直接常驻胜出的价格卡片基线（不入组、不浪费电脑端高分流量），
      //      仅手机端（<768px）高分人群进入 50/50 样式对照实验！
      if (
        test === 'ipsteady_promo' &&
        (promoTriggerMode === 'all_clean_ab' || promoTriggerMode === 'mobile_clean_ab') &&
        eligibilityGroup === 'issue'
      ) {
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          presentationMode: 'baseline',
          enrolled: false,
          isVariant: false,
          arm: 'off',
          experimentKey: null,
          params: resolveBaselinePromoParams(
            getActiveExperimentSpec('ipsteady_promo'),
            ISSUE_BASELINE_PROMO_PARAMS,
          ),
        });
        return;
      }

      if (
        test === 'ipsteady_promo' &&
        promoTriggerMode === 'mobile_clean_ab' &&
        eligibilityGroup === 'clean_eligible'
      ) {
        const isMobileViewport = resolveExperimentViewport() === 'mobile';
        if (!isMobileViewport) {
          commit(myEvalSeq, {
            ready: true,
            failed: false,
            presentationMode: 'baseline',
            enrolled: false,
            isVariant: false,
            arm: 'off',
            experimentKey: null,
            params: resolveBaselinePromoParams(
              getActiveExperimentSpec('ipsteady_promo'),
              CLEAN_DESKTOP_PRICE_BASELINE_PARAMS,
            ),
          });
          return;
        }
      }

      // 2b) ai_risk_ab（C1）：仅中文 /claude、/chatgpt、/gemini 命中 ai_risk（issue）进入 50/50 按钮文案实验；
      //     全站其余页面与其他场景（含首页、住宅页、工具页、AI 页高分 clean_price 或 general_risk）
      //     100% 走 v4_price 响应式常驻基线（baseline），不写 localStorage、不发 experiment_enter！
      if (test === 'ipsteady_promo' && promoTriggerMode === 'ai_risk_ab') {
        if (!isAiRiskPromoTarget(promoPage, scenarioId, eligibilityGroup)) {
          commit(myEvalSeq, {
            ready: true,
            failed: false,
            presentationMode: 'baseline',
            enrolled: false,
            isVariant: false,
            arm: 'off',
            experimentKey: null,
            params: resolveBaselinePromoParams(
              getActiveExperimentSpec('ipsteady_promo'),
              V4_PRICE_BASELINE_PROMO_PARAMS,
            ),
          });
          return;
        }
      }

      // 3) 非实验常驻态（mode='off' 但 enabled=true）：仅在 issue_only / all 允许走非实验常驻基线；
      //    在 all_clean_ab / mobile_clean_ab / ai_risk_ab 下 mode='off' 时实验层必须 hidden（防未入组漏展 A 臂）
      if (!isSpecAllocatable(spec)) {
        if (
          test === 'ipsteady_promo' &&
          spec.mode === 'off' &&
          promoEnabled &&
          promoTriggerMode !== 'all_clean_ab' &&
          promoTriggerMode !== 'mobile_clean_ab' &&
          promoTriggerMode !== 'ai_risk_ab'
        ) {
          commit(myEvalSeq, {
            ready: true,
            failed: false,
            presentationMode: 'baseline',
            enrolled: false,
            isVariant: false,
            arm: 'off',
            experimentKey: null,
            params: spec.control,
          });
          return;
        }
        commit(myEvalSeq, makeHiddenDecision(spec.control));
        return;
      }

      // 4) 拒绝统计或受限客户端：严禁未入组漏展实验 A 臂，一律 hidden
      if (!isAnalyticsEnabledOnClient()) {
        commit(myEvalSeq, makeHiddenDecision(spec.control));
        return;
      }

      try {
        // P0-R2-02：在 Web Lock 回调执行前、中、后均核对 evalSeq 与 isRuntimeConfigFailed()
        const value = await runWithCrossTabAssignmentLock(() => {
          if (
            disposed ||
            mySeq !== runSeq ||
            myEvalSeq !== evalSeq ||
            !eligible ||
            isRuntimeConfigFailed()
          ) {
            return null;
          }
          return assignEntry(test, window.localStorage);
        });
        if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible) return;
        if (isRuntimeConfigFailed()) {
          commit(myEvalSeq, makeHiddenDecision(getActiveExperimentSpec(test).control, { failed: true }));
          return;
        }
        const liveSpec = getActiveExperimentSpec(test);
        if (
          !value ||
          value.arm === 'excluded' ||
          value.runId !== liveSpec.runId ||
          value.mode !== liveSpec.mode
        ) {
          commit(
            myEvalSeq,
            makeHiddenDecision(liveSpec.control, {
              arm: value && value.arm === 'excluded' && value.runId === liveSpec.runId ? 'excluded' : 'off',
            }),
          );
          return;
        }

        const expKey = formatExperimentKey(value.test, value.mode, value.runId);
        const scenarioGroup: 'issue' | 'clean' =
          eligibilityGroup === 'clean_eligible' ? 'clean' : 'issue';
        const showVariant = value.mode === 'ab' && value.arm === 'variant';

        // 已在当前确认代次收到 HTTP 200 确认时直接提交，不再重发 enter
        const preConfirmEpoch = getEnterConfirmationEpoch();
        if (hasRecentConfirmedEnterInSession(expKey, value.arm)) {
          commit(myEvalSeq, {
            ready: true,
            failed: false,
            presentationMode: 'experiment',
            enrolled: true,
            isVariant: showVariant,
            arm: value.arm,
            experimentKey: expKey,
            runId: value.runId,
            enterEpoch: preConfirmEpoch,
            params: showVariant ? liveSpec.variant : liveSpec.control,
          });
          return;
        }

        // r004 P0-2 / R3 P0-4：首次分配与入组确认严格分离——进入网络确认前保证为待定态，
        // 释放 pendingEnrollment（交由 enter 1.2s 屏障接管队列），确认失败耗尽/超时则隐藏
        if (decision.ready) {
          commit(myEvalSeq, unreadyExperimentDecision(test));
        }
        const payload: Record<string, string> = {
          experiment: expKey,
          arm: value.arm,
          viewport: resolveExperimentViewport(),
        };
        if (test === 'ipsteady_promo') {
          payload.scenario_group = scenarioGroup;
          payload.region_group = readRegionGroup();
        }
        const enterPromise = ensureExperimentEnterConfirmed(payload, {
          signal: myAbort?.signal,
        });
        if (mySeq === runSeq) finishPending();
        const enterResult = await enterPromise;

        if (disposed || mySeq !== runSeq || myEvalSeq !== evalSeq || !eligible) return;
        if (isRuntimeConfigFailed()) {
          commit(myEvalSeq, makeHiddenDecision(getActiveExperimentSpec(test).control, { failed: true }));
          return;
        }
        const postConfirmSpec = getActiveExperimentSpec(test);
        const postConfirmEpoch = getEnterConfirmationEpoch();
        if (
          !isSpecAllocatable(postConfirmSpec) ||
          postConfirmSpec.runId !== value.runId ||
          postConfirmSpec.mode !== value.mode ||
          postConfirmEpoch !== preConfirmEpoch
        ) {
          commit(myEvalSeq, makeHiddenDecision(postConfirmSpec.control));
          return;
        }
        if (!enterResult.ok) {
          commit(myEvalSeq, makeHiddenDecision(postConfirmSpec.control));
          return;
        }

        const postShowVariant = value.mode === 'ab' && value.arm === 'variant';
        commit(myEvalSeq, {
          ready: true,
          failed: false,
          presentationMode: 'experiment',
          enrolled: true,
          isVariant: postShowVariant,
          arm: value.arm,
          experimentKey: expKey,
          runId: value.runId,
          enterEpoch: postConfirmEpoch,
          params: postShowVariant ? postConfirmSpec.variant : postConfirmSpec.control,
        });
      } catch {
        // 存储失败（如受限无痕模式）：严禁漏展 A 臂，一律 hidden
        commit(
          myEvalSeq,
          makeHiddenDecision(getActiveExperimentSpec(test).control, {
            failed: isRuntimeConfigFailed(),
          }),
        );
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
      abortActiveEval();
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
  forGroup: IpsteadyEligibilityGroup;
  forPage: IpsteadyPromoPage | undefined;
  forScenario: IpsteadyScenarioId | undefined;
  forEpoch: number;
  decision: ExperimentDecision;
}

export function useExperiment(
  test: EntryTest,
  eligible: boolean,
  options?: ExperimentControllerOptions,
): ExperimentDecision {
  const eligibilityGroup = resolveNormalizedEligibility(test, options);
  const promoPage = options?.promoPage;
  const scenarioId = options?.scenarioId;
  const enterEpoch = getEnterConfirmationEpoch();
  const regionGroupRef = useRef<IpsteadyTargetRegionGroup>(options?.regionGroup ?? 'unknown');
  regionGroupRef.current = options?.regionGroup ?? 'unknown';

  const [state, setState] = useState<HookDecisionState>(() => ({
    forTest: test,
    forEligible: false,
    forGroup: eligibilityGroup,
    forPage: promoPage,
    forScenario: scenarioId,
    forEpoch: enterEpoch,
    decision: unreadyExperimentDecision(test),
  }));

  useEffect(() => {
    if (!eligible) {
      setState({
        forTest: test,
        forEligible: false,
        forGroup: eligibilityGroup,
        forPage: promoPage,
        forScenario: scenarioId,
        forEpoch: enterEpoch,
        decision: unreadyExperimentDecision(test),
      });
      return;
    }

    const controller = createExperimentController(test, true, {
      eligibilityGroup,
      promoPage,
      scenarioId,
      getRegionGroup: () => regionGroupRef.current,
    });
    const syncState = (next: ExperimentDecision) => {
      setState({
        forTest: test,
        forEligible: true,
        forGroup: eligibilityGroup,
        forPage: promoPage,
        forScenario: scenarioId,
        forEpoch: enterEpoch,
        decision: next,
      });
    };
    const unsub = controller.subscribe(syncState);
    syncState(controller.getDecision());
    return () => {
      unsub();
      controller.dispose();
    };
  }, [test, eligible, eligibilityGroup, promoPage, scenarioId, enterEpoch]);

  if (
    !eligible ||
    state.forTest !== test ||
    state.forEligible !== eligible ||
    state.forGroup !== eligibilityGroup ||
    state.forPage !== promoPage ||
    state.forScenario !== scenarioId ||
    state.forEpoch !== enterEpoch
  ) {
    return unreadyExperimentDecision(test);
  }
  return state.decision;
}

/** 保持现有布尔调用兼容（用于仅需判断是否为实验变体的位置） */
export function useEntryTrial(test: EntryTest, eligible: boolean): boolean {
  return useExperiment(test, eligible).isVariant;
}
