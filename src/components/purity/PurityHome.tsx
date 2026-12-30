'use client';

/**
 * 首页「IP 质检身份页」整块：工具条 → 身份页主卡 → 出口一览 → 本机环境 → 需要处理 → 证据
 *
 * 只负责排版和展示；检测状态、打码、复制、搜索、导出、终端对比这些逻辑都由
 * InspectionWorkbench 传进来（slot 或回调），这样 AI 专页那条路径完全不受影响。
 * 首屏只回答三件事：IP 本身怎么样（身份页）、各网站分别看到哪个地址（出口一览）、
 * 本机有没有跨界泄露（本机环境）。逐项证据默认折叠在最下面。
 */
import { History } from 'lucide-react';
import { useHistoryReview } from '@/components/layout/HistoryReviewProvider';
import { isFirstHomeReceipt } from '@/lib/analytics/history-observation';
import { useFeatureView } from '@/lib/analytics/feature-visibility';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { HistoryRound, LocalHistory } from '@/lib/tools/history-review';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import {
  createResponsiveViewportTracker,
  IpsteadyPromo,
} from '@/components/ui/IpsteadyPromo';
import { countryCodeToFlag, maskIpsInText } from '@/components/ui/theme-tokens';
import {
  formatExperimentKey,
  getActiveExperimentSpec,
  isRuntimeConfigFailed,
} from '@/lib/analytics/entry-trial';
import { isClientOptedOut } from '@/lib/analytics/opt-out';
import {
  getSafePromoAbStorage,
  isPromoAbTargetInScope,
  resolvePromoAbPresentation,
} from '@/lib/analytics/promo-ab-cohort';
import {
  getPromoAbRuntimeSnapshot,
  loadPromoAbRuntime,
} from '@/lib/analytics/promo-ab-runtime';
import { useExperiment } from '@/lib/analytics/use-entry-trial';
import {
  INACTIVE_PROMO_AB_PRESENTATION,
  usePromoAb,
  type UsePromoAbResult,
} from '@/lib/analytics/use-promo-ab';
import {
  readLocalDevPromoAbPreview,
  type ParsedLocalPromoAbPreview,
} from '@/lib/experiments/promo-ab-schema';
import { evaluatePromoPresentation } from '@/lib/experiments/promo-gate';
import { V4_PRICE_BASELINE_PROMO_PARAMS } from '@/lib/experiments/schema';
import { resolveIpsteadyPromoDecision } from '@/lib/promo/ipsteady-scenarios';
import { buildPurityView, type PurityEnvCell, type PurityExit } from '@/lib/purity/view-model';
import type { FixSuggestion, FullScanState, IpReport } from '@/types/ipqc';
import { ConnectivityPanel } from './ConnectivityPanel';
import { IdentityCard, TONE_CLASS, type IdentityPhase } from './IdentityCard';
import { ScrambleText } from './motion';

export interface PurityHomeProps {
  state: FullScanState;
  /** 已过私网 / 回环拦截的有效报告 */
  report: IpReport | null;
  mounted: boolean;
  isLookup: boolean;
  isScanning: boolean;
  isStageError: boolean;
  /** 页面主地址（已过拦截，未打码） */
  displayIpRaw: string | null;
  /** 已按打码状态格式化的主地址 */
  displayIpText: string;
  geoSummary: string | null;
  maskIp: boolean;
  copiedIp: boolean;
  status: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
  onCopyIp: () => void;
  onToggleMask: () => void;
  onRetest: (origin?: 'guide') => void;
  onBackToSelf: () => void;
  onLookupIp: (ip: string) => void;
  onOpenSearch: () => void;
  /** 查其他 IP 的搜索框（沿用工作台原有实现） */
  searchSlot: ReactNode;
  /** 专项检测站内链接（SEO 内链，必须保留） */
  aiLinksSlot: ReactNode;
  /** 分享 / 复制 Markdown / 终端对比按钮 */
  exportSlot: ReactNode;
  /** 完整证据明细（DetailsSection） */
  detailsSlot: ReactNode;
  taskSlot?: ReactNode;
  historyCompareSlot?: ReactNode;
  autoBaselineDiffSlot?: ReactNode;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** "为什么是 N 分"：滚到账单 */
  onWhy: () => void;
  /** 推广位严格准入（仅实时检测全部正常结束后为 true） */
  promoEligible?: boolean;
  /** 本轮检测结果是否来自 10 分钟会话缓存恢复（仅用于 promo_view 监控口径拆分） */
  restoredFromCache?: boolean;
  /** 当前检测轮次本地去重键（绝不上传） */
  scanRoundKey?: string;
  /** 本机检测到本次会话重测或最近两次自检出口 IP 发生变化（仅用于本机场景匹配，绝不上传） */
  hasRetestOrExitChange?: boolean;
  hasManualRetest?: boolean;
  hasExitChange?: boolean;
}

/** 环境格状态 → 图标字符 */
const ENV_ICON: Record<Exclude<PurityEnvCell['tone'], 'pending'>, string> = {
  ok: '✓',
  warn: '!',
  bad: '!',
  neutral: 'i',
};

export function isFirstSaveHintValid(params: {
  mounted: boolean;
  isLookup: boolean;
  restoredFromCache: boolean;
  state: FullScanState;
  data: LocalHistory | null;
  round: HistoryRound | null;
}): boolean {
  const { mounted, isLookup, restoredFromCache, state, data, round } = params;
  if (
    !mounted ||
    isLookup ||
    restoredFromCache ||
    state.phase !== 'complete' ||
    !isFirstHomeReceipt(state.localRecord)
  ) {
    return false;
  }
  if (!round || typeof round !== 'object' || round.kind !== 'saved') return false;
  if (state.localRecord?.status !== 'saved' || round.id !== state.localRecord.id) return false;
  return Boolean(
    data &&
      data.status === 'enabled' &&
      !data.damagedPin &&
      !data.baseline.entry &&
      data.entries.length === 1 &&
      data.entries[0].id === round.id &&
      data.entries[0].timestamp === round.timestamp,
  );
}

export function FirstSaveHint({
  state,
  mounted,
  isLookup,
  restoredFromCache,
  historyOverride,
}: {
  state: FullScanState;
  mounted: boolean;
  isLookup: boolean;
  restoredFromCache: boolean;
  historyOverride?: { data: LocalHistory | null; round: HistoryRound | null };
}) {
  const ctx = useHistoryReview();
  const history = historyOverride ?? ctx;
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const data = history?.data ?? null;
  const round = history?.round ?? null;
  const savedRound =
    round !== null && typeof round === 'object' && round.kind === 'saved' ? round : null;
  const matchesCurrentReceipt = Boolean(
    savedRound &&
      state.localRecord?.status === 'saved' &&
      savedRound.id === state.localRecord.id,
  );
  const valid = isFirstSaveHintValid({
    mounted,
    isLookup,
    restoredFromCache,
    state,
    data,
    round,
  });

  useEffect(() => {
    if (matchesCurrentReceipt && savedRound && data && !valid) {
      setDismissedId(savedRound.id);
    }
  }, [matchesCurrentReceipt, savedRound, data, valid]);

  const show = valid && savedRound !== null && dismissedId !== savedRound.id;
  const hintView = useFeatureView(
    show ? state.completedAt : null,
    'history_status_view',
    { scope: 'first_hint' },
  );

  if (!show) return null;
  return (
    <span ref={hintView} className="qc-first-save-hint" data-nosnippet data-replay-block="">
      <History size={14} strokeWidth={1.8} aria-hidden="true" />
      <span>结果已存到此浏览器，换网再测可对比。</span>
    </span>
  );
}

export function PurityHome(props: PurityHomeProps) {
  const {
    state,
    report,
    mounted,
    isLookup,
    isScanning,
    isStageError,
    displayIpRaw,
    displayIpText,
    geoSummary,
    maskIp,
    copiedIp,
    status,
  } = props;

  // 视图模型只在客户端挂载后计算，服务端输出骨架，避免水合不一致
  const view = useMemo(
    () => buildPurityView(state, mounted ? report : null, { maskIp }),
    [state, report, mounted, maskIp],
  );

  const phase: IdentityPhase = !mounted || (!report && !isStageError) ? 'loading' : report ? 'ready' : 'error';
  const runKey = report ? `${state.startedAt ?? 'run'}|${report.ip}` : null;

  // 归属地一行
  const locLine = useMemo(() => {
    if (!mounted || !report) return null;
    const flag = countryCodeToFlag(report.geo.primary.countryCode);
    const asn = [report.asn.asn ? `AS${report.asn.asn}` : null, report.asn.org].filter(Boolean).join(' ');
    if (report.flags.infrastructureKind) return [asn, '全球多节点'].filter(Boolean).join(' · ');
    return [`${flag} ${geoSummary ?? ''}`.trim(), asn].filter(Boolean).join(' · ');
  }, [mounted, report, geoSummary]);

  // 需要处理：去掉 AI 平台类，文字里的地址跟随打码
  const todos = useMemo<FixSuggestion[]>(
    () => (mounted && report ? state.suggestions.filter((s) => s.category !== 'platform') : []),
    [mounted, report, state.suggestions],
  );

  // 查指定 IP 时在线复核失败、用了离线保底：提示并给重试
  const notice =
    mounted && isLookup && report && state.phase === 'complete' && state.error ? (
      <div className="qc-inline-warn" role="status">
        <span>{state.error}</span>
        <button type="button" className="qc-btn" onClick={() => props.onRetest()}>
          重试在线核验
        </button>
      </div>
    ) : null;

  const statusView = useFeatureView(
    mounted && !isLookup && !props.restoredFromCache && state.phase === 'complete' &&
    isFirstHomeReceipt(state.localRecord) ? state.completedAt : null,
    'history_status_view', { scope: 'first_saved' },
  );
  const showSelfPanels = !isLookup && phase !== 'error';
  const promoScore = report?.score.value ?? null;
  const homePromoReady = Boolean(props.promoEligible) && typeof promoScore === 'number' && Number.isFinite(promoScore);
  const homeMode: 'self' | 'lookup' = isLookup ? 'lookup' : 'self';
  const homePromoDecisionState = resolveIpsteadyPromoDecision({
    page: 'home',
    mode: homeMode,
    score: promoScore,
    report,
    hasRetestOrExitChange: Boolean(props.hasRetestOrExitChange),
    hasManualRetest: Boolean(props.hasManualRetest),
    hasExitChange: Boolean(props.hasExitChange),
  });
  const homePromoDecision = useExperiment('ipsteady_promo', homePromoReady, {
    eligibilityGroup: homePromoDecisionState.eligibilityGroup,
    isIssueScenario: homePromoDecisionState.isIssueScenario,
    regionGroup: homePromoDecisionState.regionGroup,
    promoPage: 'home',
    scenarioId: homePromoDecisionState.scenarioId,
  });

  // 客户端视口监听与水合安全预览解析 + 检测期只读预取 v3 配置（不提前入组或写 cohort）
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [localPreview, setLocalPreview] = useState<ParsedLocalPromoAbPreview | null>(null);
  useEffect(() => {
    const cleanupViewport = createResponsiveViewportTracker(setIsMobileViewport);
    const preview = readLocalDevPromoAbPreview();
    setLocalPreview(preview);
    setPreviewChecked(true);
    if (!preview && getPromoAbRuntimeSnapshot().status === 'idle') {
      void loadPromoAbRuntime();
    }
    return cleanupViewport;
  }, []);

  const homeSpec = getActiveExperimentSpec('ipsteady_promo');
  const homePromoScope = {
    page: 'home' as const,
    mode: homeMode,
    eligibilityGroup: homePromoDecisionState.eligibilityGroup,
    scenarioId: homePromoDecisionState.scenarioId,
  };
  const isLocalHomePreview = Boolean(
    localPreview && isPromoAbTargetInScope(localPreview.experimentId, homePromoScope),
  );
  const homeExpParams = isLocalHomePreview
    ? V4_PRICE_BASELINE_PROMO_PARAMS
    : homePromoDecision.params;
  const expectedLiveExpKey =
    homeSpec.mode === 'aa' || homeSpec.mode === 'ab'
      ? formatExperimentKey('ipsteady_promo', homeSpec.mode, homeSpec.runId)
      : null;
  const r004ModeGuardOk = !(
    (homeSpec.runId === 'r004' || homeSpec.runId === 'r005' || homeSpec.runId === 'r006') &&
    homeSpec.mode !== 'ab'
  );
  const homeExperimentBatchMatches =
    isLocalHomePreview ||
    homePromoDecision.presentationMode !== 'experiment' ||
    (r004ModeGuardOk &&
      expectedLiveExpKey !== null &&
      homePromoDecision.experimentKey === expectedLiveExpKey &&
      (homePromoDecision.runId === undefined || homePromoDecision.runId === homeSpec.runId));

  // 父层复用与 IpsteadyPromo 完全一致的展示门控（统一 compact=true 彻底消除两臂 props 混杂）
  const { shouldRender: homeBaseShouldRender } = evaluatePromoPresentation({
    ready: Boolean(props.promoEligible),
    score: promoScore,
    compact: true,
    isMobileViewport,
    expReady: isLocalHomePreview ? true : homePromoDecision.ready,
    expFailed: isLocalHomePreview ? false : homePromoDecision.failed || isRuntimeConfigFailed(),
    specEnabled: isLocalHomePreview ? true : homeSpec.enabled === true,
    presentationMode: isLocalHomePreview ? 'baseline' : homePromoDecision.presentationMode,
    triggerMode: isLocalHomePreview ? 'all' : homeSpec.triggerMode,
    eligibilityGroup: homePromoDecisionState.eligibilityGroup,
    isIssueScenario: homePromoDecisionState.isIssueScenario,
    page: 'home',
    scenarioId: homePromoDecisionState.scenarioId,
    params: homeExpParams,
  });
  const homeShouldRender = homeBaseShouldRender && homeExperimentBatchMatches;
  const homePromoAbEligible =
    homeShouldRender &&
    (isLocalHomePreview ||
      (homeSpec.mode === 'off' && homePromoDecision.presentationMode === 'baseline'));

  // 按 scanRoundKey 锁定本轮位置：防止慢配置响应后卡片从 after_card 二次跳到 after_todos
  const roundLockKey = `${props.scanRoundKey || runKey || 'none'}|${homeMode}`;
  const roundLockRef = useRef<{
    key: string;
    placement: 'after_card' | 'after_todos';
    lockedOutLate: boolean;
  } | null>(null);

  const alreadyLockedOutLate = Boolean(
    roundLockRef.current &&
      roundLockRef.current.key === roundLockKey &&
      roundLockRef.current.lockedOutLate,
  );

  // 父层唯一一次 usePromoAb 调用：子组件通过 promoAbOverride 复用，杜绝重复订阅/入组
  const homePromoAb = usePromoAb({
    eligible: homePromoAbEligible && !alreadyLockedOutLate,
    isMobileViewport,
    scope: homePromoScope,
  });

  const v2FallbackPlacement: 'after_card' | 'after_todos' =
    homePromoDecision.params.placement === 'after_todos' ? 'after_todos' : 'after_card';

  const runtimeSnap = getPromoAbRuntimeSnapshot();
  const isRuntimeHomeSlotActive =
    runtimeSnap.status === 'ready' &&
    Boolean(runtimeSnap.config?.enabled) &&
    runtimeSnap.config?.active?.mode === 'ab' &&
    runtimeSnap.config?.active?.experimentId === 'promo_home_slot';

  const syncHomeSlotPresentation =
    isRuntimeHomeSlotActive && runtimeSnap.config
      ? resolvePromoAbPresentation({
          config: runtimeSnap.config,
          storage: getSafePromoAbStorage(),
          optedOut: isClientOptedOut(),
          scope: homePromoScope,
        })
      : null;

  const isHomeSlotBNow =
    homePromoAb.active &&
    homePromoAb.experimentId === 'promo_home_slot' &&
    homePromoAb.mode === 'ab' &&
    homePromoAb.arm === 'variant' &&
    homePromoAb.armSpec.homeSlotMode === 'after_todos_minimal';

  const isSyncHomeSlotB = Boolean(
    syncHomeSlotPresentation?.active &&
      syncHomeSlotPresentation.experimentId === 'promo_home_slot' &&
      syncHomeSlotPresentation.mode === 'ab' &&
      syncHomeSlotPresentation.arm === 'variant' &&
      syncHomeSlotPresentation.armSpec.homeSlotMode === 'after_todos_minimal',
  );

  let homePromoPlacement: 'after_card' | 'after_todos' = v2FallbackPlacement;
  let lockedOutLateHomeSlot = false;
  let holdPromoForHomeSlotEnroll = false;

  if (!homePromoAbEligible || !previewChecked) {
    // 兼容 SSR 单元测试 mock 返回 home_slot_b，同时绝不污染真实轮次锁
    homePromoPlacement = isHomeSlotBNow ? 'after_todos' : v2FallbackPlacement;
  } else if (roundLockRef.current && roundLockRef.current.key === roundLockKey) {
    homePromoPlacement = roundLockRef.current.placement;
    lockedOutLateHomeSlot = roundLockRef.current.lockedOutLate;
  } else if (isLocalHomePreview) {
    const lockedPlacement =
      localPreview?.experimentId === 'promo_home_slot' && localPreview.arm === 'variant'
        ? 'after_todos'
        : 'after_card';
    roundLockRef.current = {
      key: roundLockKey,
      placement: lockedPlacement,
      lockedOutLate: false,
    };
    homePromoPlacement = lockedPlacement;
  } else if (homePromoAb.settled) {
    const lockedPlacement = isHomeSlotBNow ? 'after_todos' : v2FallbackPlacement;
    roundLockRef.current = {
      key: roundLockKey,
      placement: lockedPlacement,
      lockedOutLate: false,
    };
    homePromoPlacement = lockedPlacement;
  } else if (runtimeSnap.status === 'ready') {
    if (isRuntimeHomeSlotActive) {
      if (syncHomeSlotPresentation?.enrolled) {
        const lockedPlacement = isSyncHomeSlotB ? 'after_todos' : v2FallbackPlacement;
        roundLockRef.current = {
          key: roundLockKey,
          placement: lockedPlacement,
          lockedOutLate: false,
        };
        homePromoPlacement = lockedPlacement;
      } else {
        // 已知 home_slot 活跃且配置已 ready：仅等待本地分配微任务写入完成，避免新客先闪 A 再跳 B
        holdPromoForHomeSlotEnroll = true;
      }
    } else {
      // 其他实验或禁用态：零阻塞锁原位，允许 big_swing / cta_ui / offer_non_ai 正常生效
      roundLockRef.current = {
        key: roundLockKey,
        placement: v2FallbackPlacement,
        lockedOutLate: false,
      };
      homePromoPlacement = v2FallbackPlacement;
    }
  } else if (runtimeSnap.status === 'failed') {
    roundLockRef.current = {
      key: roundLockKey,
      placement: v2FallbackPlacement,
      lockedOutLate: false,
    };
    homePromoPlacement = v2FallbackPlacement;
  } else {
    // 慢网/配置尚未返回：零阻塞先锁原位，且锁定本轮不补搬位/不补归因
    roundLockRef.current = {
      key: roundLockKey,
      placement: v2FallbackPlacement,
      lockedOutLate: true,
    };
    homePromoPlacement = v2FallbackPlacement;
    lockedOutLateHomeSlot = true;
  }

  const effectiveHomePromoAb: UsePromoAbResult = lockedOutLateHomeSlot
    ? {
        ...INACTIVE_PROMO_AB_PRESENTATION,
        settled: true,
        onFirstView: () => {},
        onPromoClick: () => {},
      }
    : homePromoAb;

  // 若父层命中了 localPreview 或 promoAb，保证唯一渲染的 <IpsteadyPromo> 与父层状态严格一致
  const sharedPromoProps = {
    page: 'home' as const,
    compact: true,
    ready: Boolean(props.promoEligible) && !holdPromoForHomeSlotEnroll,
    restoredFromCache: Boolean(props.restoredFromCache),
    scanRoundKey: props.scanRoundKey,
    score: promoScore,
    mode: homeMode,
    report,
    hasRetestOrExitChange: Boolean(props.hasRetestOrExitChange),
    hasManualRetest: Boolean(props.hasManualRetest),
    hasExitChange: Boolean(props.hasExitChange),
    decisionOverride: homePromoDecision,
    promoAbOverride: effectiveHomePromoAb,
  };

  return (
    <div className="qc-home" data-seo-protect="ipqc-identity">
      {/* ---- 工具条：左边状态（或回到自查）+ 极轻历史对比，右边查其他 IP ---- */}
      <div className="qc-toolbar">
        <div className="qc-toolbar-status">
          {isLookup ? (
            <span className="qc-status">
              <button type="button" className="qc-back" onClick={props.onBackToSelf}>
                ← 回到检测我的 IP
              </button>
            </span>
          ) : (
            <span ref={statusView} className="qc-status" data-nosnippet data-replay-block="">
              <span
                className={`qc-status-dot ${mounted && !isScanning ? TONE_CLASS[status.tone] : ''}${
                  mounted && isScanning ? ' is-live' : ''
                }`}
                aria-hidden="true"
              />
              <span>{mounted ? status.text : '正在准备检测…'}</span>
            </span>
          )}
          {props.historyCompareSlot ?? null}
          <FirstSaveHint
            state={state}
            mounted={mounted}
            isLookup={isLookup}
            restoredFromCache={Boolean(props.restoredFromCache)}
          />
        </div>
        {props.searchSlot ? (
          <div className="qc-search" data-replay-block="">
            {props.searchSlot}
          </div>
        ) : null}
      </div>

      <IdentityCard
        phase={phase}
        scanComplete={mounted && state.phase === 'complete'}
        mode={isLookup ? 'lookup' : 'self'}
        view={view}
        report={mounted ? report : null}
        runKey={runKey}
        displayIp={mounted && displayIpRaw ? displayIpText : null}
        locLine={locLine}
        maskIp={maskIp}
        copied={copiedIp}
        errorText={state.error}
        notice={<>{notice}{props.taskSlot}</>}
        onCopy={props.onCopyIp}
        onToggleMask={props.onToggleMask}
        onWhy={props.onWhy}
        onRetry={props.onRetest}
        onSearch={props.onOpenSearch}
      />

      {homePromoPlacement === 'after_card' ? (
        <IpsteadyPromo {...sharedPromoProps} placement="after_card" />
      ) : null}

      {props.autoBaselineDiffSlot ?? null}

      {/* ---- 出口一览（自查才有） ---- */}
      {showSelfPanels ? (
        <ExitStrip exits={view.exits} loading={phase === 'loading'} onLookupIp={props.onLookupIp} />
      ) : null}

      {/* ---- 网络连通性（自查才有，放在出口一览与本机环境之间） ---- */}
      {showSelfPanels ? (
        <ConnectivityPanel
          mounted={mounted}
          mainExitIp={report?.ip ?? null}
          egress={state.egress?.data ?? null}
          egressSettled={Boolean(
            state.egress && state.egress.status !== 'running' && state.egress.status !== 'idle',
          )}
          scanRunKey={runKey}
          maskIp={maskIp}
        />
      ) : null}

      {/* ---- 本机环境 / 查指定 IP 说明 ---- */}
      {showSelfPanels ? (
        <section className="qc-panel qc-rise" style={{ '--dl': '260ms' } as CSSProperties} aria-label="本机环境">
          <div className="qc-panel-h">
            <h2>本机环境</h2>
            <span>只在你的浏览器里计算，不上传</span>
          </div>
          <div className="qc-env" data-nosnippet data-replay-block="">
            {(view.env.length > 0 ? view.env : PENDING_ENV).map((c) => (
              <EnvCell key={c.key} cell={c} />
            ))}
          </div>
          <div className="qc-foot">
            <span
              className={`qc-sum ${
                view.envSummary && view.envSummary.tone !== 'pending' ? TONE_CLASS[view.envSummary.tone] : ''
              }`}
              data-nosnippet
              data-replay-block=""
            >
              {view.envSummary?.text ?? '正在核验网络通道…'}
            </span>
            {props.exportSlot}
          </div>
        </section>
      ) : isLookup ? (
        <section className="qc-panel qc-rise" style={{ '--dl': '200ms' } as CSSProperties}>
          <div className="qc-foot" style={{ marginTop: 0 }}>
            <span className="qc-sum">查指定 IP 只看 IP 本身；你的本机环境和多站分流要回到自查才会检测。</span>
            {props.exportSlot}
          </div>
        </section>
      ) : null}

      {/* ---- 需要处理 ---- */}
      {todos.length > 0 ? (
        <section className="qc-panel qc-rise" style={{ '--dl': '340ms' } as CSSProperties} aria-label="需要处理">
          <div className="qc-panel-h" style={{ marginBottom: 8 }} data-replay-block="">
            <h2>需要处理（{todos.length} 项）</h2>
            {isScanning ? <span>还在核验，可能还会增加</span> : null}
          </div>
          <div data-nosnippet data-replay-block="">
            {todos.map((t, i) => (
              <div key={t.id} className="qc-todo-it">
                <span className={`qc-todo-n${t.severity === 'medium' ? ' is-medium' : ''}`}>{i + 1}</span>
                <div>
                  <div className="qc-todo-tt">{maskIpsInText(t.title, maskIp)}</div>
                  <div className="qc-todo-act">
                    {maskIpsInText(t.action || t.observed || '', maskIp)}
                  </div>
                  {t.observed && t.action ? (
                    <div className="qc-todo-obs">
                      <span>测到：</span>
                      {maskIpsInText(t.observed, maskIp)}
                    </div>
                  ) : null}
                  {/* 有结构化分步指引时用轻量弹窗承接，保持首页极度紧凑；指定查询换 IP 场景同时给出「查新 IP」入口 */}
                  {t.guide ? (
                    <div className="qc-todo-actions">
                      <ActionGuideTrigger
                        title={maskIpsInText(t.title, maskIp)}
                        guide={t.guide}
                        tone={t.severity === 'medium' ? 'warn' : 'bad'}
                        observed={t.observed ? maskIpsInText(t.observed, maskIp) : null}
                        whenToCare={t.whenToCare ? maskIpsInText(t.whenToCare, maskIp) : null}
                        onRetest={props.onRetest}
                        lookupMode={isLookup && t.category === 'ip'}
                        retestLabel={isLookup ? '复查当前 IP' : undefined}
                        secondaryAction={
                          isLookup && t.category === 'ip'
                            ? { label: '查新 IP', onClick: props.onOpenSearch, primary: true }
                            : undefined
                        }
                      />
                      {isLookup && t.category === 'ip' ? (
                        <button
                          type="button"
                          className="qc-todo-search-btn"
                          onClick={props.onOpenSearch}
                        >
                          查新 IP
                        </button>
                      ) : null}
                    </div>
                  ) : t.whenToCare || t.howToVerify || t.detail ? (
                    <details className="qc-todo-more">
                      <summary>什么时候需要管 · 怎么复测</summary>
                      {t.whenToCare ? <p>{maskIpsInText(t.whenToCare, maskIp)}</p> : null}
                      {t.howToVerify ? <p>{maskIpsInText(t.howToVerify, maskIp)}</p> : null}
                      {!t.whenToCare && !t.howToVerify && t.detail ? <p>{maskIpsInText(t.detail, maskIp)}</p> : null}
                    </details>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {homePromoPlacement === 'after_todos' ? (
        <IpsteadyPromo {...sharedPromoProps} placement="after_todos" />
      ) : null}
      {props.aiLinksSlot}

      {/* ---- 证据：账单展开，逐项明细默认折叠 ---- */}
      <section className="qc-panel qc-rise" style={{ '--dl': '420ms' } as CSSProperties} aria-label="评分账单与证据">
        <div className="qc-bill" id="qc-bill" data-replay-block="">
          <h3>{view.bill?.total !== null && view.bill?.total !== undefined ? `${view.bill.total} 分是怎么来的` : '分数是怎么来的'}</h3>
          {view.bill ? (
            <div data-nosnippet>
              {view.bill.rows.map((r, i) => (
                <div key={`${r.label}-${i}`} className="qc-bill-row">
                  <span>{r.label}</span>
                  <span className="qc-mono">{r.value}</span>
                </div>
              ))}
              <div className="qc-bill-row is-total">
                <span>结果</span>
                <span className="qc-mono">{view.bill.total ?? '证据不足'}</span>
              </div>
            </div>
          ) : (
            <div aria-hidden="true">
              <span className="qc-sk" style={{ width: '60%', margin: '8px 0' }} />
              <span className="qc-sk" style={{ width: '80%', margin: '8px 0' }} />
              <span className="qc-sk" style={{ width: '50%', margin: '8px 0 4px' }} />
            </div>
          )}
        </div>
        <button
          type="button"
          className="qc-acc-btn"
          aria-expanded={props.detailsOpen}
          aria-controls="qc-details"
          onClick={props.onToggleDetails}
        >
          <span>
            <b>全部证据明细</b>
            <span style={{ color: 'var(--ink-muted)', marginLeft: 8, fontSize: 12.5 }}>
              {isLookup ? '黑名单 · 网段登记 · 多库定位 · 同网段邻居' : '黑名单 · 网段登记 · 多站出口 · 本机环境'}
            </span>
          </span>
          <span>
            {props.detailsOpen ? '收起' : '展开'} <span className="qc-chev">›</span>
          </span>
        </button>
        <div
          id="qc-details"
          className="accordion-grid"
          data-open={props.detailsOpen ? 'true' : 'false'}
          inert={!props.detailsOpen}
        >
          <div className="accordion-inner">{props.detailsSlot}</div>
        </div>
      </section>
    </div>
  );
}

/** 出口一览还没开始时的占位行 */
const PENDING_EXITS: PurityExit[] = [
  { key: 'main', label: '国外网站', ip: null, display: null, note: '', tone: 'pending' },
  { key: 'domestic', label: '国内网站', ip: null, display: null, note: '', tone: 'pending' },
  { key: 'ipv6', label: 'IPv6', ip: null, display: null, note: '', tone: 'pending' },
];

/** 本机环境还没开始时的占位格 */
const PENDING_ENV: PurityEnvCell[] = [
  { key: 'webrtc', label: 'WebRTC', tone: 'pending', text: '检测中…' },
  { key: 'dns', label: 'DNS', tone: 'pending', text: '检测中…' },
  { key: 'ipv6', label: 'IPv6', tone: 'pending', text: '检测中…' },
  { key: 'locale', label: '时区与语言', tone: 'pending', text: '检测中…' },
];

/** 出口一览：每个网站群体看到的是哪个地址；非主出口可以一键查这个地址 */
function ExitStrip({
  exits,
  loading,
  onLookupIp,
}: {
  exits: PurityExit[];
  loading: boolean;
  onLookupIp: (ip: string) => void;
}) {
  const rows = exits.length > 0 ? exits : PENDING_EXITS;
  return (
    <section
      className="qc-exits qc-rise"
      style={{ '--dl': '180ms', '--n': rows.length } as CSSProperties}
      aria-label="出口一览"
      data-nosnippet
      data-replay-block=""
    >
      <div className="qc-exits-h">出口一览</div>
      {rows.map((e) => (
        <div key={e.key} className={`qc-exit${e.tone === 'bad' ? ' is-bad' : e.tone === 'pending' ? ' is-pending' : ''}`}>
          <span className="k">{e.label}</span>
          <div className="qc-exit-v">
            <b title={e.display ?? undefined}>
              {e.flag ? (
                <span className="qc-exit-flag" aria-hidden="true">
                  {e.flag}
                </span>
              ) : null}
              {e.display ? <ScrambleText text={e.display} /> : loading && e.key === 'main' ? '识别中…' : '探测中…'}
            </b>
            {e.meta ? (
              <span className="qc-exit-meta" title={e.meta}>
                {e.meta}
              </span>
            ) : null}
          </div>
          <span className="n">
            {e.note ? <i>{e.note}</i> : null}
            {e.ip && e.key !== 'main' && e.key !== 'all' ? (
              <button type="button" className="qc-lookup" onClick={() => onLookupIp(e.ip as string)}>
                查这个
              </button>
            ) : null}
          </span>
        </div>
      ))}
    </section>
  );
}

/** 本机环境的一格（保持纯粹状态展示，操作按钮统一收口至紧邻的「需要处理」） */
function EnvCell({ cell }: { cell: PurityEnvCell }) {
  const pending = cell.tone === 'pending';

  return (
    <div
      className={`qc-cell${cell.tone === 'bad' ? ' is-bad' : cell.tone === 'warn' ? ' is-warn' : ''}`}
    >
      <div className="qc-cell-t">
        <span
          className={`qc-ic ${pending ? 'is-spin' : TONE_CLASS[cell.tone as Exclude<typeof cell.tone, 'pending'>]}`}
          aria-hidden="true"
        >
          {pending ? '' : ENV_ICON[cell.tone as Exclude<typeof cell.tone, 'pending'>]}
        </span>
        <span>{cell.label}</span>
      </div>
      <div className="qc-cell-b">{cell.text}</div>
    </div>
  );
}
