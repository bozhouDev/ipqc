'use client';

import {
  AlertTriangle,
  ArrowDownRight,
  CheckCircle2,
  ChevronDown,
  GitFork,
  Globe2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { ScoreGauge } from '@/components/purity/ScoreGauge';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { AI_GAUGE_SCALE, AI_SEGMENT_COLORS, aiTierIndex } from '@/lib/ai-page/view-model';
import { InfoTip } from '@/components/ui/InfoTip';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  getIpTypeTone,
  getPlatformDisplayLabel,
  getPlatformVisualStyle,
  getTierMeta,
  getToneColors,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import { parseIp } from '@/lib/datasets/ip-utils';
import {
  AI_REGION_SNAPSHOT_DATE,
  getGeminiListSupport,
  isCountrySupportedForPlatform,
} from '@/lib/probes/ai-platforms';
import { normalizeCountryCode } from '@/lib/probes/utils';
import { AI_RISK_DISCLAIMER, AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import {
  PLATFORM_STATUS_LABELS,
  type AiEnvironmentAssessment,
  type AiRiskFactor,
  type AiRiskTier,
  type EgressReport,
  type FixSuggestion,
  type IpReport,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';

const AI_SCALE_TICKS = ['100', '86', '70', '50', '25', '0'] as const;

interface AiTierVisual {
  toneVar: string;
  bgVar: string;
  vividVar: string;
  shortLabel: string;
  badgeText: string;
  severitySubtitle: string;
}

const AI_TIER_VISUAL: Record<AiRiskTier, AiTierVisual> = {
  minimal: {
    toneVar: 'var(--tone-tier6)',
    bgVar: 'var(--tone-tier6-bg)',
    vividVar: 'var(--vivid-tier6)',
    shortLabel: '极低',
    badgeText: '极低风控风险',
    severitySubtitle: '环境很自然，未发现明显风险',
  },
  low: {
    toneVar: 'var(--tone-tier4)',
    bgVar: 'var(--tone-tier4-bg)',
    vividVar: 'var(--vivid-tier4)',
    shortLabel: '较低',
    badgeText: '较低风控风险',
    severitySubtitle: '整体较稳妥，有轻微机房或环境差异',
  },
  elevated: {
    toneVar: 'var(--tone-tier3)',
    bgVar: 'var(--tone-tier3-bg)',
    vividVar: 'var(--vivid-tier3)',
    shortLabel: '中等',
    badgeText: '中等风控风险',
    severitySubtitle: '有明显风控信号，可能偶发验证',
  },
  high: {
    toneVar: 'var(--tone-tier2)',
    bgVar: 'var(--tone-tier2-bg)',
    vividVar: 'var(--vivid-tier2)',
    shortLabel: '较高',
    badgeText: '较高封号风险',
    severitySubtitle: '较容易触发封号或高频风控审核',
  },
  critical: {
    toneVar: 'var(--tone-tier1)',
    bgVar: 'var(--tone-tier1-bg)',
    vividVar: 'var(--vivid-tier1)',
    shortLabel: '极高',
    badgeText: '极高封号风险',
    severitySubtitle: '地区受限或高危出口，极易被直接拦截',
  },
};

const FACTOR_STYLE: Record<
  AiRiskFactor['severity'],
  { bg: string; border: string; color: string; badgeBg: string }
> = {
  critical: {
    bg: 'var(--tone-bad-bg)',
    border: 'color-mix(in srgb, var(--tone-bad) 34%, transparent)',
    color: 'var(--tone-bad)',
    badgeBg: 'color-mix(in srgb, var(--tone-bad) 15%, var(--bg-paper))',
  },
  high: {
    bg: 'var(--tone-tier2-bg)',
    border: 'color-mix(in srgb, var(--tone-tier2) 34%, transparent)',
    color: 'var(--tone-tier2)',
    badgeBg: 'color-mix(in srgb, var(--tone-tier2) 15%, var(--bg-paper))',
  },
  medium: {
    bg: 'var(--tone-warn-bg)',
    border: 'color-mix(in srgb, var(--tone-warn) 34%, transparent)',
    color: 'var(--tone-warn)',
    badgeBg: 'color-mix(in srgb, var(--tone-warn) 14%, var(--bg-paper))',
  },
  low: {
    bg: 'var(--tone-tier4-bg)',
    border: 'color-mix(in srgb, var(--tone-tier4) 30%, transparent)',
    color: 'var(--tone-tier4)',
    badgeBg: 'color-mix(in srgb, var(--tone-tier4) 14%, var(--bg-paper))',
  },
  positive: {
    bg: 'var(--tone-ok-bg)',
    border: 'color-mix(in srgb, var(--tone-ok) 30%, transparent)',
    color: 'var(--tone-ok)',
    badgeBg: 'color-mix(in srgb, var(--tone-ok) 14%, var(--bg-paper))',
  },
};

function computeAiScaleMarkerPercent(score: number): number {
  const clamped = Math.max(0, Math.min(100, score));
  const segCount = AI_RISK_TIERS.length;
  const segW = 100 / segCount;
  const pad = 2.2;

  let idx = segCount - 1;
  for (let i = 0; i < segCount; i += 1) {
    if (clamped >= AI_RISK_TIERS[i].min) {
      idx = i;
      break;
    }
  }
  const tier = AI_RISK_TIERS[idx];
  const span = Math.max(1, tier.max - tier.min);
  const t = Math.max(0, Math.min(1, (tier.max - clamped) / span));
  return Number((idx * segW + pad + t * (segW - 2 * pad)).toFixed(2));
}

export interface AiRiskHeroCardProps {
  runKey: string | null;
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  egress: EgressReport | null;
  hasRealIpReport: boolean;
  isLookup: boolean;
  isScanning: boolean;
  scanComplete?: boolean;
  isErrorNoReport: boolean;
  maskIp: boolean;
  /** 最高优先级待处理项（供移动端首屏前置展示首要处理动作与步骤弹窗按钮） */
  topAction?: FixSuggestion | null;
  onToggleMaskIp: () => void;
  onInspectScore: () => void;
  onRetest: () => void;
}

/** 与 orchestrator.ts 同口径规范化 IP（合并等价 IPv6 长短写法后比较） */
function canonicalizeIpForCompare(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return parseIp(trimmed)?.normalized ?? trimmed.toLowerCase();
}

/** 生成评分与边界说明浮层文案（强约束对硬上限原因中的 IPv4/IPv6 执行打码） */
export function buildScoreExplanationContent(
  assessment: AiEnvironmentAssessment | null,
  maskIp: boolean,
): string {
  const raw = assessment?.hardCapApplied
    ? `满分 100，越高越稳妥。当前受「${assessment.hardCapApplied.reason}」限制。${AI_RISK_DISCLAIMER}`
    : `满分 100，越高越稳妥。综合评估地区、IP 信誉、防泄露与浏览器特征。${AI_RISK_DISCLAIMER}`;
  return maskIpsInText(raw, maskIp);
}

export function AiRiskHeroCard({
  runKey,
  platform,
  platformName,
  assessment,
  verdict,
  report,
  egress,
  hasRealIpReport,
  isLookup,
  isScanning,
  scanComplete = false,
  isErrorNoReport,
  maskIp,
  topAction = null,
  onToggleMaskIp,
  onInspectScore,
  onRetest,
}: AiRiskHeroCardProps) {
  const [mobileExitsOpen, setMobileExitsOpen] = useState(false);

  // Zero premature green flash: hold final AI risk readout until full scan settles in self mode
  const isSettled = Boolean(
    hasRealIpReport && assessment && (isLookup || !isScanning),
  );
  const isLoading = !isErrorNoReport && !isSettled;
  const safeVerdict = isSettled ? verdict : null;
  const targetScore = isSettled && assessment ? Math.max(0, Math.min(100, assessment.score)) : 0;

  const activeVisual =
    isSettled && assessment ? AI_TIER_VISUAL[assessment.tier] : null;
  const markerPercent = isSettled ? computeAiScaleMarkerPercent(targetScore) : null;

  const reachabilityPillStyle = getPlatformVisualStyle(safeVerdict);
  const strictStatusLabel = safeVerdict
    ? PLATFORM_STATUS_LABELS[safeVerdict.status]
    : isErrorNoReport
      ? '暂未识别'
      : '核验中';
  const refinedStatusHint =
    safeVerdict && getPlatformDisplayLabel(safeVerdict) !== strictStatusLabel
      ? getPlatformDisplayLabel(safeVerdict)
      : null;

  // 先解析 Gemini 参照地区原始双轨名单，确保真单轨地区（如 CF）优先走单轨提示而非被硬拦截抢占
  const earlySelfEndpoint = egress?.endpoints.find((e) => e.category === 'self') ?? null;
  const earlySiteCountry =
    earlySelfEndpoint?.country ??
    (!isLookup && safeVerdict?.usesDifferentEgress
      ? null
      : (report?.geo.primary.countryCode ?? null));
  const geminiRefCountry =
    normalizeCountryCode(safeVerdict?.seenCountry) ??
    normalizeCountryCode(report?.geo.primary.countryCode) ??
    normalizeCountryCode(earlySiteCountry);
  const geminiRawList =
    platform === 'gemini' ? getGeminiListSupport(geminiRefCountry) : null;
  const isGeminiGenuineSingleTrackApiOnly = Boolean(
    platform === 'gemini' &&
      geminiRawList?.appSupported === true &&
      geminiRawList?.apiSupported === false,
  );
  const isGeminiGenuineSingleTrack = Boolean(
    isGeminiGenuineSingleTrackApiOnly ||
      (platform === 'gemini' &&
        geminiRawList?.appSupported === false &&
        geminiRawList?.apiSupported === true),
  );

  // Hard Restricted Region Alert
  const hasHardRegionRestriction = Boolean(
    isSettled &&
      !isGeminiGenuineSingleTrack &&
      (safeVerdict?.status === 'unsupported' ||
        safeVerdict?.riskTone === 'region-restricted' ||
        assessment?.factors.some((f) => f.id === 'region_unsupported')),
  );
  const hasGeminiSingleTrackRestriction = Boolean(
    isSettled &&
      !hasHardRegionRestriction &&
      platform === 'gemini' &&
      (isGeminiGenuineSingleTrack ||
        assessment?.factors.some((f) => f.id === 'region_single_track_unsupported')),
  );
  const heroStatusBadgeLabel =
    hasGeminiSingleTrackRestriction &&
    (isGeminiGenuineSingleTrackApiOnly || safeVerdict?.apiProbeStatus === 'restricted')
      ? 'API 地区受限'
      : (refinedStatusHint ?? strictStatusLabel);

  // IPv6 Dual-Stack Alert: only show when international/platform IPv6 is actually active
  // (never alarm on domestic-only cloudflare-cn.com split-tunnel IPv6)
  const hasIntlOrPlatformIpv6 = Boolean(
    assessment?.factors.some(
      (f) => f.id === 'ipv6_cross_country' || f.id === 'ipv6_active_dual_stack',
    ) ||
      egress?.endpoints.some(
        (ep) =>
          (ep.id === 'ipv6' || (ep.category !== 'china' && Boolean(ep.ip?.includes(':')))) &&
          Boolean(ep.ip?.includes(':')),
      ) ||
      Boolean(safeVerdict?.seenIp?.includes(':')),
  );
  const hasIpv6DualStack = Boolean(isSettled && !isLookup && hasIntlOrPlatformIpv6);

  // 3-Path Egress Comparison data
  const chinaEndpoint = egress?.endpoints.find((e) => e.category === 'china') ?? null;
  const chinaIp = egress?.chinaIp ?? chinaEndpoint?.ip ?? null;
  const chinaCountry = chinaEndpoint?.country ?? (chinaIp ? 'CN' : null);

  const selfEndpoint = egress?.endpoints.find((e) => e.category === 'self') ?? null;
  const siteColo = selfEndpoint?.colo ?? null;
  const siteIp =
    selfEndpoint?.ip ??
    egress?.ipv4 ??
    (!isLookup && safeVerdict?.usesDifferentEgress ? null : (report?.ip ?? null));
  const siteCountry =
    selfEndpoint?.country ??
    (!isLookup && safeVerdict?.usesDifferentEgress
      ? null
      : (report?.geo.primary.countryCode ?? null));

  // 仅取平台侧真实观测回显 IP（Gemini 无 IP 回显且 ip-inferred 仅推算，绝不用本站参考 IP 冒充平台实测一致）
  const hasDirectPlatformIpEcho = Boolean(
    !isLookup &&
      safeVerdict &&
      platform !== 'gemini' &&
      safeVerdict.evidenceBasis !== 'ip-inferred' &&
      (safeVerdict.endpoints && safeVerdict.endpoints.length > 0
        ? safeVerdict.endpoints.some((ep) => ep.reachable && Boolean(ep.ip))
        : Boolean(safeVerdict.seenIp)),
  );
  const observedPlatformIp = isLookup
    ? (safeVerdict?.targetIp ?? report?.ip ?? null)
    : hasDirectPlatformIpEcho
      ? (safeVerdict?.seenIp ?? null)
      : null;
  const platformCountry =
    safeVerdict?.seenCountry ?? (isLookup ? report?.geo.primary.countryCode ?? null : null);
  const normalizedSiteIp = canonicalizeIpForCompare(siteIp);
  const normalizedPlatformIp = canonicalizeIpForCompare(observedPlatformIp);
  // 仅当双方均测得真实可比 IP 且规范化（含 IPv6 压缩等价）后确实不同时，才断言「线路不一致 / 走了不同出口 IP」
  const isConfirmedIpSplit = Boolean(
    isSettled &&
      !isLookup &&
      hasDirectPlatformIpEcho &&
      Boolean(normalizedSiteIp) &&
      Boolean(normalizedPlatformIp) &&
      normalizedPlatformIp !== normalizedSiteIp,
  );
  // 双方均测得真实可比 IP 且规范化后一致 -> 确认同出口（即使上游误标 usesDifferentEgress 也不矛盾）
  const hasVerifiedParity = Boolean(
    isSettled &&
      !isLookup &&
      hasDirectPlatformIpEcho &&
      Boolean(normalizedSiteIp) &&
      Boolean(normalizedPlatformIp) &&
      normalizedPlatformIp === normalizedSiteIp,
  );
  // 平台已实测回显出口 IP，但本站侧地址缺失 -> 诚实提示本站出口未测得，绝不误报「出口 IP 未回显」
  const isSiteExitUnobservedWithPlatformEcho = Boolean(
    isSettled &&
      !isLookup &&
      !normalizedSiteIp &&
      hasDirectPlatformIpEcho &&
      Boolean(normalizedPlatformIp),
  );
  // 严格限定在确有明确地区冲突证据（非空归一国家码不同，或实测 API 放行/受限结论与本站名单相反）且无平台 IP 回显时，才提示「地区响应不同」；
  // 绝不拿 platform === 'gemini' 本身充当冲突证据，避免同国家 + API 超时误报！
  const normalizedSiteCc = normalizeCountryCode(siteCountry);
  const normalizedPlatformCc = normalizeCountryCode(platformCountry);
  const hasExplicitCountryConflict = Boolean(
    normalizedSiteCc &&
      normalizedPlatformCc &&
      normalizedSiteCc !== normalizedPlatformCc,
  );
  const siteListSupported =
    platform === 'gemini'
      ? getGeminiListSupport(normalizedSiteCc).apiSupported
      : isCountrySupportedForPlatform(platform, normalizedSiteCc);
  const hasLiveProbeRegionConflict = Boolean(
    safeVerdict?.evidenceBasis === 'live-api' &&
      ((safeVerdict.apiProbeStatus === 'pass' &&
        (safeVerdict.appSupported === false || siteListSupported === false)) ||
        (safeVerdict.apiProbeStatus === 'restricted' && siteListSupported === true)),
  );
  const isInferredRegionSplit = Boolean(
    isSettled &&
      !isLookup &&
      !hasDirectPlatformIpEcho &&
      safeVerdict?.usesDifferentEgress &&
      (hasExplicitCountryConflict || hasLiveProbeRegionConflict),
  );
  const isPlatformExitUnobserved = Boolean(
    isSettled &&
      !isLookup &&
      !isConfirmedIpSplit &&
      !hasVerifiedParity &&
      !isSiteExitUnobservedWithPlatformEcho &&
      !isInferredRegionSplit,
  );
  const scoreExplanationContent = buildScoreExplanationContent(assessment, maskIp);
  const resolvedTopAction =
    isSettled && !isLookup
      ? (topAction ?? assessment?.priorityActions?.[0] ?? null)
      : null;

  const geminiRawBothSupported = Boolean(
    platform === 'gemini' &&
      geminiRawList?.appSupported === true &&
      geminiRawList?.apiSupported === true,
  );
  const geminiRawBothRestricted = Boolean(
    platform === 'gemini' &&
      (geminiRawList?.appSupported === false && geminiRawList?.apiSupported === false
        ? true
        : !geminiRefCountry &&
          safeVerdict?.usesDifferentEgress &&
          safeVerdict.apiProbeStatus === 'pass' &&
          safeVerdict.appSupported === false),
  );
  const isGeminiListCleanButApiRestricted = Boolean(
    platform === 'gemini' &&
      geminiRawBothSupported &&
      (safeVerdict?.apiProbeStatus === 'restricted' ||
        safeVerdict?.endpoints?.some((ep) => ep.status === 'restricted')),
  );
  const isGeminiUnknownCountryApiRestricted = Boolean(
    platform === 'gemini' &&
      !geminiRefCountry &&
      geminiRawList?.appSupported === null &&
      (safeVerdict?.apiProbeStatus === 'restricted' ||
        safeVerdict?.endpoints?.some((ep) => ep.status === 'restricted')),
  );
  const isGeminiListRestrictedButApiPass = Boolean(
    platform === 'gemini' &&
      geminiRawBothRestricted &&
      safeVerdict?.apiProbeStatus === 'pass',
  );
  const nonGeminiRefCountry =
    platform !== 'gemini'
      ? (normalizeCountryCode(safeVerdict?.seenCountry) ??
          normalizeCountryCode(report?.geo.primary.countryCode) ??
          normalizeCountryCode(earlySiteCountry))
      : null;
  const nonGeminiInSupportedList =
    platform !== 'gemini'
      ? (typeof safeVerdict?.inSupportedList === 'boolean'
          ? safeVerdict.inSupportedList
          : isCountrySupportedForPlatform(platform, nonGeminiRefCountry))
      : null;
  const isNonGeminiListCleanButApiRestricted = Boolean(
    platform !== 'gemini' &&
      nonGeminiInSupportedList === true &&
      (safeVerdict?.apiProbeStatus === 'restricted' ||
        safeVerdict?.endpoints?.some((ep) => ep.status === 'restricted')),
  );
  const isNonGeminiUnknownCountryApiRestricted = Boolean(
    platform !== 'gemini' &&
      nonGeminiInSupportedList === null &&
      (safeVerdict?.apiProbeStatus === 'restricted' ||
        safeVerdict?.endpoints?.some((ep) => ep.status === 'restricted')),
  );

  // Exit IP Profile Facts
  const exitCountryCode = platformCountry ?? report?.geo.primary.countryCode ?? null;
  const exitCountryName =
    report?.geo.primary.countryName ||
    (exitCountryCode ? countryCodeToZhName(exitCountryCode) : '未知');
  const exitCity = report?.geo.primary.city || report?.geo.primary.region || null;
  const ipPurityTier = getTierMeta(report?.score.grade ?? 'insufficient');

  const ipv6BannerMessage =
    platform === 'gemini'
      ? '检测到活跃 IPv6 双栈出口：Google 服务高度优先走 IPv6，若 IPv6 与 IPv4 出口地区不一致极易触发地区受限。'
      : platform === 'claude'
        ? '检测到活跃 IPv6 双栈出口：Claude 部分连接可能经由 IPv6 分流或关联静态网段特征，请核对双栈出口地区是否一致。'
        : '检测到活跃 IPv6 双栈出口：请核对 IPv4 与 IPv6 出口归属地一致，避免会话层出现归属抖动。';

  return (
    <div
      className="mb-4 overflow-hidden rounded-xl border"
      data-replay-block=""
      style={{
        borderColor: activeVisual
          ? `color-mix(in srgb, ${activeVisual.vividVar} 28%, var(--border-default))`
          : 'var(--border-default)',
        background: 'var(--bg-paper)',
      }}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* ==================== LEFT COLUMN (5 cols on lg): Holistic Score Ring + 5-Tier Spectrum + Critical Banners ==================== */}
        <div
          className="flex flex-col justify-between gap-2.5 border-b p-3 max-[374px]:px-2.5 sm:gap-3.5 sm:p-5 lg:col-span-5 lg:border-r lg:border-b-0"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div>
            {/* Micro label + Risk Index */}
            <div className="mb-1.5 flex items-center justify-between gap-2 sm:mb-3">
              <span
                className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <span>{platformName} 环境评分</span>
                <InfoTip
                  align="left"
                  label="评分与边界说明"
                  content={scoreExplanationContent}
                />
              </span>
              {isLoading ? (
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  检测中…
                </span>
              ) : null}
            </div>

            {/* Ring + 5-Tier Badge + Ban-Risk Severity Subtitle (compact horizontal on mobile so first action fits inside 390x844 viewport) */}
            <div className="flex flex-row items-center gap-3 text-left sm:gap-4">
              <div
                className="qc-ai-orb max-sm:!w-[128px]"
                style={{ '--qc-tier-ink': activeVisual?.toneVar ?? 'var(--ink-secondary)' } as CSSProperties}
              >
                <ScoreGauge
                  scanComplete={scanComplete && isSettled}
                  value={isSettled ? targetScore : null}
                  tierIndex={isSettled ? aiTierIndex(assessment?.tier) : null}
                  runKey={runKey}
                  tierName={isLoading ? '检测中' : isSettled && assessment ? assessment.tierLabel : '未评估'}
                  loading={isLoading}
                  scale={AI_GAUGE_SCALE}
                  segmentColors={AI_SEGMENT_COLORS}
                  subject={`${platformName} 综合环境分`}
                />
              </div>

              <div className="min-w-0 flex-1">
                {/* 5-tier Ban/Risk Severity Badge */}
                <span
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-[13.5px] leading-tight font-bold max-[374px]:gap-1 max-[374px]:px-1.5 max-[374px]:text-[12px] max-[374px]:text-balance"
                  style={
                    isSettled && activeVisual
                      ? { background: activeVisual.bgVar, color: activeVisual.toneVar }
                      : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }
                  }
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full max-[350px]:hidden ${isLoading ? 'animate-breathe' : ''}`}
                    style={{
                      background:
                        isSettled && activeVisual ? activeVisual.vividVar : 'var(--vivid-tier0)',
                    }}
                  />
                  <span>
                    {isSettled && activeVisual
                      ? activeVisual.badgeText
                      : isErrorNoReport
                        ? '暂未识别公网出口'
                        : '正在综合评估风控等级…'}
                  </span>
                </span>

                {/* Explicit Ban-Risk Severity Subtitle (concise plain Chinese) */}
                {isSettled && assessment && activeVisual ? (
                  <>
                    <p
                      className="m-0 mt-2 text-[14px] leading-[1.55] text-pretty max-[374px]:text-[13px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {activeVisual.severitySubtitle}
                    </p>
                    {/* Claude 页固定提示：分数只是网络层参考，避免被误读为平台判定 */}
                    {platform === 'claude' ? (
                      <p
                        className="m-0 mt-1.5 text-[11.5px] leading-[1.5]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        网络层参考分，不是 Anthropic 的风控判定
                      </p>
                    ) : null}
                  </>
                ) : isLoading ? (
                  <div className="mt-2 space-y-1.5">
                    <div className="skeleton-shimmer h-3.5 w-36 max-w-full rounded" />
                    <div className="skeleton-shimmer h-3 w-full max-w-[210px] rounded" />
                  </div>
                ) : (
                  <div className="mt-2">
                    <p className="m-0 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      请检查本机网络连接后重试；AI 平台检测仅支持本机出口实测，查其他 IP 纯净度请前往首页。
                    </p>
                    <button
                      type="button"
                      onClick={onRetest}
                      className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>重新识别</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 5-Segment Risk Spectrum Bar (clean, minimal) */}
            <div className="mt-2.5 pt-1 sm:mt-4 sm:pt-2" aria-label="5 档 AI 环境风控标尺">
              <div className="relative">
                <div className="grid grid-cols-5 gap-[3px]">
                  {AI_RISK_TIERS.map((tierItem) => {
                    const visual = AI_TIER_VISUAL[tierItem.tier];
                    const isActive = isSettled && assessment?.tier === tierItem.tier;
                    return (
                      <div
                        key={tierItem.tier}
                        title={`${tierItem.label}（${tierItem.range} 分）`}
                        className="h-[7px] rounded-[2px] transition-opacity duration-300 first:rounded-l-full last:rounded-r-full"
                        style={{
                          background: visual.vividVar,
                          opacity: isSettled ? (isActive ? 1 : 0.25) : 0.2,
                        }}
                      />
                    );
                  })}
                </div>
                {isSettled && markerPercent !== null && activeVisual ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 h-[13px] w-[13px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 transition-[left] duration-500"
                    style={{
                      left: `${markerPercent}%`,
                      background: activeVisual.vividVar,
                      borderColor: 'var(--bg-paper)',
                      boxShadow:
                        '0 0 0 2px color-mix(in srgb, var(--ink-primary) 22%, transparent), 0 1px 4px rgba(0,0,0,0.22)',
                    }}
                  />
                ) : null}
              </div>

              <div className="mt-2 grid grid-cols-5 gap-[3px] text-center leading-none">
                {AI_RISK_TIERS.map((tierItem) => {
                  const visual = AI_TIER_VISUAL[tierItem.tier];
                  const isActive = isSettled && assessment?.tier === tierItem.tier;
                  return (
                    <span
                      key={tierItem.tier}
                      className={`text-[12px] ${isActive ? 'font-bold' : 'font-medium'}`}
                      style={{ color: isActive ? visual.toneVar : 'var(--ink-muted)' }}
                    >
                      {visual.shortLabel}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Hard Restricted Region Alert Banner + IPv6 Dual-Stack Alert Banner */}
          <div className="space-y-2">
            {hasHardRegionRestriction ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[12px] leading-[1.55]"
                style={{
                  borderColor: 'color-mix(in srgb, var(--tone-bad) 45%, var(--border-default))',
                  background: 'var(--tone-bad-bg)',
                  color: 'var(--tone-bad)',
                }}
              >
                <ShieldAlert className="mt-[2px] h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-bold">
                    {isGeminiListCleanButApiRestricted ? (
                      <>
                        Gemini API 实测地区受限：{countryCodeToFlag(exitCountryCode)}{' '}
                        {exitCountryName}
                        {exitCountryCode ? ` (${exitCountryCode})` : ''}
                      </>
                    ) : isGeminiUnknownCountryApiRestricted ? (
                      <>Gemini API 实测地区受限：地区未知</>
                    ) : isNonGeminiListCleanButApiRestricted ? (
                      <>
                        {platformName} 本次接口返回地区受限：{countryCodeToFlag(exitCountryCode)}{' '}
                        {exitCountryName}
                        {exitCountryCode ? ` (${exitCountryCode})` : ''}
                      </>
                    ) : isNonGeminiUnknownCountryApiRestricted ? (
                      <>{platformName} 本次接口返回地区受限：地区未知</>
                    ) : (
                      <>
                        位于已知受限名单：{countryCodeToFlag(exitCountryCode)}{' '}
                        {exitCountryName}
                        {exitCountryCode ? ` (${exitCountryCode})` : ''}
                      </>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11.5px] opacity-95">
                    {isGeminiListCleanButApiRestricted ? (
                      <>
                        出口地区未列为受限，但 Gemini API 实测返回地区受限，综合评分已触发硬上限封顶
                        {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
                      </>
                    ) : isGeminiUnknownCountryApiRestricted ? (
                      <>
                        当前出口地区未确认，但 Gemini API 实测返回地区受限，综合评分已触发硬上限封顶
                        {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
                      </>
                    ) : isNonGeminiListCleanButApiRestricted ? (
                      <>
                        参考地区未列为受限，但本次 {platformName} 接口实测返回地区受限（可能受跨区广播或入口策略影响），综合评分已触发硬上限封顶
                        {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
                      </>
                    ) : isNonGeminiUnknownCountryApiRestricted ? (
                      <>
                        当前出口参考地区未知，但本次 {platformName} 接口实测返回地区受限，综合评分已触发硬上限封顶
                        {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
                      </>
                    ) : (
                      <>
                        当前出口地区位于 {platformName} 已知受限名单内，访问通常会受到地域限制，综合评分已触发硬上限封顶
                        {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
                      </>
                    )}
                    {/* Claude 的地区名单需标注依据与同步日期 */}
                    {platform === 'claude' ? (
                      <>
                        {' '}
                        依据{' '}
                        <a
                          href="https://www.anthropic.com/legal/supported-regions"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline underline-offset-2"
                        >
                          Anthropic Supported Regions Policy
                        </a>{' '}
                        · 同步于 {AI_REGION_SNAPSHOT_DATE}
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : hasGeminiSingleTrackRestriction ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[12px] leading-[1.55]"
                style={{
                  borderColor: 'color-mix(in srgb, var(--tone-warn) 45%, var(--border-default))',
                  background: 'var(--tone-warn-bg)',
                  color: 'var(--tone-warn)',
                }}
              >
                <AlertTriangle className="mt-[2px] h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  {isGeminiListRestrictedButApiPass ? (
                    <>
                      <div className="font-bold">
                        Gemini 双轨策略提示：出口地区位于 Gemini 双轨受限名单内，仅 API 实测有响应
                      </div>
                      <div className="mt-0.5 text-[11.5px]">
                        当前参照地区在网页 App 与开发者 API 双轨名单中均属受限，仅实测 API 有响应（推测存在独立分流），网页端与 App 仍可能触发地区拦截。
                      </div>
                    </>
                  ) : isGeminiListCleanButApiRestricted ? (
                    <>
                      <div className="font-bold">
                        Gemini 双轨策略提示：出口地区未列为受限，但 Gemini API 实测返回地区受限
                      </div>
                      <div className="mt-0.5 text-[11.5px]">
                        当前参照地区在双轨名单中未列为受限，但实测接口返回地区受限，可能与 Google GeoIP 判定滞后或路由出口差异有关。
                      </div>
                    </>
                  ) : isGeminiGenuineSingleTrackApiOnly ? (
                    <>
                      <div className="font-bold">
                        Gemini 双轨策略提示：当前出口仅 Gemini API 受限（网页/App 未列为受限名单，仅有名单参考）
                      </div>
                      <div className="mt-0.5 text-[11.5px]">
                        当前出口地区在 Gemini API 地区名单中受限
                        {safeVerdict?.apiProbeStatus === 'restricted' ? '且接口实测返回地区受限' : ''}
                        ；网页/App 暂未列为受限名单（仅有名单参考，另受 Google 账号归属地影响）。
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="font-bold">Gemini 双轨策略提示：当前地区仅单轨放行</div>
                      <div className="mt-0.5 text-[11.5px]">
                        网页 App 与开发者 API 名单分开维护，未支持一侧将触发地区拦截。
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : null}

            {hasIpv6DualStack ? (
              <div
                className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] leading-[1.52]"
                style={{
                  borderColor: 'color-mix(in srgb, var(--vivid-tier3) 38%, var(--border-default))',
                  background: 'var(--tone-warn-bg)',
                  color: 'var(--tone-warn)',
                }}
              >
                <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" />
                <span>{ipv6BannerMessage}</span>
              </div>
            ) : null}

            {/* Mobile-only first-screen primary action bar (single-row title + button so CTA fits comfortably <= 820px on 390x844) */}
            {resolvedTopAction ? (() => {
              const isSevereTop =
                resolvedTopAction.severity === 'critical' ||
                resolvedTopAction.severity === 'high';
              const topTitle = maskIpsInText(resolvedTopAction.title, maskIp);
              const topObserved = resolvedTopAction.observed
                ? maskIpsInText(resolvedTopAction.observed, maskIp)
                : null;
              return (
                <div
                  data-mobile-top-action="true"
                  className="flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 sm:hidden"
                  style={{
                    borderColor: isSevereTop
                      ? 'color-mix(in srgb, var(--tone-bad) 36%, var(--border-default))'
                      : 'color-mix(in srgb, var(--tone-warn) 36%, var(--border-default))',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <span
                      className="inline-block rounded px-1.5 py-[1px] text-[11px] font-semibold"
                      style={{
                        background: isSevereTop ? 'var(--tone-bad-bg)' : 'var(--tone-warn-bg)',
                        color: isSevereTop ? 'var(--tone-bad)' : 'var(--tone-warn)',
                      }}
                    >
                      首要处理
                    </span>
                    <div
                      className="mt-0.5 line-clamp-2 text-[13px] font-bold leading-[1.35]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {topTitle}
                    </div>
                  </div>
                  {resolvedTopAction.guide ? (
                    <div className="shrink-0 [&_.qc-guide-open-hint]:hidden [&_.qc-guide-trigger-row]:mt-0">
                      <ActionGuideTrigger
                        title={topTitle}
                        guide={resolvedTopAction.guide}
                        tone={isSevereTop ? 'bad' : 'warn'}
                        observed={topObserved}
                        onRetest={onRetest}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })() : null}
          </div>
        </div>

        {/* ==================== RIGHT COLUMN (7 cols on lg): Clean Egress Strip + Key Factors ==================== */}
        <div className="flex flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-7">
          {/* Top Bar: Clean inline IP summary + status badge */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold"
                style={{
                  background: reachabilityPillStyle.bg,
                  color: reachabilityPillStyle.color,
                }}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${isLoading ? 'animate-breathe' : ''}`}
                  style={{ background: reachabilityPillStyle.dot }}
                />
                <span>{heroStatusBadgeLabel}</span>
              </span>

              {report ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="inline-flex items-center rounded-full px-2.5 py-[2px] text-[12px] font-semibold"
                    style={getToneColors(
                      getIpTypeTone(report.ipType, report.ipTypeReasonCode),
                    )}
                  >
                    {report.ipTypeLabel}
                  </span>
                  <span className="text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                    · {report.nativeCheck.label}
                  </span>
                </div>
              ) : null}
            </div>

            {report ? (
              <button
                type="button"
                onClick={onInspectScore}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-[13px] font-semibold transition-colors hover:border-[var(--border-strong)]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                  color: ipPurityTier.toneVar,
                }}
                title="查看完整 IP 扣分账单"
              >
                <span>
                  IP 纯净度 {report.score.insufficientEvidence ? '—' : `${report.score.value} 分`}
                </span>
                <ArrowDownRight className="h-3 w-3" />
              </button>
            ) : null}
          </div>

          {report?.ipTypeEvidence ? (
            <p
              data-nosnippet
              className="m-0 -mt-2 text-[12.5px] leading-[1.55] break-words"
              style={{ color: 'var(--ink-secondary)' }}
            >
              判定依据：{maskIpsInText(report.ipTypeEvidence, maskIp)}
            </p>
          ) : null}

          {/* 3-Path Egress Comparison Strip (airy, scannable) */}
          <div
            className="rounded-xl border p-3.5"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
            }}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <span
                className="inline-flex items-center gap-1.5 font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <GitFork className="h-3.5 w-3.5" style={{ color: 'var(--ink-secondary)' }} />
                <span>{isLookup ? '查询目标 IP' : '出口线路对比'}</span>
              </span>
              {!isLookup && isSettled ? (
                isConfirmedIpSplit ? (
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-semibold"
                      style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>线路不一致</span>
                    </span>
                    <InfoTip
                      align="right"
                      label="线路不一致说明"
                      content={`你访问本站与访问 ${platformName} 走了不同出口 IP，部分功能可能因出口切换触发额外校验。`}
                    />
                  </span>
                ) : isInferredRegionSplit ? (
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-semibold"
                      style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>地区响应不同</span>
                    </span>
                    <InfoTip
                      align="right"
                      label="地区响应不同说明"
                      content="平台地区响应与本站不同（出口 IP 未回显，无法直接比对两端地址）"
                    />
                  </span>
                ) : hasVerifiedParity ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-semibold"
                    style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>本站与平台出口相同</span>
                  </span>
                ) : isSiteExitUnobservedWithPlatformEcho ? (
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-medium"
                      style={{ background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' }}
                    >
                      <span>本站出口未测得</span>
                    </span>
                    <InfoTip
                      align="right"
                      label="本站出口未测得说明"
                      content="本站出口未测得，暂无法比对两端地址。"
                    />
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-medium"
                    style={{ background: 'var(--tone-neutral-bg)', color: 'var(--ink-secondary)' }}
                  >
                    <span>平台出口未测得</span>
                  </span>
                )
              ) : null}
            </div>

            {isLookup ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-[12.5px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  background: 'var(--bg-paper)',
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Globe2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-secondary)' }} />
                  <span className="font-mono-qc break-all font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {formatDisplayIp(siteIp, maskIp)}
                  </span>
                  {exitCountryCode ? (
                    <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      {countryCodeToFlag(exitCountryCode)} {exitCountryName}
                    </span>
                  ) : null}
                </div>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  查询模式未测本机
                </span>
              </div>
            ) : (
              <>
                {isSettled && (hasVerifiedParity || isPlatformExitUnobserved) ? (
                  <button
                    type="button"
                    onClick={() => setMobileExitsOpen((prev) => !prev)}
                    aria-expanded={mobileExitsOpen}
                    className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left sm:hidden"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {hasVerifiedParity ? '本站与平台出口相同' : '平台出口未测得'} ·{' '}
                        {mobileExitsOpen ? '收起 3 条线路' : '展开 3 条线路'}
                      </div>
                      <div
                        className="font-mono-qc mt-0.5 break-all text-[12px]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {hasVerifiedParity
                          ? `${formatDisplayIp(observedPlatformIp, maskIp)}${
                              exitCountryCode
                                ? ` · ${countryCodeToFlag(exitCountryCode)} ${exitCountryName}`
                                : ''
                            }`
                          : `本站 ${formatDisplayIp(siteIp, maskIp)} · 平台实测未回显`}
                      </div>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                        mobileExitsOpen ? 'rotate-180' : ''
                      }`}
                      style={{ color: 'var(--ink-secondary)' }}
                    />
                  </button>
                ) : null}

                <div
                  className={`${
                    isSettled && (hasVerifiedParity || isPlatformExitUnobserved) && !mobileExitsOpen
                      ? 'hidden sm:grid'
                      : 'grid'
                  } ${isSettled && (hasVerifiedParity || isPlatformExitUnobserved) && mobileExitsOpen ? 'mt-2.5 sm:mt-0' : ''} grid-cols-1 gap-3 sm:grid-cols-3`}
                >
                  {/* Path 1: China Direct */}
                  <div
                    className="rounded-xl border px-3.5 py-3"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <div className="text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      国内出口
                    </div>
                    {isLoading ? (
                      <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                    ) : (
                      <>
                        <div
                          className="font-mono-qc mt-1 break-all text-[14.5px] leading-[1.35] font-bold sm:text-[15.5px]"
                          style={{ color: chinaIp ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                          title={chinaIp ? formatDisplayIp(chinaIp, maskIp) : '未测到'}
                        >
                          {chinaIp ? formatDisplayIp(chinaIp, maskIp) : '未测到'}
                        </div>
                        <div className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                          {chinaIp && chinaCountry
                            ? `${countryCodeToFlag(chinaCountry)} ${countryCodeToZhName(chinaCountry)}`
                            : '无国内直连'}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Path 2: Site / CF */}
                  <div
                    className="rounded-xl border px-3.5 py-3"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <div className="text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      本站出口
                    </div>
                    {isLoading ? (
                      <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                    ) : (
                      <>
                        <div
                          className="font-mono-qc mt-1 break-all text-[14.5px] leading-[1.35] font-bold sm:text-[15.5px]"
                          style={{ color: siteIp ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                          title={siteIp ? formatDisplayIp(siteIp, maskIp) : '—'}
                        >
                          {siteIp ? formatDisplayIp(siteIp, maskIp) : '—'}
                        </div>
                        <div className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                          {siteCountry
                            ? `${countryCodeToFlag(siteCountry)} ${countryCodeToZhName(siteCountry)}`
                            : isSettled && !siteIp
                              ? '未测得'
                              : '识别中'}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Path 3: Platform Actual */}
                  <div
                    className="rounded-xl border px-3.5 py-3"
                    style={{
                      borderColor:
                        isConfirmedIpSplit || isInferredRegionSplit
                          ? 'color-mix(in srgb, var(--tone-warn) 42%, var(--border-default))'
                          : 'var(--border-hairline)',
                      background: 'var(--bg-paper)',
                    }}
                  >
                    <div className="text-[12.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {platformName} 出口
                    </div>
                    {isLoading ? (
                      <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                    ) : (
                      <>
                        <div
                          className="font-mono-qc mt-1 break-all text-[14.5px] leading-[1.35] font-bold sm:text-[15.5px]"
                          style={{
                            color: observedPlatformIp
                              ? 'var(--ink-primary)'
                              : 'var(--ink-secondary)',
                          }}
                          title={
                            observedPlatformIp
                              ? formatDisplayIp(observedPlatformIp, maskIp)
                              : '未测得'
                          }
                        >
                          {observedPlatformIp
                            ? formatDisplayIp(observedPlatformIp, maskIp)
                            : '未测得'}
                        </div>
                        <div className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                          {observedPlatformIp && platformCountry
                            ? `${countryCodeToFlag(platformCountry)} ${countryCodeToZhName(platformCountry)}`
                            : observedPlatformIp
                              ? '已回显出口'
                              : isInferredRegionSplit
                                ? '出口 IP 未回显 · 地区响应与本站不同'
                                : '平台实测未回显'}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {isInferredRegionSplit ? (
                  <p
                    className="mt-2.5 mb-0 text-[12px] leading-[1.55]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    平台地区响应与本站不同（出口 IP 未回显，无法直接比对两端地址）。
                  </p>
                ) : isSiteExitUnobservedWithPlatformEcho ? (
                  <p
                    className="mt-2.5 mb-0 text-[12px] leading-[1.55]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    本站出口未测得，暂无法比对两端地址。
                  </p>
                ) : null}
              </>
            )}
          </div>

          {/* Key Factors (compact pills; full explanation in InfoTip!) */}
          <div className="pt-1">
            <div className="mb-2.5 flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
              <span>主要影响项</span>
              <InfoTip
                align="left"
                label="扣分原因说明"
                content={
                  isSettled && assessment
                    ? maskIpsInText(assessment.summary, maskIp)
                    : '展示对本次环境评分影响最大的核心因素。'
                }
              />
            </div>

            {isLoading ? (
              <div className="flex flex-wrap gap-2">
                <div className="skeleton-shimmer h-7 w-36 rounded-lg" />
                <div className="skeleton-shimmer h-7 w-32 rounded-lg" />
              </div>
            ) : isSettled && assessment ? (
              <div className="flex flex-wrap gap-2">
                {assessment.factors.slice(0, 4).map((factor) => {
                  const st = FACTOR_STYLE[factor.severity];
                  const impactTag =
                    factor.severity === 'positive'
                      ? '正常'
                      : `${factor.impact}`;
                  return (
                    <span
                      key={factor.id}
                      title={maskIpsInText(factor.detail, maskIp)}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] leading-tight"
                      style={{
                        background: st.bg,
                        borderColor: st.border,
                        color: st.color,
                      }}
                    >
                      <span className="truncate font-medium">
                        {maskIpsInText(factor.label, maskIp)}
                      </span>
                      <span
                        className="font-mono-qc tabular-nums-qc shrink-0 rounded px-1.5 py-[1px] text-[11.5px] font-bold"
                        style={{ background: st.badgeBg }}
                      >
                        {impactTag}
                      </span>
                    </span>
                  );
                })}
              </div>
            ) : (
              <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                暂未获取到评分项
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
