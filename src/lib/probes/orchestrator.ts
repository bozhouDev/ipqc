/**
 * 流式异步检测编排器（框架无关纯 TypeScript，可在浏览器、React Hook 与 Node 测试中直接运行）
 *
 * 状态机核心不变量（杜绝 127.0.0.1 假报告、杜绝加载中抢跑报平安、杜绝 AI 平台先绿后橙闪烁）：
 * 1. 绝不向 /api/ip 发送私网/回环 IP（127.0.0.1 / ::1 / RFC1918 / fe80:: 等），绝不把私网 IP 写入 state.ipReport 或 state.targetIp；
 *    当 /api/whoami 返回私网或失败时，无缝接上已同步起跑的极速公网 IPv4 竞速 resolveFastPublicIpv4()（200–650ms），
 *    拿到真实公网 IP 后先取 ?offline=1 极速首屏再融合完整在线报告；全部失败则进入 phase='error' 友好提示。
 * 2. AI 平台零先绿后橙闪烁：
 *    - 真实公网 ipReport 就绪前（以及跨出口独立核实未落袋前），state.platforms[p] 严格保持 null（前端显示「核验中…」）；
 *    - 若初步结论为绿色 accessible，但完整在线 ipReport 或 WebRTC / DNS 尚未收口，也暂缓发布直到通道落袋，避免被实时 DNSBL 或国外泄露翻成橙色；
 *    - 若已确认 risky / unsupported / unavailable，则随真实 ipReport 一次性立即定格，不拖慢首屏。
 * 3. 加载中间态（phase !== 'complete'）绝不输出「未见明显异常」或「该地址可用证据不足」；
 *    仅在 ipReport 就绪后先给出地址本身客观结论 +「正在核验网络通道与平台连通性…」，全部通道收口后再输出完整双段总评。
 * 4. 跨出口防错扣：若 claude.ai / chatgpt.com 回显出口 B ≠ 本站出口 A，自动查 /api/ip/${B}?offline=1 独立核实 B 信誉。
 */

import type {
  AiEnvironmentAssessment,
  AiPlatformKey,
  AsnTrafficInfo,
  BrowserAuthenticitySignals,
  CliLinkageFeedback,
  ExposedServicesInfo,
  ExternalConsensusInfo,
  ExternalSourceVote,
  FullScanState,
  HistoryEntry,
  IpReport,
  PlatformPrevExit,
  PlatformStabilitySummary,
  PlatformVerdict,
  ProbeResult,
  ScanMode,
  ScanTimingSummary,
  ScanUnitId,
  SubleaseInfo,
  SubleaseStatus,
  WhoamiResponse,
} from '@/types/ipqc';
import { PLATFORM_STATUS_LABELS } from '@/types/ipqc';
import { parseIp } from '@/lib/datasets/ip-utils';
import { recordCompletedScan } from '@/lib/tools/comparison';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import {
  classifyNetworkAndEnvRiskReasons,
  evaluateChatGptVerdict,
  evaluateClaudeVerdict,
  evaluateGeminiVerdict,
  probeChatGptRaw,
  probeClaudeRaw,
  probeGeminiRaw,
  type ChatGptRawProbe,
  type ClaudeRawProbe,
  type GeminiRawProbe,
  type RiskOverlayContext,
} from './ai-platforms';
import { collectBrowserAuthenticitySignals } from './browser-signals';
import { reevaluateDnsProbe, runDnsLeakProbe } from './dns';
import {
  resolveFastPublicIpv4,
  resolveSecondaryStackFromEgress,
  runEgressProbe,
  type EgressTiming,
} from './egress';
import {
  buildOverallHeadline,
  buildPrioritySuggestions,
  collectBrowserEnvironmentSnapshot,
  evaluateEnvironment,
  wrapEnvironmentProbeResult,
  type BrowserEnvironmentSnapshot,
} from './environment';
import {
  computeHistoryDiff,
  createHistoryEntry,
  getRevisitDays,
  loadHistory,
  type StorageLike,
} from './history';
import {
  compareLanguageAlignment,
  compareTimezoneAlignment,
} from './locale-alignment';
import {
  clearPlatformHistory,
  peekLatestPlatformExit,
  readPlatformStability,
  recordPlatformExit,
} from './platform-history';
import { reevaluateWebRtcProbe, runWebRtcProbe } from './webrtc';
import {
  countryCodeToZh,
  fetchWithTimeout,
  isPublicIp,
  isValidIp,
  nowIso,
} from './utils';

const AI_PLATFORMS: readonly AiPlatformKey[] = ['claude', 'chatgpt', 'gemini'];

/**
 * 复用 @/types/ipqc 中的共享扩展类型契约（保留向后兼容重导出，避免本地定义漂移）
 */
export type {
  AsnTrafficInfo,
  ExposedServicesInfo,
  ExternalConsensusInfo,
  ExternalSourceVote,
  SubleaseInfo,
  SubleaseStatus,
};

export type ExtendedIpReport = IpReport;

export interface SecondaryStackInfo {
  ip: string;
  version: 4 | 6;
  scope: 'international' | 'domestic_only';
  source: string;
  report: IpReport | null;
  loading: boolean;
}

export type ExtendedFullScanState = FullScanState & {
  secondaryStack?: SecondaryStackInfo | null;
};

function canonicalizeTargetIp(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !isValidIp(trimmed)) return null;
  return parseIp(trimmed)?.normalized ?? trimmed.toLowerCase();
}

export function resolveEffectivePlatformIpReport(
  verdict: PlatformVerdict | null | undefined,
  siteIpReport: IpReport | null | undefined,
  extraReports:
    | Map<string, IpReport | null>
    | Record<string, IpReport | null>
    | null
    | undefined,
): IpReport | null {
  const validSiteReport =
    siteIpReport && !siteIpReport.isPrivate && isPublicIp(siteIpReport.ip)
      ? siteIpReport
      : null;
  const siteCanonical = canonicalizeTargetIp(validSiteReport?.ip);
  const targetIp = verdict?.targetIp ?? verdict?.seenIp ?? null;
  const targetCanonical = canonicalizeTargetIp(targetIp);

  const readExtra = (key: string | null): IpReport | null => {
    if (!key || !extraReports) return null;
    if (extraReports instanceof Map) {
      return extraReports.get(key) ?? null;
    }
    return extraReports[key] ?? null;
  };

  if (
    targetCanonical &&
    siteCanonical &&
    targetCanonical !== siteCanonical &&
    isPublicIp(targetCanonical)
  ) {
    return readExtra(targetCanonical) ?? (targetIp ? readExtra(targetIp) : null);
  }

  if (verdict?.usesDifferentEgress) {
    if (targetCanonical && isPublicIp(targetCanonical)) {
      return readExtra(targetCanonical) ?? (targetIp ? readExtra(targetIp) : null);
    }
    return null;
  }

  return validSiteReport;
}

function collectSecondaryCrossEgressIps(
  ips: Array<string | null | undefined>,
  primarySiteIp: string | null,
  primarySeenIp: string | null,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const siteCanonical = canonicalizeTargetIp(primarySiteIp);
  const primarySeenCanonical = canonicalizeTargetIp(primarySeenIp);
  for (const ip of ips) {
    const canonical = canonicalizeTargetIp(ip);
    if (!canonical || !isPublicIp(canonical)) continue;
    if (siteCanonical && canonical === siteCanonical) continue;
    if (primarySeenCanonical && canonical === primarySeenCanonical) continue;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(canonical);
    if (result.length >= 2) break;
  }
  return result;
}

function enrichVerdictWithSecondaryReports(
  verdict: PlatformVerdict | null,
  primarySiteIp: string | null,
  extraReports: Map<string, IpReport | null>,
  siteIpReport?: IpReport | null,
): PlatformVerdict | null {
  if (!verdict || !verdict.endpoints || verdict.endpoints.length === 0) {
    return verdict;
  }

  const siteCanonical = canonicalizeTargetIp(primarySiteIp);
  const primaryCanonical = canonicalizeTargetIp(
    verdict.targetIp ?? verdict.seenIp ?? primarySiteIp,
  );
  const secondaryNotes: string[] = [];
  let endpointsChanged = false;
  let secondaryElevated = false;
  let secondaryDatacenterOnly = false;

  const updatedEndpoints = verdict.endpoints.map((ep) => {
    const epCanonical = canonicalizeTargetIp(ep.ip);
    if (!epCanonical || !isPublicIp(epCanonical)) return ep;
    if (epCanonical === primaryCanonical) return ep;
    const rep =
      extraReports.get(epCanonical) ??
      (ep.ip ? extraReports.get(ep.ip) : null) ??
      (epCanonical === siteCanonical && siteIpReport && !siteIpReport.isPrivate
        ? siteIpReport
        : null);
    if (!rep) return ep;

    const secRisk = classifyNetworkAndEnvRiskReasons({ ipReport: rep });
    if (secRisk.elevated.length > 0) {
      secondaryElevated = true;
    } else if (secRisk.datacenterOnly.length > 0) {
      secondaryDatacenterOnly = true;
    }

    const scorePart =
      rep.score.value !== null ? `纯净度 ${rep.score.value} 分` : rep.score.label;
    const verifiedNote = `${ep.host} 独立出口已核实为${rep.ipTypeLabel}（${scorePart}）`;
    if (!secondaryNotes.includes(verifiedNote)) {
      secondaryNotes.push(verifiedNote);
    }

    const nextCountry = ep.country ?? rep.geo.primary.countryCode ?? null;
    const detailSuffix = ` · 独立出口（${rep.ipTypeLabel}）`;
    const nextDetail = ep.detail.includes('独立出口')
      ? ep.detail
      : `${ep.detail}${detailSuffix}`;

    if (nextCountry !== ep.country || nextDetail !== ep.detail) {
      endpointsChanged = true;
      return {
        ...ep,
        country: nextCountry,
        detail: nextDetail,
      };
    }
    return ep;
  });

  if (
    !endpointsChanged &&
    secondaryNotes.length === 0 &&
    !secondaryElevated &&
    !secondaryDatacenterOnly
  ) {
    return verdict;
  }

  let nextStatus = verdict.status;
  let nextLabel = verdict.label;
  let nextRiskTone = verdict.riskTone;
  let nextDisplayLabel = verdict.displayLabel;

  if (
    secondaryElevated &&
    (verdict.status === 'accessible' ||
      (verdict.status === 'risky' && verdict.riskTone === 'datacenter-only'))
  ) {
    nextStatus = 'risky';
    nextLabel = PLATFORM_STATUS_LABELS.risky;
    nextRiskTone = 'elevated-risk';
    nextDisplayLabel = '接口已连通 · 子域名有风险';
  } else if (secondaryDatacenterOnly && verdict.status === 'accessible') {
    nextStatus = 'risky';
    nextLabel = PLATFORM_STATUS_LABELS.risky;
    nextRiskTone = 'datacenter-only';
    nextDisplayLabel = '接口已连通 · 子域名机房出口';
  }

  const nextDiagnostics = verdict.diagnostics
    ? {
        ...verdict.diagnostics,
        splitRoutingNote:
          secondaryNotes.length > 0
            ? verdict.diagnostics.splitRoutingNote
              ? `${verdict.diagnostics.splitRoutingNote}（${secondaryNotes.join('；')}）`
              : `${secondaryNotes.join('；')}。`
            : verdict.diagnostics.splitRoutingNote,
        summary:
          secondaryNotes.length > 0 &&
          !verdict.diagnostics.summary.includes('独立出口已核实')
            ? `${verdict.diagnostics.summary}（${secondaryNotes.join('；')}）`
            : verdict.diagnostics.summary,
      }
    : verdict.diagnostics;

  return {
    ...verdict,
    status: nextStatus,
    label: nextLabel,
    riskTone: nextRiskTone,
    displayLabel: nextDisplayLabel,
    endpoints: updatedEndpoints,
    diagnostics: nextDiagnostics,
  };
}

export interface ScanOrchestratorOptions {
  /** 后端 API 基址（默认空字符串，即同源相对路径 `/api/...`） */
  apiBaseUrl?: string;
  /** 状态每次流式变更时的回调 */
  onUpdate?: (state: FullScanState) => void;
  /** 单项异步探测超时（ms），默认 4500ms（DNS 默认 5000ms，WebRTC 默认 3800ms） */
  probeTimeoutMs?: number;
  webrtcTimeoutMs?: number;
  dnsTimeoutMs?: number;
  /** 后端 /api/whoami 与 /api/ip 请求超时（ms），默认 6000ms */
  apiTimeoutMs?: number;
  /** 自定义 fetch（用于测试或注入） */
  fetchImpl?: typeof fetch;
  /** 自定义存储（用于测试） */
  storage?: StorageLike | null;
  /** 是否覆盖浏览器端环境快照采集（一般仅测试用） */
  collectEnvironmentSnapshot?: () => Promise<BrowserEnvironmentSnapshot>;
  /** 是否覆盖浏览器真实性信号采集（一般仅测试用） */
  collectBrowserSignals?: () => Promise<BrowserAuthenticitySignals>;
  /** 可覆盖各浏览器探针实现（便于单元测试流式编排逻辑） */
  probeRunners?: {
    fastPublicIpv4?: typeof resolveFastPublicIpv4;
    egress?: typeof runEgressProbe;
    webrtc?: typeof runWebRtcProbe;
    dns?: typeof runDnsLeakProbe;
    claude?: typeof probeClaudeRaw;
    chatgpt?: typeof probeChatGptRaw;
    gemini?: typeof probeGeminiRaw;
  };
}

export interface ScanRunOptions {
  refresh?: boolean;
  skipDns?: boolean;
  skipWebRtc?: boolean;
  skipEgress?: boolean;
  skipAi?: boolean;
  egressProfile?: 'home' | 'ai';
  /** 仅真实首页调用方传入。采集结果不进入报告、历史记录或共享缓存。 */
  beginEgressTiming?: (signal: AbortSignal) =>
    ((timing: EgressTiming | undefined, scan: ScanTimingSummary | null | undefined) => void) | undefined;
  /** 分流到独立 Claude 出口时，在轻量 offline 秒出后后台升级为完整情报（仅 /claude 开启） */
  enrichSplitPlatformExit?: boolean;
}

export interface ScanOrchestrator {
  getState(): FullScanState;
  startSelfScan(options?: ScanRunOptions): Promise<FullScanState>;
  lookupIp(ip: string, options?: { refresh?: boolean }): Promise<FullScanState>;
  rescan(options?: ScanRunOptions): Promise<FullScanState>;
  updateCliLinkage(
    platform: AiPlatformKey,
    feedback: CliLinkageFeedback,
  ): FullScanState;
  clearPlatformStability(platform?: AiPlatformKey): FullScanState;
  abort(): void;
}

export function createInitialScanState(
  mode: ScanMode = 'self',
  targetIp: string | null = null,
): FullScanState {
  const initial: ExtendedFullScanState = {
    mode,
    targetIp,
    phase: 'idle',
    progress: 0,
    whoami: null,
    ipReport: null,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: {
      claude: null,
      chatgpt: null,
      gemini: null,
    },
    suggestions: [],
    headline: mode === 'lookup' ? '输入或查询指定 IP 即可生成纯净度报告。' : '',
    historyDiff: null,
    feedbackToken: null,
    browserSignals: null,
    aiAssessments: {},
    platformStability: {},
    extraEgressReports: {},
    secondaryStack: null,
    startedAt: null,
    completedAt: null,
    error: null,
  };
  return initial;
}

export function createScanOrchestrator(
  options: ScanOrchestratorOptions = {},
): ScanOrchestrator {
  const apiBase = (options.apiBaseUrl ?? '').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiTimeoutMs = options.apiTimeoutMs ?? 6000;
  const probeTimeoutMs = options.probeTimeoutMs ?? 4500;
  const webrtcTimeoutMs = options.webrtcTimeoutMs ?? 3800;
  const dnsTimeoutMs = options.dnsTimeoutMs ?? 5000;

  const fastPublicIpRunner = options.probeRunners?.fastPublicIpv4 ?? resolveFastPublicIpv4;
  const egressRunner = options.probeRunners?.egress ?? runEgressProbe;
  const webrtcRunner = options.probeRunners?.webrtc ?? runWebRtcProbe;
  const dnsRunner = options.probeRunners?.dns ?? runDnsLeakProbe;
  const claudeRunner = options.probeRunners?.claude ?? probeClaudeRaw;
  const chatgptRunner = options.probeRunners?.chatgpt ?? probeChatGptRaw;
  const geminiRunner = options.probeRunners?.gemini ?? probeGeminiRaw;
  const envCollector =
    options.collectEnvironmentSnapshot ?? collectBrowserEnvironmentSnapshot;
  const browserSignalsCollector =
    options.collectBrowserSignals ?? collectBrowserAuthenticitySignals;

  let state: FullScanState = createInitialScanState('self', null);
  let activeRunId = 0;
  let activeController: AbortController | null = null;
  let lastExtraEgressReports = new Map<string, IpReport | null>();
  let lastEnvSnapshot: BrowserEnvironmentSnapshot | null = null;
  let lastSelfRunOpts: ScanRunOptions = {};
  let cliLinkageByPlatform: Partial<Record<AiPlatformKey, CliLinkageFeedback>> = {};

  const emit = (next: FullScanState) => {
    state = next;
    options.onUpdate?.(state);
  };

  const abort = () => {
    activeRunId += 1;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const fetchJsonApiWithMeta = async <T>(
    path: string,
    signal: AbortSignal,
    timeoutMs: number = apiTimeoutMs,
  ): Promise<{ data: T | null; status: number | null; timedOutOrAborted: boolean }> => {
    try {
      const { response } = await fetchWithTimeout(
        `${apiBase}${path}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          timeoutMs,
          signal,
        },
        fetchImpl,
      );
      if (!response.ok) {
        return { data: null, status: response.status, timedOutOrAborted: false };
      }
      return {
        data: (await response.json()) as T,
        status: response.status,
        timedOutOrAborted: false,
      };
    } catch (err) {
      const timedOutOrAborted =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      return { data: null, status: null, timedOutOrAborted };
    }
  };

  function failureFor(res: { status: number | null; timedOutOrAborted: boolean }): FullScanState['reportFailure'] {
    if (res.status === 429) return 'rate_limited';
    if (res.timedOutOrAborted) return 'timeout';
    if (res.status === null) return 'network';
    return res.status >= 400 ? 'http' : 'invalid_response';
  }

  const fetchJsonApi = async <T>(
    path: string,
    signal: AbortSignal,
    timeoutMs: number = apiTimeoutMs,
  ): Promise<T | null> => {
    const res = await fetchJsonApiWithMeta<T>(path, signal, timeoutMs);
    return res.data;
  };

  const computeAssessmentForPlatform = (
    platform: AiPlatformKey,
    current: FullScanState,
    extraReports: Map<string, IpReport | null>,
    snapshot: BrowserEnvironmentSnapshot | null,
  ): AiEnvironmentAssessment | null => {
    if (!current.ipReport || current.ipReport.isPrivate) return null;
    const verdict = current.platforms[platform];
    const effectiveIpReport =
      current.mode === 'lookup'
        ? current.ipReport
        : resolveEffectivePlatformIpReport(verdict, current.ipReport, extraReports);

    const effectiveCanonical = canonicalizeTargetIp(
      effectiveIpReport?.ip ?? verdict?.targetIp ?? verdict?.seenIp,
    );
    const siteCanonical = canonicalizeTargetIp(current.ipReport.ip);
    const secondaryIpReports: IpReport[] = [];
    const seenSecondaryIps = new Set<string>();
    if (current.mode === 'self' && verdict?.endpoints?.length) {
      for (const ep of verdict.endpoints) {
        const epCanonical = canonicalizeTargetIp(ep.ip);
        if (
          !epCanonical ||
          epCanonical === effectiveCanonical ||
          seenSecondaryIps.has(epCanonical)
        ) {
          continue;
        }
        const secRep =
          extraReports.get(epCanonical) ??
          (ep.ip ? extraReports.get(ep.ip) : null) ??
          (epCanonical === siteCanonical && !current.ipReport.isPrivate && isPublicIp(current.ipReport.ip)
            ? current.ipReport
            : null);
        if (secRep && !secRep.isPrivate && isPublicIp(secRep.ip)) {
          seenSecondaryIps.add(epCanonical);
          secondaryIpReports.push(secRep);
        }
      }
    }

    let timezoneAlignment = current.environment?.data?.timezoneAlignment ?? null;
    let languageAlignment = current.environment?.data?.languageAlignment ?? null;
    if (current.mode === 'self' && snapshot && verdict?.usesDifferentEgress) {
      const platCountry =
        verdict.seenCountry ?? effectiveIpReport?.geo.primary.countryCode ?? null;
      const platTz = effectiveIpReport?.geo.primary.timezone ?? null;
      if (platTz || platCountry !== current.ipReport.geo.primary.countryCode) {
        timezoneAlignment = compareTimezoneAlignment(
          snapshot.timezone,
          platTz,
          platCountry,
        );
        languageAlignment = compareLanguageAlignment(
          snapshot.languages,
          platCountry,
        );
      }
    }

    return evaluateAiEnvironmentRisk({
      platform,
      mode: current.mode,
      ipReport: effectiveIpReport,
      secondaryIpReports,
      verdict,
      egress: current.mode === 'self' ? current.egress : null,
      webrtc: current.mode === 'self' ? current.webrtc : null,
      dns: current.mode === 'self' ? current.dns : null,
      environment: current.mode === 'self' ? current.environment : null,
      timezoneAlignment: current.mode === 'self' ? timezoneAlignment : null,
      languageAlignment: current.mode === 'self' ? languageAlignment : null,
      browserSignals: current.mode === 'self' ? (current.browserSignals ?? null) : null,
      cliLinkage: current.mode === 'self' ? (cliLinkageByPlatform[platform] ?? null) : null,
      platformStability:
        current.mode === 'self' ? (current.platformStability?.[platform] ?? null) : null,
    });
  };

  /**
   * 仅查指定 IP 模式（/?ip=1.2.3.4）：
   * - 两阶段并发加载：同时请求 `?offline=1` 离线保底与完整在线报告；
   * - 严禁回退裸 `/api/ip`（防止误拉访客本机出口）；
   * - 离线先上屏，已抵达的完整在线不被旧离线覆盖，完整在线超时/429 时保留离线报告并附可重试提示。
   */
  const lookupIp = async (
    rawIp: string,
    runOpts: { refresh?: boolean } = {},
  ): Promise<FullScanState> => {
    const ip = rawIp.trim();
    const parsedCanonicalTarget = canonicalizeTargetIp(ip);
    abort();
    const runId = activeRunId;
    const controller = new AbortController();
    activeController = controller;
    lastExtraEgressReports = new Map();
    lastEnvSnapshot = null;
    cliLinkageByPlatform = {};

    if (!parsedCanonicalTarget || !isValidIp(ip)) {
      const errState: FullScanState = {
        ...createInitialScanState('lookup', ip || null),
        phase: 'error',
        progress: 0,
        startedAt: nowIso(),
        completedAt: nowIso(),
        reportFailure: 'invalid_input',
        headline: 'IP 地址格式不正确',
        error: '请输入合法的公网 IPv4 或 IPv6 地址（例如 1.1.1.1 或 2606:4700:4700::1111）。',
      };
      emit(errState);
      return errState;
    }

    const startedAt = nowIso();
    emit({
      ...createInitialScanState('lookup', parsedCanonicalTarget),
      phase: 'initializing',
      progress: 20,
      startedAt,
      headline: '',
    });

    const isMatchingLookupReport = (rep: IpReport | null): rep is IpReport => {
      if (!rep || typeof rep.ip !== 'string' || !isValidIp(rep.ip)) return false;
      const repCanonical = canonicalizeTargetIp(rep.ip);
      return repCanonical === parsedCanonicalTarget;
    };

    const encoded = encodeURIComponent(parsedCanonicalTarget);
    const querySuffix = runOpts.refresh ? '?refresh=1' : '';

    let offlineReport: IpReport | null = null;
    let fullReportArrived = false;

    const offlineTask = fetchJsonApiWithMeta<IpReport>(
      `/api/ip/${encoded}?offline=1`,
      controller.signal,
    ).then((res) => {
      if (runId !== activeRunId) return;
      if (!isMatchingLookupReport(res.data)) return;
      // 若完整在线结果已先抵达，严禁旧离线响应覆盖
      if (fullReportArrived) return;

      offlineReport = res.data;
      const suggestions = buildPrioritySuggestions({
        ipReport: res.data,
      });
      const headline = buildOverallHeadline({
        ipReport: res.data,
        mode: 'lookup',
        isComplete: false,
      });

      const interimState: ExtendedFullScanState = {
        ...state,
        phase: 'probing',
        progress: 65,
        targetIp: res.data.ip,
        ipReport: res.data,
        feedbackToken: res.data.feedbackToken ?? state.feedbackToken,
        platforms: {
          claude: null,
          chatgpt: null,
          gemini: null,
        },
        suggestions,
        headline,
        browserSignals: null,
        platformStability: {},
        aiAssessments: {},
        secondaryStack: null,
        error: null,
      };
      emit(interimState);
    });

    const onlineTask = fetchJsonApiWithMeta<IpReport>(
      `/api/ip/${encoded}${querySuffix}`,
      controller.signal,
    ).then(async (res) => {
      if (runId !== activeRunId) return;
      if (isMatchingLookupReport(res.data)) {
        fullReportArrived = true;
        const suggestions = buildPrioritySuggestions({
          ipReport: res.data,
        });
        const headline = buildOverallHeadline({
          ipReport: res.data,
          mode: 'lookup',
          isComplete: true,
        });

        const doneState: ExtendedFullScanState = {
          ...state,
          phase: 'complete',
          progress: 100,
          targetIp: res.data.ip,
          ipReport: res.data,
          feedbackToken: res.data.feedbackToken ?? state.feedbackToken,
          platforms: {
            claude: null,
            chatgpt: null,
            gemini: null,
          },
          suggestions,
          headline,
          browserSignals: null,
          platformStability: {},
          aiAssessments: {},
          secondaryStack: null,
          completedAt: nowIso(),
          error: null,
        };
        emit(doneState);
        return;
      }

      // 完整在线结果失败/超时/429 时等待离线保底收口，保留离线报告不上报错页
      await offlineTask;
      if (runId !== activeRunId) return;

      if (offlineReport) {
        const retryNotice =
          res.status === 429
            ? '在线实时核验触发限流（HTTP 429），当前保留离线库基础评估结果，可稍后点击重试。'
            : res.timedOutOrAborted
              ? '在线实时核验超时，当前保留离线库基础评估结果，可点击重试补充在线数据。'
              : '在线实时核验暂不可用，当前保留离线库基础评估结果，可点击重试补充在线数据。';
        const degradedReport: IpReport = {
          ...offlineReport,
          dataFreshness: {
            ...offlineReport.dataFreshness,
            degraded: true,
            degradeReason: retryNotice,
          },
        };
        const suggestions = buildPrioritySuggestions({
          ipReport: degradedReport,
        });
        const headline = buildOverallHeadline({
          ipReport: degradedReport,
          mode: 'lookup',
          isComplete: true,
        });

        const fallbackDoneState: ExtendedFullScanState = {
          ...state,
          phase: 'complete',
          progress: 100,
          targetIp: degradedReport.ip,
          ipReport: degradedReport,
          feedbackToken: degradedReport.feedbackToken ?? state.feedbackToken,
          platforms: {
            claude: null,
            chatgpt: null,
            gemini: null,
          },
          suggestions,
          headline,
          browserSignals: null,
          platformStability: {},
          aiAssessments: {},
          secondaryStack: null,
          completedAt: nowIso(),
          error: retryNotice,
        };
        emit(fallbackDoneState);
        return;
      }

      const failed: ExtendedFullScanState = {
        ...state,
        phase: 'error',
        progress: 100,
        completedAt: nowIso(),
        reportFailure: failureFor(res),
        headline: `无法获取 ${parsedCanonicalTarget} 的检测结果`,
        error:
          res.status === 429
            ? '请求过于频繁（HTTP 429），请稍后点击重试。'
            : '后端 IP 查询接口超时或返回异常，请稍后重试。',
        secondaryStack: null,
      };
      emit(failed);
    });

    await Promise.allSettled([offlineTask, onlineTask]);
    return state;
  };

  /**
   * 首页 / AI 专页自动全检模式（彻底拦截私网 127.0.0.1 + 零 AI 先绿后橙 + 零提前报平安）
   */
  const startSelfScan = async (runOpts: ScanRunOptions = {}): Promise<FullScanState> => {
    abort();
    lastSelfRunOpts = { ...runOpts };
    const skipAi = Boolean(runOpts.skipAi);
    const egressProfile = runOpts.egressProfile ?? (skipAi ? 'home' : 'ai');
    const runId = activeRunId;
    const controller = new AbortController();
    activeController = controller;

    // 独立控制 fastPublicIpv4，一旦生产环境的 /api/whoami 返回公网 IP 立即中止多余竞速
    const fastIpController = new AbortController();
    controller.signal.addEventListener('abort', () => fastIpController.abort(), { once: true });

    const scanStartMs = Date.now();
    const startedAt = new Date(scanStartMs).toISOString();
    const priorHistory: HistoryEntry[] = loadHistory(options.storage);
    const selfRevisitDays = getRevisitDays(priorHistory, scanStartMs);
    const priorPlatformExits: Partial<Record<AiPlatformKey, PlatformPrevExit | null>> = {};
    for (const platform of AI_PLATFORMS) {
      const latest = peekLatestPlatformExit(platform, options.storage);
      priorPlatformExits[platform] = latest
        ? {
            ip: latest.ip,
            countryCode: latest.countryCode,
            countryName: latest.countryName,
            ipType: latest.ipType,
            asn: latest.asn,
            seenAt: latest.lastSeenAt,
          }
        : null;
    }
    let reportFailure: FullScanState['reportFailure'] = 'no_exit';
    let reportArrivedMs: number | null = null;
    const unitDoneAt = new Map<ScanUnitId, number>();
    const markUnitDone = (unit: ScanUnitId) => {
      unitDoneAt.set(unit, Date.now());
    };

    emit({
      ...createInitialScanState('self', null),
      phase: 'initializing',
      progress: 5,
      startedAt,
      selfRevisitDays,
      platformPrevExit: priorPlatformExits,
      cliLinkage: {},
      scanTiming: null,
      headline: '',
    });

    let envSnapshot: BrowserEnvironmentSnapshot | null = null;
    let rawClaude: ClaudeRawProbe | null = null;
    let rawChatGpt: ChatGptRawProbe | null = null;
    let rawGemini: GeminiRawProbe | null = null;

    let resolvedPublicIp: string | null = null;
    let fullReportArrived = false;
    let ipReportLoadingPromise: Promise<void> | null = null;

    // 跨出口独立离线信誉缓存：当某 AI 平台回显了与本站不同的公网 IP B 时，异步查 /api/ip/${B}?offline=1
    const extraEgressReports = new Map<string, IpReport | null>();
    const extraEgressInflight = new Map<string, Promise<void>>();
    const extraEgressFullAttempted = new Set<string>();
    // 双栈同屏副栈离线信誉缓存：当 egress 测出与主报告相反协议族的另一公网 IP 时，请求一次 ?offline=1
    const secondaryStackReports = new Map<string, IpReport | null>();
    const secondaryStackInflight = new Map<string, Promise<void>>();
    lastExtraEgressReports = extraEgressReports;
    lastEnvSnapshot = null;
    cliLinkageByPlatform = {};
    let completionPersisted = false;
    let localRecord: FullScanState['localRecord'];

    const doneUnits = new Set<string>();
    const UNIT_WEIGHTS: Record<string, number> = {
      whoami: 10,
      ipReport: 25,
      environment: 15,
      egress: 15,
      webrtc: 10,
      dns: 10,
      claude: 5,
      chatgpt: 5,
      gemini: 5,
    };
    const activeUnits = ['whoami', 'ipReport', 'environment'];
    if (!runOpts.skipEgress) activeUnits.push('egress');
    if (!runOpts.skipWebRtc) activeUnits.push('webrtc');
    if (!runOpts.skipDns) activeUnits.push('dns');
    if (!skipAi) activeUnits.push('claude', 'chatgpt', 'gemini');
    const totalActiveWeight = activeUnits.reduce((sum, u) => sum + (UNIT_WEIGHTS[u] ?? 0), 0);

    const computeProgress = (isComplete: boolean): number => {
      if (isComplete) return 100;
      if (totalActiveWeight <= 0) return 5;
      let completedWeight = 0;
      for (const unit of activeUnits) {
        if (doneUnits.has(unit)) {
          completedWeight += UNIT_WEIGHTS[unit] ?? 0;
        }
      }
      return Math.min(95, 5 + Math.round((completedWeight / totalActiveWeight) * 90));
    };

    function getKnownHttpExitIpsFrom(current: FullScanState): string[] {
      const ips: string[] = [];
      if (current.ipReport && !current.ipReport.isPrivate && isPublicIp(current.ipReport.ip)) {
        ips.push(current.ipReport.ip);
      } else if (resolvedPublicIp && isPublicIp(resolvedPublicIp)) {
        ips.push(resolvedPublicIp);
      }
      if (current.egress?.data) {
        if (current.egress.data.ipv4 && isPublicIp(current.egress.data.ipv4)) {
          ips.push(current.egress.data.ipv4);
        }
        if (current.egress.data.ipv6 && isPublicIp(current.egress.data.ipv6)) {
          ips.push(current.egress.data.ipv6);
        }
        for (const ep of current.egress.data.endpoints) {
          if (ep.category !== 'china' && ep.ip && isPublicIp(ep.ip)) {
            ips.push(ep.ip);
          }
        }
      }
      return [...new Set(ips)];
    }

    const getKnownHttpExitIps = (): string[] => getKnownHttpExitIpsFrom(state);

    const getPrimaryCountry = (): string | null => {
      return (
        state.ipReport?.geo.primary.countryCode ??
        (state.whoami && !state.whoami.isPrivate ? state.whoami.cfCountry ?? null : null) ??
        state.egress?.data?.endpoints.find((e) => e.id === 'cloudflare')?.country ??
        state.egress?.data?.endpoints.find((e) => e.id === 'claude')?.country ??
        null
      );
    };

    /**
     * 若平台回显出口 B 与本站主出口 A 不同，先发起轻量 /api/ip/${B}?offline=1 秒出离线信誉；
     * 当 upgradeFull=true（仅 /claude 主分流出口）时，后台非阻塞升级一次完整 /api/ip/${B}，
     * 补齐 RDAP / Cloudflare Radar / 在线 DNSBL 等全量证据（失败时保留离线报告不回退）。
     */
    const ensureExtraEgressVerified = (
      seenIp: string | null | undefined,
      primarySiteIp: string | null,
      timeoutMs: number = apiTimeoutMs,
      upgradeFull: boolean = false,
    ): Promise<void> | null => {
      const canonicalSeen = canonicalizeTargetIp(seenIp);
      const canonicalPrimary = canonicalizeTargetIp(primarySiteIp);
      if (!canonicalSeen || !isPublicIp(canonicalSeen)) return null;
      if (!canonicalPrimary || canonicalSeen === canonicalPrimary) return null;

      const triggerFullUpgrade = () => {
        if (!upgradeFull || extraEgressFullAttempted.has(canonicalSeen)) return;
        extraEgressFullAttempted.add(canonicalSeen);
        void fetchJsonApi<IpReport>(
          `/api/ip/${encodeURIComponent(canonicalSeen)}`,
          controller.signal,
          Math.max(apiTimeoutMs, 6500),
        )
          .then((fullRep) => {
            if (runId !== activeRunId) return;
            const repCanonical = canonicalizeTargetIp(fullRep?.ip);
            if (
              fullRep &&
              !fullRep.isPrivate &&
              isPublicIp(fullRep.ip) &&
              repCanonical === canonicalSeen
            ) {
              extraEgressReports.set(canonicalSeen, fullRep);
              // 若主扫描已收口（completionPersisted=true），保持 complete 并仅重算平台评估，绝不退回 probing 或清空评分
              recomputeDerivedAndEmit({}, completionPersisted);
            }
          })
          .catch(() => {
            // 降级保留已有的 offline 报告
          });
      };

      if (extraEgressReports.has(canonicalSeen)) {
        triggerFullUpgrade();
        return null;
      }
      const inflight = extraEgressInflight.get(canonicalSeen);
      if (inflight) return inflight;

      const task = fetchJsonApi<IpReport>(
        `/api/ip/${encodeURIComponent(canonicalSeen)}?offline=1`,
        controller.signal,
        timeoutMs,
      )
        .then((rep) => {
          if (runId !== activeRunId) return;
          const repCanonical = canonicalizeTargetIp(rep?.ip);
          const validRep =
            rep && !rep.isPrivate && isPublicIp(rep.ip) && repCanonical === canonicalSeen
              ? rep
              : null;
          extraEgressReports.set(canonicalSeen, validRep);
          recomputeDerivedAndEmit();
          if (validRep) {
            triggerFullUpgrade();
          }
        })
        .catch(() => {
          if (runId !== activeRunId) return;
          extraEgressReports.set(canonicalSeen, null);
          recomputeDerivedAndEmit();
        })
        .finally(() => {
          extraEgressInflight.delete(canonicalSeen);
        });

      extraEgressInflight.set(canonicalSeen, task);
      return task;
    };

    /**
     * 自检模式双栈副栈轻量核验：
     * 当测得与主报告协议族相反的公网出口（且不同于主 IP）时请求一次 ?offline=1，
     * 仅存入 secondaryStack 展示，绝不修改主报告 feedbackToken、平台归属或本地历史记录。
     */
    const ensureSecondaryStackChecked = (
      candidateIp: string | null | undefined,
      primarySiteIp: string | null,
    ): Promise<void> | null => {
      const canonicalCandidate = canonicalizeTargetIp(candidateIp);
      const canonicalPrimary = canonicalizeTargetIp(primarySiteIp);
      if (!canonicalCandidate || !isPublicIp(canonicalCandidate)) return null;
      if (!canonicalPrimary || canonicalCandidate === canonicalPrimary) return null;
      if (secondaryStackReports.has(canonicalCandidate)) return null;
      const inflight = secondaryStackInflight.get(canonicalCandidate);
      if (inflight) return inflight;

      const task = fetchJsonApi<IpReport>(
        `/api/ip/${encodeURIComponent(canonicalCandidate)}?offline=1`,
        controller.signal,
        Math.min(apiTimeoutMs, 3000),
      )
        .then((rep) => {
          if (runId !== activeRunId) return;
          const repCanonical = canonicalizeTargetIp(rep?.ip);
          const validRep =
            rep && !rep.isPrivate && isPublicIp(rep.ip) && repCanonical === canonicalCandidate
              ? rep
              : null;
          secondaryStackReports.set(canonicalCandidate, validRep);
          recomputeDerivedAndEmit();
        })
        .catch(() => {
          if (runId !== activeRunId) return;
          secondaryStackReports.set(canonicalCandidate, null);
          recomputeDerivedAndEmit();
        })
        .finally(() => {
          secondaryStackInflight.delete(canonicalCandidate);
        });

      secondaryStackInflight.set(canonicalCandidate, task);
      return task;
    };

    const buildPlatformRiskContext = (
      seenIp: string | null,
      next: FullScanState,
    ): RiskOverlayContext => {
      const primarySiteIp =
        next.ipReport && !next.ipReport.isPrivate && isPublicIp(next.ipReport.ip)
          ? next.ipReport.ip
          : null;
      const seenCanonical = canonicalizeTargetIp(seenIp);
      const primaryCanonical = canonicalizeTargetIp(primarySiteIp);

      if (seenCanonical && primaryCanonical && seenCanonical !== primaryCanonical && isPublicIp(seenCanonical)) {
        const extraReport = extraEgressReports.get(seenCanonical) ?? null;
        return {
          ipReport: extraReport,
          primarySiteIp,
          egressReputationVerified: Boolean(extraReport),
          environment: next.environment?.data ?? null,
          webrtc: next.webrtc?.data ?? null,
          dns: next.dns?.data ?? null,
        };
      }

      return {
        ipReport: next.ipReport && !next.ipReport.isPrivate ? next.ipReport : null,
        primarySiteIp,
        egressReputationVerified: Boolean(next.ipReport && !next.ipReport.isPrivate),
        environment: next.environment?.data ?? null,
        webrtc: next.webrtc?.data ?? null,
        dns: next.dns?.data ?? null,
      };
    };

    /**
     * 门控平台结论发布：
     * 1. 真实公网 ipReport 未就绪前，严格返回 null（绝不提前亮绿色）；
     * 2. 跨出口独立核实未落袋前，严格返回 null；
     * 3. 若初步结论为绿色 accessible，但完整在线 ipReport 或 WebRTC / DNS 尚未收口，也保持 null，
     *    彻底杜绝“先绿后橙”翻脸闪烁！若已确定 risky / unsupported / unavailable 则立即发布。
     */
    const computeSafePlatformVerdict = <TRaw>(
      raw: TRaw | null,
      seenIp: string | null,
      evaluator: (r: TRaw, ctx: RiskOverlayContext) => PlatformVerdict,
      next: FullScanState,
      finalize: boolean,
    ): PlatformVerdict | null => {
      if (!raw) return null;

      const primarySiteIp =
        next.ipReport && !next.ipReport.isPrivate && isPublicIp(next.ipReport.ip)
          ? next.ipReport.ip
          : null;

      // 真实公网主报告未就绪前，绝不输出任何平台 verdict
      if (!primarySiteIp || !next.ipReport) return null;

      const seenCanonical = canonicalizeTargetIp(seenIp);
      const primaryCanonical = canonicalizeTargetIp(primarySiteIp);
      const isCrossEgress = Boolean(
        seenCanonical && primaryCanonical && seenCanonical !== primaryCanonical && isPublicIp(seenCanonical),
      );
      if (isCrossEgress && seenCanonical && !extraEgressReports.has(seenCanonical) && !finalize) {
        return null;
      }

      const verdict = evaluator(raw, buildPlatformRiskContext(seenIp, next));

      // 绿色 accessible 仅在所有可能将其翻橙的信号（完整在线报告 + WebRTC + DNS + 环境）收口后一次性发布
      if (verdict.status === 'accessible' && !finalize) {
        const canTrustGreen =
          fullReportArrived &&
          doneUnits.has('webrtc') &&
          doneUnits.has('dns') &&
          doneUnits.has('environment');
        if (!canTrustGreen) {
          return null;
        }
      }

      return verdict;
    };

    const recomputeDerivedAndEmit = (
      patch: Partial<FullScanState> = {},
      finalize = false,
    ) => {
      if (runId !== activeRunId) return;

      let next: FullScanState = {
        ...state,
        ...patch,
      };

      // 绝对防御：绝不允许任何私网/回环 IP 落入 ipReport 或 targetIp
      if (next.ipReport && (next.ipReport.isPrivate || !isPublicIp(next.ipReport.ip))) {
        next = { ...next, ipReport: null };
      }
      if (next.targetIp && !isPublicIp(next.targetIp)) {
        next = { ...next, targetIp: null };
      }

      const exitIps = getKnownHttpExitIpsFrom(next);
      const primarySiteIp =
        next.ipReport && !next.ipReport.isPrivate && isPublicIp(next.ipReport.ip)
          ? next.ipReport.ip
          : null;
      const primaryCountry =
        next.ipReport?.geo.primary.countryCode ??
        (next.whoami && !next.whoami.isPrivate ? next.whoami.cfCountry ?? null : null) ??
        next.egress?.data?.endpoints.find((e) => e.id === 'cloudflare')?.country ??
        next.egress?.data?.endpoints.find((e) => e.id === 'claude')?.country ??
        next.egress?.data?.endpoints.find((e) => e.category !== 'china' && e.country)?.country ??
        null;
      const chinaIp = next.egress?.data?.chinaIp ?? null;

      // 1. 重算 WebRTC（仅在已有公网出口参照或已完成收集后对齐）
      if (next.webrtc?.data) {
        next = {
          ...next,
          webrtc: reevaluateWebRtcProbe(next.webrtc, {
            httpExitIps: exitIps,
            primaryCountry,
            chinaIp,
          }),
        };
      }

      // 2. 重算 DNS
      if (next.dns?.data && primaryCountry) {
        next = {
          ...next,
          dns: reevaluateDnsProbe(next.dns, primaryCountry),
        };
      }

      // 3. 重算本机环境核对
      if (envSnapshot) {
        const envReport = evaluateEnvironment(envSnapshot, {
          ipCountry: primaryCountry,
          ipTimezone: next.ipReport?.geo.primary.timezone ?? null,
          ipReport: next.ipReport,
          webrtc: next.webrtc?.data ?? null,
          dns: next.dns?.data ?? null,
          egress: next.egress?.data ?? null,
          latencyMs: next.environment?.latencyMs ?? 0,
        });
        next = {
          ...next,
          environment: wrapEnvironmentProbeResult(envReport),
        };
      }

      // 3.5. 自检模式双栈副栈轻量评分（不影响主报告 feedbackToken / 平台归属 / 历史记录）
      const secondaryCandidate = primarySiteIp
        ? resolveSecondaryStackFromEgress(primarySiteIp, next.egress?.data)
        : null;
      if (secondaryCandidate && primarySiteIp) {
        void ensureSecondaryStackChecked(secondaryCandidate.ip, primarySiteIp);
      }
      const secondaryCanonical = secondaryCandidate
        ? canonicalizeTargetIp(secondaryCandidate.ip)
        : null;
      const secondaryStack: SecondaryStackInfo | null =
        secondaryCandidate && secondaryCanonical
          ? {
              ip: secondaryCanonical,
              version: secondaryCandidate.version,
              scope: secondaryCandidate.scope,
              source: secondaryCandidate.source,
              report: secondaryStackReports.get(secondaryCanonical) ?? null,
              loading: secondaryStackInflight.has(secondaryCanonical),
            }
          : null;

      if (!skipAi) {
        // 4. 若发现跨出口，按需触发轻量 /api/ip/${B}?offline=1（仅在拿到真实主出口后触发）
        const claudeSeenIp =
          rawClaude?.traceIp ??
          rawClaude?.apiTrace?.ip ??
          rawClaude?.platformTrace?.ip ??
          null;
        const chatgptSeenIp =
          rawChatGpt?.traceIp ??
          rawChatGpt?.apiTrace?.ip ??
          rawChatGpt?.platformTrace?.ip ??
          null;
        if (primarySiteIp) {
          if (claudeSeenIp) {
            ensureExtraEgressVerified(
              claudeSeenIp,
              primarySiteIp,
              apiTimeoutMs,
              Boolean(runOpts.enrichSplitPlatformExit),
            );
          }
          if (chatgptSeenIp) ensureExtraEgressVerified(chatgptSeenIp, primarySiteIp);

          // 次级子域名（api.anthropic.com / platform.claude.com / console.anthropic.com / api.openai.com / platform.openai.com）
          // 若出现与主出口和主 traceIp 均不同的公网 IP，使用快速超时预算独立核实，绝不拖慢主流程
          const secondaryTimeoutMs = Math.min(apiTimeoutMs, 2000);
          const claudeSecondaryIps = collectSecondaryCrossEgressIps(
            [
              rawClaude?.apiTrace?.ip,
              rawClaude?.platformTrace?.ip,
              rawClaude?.consoleTrace?.ip,
            ],
            primarySiteIp,
            claudeSeenIp,
          );
          for (const secIp of claudeSecondaryIps) {
            ensureExtraEgressVerified(secIp, primarySiteIp, secondaryTimeoutMs);
          }
          const chatgptSecondaryIps = collectSecondaryCrossEgressIps(
            [rawChatGpt?.apiTrace?.ip, rawChatGpt?.platformTrace?.ip],
            primarySiteIp,
            chatgptSeenIp,
          );
          for (const secIp of chatgptSecondaryIps) {
            ensureExtraEgressVerified(secIp, primarySiteIp, secondaryTimeoutMs);
          }
        }

        // 5. 门控重算三大 AI 平台标签（杜绝先绿后橙与跨出口错扣）
        const hydrateTrace = <T extends { ip: string | null; country: string | null }>(
          trace: T | null | undefined,
        ): T | null | undefined => {
          if (!trace || trace.country || !trace.ip) return trace;
          const rep = extraEgressReports.get(canonicalizeTargetIp(trace.ip) ?? trace.ip);
          const cc = rep?.geo.primary.countryCode ?? null;
          return cc ? { ...trace, country: cc } : trace;
        };

        const hydratedClaude: ClaudeRawProbe | null = rawClaude
          ? {
              ...rawClaude,
              apiTrace: hydrateTrace(rawClaude.apiTrace),
              platformTrace: hydrateTrace(rawClaude.platformTrace),
              consoleTrace: hydrateTrace(rawClaude.consoleTrace),
            }
          : null;

        const hydratedChatGpt: ChatGptRawProbe | null = rawChatGpt
          ? {
              ...rawChatGpt,
              apiTrace: hydrateTrace(rawChatGpt.apiTrace),
              platformTrace: hydrateTrace(rawChatGpt.platformTrace),
            }
          : null;

        const geminiWithFallback: GeminiRawProbe | null = rawGemini
          ? {
              ...rawGemini,
              seenIp: rawGemini.seenIp ?? primarySiteIp,
              seenCountry: rawGemini.seenCountry ?? primaryCountry,
            }
          : null;

        const claudeVerdict = enrichVerdictWithSecondaryReports(
          computeSafePlatformVerdict(
            hydratedClaude,
            claudeSeenIp,
            evaluateClaudeVerdict,
            next,
            finalize,
          ),
          primarySiteIp,
          extraEgressReports,
          next.ipReport,
        );
        const chatgptVerdict = enrichVerdictWithSecondaryReports(
          computeSafePlatformVerdict(
            hydratedChatGpt,
            chatgptSeenIp,
            evaluateChatGptVerdict,
            next,
            finalize,
          ),
          primarySiteIp,
          extraEgressReports,
          next.ipReport,
        );
        const geminiVerdict = computeSafePlatformVerdict(
          geminiWithFallback,
          geminiWithFallback?.seenIp ?? null,
          evaluateGeminiVerdict,
          next,
          finalize,
        );

        next = {
          ...next,
          platforms: {
            claude: claudeVerdict,
            chatgpt: chatgptVerdict,
            gemini: geminiVerdict,
          },
        };
      } else {
        next = {
          ...next,
          platforms: {
            claude: null,
            chatgpt: null,
            gemini: null,
          },
        };
      }

      // 6. 合并 0–3 条「优先核对」+ 总评（阶段 0 未拿到真实公网 ipReport 时不提前产出假结论）
      const suggestions = next.ipReport
        ? buildPrioritySuggestions({
            ipReport: next.ipReport,
            environmentItems: next.environment?.data?.items ?? [],
            webrtc: next.webrtc?.data ?? null,
            dns: next.dns?.data ?? null,
            egress: next.egress?.data ?? null,
            platforms: skipAi ? { claude: null, chatgpt: null, gemini: null } : next.platforms,
            ipCountry: primaryCountry,
            browserFamily: envSnapshot?.browserFamily,
            osFamily: envSnapshot?.osFamily,
          })
        : [];

      const rawHeadline = buildOverallHeadline({
        ipReport: next.ipReport,
        environment: next.environment?.data ?? null,
        webrtc: next.webrtc?.data ?? null,
        dns: next.dns?.data ?? null,
        egress: next.egress?.data ?? null,
        mode: 'self',
        isComplete: finalize,
      });
      const headline = skipAi
        ? rawHeadline
            .replace(/网络通道与平台连通性/g, '多站分流与本地网络通道')
            .replace(/与平台连通性/g, '及其他网络通道')
            .replace(/平台连通性/g, '多站分流')
        : rawHeadline;

      // 7. 与上次历史对比 diff
      let historyDiff = next.historyDiff;
      if (next.ipReport && !next.ipReport.isPrivate) {
        const previewEntry = createHistoryEntry(next.ipReport, {
          envStatus: next.environment?.status,
          claudeStatus: skipAi ? undefined : next.platforms.claude?.status,
          webrtcHasExtraIp: next.webrtc?.data
            ? next.webrtc.data.leakedIps.length > 0
            : undefined,
          hasSplitEgress: next.egress?.data
            ? next.egress.data.splitRoutingDetected
            : undefined,
          timestamp: next.startedAt ?? nowIso(),
        });
        const baseline = priorHistory.find((h) => (!h.comparisonProfile || h.comparisonProfile === egressProfile) &&
          Date.parse(h.timestamp) < scanStartMs);
        historyDiff = computeHistoryDiff(previewEntry, baseline);
      }

      const phase: FullScanState['phase'] = finalize
        ? 'complete'
        : next.ipReport
          ? 'probing'
          : 'initializing';

      const completedAt = finalize ? (next.completedAt ?? nowIso()) : next.completedAt;

      // 8. 仅在全部通道收口（phase === 'complete'）后一次性记录历史与（若开启 AI）分平台稳定性
      let platformStability: Partial<Record<AiPlatformKey, PlatformStabilitySummary>> = {};
      let aiAssessments: Partial<Record<AiPlatformKey, AiEnvironmentAssessment>> = {};

      if (finalize && next.ipReport && !next.ipReport.isPrivate && isPublicIp(next.ipReport.ip)) {
        const nowMs = Date.now();
        if (!completionPersisted) {
          completionPersisted = true;
          if (!skipAi) {
            for (const platform of AI_PLATFORMS) {
              const verdict = next.platforms[platform];
              const effectiveReport = resolveEffectivePlatformIpReport(
                verdict,
                next.ipReport,
                extraEgressReports,
              );
              const effectiveIp =
                verdict?.targetIp ??
                verdict?.seenIp ??
                (verdict?.usesDifferentEgress ? null : next.ipReport.ip);
              if (effectiveIp && isPublicIp(effectiveIp)) {
                const exitCountry =
                  verdict?.seenCountry ?? effectiveReport?.geo.primary.countryCode ?? null;
                recordPlatformExit(
                  platform,
                  {
                    ip: effectiveIp,
                    countryCode: exitCountry,
                    countryName:
                      effectiveReport?.geo.primary.countryName ??
                      (exitCountry ? countryCodeToZh(exitCountry) : null),
                    ipType: effectiveReport?.ipType ?? null,
                    asn: effectiveReport?.asn.asn ?? null,
                  },
                  nowMs,
                  options.storage,
                );
              }
            }
          }

          localRecord = fullReportArrived
            ? recordCompletedScan({ ...next, phase, completedAt }, egressProfile, options.storage)
            : { status: 'incomplete' };
        }

        if (!skipAi) {
          for (const platform of AI_PLATFORMS) {
            const verdict = next.platforms[platform];
            const effectiveReport = resolveEffectivePlatformIpReport(
              verdict,
              next.ipReport,
              extraEgressReports,
            );
            const isDc = Boolean(
              effectiveReport &&
                (effectiveReport.ipType === 'datacenter' ||
                  effectiveReport.flags.isDatacenter),
            );
            platformStability[platform] = readPlatformStability(
              platform,
              isDc,
              nowMs,
              options.storage,
            );
          }

          const stateForAssessment: FullScanState = {
            ...next,
            phase,
            platformStability,
          };
          for (const platform of AI_PLATFORMS) {
            const assessment = computeAssessmentForPlatform(
              platform,
              stateForAssessment,
              extraEgressReports,
              envSnapshot,
            );
            if (assessment) {
              aiAssessments[platform] = assessment;
            }
          }
        }
      }

      let scanTiming: ScanTimingSummary | null = next.scanTiming ?? null;
      if (finalize && !scanTiming) {
        let lastUnit: ScanUnitId = 'ip_report';
        let latestDoneAt = -1;
        for (const [unit, ts] of unitDoneAt.entries()) {
          if (ts >= latestDoneAt) {
            latestDoneAt = ts;
            lastUnit = unit;
          }
        }
        scanTiming = {
          totalMs: Math.max(0, Date.now() - scanStartMs),
          reportMs: reportArrivedMs,
          lastUnit,
        };
      }

      next = {
        ...next,
        phase,
        localRecord,
        progress: computeProgress(finalize),
        suggestions,
        headline,
        historyDiff,
        platformStability,
        platformPrevExit: priorPlatformExits,
        cliLinkage: { ...cliLinkageByPlatform },
        scanTiming,
        aiAssessments,
        extraEgressReports: Object.fromEntries(extraEgressReports),
        completedAt,
      };
      (next as ExtendedFullScanState).secondaryStack = secondaryStack;

      emit(next);
    };

    const refreshSuffix = runOpts.refresh ? '?refresh=1' : '';
    const selfFullSuffix = runOpts.refresh ? '?refresh=1&mode=self' : '?mode=self';

    /**
     * 仅针对已验证的真实公网 IP 启动两阶段加载：
     * - 极速离线首屏：GET /api/ip/${publicIp}?offline=1（~10ms 立即给出真实类型/黑名单/分数）
     * - 完整在线融合：GET /api/ip/${publicIp}${refreshSuffix}（补齐多库地理与实时 DNSBL，绝不被慢速离线响应覆盖）
     */
    const triggerPublicIpReportLoad = (
      publicIp: string,
      allowBareFallback = false,
    ): Promise<void> => {
      if (!isPublicIp(publicIp)) return Promise.resolve();
      if (ipReportLoadingPromise) return ipReportLoadingPromise;

      resolvedPublicIp = publicIp;
      fastIpController.abort();

      const encoded = encodeURIComponent(publicIp);

      const offlineTask = fetchJsonApi<IpReport>(
        `/api/ip/${encoded}?offline=1`,
        controller.signal,
      ).then((rep) => {
        if (runId !== activeRunId) return;
        if (!rep || rep.isPrivate || !isPublicIp(rep.ip)) return;
        // 若完整在线报告已先返回，绝不用离线报告回退覆盖
        if (fullReportArrived) return;
        if (reportArrivedMs === null) {
          reportArrivedMs = Math.max(0, Date.now() - scanStartMs);
        }
        recomputeDerivedAndEmit({
          ipReport: rep,
          targetIp: rep.ip,
          feedbackToken: rep.feedbackToken ?? state.feedbackToken,
        });
      });

      const fullTask = fetchJsonApiWithMeta<IpReport>(
        `/api/ip/${encoded}${selfFullSuffix}`,
        controller.signal,
      )
        .then(async (res) => {
          if (runId !== activeRunId) return;
          const rep = res.data;
          if (rep && !rep.isPrivate && isPublicIp(rep.ip)) {
            fullReportArrived = true;
            if (reportArrivedMs === null) {
              reportArrivedMs = Math.max(0, Date.now() - scanStartMs);
            }
            doneUnits.add('ipReport');
            markUnitDone('ip_report');
            recomputeDerivedAndEmit({
              ipReport: rep,
              targetIp: rep.ip,
              feedbackToken: rep.feedbackToken ?? state.feedbackToken,
            });
            return;
          }
          reportFailure = failureFor(res);
          // 仅在 whoami 已确认公网时才允许兼容回退 /api/ip（绝不在本地 127.0.0.1 时调用裸 /api/ip！）
          if (allowBareFallback) {
            const bareRep = await fetchJsonApi<IpReport>(
              `/api/ip${refreshSuffix}`,
              controller.signal,
            );
            if (
              runId === activeRunId &&
              bareRep &&
              !bareRep.isPrivate &&
              isPublicIp(bareRep.ip)
            ) {
              fullReportArrived = true;
              if (reportArrivedMs === null) {
                reportArrivedMs = Math.max(0, Date.now() - scanStartMs);
              }
              doneUnits.add('ipReport');
              markUnitDone('ip_report');
              recomputeDerivedAndEmit({
                ipReport: bareRep,
                targetIp: bareRep.ip,
                feedbackToken: bareRep.feedbackToken ?? state.feedbackToken,
              });
              return;
            }
          }
          doneUnits.add('ipReport');
          markUnitDone('ip_report');
          recomputeDerivedAndEmit();
        })
        .catch(() => {
          doneUnits.add('ipReport');
          markUnitDone('ip_report');
          recomputeDerivedAndEmit();
        });

      ipReportLoadingPromise = Promise.allSettled([offlineTask, fullTask]).then(() => undefined);
      return ipReportLoadingPromise;
    };

    // ========================================================================
    // 并发启动：/api/whoami + 极速公网 IPv4 竞速（同步起跑）+ 全部浏览器探针
    // ========================================================================

    // 同步起跑极速公网 IPv4 竞速（若 production whoami 50ms 返回公网 IP 会立即 abort，零浪费；
    // 若本地/反代 whoami 返回 127.0.0.1，直接零等待接力！）
    const fastPublicIpTask = fastPublicIpRunner({
      timeoutMs: probeTimeoutMs,
      fetchImpl,
      signal: fastIpController.signal,
    }).catch(() => null);

    // A: /api/whoami -> 严禁把私网/回环 IP 送进 /api/ip！
    const identityAndIpTask = (async () => {
      const whoami = await fetchJsonApi<WhoamiResponse>('/api/whoami', controller.signal);
      doneUnits.add('whoami');
      markUnitDone('whoami');
      if (runId !== activeRunId) return;

      const whoamiIsPublic = Boolean(whoami && !whoami.isPrivate && isPublicIp(whoami.ip));

      if (whoami && whoamiIsPublic) {
        recomputeDerivedAndEmit({ whoami });
        await triggerPublicIpReportLoad(whoami.ip, true);
        return;
      }

      // 私网/回环（如 127.0.0.1 / ::1）或 whoami 失败：绝不把私网 IP 当作出口，立刻接上极速公网 IPv4 竞速！
      if (whoami) {
        recomputeDerivedAndEmit({
          whoami: { ...whoami, isPrivate: true },
        });
      }

      const fastRes = await fastPublicIpTask;
      if (runId !== activeRunId) return;

      if (fastRes && isPublicIp(fastRes.ip)) {
        await triggerPublicIpReportLoad(fastRes.ip, false);
      }
    })();

    // B1: 本地浏览器环境快照
    const envTask = (async () => {
      const t0 = Date.now();
      try {
        envSnapshot = await envCollector();
        lastEnvSnapshot = envSnapshot;
      } catch {
        envSnapshot = null;
        lastEnvSnapshot = null;
      }
      doneUnits.add('environment');
      markUnitDone('environment');
      if (runId !== activeRunId) return;
      if (envSnapshot) {
        const envReport = evaluateEnvironment(envSnapshot, {
          ipCountry: getPrimaryCountry(),
          ipTimezone: state.ipReport?.geo.primary.timezone ?? null,
          ipReport: state.ipReport,
          latencyMs: Date.now() - t0,
        });
        recomputeDerivedAndEmit({
          environment: wrapEnvironmentProbeResult(envReport),
        });
      } else {
        recomputeDerivedAndEmit();
      }
    })();

    // B1.5: 浏览器真实性与指纹自洽信号（纯本地异步采集，内置 300ms 超时保护）
    const browserSignalsTask = (async () => {
      try {
        const signals = await browserSignalsCollector();
        doneUnits.add('browserSignals');
        markUnitDone('browser_signals');
        if (runId !== activeRunId) return;
        recomputeDerivedAndEmit({ browserSignals: signals });
      } catch {
        doneUnits.add('browserSignals');
        markUnitDone('browser_signals');
        if (runId !== activeRunId) return;
        recomputeDerivedAndEmit();
      }
    })();

    let egressTiming: EgressTiming | undefined;
    let finishTiming: ReturnType<NonNullable<ScanRunOptions['beginEgressTiming']>>;
    if (!runOpts.skipEgress && skipAi && egressProfile === 'home') {
      try {
        finishTiming = runOpts.beginEgressTiming?.(controller.signal);
      } catch {
        // 统计不可用时照常检测。
      }
    }

    // B2: 双栈域名出口 + 多站分流测试（同时也作为极速公网竞速失败时的第二道兜底）
    const egressTask = runOpts.skipEgress
      ? Promise.resolve()
      : egressRunner({
          timeoutMs: probeTimeoutMs,
          egressProfile,
          measureTasks: Boolean(finishTiming),
          onProgress: (partial) => {
            if (runId !== activeRunId) return;
            recomputeDerivedAndEmit({ egress: partial });
          },
          fetchImpl,
          signal: controller.signal,
        })
          .then(async (bundle) => {
            doneUnits.add('egress');
            markUnitDone('egress');
            if (runId !== activeRunId) return;
            egressTiming = bundle.timing;
            recomputeDerivedAndEmit({ egress: bundle.probe });

            // 多站检测可能先结束。它只做最后兜底，不能抢先锁定另一个分流出口的报告和历史。
            if (resolvedPublicIp) return;
            await identityAndIpTask;
            if (runId !== activeRunId || resolvedPublicIp) return;

            const fallbackPublicIp =
              (bundle.probe.data?.ipv4 && isPublicIp(bundle.probe.data.ipv4)
                ? bundle.probe.data.ipv4
                : null) ??
              bundle.probe.data?.endpoints.find(
                (ep) => ep.category !== 'china' && ep.ip && isPublicIp(ep.ip),
              )?.ip ??
              (bundle.probe.data?.chinaIp && isPublicIp(bundle.probe.data.chinaIp)
                ? bundle.probe.data.chinaIp
                : null);

            if (fallbackPublicIp) {
              await triggerPublicIpReportLoad(fallbackPublicIp, false);
            }
          })
          .catch(() => {
            doneUnits.add('egress');
            markUnitDone('egress');
            recomputeDerivedAndEmit();
          });

    // B3: WebRTC 国内外 STUN 对比
    const webrtcTask = runOpts.skipWebRtc
      ? Promise.resolve()
      : webrtcRunner({
          timeoutMs: webrtcTimeoutMs,
          context: {
            httpExitIps: getKnownHttpExitIps(),
            primaryCountry: getPrimaryCountry(),
            chinaIp: state.egress?.data?.chinaIp ?? null,
          },
        })
          .then((result) => {
            doneUnits.add('webrtc');
            markUnitDone('webrtc');
            if (runId !== activeRunId) return;
            recomputeDerivedAndEmit({ webrtc: result });
          })
          .catch(() => {
            doneUnits.add('webrtc');
            markUnitDone('webrtc');
            recomputeDerivedAndEmit();
          });

    // B4: DNS 解析服务商探测
    const dnsTask = runOpts.skipDns
      ? Promise.resolve()
      : dnsRunner({
          exitCountry: getPrimaryCountry(),
          timeoutMs: dnsTimeoutMs,
          fetchImpl,
          signal: controller.signal,
        })
          .then((result) => {
            doneUnits.add('dns');
            markUnitDone('dns');
            if (runId !== activeRunId) return;
            recomputeDerivedAndEmit({ dns: result });
          })
          .catch(() => {
            doneUnits.add('dns');
            markUnitDone('dns');
            recomputeDerivedAndEmit();
          });

    // B5: 三大 AI 平台并发探测（首页 skipAi=true 时彻底跳过，零 AI 域名请求）
    const claudeTask = skipAi
      ? Promise.resolve()
      : claudeRunner({
          timeoutMs: probeTimeoutMs,
          fetchImpl,
          signal: controller.signal,
        })
          .then((raw) => {
            rawClaude = raw;
            doneUnits.add('claude');
            markUnitDone('claude');
            recomputeDerivedAndEmit();
          })
          .catch(() => {
            doneUnits.add('claude');
            markUnitDone('claude');
            recomputeDerivedAndEmit();
          });

    const chatgptTask = skipAi
      ? Promise.resolve()
      : chatgptRunner({
          timeoutMs: probeTimeoutMs,
          fetchImpl,
          signal: controller.signal,
        })
          .then((raw) => {
            rawChatGpt = raw;
            doneUnits.add('chatgpt');
            markUnitDone('chatgpt');
            recomputeDerivedAndEmit();
          })
          .catch(() => {
            doneUnits.add('chatgpt');
            markUnitDone('chatgpt');
            recomputeDerivedAndEmit();
          });

    const geminiTask = skipAi
      ? Promise.resolve()
      : geminiRunner({
          timeoutMs: probeTimeoutMs,
          fetchImpl,
          signal: controller.signal,
          fallbackIp: state.ipReport?.ip ?? null,
          fallbackCountry: getPrimaryCountry(),
        })
          .then((raw) => {
            rawGemini = raw;
            doneUnits.add('gemini');
            markUnitDone('gemini');
            recomputeDerivedAndEmit();
          })
          .catch(() => {
            doneUnits.add('gemini');
            markUnitDone('gemini');
            recomputeDerivedAndEmit();
          });

    await Promise.allSettled([
      identityAndIpTask,
      envTask,
      browserSignalsTask,
      egressTask,
      webrtcTask,
      dnsTask,
      claudeTask,
      chatgptTask,
      geminiTask,
    ]);

    // 确保由 egress 兜底触发的 ipReport 加载、跨出口独立核实与双栈副栈轻量核验全部收口
    if (ipReportLoadingPromise && runId === activeRunId) {
      await ipReportLoadingPromise;
    }
    if (extraEgressInflight.size > 0 && runId === activeRunId) {
      await Promise.allSettled([...extraEgressInflight.values()]);
      markUnitDone('extra_egress');
    }
    if (secondaryStackInflight.size > 0 && runId === activeRunId) {
      await Promise.allSettled([...secondaryStackInflight.values()]);
      markUnitDone('extra_egress');
    }

    if (runId !== activeRunId) return state;

    // 若 /api/whoami 为私网且全部浏览器端公网出口探测均失败 -> 友好进入 phase='error'，绝不渲染 127.0.0.1 假报告！
    if (!state.ipReport || state.ipReport.isPrivate || !isPublicIp(state.ipReport.ip)) {
      const errState: FullScanState = {
        ...state,
        phase: 'error',
        progress: 100,
        targetIp: null,
        ipReport: null,
        platforms: { claude: null, chatgpt: null, gemini: null },
        platformStability: {},
        aiAssessments: {},
        suggestions: [],
        reportFailure,
        headline: '暂时未能识别公网出口 IP',
        error: '暂时未能识别公网出口 IP，请检查网络连接或直接输入指定 IP 查询。',
        completedAt: nowIso(),
      };
      emit(errState);
      return errState;
    }

    const completedAt = nowIso();
    recomputeDerivedAndEmit({ completedAt }, true);
    if (runId === activeRunId) {
      try {
        finishTiming?.(egressTiming, state.scanTiming);
      } catch {
        // 观测回调不影响已经交付的结果。
      }
    }

    return state;
  };

  const updateCliLinkage = (
    platform: AiPlatformKey,
    feedback: CliLinkageFeedback,
  ): FullScanState => {
    cliLinkageByPlatform = {
      ...cliLinkageByPlatform,
      [platform]: feedback,
    };
    const nextCliLinkage: Partial<Record<AiPlatformKey, CliLinkageFeedback>> = {
      ...(state.cliLinkage ?? {}),
      [platform]: feedback,
    };
    if (state.mode === 'lookup') {
      return state;
    }
    if (!state.ipReport || state.phase !== 'complete') {
      const next: FullScanState = {
        ...state,
        cliLinkage: nextCliLinkage,
      };
      emit(next);
      return next;
    }
    const updated = computeAssessmentForPlatform(
      platform,
      state,
      lastExtraEgressReports,
      lastEnvSnapshot,
    );
    const next: FullScanState = {
      ...state,
      cliLinkage: nextCliLinkage,
      ...(updated
        ? {
            aiAssessments: {
              ...(state.aiAssessments ?? {}),
              [platform]: updated,
            },
          }
        : {}),
    };
    emit(next);
    return next;
  };

  const clearPlatformStability = (platform?: AiPlatformKey): FullScanState => {
    if (state.mode === 'lookup') return state;
    clearPlatformHistory(platform, options.storage);
    const targets: readonly AiPlatformKey[] = platform ? [platform] : AI_PLATFORMS;
    const nextStability: Partial<Record<AiPlatformKey, PlatformStabilitySummary>> = {
      ...(state.platformStability ?? {}),
    };
    const nextPrevExit: Partial<Record<AiPlatformKey, PlatformPrevExit | null>> = {
      ...(state.platformPrevExit ?? {}),
    };
    for (const p of targets) {
      const verdict = state.platforms[p];
      const effectiveReport = resolveEffectivePlatformIpReport(
        verdict,
        state.ipReport,
        lastExtraEgressReports,
      );
      const isDc = Boolean(
        effectiveReport &&
          (effectiveReport.ipType === 'datacenter' || effectiveReport.flags.isDatacenter),
      );
      nextStability[p] = readPlatformStability(p, isDc, Date.now(), options.storage);
      nextPrevExit[p] = null;
    }

    let next: FullScanState = {
      ...state,
      platformStability: nextStability,
      platformPrevExit: nextPrevExit,
    };

    if (state.ipReport && state.phase === 'complete') {
      const nextAssessments: Partial<Record<AiPlatformKey, AiEnvironmentAssessment>> = {
        ...(state.aiAssessments ?? {}),
      };
      for (const p of targets) {
        const updated = computeAssessmentForPlatform(
          p,
          next,
          lastExtraEgressReports,
          lastEnvSnapshot,
        );
        if (updated) {
          nextAssessments[p] = updated;
        }
      }
      next = {
        ...next,
        aiAssessments: nextAssessments,
      };
    }

    emit(next);
    return next;
  };

  const rescan = async (runOpts: ScanRunOptions = {}): Promise<FullScanState> => {
    if (state.mode === 'lookup' && state.targetIp) {
      return lookupIp(state.targetIp, { refresh: runOpts.refresh ?? true });
    }
    return startSelfScan({ ...lastSelfRunOpts, ...runOpts, refresh: runOpts.refresh ?? true });
  };

  return {
    getState: () => state,
    startSelfScan,
    lookupIp,
    rescan,
    updateCliLinkage,
    clearPlatformStability,
    abort,
  };
}

export type { ProbeResult };
