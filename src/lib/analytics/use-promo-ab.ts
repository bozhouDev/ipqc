'use client';

/**
 * IpsteadyPromo 专用的独立 v3 商业变现实验 Hook。
 *
 * 关键隔离保证（避免破坏既有广告与测试）：
 * - 当 v3 尚未返回、返回 404/503、配置 disabled、或处于 SSR 时，
 *   立即零阻塞返回安全默认基线（ctaEmphasis='default', enrolled=false, utmArm='off'），
 *   绝不隐藏或延迟既有 v4_price 广告渲染！
 * - 仅当底层 ipsteady_promo 处于常驻基线（baselineActive === true）且 v3 返回 200 enabled、
 *   且当前页面/位置/模式/资格均命中该实验范围时，才执行入组与结果上报。
 * - 本地开发预览（?preview_promo_ab=...）严格在客户端挂载后的 useEffect 中读取，杜绝 SSR 水合不匹配。
 */

import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_PROMO_AB_ARM_SPEC,
  readLocalDevPromoAbPreview,
  type ParsedLocalPromoAbPreview,
} from '@/lib/experiments/promo-ab-schema';
import { sendConfirmedAnalyticsEvent } from './client';
import { isClientOptedOut } from './opt-out';
import {
  ensurePromoAbEnrolled,
  getSafePromoAbStorage,
  handlePromoAbOptOutOrDisable,
  isPromoAbTargetInScope,
  recordPromoAbOutcome,
  resolvePromoAbPresentation,
  subscribePromoAbCohortChange,
  type PromoAbPresentation,
  type PromoAbTargetScope,
  type PromoAbViewport,
} from './promo-ab-cohort';
import {
  getPromoAbRuntimeSnapshot,
  loadPromoAbRuntime,
  subscribePromoAbRuntime,
} from './promo-ab-runtime';

export const INACTIVE_PROMO_AB_PRESENTATION: PromoAbPresentation = {
  active: false,
  enrolled: false,
  experimentId: null,
  mode: 'off',
  arm: 'off',
  expKey: null,
  ctaEmphasis: 'default',
  armSpec: DEFAULT_PROMO_AB_ARM_SPEC,
  utmRunId: null,
  utmArm: 'off',
};

function buildPreviewPresentation(
  preview: ParsedLocalPromoAbPreview,
  scope?: PromoAbTargetScope,
): PromoAbPresentation | null {
  if (!isPromoAbTargetInScope(preview.experimentId, scope)) return null;
  return {
    active: true,
    enrolled: false,
    experimentId: preview.experimentId,
    mode: 'ab',
    arm: preview.arm,
    expKey: null,
    ctaEmphasis: preview.armSpec.ctaEmphasis,
    armSpec: preview.armSpec,
    utmRunId: null,
    utmArm: 'off',
  };
}

export interface UsePromoAbResult extends PromoAbPresentation {
  /** 本次挂载周期是否已完成异步解析（预览已读取；非预览态表示 runtime 已进入 ready/failed 且队列同步完成） */
  settled: boolean;
  onFirstView: () => void;
  onPromoClick: (afterView: boolean) => void;
}

export function usePromoAb(options: {
  eligible: boolean;
  isMobileViewport: boolean;
  scope?: PromoAbTargetScope;
  /** 可选：由父层接管时禁用子层重复订阅与重复入组 */
  disabled?: boolean;
}): UsePromoAbResult {
  const { eligible, isMobileViewport, scope, disabled = false } = options;
  const scopePage = scope?.page;
  const scopePlacement = scope?.placement;
  const scopeMode = scope?.mode;
  const scopeEligibility = scope?.eligibilityGroup;
  const scopeScenario = scope?.scenarioId;
  const viewport: PromoAbViewport = isMobileViewport ? 'mobile' : 'desktop';

  const [state, setState] = useState<{
    presentation: PromoAbPresentation;
    settled: boolean;
  }>({
    presentation: INACTIVE_PROMO_AB_PRESENTATION,
    settled: false,
  });

  useEffect(() => {
    if (disabled || !eligible || typeof window === 'undefined') {
      setState({ presentation: INACTIVE_PROMO_AB_PRESENTATION, settled: false });
      return;
    }

    const currentScope: PromoAbTargetScope = {
      page: scopePage,
      placement: scopePlacement,
      mode: scopeMode,
      eligibilityGroup: scopeEligibility,
      scenarioId: scopeScenario,
    };

    const devPreview = readLocalDevPromoAbPreview();
    if (devPreview) {
      const previewPres = buildPreviewPresentation(devPreview, currentScope);
      setState({
        presentation: previewPres ?? INACTIVE_PROMO_AB_PRESENTATION,
        settled: true,
      });
      return;
    }

    let disposed = false;
    const storage = getSafePromoAbStorage();

    const syncPresentation = () => {
      if (disposed) return;
      const snap = getPromoAbRuntimeSnapshot();
      if (snap.status !== 'ready' || !snap.config || !snap.config.enabled || !snap.config.active) {
        setState({
          presentation: INACTIVE_PROMO_AB_PRESENTATION,
          settled: snap.status === 'ready' || snap.status === 'failed',
        });
        return;
      }
      const next = resolvePromoAbPresentation({
        config: snap.config,
        storage,
        optedOut: isClientOptedOut(),
        scope: currentScope,
      });
      setState({ presentation: next, settled: true });
    };

    const runEnrollment = () => {
      if (disposed) return;
      const snap = getPromoAbRuntimeSnapshot();
      if (snap.status !== 'ready' || !snap.config) {
        setState({
          presentation: INACTIVE_PROMO_AB_PRESENTATION,
          settled: snap.status === 'failed',
        });
        return;
      }
      if (isClientOptedOut()) {
        void handlePromoAbOptOutOrDisable({ storage }).then(syncPresentation);
        return;
      }
      if (!snap.config.enabled || !snap.config.active || snap.config.active.mode === 'off') {
        setState({ presentation: INACTIVE_PROMO_AB_PRESENTATION, settled: true });
        return;
      }
      if (!isPromoAbTargetInScope(snap.config.active.experimentId, currentScope)) {
        setState({ presentation: INACTIVE_PROMO_AB_PRESENTATION, settled: true });
        return;
      }
      void ensurePromoAbEnrolled({
        config: snap.config,
        viewport,
        storage,
        sender: sendConfirmedAnalyticsEvent,
        optedOut: false,
        scope: currentScope,
      }).then((next) => {
        if (!disposed) setState({ presentation: next, settled: true });
      });
    };

    const unsubRuntime = subscribePromoAbRuntime(() => {
      runEnrollment();
    });
    const unsubCohort = subscribePromoAbCohortChange(syncPresentation);

    // 首次同步读已有快照；仅当尚未 ready 且未处于 loading/failed 冷却期时非阻塞拉取
    runEnrollment();
    const initialSnap = getPromoAbRuntimeSnapshot();
    if (initialSnap.status === 'idle') {
      void loadPromoAbRuntime();
    }

    return () => {
      disposed = true;
      unsubRuntime();
      unsubCohort();
    };
  }, [
    disabled,
    eligible,
    viewport,
    scopePage,
    scopePlacement,
    scopeMode,
    scopeEligibility,
    scopeScenario,
  ]);

  const onFirstView = useCallback(() => {
    if (disabled || !eligible) return;
    if (readLocalDevPromoAbPreview()) return;
    const snap = getPromoAbRuntimeSnapshot();
    if (snap.status !== 'ready' || !snap.config?.enabled || !snap.config.active) return;
    const currentScope: PromoAbTargetScope = {
      page: scopePage,
      placement: scopePlacement,
      mode: scopeMode,
      eligibilityGroup: scopeEligibility,
      scenarioId: scopeScenario,
    };
    if (!isPromoAbTargetInScope(snap.config.active.experimentId, currentScope)) return;
    void recordPromoAbOutcome({
      config: snap.config,
      kind: 'first_view',
      windows: ['60m'],
      viewport,
      scope: currentScope,
      storage: getSafePromoAbStorage(),
      sender: sendConfirmedAnalyticsEvent,
      optedOut: isClientOptedOut(),
    });
  }, [
    disabled,
    eligible,
    viewport,
    scopePage,
    scopePlacement,
    scopeMode,
    scopeEligibility,
    scopeScenario,
  ]);

  const onPromoClick = useCallback(
    (afterView: boolean) => {
      if (disabled || !eligible) return;
      if (readLocalDevPromoAbPreview()) return;
      const snap = getPromoAbRuntimeSnapshot();
      if (snap.status !== 'ready' || !snap.config?.enabled || !snap.config.active) return;
      const currentScope: PromoAbTargetScope = {
        page: scopePage,
        placement: scopePlacement,
        mode: scopeMode,
        eligibilityGroup: scopeEligibility,
        scenarioId: scopeScenario,
      };
      if (!isPromoAbTargetInScope(snap.config.active.experimentId, currentScope)) return;
      const now = Date.now();
      const storage = getSafePromoAbStorage();
      const optedOut = isClientOptedOut();
      // 主指标：任意首次点击（含 <1s 快点），同时记录 60m 主窗与 24h 辅窗
      void recordPromoAbOutcome({
        config: snap.config,
        kind: 'first_any_click',
        windows: ['60m', '24h'],
        viewport,
        observedAtMs: now,
        scope: currentScope,
        storage,
        sender: sendConfirmedAnalyticsEvent,
        optedOut,
      });
      // 次指标：仅在当前展示实例已达到 >=50% × 1s 曝光后记录有效曝光后首点
      if (afterView) {
        void recordPromoAbOutcome({
          config: snap.config,
          kind: 'first_after_view_click',
          windows: ['60m'],
          viewport,
          observedAtMs: now,
          scope: currentScope,
          storage,
          sender: sendConfirmedAnalyticsEvent,
          optedOut,
        });
      }
    },
    [
      disabled,
      eligible,
      viewport,
      scopePage,
      scopePlacement,
      scopeMode,
      scopeEligibility,
      scopeScenario,
    ],
  );

  // 同步范围复核：切页越界立即返回基线，防止旧 state 闪帧
  const currentScope: PromoAbTargetScope = {
    page: scopePage,
    placement: scopePlacement,
    mode: scopeMode,
    eligibilityGroup: scopeEligibility,
    scenarioId: scopeScenario,
  };
  const validPresentation =
    !disabled &&
    eligible &&
    state.presentation.active &&
    isPromoAbTargetInScope(state.presentation.experimentId, currentScope)
      ? state.presentation
      : INACTIVE_PROMO_AB_PRESENTATION;

  return {
    ...validPresentation,
    settled: state.settled,
    onFirstView,
    onPromoClick,
  };
}
