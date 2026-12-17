'use client';

/**
 * AI 专页（目前只有 /claude）的「环境身份页 + 方向 B 仪器工作台」整块：
 * 工具条 → 官方状态 → 身份页主卡（五档环境分 + 覆盖度条 + 同分不同命四连证 + 六条事实 + 三端路径直览）
 * → 出口线路 → 四标签工具工作台（体检清单 / 三端核对 / 报错对照器 / 出口值守）
 * → 扣分在哪 → 环境体检 9 项明细 → 域名实测（含进阶工具、分享导出）。
 *
 * 只负责排版和展示；评估、实测、导出、终端联动等都由 AiPlatformDedicatedBody 算好后
 * 以数据或 slot 传进来，ChatGPT / Gemini 仍走旧布局，不受影响。
 */
import Link from 'next/link';
import { ClaudeTasks } from './ClaudeTasks';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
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
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText } from '@/components/purity/motion';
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
import { ClaudeToolWorkbench, type WorkbenchTabId } from './ClaudeToolWorkbench';

export type TerminalEntrySource = 'exit_column' | 'triage_cli' | 'recheck';

/** 体检总项数（9 维） */
const CHECK_TOTAL = 9;

export interface AiPageHomeProps {
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini';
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
  onToggleMask: () => void;
  onRetest: () => void;
  /** 官方服务状态卡（只有 Claude 有） */
  statusSlot?: ReactNode;
  /** 环境体检 9 项 + 本机信号 */
  envSlot: ReactNode;
  /** 分享 / 复制 Markdown / 网页 vs 终端 */
  exportSlot: ReactNode;
  /** 进阶工具：域名排障矩阵、网页 vs 终端、7 日出口记录 */
  advancedSlot: ReactNode;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  /** 归属地行尾「与上次对比」徽章（仅 /claude 传入） */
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
  /** 提升后的 Claude 官方服务状态视图（与官方状态卡共享同一份数据） */
  statusView?: DerivedClaudeStatusView | null;
  statusLoading?: boolean;
  /** 展开分诊症状时触发埋点回调 */
  onTriageOpen?: (
    symptom: TriageSymptomId,
    source: 'chip' | 'hash',
    result: TriageResult,
  ) => void;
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
  const ui = useOptionalUi();

  // 方向 B 工作台状态（仅 /claude 挂载后使用；SSR 保持空初始值避免水合不一致）
  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('check');
  const [manualChecks, setManualChecks] = useState<ManualCheckState>(() => ({
    ...EMPTY_MANUAL_CHECKS,
  }));
  const [errorText, setErrorText] = useState('');
  const [siteOrigin, setSiteOrigin] = useState('https://ipqc.cc');

  // 三端联动会话（终端深度只读核对 + 手机扫码同步共用同一 2 分钟会话令牌）
  const [cliSession, setCliSession] = useState<CliSession | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const lastReportedCliKeyRef = useRef<string | null>(null);
  const manualChecksRef = useRef<ManualCheckState>(manualChecks);
  manualChecksRef.current = manualChecks;

  useEffect(() => {
    if (!mounted || platform !== 'claude') return;
    setManualChecks(loadManualChecks());
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteOrigin(window.location.origin);
    }
  }, [mounted, platform]);

  const handleTabChange = useCallback(
    (nextTab: WorkbenchTabId, source: 'click' | 'jump' = 'click') => {
      setActiveTab(nextTab);
      if (platform === 'claude') {
        trackEvent('workbench_tab_switch', {
          page: 'claude',
          lang: 'zh',
          tab: nextTab,
          source,
        });
      }
    },
    [platform],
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
        egress: mounted ? (state.egress?.data ?? null) : null,
        webrtc: mounted ? (state.webrtc?.data ?? null) : null,
        maskIp,
        completedAt: state.completedAt ?? state.startedAt ?? null,
        includeTerminal: platform === 'claude',
        cliLinkage: mounted ? effectiveCliLinkage : null,
      }),
    [
      platform,
      platformName,
      mounted,
      assessment,
      verdict,
      report,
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

  // 主地址（平台出口）与归属地一行
  const displayIp = mounted && report ? formatDisplayIp(report.ip, maskIp) : null;
  const locLine = useMemo(() => {
    if (!mounted || !report) return null;
    const g = report.geo.primary;
    const place = [g.countryName, g.city || g.region].filter(Boolean).join(' · ');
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

  // 方向 B：四连证 + 21 项覆盖度模型（仅 /claude 挂载后）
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
    if (!mounted || platform !== 'claude') return;
    if (activeTab === 'paths' && !cliSession && !cliLoading && !cliError) {
      void createSession();
    }
  }, [mounted, platform, activeTab, cliSession, cliLoading, cliError, createSession]);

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
  const sessionAllDone = Boolean(cliSession?.cliDeep && cliSession?.mobileSync);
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
    if (!mounted || platform !== 'claude' || !sessionToken) return;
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
              page: 'claude', source: 'workbench', kind: data.cliDeep ? 'deep' : 'simple',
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
  }, [mounted, platform, sessionToken, sessionAllDone, isSessionActive]);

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

  // "为什么是 N 分"：滚到扣分表
  const whyId = `qc-why-${platform}`;
  const handleWhy = useCallback(() => {
    jumpTo(whyId, { block: 'start', flash: false });
  }, [whyId]);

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
        deps.onTabChange('err', 'jump');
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
        hashDepsRef.current.onTabChange('paths', 'jump');
        jumpTo('qc-term-box', { waitMs: 260, block: 'center' });
      }
    };

    applyHash(false);
    const onHashChange = () => applyHash(true);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [mounted, platform]);

  const status = props.statusLine;

  return (
    <div className="qc-home" data-seo-protect="ai-platform-workbench">
      {/* ---- 工具条：左边检测状态，右边说明本页只测本机出口 ---- */}
      <div className="qc-toolbar">
        <span className="qc-status" data-nosnippet data-replay-block="">
          <span
            className={`qc-status-dot ${mounted && status && !isScanning ? TONE_CLASS[status.tone] : ''}${
              mounted && isScanning ? ' is-live' : ''
            }`}
            aria-hidden="true"
          />
          <span>{mounted && status ? status.text : '正在准备检测…'}</span>
        </span>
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
        quickTasks={platform === 'claude' && mounted && phase === 'ready' ? (
          <ClaudeTasks
            purity={report?.score.value ?? null}
            environment={view.score}
            scanning={isScanning}
            differentExit={!!verdict?.usesDifferentEgress}
            verdict={verdict ?? null}
            terminalChecked={Boolean(checkupModel?.paths.terminal.checked)}
            onError={handlePresetErrorClick}
            onWhy={handleWhy}
            onTerminal={() => handleGotoPath('term')}
          />
        ) : null}
        coverage={coverageMeta}
        onCoverageClick={handleCoverageClick}
        evidenceCards={evidenceCards}
        paths={checkupModel?.paths ?? null}
        onGotoPath={platform === 'claude' ? handleGotoPath : undefined}
        isScanning={isScanning}
      />

      {/* ---- 出口线路（国内 / 本站 / 平台出口 / 终端出口） ---- */}
      {phase !== 'error' ? (
        <ExitRoute
          exits={view.exits}
          route={view.route}
          loading={phase === 'loading'}
          platformName={platformName}
          includeTerminal={platform === 'claude'}
          onOpenTerminal={
            platform === 'claude'
              ? (source) => handleGotoPath('term', source)
              : props.onOpenTerminal
          }
        />
      ) : null}

      {/* ---- 方向 B 四标签仪器工作台（仅 /claude 挂载后渲染，包裹 data-nosnippet） ---- */}
      {mounted && platform === 'claude' && checkupModel ? (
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
        />
      ) : null}

      {/* ---- 扣分在哪 ---- */}
      <section
        id={whyId}
        className="qc-panel qc-rise"
        style={{ '--dl': '260ms', scrollMarginTop: 80 } as CSSProperties}
        aria-label="分数扣在哪"
      >
        <div className="qc-panel-h" style={{ marginBottom: 4 }} data-replay-block="">
          <h2>
            {view.score !== null
              ? `${view.score} 分扣在哪${
                  view.deductions.length > 0
                    ? `（${view.deductions.length} 项${
                        view.deductions.filter((d) => d.tone !== 'neutral').length > 0
                          ? `，${view.deductions.filter((d) => d.tone !== 'neutral').length} 项值得处理`
                          : ''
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
      </section>

      {/* ---- 环境体检 9 项 + 网页能读到的本机信号 ---- */}
      <div className="qc-rise" style={{ '--dl': '340ms' } as CSSProperties} data-replay-block="">
        {props.envSlot}
      </div>

      {/* ---- 域名实测 + 进阶工具 + 分享 ---- */}
      <section
        id={`qc-eps-${platform}`}
        className="qc-panel qc-rise qc-jump"
        style={{ '--dl': '420ms' } as CSSProperties}
        aria-label="域名实测"
      >
        <div className="qc-panel-h">
          <h2>{view.endpoints.length > 0 ? `${view.endpoints.length} 个域名实测` : '域名实测'}</h2>
          <span>浏览器直连，各发一次请求</span>
        </div>
        <div className="qc-eps" data-nosnippet data-replay-block="">
          {view.endpoints.length > 0 ? (
            view.endpoints.map((e, i) => (
              <div key={e.id} className={`qc-ep is-${e.tone}`} style={{ '--i': i } as CSSProperties}>
                <span className="qc-ep-host" title={`${e.role} · ${e.host}`}>
                  {e.host}
                </span>
                <span className="qc-ep-bar" aria-hidden="true">
                  <i style={{ width: `${e.width}%` }} />
                </span>
                <span className="qc-ep-ms">{e.text}</span>
              </div>
            ))
          ) : (
            <div aria-hidden="true">
              <span className="qc-sk" style={{ width: '80%', margin: '9px 0' }} />
              <span className="qc-sk" style={{ width: '65%', margin: '9px 0' }} />
            </div>
          )}
        </div>
        <button
          type="button"
          className="qc-acc-btn"
          aria-expanded={props.advancedOpen}
          aria-controls={`qc-adv-${platform}`}
          onClick={props.onToggleAdvanced}
        >
          <span>
            <b>排障明细与进阶工具</b>
            <span style={{ color: 'var(--ink-muted)', marginLeft: 8, fontSize: 12.5 }}>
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
              <div style={{ display: 'grid', gap: 16, paddingTop: 12 }} data-replay-block="">{props.advancedSlot}</div>
            ) : null}
          </div>
        </div>
        {phase !== 'error' ? <div className="qc-foot">{props.exportSlot}</div> : null}
      </section>
    </div>
  );
}

/** 出口线路还没开始时的占位行 */
function pendingExits(platformName: string, includeTerminal: boolean): AiExitRow[] {
  const rows: AiExitRow[] = [
    { key: 'domestic', label: '国内出口', ip: null, display: null, note: '', tone: 'pending' },
    { key: 'site', label: '本站出口', ip: null, display: null, note: '', tone: 'pending' },
    { key: 'platform', label: `${platformName} 出口`, ip: null, display: null, note: '', tone: 'pending' },
  ];
  if (includeTerminal) {
    rows.push({
      key: 'terminal',
      label: '终端出口',
      ip: null,
      display: null,
      note: '',
      tone: 'pending',
      terminal: { state: 'unchecked' },
    });
  }
  return rows;
}

/** 出口线路：国内 / 本站 / 平台出口，外加确有跨界扣分时的泄露行，以及（/claude）末列终端出口 */
function ExitRoute({
  exits,
  route,
  loading,
  platformName,
  includeTerminal,
  onOpenTerminal,
}: {
  exits: AiExitRow[];
  route: { text: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' } | null;
  loading: boolean;
  platformName: string;
  includeTerminal: boolean;
  onOpenTerminal?: (source: TerminalEntrySource) => void;
}) {
  const rows = exits.length > 0 && !loading ? exits : pendingExits(platformName, includeTerminal);
  return (
    <section
      id={includeTerminal ? 'terminal' : undefined}
      className="qc-exits is-ai qc-rise qc-jump"
      style={{ '--dl': '180ms', '--n': rows.length } as CSSProperties}
      aria-label="出口线路"
      data-nosnippet
      data-replay-block=""
    >
      <div className="qc-exits-h">
        <span>出口线路</span>
        <span className={`qc-route ${route ? TONE_CLASS[route.tone] : ''}`}>
          {route ? route.text : loading ? '比对中…' : ''}
        </span>
      </div>
      {rows.map((e) => {
        if (e.key === 'terminal') {
          const termState = e.terminal?.state ?? 'unchecked';
          const cls = [
            'qc-exit',
            'qc-jump',
            'is-term',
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

          return (
            <div key={e.key} id="qc-exit-terminal" className={cls}>
              <span className="k">{e.label}</span>
              {loading ? (
                <>
                  <b>—</b>
                  <span className="n" />
                </>
              ) : termState === 'unchecked' ? (
                <>
                  <b>未核对</b>
                  <span className="n">
                    {onOpenTerminal ? (
                      <button
                        type="button"
                        className="qc-lookup qc-exit-act is-desk"
                        onClick={() => onOpenTerminal('exit_column')}
                      >
                        核对 →
                      </button>
                    ) : (
                      <span className="qc-exit-act is-desk">未核对</span>
                    )}
                    <span className="qc-exit-act is-mob">电脑端可核对</span>
                  </span>
                </>
              ) : termState === 'unknown' ? (
                <>
                  <b title={e.display ?? undefined}>{e.display ?? '已回传'}</b>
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
                  <b title={e.display ?? undefined}>
                    {e.display ? <ScrambleText text={e.display} /> : '已回传'}
                  </b>
                  <span className="n">
                    {e.note ? <i className="qc-exit-st">{e.note}</i> : null}
                  </span>
                </>
              )}
            </div>
          );
        }

        return (
          <div
            key={e.key}
            className={`qc-exit${e.tone === 'bad' ? ' is-bad' : e.tone === 'pending' ? ' is-pending' : ''}`}
          >
            <span className="k">{e.label}</span>
            <b title={e.display ?? undefined}>
              {e.display ? <ScrambleText text={e.display} /> : '探测中…'}
            </b>
            <span className="n">{e.note ? <i>{e.note}</i> : null}</span>
          </div>
        );
      })}
    </section>
  );
}
