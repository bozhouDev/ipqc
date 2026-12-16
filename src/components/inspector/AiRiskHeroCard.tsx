'use client';

import { animate, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDownRight,
  CheckCircle2,
  GitFork,
  Globe2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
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
import { AI_REGION_SNAPSHOT_DATE } from '@/lib/probes/ai-platforms';
import { AI_RISK_DISCLAIMER, AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import {
  PLATFORM_STATUS_LABELS,
  type AiEnvironmentAssessment,
  type AiRiskFactor,
  type AiRiskTier,
  type EgressReport,
  type IpReport,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';

/** 270° 环形读数：r=52，周长 326.73，可见弧 245.04 */
const R = 52;
const CIRC = 2 * Math.PI * R;
const SWEEP = CIRC * 0.75;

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
  platform: PlatformId;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini';
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  egress: EgressReport | null;
  hasRealIpReport: boolean;
  isLookup: boolean;
  isScanning: boolean;
  isErrorNoReport: boolean;
  maskIp: boolean;
  onToggleMaskIp: () => void;
  onInspectScore: () => void;
  onRetest: () => void;
}

export function AiRiskHeroCard({
  platform,
  platformName,
  assessment,
  verdict,
  report,
  egress,
  hasRealIpReport,
  isLookup,
  isScanning,
  isErrorNoReport,
  maskIp,
  onToggleMaskIp,
  onInspectScore,
  onRetest,
}: AiRiskHeroCardProps) {
  const prefersReducedMotion = useReducedMotion();
  const [animatedVal, setAnimatedVal] = useState(0);
  const gradId = `ai-gauge-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  // Zero premature green flash: hold final AI risk readout until full scan settles in self mode
  const isSettled = Boolean(
    hasRealIpReport && assessment && (isLookup || !isScanning),
  );
  const isLoading = !isErrorNoReport && !isSettled;
  const safeVerdict = isSettled ? verdict : null;
  const targetScore = isSettled && assessment ? Math.max(0, Math.min(100, assessment.score)) : 0;

  useEffect(() => {
    if (!isSettled) {
      setAnimatedVal(0);
      return;
    }
    if (prefersReducedMotion) {
      setAnimatedVal(targetScore);
      return;
    }
    const controls = animate(0, targetScore, {
      type: 'spring',
      stiffness: 72,
      damping: 18,
      mass: 0.9,
      onUpdate: (latest) => setAnimatedVal(Math.max(0, Math.min(100, latest))),
    });
    return () => controls.stop();
  }, [targetScore, isSettled, prefersReducedMotion]);

  const activeVisual =
    isSettled && assessment ? AI_TIER_VISUAL[assessment.tier] : null;
  const ratio = isSettled ? animatedVal / 100 : 0;
  const displayScore = isLoading ? '' : isSettled ? String(Math.round(animatedVal)) : '—';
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

  // Hard Restricted Region Alert
  const hasHardRegionRestriction = Boolean(
    isSettled &&
      (safeVerdict?.status === 'unsupported' ||
        safeVerdict?.riskTone === 'region-restricted' ||
        assessment?.factors.some((f) => f.id === 'region_unsupported')),
  );
  const hasGeminiSingleTrackRestriction = Boolean(
    isSettled &&
      !hasHardRegionRestriction &&
      platform === 'gemini' &&
      assessment?.factors.some((f) => f.id === 'region_single_track_unsupported'),
  );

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

  const platformIp = safeVerdict?.seenIp ?? safeVerdict?.targetIp ?? null;
  const platformCountry =
    safeVerdict?.seenCountry ?? (isLookup ? report?.geo.primary.countryCode ?? null : null);
  const isPlatformSplit = Boolean(
    isSettled &&
      !isLookup &&
      (safeVerdict?.usesDifferentEgress ||
        (platformIp && siteIp && platformIp !== siteIp)),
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
          className="flex flex-col justify-between gap-3.5 border-b p-4 sm:p-5 lg:col-span-5 lg:border-r lg:border-b-0"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div>
            {/* Micro label + Risk Index */}
            <div className="mb-3 flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1.5 text-[14px] font-semibold"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <span>{platformName} 环境评分</span>
                <InfoTip
                  align="left"
                  label="评分与边界说明"
                  content={
                    assessment?.hardCapApplied
                      ? `满分 100，越高越稳妥。当前受「${assessment.hardCapApplied.reason}」限制。${AI_RISK_DISCLAIMER}`
                      : `满分 100，越高越稳妥。综合评估地区、IP 信誉、防泄露与浏览器特征。${AI_RISK_DISCLAIMER}`
                  }
                />
              </span>
              {isLoading ? (
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  检测中…
                </span>
              ) : null}
            </div>

            {/* Ring + 5-Tier Badge + Ban-Risk Severity Subtitle */}
            <div className="flex items-center gap-3.5 sm:gap-4">
              <div
                className="relative h-[108px] w-[108px] shrink-0 sm:h-[120px] sm:w-[120px]"
                role="img"
                aria-label={
                  isSettled && assessment
                    ? `${platformName} 综合环境分 ${assessment.score} 分，${activeVisual?.badgeText}`
                    : isErrorNoReport
                      ? '暂未能识别公网出口'
                      : `正在测算 ${platformName} 综合环境分`
                }
              >
                <svg
                  viewBox="0 0 132 132"
                  className="h-full w-full overflow-visible"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id={gradId} x1="0" y1="1" x2="1" y2="0">
                      <stop
                        offset="0%"
                        style={{
                          stopColor: activeVisual?.vividVar ?? 'var(--vivid-tier0)',
                          stopOpacity: 0.72,
                        }}
                      />
                      <stop
                        offset="100%"
                        style={{
                          stopColor: activeVisual?.vividVar ?? 'var(--vivid-tier0)',
                        }}
                      />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="66"
                    cy="66"
                    r={R}
                    fill="none"
                    strokeWidth={10}
                    strokeLinecap="round"
                    strokeDasharray={`${SWEEP} ${CIRC}`}
                    transform="rotate(135 66 66)"
                    style={{ stroke: 'var(--gauge-track)' }}
                  />
                  {isLoading ? (
                    <circle
                      cx="66"
                      cy="66"
                      r={R}
                      fill="none"
                      strokeWidth={10}
                      strokeLinecap="round"
                      strokeDasharray={`${SWEEP * 0.2} ${CIRC}`}
                      className="gauge-spin"
                      style={{ stroke: 'var(--vivid-tier0)', opacity: 0.65 }}
                    />
                  ) : (
                    <circle
                      cx="66"
                      cy="66"
                      r={R}
                      fill="none"
                      strokeWidth={10}
                      strokeLinecap="round"
                      strokeDasharray={`${Math.max(0.001, SWEEP * ratio)} ${CIRC}`}
                      transform="rotate(135 66 66)"
                      style={{
                        stroke: `url(#${gradId})`,
                        opacity: isSettled ? 1 : 0,
                      }}
                    />
                  )}
                </svg>

                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-0.5">
                  {isLoading ? (
                    <span className="skeleton-shimmer h-7 w-11 rounded-lg" />
                  ) : (
                    <span
                      className={`font-display-num leading-none font-bold ${
                        displayScore.length >= 3
                          ? 'text-[34px] sm:text-[38px]'
                          : 'text-[40px] sm:text-[46px]'
                      }`}
                      style={{
                        color: isErrorNoReport ? 'var(--ink-muted)' : 'var(--ink-primary)',
                      }}
                    >
                      {displayScore}
                    </span>
                  )}
                  <span
                    className="font-mono-qc mt-1 text-[11.5px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {isSettled ? '/ 100' : isLoading ? '核验中' : '未评估'}
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1">
                {/* 5-tier Ban/Risk Severity Badge */}
                <span
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-[13.5px] leading-tight font-bold"
                  style={
                    isSettled && activeVisual
                      ? { background: activeVisual.bgVar, color: activeVisual.toneVar }
                      : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }
                  }
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${isLoading ? 'animate-breathe' : ''}`}
                    style={{
                      background:
                        isSettled && activeVisual ? activeVisual.vividVar : 'var(--vivid-tier0)',
                    }}
                  />
                  <span className="truncate">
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
                      className="m-0 mt-2 text-[14px] leading-[1.55]"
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
                    <div className="skeleton-shimmer h-3.5 w-36 rounded" />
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
            <div className="mt-4 pt-2" aria-label="5 档 AI 环境风控标尺">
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
                    受限地区硬拦截：{countryCodeToFlag(exitCountryCode)}{' '}
                    {exitCountryName}
                    {exitCountryCode ? ` (${exitCountryCode})` : ''}
                  </div>
                  <div className="mt-0.5 text-[11.5px] opacity-95">
                    当前出口地区不在 {platformName} 支持列表内，网络层即会拒绝访问，综合评分已触发硬上限封顶
                    {assessment?.hardCapApplied ? `（≤ ${assessment.hardCapApplied.cap} 分）` : ''}。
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
                  <div className="font-bold">Gemini 双轨策略提示：当前地区仅单轨放行</div>
                  <div className="mt-0.5 text-[11.5px]">
                    网页 App 与开发者 API 名单分开维护，未支持一侧将触发地区拦截。
                  </div>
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
                <span>{refinedStatusHint ?? strictStatusLabel}</span>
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
              className="m-0 -mt-2 text-[11.5px] leading-[1.45] break-words"
              style={{ color: 'var(--ink-muted)' }}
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
                <GitFork className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
                <span>{isLookup ? '查询目标 IP' : '出口线路对比'}</span>
              </span>
              {!isLookup && isSettled ? (
                isPlatformSplit ? (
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
                ) : (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2.5 py-[2px] text-[12px] font-semibold"
                    style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>线路一致</span>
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
                  <Globe2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
                  <span className="font-mono-qc truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {formatDisplayIp(siteIp, maskIp)}
                  </span>
                  {exitCountryCode ? (
                    <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      {countryCodeToFlag(exitCountryCode)} {exitCountryName}
                    </span>
                  ) : null}
                </div>
                <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  查询模式未测本机
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {/* Path 1: China Direct */}
                <div
                  className="rounded-xl border px-3.5 py-3"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                    国内出口
                  </div>
                  {isLoading ? (
                    <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                  ) : (
                    <>
                      <div
                        className="font-mono-qc mt-1 truncate text-[16px] font-bold sm:text-[17px]"
                        style={{ color: chinaIp ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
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
                  <div className="text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                    本站出口
                  </div>
                  {isLoading ? (
                    <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                  ) : (
                    <>
                      <div
                        className="font-mono-qc mt-1 truncate text-[16px] font-bold sm:text-[17px]"
                        style={{ color: siteIp ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                        title={siteIp ? formatDisplayIp(siteIp, maskIp) : '—'}
                      >
                        {siteIp ? formatDisplayIp(siteIp, maskIp) : '—'}
                      </div>
                      <div className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                        {siteCountry
                          ? `${countryCodeToFlag(siteCountry)} ${countryCodeToZhName(siteCountry)}`
                          : '识别中'}
                      </div>
                    </>
                  )}
                </div>

                {/* Path 3: Platform Actual */}
                <div
                  className="rounded-xl border px-3.5 py-3"
                  style={{
                    borderColor: isPlatformSplit
                      ? 'color-mix(in srgb, var(--tone-warn) 42%, var(--border-default))'
                      : 'var(--border-hairline)',
                    background: 'var(--bg-paper)',
                  }}
                >
                  <div className="text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {platformName} 出口
                  </div>
                  {isLoading ? (
                    <div className="skeleton-shimmer mt-1.5 h-5 w-28 rounded" />
                  ) : (
                    <>
                      <div
                        className="font-mono-qc mt-1 truncate text-[16px] font-bold sm:text-[17px]"
                        style={{ color: platformIp ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                        title={platformIp ? formatDisplayIp(platformIp, maskIp) : '沿用主出口'}
                      >
                        {platformIp ? formatDisplayIp(platformIp, maskIp) : '沿用主出口'}
                      </div>
                      <div className="mt-1 text-[13px]" style={{ color: 'var(--ink-secondary)' }}>
                        {platformCountry
                          ? `${countryCodeToFlag(platformCountry)} ${countryCodeToZhName(platformCountry)}`
                          : '待回显'}
                      </div>
                    </>
                  )}
                </div>
              </div>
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
