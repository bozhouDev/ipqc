'use client';

/**
 * AI 专页（目前只有 /claude）的四区块精简仪器布局：
 * 顶栏状态条 → ① 环境身份主卡（回归首页黄金比例）→ ② 出口线路对照（含终端与多端入口）
 * → ③ 服务可用性（2×2 细分割线域名实测 + 顶栏官方状态 + 节点抽屉）
 * → ④ 统一诊断与排查工作台（轻量下划线 4 标签：环境体检 / 多端核对 / 报错排查 / 出口值守 + 底部进阶与导出）。
 *
 * 只负责排版和展示；评估、实测、导出、终端联动等都由 AiPlatformDedicatedBody 算好后
 * 以数据或 slot 传进来，ChatGPT / Gemini 仍走旧布局，不受影响。
 */
import {
  AlertTriangle,
  Check,
  Copy,
  Globe,
  Radio,
  Smartphone,
  Sparkles,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type { DerivedClaudeStatusView } from '@/components/inspector/ClaudeStatusCard';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText } from '@/components/purity/motion';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { countryCodeToFlag, formatDisplayIp } from '@/components/ui/theme-tokens';
import {
  buildClaudeCheckupModel,
  buildEvidenceCards,
  EMPTY_MANUAL_CHECKS,
  ERROR_PRESETS,
  loadManualChecks,
  saveManualChecks,
  type ErrorPresetChip,
  type ManualCheckId,
  type ManualCheckState,
  type ThreePathSummary,
} from '@/lib/ai-page/checkup-model';
import { jumpTo } from '@/lib/ai-page/jump';
import {
  buildTriage,
  STABILITY_GUIDE_PATH,
  type TriageResult,
  type TriageSymptomId,
} from '@/lib/ai-page/triage';
import {
  buildAiPageView,
  type AiExitDrift,
  type AiExitRow,
} from '@/lib/ai-page/view-model';
import { trackEvent } from '@/lib/analytics/client';
import { AI_RISK_DISCLAIMER } from '@/lib/scoring/ai-risk-rules';
import type {
  AiEnvironmentAssessment,
  CliLinkageFeedback,
  CliSession,
  FullScanState,
  IpReport,
  PlatformId,
  PlatformVerdict,
} from '@/types/ipqc';
import { AiIdentityCard, type AiIdentityPhase } from './AiIdentityCard';
import { ClaudeAvailabilityPanel } from './ClaudeAvailabilityPanel';
import { useExperiment } from '@/lib/analytics/use-entry-trial';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { ClaudeTasks } from './ClaudeTasks';
import { ClaudeToolWorkbench, type WorkbenchTabId } from './ClaudeToolWorkbench';
import { CodexTasks } from './CodexTasks';
import { CodexToolWorkbench } from './CodexToolWorkbench';
import type { CodexSymptomId } from '@/lib/codex/error-matcher';

export type TerminalEntrySource = 'exit_column' | 'triage_cli' | 'recheck' | 'quick_task';

/** 体检总项数（9 维） */
const CHECK_TOTAL = 9;

export interface AiPageHomeProps {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  /** 专页变体：codex 走 4 列出口 + 3 域名 OpenAI 可用性 + CodexToolWorkbench */
  variant?: 'default' | 'codex';
  /** 严禁挂载推广位（/codex 隔离，不触发 ipsteady_promo 实验） */
  disablePromo?: boolean;
  /** 7 日出口稳定性与浏览器硬件指纹卡（/codex 收进 Tab 1 折叠抽屉） */
  stabilitySlot?: ReactNode;
  state: FullScanState;
  mounted: boolean;
  isScanning: boolean;
  isErrorNoReport: boolean;
  /** AI 环境评估（检测完成后才有） */
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  /** 平台出口对应的 IP 报告 */
  report: IpReport | null;
  maskIp: boolean;
  statusLine?: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
  /** 极轻「历史对比」入口（收进状态行尾，不占独立高度） */
  historyCompareSlot?: ReactNode;
  onToggleMask: () => void;
  onRetest: () => void;
  /** 官方服务状态卡（保留兼容；/claude 默认已并入可用性面板） */
  statusSlot?: ReactNode;
  /** 环境体检 9 项 + 本机信号 */
  envSlot: ReactNode;
  /** 分享 / 复制 Markdown / 网页 vs 终端 */
  exportSlot: ReactNode;
  /** 进阶工具：域名排障矩阵、网页 vs 终端、7 日出口记录 */
  advancedSlot: ReactNode;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  /** 归属地行尾「与上次对比」轻提示（仅 /claude 传入） */
  drift?: AiExitDrift | 'pending' | null;
  onDriftClick?: () => void;
  /** 最近一次终端联动回传结果 */
  cliLinkage?: CliLinkageFeedback | null;
  /** 终端回传后同步给上层编排器重算评分与出口线路 */
  onCliLinkageUpdate?: (feedback: CliLinkageFeedback) => void;
  /** 点击终端/路径入口时仅记录分析埋点（/claude 直接切到 Tab 2，不再弹旧弹窗） */
  onTrackTerminalClick?: (source: TerminalEntrySource) => void;
  /** 用户主动点击终端入口（兼容非 /claude 或旧调用方） */
  onOpenTerminal?: (source: TerminalEntrySource) => void;
  /** 提升后的 Claude 官方服务状态视图（与可用性面板共享同一份数据） */
  statusView?: DerivedClaudeStatusView | null;
  statusLoading?: boolean;
  /** 手动刷新 Claude 官方状态（供前置可用性面板的刷新按钮联动） */
  onRefreshStatus?: () => void;
  /** 展开分诊症状时触发埋点回调 */
  onTriageOpen?: (
    symptom: TriageSymptomId,
    source: 'chip' | 'hash',
    result: TriageResult,
  ) => void;
  /** 推广位严格准入（仅实时自检全部正常结束后为 true） */
  promoEligible?: boolean;
  /** 本轮检测结果是否来自 10 分钟会话缓存恢复（仅用于 promo_view 监控口径拆分） */
  restoredFromCache?: boolean;
  /** 当前检测轮次本地去重键（绝不上传） */
  scanRoundKey?: string;
}

export function AiPageHome(props: AiPageHomeProps) {
  const {
    platform,
    platformName,
    state,
    mounted,
    isScanning,
    isErrorNoReport,
    assessment,
    verdict,
    report,
    maskIp,
  } = props;
  const isCodex = props.variant === 'codex' || platformName === 'Codex';
  const hasToolWorkbench = platform === 'claude' || isCodex;
  const ui = useOptionalUi();
  const claudeTrial = useExperiment(
    'claude_desktop',
    platform === 'claude' && !isCodex && state.mode === 'self',
  );
  const explainTerminal =
    claudeTrial.isVariant && claudeTrial.params.explainTerminal !== false;
  const terminalCtaText =
    typeof claudeTrial.params.cta === 'string' && claudeTrial.params.cta.trim()
      ? claudeTrial.params.cta
      : undefined;
  const terminalNoteText =
    typeof claudeTrial.params.note === 'string' && claudeTrial.params.note.trim()
      ? claudeTrial.params.note
      : undefined;

  // 统一工作台状态（/claude 与 /codex 挂载后使用；SSR 保持空初始值避免水合不一致）
  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('check');
  const [manualChecks, setManualChecks] = useState<ManualCheckState>(() => ({
    ...EMPTY_MANUAL_CHECKS,
  }));
  const [errorText, setErrorText] = useState('');
  const [selectedCodexSymptom, setSelectedCodexSymptom] = useState<CodexSymptomId>('oauth_1455');
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');

  // 三端联动会话（终端只读核对 + 手机扫码同步共用同一 2 分钟会话令牌）
  const [cliSession, setCliSession] = useState<CliSession | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const lastReportedCliKeyRef = useRef<string | null>(null);
  const manualChecksRef = useRef<ManualCheckState>(manualChecks);
  manualChecksRef.current = manualChecks;

  useEffect(() => {
    if (!mounted || !hasToolWorkbench) return;
    if (platform === 'claude' && !isCodex) {
      setManualChecks(loadManualChecks());
    }
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
    }
  }, [mounted, hasToolWorkbench, platform, isCodex]);

  const handleTabChange = useCallback(
    (nextTab: WorkbenchTabId, source: 'click' | 'jump' | 'hash' = 'click') => {
      setActiveTab(nextTab);
      if (platform === 'claude' && !isCodex) {
        trackEvent('workbench_tab_switch', {
          page: 'claude',
          lang: 'zh',
          tab: nextTab,
          source,
        });
      }
    },
    [platform, isCodex],
  );

  const handleToggleManual = useCallback(
    (id: ManualCheckId) => {
      const prev = manualChecksRef.current;
      const checked = !prev[id];
      const next: ManualCheckState = { ...prev, [id]: checked };
      manualChecksRef.current = next;
      saveManualChecks(next);
      setManualChecks(next);
      if (platform === 'claude') {
        const doneCount = Object.values(next).filter(Boolean).length;
        trackEvent('manual_check_toggle', {
          page: 'claude',
          lang: 'zh',
          item_id: id,
          checked,
          done_count: doneCount,
        });
      }
    },
    [platform],
  );

  // 合并上层与本地工作台会话拿到的终端联动结果
  const effectiveCliLinkage: CliLinkageFeedback | null = useMemo(() => {
    if (cliSession?.cliIp) {
      return {
        status: cliSession.isSameEgress === false ? 'mismatch' : 'matched',
        browserIp: cliSession.browserIp,
        cliIp: cliSession.cliIp,
        egressRelation: cliSession.egressRelation,
        checkedAt: cliSession.cliHitAt ? Date.parse(cliSession.cliHitAt) || Date.now() : Date.now(),
        deep: cliSession.cliDeep ?? null,
      };
    }
    return props.cliLinkage ?? null;
  }, [cliSession, props.cliLinkage]);

  // 视图模型只在客户端挂载后计算，服务端输出骨架，避免水合不一致
  const view = useMemo(
    () =>
      buildAiPageView({
        platformName,
        assessment: mounted ? assessment : null,
        verdict: mounted ? verdict : null,
        report: mounted ? report : null,
        siteReport: mounted ? (state.ipReport ?? null) : null,
        egress: mounted ? (state.egress?.data ?? null) : null,
        webrtc: mounted ? (state.webrtc?.data ?? null) : null,
        maskIp,
        completedAt: state.completedAt ?? state.startedAt ?? null,
        includeTerminal: hasToolWorkbench,
        cliLinkage: mounted ? effectiveCliLinkage : null,
      }),
    [
      hasToolWorkbench,
      platformName,
      mounted,
      assessment,
      verdict,
      report,
      state.ipReport,
      state.egress,
      state.webrtc,
      maskIp,
      state.completedAt,
      state.startedAt,
      effectiveCliLinkage,
    ],
  );

  const phase: AiIdentityPhase =
    !mounted || (!report && !isErrorNoReport) ? 'loading' : report ? 'ready' : 'error';
  const runKey = mounted && report ? `${platform}|${state.startedAt ?? 'run'}|${report.ip}` : null;

  // 主地址（平台出口）与归属地一行（去掉冗长的括号子城名，避免挤占漂移轻提示）
  const displayIp = mounted && report ? formatDisplayIp(report.ip, maskIp) : null;
  const locLine = useMemo(() => {
    if (!mounted || !report) return null;
    const g = report.geo.primary;
    const rawCity = g.city || g.region;
    const cleanCity = rawCity
      ? rawCity.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
    const place = [g.countryName, cleanCity].filter(Boolean).join(' · ');
    const asn = [report.asn.asn ? `AS${report.asn.asn}` : null, report.asn.org]
      .filter(Boolean)
      .join(' ');
    return [`${countryCodeToFlag(g.countryCode)} ${place}`.trim(), asn]
      .filter(Boolean)
      .join(' · ');
  }, [mounted, report]);

  const checked = useMemo(() => {
    if (!mounted || !assessment) return null;
    return {
      done: assessment.checks.filter((c) => c.status !== 'unknown').length,
      total: CHECK_TOTAL,
    };
  }, [mounted, assessment]);

  // 深层四连证 + 21 项覆盖度模型（仅 /claude 挂载后，已收敛至下方统一诊断区）
  const evidenceCards = useMemo(() => {
    if (!mounted || platform !== 'claude') return undefined;
    return buildEvidenceCards({
      report,
      browserSignals: state.browserSignals,
      isScanning,
      maskIp,
    });
  }, [mounted, platform, report, state.browserSignals, isScanning, maskIp]);

  const checkupModel = useMemo(() => {
    if (!mounted || platform !== 'claude') return null;
    return buildClaudeCheckupModel({
      report,
      siteIp: state.ipReport?.ip ?? null,
      assessment,
      verdict,
      egress: state.egress?.data ?? null,
      environment: state.environment?.data ?? null,
      browserSignals: state.browserSignals,
      drift: props.drift,
      statusView: props.statusView,
      statusLoading: Boolean(props.statusLoading),
      cliLinkage: effectiveCliLinkage,
      cliDeep: cliSession?.cliDeep ?? effectiveCliLinkage?.deep ?? null,
      mobileSync: cliSession?.mobileSync ?? null,
      manualChecks,
      maskIp,
      isScanning,
    });
  }, [
    mounted,
    platform,
    report,
    state.ipReport?.ip,
    assessment,
    verdict,
    state.egress,
    state.environment,
    state.browserSignals,
    props.drift,
    props.statusView,
    props.statusLoading,
    effectiveCliLinkage,
    cliSession?.cliDeep,
    cliSession?.mobileSync,
    manualChecks,
    maskIp,
    isScanning,
  ]);

  const coverageMeta = useMemo(() => {
    if (!checkupModel) return null;
    return {
      done: checkupModel.coverageDone,
      total: checkupModel.coverageTotal,
      autoDone: checkupModel.autoMeasuredCount,
      interactiveDone: checkupModel.interactiveDoneCount,
      manualDone: checkupModel.manualDoneCount,
    };
  }, [checkupModel]);

  // 创建三端联动会话（惰性触发：进入 Tab 2 或点击路径按钮时自动申请）
  const createSession = useCallback(async () => {
    setCliLoading(true);
    setCliError(null);
    try {
      const browserIp = verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? undefined;
      const browserCountry =
        report?.geo.primary.countryName ?? report?.geo.primary.countryCode ?? undefined;
      const res = await fetch('/api/cli-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ browserIp, browserCountry }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as CliSession;
      setCliSession(data);
      const expMs = Date.parse(data.expiresAt);
      setSecondsLeft(
        Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - Date.now()) / 1000)) : 120,
      );
    } catch {
      setCliError('暂时无法生成三端核对令牌，请稍后重试。');
    } finally {
      setCliLoading(false);
    }
  }, [report?.geo.primary.countryCode, report?.geo.primary.countryName, report?.ip, verdict?.seenIp, verdict?.targetIp]);

  // 切到 Tab 2 时自动申请令牌
  useEffect(() => {
    if (!mounted || !hasToolWorkbench) return;
    if (activeTab === 'paths' && !cliSession && !cliLoading && !cliError) {
      void createSession();
    }
  }, [mounted, hasToolWorkbench, activeTab, cliSession, cliLoading, cliError, createSession]);

  // 重新检测更换出口 IP 时自动作废旧会话，避免新出口复用旧基准令牌
  const lastBoundExitRef = useRef<string | null>(null);
  useEffect(() => {
    const currentExit = verdict?.seenIp ?? verdict?.targetIp ?? report?.ip ?? null;
    if (!currentExit) return;
    if (lastBoundExitRef.current && lastBoundExitRef.current !== currentExit) {
      setCliSession(null);
      setSecondsLeft(0);
      lastReportedCliKeyRef.current = null;
    }
    lastBoundExitRef.current = currentExit;
  }, [report?.ip, verdict?.seenIp, verdict?.targetIp]);

  // 令牌倒计时（只依赖 token 与 expiresAt，到期立即停表，避免后台空转）
  const sessionToken = cliSession?.token ?? null;
  const sessionExpiresAt = cliSession?.expiresAt ?? null;
  const sessionAllDone = isCodex
    ? Boolean(cliSession?.cliIp)
    : Boolean(cliSession?.cliDeep && cliSession?.mobileSync);
  const isSessionActive = secondsLeft > 0;

  useEffect(() => {
    if (!sessionToken || !sessionExpiresAt) return;
    const expMs = Date.parse(sessionExpiresAt);
    if (!Number.isFinite(expMs)) return;
    let timer: number | null = null;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((expMs - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem <= 0 && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    tick();
    if (Date.now() < expMs) {
      timer = window.setInterval(tick, 1000);
    }
    return () => {
      if (timer !== null) window.clearInterval(timer);
    };
  }, [sessionToken, sessionExpiresAt]);

  // 会话轮询（单在途锁 + 序号校验，防止并发响应倒退覆盖；后台标签页自动跳过）
  const onCliLinkageUpdateRef = useRef(props.onCliLinkageUpdate);
  onCliLinkageUpdateRef.current = props.onCliLinkageUpdate;
  const pollInFlightRef = useRef(false);
  const pollSeqRef = useRef(0);

  useEffect(() => {
    if (!mounted || !hasToolWorkbench || !sessionToken) return;
    if (!isSessionActive || sessionAllDone) return;

    let stopped = false;
    const poll = async () => {
      if (stopped || pollInFlightRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      pollInFlightRef.current = true;
      const seq = ++pollSeqRef.current;
      try {
        const res = await fetch(
          `/api/cli-session?t=${encodeURIComponent(sessionToken)}`,
          { cache: 'no-store' },
        );
        if (stopped || seq !== pollSeqRef.current) return;
        if (res.status === 404 || res.status === 410) {
          setSecondsLeft(0);
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as CliSession;
        if (stopped || seq !== pollSeqRef.current) return;
        setCliSession((prev) => {
          if (!prev || prev.token !== data.token) return data;
          return {
            ...prev,
            ...data,
            cliDeep: data.cliDeep ?? prev.cliDeep ?? null,
            mobileSync: data.mobileSync ?? prev.mobileSync ?? null,
          };
        });
        if (data.cliIp) {
          const sig = `${data.token}|${data.cliIp}|${data.cliDeep?.reportedAt ?? ''}`;
          if (lastReportedCliKeyRef.current !== sig) {
            lastReportedCliKeyRef.current = sig;
            trackEvent('cli_linkage_result', {
              page: isCodex ? 'codex' : 'claude',
              source: 'workbench',
              kind: data.cliDeep ? 'deep' : 'simple',
              ...(typeof data.isSameEgress === 'boolean' ? { same_egress: data.isSameEgress } : {}),
            });
            onCliLinkageUpdateRef.current?.({
              status: data.isSameEgress === false ? 'mismatch' : 'matched',
              browserIp: data.browserIp,
              cliIp: data.cliIp,
              egressRelation: data.egressRelation,
              checkedAt: Date.now(),
              deep: data.cliDeep ?? null,
            });
          }
        }
      } catch {
        // 忽略单次轮询网络抖动
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 1800);
    const onVis = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stopped = true;
      pollInFlightRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [mounted, hasToolWorkbench, isCodex, sessionToken, sessionAllDone, isSessionActive]);

  // 复制平台出口地址
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const handleCopy = useCallback(async () => {
    if (!report?.ip) return;
    try {
      await navigator.clipboard.writeText(report.ip);
      setCopied(true);
      ui?.showToast(maskIp ? '已复制完整 IP' : '已复制 IP');
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
      ui?.showToast('复制失败，请检查浏览器权限或使用 HTTPS', 'warn');
    }
  }, [report?.ip, ui, maskIp]);
  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  // "为什么是 N 分" / "查看扣分"：切到 Tab 1 并滚到扣分表
  const whyId = `qc-why-${platform}`;
  const handleWhy = useCallback(() => {
    if (hasToolWorkbench) {
      handleTabChange('check', 'jump');
    }
    jumpTo(whyId, { waitMs: 60, block: 'start', flash: false });
  }, [handleTabChange, hasToolWorkbench, whyId]);

  const handleGotoPath = useCallback(
    (target: 'term' | 'phone', source: TerminalEntrySource = 'exit_column') => {
      if (target === 'term') {
        props.onTrackTerminalClick?.(source);
      }
      handleTabChange('paths', 'jump');
      jumpTo(target === 'phone' ? 'qc-phone-box' : 'qc-term-box', {
        waitMs: 120,
        block: 'center',
      });
    },
    [handleTabChange, props.onTrackTerminalClick],
  );

  const handleCodexQuickSymptom = useCallback(
    (symptomId: CodexSymptomId) => {
      setSelectedCodexSymptom(symptomId);
      handleTabChange('err', 'jump');
      jumpTo('qc-workbench', { waitMs: 80, block: 'start', flash: false });
    },
    [handleTabChange],
  );

  const handleCodexErrorTab = useCallback(() => {
    handleTabChange('err', 'jump');
    jumpTo('qc-workbench', { waitMs: 80, block: 'start', flash: false });
  }, [handleTabChange]);

  const handleCoverageClick = useCallback(() => {
    handleTabChange('check', 'jump');
    jumpTo('qc-workbench', { waitMs: 80, block: 'start', flash: false });
  }, [handleTabChange]);

  const handlePresetErrorClick = useCallback(
    (preset: ErrorPresetChip) => {
      handleTabChange('err', 'jump');
      setErrorText(preset.sampleText);
      trackEvent('claude_preset_select', { preset: preset.id });
      if (preset.triageSymptom && props.onTriageOpen) {
        const result = buildTriage({
          symptom: preset.triageSymptom,
          phase,
          isScanning,
          view,
          assessment,
          verdict,
          statusView: props.statusView ?? null,
          statusLoading: Boolean(props.statusLoading),
          maskIp,
        });
        props.onTriageOpen(preset.triageSymptom, 'chip', result);
      }
      jumpTo('qc-workbench', { waitMs: 80, block: 'start', flash: false });
    },
    [
      assessment,
      handleTabChange,
      isScanning,
      maskIp,
      phase,
      props.onTriageOpen,
      props.statusLoading,
      props.statusView,
      verdict,
      view,
    ],
  );

  // #terminal 与 #triage-* 锚点深链（不靠 ?参数，避免触发 noindex）
  const hashHandledRef = useRef<string | null>(null);
  const hashDepsRef = useRef({
    phase,
    isScanning,
    view,
    assessment,
    verdict,
    statusView: props.statusView ?? null,
    statusLoading: Boolean(props.statusLoading),
    maskIp,
    onTriageOpen: props.onTriageOpen,
    onTabChange: handleTabChange,
  });
  hashDepsRef.current = {
    phase,
    isScanning,
    view,
    assessment,
    verdict,
    statusView: props.statusView ?? null,
    statusLoading: Boolean(props.statusLoading),
    maskIp,
    onTriageOpen: props.onTriageOpen,
    onTabChange: handleTabChange,
  };

  useEffect(() => {
    if (!mounted || platform !== 'claude' || typeof window === 'undefined') return;

    const applyHash = (fromChange: boolean) => {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;

      if (hash === 'triage-403' || hash === 'triage-captcha' || hash === 'triage-cli') {
        if (!fromChange && hashHandledRef.current === hash) return;
        hashHandledRef.current = hash;
        const symptom = hash.slice('triage-'.length) as TriageSymptomId;
        const preset = ERROR_PRESETS.find((p) => p.triageSymptom === symptom);
        if (preset) {
          setErrorText(preset.sampleText);
        }
        const deps = hashDepsRef.current;
        deps.onTabChange('err', 'hash');
        const result = buildTriage({
          symptom,
          phase: deps.phase,
          isScanning: deps.isScanning,
          view: deps.view,
          assessment: deps.assessment,
          verdict: deps.verdict,
          statusView: deps.statusView,
          statusLoading: deps.statusLoading,
          maskIp: deps.maskIp,
        });
        deps.onTriageOpen?.(symptom, 'hash', result);
        jumpTo('qc-workbench', { waitMs: 260, block: 'start', flash: false });
        return;
      }

      if (hash === 'terminal') {
        if (!fromChange && hashHandledRef.current === hash) return;
        hashHandledRef.current = hash;
        hashDepsRef.current.onTabChange('paths', 'hash');
        jumpTo('qc-term-box', { waitMs: 260, block: 'center' });
      }
    };

    applyHash(false);
    const onHashChange = () => applyHash(true);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [mounted, platform]);

  const status = props.statusLine;
  const deductions = view.deductions.filter((d) => d.delta !== null);
  const actionableDeductionCount = deductions.filter((d) => d.tone !== 'neutral').length;

  // 扣分表内容块（在 /claude 挂载后收进统一诊断工作台 Tab 1，保留原 ID 与隐私回放遮罩属性）
  const deductionsBlock = (
    <div id={whyId} className="qc-jump" style={{ scrollMarginTop: 80 }}>
      <div className="qc-panel-h" style={{ marginBottom: 4 }} data-replay-block="">
        <h2>
          {view.score !== null
            ? `${view.score} 分扣在哪${
                deductions.length > 0
                  ? `（${deductions.length} 项${
                      actionableDeductionCount > 0 ? `，${actionableDeductionCount} 项值得处理` : ''
                    }）`
                  : ''
              }`
            : '分数扣在哪'}
        </h2>
        <span>{view.score !== null ? '每一项都能展开' : isScanning ? '等全部探测完成后汇总' : ''}</span>
      </div>
      {view.score === null ? (
        <div aria-hidden="true">
          <span className="qc-sk" style={{ width: '70%', margin: '10px 0' }} />
          <span className="qc-sk" style={{ width: '85%', margin: '10px 0' }} />
          <span className="qc-sk" style={{ width: '55%', margin: '10px 0 4px' }} />
        </div>
      ) : (
        <div data-nosnippet data-replay-block="">
          {view.deductions.length === 0 ? (
            <p className="qc-sum qc-ok" style={{ margin: '8px 0 4px' }}>
              已测网络与环境信号里没有扣分项。
            </p>
          ) : (
            view.deductions.map((d, i) => (
              <details
                key={d.id}
                id={`qc-ded-${d.id}`}
                className={`qc-ded qc-jump is-${d.tone}`}
                open={i === 0 && d.tone !== 'neutral'}
              >
                <summary>
                  <span className="qc-ded-d">{d.delta !== null ? d.delta : '—'}</span>
                  <span className="qc-ded-tt">
                    {d.title}
                    <span className={`qc-tag is-${d.tone}`}>{d.tag}</span>
                  </span>
                  <span className="qc-ded-chev" aria-hidden="true">
                    ›
                  </span>
                </summary>
                <div className="qc-ded-bx">
                  {d.action ? <p className="is-act">{d.action}</p> : null}
                  {d.observed ? (
                    <p>
                      <em>测到了什么</em>
                      {d.observed}
                    </p>
                  ) : null}
                  {d.guide ? (
                    <ActionGuideTrigger
                      title={d.title}
                      guide={d.guide}
                      delta={d.delta}
                      tone={d.tone}
                      onRetest={props.onRetest}
                    />
                  ) : (
                    <>
                      {d.whenToCare ? (
                        <p>
                          <em>什么时候要管</em>
                          {d.whenToCare}
                        </p>
                      ) : null}
                      {d.howToVerify ? (
                        <p>
                          <em>怎么复测</em>
                          {d.howToVerify}
                        </p>
                      ) : null}
                    </>
                  )}
                </div>
              </details>
            ))
          )}
          {view.sum ? (
            <div className="qc-sumline">
              <span>起始 100 分，按公开扣分常数计算</span>
              <b>{view.sum}</b>
            </div>
          ) : null}
          <p className="qc-fine">
            {AI_RISK_DISCLAIMER}
            <Link href="/methodology" className="qc-lookup" style={{ marginLeft: 6 }}>
              看评分方法
            </Link>
            {platform === 'claude' ? (
              <Link
                href={`${STABILITY_GUIDE_PATH}#layers`}
                className="qc-lookup"
                style={{ marginLeft: 8 }}
              >
                · 分数之外的问题怎么分层排查 →
              </Link>
            ) : null}
          </p>
        </div>
      )}
    </div>
  );

  // 底部「排障明细与进阶工具 + 分享导出」收口块
  const advancedFooter = (
    <div className="qc-adv-foot" aria-label="排障明细与进阶工具">
      <button
        type="button"
        className="qc-acc-btn"
        style={{ marginTop: 0, paddingTop: 12, borderTop: 0 }}
        aria-expanded={props.advancedOpen}
        aria-controls={`qc-adv-${platform}`}
        onClick={props.onToggleAdvanced}
      >
        <span>
          <b>排障明细与进阶工具</b>
          <span>
            {platform === 'claude'
              ? '各域名出口与节点 · 7 日出口记录'
              : '各域名出口与节点 · 网页 vs 终端 · 7 日出口记录'}
          </span>
        </span>
        <span>
          {props.advancedOpen ? '收起' : '展开'} <span className="qc-chev">›</span>
        </span>
      </button>
      <div
        id={`qc-adv-${platform}`}
        className="accordion-grid"
        data-open={props.advancedOpen ? 'true' : 'false'}
        inert={!props.advancedOpen}
      >
        <div className="accordion-inner">
          {props.advancedOpen ? (
            <div style={{ display: 'grid', gap: 16, paddingTop: 12 }} data-replay-block="">
              {props.advancedSlot}
            </div>
          ) : null}
        </div>
      </div>
      {phase !== 'error' ? <div className="qc-foot">{props.exportSlot}</div> : null}
    </div>
  );

  const showUnifiedWorkbench = Boolean(mounted && platform === 'claude' && !isCodex && checkupModel);
  const showCodexWorkbench = Boolean(mounted && isCodex);

  return (
    <div className="qc-home" data-seo-protect="ai-platform-workbench">
      {/* ---- 工具条：左边检测状态 + 极轻历史对比，右边说明本页只测本机出口 ---- */}
      <div className="qc-toolbar">
        <div className="qc-toolbar-status">
          <span className="qc-status" data-nosnippet data-replay-block="">
            <span
              className={`qc-status-dot ${mounted && status && !isScanning ? TONE_CLASS[status.tone] : ''}${
                mounted && isScanning ? ' is-live' : ''
              }`}
              aria-hidden="true"
            />
            <span>{mounted && status ? status.text : '正在准备检测…'}</span>
          </span>
          {props.historyCompareSlot ?? null}
        </div>
        <span className="qc-status">
          <span>本页只测本机出口</span>
          <Link href="/" className="qc-lookup">
            查指定 IP 去首页 →
          </Link>
        </span>
      </div>

      {props.statusSlot ? (
        <div id="qc-status-anchor" className="qc-jump">
          {props.statusSlot}
        </div>
      ) : null}

      {/* ---- ① 环境身份主卡（与首页黄金比例完全一致） ---- */}
      <AiIdentityCard
        phase={phase}
        platformName={platformName}
        view={view}
        runKey={runKey}
        displayIp={displayIp}
        locLine={locLine}
        maskIp={maskIp}
        copied={copied}
        checked={checked}
        onCopy={handleCopy}
        onToggleMask={props.onToggleMask}
        onWhy={handleWhy}
        onRetry={props.onRetest}
        drift={props.drift}
        onDriftClick={props.onDriftClick}
        quickTasks={
          platform === 'claude' && !isCodex && mounted && phase === 'ready' ? (
            <ClaudeTasks
              explainTerminal={explainTerminal}
              terminalCta={terminalCtaText}
              terminalNote={terminalNoteText}
              purity={report?.score.value ?? null}
              environment={view.score}
              scanning={isScanning}
              differentExit={!!verdict?.usesDifferentEgress}
              verdict={verdict ?? null}
              terminalChecked={Boolean(checkupModel?.paths.terminal.checked)}
              issueCount={deductions.length}
              onError={handlePresetErrorClick}
              onWhy={handleWhy}
              onTerminal={() => handleGotoPath('term', 'quick_task')}
            />
          ) : isCodex && mounted && phase === 'ready' ? (
            <CodexTasks
              issueCount={deductions.length}
              terminalChecked={Boolean(effectiveCliLinkage?.cliIp)}
              onWhy={handleWhy}
              onTerminal={() => handleGotoPath('term', 'quick_task')}
              onErrorMatcher={handleCodexErrorTab}
            />
          ) : null
        }
        coverage={isCodex ? null : coverageMeta}
        onCoverageClick={isCodex ? undefined : handleCoverageClick}
        scanComplete={mounted && state.phase === 'complete'}
      />

      {/* ---- ② 出口线路对照（独立微浮卡片组） ---- */}
      {phase !== 'error' ? (
        <ExitRoute
          exits={view.exits}
          route={view.route}
          loading={phase === 'loading'}
          maskIp={maskIp}
          platformName={platformName}
          isCodex={isCodex}
          includeTerminal={hasToolWorkbench}
          includeMobile={platform === 'claude' && !isCodex}
          mobilePath={checkupModel?.paths.mobile ?? null}
          onOpenTerminal={
            hasToolWorkbench
              ? (source) => handleGotoPath('term', source)
              : props.onOpenTerminal
          }
          onOpenMobile={
            platform === 'claude' && !isCodex ? () => handleGotoPath('phone') : undefined
          }
        />
      ) : null}

      {/* ---- ③ 服务可用性（细分割线实测 + 抽屉） ---- */}
      {phase !== 'error' ? (
        <ClaudeAvailabilityPanel
          platform={platform}
          platformName={platformName}
          mounted={mounted}
          isScanning={isScanning}
          endpoints={view.endpoints}
          runKey={runKey}
          statusView={props.statusSlot || isCodex ? null : props.statusView}
          statusLoading={props.statusSlot || isCodex ? false : Boolean(props.statusLoading)}
          onRefreshStatus={isCodex ? undefined : props.onRefreshStatus}
          verdict={mounted ? verdict : null}
          maskIp={maskIp}
        />
      ) : null}

      {!props.disablePromo && !isCodex ? (
        <IpsteadyPromo
          page={platform}
          compact
          ready={Boolean(props.promoEligible)}
          restoredFromCache={Boolean(props.restoredFromCache)}
          scanRoundKey={props.scanRoundKey}
          score={report?.score.value ?? null}
          report={report}
          aiAssessment={assessment}
          placement="after_availability"
        />
      ) : null}

      {/* ---- ④ 统一诊断与排查工作台 ---- */}
      {showUnifiedWorkbench && checkupModel ? (
        <ClaudeToolWorkbench
          phase={phase}
          isScanning={isScanning}
          maskIp={maskIp}
          activeTab={activeTab}
          onTabChange={handleTabChange}
          checkup={checkupModel}
          manualChecks={manualChecks}
          onToggleManual={handleToggleManual}
          view={view}
          assessment={assessment}
          verdict={verdict}
          report={report}
          statusView={props.statusView}
          statusLoading={Boolean(props.statusLoading)}
          stability={state.platformStability?.claude ?? null}
          cliSession={cliSession}
          cliLoading={cliLoading}
          cliError={cliError}
          secondsLeft={secondsLeft}
          siteOrigin={siteOrigin}
          onRefreshSession={() => void createSession()}
          errorText={errorText}
          onErrorTextChange={setErrorText}
          onPresetClick={handlePresetErrorClick}
          onGotoPath={handleGotoPath}
          deductionsContent={deductionsBlock}
          evidenceCards={evidenceCards}
          envSlot={props.envSlot}
          advancedFooter={advancedFooter}
        />
      ) : showCodexWorkbench ? (
        <CodexToolWorkbench
          maskIp={maskIp}
          activeTab={activeTab}
          onTabChange={handleTabChange}
          deductionsContent={deductionsBlock}
          actionableDeductionCount={actionableDeductionCount}
          envSlot={props.envSlot}
          stabilitySlot={props.stabilitySlot ?? null}
          exportSlot={props.exportSlot}
          assessment={assessment}
          verdict={verdict}
          report={report}
          stability={state.platformStability?.chatgpt ?? null}
          cliLinkage={effectiveCliLinkage}
          cliSession={cliSession}
          cliLoading={cliLoading}
          cliError={cliError}
          secondsLeft={secondsLeft}
          siteOrigin={siteOrigin}
          onRefreshSession={() => void createSession()}
          selectedSymptomId={selectedCodexSymptom}
          onSelectSymptom={setSelectedCodexSymptom}
          errorQuery={errorText}
          onErrorQueryChange={setErrorText}
          onQuickSymptomClick={handleCodexQuickSymptom}
        />
      ) : (
        /* SSR 阶段或非工作台专页的极简收口面板（绝不输出 qc-wb，保护 SSR/SEO 守卫） */
        <section
          className="qc-panel qc-rise"
          style={{ '--dl': '260ms' } as CSSProperties}
          aria-label="诊断与环境明细"
        >
          {deductionsBlock}
          <div className="qc-folds">
            <details className="qc-fold" data-replay-block="">
              <summary className="qc-fold-s">
                <span className="qc-fold-t">9 维环境体检与本机信号</span>
                <span className="qc-fold-r">
                  时区 · 语言 · DNS · WebRTC · 指纹
                  <span className="qc-fold-chev" aria-hidden="true">
                    ›
                  </span>
                </span>
              </summary>
              <div className="qc-fold-b qc-fold-env">{props.envSlot}</div>
            </details>
            {isCodex && props.stabilitySlot ? (
              <details className="qc-fold" data-replay-block="">
                <summary className="qc-fold-s">
                  <span className="qc-fold-t">7 日出口稳定性与浏览器硬件指纹</span>
                  <span className="qc-fold-r">
                    本机历史与硬件自洽度
                    <span className="qc-fold-chev" aria-hidden="true">
                      ›
                    </span>
                  </span>
                </summary>
                <div className="qc-fold-b qc-fold-env">{props.stabilitySlot}</div>
              </details>
            ) : null}
          </div>
          {isCodex ? (
            phase !== 'error' && props.exportSlot ? (
              <div className="qc-adv-foot">
                <div className="qc-foot">{props.exportSlot}</div>
              </div>
            ) : null
          ) : (
            advancedFooter
          )}
        </section>
      )}
    </div>
  );
}

/** 出口线路还没开始时的占位行 */
function pendingExits(
  platformName: string,
  includeTerminal: boolean,
  isCodex = false,
): AiExitRow[] {
  const rows: AiExitRow[] = [
    { key: 'domestic', label: '国内出口', ip: null, display: null, note: '', tone: 'pending' },
    { key: 'site', label: '本站出口', ip: null, display: null, note: '', tone: 'pending' },
    {
      key: 'platform',
      label: isCodex ? 'OpenAI 网页出口' : `${platformName} 出口`,
      ip: null,
      display: null,
      note: '',
      tone: 'pending',
      meta: isCodex ? 'chatgpt.com · Cloudflare 边缘' : null,
    },
  ];
  if (includeTerminal) {
    rows.push({
      key: 'terminal',
      label: isCodex ? 'Codex 终端' : '终端出口',
      ip: null,
      display: null,
      note: '',
      tone: 'pending',
      terminal: { state: 'unchecked' },
    });
  }
  return rows;
}

/** 出口线路卡片组：每条路径独立微浮卡，悬停抬升 + 顶栏流光 + 一键复制 IP / 整卡直达多端核对 */
function ExitRoute({
  exits,
  route,
  loading,
  maskIp,
  platformName,
  isCodex = false,
  includeTerminal,
  includeMobile = false,
  mobilePath,
  onOpenTerminal,
  onOpenMobile,
}: {
  exits: AiExitRow[];
  route: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' } | null;
  loading: boolean;
  maskIp: boolean;
  platformName: string;
  isCodex?: boolean;
  includeTerminal: boolean;
  includeMobile?: boolean;
  mobilePath?: ThreePathSummary['mobile'] | null;
  onOpenTerminal?: (source: TerminalEntrySource) => void;
  onOpenMobile?: () => void;
}) {
  const ui = useOptionalUi();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopyExit = useCallback(
    async (key: string, ip: string) => {
      try {
        await navigator.clipboard.writeText(ip);
        setCopiedKey(key);
        ui?.showToast(maskIp ? '已复制完整 IP' : '已复制 IP');
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1400);
      } catch {
        ui?.showToast('复制失败，请检查浏览器权限', 'warn');
      }
    },
    [maskIp, ui],
  );

  const rows =
    exits.length > 0 && !loading ? exits : pendingExits(platformName, includeTerminal, isCodex);
  const totalCols = rows.length + (includeMobile ? 1 : 0);

  const renderExitIcon = (key: AiExitRow['key']) => {
    switch (key) {
      case 'domestic':
        return <Radio className="qc-exit-ic" aria-hidden="true" />;
      case 'site':
        return <Globe className="qc-exit-ic" aria-hidden="true" />;
      case 'platform':
        return <Sparkles className="qc-exit-ic" aria-hidden="true" />;
      case 'webrtc':
        return <AlertTriangle className="qc-exit-ic" aria-hidden="true" />;
      case 'terminal':
        return <Terminal className="qc-exit-ic" aria-hidden="true" />;
    }
  };

  return (
    <section
      id={includeTerminal ? 'terminal' : undefined}
      className={`qc-exits is-ai qc-rise qc-jump${totalCols >= 5 ? ' is-wide' : ''}`}
      style={{ '--dl': '180ms', '--n': totalCols } as CSSProperties}
      aria-label="出口线路"
      data-nosnippet
      data-replay-block=""
    >
      <div className="qc-exits-bar">
        <div className="qc-exits-bar-l">
          <span className="qc-exits-title">出口线路</span>
          <span className={`qc-route-pill ${route ? `is-${route.tone}` : ''}`}>
            <i aria-hidden="true" />
            <span className={`qc-route ${route ? TONE_CLASS[route.tone] : ''}`}>
              {route ? route.text : loading ? '比对中…' : ''}
            </span>
          </span>
        </div>
        <span className="qc-exits-hint">悬停复制 IP · 点击多端项核对一致性</span>
      </div>

      <div className="qc-exits-grid">
        {rows.map((e, idx) => {
          if (e.key === 'terminal') {
            const termState = e.terminal?.state ?? 'unchecked';
            const isUncheckedCta = !loading && termState === 'unchecked' && Boolean(onOpenTerminal);
            const cls = [
              'qc-exit',
              'qc-jump',
              'is-term',
              isUncheckedCta ? 'is-cta' : '',
              e.tone === 'ok'
                ? 'is-ok'
                : e.tone === 'warn'
                  ? 'is-warn'
                  : e.tone === 'pending'
                    ? 'is-pending'
                    : '',
            ]
              .filter(Boolean)
              .join(' ');

            if (isUncheckedCta && onOpenTerminal) {
              return (
                <button
                  key={e.key}
                  id="qc-exit-terminal"
                  type="button"
                  className={cls}
                  style={{ '--i': idx } as CSSProperties}
                  onClick={() => onOpenTerminal('exit_column')}
                >
                  <span className="qc-exit-top">
                    <span className="k">
                      {renderExitIcon(e.key)}
                      {e.label}
                    </span>
                    <span className="qc-exit-dot is-pend" aria-hidden="true" />
                  </span>
                  <div className="qc-exit-v">
                    <b>未核对</b>
                    <span className="qc-exit-meta">
                      {isCodex ? '比对 Codex CLI 出口' : '比对 Claude Code 出口'}
                    </span>
                  </div>
                  <span className="n">
                    {isCodex ? (
                      <span className="qc-exit-go qc-exit-act is-always">
                        去核对 <em aria-hidden="true">→</em>
                      </span>
                    ) : (
                      <>
                        <span className="qc-exit-go qc-exit-act is-desk">
                          核对 <em aria-hidden="true">→</em>
                        </span>
                        <span className="qc-exit-act is-mob">电脑端可核对</span>
                      </>
                    )}
                  </span>
                </button>
              );
            }

            return (
              <div
                key={e.key}
                id="qc-exit-terminal"
                className={cls}
                style={{ '--i': idx } as CSSProperties}
              >
                <span className="qc-exit-top">
                  <span className="k">
                    {renderExitIcon(e.key)}
                    {e.label}
                  </span>
                  {e.ip && !loading ? (
                    <button
                      type="button"
                      className={`qc-exit-cp${copiedKey === e.key ? ' is-done' : ''}`}
                      onClick={() => void handleCopyExit(e.key, e.ip as string)}
                      title={maskIp ? '复制完整 IP' : '复制 IP'}
                      aria-label={`复制 ${e.label} IP`}
                    >
                      {copiedKey === e.key ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  ) : (
                    <span
                      className={`qc-exit-dot${
                        e.tone === 'ok' ? ' is-ok' : e.tone === 'warn' ? ' is-warn' : ' is-pend'
                      }`}
                      aria-hidden="true"
                    />
                  )}
                </span>
                {loading ? (
                  <>
                    <div className="qc-exit-v">
                      <b>—</b>
                    </div>
                    <span className="n" />
                  </>
                ) : termState === 'unchecked' ? (
                  <>
                    <div className="qc-exit-v">
                      <b>未核对</b>
                    </div>
                    <span className="n">
                      <span className="qc-exit-act is-desk">未核对</span>
                      <span className="qc-exit-act is-mob">电脑端可核对</span>
                    </span>
                  </>
                ) : termState === 'unknown' ? (
                  <>
                    <div className="qc-exit-v">
                      <b title={e.display ?? undefined}>{e.display ?? '已回传'}</b>
                    </div>
                    <span className="n">
                      <i className="qc-exit-st">{e.note}</i>
                      {onOpenTerminal ? (
                        <button
                          type="button"
                          className="qc-lookup qc-exit-act is-desk"
                          onClick={() => onOpenTerminal('recheck')}
                        >
                          重新核对 →
                        </button>
                      ) : null}
                    </span>
                  </>
                ) : (
                  <>
                    <div className="qc-exit-v">
                      <b title={e.display ?? undefined}>
                        {e.display ? <ScrambleText text={e.display} /> : '已回传'}
                      </b>
                    </div>
                    <span className="n">
                      {e.note ? <i className="qc-exit-st">{e.note}</i> : null}
                      {isCodex && onOpenTerminal ? (
                        <button
                          type="button"
                          className="qc-lookup qc-exit-act is-always"
                          onClick={() => onOpenTerminal('recheck')}
                        >
                          查看 →
                        </button>
                      ) : null}
                    </span>
                  </>
                )}
              </div>
            );
          }

          const isHero = e.key === 'platform';
          const copied = copiedKey === e.key;
          return (
            <div
              key={e.key}
              className={[
                'qc-exit',
                isHero ? 'is-hero' : '',
                e.tone === 'bad' ? 'is-bad' : e.tone === 'pending' ? 'is-pending' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{ '--i': idx } as CSSProperties}
            >
              <span className="qc-exit-top">
                <span className="k">
                  {renderExitIcon(e.key)}
                  {e.label}
                </span>
                {e.ip && !loading ? (
                  <button
                    type="button"
                    className={`qc-exit-cp${copied ? ' is-done' : ''}`}
                    onClick={() => void handleCopyExit(e.key, e.ip as string)}
                    title={maskIp ? '复制完整 IP' : '复制 IP'}
                    aria-label={`复制 ${e.label} IP`}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                ) : (
                  <span
                    className={`qc-exit-dot${
                      e.tone === 'bad' ? ' is-bad' : e.tone === 'pending' ? ' is-pend' : ' is-ok'
                    }`}
                    aria-hidden="true"
                  />
                )}
              </span>

              <div className="qc-exit-v">
                <b title={e.display ?? undefined}>
                  {e.flag ? (
                    <span className="qc-exit-flag" aria-hidden="true">
                      {e.flag}
                    </span>
                  ) : null}
                  {e.display ? <ScrambleText text={e.display} /> : '探测中…'}
                </b>
                {e.meta ? (
                  <span className="qc-exit-meta" title={e.meta}>
                    {e.meta}
                  </span>
                ) : null}
              </div>
              <span className="n">{e.note ? <i>{e.note}</i> : null}</span>
            </div>
          );
        })}

        {/* 末列：其他设备（仅 /claude 展示，未核对时整卡可点直达扫码同步） */}
        {includeMobile ? (() => {
          const isMobileCta = !loading && !mobilePath?.checked && Boolean(onOpenMobile);
          const mCls = [
            'qc-exit',
            'qc-jump',
            'is-term',
            isMobileCta ? 'is-cta' : '',
            mobilePath?.checked
              ? mobilePath.tone === 'ok'
                ? 'is-ok'
                : mobilePath.tone === 'warn' || mobilePath.tone === 'bad'
                  ? 'is-warn'
                  : ''
              : 'is-pending',
          ]
            .filter(Boolean)
            .join(' ');

          if (isMobileCta && onOpenMobile) {
            return (
              <button
                id="qc-exit-mobile"
                type="button"
                className={mCls}
                style={{ '--i': rows.length } as CSSProperties}
                onClick={onOpenMobile}
              >
                <span className="qc-exit-top">
                  <span className="k">
                    <Smartphone className="qc-exit-ic" aria-hidden="true" />
                    其他设备
                  </span>
                  <span className="qc-exit-dot is-pend" aria-hidden="true" />
                </span>
                <div className="qc-exit-v">
                  <b>未核对</b>
                  <span className="qc-exit-meta">手机或平板浏览器同步</span>
                </div>
                <span className="n">
                  <span className="qc-exit-go qc-exit-act is-always">
                    扫码核对 <em aria-hidden="true">→</em>
                  </span>
                </span>
              </button>
            );
          }

          return (
            <div
              id="qc-exit-mobile"
              className={mCls}
              style={{ '--i': rows.length } as CSSProperties}
            >
              <span className="qc-exit-top">
                <span className="k">
                  <Smartphone className="qc-exit-ic" aria-hidden="true" />
                  其他设备
                </span>
                <span
                  className={`qc-exit-dot${
                    mobilePath?.checked
                      ? mobilePath.tone === 'ok'
                        ? ' is-ok'
                        : mobilePath.tone === 'warn' || mobilePath.tone === 'bad'
                          ? ' is-warn'
                          : ' is-pend'
                      : ' is-pend'
                  }`}
                  aria-hidden="true"
                />
              </span>
              {loading ? (
                <>
                  <div className="qc-exit-v">
                    <b>—</b>
                  </div>
                  <span className="n" />
                </>
              ) : mobilePath?.checked ? (
                <>
                  <div className="qc-exit-v">
                    <b title={mobilePath.headline}>{mobilePath.headline}</b>
                  </div>
                  <span className="n">
                    {mobilePath.detail ? <i className="qc-exit-st">{mobilePath.detail}</i> : null}
                  </span>
                </>
              ) : (
                <>
                  <div className="qc-exit-v">
                    <b>未核对</b>
                  </div>
                  <span className="n">
                    <span className="qc-exit-act is-always">扫码核对</span>
                  </span>
                </>
              )}
            </div>
          );
        })() : null}
      </div>
    </section>
  );
}
