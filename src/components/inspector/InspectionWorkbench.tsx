'use client';

import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ClipboardCopy,
  Copy,
  Eye,
  EyeOff,
  Globe,
  History,
  Loader2,
  RefreshCw,
  Search,
  Share2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';
import { DetailsSection } from '@/components/inspector/DetailsSection';
import { HomeTasks } from '@/components/purity/HomeTasks';
import { PurityHome } from '@/components/purity/PurityHome';
import { useUi } from '@/components/layout/ToastProvider';
import { BookmarkBanner } from '@/components/ui/BookmarkBanner';
import type { ProbeChannelStep } from '@/components/ui/ChecklistSection';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { ExportActions } from '@/components/ui/ExportActions';
import { useModalA11y } from '@/components/ui/use-modal-a11y';
import {
  bucketFirstPaintMs,
  bucketRevisitDays,
  bucketScanLatencyMs,
  bucketScanTotalMs,
  ensureRetentionPendingSchedulerStarted,
  observeSelfScanExitForRound,
  resolveAnalyticsPage,
  sendConfirmedAnalyticsEvent,
  sendRetentionDiagEvent,
  trackEvent,
} from '@/lib/analytics/client';
import { getActiveExperimentSpec, subscribeActiveRuntimeConfig } from '@/lib/analytics/entry-trial';
import { isClientOptedOut } from '@/lib/analytics/opt-out';
import {
  checkAndReportL1Revisit,
  enrollL1Cohort,
  getAllowedAutoBaselineExpKeys,
  getSafeLocalStorage,
  recordFirstPostEnrollSelfOutcome,
  registerFirstPostEnrollSelfStart,
  subscribeRetentionCohortChange,
} from '@/lib/analytics/retention-cohort';
import {
  getRuntimeExperimentsSnapshot,
  subscribeRuntimeExperimentsState,
} from '@/lib/analytics/runtime-experiments';
import {
  computeHistoryDiff,
  createHistoryEntry,
  loadHistory,
  readEffectiveBaseline,
  resolveComparisonReference,
  type EffectiveBaselineResult,
} from '@/lib/probes/history';
import { snapshot as buildComparisonSnapshot } from '@/lib/tools/comparison';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  getTierMeta,
  isPrivateOrLoopbackIp,
  isValidIpInput,
  parseUserTargetInput,
} from '@/components/ui/theme-tokens';
import { formatCompletedAgeZh } from '@/lib/probes/cache-freshness';
import type { ExtendedFullScanState } from '@/lib/probes/orchestrator';
import { useScanObservation } from '@/lib/analytics/use-scan-observation';
import { useExperiment } from '@/lib/analytics/use-entry-trial';
import { isScanEligibleForPromo } from '@/lib/experiments/promo-gate';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { extractConciseScoreTags } from '@/lib/scoring/engine';
import type {
  AiPlatformKey,
  CliLinkageFeedback,
  FeedbackPlatform,
  FullScanState,
  IpReport,
  PlatformId,
} from '@/types/ipqc';

export type CliModalSource = 'exit_column' | 'triage_cli' | 'recheck' | 'quick_task' | 'hash' | 'footer';

export interface DedicatedRenderContext {
  state: FullScanState;
  /** 经过私网纵深拦截的有效 IP 报告（阶段 0 / 错误态时为 null） */
  effectiveReport: IpReport | null;
  hasRealIpReport: boolean;
  maskIp: boolean;
  onToggleMaskIp: () => void;
  channelSteps: ProbeChannelStep[];
  isLookup: boolean;
  isScanning: boolean;
  isErrorNoReport: boolean;
  targetIp: string | null;
  displayIpRaw: string | null;
  geoSummary: string | null;
  actualBasis: string | null;
  onInspectScore: () => void;
  onOpenCliModal: (source?: CliModalSource) => void;
  onRetest: () => void;
  onUpdateCliLinkage?: (platform: AiPlatformKey, feedback: CliLinkageFeedback) => void;
  onClearPlatformStability?: (platform?: AiPlatformKey) => void;
  /** 工具条状态文字（"检测完成" / "正在识别公网出口…"），身份页布局的专页自己画工具条时用 */
  statusLine?: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
  /** 推广位严格准入（仅实时自检全部正常结束后为 true，排除缓存恢复/降级/出错/空分/指定查询） */
  promoEligible?: boolean;
  /** 本次检测轮次的本地去重键（仅限前端去重，绝不上报） */
  scanRoundKey?: string;
}

interface InspectionWorkbenchProps {
  heading: string;
  subheading: string;
  initialLookupIp?: string | null;
  focusPlatform?: PlatformId;
  showSearchBar?: boolean;
  /** 专页模式：用平台聚焦首屏取代通用工作台，并把完整通用明细折叠在下方 */
  renderDedicatedBody?: (ctx: DedicatedRenderContext) => ReactNode;
  /** 专页模式是否由 renderDedicatedBody 自行渲染 ExportActions（以传入实时 aiAssessments） */
  dedicatedRendersExport?: boolean;
  /** 兼容扩展：主卡片下方的补充诊断区块 */
  renderPlatformPanel?: (state: FullScanState, maskIp: boolean) => ReactNode;
  /** 是否默认折叠底部全维度明细（AI 专页默认 true，首页默认 false） */
  collapseDetailsByDefault?: boolean;
  /**
   * 专页首屏布局：card = 旧版"出口 IP 行 + 专页主体"卡片；identity = 设计规范 v2 的身份页，
   * 地址行、打码都交给专页主体自己画（目前只有 /claude 用）
   */
  dedicatedLayout?: 'card' | 'identity';
}

type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

const SSR_PLATFORM_LINKS: Array<{ id: PlatformId; name: string; href: string }> = [
  { id: 'claude', name: 'Claude', href: '/claude' },
  { id: 'chatgpt', name: 'ChatGPT', href: '/chatgpt' },
  { id: 'gemini', name: 'Gemini', href: '/gemini' },
];

const TONE_STYLE: Record<Tone, { color: string; background: string; dot: string }> = {
  ok: { color: 'var(--tone-ok)', background: 'var(--tone-ok-bg)', dot: 'var(--vivid-tier6)' },
  warn: { color: 'var(--tone-warn)', background: 'var(--tone-warn-bg)', dot: 'var(--vivid-tier3)' },
  bad: { color: 'var(--tone-bad)', background: 'var(--tone-bad-bg)', dot: 'var(--vivid-tier1)' },
  neutral: {
    color: 'var(--tone-neutral)',
    background: 'var(--tone-neutral-bg)',
    dot: 'var(--vivid-tier0)',
  },
};

export function InspectionWorkbench({
  heading,
  subheading,
  initialLookupIp = null,
  focusPlatform,
  showSearchBar = true,
  renderDedicatedBody,
  dedicatedRendersExport = false,
  renderPlatformPanel,
  collapseDetailsByDefault = false,
  dedicatedLayout = 'card',
}: InspectionWorkbenchProps) {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const {
    openHistory,
    historyVersion,
    bumpHistory,
    showToast,
    maskIp,
    maskIpReady,
    setMaskIp,
    pendingLookupIp,
    pendingLookupTarget,
    clearPendingLookup,
    requestInPageLookup,
  } = useUi();
  const effectiveMaskIp = maskIpReady ? maskIp : true;
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cliDialogRef = useRef<HTMLDivElement | null>(null);
  const cliCloseBtnRef = useRef<HTMLButtonElement | null>(null);

  const scanOptions = useMemo(
    () =>
      focusPlatform
        ? {
            skipAi: false,
            egressProfile: 'ai' as const,
            enrichSplitPlatformExit: focusPlatform === 'claude',
          }
        : { skipAi: true, egressProfile: 'home' as const },
    [focusPlatform],
  );

  const analyticsPage = resolveAnalyticsPage(pathname);
  const {
    state,
    history,
    restoredFromCache,
    completedAtMs,
    startSelfScan,
    lookupIp,
    rescan,
    updateCliLinkage,
    clearPlatformStability,
  } = useIpqcScan({
    initialLookupIp,
    autoStart: true,
    scanOptions,
    onLiveScanEvent(event, liveState) {
      const liveReport = liveState.ipReport;
      if (
        !liveReport ||
        !liveState.startedAt ||
        (liveState.mode === 'self' && isPrivateOrLoopbackIp(liveReport.ip))
      ) {
        return;
      }

      const startedMs = Date.parse(liveState.startedAt);
      if (event === 'first_report') {
        trackEvent('scan_first_paint', {
          page: analyticsPage,
          mode: liveState.mode,
          first_paint_bucket: bucketFirstPaintMs(Date.now() - startedMs),
        });
        return;
      }

      const completedMs = liveState.completedAt ? Date.parse(liveState.completedAt) : Date.now();
      const hasUnavailable = focusPlatform
        ? (['claude', 'chatgpt', 'gemini'] as const).some(
            (id) => liveState.platforms[id]?.status === 'unavailable',
          )
        : undefined;
      trackEvent(
        'scan_completed',
        {
          page: analyticsPage,
          mode: liveState.mode,
          score_grade: liveReport.score.grade,
          ip_type: liveReport.ipType,
          ip_type_reason: liveReport.ipTypeReasonCode ?? 'unknown',
          ptr_status: liveReport.ptr?.status ?? 'not_queried',
          has_split_egress: Boolean(liveState.egress?.data?.splitRoutingDetected),
          ...(hasUnavailable !== undefined ? { has_unavailable: hasUnavailable } : {}),
          latency_bucket: bucketScanLatencyMs(completedMs - startedMs),
          ...(liveState.mode === 'self'
            ? { revisit_bucket: bucketRevisitDays(liveState.selfRevisitDays ?? null) }
            : {}),
        },
        { includeFirstTouch: true },
      );

      // L1（home_baseline）一次性跨日留存计数与受控自动留档（仅中文首页全新实时 self 完检，10m 缓存不触发）
      if (analyticsPage === 'home' && liveState.mode === 'self' && typeof window !== 'undefined') {
        ensureRetentionPendingSchedulerStarted();
        // 先注销上一轮可能残留的 5 秒晚到订阅（闭环 P1-4）
        if (lateConfigCleanupRef.current) {
          lateConfigCleanupRef.current();
          lateConfigCleanupRef.current = null;
        }
        const storage = getSafeLocalStorage();
        const isPrerendered = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const frozenSnapshot = buildComparisonSnapshot(liveState);
        // 闭环 B08：首页启动、成功、失败三处统一使用 home:${startedMs} 作为轮次 ID（与 frozenSnapshot.id 严格分离）
        const frozenRoundId = `home:${startedMs}`;
        activeHomeRoundIdRef.current = frozenRoundId;

        const runL1Round = async () => {
          if (unmountedRef.current || activeHomeRoundIdRef.current !== frozenRoundId) return;
          const hbSpec = getActiveExperimentSpec('home_baseline');
          if (!hbSpec || (hbSpec.mode !== 'aa' && hbSpec.mode !== 'ab')) return;
          const optedOut = isClientOptedOut();
          const degraded = Boolean(liveReport.dataFreshness?.degraded);
          await recordFirstPostEnrollSelfOutcome({
            spec: hbSpec,
            getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
            isCurrentlyOptedOut: isClientOptedOut,
            outcome: 'succeeded',
            roundId: frozenRoundId,
            startedAtMs: startedMs,
            nowMs: completedMs,
            optedOut,
            storage,
            sender: sendConfirmedAnalyticsEvent,
          });
          if (unmountedRef.current || activeHomeRoundIdRef.current !== frozenRoundId) return;
          await checkAndReportL1Revisit({
            spec: hbSpec,
            getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
            isCurrentlyOptedOut: isClientOptedOut,
            surface: 'home',
            scanStartMs: startedMs,
            scanCompleteMs: completedMs,
            restoredFromCache: false,
            isPrerendered,
            phase: liveState.phase,
            error: liveState.error,
            degraded,
            optedOut,
            storage,
            sender: sendConfirmedAnalyticsEvent,
            diagSender: sendRetentionDiagEvent,
          });
          if (hbSpec.phase === 'recruiting') {
            const res = await enrollL1Cohort({
              spec: hbSpec,
              getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
              isCurrentlyOptedOut: isClientOptedOut,
              eligibility: {
                page: 'home',
                mode: 'self',
                restoredFromCache: false,
                isPrerendered,
                phase: liveState.phase,
                error: liveState.error,
                reportFailure: liveState.reportFailure,
                report: liveReport,
                optedOut,
                storage,
              },
              snapshotEntry: frozenSnapshot,
              sender: sendConfirmedAnalyticsEvent,
              diagSender: sendRetentionDiagEvent,
              nowMs: completedMs,
            });
            if (res.autoSaved) {
              bumpHistory();
            }
          }
        };

        const loaderSnap = getRuntimeExperimentsSnapshot();
        if (loaderSnap.status === 'ready') {
          void runL1Round();
        } else if (loaderSnap.status === 'idle' || loaderSnap.status === 'loading') {
          // 闭环 P1-4：配置晚于完检到达时，对冻结轮次做 5 秒内有界重判，离开页面或开启新轮时立即注销
          let settled = false;
          const cleanup = () => {
            if (!settled) {
              settled = true;
              unsub();
              clearTimeout(timer);
            }
          };
          const unsub = subscribeRuntimeExperimentsState((snap) => {
            if (settled) return;
            if (snap.status === 'ready') {
              cleanup();
              lateConfigCleanupRef.current = null;
              void runL1Round();
            } else if (snap.status === 'failed') {
              cleanup();
              lateConfigCleanupRef.current = null;
            }
          });
          const timer = window.setTimeout(() => {
            cleanup();
            if (lateConfigCleanupRef.current === cleanup) {
              lateConfigCleanupRef.current = null;
            }
          }, 5_000);
          lateConfigCleanupRef.current = cleanup;
        }
      }
    },
  });

  const errorTrackedRef = useRef<string | null>(null);
  const urlLookupTrackedRef = useRef<string | null>(null);
  const unmountedRef = useRef(false);
  const activeHomeRoundIdRef = useRef<string | null>(null);
  const lateConfigCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (lateConfigCleanupRef.current) {
        lateConfigCleanupRef.current();
        lateConfigCleanupRef.current = null;
      }
    };
  }, []);

  // 闭环 B08 + P1-4：新 self 扫描启动时立即取消上一轮 5s 晚到配置订阅，并登记首个入组后轮次起点
  useEffect(() => {
    if (analyticsPage !== 'home' || state.mode !== 'self' || !state.startedAt) return;
    const startedMs = Date.parse(state.startedAt);
    if (!Number.isFinite(startedMs)) return;
    const roundId = `home:${startedMs}`;
    activeHomeRoundIdRef.current = roundId;
    if (lateConfigCleanupRef.current) {
      lateConfigCleanupRef.current();
      lateConfigCleanupRef.current = null;
    }
    const hbSpec = getActiveExperimentSpec('home_baseline');
    if (!hbSpec || hbSpec.mode === 'off') return;
    void registerFirstPostEnrollSelfStart({
      spec: hbSpec,
      roundId,
      startedAtMs: startedMs,
      storage: getSafeLocalStorage(),
    });
  }, [analyticsPage, state.mode, state.startedAt]);

  // 闭环 P1-3：首页灰条统一读取与 /compare、HistoryDrawer 一致的对照基准并标明来源与日期
  const [effectiveBaseline, setEffectiveBaseline] = useState<EffectiveBaselineResult>({
    kind: 'none',
    entry: null,
  });
  useEffect(() => {
    const syncBaseline = () => {
      const storage = getSafeLocalStorage();
      const hbSpec = getActiveExperimentSpec('home_baseline');
      const allowed = getAllowedAutoBaselineExpKeys(hbSpec, storage);
      setEffectiveBaseline(readEffectiveBaseline({ storage, allowedAutoExpKeys: allowed }));
    };
    syncBaseline();
    const u1 = subscribeActiveRuntimeConfig(syncBaseline);
    const u2 = subscribeRuntimeExperimentsState(syncBaseline);
    const u3 = subscribeRetentionCohortChange(syncBaseline);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [historyVersion, state.completedAt]);

  const unifiedHistoryDiff = useMemo<{
    summary: string;
    source: 'manual' | 'auto' | 'history';
  } | null>(() => {
    if (state.phase !== 'complete' || state.ipReport?.isPrivate) return null;
    if (state.ipReport) {
      const storage = getSafeLocalStorage();
      const curEntry = createHistoryEntry(state.ipReport, {
        envStatus: state.environment?.status,
        claudeStatus: state.platforms.claude?.status,
        webrtcHasExtraIp: state.webrtc?.data ? state.webrtc.data.leakedIps.length > 0 : undefined,
        hasSplitEgress: state.egress?.data ? state.egress.data.splitRoutingDetected : undefined,
        timestamp: state.startedAt ?? state.completedAt ?? new Date().toISOString(),
      });
      const ref = resolveComparisonReference({
        current: curEntry,
        effectiveBaseline,
        historyList: loadHistory(storage),
      });
      if (ref.kind !== 'none' && ref.entry) {
        const base = ref.entry;
        const isSameRound =
          curEntry.id === base.id ||
          curEntry.timestamp === base.timestamp ||
          (state.completedAt != null && base.timestamp === state.completedAt);
        if (!isSameRound) {
          const dayLabel =
            ref.savedDay ??
            (Number.isFinite(Date.parse(base.timestamp))
              ? new Date(base.timestamp).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
              : '');
          const baselineLabelOverride =
            ref.kind === 'manual'
              ? `对比手动固定正常状态（${dayLabel}）`
              : ref.kind === 'auto'
                ? `对比本机自动对照（${dayLabel}，非手动确认正常）`
                : curEntry.ip !== base.ip
                  ? `对比上一个不同出口（${dayLabel}）`
                  : `对比上一次检测（${dayLabel}）`;
          const diff = computeHistoryDiff(curEntry, base, { baselineLabelOverride });
          if (diff) return { summary: diff.summary, source: ref.kind };
        }
      }
    }
    return state.historyDiff?.summary ? { summary: state.historyDiff.summary, source: 'history' } : null;
  }, [effectiveBaseline, state]);

  // SSR 与首次整页水合时会话缓存必为空（state.phase === 'idle'），故 mounted 必为 false 不破坏水合；
  // 仅客户端站内切换命中已完成缓存时首帧即视为已挂载，避免 1 帧骨架闪烁。
  const [mounted, setMounted] = useState(
    () => typeof window !== 'undefined' && state.phase === 'complete' && Boolean(state.ipReport),
  );
  const [searchOpen, setSearchOpen] = useState(Boolean(initialLookupIp));
  const [searchInput, setSearchInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [resolvingDomain, setResolvingDomain] = useState(false);
  const [resolvedDomainInfo, setResolvedDomainInfo] = useState<{
    hostname: string;
    activeIp: string;
    ipv4: string[];
    ipv6: string[];
    ips: string[];
  } | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const prevInitialLookupRef = useRef<string | null | undefined>(undefined);
  const [shakeKey, setShakeKey] = useState(0);
  const manualRetestPendingRef = useRef(false);
  const [manualRetestRoundKey, setManualRetestRoundKey] = useState<string | null>(null);
  const [exitObservationState, setExitObservationState] = useState<{
    roundKey: string;
    changed: boolean;
  } | null>(null);
  const [copiedIp, setCopiedIp] = useState(false);
  const [cliModalOpen, setCliModalOpen] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  // 首页（非 AI 专页）走「IP 质检身份页」布局；证据明细在首页默认折叠
  const isHome = !renderDedicatedBody;
  const [detailsExpanded, setDetailsExpanded] = useState(isHome ? false : !collapseDetailsByDefault);

  useEffect(() => {
    setMounted(true);
    return () => {
      resolveAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (state.phase !== 'complete' || completedAtMs === null) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [state.phase, completedAtMs]);

  const isLookup = state.mode === 'lookup';
  // 专页用身份页布局：只在自查时生效，查指定 IP 仍走旧卡片
  const isIdentityDedicated = Boolean(renderDedicatedBody) && dedicatedLayout === 'identity' && !isLookup;
  const isScanning =
    state.phase === 'idle' || state.phase === 'initializing' || state.phase === 'probing';

  // Defense-in-depth private/loopback guard: NEVER flash 127.0.0.1 / ::1 as a real exit report in self mode
  const rawReport = state.ipReport;
  const report: IpReport | null =
    !isLookup && rawReport && isPrivateOrLoopbackIp(rawReport.ip) ? null : rawReport;
  const hasRealIpReport = Boolean(report);

  const isStageError = state.phase === 'error' && !report;

  // 推广位严格准入（P0-04）：仅本次实时评分检测全部正常结束后才允许展示（首页支持自检及指定 IP 验货）
  const promoEligibleBase = isScanEligibleForPromo({
    mounted,
    restoredFromCache,
    isLookup,
    initialLookupIp,
    pendingLookupIp,
    resolvingDomain,
    phase: state.phase,
    isScanning,
    hasRealIpReport,
    report,
    error: state.error,
    reportFailure: state.reportFailure,
    allowLookup: isHome,
  });
  const promoScanRoundKey = state.startedAt ?? '';

  // r004 P0-1 / R3 P0-1 / R4 P1-4：必须在 useScanObservation 之前注册出口观测 effect，
  // 确保换出口完成轮次先递增代次、失效旧会话确认，随后 useScanObservation 才派发 scan_result，杜绝换出口 scan_result 误贴旧臂
  useEffect(() => {
    if (
      !promoEligibleBase ||
      isLookup ||
      !promoScanRoundKey ||
      !report?.ip ||
      report.isPrivate ||
      report.dataFreshness?.degraded
    ) {
      return;
    }
    const changed = observeSelfScanExitForRound(promoScanRoundKey, report.ip);
    setExitObservationState((prev) =>
      prev && prev.roundKey === promoScanRoundKey && prev.changed === changed
        ? prev
        : { roundKey: promoScanRoundKey, changed },
    );
  }, [
    promoEligibleBase,
    isLookup,
    promoScanRoundKey,
    report?.ip,
    report?.isPrivate,
    report?.dataFreshness?.degraded,
  ]);

  const homeTrial = useExperiment(
    'home_mobile',
    analyticsPage === 'home' && !isLookup && !initialLookupIp && !pendingLookupIp,
  );
  const showClaude = homeTrial.isVariant && homeTrial.params.showClaude !== false;
  const claudeCta =
    typeof homeTrial.params.cta === 'string' && homeTrial.params.cta.trim()
      ? homeTrial.params.cta
      : undefined;
  const markRetest = useScanObservation(analyticsPage, state, restoredFromCache);

  // Keep input and expanded state in sync when URL query changes or when Stage 3 error hits
  useEffect(() => {
    if (!maskIpReady) return;
    if (maskIp) {
      setSearchInput('');
    } else if (prevInitialLookupRef.current !== initialLookupIp) {
      setSearchInput(initialLookupIp ?? '');
    }
    prevInitialLookupRef.current = initialLookupIp;

    if (initialLookupIp) {
      setSearchOpen(!maskIp);
      setResolvedDomainInfo((prev) =>
        prev && prev.ips.includes(initialLookupIp)
          ? { ...prev, activeIp: initialLookupIp }
          : null,
      );
    } else {
      setResolvedDomainInfo(null);
    }
  }, [initialLookupIp, maskIpReady, maskIp]);

  // Consume masked in-page lookup requests only on the home workbench when targeted to '/'
  useEffect(() => {
    if (!pendingLookupIp || !showSearchBar || pathname !== '/') return;
    if (pendingLookupTarget && pendingLookupTarget !== '/') return;
    const targetIp = pendingLookupIp;
    clearPendingLookup();
    resolveAbortRef.current?.abort();
    setResolvingDomain(false);
    setResolvedDomainInfo(null);
    setSearchInput('');
    setInputError(null);
    setSearchOpen(false);
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(targetIp);
  }, [
    pendingLookupIp,
    pendingLookupTarget,
    showSearchBar,
    pathname,
    clearPendingLookup,
    lookupIp,
    analyticsPage,
  ]);

  useEffect(() => {
    if (isStageError && showSearchBar) {
      setSearchOpen(true);
    }
  }, [isStageError, showSearchBar]);

  // 轮次级绑定主动重测标记（回应 Codex R2 §3.2：仅对本次点击重测启动的 self 轮次生效，不跨新自检或 lookup 残留）
  useEffect(() => {
    if (!state.startedAt || state.mode !== 'self' || restoredFromCache) {
      if (state.mode !== 'self') {
        manualRetestPendingRef.current = false;
        setManualRetestRoundKey(null);
      }
      return;
    }
    if (manualRetestPendingRef.current) {
      manualRetestPendingRef.current = false;
      setManualRetestRoundKey(state.startedAt);
    } else if (manualRetestRoundKey !== null && manualRetestRoundKey !== state.startedAt) {
      setManualRetestRoundKey(null);
    }
  }, [state.startedAt, state.mode, restoredFromCache, manualRetestRoundKey]);

  // Bump header history badge whenever scan completes + emit analytics funnel events
  useEffect(() => {
    if (state.phase === 'complete') {
      bumpHistory();
    }
  }, [state.phase, state.completedAt, bumpHistory]);

  useEffect(() => {
    if (!initialLookupIp || urlLookupTrackedRef.current === initialLookupIp) return;
    urlLookupTrackedRef.current = initialLookupIp;
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'url_param' });
  }, [initialLookupIp, analyticsPage]);

  // D1 计时埋点：仅在本次会话实际跑完一轮自检时发一次（从 10 分钟缓存恢复时不发）
  const sawLiveScanRef = useRef<string | null>(null);
  const timingTrackedRef = useRef<string | null>(null);
  useEffect(() => {
    if (state.startedAt && (state.phase === 'initializing' || state.phase === 'probing')) {
      sawLiveScanRef.current = state.startedAt;
    }
  }, [state.phase, state.startedAt]);

  useEffect(() => {
    if (
      focusPlatform !== 'claude' ||
      state.mode !== 'self' ||
      state.phase !== 'complete' ||
      !report ||
      !state.startedAt ||
      !state.scanTiming ||
      sawLiveScanRef.current !== state.startedAt ||
      timingTrackedRef.current === state.startedAt
    ) {
      return;
    }
    timingTrackedRef.current = state.startedAt;
    trackEvent('scan_timing', {
      page: 'claude',
      probe_set: 'all_ai',
      total_bucket: bucketScanTotalMs(state.scanTiming.totalMs),
      report_bucket:
        state.scanTiming.reportMs !== null
          ? bucketFirstPaintMs(state.scanTiming.reportMs)
          : 'unknown',
      last_unit: state.scanTiming.lastUnit,
      outcome: report.dataFreshness?.degraded ? 'offline_fallback' : 'full',
    });
  }, [focusPlatform, state.mode, state.phase, state.startedAt, state.scanTiming, report]);

  useEffect(() => {
    if (state.phase !== 'error' || !state.startedAt || errorTrackedRef.current === state.startedAt) {
      return;
    }
    errorTrackedRef.current = state.startedAt;
    trackEvent('scan_error', {
      page: analyticsPage,
      mode: state.mode,
      stage: !report ? 'ip_report' : 'probes',
      reason: state.reportFailure,
    });
    // 闭环 B08：首页失败使用与启动/成功完全一致的轮次 ID 与真实开始时刻封账
    if (analyticsPage === 'home' && state.mode === 'self') {
      const startedMs = Date.parse(state.startedAt);
      const hbSpec = getActiveExperimentSpec('home_baseline');
      if (hbSpec && hbSpec.mode !== 'off' && Number.isFinite(startedMs)) {
        void recordFirstPostEnrollSelfOutcome({
          spec: hbSpec,
          getLatestSpec: () => getActiveExperimentSpec('home_baseline'),
          isCurrentlyOptedOut: isClientOptedOut,
          outcome: 'failed',
          roundId: `home:${startedMs}`,
          startedAtMs: startedMs,
          optedOut: isClientOptedOut(),
          storage: getSafeLocalStorage(),
          sender: sendConfirmedAnalyticsEvent,
        });
      }
    }
  }, [state.phase, state.startedAt, state.mode, report, analyticsPage]);

  useModalA11y({
    open: cliModalOpen && !isLookup,
    containerRef: cliDialogRef,
    initialFocusRef: cliCloseBtnRef,
    onEscape: () => setCliModalOpen(false),
  });

  // "/" opens & focuses the IP search field
  useEffect(() => {
    if (!showSearchBar) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      e.preventDefault();
      setSearchOpen(true);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSearchBar]);

  const activeGrade = report?.score.grade ?? 'insufficient';
  const tier = getTierMeta(report ? activeGrade : 'insufficient');

  const certStyleVars = useMemo(
    () =>
      ({
        '--active-tone': report ? tier.toneVar : 'var(--tone-tier0)',
        '--active-tone-bg': report ? tier.bgVar : 'var(--tone-tier0-bg)',
        '--active-vivid': report ? tier.vividVar : 'var(--vivid-tier0)',
      }) as CSSProperties,
    [report, tier.toneVar, tier.bgVar, tier.vividVar],
  );

  // Never show 127.0.0.1 or private/loopback IP in self mode
  const candidateIp = report?.ip ?? state.targetIp ?? state.whoami?.ip ?? null;
  const displayIpRaw =
    !isLookup && isPrivateOrLoopbackIp(candidateIp) ? null : candidateIp;
  const displayIpText = formatDisplayIp(displayIpRaw, effectiveMaskIp);

  const geoSummary = useMemo(() => {
    if (!report) return null;
    const g = report.geo.primary;
    const country = g.countryName || countryCodeToZhName(g.countryCode);
    const loc = [country, g.city || g.region].filter(Boolean).join(' · ');
    return loc || '未知归属地';
  }, [report]);

  // Concise, deduplicated short tags under score gauge (max 2 tags, <= 10 chars each)
  const basisTags = useMemo(() => {
    if (!report) return [];
    return extractConciseScoreTags(report);
  }, [report]);

  const actualBasis = useMemo(() => {
    if (!report) return null;
    if (report.score.insufficientEvidence) {
      return '独立信号源不足，不强行输出总分';
    }
    return basisTags.length > 0 ? basisTags.join(' · ') : `${report.ipTypeLabel} · 未见黑名单`;
  }, [report, basisTags]);

  // Real-time channel progress steps for ChecklistSection during Stage 0 & Stage 1
  const channelSteps = useMemo<ProbeChannelStep[]>(() => {
    if (isLookup) {
      return [
        { id: 'ip', label: '目标 IP 信誉', state: report ? 'done' : 'active' },
        { id: 'geo', label: '多库归属地与黑名单', state: report ? 'done' : 'queued' },
      ];
    }

    const egressDone = Boolean(state.egress && state.egress.status !== 'running');
    const baseSteps: ProbeChannelStep[] = [
      { id: 'ip', label: '出口 IP', state: report ? 'done' : 'active' },
      {
        id: 'egress',
        label: '多站分流',
        state: egressDone ? 'done' : report || state.egress ? 'active' : 'queued',
      },
      {
        id: 'webrtc',
        label: 'WebRTC',
        state: state.webrtc ? 'done' : report ? 'active' : 'queued',
      },
      {
        id: 'dns',
        label: 'DNS 解析',
        state: state.dns ? 'done' : report ? 'active' : 'queued',
      },
    ];
    if (focusPlatform) {
      const platformsDone = Boolean(
        report && state.platforms.claude && state.platforms.chatgpt && state.platforms.gemini,
      );
      baseSteps.push({
        id: 'ai',
        label: 'AI 平台',
        state: platformsDone ? 'done' : report ? 'active' : 'queued',
      });
    }
    return baseSteps;
  }, [isLookup, focusPlatform, report, state.egress, state.webrtc, state.dns, state.platforms]);

  // Clean streaming status line
  const statusLine = useMemo(() => {
    if (state.phase === 'error') {
      return { text: state.error || '暂时未能识别公网出口', tone: 'bad' as Tone };
    }
    if (state.phase === 'complete') {
      if (state.error && report) {
        return { text: '已展示离线库保底结果（在线复核未完成）', tone: 'warn' as Tone };
      }
      const ageText =
        completedAtMs !== null
          ? formatCompletedAgeZh(completedAtMs, nowMs, restoredFromCache)
          : '检测完成';
      if (report?.dataFreshness.degraded) {
        return { text: `${ageText} · 离线库模式`, tone: 'neutral' as Tone };
      }
      if (report?.anonymousNetwork?.overallState === 'partial_unavailable') {
        return { text: `${ageText} · 部分来源未查询`, tone: 'neutral' as Tone };
      }
      return {
        text: ageText,
        tone: 'ok' as Tone,
      };
    }
    if (!report) {
      return {
        text: isLookup ? '正在查询目标 IP 信誉…' : '正在识别公网出口…',
        tone: 'neutral' as Tone,
      };
    }
    if (isLookup) {
      return {
        text: focusPlatform ? '正在核对归属地与平台网络层…' : '正在核对归属地与网络风险库…',
        tone: 'neutral' as Tone,
      };
    }
    const pending: string[] = [];
    if (!state.egress || state.egress.status === 'running') pending.push('多站分流');
    if (!state.webrtc) pending.push('WebRTC');
    if (!state.dns) pending.push('DNS');
    if (
      focusPlatform &&
      (!state.platforms.claude || !state.platforms.chatgpt || !state.platforms.gemini)
    ) {
      pending.push('AI 平台');
    }
    return {
      text: pending.length > 0 ? `正在核验 ${pending.join(' · ')}…` : '正在收口整理结论…',
      tone: 'neutral' as Tone,
    };
  }, [
    state.phase,
    state.error,
    state.egress,
    state.webrtc,
    state.dns,
    state.platforms,
    report,
    isLookup,
    focusPlatform,
    completedAtMs,
    nowMs,
    restoredFromCache,
  ]);

  const scrollToScoreLedger = useCallback(() => {
    // 首页：账单默认展开在证据卡顶部，直接滚过去，不用展开整块明细
    if (isHome) {
      document.getElementById('qc-bill')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setDetailsExpanded(true);
    requestAnimationFrame(() => {
      const target =
        document.getElementById('score-ledger') || document.getElementById('details');
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [isHome]);

  // Handlers
  const flagInputError = (msg: string) => {
    setInputError(msg);
    setShakeKey((k) => k + 1);
    searchInputRef.current?.focus();
  };

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const raw = searchInput;
    if (!raw.trim()) {
      flagInputError('请输入 IPv4/IPv6 地址、域名或节点分享链接，例如 73.158.20.5');
      return;
    }

    // 在浏览器内存里解析目标，彻底剥离凭据/UUID/查询参数，绝不把原始链接写入 URL 或 history
    const parsed = parseUserTargetInput(raw);
    if (parsed.kind === 'invalid') {
      flagInputError(parsed.error);
      return;
    }

    if (parsed.kind === 'ip') {
      resolveAbortRef.current?.abort();
      setResolvingDomain(false);
      setResolvedDomainInfo(null);
      const cleanedIp = parsed.ip;
      setInputError(null);
      searchInputRef.current?.blur();
      if (effectiveMaskIp) {
        setSearchInput('');
        setSearchOpen(false);
      } else {
        setSearchInput(cleanedIp);
        if (showSearchBar) {
          router.push(`${pathname}?ip=${encodeURIComponent(cleanedIp)}`, { scroll: false });
        }
      }
      trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
      void lookupIp(cleanedIp);
      showToast(
        parsed.cleaned ? '已自动脱敏提取 IP，正在检测…' : '正在检测指定 IP…',
        'info',
      );
      return;
    }

    // 域名解析流：仅发送纯 hostname 至服务端 DoH 解析，地址栏仅写入最终公网 IP
    const hostname = parsed.hostname;
    resolveAbortRef.current?.abort();
    const controller = new AbortController();
    resolveAbortRef.current = controller;
    setResolvingDomain(true);
    setInputError(null);

    try {
      const res = await fetch(`/api/resolve-target?host=${encodeURIComponent(hostname)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        hostname?: string;
        primaryIp?: string;
        ipv4?: string[];
        ipv6?: string[];
        ips?: string[];
        error?: string;
      } | null;

      if (controller.signal.aborted) return;

      const candidateIps = Array.from(
        new Set(
          [
            ...(Array.isArray(data?.ipv4) ? data.ipv4 : []),
            ...(Array.isArray(data?.ipv6) ? data.ipv6 : []),
            ...(Array.isArray(data?.ips) ? data.ips : []),
            ...(typeof data?.primaryIp === 'string' ? [data.primaryIp] : []),
          ].filter((item): item is string => typeof item === 'string' && isValidIpInput(item)),
        ),
      );
      const primaryIp =
        typeof data?.primaryIp === 'string' && isValidIpInput(data.primaryIp)
          ? data.primaryIp
          : candidateIps[0];

      if (!res.ok || !data?.ok || !primaryIp) {
        setResolvedDomainInfo(null);
        flagInputError(data?.error || `未能将域名 ${hostname} 解析为可用公网 IP`);
        return;
      }

      const resolvedHost = data.hostname || hostname;
      setResolvedDomainInfo({
        hostname: resolvedHost,
        activeIp: primaryIp,
        ipv4: Array.isArray(data.ipv4) ? data.ipv4.filter((ip) => isValidIpInput(ip)) : [],
        ipv6: Array.isArray(data.ipv6) ? data.ipv6.filter((ip) => isValidIpInput(ip)) : [],
        ips: candidateIps.length > 0 ? candidateIps : [primaryIp],
      });
      setInputError(null);
      searchInputRef.current?.blur();
      if (effectiveMaskIp) {
        setSearchInput('');
      } else {
        setSearchInput(primaryIp);
        if (showSearchBar) {
          router.push(`${pathname}?ip=${encodeURIComponent(primaryIp)}`, { scroll: false });
        }
      }
      trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
      void lookupIp(primaryIp);
      showToast(`已解析域名 ${resolvedHost}，正在检测…`, 'info');
    } catch (err) {
      if (controller.signal.aborted) return;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort) {
        setResolvedDomainInfo(null);
        flagInputError(`域名 ${hostname} 解析超时或网络异常，请稍后重试`);
      }
    } finally {
      if (!controller.signal.aborted) {
        setResolvingDomain(false);
      }
    }
  };

  const handleSelectResolvedIp = (candidateIp: string) => {
    if (!isValidIpInput(candidateIp)) return;
    setResolvedDomainInfo((prev) => (prev ? { ...prev, activeIp: candidateIp } : null));
    setInputError(null);
    if (effectiveMaskIp) {
      setSearchInput('');
    } else {
      setSearchInput(candidateIp);
      if (showSearchBar) {
        router.push(`${pathname}?ip=${encodeURIComponent(candidateIp)}`, { scroll: false });
      }
    }
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(candidateIp);
    showToast('已切换检测入口 IP，正在检测…', 'info');
  };

  const handleLookupSecondaryIp = (secondaryIp: string) => {
    if (!isValidIpInput(secondaryIp)) return;
    setResolvedDomainInfo(null);
    setInputError(null);
    if (effectiveMaskIp) {
      setSearchInput('');
      setSearchOpen(false);
    } else {
      setSearchInput(secondaryIp);
      setSearchOpen(true);
      if (showSearchBar) {
        router.push(`${pathname}?ip=${encodeURIComponent(secondaryIp)}`, { scroll: false });
      }
    }
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(secondaryIp);
    showToast('正在检测另一协议栈出口…', 'info');
  };

  const handleBackToSelf = () => {
    resolveAbortRef.current?.abort();
    setResolvingDomain(false);
    setResolvedDomainInfo(null);
    setSearchInput('');
    setInputError(null);
    setSearchOpen(false);
    if (showSearchBar) {
      router.push(pathname, { scroll: false });
    }
    manualRetestPendingRef.current = false;
    setManualRetestRoundKey(null);
    trackEvent('retest_click', { page: analyticsPage, mode: 'back_to_self' });
    void startSelfScan(scanOptions);
  };

  const handleRetest = () => {
    if (state.mode === 'self') {
      manualRetestPendingRef.current = true;
    } else {
      manualRetestPendingRef.current = false;
      setManualRetestRoundKey(null);
    }
    markRetest();
    trackEvent('retest_click', { page: analyticsPage, mode: state.mode });
    void rescan({ ...scanOptions, refresh: true });
    showToast('已重新发起检测', 'info');
  };

  const handleToggleMaskIp = useCallback(
    (source: 'top_switch' | 'inline_eye' = 'top_switch') => {
      const next = !effectiveMaskIp;
      setMaskIp(next);
      if (next) {
        setSearchInput('');
      }
      showToast(
        next ? '已在当前页面隐藏 IP 中间段' : '已恢复页面显示完整 IP',
        'info',
      );
      trackEvent('hide_ip_toggle', { page: analyticsPage, enabled: next, source });
    },
    [effectiveMaskIp, setMaskIp, showToast, analyticsPage],
  );

  const openCliModal = useCallback(
    (source?: CliModalSource) => {
      setCliModalOpen(true);
      trackEvent('cli_modal_open', {
        page: analyticsPage,
        ...(source ? { source } : {}),
      });
    },
    [analyticsPage],
  );

  const handleCopyIp = async () => {
    if (!displayIpRaw) return;
    try {
      await navigator.clipboard.writeText(displayIpRaw);
      setCopiedIp(true);
      showToast(effectiveMaskIp ? '已复制完整 IP' : '已复制 IP');
      setTimeout(() => setCopiedIp(false), 1400);
    } catch {
      showToast('复制失败，请检查浏览器权限或使用 HTTPS', 'warn');
    }
  };

  const feedbackPlatform: FeedbackPlatform = focusPlatform ?? 'general';
  // Only show BookmarkBanner on revisit (2+ records or existing diff) — never nag first-time visitors!
  const shouldShowBookmarkBanner =
    state.phase === 'complete' &&
    !isLookup &&
    (history.length >= 2 || Boolean(state.historyDiff));

  /** 展开搜索框并把光标放进去 */
  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };

  /** 出口一览里点「查这个」：按指定 IP 查询该地址 */
  const handleLookupExitIp = (exitIp: string) => {
    if (!isValidIpInput(exitIp)) return;
    setResolvedDomainInfo(null);
    setInputError(null);
    if (effectiveMaskIp) {
      setSearchInput('');
      setSearchOpen(false);
    } else {
      setSearchInput(exitIp);
      setSearchOpen(true);
      if (showSearchBar) {
        router.push(`${pathname}?ip=${encodeURIComponent(exitIp)}`, { scroll: false });
      }
    }
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(exitIp);
    showToast('正在查询所选出口地址…', 'info');
  };

  /** 首页证据明细的展开 / 收起 */
  const toggleDetails = () => {
    const next = !detailsExpanded;
    setDetailsExpanded(next);
    trackEvent('details_interact', {
      page: analyticsPage,
      action: next ? 'expand_details' : 'collapse_details',
    });
  };

  // 查其他 IP 的搜索框：首页放在身份页上方的工具条里，专页仍在原位置（专页不显示搜索）
  const searchArea = showSearchBar ? (
                <div className="shrink-0 lg:w-[370px]" data-replay-block="">
                  {!searchOpen && !isLookup ? (
                    <div className="flex lg:justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setSearchOpen(true);
                          requestAnimationFrame(() => searchInputRef.current?.focus());
                        }}
                        className="lift-hover inline-flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 text-[12.5px] font-medium lg:w-auto lg:min-w-[230px]"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-elevated)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Search className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
                          <span>查其他 IP / VPS 地址</span>
                        </span>
                        <kbd className="kbd-qc hidden sm:inline-flex" aria-hidden="true">
                          /
                        </kbd>
                      </button>
                    </div>
                  ) : (
                    <div className="min-w-0">
                      <form
                        key={shakeKey}
                        onSubmit={handleSearchSubmit}
                        data-error={inputError ? 'true' : 'false'}
                        className={`search-field flex h-10 w-full items-center rounded-xl border pr-1 pl-3 ${
                          shakeKey > 0 && inputError ? 'animate-shake-x' : ''
                        }`}
                      >
                        <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                        <input
                          ref={searchInputRef}
                          type="text"
                          inputMode="url"
                          value={searchInput}
                          onChange={(e) => {
                            setSearchInput(e.target.value);
                            if (inputError) setInputError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              if (searchInput) {
                                setSearchInput('');
                                setInputError(null);
                              } else if (!isLookup && !isStageError) {
                                setSearchOpen(false);
                              } else {
                                e.currentTarget.blur();
                              }
                            }
                          }}
                          placeholder="输入 IP / 域名 / 节点链接（本地脱敏提取）"
                          aria-label="输入 IP 地址、域名或代理分享链接查询"
                          aria-invalid={Boolean(inputError)}
                          aria-describedby={inputError ? 'ipqc-search-error' : undefined}
                          autoComplete="off"
                          spellCheck={false}
                          className="font-mono-qc min-w-0 flex-1 border-0 bg-transparent px-2 text-[13.5px] font-medium outline-none placeholder:font-sans placeholder:text-[12.5px] placeholder:font-normal placeholder:text-[var(--ink-muted)]"
                        />
                        {searchInput ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchInput('');
                              setInputError(null);
                              searchInputRef.current?.focus();
                            }}
                            aria-label="清空输入"
                            className="mr-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : !isLookup && !isStageError ? (
                          <button
                            type="button"
                            onClick={() => setSearchOpen(false)}
                            aria-label="收起搜索框"
                            className="mr-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                        <button
                          type="submit"
                          disabled={resolvingDomain}
                          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-3 text-[12.5px] font-semibold whitespace-nowrap transition-[transform,opacity] hover:opacity-90 active:scale-[0.97] disabled:cursor-wait disabled:opacity-70"
                          style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
                        >
                          {resolvingDomain ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>解析中</span>
                            </>
                          ) : (
                            <>
                              <span>查询</span>
                              <ArrowRight className="h-3.5 w-3.5" />
                            </>
                          )}
                        </button>
                      </form>

                      {inputError ? (
                        <p
                          id="ipqc-search-error"
                          className="m-0 mt-1.5 text-[12px] font-medium"
                          style={{ color: 'var(--tone-bad)' }}
                          role="alert"
                        >
                          {inputError}
                        </p>
                      ) : null}

                      {resolvedDomainInfo ? (
                        <div
                          data-nosnippet
                          className="mt-2 rounded-xl border px-3 py-2 text-[11.5px] leading-[1.55]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          <div>
                            已解析域名{' '}
                            <span className="font-mono-qc font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {resolvedDomainInfo.hostname}
                            </span>{' '}
                            ➔{' '}
                            <span className="font-mono-qc font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {formatDisplayIp(resolvedDomainInfo.activeIp, effectiveMaskIp)}
                            </span>
                            （从服务端解析到的入口地址，中转/CDN 节点可能与实际出口不同）
                          </div>
                          {resolvedDomainInfo.ips.length > 1 ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                切换入口候选：
                              </span>
                              {resolvedDomainInfo.ips.map((candIp) => {
                                const isActive = candIp === resolvedDomainInfo.activeIp;
                                const family = candIp.includes(':') ? 'IPv6' : 'IPv4';
                                return (
                                  <button
                                    key={candIp}
                                    type="button"
                                    onClick={() => handleSelectResolvedIp(candIp)}
                                    className="font-mono-qc inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
                                    style={
                                      isActive
                                        ? {
                                            borderColor: 'var(--bg-inverse)',
                                            background: 'var(--bg-inverse)',
                                            color: 'var(--ink-inverse)',
                                          }
                                        : {
                                            borderColor: 'var(--border-default)',
                                            background: 'var(--bg-paper)',
                                            color: 'var(--ink-primary)',
                                          }
                                    }
                                  >
                                    <span className="opacity-75">{family}</span>
                                    <span>{formatDisplayIp(candIp, effectiveMaskIp)}</span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
  ) : null;

  // 专项检测站内链接（SEO 内链，首页必须保留）
  const aiLinksNav = (
    <nav aria-label="专项检测" id="dedicated-ai-links" className="qc-panel qc-ai-links">
      <span className="qc-ai-links-h">专项检测</span>
      <div className="qc-acts">
        {SSR_PLATFORM_LINKS.map((card) => (
          <Link
            key={card.id}
            href={card.href}
            onClick={() =>
              trackEvent('ai_nav_click', {
                from: analyticsPage,
                to: card.id,
                source: 'home_dedicated_bar',
                is_lookup: isLookup,
              })
            }
            className="qc-btn"
          >
            {card.name} IP 检测
          </Link>
        ))}
      </div>
    </nav>
  );

  // 首页分享 / 复制 / 终端对比按钮：挂载前输出同样位置的禁用占位，避免布局跳动
  const homeExportSlot = mounted ? (
    <ExportActions
      scanState={state}
      isLookupMode={isLookup}
      disabled={!hasRealIpReport || isScanning}
      focusPlatform={focusPlatform}
      onOpenCliModal={!isLookup ? openCliModal : undefined}
      bare
    />
  ) : (
    <div data-seo-protect="ipqc-export-actions" className="qc-acts" aria-hidden="true">
      <button type="button" disabled className="qc-btn is-primary" style={{ opacity: 0.45 }}>
        <Share2 className="h-3.5 w-3.5" />
        <span>分享结果</span>
      </button>
      <button type="button" disabled className="qc-btn" style={{ opacity: 0.45 }}>
        <ClipboardCopy className="h-3.5 w-3.5" />
        <span>复制 Markdown 卡</span>
      </button>
    </div>
  );

  // 首页完整证据明细（折叠在证据卡底部）
  const homeDetailsSlot = isHome ? (
    <DetailsSection
      scanState={state}
      maskIp={effectiveMaskIp}
      feedbackPlatform={feedbackPlatform}
      onBackToSelf={isLookup ? handleBackToSelf : undefined}
    />
  ) : null;

  const selfExitObservationSettled =
    isLookup ||
    (Boolean(promoScanRoundKey) && exitObservationState?.roundKey === promoScanRoundKey);
  const promoEligible = promoEligibleBase && selfExitObservationSettled;
  const hasManualRetest =
    !isLookup && Boolean(promoScanRoundKey) && manualRetestRoundKey === promoScanRoundKey;
  const hasExitChange =
    !isLookup &&
    Boolean(promoScanRoundKey) &&
    exitObservationState?.roundKey === promoScanRoundKey &&
    exitObservationState.changed;
  const hasRetestOrExitChange = hasManualRetest || hasExitChange;

  // 专页主体的上下文：旧卡片和身份页两种布局共用
  const dedicatedCtx: DedicatedRenderContext = {
    state,
    effectiveReport: report,
    hasRealIpReport,
    maskIp: effectiveMaskIp,
    onToggleMaskIp: handleToggleMaskIp,
    channelSteps,
    isLookup,
    isScanning,
    isErrorNoReport: isStageError,
    targetIp: state.targetIp,
    displayIpRaw,
    geoSummary,
    actualBasis,
    onInspectScore: scrollToScoreLedger,
    onOpenCliModal: openCliModal,
    onRetest: handleRetest,
    onUpdateCliLinkage: updateCliLinkage,
    onClearPlatformStability: clearPlatformStability,
    statusLine: mounted ? statusLine : undefined,
    promoEligible,
    scanRoundKey: promoScanRoundKey,
  };

  return (
    <div style={certStyleVars} className="relative" data-seo-protect="ipqc-workbench">
      {/* Tone-reactive ambient glow */}
      <div className="page-glow" aria-hidden="true" />

      <div className="relative z-[1]">
        {/* ==================== Title Row ==================== */}
        <section className="flex items-center justify-between gap-x-2 gap-y-2 pt-3 pb-2.5 sm:items-end sm:gap-x-3 sm:pt-7 sm:pb-4">
          <div className="min-w-0">
            <h1 className={`font-serif-qc m-0 text-balance leading-[1.2] font-bold tracking-[-0.02em] sm:text-[30px] ${isHome || isIdentityDedicated ? 'text-[24px]' : 'text-[clamp(18px,5.7vw,24px)]'}`}>
              {heading}
            </h1>
            <p
              className="m-0 mt-1.5 hidden text-[14px] leading-[1.55] sm:block sm:text-[15px]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {subheading}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Prominent Global One-Click Hide IP Switch (masks all IPs on the page for safe screenshots)；首页改用身份页里的「打码」 */}
            {!isHome && !isIdentityDedicated ? (
            <button
              type="button"
              role="switch"
              aria-checked={effectiveMaskIp}
              onClick={() => handleToggleMaskIp('top_switch')}
              title={effectiveMaskIp ? '点击恢复完整 IP 显示' : '一键隐藏页面中所有 IP 地址，方便截图分享'}
              className="lift-hover inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border px-3 text-[13px] font-medium transition-colors max-[380px]:gap-1 max-[380px]:px-2 max-[380px]:text-xs sm:px-3.5"
              style={{
                background: effectiveMaskIp ? 'var(--bg-subtle)' : 'var(--bg-glass)',
                borderColor: effectiveMaskIp ? 'var(--border-strong)' : 'var(--border-default)',
                color: effectiveMaskIp ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                backdropFilter: 'blur(8px)',
              }}
            >
              <span className="whitespace-nowrap">{effectiveMaskIp ? '已隐藏 IP' : '隐藏 IP'}</span>
              <span
                aria-hidden="true"
                className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors duration-200"
                style={{
                  background: effectiveMaskIp ? 'var(--vivid-tier5)' : 'var(--border-strong)',
                }}
              >
                <span
                  className="inline-block h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform duration-200"
                  style={{
                    transform: effectiveMaskIp ? 'translateX(16px)' : 'translateX(2px)',
                  }}
                />
              </span>
            </button>
            ) : null}

            <button
              type="button"
              onClick={handleRetest}
              disabled={!mounted || isScanning}
              aria-label={mounted && isScanning ? '检测中' : '重新检测'}
              title={
                mounted && restoredFromCache
                  ? '已切换网络或代理？重新检测当前出口'
                  : undefined
              }
              className="lift-hover inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold disabled:cursor-default disabled:opacity-60 sm:px-3.5"
              style={{
                background: 'var(--bg-glass)',
                borderColor: 'var(--border-default)',
                color: 'var(--ink-primary)',
                backdropFilter: 'blur(8px)',
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${mounted && isScanning ? 'animate-spin' : ''}`}
              />
              <span className="max-sm:hidden">
                {mounted && isScanning ? '检测中…' : '重新检测'}
              </span>
            </button>
          </div>
        </section>

        {/* 历史摘要长度随检测结果变化，单独排版，避免挤压标题和操作按钮。
            L1 自动对照摘要放在主卡与广告位之后渲染，彻底杜绝首屏 CLS 跳动与挤压广告位。 */}
        {state.phase === 'complete' &&
        unifiedHistoryDiff &&
        !(isHome && unifiedHistoryDiff.source === 'auto') ? (
          <button
            type="button"
            onClick={openHistory}
            title="查看本地检测历史对比"
            data-replay-block=""
            className="lift-hover mb-2.5 flex w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-left text-[12px] leading-relaxed"
            style={{
              background: 'var(--bg-glass)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-secondary)',
            }}
          >
            <History className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
            <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">
              {unifiedHistoryDiff.summary.match(/[^，]+，?/gu)?.map((part, index) => (
                <span key={index} className="max-sm:inline-block max-sm:max-w-full">{part}</span>
              ))}
            </span>
            <span className="shrink-0 font-semibold" style={{ color: 'var(--ink-primary)' }}>
              对比 →
            </span>
          </button>
        ) : null}

        {/* ==================== Primary Result Card ==================== */}
        {isHome ? (
          <PurityHome
            state={state}
            report={report}
            mounted={mounted}
            isLookup={isLookup}
            isScanning={isScanning}
            isStageError={isStageError}
            displayIpRaw={displayIpRaw}
            displayIpText={displayIpText}
            geoSummary={geoSummary}
            maskIp={effectiveMaskIp}
            copiedIp={copiedIp}
            status={statusLine}
            onCopyIp={handleCopyIp}
            onToggleMask={() => handleToggleMaskIp('inline_eye')}
            onRetest={handleRetest}
            onBackToSelf={handleBackToSelf}
            onLookupIp={handleLookupExitIp}
            onOpenSearch={openSearch}
            taskSlot={
              mounted && report ? (
                <HomeTasks state={state} showClaude={showClaude} claudeCta={claudeCta} />
              ) : null
            }
            autoBaselineDiffSlot={
              state.phase === 'complete' && unifiedHistoryDiff?.source === 'auto' ? (
                <button
                  type="button"
                  onClick={openHistory}
                  title="查看本机自动对照变化"
                  data-nosnippet
                  data-replay-block=""
                  data-l1-auto-diff="true"
                  className="lift-hover mt-2.5 flex w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-left text-[0.75rem] leading-relaxed"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <History className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                  <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">
                    {unifiedHistoryDiff.summary}
                  </span>
                  <span className="shrink-0 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    对比 →
                  </span>
                </button>
              ) : null
            }
            searchSlot={searchArea}
            aiLinksSlot={aiLinksNav}
            exportSlot={homeExportSlot}
            detailsSlot={homeDetailsSlot}
            detailsOpen={detailsExpanded}
            onToggleDetails={toggleDetails}
            onWhy={scrollToScoreLedger}
            promoEligible={promoEligible}
            scanRoundKey={promoScanRoundKey}
            hasRetestOrExitChange={hasRetestOrExitChange}
            hasManualRetest={hasManualRetest}
            hasExitChange={hasExitChange}
          />
        ) : isIdentityDedicated && renderDedicatedBody ? (
          <div className="qc-scope">{renderDedicatedBody(dedicatedCtx)}</div>
        ) : (
        <div className="animate-rise-in" style={certStyleVars}>
          <section
            className="cert-card-surface"
            aria-label={focusPlatform ? `${heading}结果` : 'IP 纯净度检测结果'}
          >
            {/* 2px streaming progress beam */}
            <div className="absolute inset-x-0 top-0 z-[2] h-[2px] overflow-hidden">
              <div
                className="h-full w-full origin-left transition-[transform,opacity] duration-500"
                style={{
                  background:
                    'linear-gradient(90deg, transparent, var(--active-vivid) 40%, var(--active-vivid))',
                  transform: `scaleX(${Math.max(0.06, Math.min(1, state.progress / 100))})`,
                  opacity: state.phase === 'complete' || state.phase === 'error' ? 0 : 1,
                }}
              />
            </div>

            {/* ---- Identity Row + Collapsible IP Search ---- */}
            <div
              className="relative flex flex-col gap-3 border-b px-4 py-3.5 sm:px-6 sm:py-4.5 lg:flex-row lg:items-center lg:justify-between lg:gap-6"
              style={{ borderColor: 'var(--border-default)' }}
            >
              <div className="min-w-0 flex-1" data-replay-block="">
                {/* Label + live status */}
                <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                  {isLookup ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-[2px] text-[11.5px] font-semibold"
                      style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
                    >
                      <Globe className="h-3 w-3" />
                      指定 IP 查询
                    </span>
                  ) : (
                    <span
                      className="text-[12px] font-semibold"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      你的出口 IP
                    </span>
                  )}

                  {mounted ? (
                    <span
                      data-nosnippet
                      className="inline-flex min-w-0 items-center gap-1.5 text-[12px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: TONE_STYLE[statusLine.tone].dot }}
                        />
                        {isScanning ? (
                          <span
                            className="animate-radar-ring absolute -inset-[3px] rounded-full border"
                            style={{ borderColor: 'var(--active-vivid)' }}
                          />
                        ) : null}
                      </span>
                      <span className="truncate">{statusLine.text}</span>
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      data-nosnippet
                      className="inline-flex items-center gap-1.5"
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: 'var(--vivid-tier0)' }}
                      />
                      <span className="skeleton-shimmer h-3.5 w-24 rounded" />
                    </span>
                  )}

                  {isLookup ? (
                    <button
                      type="button"
                      onClick={handleBackToSelf}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-[1px] text-[12px] font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <ArrowLeft className="h-3 w-3" />
                      回到我的 IP
                    </button>
                  ) : null}
                </div>

                {/* Big IP (NEVER renders 127.0.0.1 / private IP in self mode!) */}
                <div className="mt-1 flex min-w-0 items-center gap-1" data-nosnippet>
                  {!mounted ? (
                    <div aria-hidden="true" className="flex items-center py-0.5">
                      <span className="skeleton-shimmer h-[28px] w-48 rounded-md sm:h-[36px] sm:w-64" />
                    </div>
                  ) : displayIpRaw ? (
                    <p
                      className="font-mono-qc m-0 min-w-0 text-[clamp(18px,5.2vw,22px)] leading-[1.2] font-semibold tracking-[-0.02em] [overflow-wrap:anywhere] sm:text-[26px]"
                      style={{ color: 'var(--ink-primary)' }}
                      title={displayIpText}
                    >
                      {displayIpText}
                    </p>
                  ) : isStageError ? (
                    <p
                      className="m-0 text-[18px] leading-[1.3] font-semibold sm:text-[20px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      暂未能识别公网出口
                    </p>
                  ) : (
                    <div className="flex items-center gap-2.5 py-0.5">
                      <span
                        className="animate-breathe h-2 w-2 shrink-0 rounded-full"
                        style={{ background: 'var(--vivid-tier0)' }}
                      />
                      <span
                        className="text-[17px] leading-[1.3] font-semibold sm:text-[19px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        正在识别你的公网出口 IP…
                      </span>
                    </div>
                  )}

                  {mounted && displayIpRaw ? (
                    <div className="ml-1 inline-flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={handleCopyIp}
                        title={effectiveMaskIp ? '复制完整 IP' : '复制 IP 地址'}
                        aria-label={effectiveMaskIp ? '复制完整 IP' : '复制 IP 地址'}
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-subtle)]"
                        style={
                          copiedIp
                            ? { color: 'var(--tone-ok)', background: 'var(--tone-ok-bg)' }
                            : { color: 'var(--ink-muted)' }
                        }
                      >
                        {copiedIp ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleMaskIp('inline_eye')}
                        title={effectiveMaskIp ? '恢复显示完整 IP' : '在当前屏幕隐藏 IP 中间段（分享导出默认脱敏）'}
                        aria-label={effectiveMaskIp ? '恢复显示完整 IP' : '隐藏 IP 中间段'}
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          color: effectiveMaskIp ? 'var(--active-tone)' : 'var(--ink-muted)',
                          background: effectiveMaskIp ? 'var(--active-tone-bg)' : 'transparent',
                        }}
                      >
                        {effectiveMaskIp ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* Geo · ASN */}
                <div
                  data-nosnippet
                  className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13.5px] sm:text-[14px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {mounted && report ? (
                    <>
                      <span className="break-words">
                        {countryCodeToFlag(report.geo.primary.countryCode)} {geoSummary}
                      </span>
                      {report.asn.asn || report.asn.org ? (
                        <span
                          className="font-mono-qc min-w-0 truncate text-[13px] sm:text-[13.5px]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {[report.asn.asn ? `AS${report.asn.asn}` : null, report.asn.org]
                            .filter(Boolean)
                            .join(' ')}
                        </span>
                      ) : null}
                    </>
                  ) : mounted && isStageError ? (
                    <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      {showSearchBar
                        ? '请检查网络连接，或直接在右侧输入任意公网 IP 查询'
                        : '请检查本机网络连接后重试（AI 检测需使用本机出口）'}
                    </span>
                  ) : (
                    <div aria-hidden="true" className="skeleton-shimmer mt-1 h-4 w-48 rounded" />
                  )}
                </div>

                {isLookup ? (
                  <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {focusPlatform
                      ? '仅评估目标 IP 的基础网络与信誉属性，不含本机环境与 AI 平台实测'
                      : '仅评估目标 IP 的基础网络与信誉属性，不含本机环境与多站分流实测'}
                  </p>
                ) : null}

                {/* Self-scan Dual-Stack Opposite-Family Comparison Strip */}
                {(() => {
                  const secondaryStack = !isLookup
                    ? ((state as ExtendedFullScanState).secondaryStack ?? null)
                    : null;
                  if (!mounted || !report || !secondaryStack || secondaryStack.ip === displayIpRaw) {
                    return null;
                  }
                  const secRep = secondaryStack.report;
                  const secScoreLabel = secondaryStack.loading
                    ? '离线评估中…'
                    : secRep
                      ? secRep.score.value !== null
                        ? `${secRep.score.value} 分 · ${secRep.score.label}`
                        : secRep.score.label
                      : '暂无离线评分';
                  const secTone =
                    secRep?.score.value !== null && secRep?.score.value !== undefined
                      ? secRep.score.value >= 80
                        ? { bg: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }
                        : secRep.score.value >= 50
                          ? { bg: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                          : { bg: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }
                      : { bg: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' };

                  return (
                    <div
                      data-nosnippet
                      className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-[12px]"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <span
                        className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                        style={{
                          background: 'var(--bg-paper)',
                          color: 'var(--ink-secondary)',
                          border: '1px solid var(--border-default)',
                        }}
                      >
                        本次探测到的另一协议栈出口 · IPv{secondaryStack.version}
                        {secondaryStack.scope === 'domestic_only' ? '（国内双栈参考）' : ''}
                      </span>
                      <span
                        className="font-mono-qc font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {formatDisplayIp(secondaryStack.ip, effectiveMaskIp)}
                      </span>
                      <span
                        className="rounded-full px-2 py-[1px] text-[11px] font-semibold"
                        style={{ background: secTone.bg, color: secTone.color }}
                      >
                        {secRep ? `${secRep.ipTypeLabel} · ` : ''}
                        {secScoreLabel}
                      </span>
                      {showSearchBar ? (
                        <button
                          type="button"
                          onClick={() => handleLookupSecondaryIp(secondaryStack.ip)}
                          className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <span>查该 IP</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : effectiveMaskIp ? (
                        <button
                          type="button"
                          onClick={() => {
                            requestInPageLookup(secondaryStack.ip);
                            router.push('/');
                          }}
                          className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <span>查该 IP</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : (
                        <Link
                          href={`/?ip=${encodeURIComponent(secondaryStack.ip)}`}
                          className="ml-auto inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <span>查该 IP</span>
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      )}
                    </div>
                  );
                })()}

                {/* Lookup Offline-Fallback Non-Fatal Retry Notice */}
                {mounted && isLookup && report && state.phase === 'complete' && state.error ? (
                  <div
                    data-nosnippet
                    role="status"
                    className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]"
                    style={{
                      borderColor: 'color-mix(in srgb, var(--tone-warn) 34%, var(--border-default))',
                      background: 'var(--tone-warn-bg)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <span>{state.error}</span>
                    <button
                      type="button"
                      onClick={handleRetest}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors hover:opacity-90"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>重试在线核验</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Search Trigger / Expanded Inline Search (Homepage) OR Local-Only Notice (AI pages) */}
              {!showSearchBar && focusPlatform ? (
                <div className="flex flex-wrap items-center gap-2 shrink-0 lg:justify-end">
                  <span
                    className="inline-flex items-center rounded-full px-2.5 py-1 text-[11.5px] font-semibold"
                    style={{
                      background: 'var(--tone-neutral-bg)',
                      color: 'var(--tone-neutral)',
                    }}
                  >
                    仅支持本机出口实测
                  </span>
                  <Link
                    href="/"
                    className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <span>去首页查指定 IP →</span>
                  </Link>
                </div>
              ) : null}
              {searchArea}
            </div>

            {/* ---- Body: Either Dedicated Platform First Screen OR Universal Purity Workbench ---- */}
            {renderDedicatedBody ? (
              <div className="p-4 sm:p-6">
                {renderDedicatedBody(dedicatedCtx)}
                {!dedicatedRendersExport ? (
                  <div className="mt-4">
                    {mounted ? (
                      <ExportActions
                        scanState={state}
                        isLookupMode={isLookup}
                        disabled={!hasRealIpReport || isScanning}
                        focusPlatform={focusPlatform}
                        onOpenCliModal={!isLookup ? openCliModal : undefined}
                      />
                    ) : (
                      <div
                        data-seo-protect="ipqc-export-actions"
                        className="mt-auto flex flex-wrap items-center gap-2 border-t pt-3.5"
                        style={{ borderColor: 'var(--border-default)' }}
                      >
                        <button
                          type="button"
                          disabled
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] border px-4 text-[13px] font-semibold whitespace-nowrap opacity-45"
                          style={{
                            borderColor: 'var(--bg-inverse)',
                            background: 'var(--bg-inverse)',
                            color: 'var(--ink-inverse)',
                          }}
                        >
                          <Share2 className="h-3.5 w-3.5" />
                          <span>分享结果</span>
                        </button>
                        <button
                          type="button"
                          disabled
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap opacity-45"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <ClipboardCopy className="h-3.5 w-3.5" />
                          <span>复制 Markdown 卡</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>
        )}

        {/* Revisit-only Bookmark Banner (NEVER shown on first visit) */}
        <BookmarkBanner visible={shouldShowBookmarkBanner} />

        {/* Optional Secondary Platform Panel */}
        {renderPlatformPanel ? (
          <div className="mt-5">{renderPlatformPanel(state, effectiveMaskIp)}</div>
        ) : null}

        {/* Full Details Section */}
        {isHome ? null : collapseDetailsByDefault ? (
          <div className="mt-6">
            <button
              type="button"
              onClick={() => {
                const next = !detailsExpanded;
                setDetailsExpanded(next);
                trackEvent('details_interact', {
                  page: analyticsPage,
                  action: next ? 'expand_details' : 'collapse_details',
                });
              }}
              aria-expanded={detailsExpanded}
              className="panel-surface lift-hover flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
            >
              <div>
                <span className="text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {isIdentityDedicated ? 'IP 纯净度账单与全维网络明细' : '完整 IP 扣分账单与全维网络明细'}
                </span>
                <span
                  className="ml-2 hidden text-[12px] sm:inline"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {isLookup
                    ? '查看逐项扣分来源、多库归属地与同网段邻居'
                    : '查看逐项扣分来源、多库归属地、WebRTC / DNS / 多站分流与本机设置'}
                </span>
              </div>
              <span
                className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <span>{detailsExpanded ? '收起' : '展开'}</span>
                <ChevronDown
                  className="h-4 w-4 transition-transform duration-220"
                  style={{ transform: detailsExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}
                />
              </span>
            </button>

            {detailsExpanded ? (
              <div className="mt-3">
                <DetailsSection
                  scanState={state}
                  maskIp={effectiveMaskIp}
                  feedbackPlatform={feedbackPlatform}
                  onBackToSelf={isLookup ? handleBackToSelf : undefined}
                />
              </div>
            ) : null}
          </div>
        ) : (
          <DetailsSection
            scanState={state}
            maskIp={effectiveMaskIp}
            feedbackPlatform={feedbackPlatform}
            onBackToSelf={isLookup ? handleBackToSelf : undefined}
          />
        )}
      </div>

      {/* ==================== Inline Modal: Web vs CLI Dual-Channel Linkage ==================== */}
      <AnimatePresence>
        {cliModalOpen && !isLookup ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-80 flex items-center justify-center p-4"
            style={{
              background: 'rgba(8, 9, 11, 0.5)',
              backdropFilter: 'blur(6px)',
            }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="cli-modal-title"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCliModalOpen(false);
            }}
          >
            <motion.div
              ref={cliDialogRef}
              tabIndex={-1}
              initial={{ opacity: 0, y: 14, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="w-full max-w-[640px] overflow-hidden outline-none"
              style={{
                background: 'var(--bg-paper)',
                border: '1px solid var(--border-default)',
                borderRadius: 'var(--r-cert)',
                boxShadow: 'var(--shadow-float)',
              }}
            >
              <div
                className="flex items-center justify-between px-4.5 py-3.5"
                style={{
                  borderBottom: '1px solid var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="flex items-center gap-3">
                  <h3 id="cli-modal-title" className="font-serif-qc m-0 text-[15px] font-semibold">
                    网页和终端是否用了同一个出口
                  </h3>
                  <Link
                    href="/cli"
                    onClick={() => setCliModalOpen(false)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-semibold hover:underline"
                    style={{ color: 'var(--active-tone)' }}
                  >
                    <span>打开完整页面</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
                <button
                  ref={cliCloseBtnRef}
                  type="button"
                  onClick={() => setCliModalOpen(false)}
                  aria-label="关闭终端对比窗口"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--bg-subtle)]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4.5" data-replay-block="">
                <CliLinkageWidget
                  platform={focusPlatform}
                  browserIp={displayIpRaw}
                  browserGeo={geoSummary}
                  browserScore={report?.score.value ?? null}
                  browserGradeLabel={report?.score.label ?? null}
                  maskIp={effectiveMaskIp}
                  variant="modal"
                  autoStart
                  onLinkageResult={
                    focusPlatform
                      ? (feedback) => {
                          updateCliLinkage(focusPlatform, feedback);
                        }
                      : undefined
                  }
                />
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
