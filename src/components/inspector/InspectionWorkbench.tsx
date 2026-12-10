'use client';

import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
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
  Terminal,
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
import { useUi } from '@/components/layout/ToastProvider';
import { BookmarkBanner } from '@/components/ui/BookmarkBanner';
import { ChecklistSection, type ProbeChannelStep } from '@/components/ui/ChecklistSection';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { ExportActions } from '@/components/ui/ExportActions';
import { PlatformStatusRow } from '@/components/ui/PlatformStatusRow';
import { PrecisionGauge } from '@/components/ui/PrecisionGauge';
import { VerdictHeadline } from '@/components/ui/VerdictHeadline';
import {
  bucketFirstPaintMs,
  bucketRevisitDays,
  bucketScanLatencyMs,
  resolveAnalyticsPage,
  trackEvent,
} from '@/lib/analytics/client';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  getIpTypeTone,
  getTierMeta,
  isPrivateOrLoopbackIp,
  isValidIpInput,
  maskIpsInText,
  parseUserTargetInput,
} from '@/components/ui/theme-tokens';
import type { ExtendedFullScanState, ExtendedIpReport } from '@/lib/probes/orchestrator';
import { useIpqcScan } from '@/lib/probes/use-ipqc-scan';
import { extractConciseScoreTags } from '@/lib/scoring/engine';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';
import type {
  AiPlatformKey,
  CliLinkageFeedback,
  FeedbackPlatform,
  FullScanState,
  IpReport,
  PlatformId,
} from '@/types/ipqc';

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
  onOpenCliModal: () => void;
  onRetest: () => void;
  onUpdateCliLinkage?: (platform: AiPlatformKey, feedback: CliLinkageFeedback) => void;
  onClearPlatformStability?: (platform?: AiPlatformKey) => void;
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
}

type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

const SSR_PLATFORM_LINKS: Array<{ id: PlatformId; name: string; href: string }> = [
  { id: 'claude', name: 'Claude', href: '/claude' },
  { id: 'chatgpt', name: 'ChatGPT', href: '/chatgpt' },
  { id: 'gemini', name: 'Gemini', href: '/gemini' },
];

const SSR_SCALE_TICKS = ['100', '90', '80', '65', '50', '30', '0'] as const;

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
}: InspectionWorkbenchProps) {
  const router = useRouter();
  const pathname = usePathname() || '/';
  const { openHistory, bumpHistory, showToast } = useUi();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const scanOptions = useMemo(
    () =>
      focusPlatform
        ? { skipAi: false, egressProfile: 'ai' as const }
        : { skipAi: true, egressProfile: 'home' as const },
    [focusPlatform],
  );

  const {
    state,
    history,
    revisitMetrics,
    startSelfScan,
    lookupIp,
    rescan,
    updateCliLinkage,
    clearPlatformStability,
  } = useIpqcScan({
    initialLookupIp,
    autoStart: true,
    scanOptions,
  });

  const analyticsPage = resolveAnalyticsPage(pathname);
  const firstPaintTrackedRef = useRef<string | null>(null);
  const completedTrackedRef = useRef<string | null>(null);
  const errorTrackedRef = useRef<string | null>(null);
  const urlLookupTrackedRef = useRef<string | null>(null);

  const [mounted, setMounted] = useState(false);
  const [searchOpen, setSearchOpen] = useState(Boolean(initialLookupIp));
  const [searchInput, setSearchInput] = useState(initialLookupIp ?? '');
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
  const [shakeKey, setShakeKey] = useState(0);
  const [maskIp, setMaskIp] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [cliModalOpen, setCliModalOpen] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(!collapseDetailsByDefault);

  useEffect(() => {
    setMounted(true);
    return () => {
      resolveAbortRef.current?.abort();
    };
  }, []);

  const isLookup = state.mode === 'lookup';
  const isScanning =
    state.phase === 'idle' || state.phase === 'initializing' || state.phase === 'probing';

  // Defense-in-depth private/loopback guard: NEVER flash 127.0.0.1 / ::1 as a real exit report in self mode
  const rawReport = state.ipReport;
  const report: IpReport | null =
    !isLookup && rawReport && isPrivateOrLoopbackIp(rawReport.ip) ? null : rawReport;
  const hasRealIpReport = Boolean(report);

  const isStage0 = !report && state.phase !== 'error';
  const isStageError = state.phase === 'error' && !report;

  // Keep input and expanded state in sync when URL query changes or when Stage 3 error hits
  useEffect(() => {
    setSearchInput(initialLookupIp ?? '');
    if (initialLookupIp) {
      setSearchOpen(true);
      setResolvedDomainInfo((prev) =>
        prev && prev.ips.includes(initialLookupIp)
          ? { ...prev, activeIp: initialLookupIp }
          : null,
      );
    } else {
      setResolvedDomainInfo(null);
    }
  }, [initialLookupIp]);

  useEffect(() => {
    if (isStageError && showSearchBar) {
      setSearchOpen(true);
    }
  }, [isStageError, showSearchBar]);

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

  useEffect(() => {
    if (!hasRealIpReport || !state.startedAt || firstPaintTrackedRef.current === state.startedAt) {
      return;
    }
    firstPaintTrackedRef.current = state.startedAt;
    const startedMs = Date.parse(state.startedAt);
    const elapsed = Number.isNaN(startedMs) ? -1 : Date.now() - startedMs;
    trackEvent('scan_first_paint', {
      page: analyticsPage,
      mode: state.mode,
      first_paint_bucket: bucketFirstPaintMs(elapsed),
    });
  }, [hasRealIpReport, state.startedAt, state.mode, analyticsPage]);

  useEffect(() => {
    if (
      state.phase !== 'complete' ||
      !report ||
      !state.startedAt ||
      completedTrackedRef.current === state.startedAt
    ) {
      return;
    }
    completedTrackedRef.current = state.startedAt;
    const startedMs = Date.parse(state.startedAt);
    const completedMs = state.completedAt ? Date.parse(state.completedAt) : Date.now();
    const elapsed =
      Number.isNaN(startedMs) || Number.isNaN(completedMs) ? -1 : completedMs - startedMs;
    const hasUnavailable = focusPlatform
      ? (['claude', 'chatgpt', 'gemini'] as const).some(
          (id) => state.platforms[id]?.status === 'unavailable',
        )
      : undefined;
    trackEvent(
      'scan_completed',
      {
        page: analyticsPage,
        mode: state.mode,
        score_grade: report.score.grade,
        ip_type: report.ipType,
        ip_type_reason: report.ipTypeReasonCode ?? 'unknown',
        ptr_status: report.ptr?.status ?? 'not_queried',
        has_split_egress: Boolean(state.egress?.data?.splitRoutingDetected),
        ...(hasUnavailable !== undefined ? { has_unavailable: hasUnavailable } : {}),
        latency_bucket: bucketScanLatencyMs(elapsed),
        revisit_bucket: bucketRevisitDays(revisitMetrics.days_since_last),
      },
      { includeFirstTouch: true },
    );
  }, [
    state.phase,
    state.startedAt,
    state.completedAt,
    state.mode,
    state.egress?.data?.splitRoutingDetected,
    state.platforms,
    report,
    revisitMetrics.days_since_last,
    analyticsPage,
    focusPlatform,
  ]);

  useEffect(() => {
    if (state.phase !== 'error' || !state.startedAt || errorTrackedRef.current === state.startedAt) {
      return;
    }
    errorTrackedRef.current = state.startedAt;
    trackEvent('scan_error', {
      page: analyticsPage,
      mode: state.mode,
      stage: !report ? 'ip_report' : 'probes',
    });
  }, [state.phase, state.startedAt, state.mode, report, analyticsPage]);

  // Escape closes CLI modal
  useEffect(() => {
    if (!cliModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCliModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cliModalOpen]);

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
  const displayIpText = formatDisplayIp(displayIpRaw, maskIp);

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

  // Safe transitional headline: NEVER claim "未见明显异常" before scan completes!
  const effectiveHeadline = useMemo(() => {
    if (!report) return '';
    if (isScanning) {
      const raw = (state.headline || '').trim();
      if (raw && !/未见明显异常|无需特别处理/.test(raw)) {
        return !focusPlatform
          ? raw
              .replace(/网络通道与平台连通性/g, '多站分流与本地网络通道')
              .replace(/与平台连通性/g, '及其他网络通道')
          : raw;
      }
      const tail = focusPlatform
        ? '网络通道与平台连通性'
        : '多站分流与本地网络通道';
      return report.score.insufficientEvidence
        ? `已识别公网出口，正在核验其余${focusPlatform ? tail : '网络通道'}…`
        : `该地址属于${report.ipTypeLabel}（纯净度 ${report.score.value ?? '—'} 分 · ${report.score.label}）；正在核验${tail}…`;
    }
    return state.headline;
  }, [report, isScanning, state.headline, focusPlatform]);

  // Humanized, unified core facts table (left column — ONLY populated once real IP report is ready)
  const facts = useMemo(() => {
    if (!report) return [];
    const list: Array<{ k: string; v: string; tone: Tone; hint?: string; subtext?: string }> = [];

    const fallbackTypeSource = [report.flags.cloudProvider, report.ipTypeSource]
      .filter(Boolean)
      .join(' · ');
    const visibleTypeRationale = report.ipTypeEvidence
      ? maskIpsInText(report.ipTypeEvidence, maskIp)
      : fallbackTypeSource;

    list.push({
      k: '网络类型',
      v: report.ipTypeLabel,
      tone: getIpTypeTone(report.ipType, report.ipTypeReasonCode),
      hint: fallbackTypeSource || undefined,
      subtext: visibleTypeRationale || undefined,
    });

    const nc = report.nativeCheck;
    const regName = nc.registeredCountry ? countryCodeToZhName(nc.registeredCountry) : null;
    const locName = nc.locatedCountry ? countryCodeToZhName(nc.locatedCountry) : null;
    list.push({
      k: '归属登记',
      v:
        nc.status === 'native'
          ? locName
            ? `登记与定位一致（${locName}）`
            : '登记与定位一致'
          : nc.status === 'broadcast'
            ? regName && locName
              ? `登记在 ${regName} · 定位在 ${locName}`
              : '跨区广播地址'
            : '暂无法核对登记国',
      tone: nc.status === 'native' ? 'ok' : nc.status === 'broadcast' ? 'warn' : 'neutral',
      hint: nc.note,
    });

    const blHitCount =
      typeof report.flags.blacklistHitCount === 'number'
        ? report.flags.blacklistHitCount
        : (report.flags.ipsumHits > 0 ? 1 : 0) + (report.flags.inBitwire ? 1 : 0);
    const blSummary =
      blHitCount > 0
        ? report.flags.blacklistSummary ||
          (report.flags.ipsumHits > 0
            ? `IPsum 命中 ${report.flags.ipsumHits} 源`
            : '命中黑名单')
        : '本次查询名单未见命中';
    list.push({
      k: '黑名单',
      v: blSummary,
      tone: blHitCount > 0 ? 'bad' : 'ok',
    });

    const extReport = report as ExtendedIpReport;
    if (
      extReport.subleaseInfo &&
      (extReport.subleaseInfo.status === 'subleased_hosting' ||
        extReport.subleaseInfo.status === 'subleased_org' ||
        extReport.flags.isSubleased)
    ) {
      list.push({
        k: '网段外租信号',
        v: extReport.subleaseInfo.label || '运营商子段外租托管（伪双 ISP）',
        tone: extReport.subleaseInfo.status === 'subleased_hosting' ? 'bad' : 'warn',
        subtext: extReport.subleaseInfo.evidence
          ? maskIpsInText(extReport.subleaseInfo.evidence, maskIp)
          : undefined,
      });
    }

    const anonSignals: string[] = [];
    if (extReport.flags.isTor) anonSignals.push('Tor 出口');
    if (extReport.flags.isWarp) anonSignals.push('Cloudflare WARP 出口');
    if (extReport.flags.isResidentialProxy) anonSignals.push('商业住宅代理信号');
    if (extReport.flags.isVpn) {
      anonSignals.push(
        extReport.flags.vpnProvider ? `VPN · ${extReport.flags.vpnProvider}` : '商业 VPN',
      );
    }
    if (
      extReport.flags.isProxy &&
      !extReport.flags.isWarp &&
      !extReport.flags.isResidentialProxy
    ) {
      anonSignals.push('确认代理');
    }

    list.push(
      anonSignals.length > 0
        ? { k: '匿名网络', v: anonSignals.join(' · '), tone: 'bad' }
        : extReport.flags.isRelay
          ? { k: '匿名网络', v: 'Apple 私密转发', tone: 'neutral' }
          : { k: '匿名网络', v: '未发现 Tor / VPN', tone: 'ok' },
    );

    if (extReport.externalConsensus && extReport.externalConsensus.checkedSources > 0) {
      const ec = extReport.externalConsensus;
      const totalHits = ec.proxyVotes + ec.vpnVotes + ec.hostingVotes + ec.abuserVotes;
      const parts: string[] = [];
      if (ec.proxyVotes > 0) parts.push(`代理 ${ec.proxyVotes}`);
      if (ec.vpnVotes > 0) parts.push(`VPN ${ec.vpnVotes}`);
      if (ec.hostingVotes > 0) parts.push(`机房 ${ec.hostingVotes}`);
      if (ec.abuserVotes > 0) parts.push(`滥用 ${ec.abuserVotes}`);
      list.push({
        k: '外部多源情报',
        v:
          totalHits > 0
            ? `${parts.join(' / ')}（${ec.succeededSources}/${ec.checkedSources} 源）`
            : `${ec.succeededSources}/${ec.checkedSources} 源未见异常标记`,
        tone: ec.abuserVotes > 0 || ec.proxyVotes > 0 || ec.vpnVotes > 0 ? 'warn' : totalHits > 0 ? 'neutral' : 'ok',
      });
    }

    if (extReport.exposedServices && extReport.exposedServices.ports.length > 0) {
      const shownPorts = extReport.exposedServices.ports.slice(0, 8).join(', ');
      const extraCount =
        extReport.exposedServices.ports.length > 8
          ? ` 等 ${extReport.exposedServices.ports.length} 个`
          : '';
      list.push({
        k: '对外服务端口',
        v: `近期观测到对外服务端口：${shownPorts}${extraCount}`,
        tone: 'neutral',
        subtext: '仅代表近期端口扫描快照（家用 NAS/路由器映射亦常见），不单独误判为机房',
      });
    }

    const nb = report.neighbor;
    if (nb.flaggedCount > 0) {
      list.push({
        k: '同网段风险邻居',
        v: `${nb.flaggedCount} 个异常邻居`,
        tone: nb.level === 'low' ? 'warn' : 'bad',
        hint: nb.summary,
      });
    }

    const srcCount = report.geo.sourceCount ?? report.geo.sources.length;
    const discrepancyLevel =
      report.geo.discrepancyLevel ?? (report.geo.hasDiscrepancy ? 'country' : 'none');
    list.push({
      k: '多库归属地',
      v:
        srcCount <= 1
          ? '仅 1 个地理源'
          : discrepancyLevel === 'country'
            ? '国家定位有分歧'
            : discrepancyLevel === 'city'
              ? '国家一致 · 城市略有差异'
              : `${srcCount} 库一致`,
      tone:
        discrepancyLevel === 'country'
          ? 'warn'
          : srcCount <= 1 || discrepancyLevel === 'city'
            ? 'neutral'
            : 'ok',
      hint: report.geo.discrepancyNote ?? undefined,
    });

    return list;
  }, [report, maskIp]);

  // Clean streaming status line
  const statusLine = useMemo(() => {
    if (state.phase === 'error') {
      return { text: state.error || '暂时未能识别公网出口', tone: 'bad' as Tone };
    }
    if (state.phase === 'complete') {
      if (state.error && report) {
        return { text: '已展示离线库保底结果（在线复核未完成）', tone: 'warn' as Tone };
      }
      return {
        text: report?.dataFreshness.degraded ? '检测完成 · 离线库模式' : '检测完成',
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
  ]);

  const scrollToScoreLedger = useCallback(() => {
    setDetailsExpanded(true);
    requestAnimationFrame(() => {
      const target =
        document.getElementById('score-ledger') || document.getElementById('details');
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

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
      setSearchInput(cleanedIp);
      setInputError(null);
      searchInputRef.current?.blur();
      if (showSearchBar) {
        router.push(`${pathname}?ip=${encodeURIComponent(cleanedIp)}`, { scroll: false });
      }
      trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
      void lookupIp(cleanedIp);
      showToast(
        parsed.cleaned ? `已自动脱敏提取 IP：${cleanedIp}，正在检测…` : `正在检测指定 IP：${cleanedIp}`,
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
      setSearchInput(primaryIp);
      setInputError(null);
      searchInputRef.current?.blur();
      if (showSearchBar) {
        router.push(`${pathname}?ip=${encodeURIComponent(primaryIp)}`, { scroll: false });
      }
      trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
      void lookupIp(primaryIp);
      showToast(`已解析域名 ${resolvedHost} ➔ ${primaryIp}，正在检测…`, 'info');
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
    setSearchInput(candidateIp);
    setInputError(null);
    if (showSearchBar) {
      router.push(`${pathname}?ip=${encodeURIComponent(candidateIp)}`, { scroll: false });
    }
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(candidateIp);
    showToast(`已切换检测入口 IP：${candidateIp}`, 'info');
  };

  const handleLookupSecondaryIp = (secondaryIp: string) => {
    if (!isValidIpInput(secondaryIp)) return;
    setResolvedDomainInfo(null);
    setSearchInput(secondaryIp);
    setInputError(null);
    setSearchOpen(true);
    if (showSearchBar) {
      router.push(`${pathname}?ip=${encodeURIComponent(secondaryIp)}`, { scroll: false });
    }
    trackEvent('ip_lookup_submit', { page: analyticsPage, source: 'search_bar' });
    void lookupIp(secondaryIp);
    showToast(`正在检测另一协议栈出口：${secondaryIp}`, 'info');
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
    trackEvent('retest_click', { page: analyticsPage, mode: 'back_to_self' });
    void startSelfScan(scanOptions);
  };

  const handleRetest = () => {
    trackEvent('retest_click', { page: analyticsPage, mode: state.mode });
    void rescan({ ...scanOptions, refresh: true });
    showToast('已重新发起检测', 'info');
  };

  const handleToggleMaskIp = useCallback(
    (source: 'top_switch' | 'inline_eye' = 'top_switch') => {
      const next = !maskIp;
      setMaskIp(next);
      showToast(
        next ? '已在当前页面隐藏 IP 中间段' : '已恢复页面显示完整 IP',
        'info',
      );
      trackEvent('hide_ip_toggle', { page: analyticsPage, enabled: next, source });
    },
    [maskIp, showToast, analyticsPage],
  );

  const openCliModal = useCallback(() => {
    setCliModalOpen(true);
    trackEvent('cli_modal_open', { page: analyticsPage });
  }, [analyticsPage]);

  const handleCopyIp = async () => {
    if (!displayIpRaw) return;
    try {
      await navigator.clipboard.writeText(displayIpRaw);
      setCopiedIp(true);
      showToast(`已复制 IP：${displayIpRaw}`);
      setTimeout(() => setCopiedIp(false), 1400);
    } catch {
      showToast('复制失败，请手动选中 IP', 'warn');
    }
  };

  const feedbackPlatform: FeedbackPlatform = focusPlatform ?? 'general';
  // Only show BookmarkBanner on revisit (2+ records or existing diff) — never nag first-time visitors!
  const shouldShowBookmarkBanner =
    state.phase === 'complete' &&
    !isLookup &&
    (history.length >= 2 || Boolean(state.historyDiff));

  return (
    <div style={certStyleVars} className="relative" data-seo-protect="ipqc-workbench">
      {/* Tone-reactive ambient glow */}
      <div className="page-glow" aria-hidden="true" />

      <div className="relative z-[1]">
        {/* ==================== Title Row ==================== */}
        <section className="flex items-end justify-between gap-x-3 gap-y-2 pt-3 pb-2.5 sm:pt-7 sm:pb-4">
          <div className="min-w-0">
            <h1 className="font-serif-qc m-0 text-[24px] leading-[1.2] font-bold tracking-[-0.02em] sm:text-[30px]">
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
            {/* Desktop revisit diff pill (unlocked once scan completes) */}
            {state.phase === 'complete' && state.historyDiff ? (
              <button
                type="button"
                onClick={openHistory}
                title="查看本地检测历史对比"
                className="lift-hover hidden h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] md:inline-flex"
                style={{
                  background: 'var(--bg-glass)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--ink-secondary)',
                  backdropFilter: 'blur(8px)',
                }}
              >
                <History className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                <span>
                  {state.historyDiff.baselineLabel &&
                  !state.historyDiff.summary.startsWith(state.historyDiff.baselineLabel)
                    ? `${state.historyDiff.baselineLabel}：`
                    : ''}
                  {state.historyDiff.summary}
                </span>
                {state.historyDiff.modelVersionChanged &&
                !state.historyDiff.summary.includes('评分规则已更新') ? (
                  <span
                    className="rounded-full px-1.5 py-[1px] text-[10.5px]"
                    style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                  >
                    评分规则已更新
                  </span>
                ) : null}
                {state.historyDiff.dimensionChanges &&
                state.historyDiff.dimensionChanges.length > 0 ? (
                  <span
                    className="hidden rounded-full px-1.5 py-[1px] text-[10.5px] xl:inline"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
                  >
                    {state.historyDiff.dimensionChanges[0]}
                  </span>
                ) : null}
                {typeof state.historyDiff.scoreDelta === 'number' &&
                state.historyDiff.scoreDelta !== 0 ? (
                  <span
                    className="font-mono-qc font-semibold"
                    style={{
                      color:
                        state.historyDiff.scoreDelta > 0 ? 'var(--tone-ok)' : 'var(--tone-bad)',
                    }}
                  >
                    {state.historyDiff.scoreDelta > 0 ? '↑' : '↓'}
                  </span>
                ) : null}
              </button>
            ) : null}

            {/* Prominent Global One-Click Hide IP Switch (masks all IPs on the page for safe screenshots) */}
            <button
              type="button"
              role="switch"
              aria-checked={maskIp}
              onClick={() => handleToggleMaskIp('top_switch')}
              title={maskIp ? '点击恢复完整 IP 显示' : '一键隐藏页面中所有 IP 地址，方便截图分享'}
              className="lift-hover inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border px-3 text-[13px] font-medium transition-colors sm:px-3.5"
              style={{
                background: maskIp ? 'var(--bg-subtle)' : 'var(--bg-glass)',
                borderColor: maskIp ? 'var(--border-strong)' : 'var(--border-default)',
                color: maskIp ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                backdropFilter: 'blur(8px)',
              }}
            >
              <span className="whitespace-nowrap">{maskIp ? '已隐藏 IP' : '隐藏 IP'}</span>
              <span
                aria-hidden="true"
                className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors duration-200"
                style={{
                  background: maskIp ? 'var(--vivid-tier5)' : 'var(--border-strong)',
                }}
              >
                <span
                  className="inline-block h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform duration-200"
                  style={{
                    transform: maskIp ? 'translateX(16px)' : 'translateX(2px)',
                  }}
                />
              </span>
            </button>

            <button
              type="button"
              onClick={handleRetest}
              disabled={!mounted || isScanning}
              aria-label={mounted && isScanning ? '检测中' : '重新检测'}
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

        {/* Mobile Revisit Diff Bar */}
        {state.phase === 'complete' && state.historyDiff ? (
          <button
            type="button"
            onClick={openHistory}
            className="mb-2.5 flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] md:hidden"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <History className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
              <span className="truncate">
                {state.historyDiff.baselineLabel &&
                !state.historyDiff.summary.startsWith(state.historyDiff.baselineLabel)
                  ? `${state.historyDiff.baselineLabel}：`
                  : ''}
                {state.historyDiff.summary}
                {state.historyDiff.modelVersionChanged &&
                !state.historyDiff.summary.includes('评分规则已更新')
                  ? ' · 评分规则已更新'
                  : ''}
                {state.historyDiff.dimensionChanges?.[0]
                  ? ` · ${state.historyDiff.dimensionChanges[0]}`
                  : ''}
              </span>
            </span>
            <span className="shrink-0 text-[11px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              对比 →
            </span>
          </button>
        ) : null}

        {/* ==================== Primary Result Card ==================== */}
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
              <div className="min-w-0 flex-1">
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
                      className="font-mono-qc m-0 min-w-0 truncate text-[24px] leading-[1.2] font-bold tracking-[-0.02em] sm:text-[32px]"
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
                        title="复制 IP 地址"
                        aria-label="复制 IP 地址"
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-subtle)]"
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
                        title={maskIp ? '恢复显示完整 IP' : '在当前屏幕隐藏 IP 中间段（分享导出默认脱敏）'}
                        aria-label={maskIp ? '恢复显示完整 IP' : '隐藏 IP 中间段'}
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          color: maskIp ? 'var(--active-tone)' : 'var(--ink-muted)',
                          background: maskIp ? 'var(--active-tone-bg)' : 'transparent',
                        }}
                      >
                        {maskIp ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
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
                        {formatDisplayIp(secondaryStack.ip, maskIp)}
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
              {showSearchBar ? (
                <div className="shrink-0 lg:w-[370px]">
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
                              {formatDisplayIp(resolvedDomainInfo.activeIp, maskIp)}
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
                                    <span>{formatDisplayIp(candIp, maskIp)}</span>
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
              ) : null}
            </div>

            {/* ---- Body: Either Dedicated Platform First Screen OR Universal Purity Workbench ---- */}
            {renderDedicatedBody ? (
              <div className="p-4 sm:p-6">
                {renderDedicatedBody({
                  state,
                  effectiveReport: report,
                  hasRealIpReport,
                  maskIp,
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
                })}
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
            ) : (
              <div className="relative grid grid-cols-1 lg:grid-cols-[348px_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
                {/* Score (mobile: first) */}
                <div
                  className="border-b px-4 py-3.5 sm:px-5 sm:py-4.5 lg:col-start-1 lg:row-start-1 lg:border-r lg:border-b-0 lg:pb-2"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  {mounted ? (
                    <div data-nosnippet>
                      <PrecisionGauge
                        score={report?.score.value ?? null}
                        grade={report?.score.grade ?? 'insufficient'}
                        riskScore={report?.score.riskScore ?? null}
                        riskLabel={report?.score.riskLabel}
                        rangeLabel={report?.score.rangeLabel}
                        loading={isStage0}
                        error={isStageError}
                        insufficient={Boolean(report?.score.insufficientEvidence)}
                        loadingLabel={isLookup ? '查询中' : '识别中'}
                        loadingHint={
                          isLookup
                            ? '正在查询目标 IP 的信誉库与归属记录…'
                            : '正在识别公网出口并查询信誉库…'
                        }
                        basisTags={basisTags}
                        actualBasis={actualBasis}
                        onInspectScore={report ? scrollToScoreLedger : undefined}
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      <div className="flex items-center gap-3.5 sm:gap-4">
                        <div
                          aria-hidden="true"
                          data-nosnippet
                          className="relative h-[98px] w-[98px] shrink-0 sm:h-[108px] sm:w-[108px]"
                        >
                          <svg viewBox="0 0 132 132" className="h-full w-full overflow-visible">
                            <circle
                              cx="66"
                              cy="66"
                              r={54}
                              fill="none"
                              strokeWidth={10}
                              strokeLinecap="round"
                              strokeDasharray={`${54 * 2 * Math.PI * 0.75} ${54 * 2 * Math.PI}`}
                              transform="rotate(135 66 66)"
                              style={{ stroke: 'var(--gauge-track)' }}
                            />
                          </svg>
                          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-0.5">
                            <span className="skeleton-shimmer h-7 w-11 rounded-lg" />
                            <span className="skeleton-shimmer mt-1.5 h-3 w-10 rounded" />
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <span
                            className="text-[11px] font-medium"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            IP 纯净度
                          </span>
                          <div aria-hidden="true" data-nosnippet className="mt-1.5 space-y-2">
                            <div className="skeleton-shimmer h-6 w-24 rounded-full" />
                            <div className="skeleton-shimmer h-3.5 w-40 rounded" />
                          </div>
                        </div>
                      </div>

                      <div
                        className="mt-3.5 border-t pt-3"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[10.5px]">
                          <span style={{ color: 'var(--ink-muted)' }}>6 档纯净度区间</span>
                          <span
                            aria-hidden="true"
                            data-nosnippet
                            className="skeleton-shimmer h-3 w-14 rounded"
                          />
                        </div>
                        <div className="mt-2 grid grid-cols-6 gap-[3px]">
                          {SCORING_TIERS.map((item) => {
                            const visual = getTierMeta(item.grade);
                            return (
                              <div
                                key={item.grade}
                                className="h-[7px] rounded-[2px] first:rounded-l-full last:rounded-r-full"
                                style={{ background: visual.vividVar, opacity: 0.22 }}
                              />
                            );
                          })}
                        </div>
                        <div className="mt-1.5 grid grid-cols-6 gap-[3px] text-center leading-none">
                          {SCORING_TIERS.map((item) => (
                            <span
                              key={item.grade}
                              className="text-[10px] font-medium"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {item.shortLabel}
                            </span>
                          ))}
                        </div>
                        <div
                          className="font-mono-qc tabular-nums-qc relative mt-1.5 h-3 text-[9.5px] leading-none"
                          style={{ color: 'var(--ink-muted)' }}
                          aria-hidden="true"
                        >
                          {SSR_SCALE_TICKS.map((tick, idx) => {
                            if (idx === 0) {
                              return (
                                <span key={tick} className="absolute top-0 left-0">
                                  {tick}
                                </span>
                              );
                            }
                            if (idx === SSR_SCALE_TICKS.length - 1) {
                              return (
                                <span key={tick} className="absolute top-0 right-0">
                                  {tick}
                                </span>
                              );
                            }
                            return (
                              <span
                                key={tick}
                                className="absolute top-0 -translate-x-1/2"
                                style={{ left: `${(idx / (SSR_SCALE_TICKS.length - 1)) * 100}%` }}
                              >
                                {tick}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Right column: Stage 3 Error Card OR Stage 0/1/2 Verdict + Progress/Findings + Platforms + Actions */}
                <div
                  className="flex min-w-0 flex-col border-b px-4 py-4 sm:px-6 sm:py-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-b-0"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  {!mounted ? (
                    <>
                      <div className="mb-3.5" aria-hidden="true" data-nosnippet>
                        <div className="space-y-2 py-0.5">
                          <div className="skeleton-shimmer h-[22px] w-4/5 rounded-md" />
                          <div className="skeleton-shimmer h-[18px] w-2/5 rounded-md opacity-75" />
                        </div>
                      </div>

                      <div
                        className="overflow-hidden rounded-xl border"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-elevated)',
                        }}
                      >
                        <div
                          className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-[14px] leading-normal"
                          style={{ borderColor: 'var(--border-default)' }}
                        >
                          <span
                            className="shrink-0 font-semibold whitespace-nowrap"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            建议处理
                          </span>
                          <span
                            aria-hidden="true"
                            data-nosnippet
                            className="skeleton-shimmer h-3.5 w-14 rounded"
                          />
                        </div>
                        <div
                          aria-hidden="true"
                          data-nosnippet
                          className="flex flex-wrap items-center gap-1.5 px-3.5 py-3"
                          style={{ background: 'var(--bg-paper)' }}
                        >
                          <span className="skeleton-shimmer h-6 w-16 rounded-full" />
                          <span className="skeleton-shimmer h-6 w-20 rounded-full" />
                          <span className="skeleton-shimmer h-6 w-18 rounded-full" />
                          <span className="skeleton-shimmer h-6 w-20 rounded-full" />
                          <span className="skeleton-shimmer h-6 w-18 rounded-full" />
                        </div>
                      </div>

                      {focusPlatform ? (
                        <div className="my-4" id="ai-row">
                          <div className="mb-2.5 flex items-center justify-between gap-2">
                            <span
                              className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              <span>AI 平台</span>
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            {SSR_PLATFORM_LINKS.map((card) => (
                              <Link
                                key={card.id}
                                href={
                                  initialLookupIp
                                    ? `${card.href}?ip=${encodeURIComponent(initialLookupIp)}`
                                    : card.href
                                }
                                className="lift-hover group relative flex flex-col gap-1.5 rounded-xl border px-3.5 py-3"
                                style={{
                                  borderColor: 'var(--border-default)',
                                  background: 'var(--bg-elevated)',
                                }}
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <span
                                    className="text-[15px] font-semibold"
                                    style={{ color: 'var(--ink-primary)' }}
                                  >
                                    {card.name}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    data-nosnippet
                                    className="skeleton-shimmer h-[22px] w-14 rounded-full"
                                  />
                                </div>
                                <div
                                  aria-hidden="true"
                                  data-nosnippet
                                  className="skeleton-shimmer h-[19px] w-32 rounded"
                                />
                              </Link>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <nav
                          aria-label="专项检测"
                          id="dedicated-ai-links"
                          className="my-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                          }}
                        >
                          <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            专项检测
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            {SSR_PLATFORM_LINKS.map((card) => (
                              <Link
                                key={card.id}
                                href={card.href}
                                className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                                style={{
                                  borderColor: 'var(--border-default)',
                                  background: 'var(--bg-paper)',
                                  color: 'var(--ink-primary)',
                                }}
                              >
                                {card.name}
                              </Link>
                            ))}
                          </div>
                        </nav>
                      )}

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
                        {!isLookup ? (
                          <button
                            type="button"
                            disabled
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-[10px] border px-3.5 text-[13px] font-medium whitespace-nowrap opacity-45 sm:ml-auto"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-paper)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--ink-secondary)' }} />
                            <span>网页 vs 终端出口对比</span>
                          </button>
                        ) : null}
                      </div>
                    </>
                  ) : isStageError ? (
                    <div
                      data-nosnippet
                      className="mb-4 flex flex-col gap-3 rounded-xl border p-4"
                      style={{
                        borderColor: 'color-mix(in srgb, var(--tone-warn) 32%, var(--border-default))',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertCircle
                          className="mt-0.5 h-4 w-4 shrink-0"
                          style={{ color: 'var(--tone-warn)' }}
                        />
                        <div className="min-w-0">
                          <div
                            className="text-[14px] font-semibold"
                            style={{ color: 'var(--ink-primary)' }}
                          >
                            暂时未能识别你的公网出口 IP
                          </div>
                          <p
                            className="m-0 mt-1 text-[12.5px] leading-[1.6]"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {state.error ||
                              (showSearchBar
                                ? '当前网络环境或本地服务未能获取到公网出口地址。你可以检查网络连接后点击重试，或在上方输入框中直接查询任意指定公网 IP。'
                                : '当前网络环境未能获取到本机公网出口地址。AI 平台检测仅支持本机出口实测，请检查网络连接后点击重试，或前往首页查询指定 IP 纯净度。')}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pl-6">
                        <button
                          type="button"
                          onClick={handleRetest}
                          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-semibold transition-opacity hover:opacity-90"
                          style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>重新识别</span>
                        </button>
                        {showSearchBar ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchOpen(true);
                              requestAnimationFrame(() => searchInputRef.current?.focus());
                            }}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-paper)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            <Search className="h-3.5 w-3.5" />
                            <span>查询指定 IP</span>
                          </button>
                        ) : (
                          <Link
                            href="/"
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                            style={{
                              borderColor: 'var(--border-default)',
                              background: 'var(--bg-paper)',
                              color: 'var(--ink-primary)',
                            }}
                          >
                            <Search className="h-3.5 w-3.5" />
                            <span>去首页查指定 IP</span>
                          </Link>
                        )}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="mb-3.5" data-nosnippet>
                        <VerdictHeadline
                          headline={effectiveHeadline}
                          loading={isStage0}
                          maskIp={maskIp}
                        />
                      </div>

                      <div data-nosnippet>
                        <ChecklistSection
                          suggestions={hasRealIpReport ? state.suggestions : []}
                          isScanning={isScanning}
                          phase={state.phase}
                          isLookupMode={isLookup}
                          maskIp={maskIp}
                          channelSteps={channelSteps}
                        />
                      </div>

                      {focusPlatform ? (
                        <PlatformStatusRow
                          platforms={state.platforms}
                          isLoading={isScanning}
                          hasRealIpReport={hasRealIpReport}
                          isLookupMode={isLookup}
                          targetIp={state.targetIp}
                          highlightPlatform={focusPlatform}
                          onBackToSelf={isLookup ? handleBackToSelf : undefined}
                        />
                      ) : (
                        <nav
                          aria-label="专项检测"
                          id="dedicated-ai-links"
                          className="my-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                          }}
                        >
                          <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            专项检测
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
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
                                className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                                style={{
                                  borderColor: 'var(--border-default)',
                                  background: 'var(--bg-paper)',
                                  color: 'var(--ink-primary)',
                                }}
                              >
                                {card.name}
                              </Link>
                            ))}
                          </div>
                        </nav>
                      )}
                    </>
                  )}

                  {mounted ? (
                    <ExportActions
                      scanState={state}
                      isLookupMode={isLookup}
                      disabled={!hasRealIpReport || isScanning}
                      focusPlatform={focusPlatform}
                      onOpenCliModal={!isLookup ? openCliModal : undefined}
                    />
                  ) : null}
                </div>

                {/* Fact table (mobile: below verdict/actions; desktop: left column under score) */}
                <div
                  className="px-4 pt-3 pb-4 sm:px-6 sm:pb-5 lg:col-start-1 lg:row-start-2 lg:border-r lg:pt-3"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  <dl className="m-0 grid gap-0">
                    {mounted && facts.length > 0 ? (
                      facts.map((f, idx) => {
                        const st = TONE_STYLE[f.tone];
                        return (
                          <motion.div
                            key={`${report?.ip}-${f.k}`}
                            initial={{ opacity: 0, x: -4 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{
                              duration: 0.24,
                              delay: 0.08 + idx * 0.035,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="border-t py-[8px] first:border-t-0"
                            style={{ borderColor: 'var(--border-hairline)' }}
                            title={f.hint}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <dt
                                className="shrink-0 text-[12px]"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                {f.k}
                              </dt>
                              <dd className="m-0 flex min-w-0 justify-end" data-nosnippet>
                                <span
                                  className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2 py-[2px] text-[11.5px] font-medium"
                                  style={{ background: st.background, color: st.color }}
                                >
                                  <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                                    style={{ background: st.dot }}
                                  />
                                  <span className="min-w-0 truncate">{f.v}</span>
                                </span>
                              </dd>
                            </div>
                            {f.subtext ? (
                              <p
                                data-nosnippet
                                className="m-0 mt-1 text-[11px] leading-[1.45] break-words"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                {f.subtext}
                              </p>
                            ) : null}
                          </motion.div>
                        );
                      })
                    ) : mounted && isStageError ? (
                      ['网络类型', '归属登记', '黑名单', '匿名网络', '多库归属地'].map((label) => (
                        <div
                          key={label}
                          className="flex items-center justify-between border-t py-[8px] first:border-t-0"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <dt className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                            {label}
                          </dt>
                          <dd
                            data-nosnippet
                            className="m-0 text-[11.5px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            —
                          </dd>
                        </div>
                      ))
                    ) : (
                      /* Stage 0 pulse skeleton rows — NEVER show fake green "黑名单未命中" before real IP arrives */
                      ['网络类型', '归属登记', '黑名单', '匿名网络', '多库归属地'].map((label) => (
                        <div
                          key={label}
                          className="flex items-center justify-between border-t py-[8px] first:border-t-0"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <dt className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                            {label}
                          </dt>
                          <dd className="m-0" aria-hidden="true" data-nosnippet>
                            <span className="skeleton-shimmer block h-5 w-24 rounded-full" />
                          </dd>
                        </div>
                      ))
                    )}
                  </dl>
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Revisit-only Bookmark Banner (NEVER shown on first visit) */}
        <BookmarkBanner visible={shouldShowBookmarkBanner} />

        {/* Optional Secondary Platform Panel */}
        {renderPlatformPanel ? (
          <div className="mt-5">{renderPlatformPanel(state, maskIp)}</div>
        ) : null}

        {/* Full Details Section */}
        {collapseDetailsByDefault ? (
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
                  完整 IP 扣分账单与全维网络明细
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
                  maskIp={maskIp}
                  feedbackPlatform={feedbackPlatform}
                  onBackToSelf={isLookup ? handleBackToSelf : undefined}
                />
              </div>
            ) : null}
          </div>
        ) : (
          <DetailsSection
            scanState={state}
            maskIp={maskIp}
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
              initial={{ opacity: 0, y: 14, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="w-full max-w-[640px] overflow-hidden"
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
                  type="button"
                  onClick={() => setCliModalOpen(false)}
                  aria-label="关闭终端对比窗口"
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--bg-subtle)]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4.5">
                <CliLinkageWidget
                  platform={focusPlatform}
                  browserIp={displayIpRaw}
                  browserGeo={geoSummary}
                  browserScore={report?.score.value ?? null}
                  browserGradeLabel={report?.score.label ?? null}
                  maskIp={maskIp}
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
