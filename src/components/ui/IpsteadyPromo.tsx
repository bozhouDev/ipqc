'use client';

import { ArrowRight } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { sendConfirmedAnalyticsEvent, trackEvent } from '@/lib/analytics/client';
import { isClientOptedOut, OPT_OUT_STORAGE_KEY } from '@/lib/analytics/opt-out';
import {
  isPromoAbTargetInScope,
  type PromoAbTargetScope,
} from '@/lib/analytics/promo-ab-cohort';
import { usePromoAb, type UsePromoAbResult } from '@/lib/analytics/use-promo-ab';
import {
  readLocalDevPromoAbPreview,
  type ParsedLocalPromoAbPreview,
} from '@/lib/experiments/promo-ab-schema';
import {
  formatHomeBaselineExpKey,
  getSafeLocalStorage,
  markPromoViewAfterEnrollment,
  readRetentionCohort,
  recordL1GuardrailEvent,
  RETENTION_COHORT_STORAGE_KEY,
  subscribeRetentionCohortChange,
} from '@/lib/analytics/retention-cohort';
import {
  formatExperimentKey,
  getActiveExperimentSpec,
  isRuntimeConfigFailed,
} from '@/lib/analytics/entry-trial';
import { useExperiment, type ExperimentDecision } from '@/lib/analytics/use-entry-trial';
import { evaluatePromoPresentation } from '@/lib/experiments/promo-gate';
import {
  DEFAULT_IPSTEADY_HREF,
  V4_PRICE_BASELINE_PROMO_PARAMS,
} from '@/lib/experiments/schema';
import {
  appendSafePromoUtm,
  applyBigSwingPromoVariant,
  applyHomeSlotMinimalVariant,
  applyOfferAiVariant,
  applyOfferNonAiVariant,
  DEFAULT_IPSTEADY_CREATIVE,
  DEFAULT_IPSTEADY_PRICE_ANCHOR,
  isAllowedIpsteadyHref,
  isNetworkPromoPage,
  resolveIpsteadyDestination,
  resolveIpsteadyPromoDecision,
  resolveMuseRedNoseCopy,
  resolveTiktokRedNoseCopy,
  type AllowedIpsteadyHref,
  type IpsteadyCleanAngle,
  type IpsteadyNetworkSignal,
  type IpsteadyPromoPage,
  type IpsteadyScenarioId,
  type IpsteadyScenarioOverride,
} from '@/lib/promo/ipsteady-scenarios';
import type { MuseAssessment } from '@/lib/muse/rules';
import type { Assessment as TikTokAssessment } from '@/lib/tiktok/rules';
import type {
  AiEnvironmentAssessment,
  EgressReport,
  IpReport,
  ResidentialEvaluationResult,
} from '@/types/ipqc';
import aiOffer from './IpsteadyAiOffer.module.css';
import swing from './IpsteadyBigSwing.module.css';
import homeSlot from './IpsteadyHomeSlot.module.css';
import nonAiOffer from './IpsteadyNonAiOffer.module.css';

export interface IpsteadyPromoProps {
  page: IpsteadyPromoPage;
  /**
   * 仅当本次实时评分检测全部正常结束后才允许为 true：
   * SSR、刷新、加载中、10 分钟缓存恢复、重测中、域名解析中、降级/离线报告或空分均严格为 false（P0-04）。
   */
  ready: boolean;
  /** 当前检测轮次的本地去重键（仅保留在浏览器内存，绝不上传至 Umami，回应 P1-04） */
  scanRoundKey?: string;
  /** 默认是否使用紧凑条样式（可由 AB 实验 params.style 覆盖） */
  compact?: boolean;
  /** 当前纯净度分（仅用于本机判断是否命中 onlyWhenScoreBelow 阈值，绝不上传） */
  score?: number | null;
  placement?: string;
  /** 本机自检或指定 IP 验货模式（仅用于本机场景匹配，绝不上传） */
  mode?: 'self' | 'lookup';
  /** 当前完整 IP 报告（仅用于本机场景匹配，绝不上传） */
  report?: IpReport | null;
  /** 住宅页最新四关核验结果（仅用于本机场景匹配，绝不上传） */
  residentialResult?: ResidentialEvaluationResult | null;
  /** TikTok 专页最新场景评估（仅用于本机「红鼻子」场景判定与禁区排除，绝不上传） */
  tiktokAssessment?: TikTokAssessment | null;
  /** Muse 专页最新场景评估（仅用于本机「红鼻子」场景判定与禁区排除，绝不上传） */
  museAssessment?: MuseAssessment | null;
  /** 本机多站出口实测报告（仅用于本机 Muse 分流判定，绝不上传） */
  egress?: EgressReport | null;
  /** AI 专页最新环境评估（仅用于本机场景匹配，绝不上传） */
  aiAssessment?: AiEnvironmentAssessment | null;
  /** 首页本机检测到本次主动重测，或最近两次自检出口 IP 发生变化（仅用于本机场景匹配，绝不上传） */
  hasRetestOrExitChange?: boolean;
  /** 细分：本轮为主动重测（仅用于本机场景匹配，绝不上传） */
  hasManualRetest?: boolean;
  /** 细分：最近两次本机自检出口 IP 变化（仅用于本机场景匹配与防漏报 enter，绝不上传） */
  hasExitChange?: boolean;
  /** 网络类工具页（查分流 / DNS / WebRTC）本机实测结论信号（仅用于本机场景匹配，绝不上传） */
  networkSignal?: IpsteadyNetworkSignal | null;
  /** 本轮检测结果是否来自 10 分钟会话缓存恢复（仅用于 promo_view 监控口径拆分，不改变展示行为） */
  restoredFromCache?: boolean;
  /** 可选：由父容器统一调用一次 useExperiment 后透传决策，避免单页多版位重复入组 */
  decisionOverride?: ExperimentDecision;
  /** 可选：由父容器统一调用一次 usePromoAb 后透传决策，避免单页多位置重复订阅或入组 */
  promoAbOverride?: UsePromoAbResult;
}

/** 历史旧版全局通用文案集合：线上若仍存旧 JSON 且未显式设为 static，避免盖掉新场景文案 */
const LEGACY_GENERIC_COPY = new Set([
  '独享静态住宅 IP，按月租用',
  '可自选地区和运营商，按时续费保留原 IP。使用前需自备境外网络。',
  '独享静态住宅 IP，按月租用。使用前需自备境外网络。',
  '了解稳稳 IP',
  '了解详情',
]);

const MAX_VIEWED_KEYS = 64;
const viewedPromoKeys = new Set<string>();

function rememberViewedKey(key: string): void {
  if (viewedPromoKeys.size >= MAX_VIEWED_KEYS) {
    const oldest = viewedPromoKeys.values().next().value;
    if (oldest !== undefined) viewedPromoKeys.delete(oldest);
  }
  viewedPromoKeys.add(key);
}

/** 测试用：清理本机曝光去重集合 */
export function resetIpsteadyPromoViewDedupForTests(): void {
  viewedPromoKeys.clear();
}

export function hasViewedPromoKey(key: string): boolean {
  return viewedPromoKeys.has(key);
}

/**
 * 响应式视口监听控制器（与 Tailwind md: `min-width: 768px` 严格互补，双层 try/catch 兜底）。
 */
export function createResponsiveViewportTracker(
  onChange: (isMobile: boolean) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  let mq: MediaQueryList;
  try {
    mq = window.matchMedia('(min-width: 768px)');
  } catch {
    return () => {};
  }
  let disposed = false;
  const sync = () => {
    if (disposed) return;
    onChange(!mq.matches);
  };
  sync();
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', sync);
    return () => {
      disposed = true;
      mq.removeEventListener('change', sync);
    };
  }
  return () => {
    disposed = true;
  };
}

export interface PromoViewTrackerParams {
  element: { isConnected: boolean };
  viewDedupKey: string;
  page: IpsteadyPromoPage;
  placement: string;
  effectiveStyle: 'card' | 'compact';
  scenarioId: IpsteadyScenarioId;
  mode: 'self' | 'lookup';
  trigger: string;
  creative: string;
  destination: string;
  restoredFromCache?: boolean;
  sendEvent?: typeof trackEvent;
  /** 可选：商业变现实验 v3 有效曝光确认回调（绝不影响既有 promo_view 或 L1） */
  onViewConfirmed?: () => void;
}

/**
 * 真实推广曝光计时控制器（50% 可见满 1000ms、切后台取消、清理时彻底防旧 observer 回调复活）。
 */
export function createPromoViewTracker(params: PromoViewTrackerParams): () => void {
  if (
    viewedPromoKeys.has(params.viewDedupKey) ||
    typeof IntersectionObserver === 'undefined'
  ) {
    return () => {};
  }
  const emitEvent = params.sendEvent ?? trackEvent;
  let disposed = false;
  let inView = false;
  let timer: number | undefined;
  let observer: IntersectionObserver | null = null;
  let unsubCohortWait: (() => void) | null = null;
  let storageWaitHandler: ((e: StorageEvent) => void) | null = null;
  let l1PromoViewSent = false;

  const stopWaitingForCohort = () => {
    if (unsubCohortWait) {
      unsubCohortWait();
      unsubCohortWait = null;
    }
    if (storageWaitHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', storageWaitHandler);
      storageWaitHandler = null;
    }
  };

  interface FrozenPromoExposure {
    observedAtMs: number;
    expectedCohortExpKey: string;
    expectedEnrolledAtMs: number;
    visibilityOrigin: 'initial_viewport' | 'scroll';
  }
  let frozenExposure: FrozenPromoExposure | null = null;

  const commitFrozenL1PromoView = (exposure: FrozenPromoExposure) => {
    if (disposed || l1PromoViewSent) return;
    const storage = getSafeLocalStorage();
    const hbSpec = getActiveExperimentSpec('home_baseline');
    if (!hbSpec || hbSpec.mode === 'off') return;
    if (formatHomeBaselineExpKey(hbSpec) !== exposure.expectedCohortExpKey) return;
    void markPromoViewAfterEnrollment({
      spec: hbSpec,
      viewDedupKey: params.viewDedupKey,
      observedAtMs: exposure.observedAtMs,
      expectedCohortExpKey: exposure.expectedCohortExpKey,
      expectedEnrolledAtMs: exposure.expectedEnrolledAtMs,
      storage,
    }).then((marked) => {
      if (disposed || l1PromoViewSent || !marked) return;
      l1PromoViewSent = true;
      stopWaitingForCohort();
      // 仅对中文首页主位 after_card 且实时自检模式上报冻结臂去重 promo_view 护栏（使用冻结的原始曝光时点；60m 后自动不发 promo_view 但保留 24h 点击资格）
      if (params.page === 'home' && params.mode === 'self' && params.placement === 'after_card') {
        void recordL1GuardrailEvent({
          spec: getActiveExperimentSpec('home_baseline'),
          getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
          isCurrentlyOptedOut: isClientOptedOut,
          kind: 'promo_view',
          viewDedupKey: params.viewDedupKey,
          eventOccurredAtMs: exposure.observedAtMs,
          optedOut: isClientOptedOut(),
          storage,
          sender: sendConfirmedAnalyticsEvent,
        });
      }
    });
  };

  const tryRecordL1HomePromoView = () => {
    if (disposed || l1PromoViewSent) return;
    const storage = getSafeLocalStorage();
    const hbSpec = getActiveExperimentSpec('home_baseline');
    const activeExpKey = formatHomeBaselineExpKey(hbSpec);
    if (!hbSpec || hbSpec.mode === 'off' || !activeExpKey || !storage) return;

    // 闭环 R5 P0-4：在曝光达标当下冻结原始曝光时点与原始队列；若此刻尚无队列或早于入组时刻，严禁事后追认！
    const observedAtMs = Date.now();
    const cohortAtObservation = readRetentionCohort(storage);
    if (
      !cohortAtObservation ||
      cohortAtObservation.tombstoned ||
      cohortAtObservation.expKey !== activeExpKey ||
      observedAtMs < cohortAtObservation.enrolledAtMs
    ) {
      return;
    }
    if (cohortAtObservation.enroll.state !== 'pending' && cohortAtObservation.enroll.state !== 'confirmed') {
      return;
    }

    const visibilityOrigin: 'initial_viewport' | 'scroll' =
      typeof window !== 'undefined' && (window.scrollY ?? 0) <= 2 ? 'initial_viewport' : 'scroll';
    frozenExposure = {
      observedAtMs,
      expectedCohortExpKey: cohortAtObservation.expKey,
      expectedEnrolledAtMs: cohortAtObservation.enrolledAtMs,
      visibilityOrigin,
    };

    if (cohortAtObservation.enroll.state === 'confirmed') {
      commitFrozenL1PromoView(frozenExposure);
      return;
    }

    const recheckFrozenCohort = () => {
      if (disposed || l1PromoViewSent || !frozenExposure) return;
      if (isClientOptedOut()) {
        stopWaitingForCohort();
        return;
      }
      const latest = readRetentionCohort(storage);
      if (
        latest &&
        !latest.tombstoned &&
        latest.expKey === frozenExposure.expectedCohortExpKey &&
        latest.enrolledAtMs === frozenExposure.expectedEnrolledAtMs &&
        latest.enroll.state === 'confirmed'
      ) {
        commitFrozenL1PromoView(frozenExposure);
      } else if (
        !latest ||
        latest.tombstoned ||
        latest.expKey !== frozenExposure.expectedCohortExpKey ||
        latest.enroll.state === 'expired_unknown'
      ) {
        stopWaitingForCohort();
      }
    };

    // 闭环 R5 P0-4 + R6 P1-1：同时订阅同标签内存通知与跨标签 storage 事件，订阅后立即复查一次防竞态
    if (!unsubCohortWait) {
      unsubCohortWait = subscribeRetentionCohortChange(recheckFrozenCohort);
    }
    if (!storageWaitHandler && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      storageWaitHandler = (e: StorageEvent) => {
        if (
          e.key === null ||
          e.key === RETENTION_COHORT_STORAGE_KEY ||
          e.key === OPT_OUT_STORAGE_KEY
        ) {
          recheckFrozenCohort();
        }
      };
      window.addEventListener('storage', storageWaitHandler);
    }
    recheckFrozenCohort();
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = () => {
    clearTimer();
    if (disposed || !inView || viewedPromoKeys.has(params.viewDedupKey) || document.hidden) {
      return;
    }
    timer = window.setTimeout(() => {
      timer = undefined;
      if (
        disposed ||
        document.hidden ||
        !inView ||
        !params.element.isConnected ||
        viewedPromoKeys.has(params.viewDedupKey)
      ) {
        return;
      }
      rememberViewedKey(params.viewDedupKey);
      observer?.disconnect();
      tryRecordL1HomePromoView();
      try {
        params.onViewConfirmed?.();
      } catch {
        // ignore
      }
      // 严格 10 自有键（+ 2 实验字段 = 12 键上限，严禁再增第 11 个自有键）
      emitEvent('promo_view', {
        page: params.page,
        placement: params.placement,
        promo: 'ipsteady',
        style: params.effectiveStyle,
        scenario: params.scenarioId,
        mode: params.mode,
        trigger: params.trigger,
        creative: params.creative,
        destination: params.destination,
        restored_cache: Boolean(params.restoredFromCache),
      });
    }, 1000);
  };

  observer = new IntersectionObserver(
    (entries) => {
      if (disposed || entries.length === 0) return;
      inView = entries[entries.length - 1].intersectionRatio >= 0.5;
      schedule();
    },
    { threshold: 0.5, rootMargin: '-56px 0px 0px' },
  );
  observer.observe(params.element as unknown as Element);
  document.addEventListener('visibilitychange', schedule);

  return () => {
    disposed = true;
    inView = false;
    clearTimer();
    stopWaitingForCohort();
    observer?.disconnect();
    document.removeEventListener('visibilitychange', schedule);
  };
}

export function buildPromoClickEventData(params: {
  page: IpsteadyPromoPage;
  placement: string;
  effectiveStyle: 'card' | 'compact';
  scenarioId: IpsteadyScenarioId;
  mode: 'self' | 'lookup';
  trigger: string;
  creative: string;
  destination: string;
  viewDedupKey: string;
}) {
  // 严格 10 自有键（+ 2 实验字段 = 12 键上限，严禁再增第 11 个自有键）
  return {
    page: params.page,
    placement: params.placement,
    promo: 'ipsteady' as const,
    style: params.effectiveStyle,
    scenario: params.scenarioId,
    mode: params.mode,
    trigger: params.trigger,
    creative: params.creative,
    destination: params.destination,
    // P1-05：区分“确认有效曝光（>=1s 可见）后的点击”与“1 秒内快速点击”，避免误算无约束 CTR
    after_view: viewedPromoKeys.has(params.viewDedupKey),
  };
}

function pickParamOverride(
  raw: unknown,
  fallback: string,
  forceStatic: boolean,
): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (!forceStatic && LEGACY_GENERIC_COPY.has(trimmed)) return fallback;
  return trimmed;
}

function readIsMobileViewportSync(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    try {
      // 与 Tailwind md: (@media (min-width: 768px)) 严格互补，消除 767-768px 小数宽度间隙（回应 Codex R2 §3.3）
      return !window.matchMedia('(min-width: 768px)').matches;
    } catch {
      // ignore
    }
  }
  const w = window.screen?.width;
  return typeof w === 'number' && Number.isFinite(w) && w > 0 && w < 768;
}

export function IpsteadyPromo({
  page,
  ready,
  scanRoundKey = '',
  compact = false,
  score = null,
  placement = 'default',
  mode = 'self',
  report = null,
  residentialResult = null,
  tiktokAssessment = null,
  museAssessment = null,
  egress = null,
  aiAssessment = null,
  hasRetestOrExitChange = false,
  hasManualRetest = false,
  hasExitChange = false,
  networkSignal = null,
  restoredFromCache = false,
  decisionOverride,
  promoAbOverride,
}: IpsteadyPromoProps) {
  const effectiveScore = score ?? report?.score?.value ?? null;
  const hasFiniteScore = typeof effectiveScore === 'number' && Number.isFinite(effectiveScore);
  const allowWithoutScore = isNetworkPromoPage(page) && Boolean(networkSignal);
  const eligible = ready && (hasFiniteScore || allowWithoutScore);
  const scenarioCtx = {
    page,
    mode,
    score: effectiveScore,
    report,
    residentialResult,
    tiktokAssessment,
    museAssessment,
    egress,
    aiAssessment,
    hasRetestOrExitChange,
    hasManualRetest,
    hasExitChange,
    networkSignal,
  };
  const preDecision = resolveIpsteadyPromoDecision(scenarioCtx);

  const ownExp = useExperiment('ipsteady_promo', decisionOverride ? false : eligible, {
    eligibilityGroup: preDecision.eligibilityGroup,
    isIssueScenario: preDecision.isIssueScenario,
    regionGroup: preDecision.regionGroup,
    promoPage: page,
    scenarioId: preDecision.scenarioId,
  });
  const exp = decisionOverride ?? ownExp;
  const rootRef = useRef<HTMLElement>(null);

  // 客户端首次同步读取断点并监听变化（与 Tailwind md: 统一 min-width: 768px 且加异常保护）
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => readIsMobileViewportSync());
  useEffect(() => createResponsiveViewportTracker(setIsMobileViewport), []);

  // 水合安全：仅在客户端挂载后读取开发预览参数，避免 SSR 与首帧客户端水合不匹配
  const [localPreview, setLocalPreview] = useState<ParsedLocalPromoAbPreview | null>(null);
  useEffect(() => {
    setLocalPreview(readLocalDevPromoAbPreview());
  }, []);

  const spec = getActiveExperimentSpec('ipsteady_promo');
  const promoAbScope: PromoAbTargetScope = {
    page,
    placement,
    mode,
    eligibilityGroup: preDecision.eligibilityGroup,
    scenarioId: preDecision.scenarioId,
  };
  const isLocalPromoAbPreview = Boolean(
    localPreview && isPromoAbTargetInScope(localPreview.experimentId, promoAbScope),
  );
  const params = isLocalPromoAbPreview ? V4_PRICE_BASELINE_PROMO_PARAMS : exp.params;
  // R3 P0-4 / R4 P0-B：实验位渲染必须与当前活跃批次键一致，且严禁在 r004 非 ab 态下渲染带臂实验位
  const expectedLiveExpKey =
    spec.mode === 'aa' || spec.mode === 'ab'
      ? formatExperimentKey('ipsteady_promo', spec.mode, spec.runId)
      : null;
  const r004ModeGuardOk = !(
    (spec.runId === 'r004' || spec.runId === 'r005' || spec.runId === 'r006') &&
    spec.mode !== 'ab'
  );
  const experimentBatchMatches =
    isLocalPromoAbPreview ||
    exp.presentationMode !== 'experiment' ||
    (r004ModeGuardOk &&
      expectedLiveExpKey !== null &&
      exp.experimentKey === expectedLiveExpKey &&
      (exp.runId === undefined || exp.runId === spec.runId));

  const { shouldRender: baseShouldRender, effectiveCompact, effectiveStyle } =
    evaluatePromoPresentation({
      ready,
      score: effectiveScore,
      allowWithoutScore,
      compact,
      isMobileViewport,
      expReady: isLocalPromoAbPreview ? true : exp.ready,
      expFailed: isLocalPromoAbPreview ? false : exp.failed || isRuntimeConfigFailed(),
      specEnabled: isLocalPromoAbPreview ? true : spec.enabled === true,
      presentationMode: isLocalPromoAbPreview ? 'baseline' : exp.presentationMode,
      triggerMode: isLocalPromoAbPreview ? 'all' : spec.triggerMode,
      eligibilityGroup: preDecision.eligibilityGroup,
      isIssueScenario: preDecision.isIssueScenario,
      page,
      scenarioId: preDecision.scenarioId,
      params,
    });
  const shouldRender = baseShouldRender && experimentBatchMatches;
  // 商业变现实验 v3：仅在基础常驻基线（spec.mode=off 且 presentationMode=baseline）或纯本地预览时启用；
  // 未启用/加载中/失败/404/503 时零阻塞保持默认样式，绝不隐藏 v4_price 广告。
  const promoAbEligible =
    shouldRender &&
    (isLocalPromoAbPreview || (spec.mode === 'off' && exp.presentationMode === 'baseline'));
  const ownPromoAb = usePromoAb({
    eligible: promoAbEligible,
    isMobileViewport,
    scope: promoAbScope,
    disabled: Boolean(promoAbOverride),
  });
  const rawPromoAb = promoAbOverride ?? ownPromoAb;
  const promoAbActiveInScope =
    rawPromoAb.active &&
    (rawPromoAb.experimentId
      ? isPromoAbTargetInScope(rawPromoAb.experimentId, promoAbScope)
      : true);
  const promoAb = promoAbActiveInScope ? rawPromoAb : { ...rawPromoAb, active: false, utmArm: 'off' as const, utmRunId: null };
  const forceStatic = params.copyMode === 'static';
  const isRedNoseMode = (page === 'tiktok_ip_check' || page === 'muse') && !forceStatic;
  const effectiveCtaEmphasis = isRedNoseMode
    ? 'solid_accent'
    : promoAb.active
      ? promoAb.ctaEmphasis
      : 'default';
  const isSolidAccentCta = effectiveCtaEmphasis === 'solid_accent';
  const isAbVariant =
    !isRedNoseMode && promoAb.active && promoAb.mode === 'ab' && promoAb.arm === 'variant';
  const useOfferAiVariant =
    isAbVariant &&
    promoAb.armSpec.aiOfferMode === 'ai_selection' &&
    isPromoAbTargetInScope('promo_offer_ai', promoAbScope);
  const useHomeSlotMinimalVariant =
    !useOfferAiVariant &&
    isAbVariant &&
    promoAb.armSpec.homeSlotMode === 'after_todos_minimal' &&
    isPromoAbTargetInScope('promo_home_slot', promoAbScope);
  const useOfferNonAiVariant =
    !useOfferAiVariant &&
    !useHomeSlotMinimalVariant &&
    isAbVariant &&
    promoAb.armSpec.copyLayout === 'offer_receipt' &&
    promoAb.armSpec.issueOfferMode === 'contextual_non_ai' &&
    isPromoAbTargetInScope('promo_offer_non_ai', promoAbScope);
  const useBigSwingVariant =
    !useOfferAiVariant &&
    !useHomeSlotMinimalVariant &&
    !useOfferNonAiVariant &&
    isAbVariant &&
    promoAb.armSpec.copyLayout === 'scannable_terms';
  const effectiveLayout = isRedNoseMode
    ? 'offer_receipt'
    : useOfferAiVariant
      ? 'ai_selection'
      : useHomeSlotMinimalVariant
        ? 'home_slot_minimal'
        : useOfferNonAiVariant
          ? 'offer_receipt'
          : useBigSwingVariant
            ? 'scannable_terms'
            : 'legacy';

  const priceAnchor =
    typeof params.priceAnchor === 'string' && params.priceAnchor.trim()
      ? params.priceAnchor.trim()
      : DEFAULT_IPSTEADY_PRICE_ANCHOR;
  const cleanAngle: IpsteadyCleanAngle =
    params.cleanAngle === 'dedicated' ? 'dedicated' : 'price';
  const scenarioOverrides =
    params.scenarioOverrides && typeof params.scenarioOverrides === 'object'
      ? (params.scenarioOverrides as Partial<Record<IpsteadyScenarioId, IpsteadyScenarioOverride>>)
      : undefined;

  const contextual = resolveIpsteadyPromoDecision(scenarioCtx, {
    priceAnchor,
    cleanAngle,
    scenarioOverrides,
  });

  const hasScenarioHrefOverride = Boolean(
    scenarioOverrides?.[contextual.scenarioId]?.href &&
      isAllowedIpsteadyHref(scenarioOverrides[contextual.scenarioId]?.href),
  );
  const armHref = isAllowedIpsteadyHref(params.href) ? params.href : null;
  const tiktokRedNoseCopy =
    page === 'tiktok_ip_check' && !forceStatic
      ? resolveTiktokRedNoseCopy(contextual, scenarioCtx, priceAnchor)
      : null;
  const museRedNoseCopy =
    page === 'muse' && !forceStatic
      ? resolveMuseRedNoseCopy(contextual, scenarioCtx, priceAnchor)
      : null;
  const redNoseCopy = tiktokRedNoseCopy ?? museRedNoseCopy;
  const offerAiCopy =
    !redNoseCopy && useOfferAiVariant
      ? applyOfferAiVariant(contextual, scenarioCtx, priceAnchor)
      : null;
  const homeSlotCopy =
    !redNoseCopy && useHomeSlotMinimalVariant
      ? applyHomeSlotMinimalVariant(contextual, priceAnchor)
      : null;
  const offerNonAiCopy =
    !redNoseCopy && useOfferNonAiVariant
      ? applyOfferNonAiVariant(contextual, scenarioCtx, priceAnchor)
      : null;
  const bigSwingCopy =
    !redNoseCopy && useBigSwingVariant
      ? applyBigSwingPromoVariant(contextual, scenarioCtx, priceAnchor)
      : null;
  const receiptCopy = redNoseCopy ?? offerNonAiCopy;
  const activeVariantCopy =
    redNoseCopy ?? offerAiCopy ?? homeSlotCopy ?? offerNonAiCopy ?? bigSwingCopy;
  const resolvedBaseHref: AllowedIpsteadyHref = activeVariantCopy
    ? activeVariantCopy.href
    : forceStatic
      ? (armHref ?? DEFAULT_IPSTEADY_HREF)
      : hasScenarioHrefOverride
        ? contextual.href
        : armHref && armHref !== DEFAULT_IPSTEADY_HREF
          ? armHref
          : contextual.href;
  const resolvedDestination = resolveIpsteadyDestination(resolvedBaseHref);
  const resolvedCreative = DEFAULT_IPSTEADY_CREATIVE;
  // 跨站 UTM：两层共用 utm_campaign=promo_<runId>，仅 ab 模式的高分实验位附 _a/_b，问题常驻基线与 AA 不附误导性策略臂码
  const utmArm =
    exp.enrolled &&
    spec.mode === 'ab' &&
    (exp.presentationMode === 'experiment' || exp.presentationMode === undefined)
      ? exp.arm
      : 'off';
  const utmRunId =
    exp.presentationMode === 'experiment' && typeof exp.runId === 'string'
      ? exp.runId
      : spec.runId;
  const resolvedHref = appendSafePromoUtm(
    resolvedBaseHref,
    promoAb.active && promoAb.mode === 'ab' && promoAb.utmRunId
      ? {
          runId: promoAb.utmRunId,
          style: effectiveStyle,
          creative: resolvedCreative,
          arm: promoAb.utmArm,
        }
      : {
          runId: utmRunId,
          style: effectiveStyle,
          creative: resolvedCreative,
          arm: utmArm,
        },
  );

  const headline = pickParamOverride(params.headline, contextual.headline, forceStatic);
  const body = pickParamOverride(params.body, contextual.body, forceStatic);
  const compactBody = pickParamOverride(params.compactBody, contextual.compactBody, forceStatic);
  const cta = pickParamOverride(params.cta, contextual.cta, forceStatic);
  const compactCta = pickParamOverride(params.compactCta, contextual.compactCta, forceStatic);

  // 去重键严格不含 style：跨断点时重置未满 1s 计时器，已曝光则保留首次样式不重发
  const viewDedupKey = `${page}|${mode}|${scanRoundKey || 'none'}|${placement}|${contextual.scenarioId}|${resolvedCreative}|${exp.experimentKey ?? 'default'}|${exp.arm}`;

  const onPromoAbFirstViewRef = useRef(promoAb.onFirstView);
  onPromoAbFirstViewRef.current = promoAb.onFirstView;

  useEffect(() => {
    const el = rootRef.current;
    if (!shouldRender || !el) return;
    return createPromoViewTracker({
      element: el,
      viewDedupKey,
      page,
      placement,
      effectiveStyle,
      scenarioId: contextual.scenarioId,
      mode,
      trigger: contextual.trigger,
      creative: resolvedCreative,
      destination: resolvedDestination,
      restoredFromCache,
      onViewConfirmed: () => onPromoAbFirstViewRef.current(),
    });
  }, [
    shouldRender,
    viewDedupKey,
    page,
    placement,
    effectiveStyle,
    contextual.scenarioId,
    mode,
    contextual.trigger,
    resolvedCreative,
    resolvedDestination,
    restoredFromCache,
  ]);

  if (!shouldRender) return null;

  const asideClassName = offerAiCopy
    ? aiOffer.card
    : homeSlotCopy
      ? homeSlot.card
      : receiptCopy
        ? nonAiOffer.receipt
        : bigSwingCopy
          ? swing.card
          : effectiveCompact
            ? 'mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-paper)] px-3.5 py-2.5 text-[13px] md:flex-nowrap'
            : 'mt-3 grid grid-cols-[1fr_23%] items-center gap-x-3 gap-y-2 overflow-hidden rounded-[14px] border border-[var(--border-default)] bg-[var(--bg-paper)] p-4 md:grid-cols-[20%_1fr_auto] md:gap-x-5 md:gap-y-1 md:p-0';

  const legacyActionClassName = `inline-flex shrink-0 items-center gap-1.5 justify-self-start font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 ${
    effectiveCompact
      ? isSolidAccentCta
        ? 'rounded-md bg-[var(--tone-tier4)] px-2.5 py-1 text-[12px] leading-tight text-[var(--ink-inverse)] hover:opacity-90 max-md:ml-auto md:ml-auto'
        : 'text-[var(--tone-tier4)] hover:underline max-md:ml-auto md:ml-auto'
      : isSolidAccentCta
        ? 'rounded-lg bg-[var(--tone-tier4)] px-3 py-2 text-[13px] text-[var(--ink-inverse)] shadow-sm hover:opacity-90 max-md:col-span-full max-md:mt-1 max-md:w-full max-md:justify-center max-md:py-2.5 md:col-start-3 md:row-span-3 md:row-start-1 md:mr-5 md:rounded-[10px] md:px-4 md:py-[11px] md:text-sm'
        : 'rounded-lg bg-[var(--ink-primary)] px-3 py-2 text-[13px] text-[var(--bg-paper)] hover:opacity-85 max-md:col-span-full max-md:mt-1 max-md:w-full max-md:justify-center max-md:py-2.5 md:col-start-3 md:row-span-3 md:row-start-1 md:mr-5 md:rounded-[10px] md:px-4 md:py-[11px] md:text-sm'
  }`;

  const handlePromoClick = () => {
    const clickData = buildPromoClickEventData({
      page,
      placement,
      effectiveStyle,
      scenarioId: contextual.scenarioId,
      mode,
      trigger: contextual.trigger,
      creative: resolvedCreative,
      destination: resolvedDestination,
      viewDedupKey,
    });
    trackEvent('promo_click', clickData);
    if (promoAb.active) {
      promoAb.onPromoClick(clickData.after_view);
    }
    void recordL1GuardrailEvent({
      spec: getActiveExperimentSpec('home_baseline'),
      getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
      isCurrentlyOptedOut: isClientOptedOut,
      kind: 'promo_click',
      viewDedupKey,
      optedOut: isClientOptedOut(),
      storage: getSafeLocalStorage(),
      sender: sendConfirmedAnalyticsEvent,
    });
  };

  return (
    <aside
      ref={rootRef}
      aria-label="ipsteady 推广"
      data-nosnippet=""
      data-replay-block=""
      data-promo-scenario={contextual.scenarioId}
      data-promo-placement={placement}
      data-promo-style={effectiveStyle}
      data-promo-cta-style={effectiveCtaEmphasis}
      data-promo-layout={effectiveLayout}
      className={asideClassName}
    >
      {offerAiCopy ? (
        <div className={aiOffer.layout}>
          <div className={aiOffer.identity}>
            <span className={aiOffer.brand}>
              <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
              <span>ipsteady</span>
              <span className={aiOffer.badge}>推广</span>
            </span>
            <span className={aiOffer.price} data-promo-price="">
              <strong>{offerAiCopy.monthlyPrice}</strong>/月起
            </span>
          </div>
          <div className={aiOffer.copy}>
            <strong className={aiOffer.title}>{offerAiCopy.headline}</strong>
            <p className={aiOffer.features}>
              {offerAiCopy.features[0]}
              <span aria-hidden="true"> · </span>
              {offerAiCopy.features[1]}
            </p>
          </div>
          <a
            href={resolvedHref}
            target="_blank"
            rel="sponsored noopener noreferrer"
            onClick={handlePromoClick}
            className={aiOffer.action}
          >
            {offerAiCopy.cta}
            <ArrowRight aria-hidden size={15} />
          </a>
        </div>
      ) : homeSlotCopy ? (
        <div className={homeSlot.layout}>
          <div className={homeSlot.offer}>
            <div className={homeSlot.brand}>
              <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
              ipsteady
              <span>推广</span>
            </div>
            <div className={homeSlot.price} data-promo-price="">
              美区 <strong>{homeSlotCopy.monthlyPrice}</strong>/月起
            </div>
          </div>
          <div className={homeSlot.details}>
            <strong className={homeSlot.headline}>{homeSlotCopy.headline}</strong>
            <p className={homeSlot.features}>
              {homeSlotCopy.features[0]}
              <span aria-hidden="true"> · </span>
              {homeSlotCopy.features[1]}
            </p>
          </div>
          <a
            href={resolvedHref}
            target="_blank"
            rel="sponsored noopener noreferrer"
            onClick={handlePromoClick}
            className={homeSlot.action}
          >
            {homeSlotCopy.cta}
            <ArrowRight aria-hidden size={15} />
          </a>
        </div>
      ) : receiptCopy ? (
        <div className={nonAiOffer.inner}>
          <div className={nonAiOffer.offer}>
            <span className={nonAiOffer.brand}>
              <Image
                src="/ipsteady/mark.svg"
                width={20}
                height={20}
                alt=""
                unoptimized
                className={nonAiOffer.logo}
              />
              <span>ipsteady</span>
              <span className={nonAiOffer.badge}>推广</span>
            </span>
            <span className={nonAiOffer.price} data-promo-price="">
              美区 <strong>{receiptCopy.monthlyPrice}</strong>/月起
            </span>
          </div>
          <div className={nonAiOffer.message}>
            <strong className={nonAiOffer.title}>{receiptCopy.headline}</strong>
            <p className={nonAiOffer.features}>
              {receiptCopy.features[0]}
              <span aria-hidden="true"> · </span>
              {receiptCopy.features[1]}
            </p>
          </div>
          <a
            href={resolvedHref}
            target="_blank"
            rel="sponsored noopener noreferrer"
            onClick={handlePromoClick}
            className={nonAiOffer.action}
          >
            {receiptCopy.cta}
            <ArrowRight aria-hidden size={15} />
          </a>
        </div>
      ) : bigSwingCopy ? (
        <div className={swing.layout}>
          <div className={swing.offer}>
            <div className={swing.brand}>
              <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
              ipsteady
              <span>推广</span>
            </div>
            <div className={swing.price} data-promo-price="">
              美区 <strong>{bigSwingCopy.monthlyPrice}</strong>/月起
            </div>
          </div>
          <div className={swing.details}>
            <strong className={swing.headline}>{bigSwingCopy.headline}</strong>
            <ul className={swing.features}>
              {bigSwingCopy.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          </div>
          <a
            href={resolvedHref}
            target="_blank"
            rel="sponsored noopener noreferrer"
            onClick={handlePromoClick}
            className={swing.action}
          >
            {bigSwingCopy.cta}
            <ArrowRight aria-hidden size={15} />
          </a>
        </div>
      ) : (
        <>
          {!effectiveCompact && (
            <div className="relative col-start-2 row-span-2 row-start-1 self-stretch overflow-hidden rounded-lg md:col-start-1 md:row-span-3 md:rounded-none">
              <Image
                src="/ipsteady/home.webp"
                alt=""
                fill
                unoptimized
                className="object-cover object-[65%_63%]"
              />
            </div>
          )}
          <div
            className={`flex shrink-0 items-center gap-1.5 font-semibold ${
              effectiveCompact ? '' : 'text-sm md:mt-[18px] md:text-[15px]'
            }`}
          >
            <Image src="/ipsteady/mark.svg" width={20} height={20} alt="" unoptimized />
            <span>ipsteady</span>
            <span className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] leading-none font-semibold text-[var(--ink-secondary)]">
              推广
            </span>
          </div>
          {!effectiveCompact && (
            <strong className="text-base leading-snug font-semibold lg:text-xl">{headline}</strong>
          )}
          <p
            className={`text-[var(--ink-secondary)] ${
              effectiveCompact
                ? 'min-w-0 flex-1 max-md:order-last max-md:w-full max-md:flex-none'
                : 'col-span-full text-[13px] leading-relaxed md:col-span-1 md:mb-[18px] md:text-sm'
            }`}
          >
            {effectiveCompact ? compactBody : body}
          </p>
          <a
            href={resolvedHref}
            target="_blank"
            rel="sponsored noopener noreferrer"
            onClick={handlePromoClick}
            className={legacyActionClassName}
          >
            {effectiveCompact ? compactCta : cta}
            <ArrowRight aria-hidden size={15} />
          </a>
        </>
      )}
    </aside>
  );
}
