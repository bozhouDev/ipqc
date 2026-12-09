'use client';

import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Globe2,
  Info,
  Layers,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import Link from 'next/link';
import {
  InspectionWorkbench,
  type DedicatedRenderContext,
} from '@/components/inspector/InspectionWorkbench';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  getPlatformTone,
  getTierMeta,
} from '@/components/ui/theme-tokens';
import {
  PLATFORM_DISCLAIMER,
  PLATFORM_STATUS_LABELS,
  type IpReport,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';

type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

const TONE_PILL: Record<Tone, { bg: string; color: string; dot: string }> = {
  ok: { bg: 'var(--tone-ok-bg)', color: 'var(--tone-ok)', dot: 'var(--vivid-tier5)' },
  warn: { bg: 'var(--tone-warn-bg)', color: 'var(--tone-warn)', dot: 'var(--vivid-tier3)' },
  bad: { bg: 'var(--tone-bad-bg)', color: 'var(--tone-bad)', dot: 'var(--vivid-tier1)' },
  neutral: {
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
  },
};

function getVerdictPill(verdict: PlatformVerdict | null) {
  if (!verdict) return TONE_PILL.neutral;
  if (verdict.status === 'risky' && verdict.riskTone === 'elevated-risk') {
    return {
      bg: 'var(--tone-tier2-bg)',
      color: 'var(--tone-tier2)',
      dot: 'var(--vivid-tier2)',
    };
  }
  return TONE_PILL[getPlatformTone(verdict.status)];
}

/** Shared compact header banner inside each dedicated AI first screen */
function PlatformVerdictBanner({
  platformName,
  verdict,
  report,
  hasRealIpReport,
  isLookup,
  isErrorNoReport,
  onInspectScore,
  onRetest,
}: {
  platformName: string;
  verdict: PlatformVerdict | null;
  report: IpReport | null;
  hasRealIpReport: boolean;
  isLookup: boolean;
  isErrorNoReport: boolean;
  onInspectScore: () => void;
  onRetest: () => void;
}) {
  // Double guard: NEVER display a platform verdict before real public IP report is ready
  const safeVerdict = hasRealIpReport ? verdict : null;
  const pill = getVerdictPill(safeVerdict);
  const tier = getTierMeta(report?.score.grade ?? 'insufficient');
  const statusLabel = safeVerdict
    ? PLATFORM_STATUS_LABELS[safeVerdict.status]
    : isErrorNoReport
      ? '暂未识别出口'
      : '核验中';

  return (
    <div
      className="mb-4 rounded-xl border px-4 py-3.5"
      style={{
        borderColor: `color-mix(in srgb, ${pill.dot} 28%, var(--border-default))`,
        background: 'var(--bg-elevated)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-bold" style={{ color: 'var(--ink-primary)' }}>
            {platformName} 网络层结论
          </span>
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-[3px] text-[12px] font-semibold"
            style={{ background: pill.bg, color: pill.color }}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${!safeVerdict && !isErrorNoReport ? 'animate-breathe' : ''}`}
              style={{ background: pill.dot }}
            />
            {statusLabel}
          </span>
          {safeVerdict?.snapshotDate ? (
            <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              名单快照 {safeVerdict.snapshotDate}
            </span>
          ) : null}
        </div>

        {/* Linked IP purity score chip (scrolls straight to full ledger) */}
        {report ? (
          <button
            type="button"
            onClick={onInspectScore}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>IP 纯净度</span>
            <strong className="font-mono-qc" style={{ color: tier.toneVar }}>
              {report.score.insufficientEvidence ? '证据不足' : `${report.score.value} 分`}
            </strong>
            <span>· {report.ipTypeLabel}</span>
            <span style={{ color: 'var(--ink-muted)' }}>→</span>
          </button>
        ) : isErrorNoReport ? (
          <button
            type="button"
            onClick={onRetest}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            重新识别
          </button>
        ) : null}
      </div>

      <p
        className="m-0 mt-2 text-[13px] leading-[1.6]"
        style={{ color: 'var(--ink-primary)' }}
      >
        {safeVerdict
          ? safeVerdict.evidence
          : isErrorNoReport
            ? `暂未能识别你的公网出口 IP，无法实时评估 ${platformName}；请检查网络重试，或在上方直接输入指定公网 IP 查询。`
            : !hasRealIpReport
              ? `正在识别公网出口 IP，就绪后将结合实时接口信号一次性输出 ${platformName} 结论…`
              : isLookup
                ? `正在结合目标 IP 归属地与信誉库评估 ${platformName} 网络层状态…`
                : `正在实时探测 ${platformName} 实际出口与接口信号…`}
      </p>

      {/* Single authoritative disclaimer per dedicated AI page */}
      <p className="m-0 mt-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
        {PLATFORM_DISCLAIMER}
        {isLookup ? ' · 指定 IP 模式未从该地址实连平台，结论仅基于归属地与 IP 属性推断。' : ''}
      </p>
    </div>
  );
}

/** Shared compact cross-links to sibling AI pages (preserving ?ip= in lookup mode!) */
function SiblingPlatformLinks({
  current,
  isLookup,
  targetIp,
}: {
  current: PlatformId;
  isLookup: boolean;
  targetIp: string | null;
}) {
  const allPlatforms: Array<{ id: PlatformId; label: string; href: string }> = [
    { id: 'claude', label: 'Claude 专检', href: '/claude' },
    { id: 'chatgpt', label: 'ChatGPT 专检', href: '/chatgpt' },
    { id: 'gemini', label: 'Gemini 专检', href: '/gemini' },
  ];
  const siblings = allPlatforms.filter((item) => item.id !== current);

  const suffix = isLookup && targetIp ? `?ip=${encodeURIComponent(targetIp)}` : '';

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px]">
      <span style={{ color: 'var(--ink-muted)' }}>
        顺便核对同一{isLookup ? '目标 IP' : '网络'}在其他平台的状态：
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {siblings.map((item) => (
          <Link
            key={item.id}
            href={`${item.href}${suffix}`}
            className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>{item.label}</span>
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        ))}
        <Link
          href={suffix ? `/${suffix}` : '/'}
          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>总览检测</span>
          <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>
    </div>
  );
}

/** Compact target IP facts card shown on the right column during Lookup mode */
function LookupTargetFactsCard({ report }: { report: IpReport | null }) {
  if (!report) {
    return (
      <div
        className="rounded-xl border p-4"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
      >
        <div className="skeleton-shimmer h-4 w-32 rounded" />
        <div className="skeleton-shimmer mt-3 h-20 rounded" />
      </div>
    );
  }

  const blHitCount =
    typeof report.flags.blacklistHitCount === 'number'
      ? report.flags.blacklistHitCount
      : (report.flags.ipsumHits > 0 ? 1 : 0) + (report.flags.inBitwire ? 1 : 0);

  const rows = [
    { k: '网络类型', v: report.ipTypeLabel },
    {
      k: '归属登记',
      v:
        report.nativeCheck.status === 'broadcast' &&
        report.nativeCheck.registeredCountry &&
        report.nativeCheck.locatedCountry
          ? `登记在 ${countryCodeToZhName(report.nativeCheck.registeredCountry)} · 定位在 ${countryCodeToZhName(report.nativeCheck.locatedCountry)}`
          : report.nativeCheck.label,
    },
    {
      k: '黑名单',
      v:
        blHitCount > 0
          ? report.flags.blacklistSummary || `命中 ${blHitCount} 项黑名单`
          : '本次查询名单未见命中',
    },
    {
      k: '匿名网络',
      v: report.flags.isTor
        ? 'Tor 出口'
        : report.flags.isVpn
          ? report.flags.vpnProvider
            ? `VPN (${report.flags.vpnProvider})`
            : '商业 VPN'
          : report.flags.isProxy
            ? '确认代理'
            : '未发现 Tor / VPN',
    },
    {
      k: '同网段风险邻居',
      v: report.neighbor.cidr24
        ? `${report.neighbor.flaggedCount} 个异常邻居`
        : 'IPv6 暂不按 /24 统计',
    },
  ];

  return (
    <div
      className="flex flex-col justify-between rounded-xl border p-4"
      style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
    >
      <div>
        <div className="mb-2.5 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
          目标 IP 核心信誉摘要
        </div>
        <dl className="m-0 space-y-2 text-[12px]">
          {rows.map((r) => (
            <div
              key={r.k}
              className="flex items-baseline justify-between gap-3 border-b pb-1.5 last:border-b-0 last:pb-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <dt style={{ color: 'var(--ink-muted)' }}>{r.k}</dt>
              <dd className="m-0 text-right font-medium" style={{ color: 'var(--ink-primary)' }}>
                {r.v}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="m-0 mt-3 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
        如需同时检测浏览器出口与终端出口一致性，请点击顶部「回到我的 IP」。
      </p>
    </div>
  );
}

/* ============================================================================
 * 1. Claude Dedicated Workbench
 * Focused First Screen: claude.ai egress + api.anthropic.com signal +
 *                       Claude Code Web vs CLI linkage (self mode only)
 * ============================================================================ */
export function ClaudeWorkbench({
  initialLookupIp = null,
}: {
  initialLookupIp?: string | null;
}) {
  const renderClaudeBody = (ctx: DedicatedRenderContext) => {
    const {
      state,
      effectiveReport: report,
      hasRealIpReport,
      maskIp,
      isLookup,
      isErrorNoReport,
      targetIp,
      displayIpRaw,
      geoSummary,
      onInspectScore,
      onRetest,
    } = ctx;
    const claude = hasRealIpReport ? state.platforms.claude : null;
    const seenCountry = claude?.seenCountry || report?.geo.primary.countryCode || null;
    const claudeIp = claude?.targetIp || (!isLookup ? displayIpRaw : targetIp);

    const apiText = !claude
      ? isErrorNoReport
        ? '暂未识别出口'
        : !hasRealIpReport
          ? '等待公网出口识别…'
          : isLookup
            ? '指定 IP 模式不发起浏览器实连'
            : '正在探测 Anthropic 接口响应…'
      : isLookup
        ? '未从此地址直连（按归属地与信誉库推断）'
        : claude.apiHttpStatus === 401
          ? '已到达认证层（未在边缘拦截地区）'
          : claude.apiHttpStatus === 403
            ? '接口返回受限或地区拦截'
            : claude.apiProbeStatus === 'blocked' || claude.apiProbeStatus === 'error'
              ? '未能读取响应（按测不到处理）'
              : claude.apiDetail || '已完成接口核验';

    return (
      <div>
        <PlatformVerdictBanner
          platformName="Claude"
          verdict={claude}
          report={report}
          hasRealIpReport={hasRealIpReport}
          isLookup={isLookup}
          isErrorNoReport={isErrorNoReport}
          onInspectScore={onInspectScore}
          onRetest={onRetest}
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left: Claude Live Signal Evidence */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex items-center gap-2 text-[13.5px] font-semibold">
              <ShieldCheck className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
              <span>Claude 出口与接口核验</span>
            </div>

            <div className="space-y-2.5 text-[12.5px]">
              <div
                className="rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {isLookup ? '目标 IP 识别归属地区' : 'claude.ai 实际看到的出口'}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {seenCountry
                      ? `${countryCodeToFlag(seenCountry)} ${countryCodeToZhName(seenCountry)} (${seenCountry})`
                      : '探测中'}
                  </span>
                  {claudeIp && !isLookup ? (
                    <span
                      className="font-mono-qc text-[12px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {formatDisplayIp(claudeIp, maskIp)}
                    </span>
                  ) : null}
                </div>
                {claude?.usesDifferentEgress ? (
                  <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
                    访问 claude.ai 时走了与本站不同的出口地址
                    {claude.egressReputationVerified === false
                      ? '（该独立出口信誉尚未单独查库）'
                      : ''}
                    。
                  </p>
                ) : null}
              </div>

              <div
                className="rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span style={{ color: 'var(--ink-muted)' }}>Anthropic 接口连通核验</span>
                  <code className="font-mono-qc text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                    api.anthropic.com
                  </code>
                </div>
                <div className="mt-1 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {apiText}
                </div>
                {!isLookup ? (
                  <p className="m-0 mt-1 text-[11.5px] leading-[1.5]" style={{ color: 'var(--ink-muted)' }}>
                    不携带任何密钥发起只读请求：能到达认证层说明边缘未拦截地区；读不到响应则如实标为「测不到」。
                  </p>
                ) : null}
              </div>

              {claude && claude.reasons.length > 0 ? (
                <div
                  className="rounded-lg border px-3 py-2.5"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    判定依据摘要
                  </div>
                  <ul
                    className="m-0 mt-1 list-disc space-y-1 pl-4 text-[12px] leading-[1.55]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {claude.reasons.slice(0, 3).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>

          {/* Right: Claude Code Web vs CLI linkage (self mode) OR Target IP Facts (lookup mode) */}
          {isLookup ? (
            <LookupTargetFactsCard report={report} />
          ) : (
            <div
              className="flex flex-col rounded-xl border p-4"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                  <Terminal className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                  <span>Claude Code：网页和终端出口是否一致</span>
                </div>
                <Link
                  href="/cli"
                  className="text-[11.5px] font-medium underline underline-offset-3"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  完整页 →
                </Link>
              </div>
              <p
                className="m-0 mb-3 text-[12px] leading-[1.55]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                网页能打开但终端里 Claude Code 报错时，常见原因是两边走了不同出口。运行下方命令核对一次：
              </p>
              <CliLinkageWidget
                browserIp={displayIpRaw}
                browserGeo={geoSummary}
                browserScore={report?.score.value ?? null}
                browserGradeLabel={report?.score.label ?? null}
                maskIp={maskIp}
                variant="compact"
                autoStart
              />
            </div>
          )}
        </div>

        <SiblingPlatformLinks current="claude" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="Claude IP 专检"
      subheading="聚焦 claude.ai 实际出口、Anthropic 接口响应与网页/终端出口一致性"
      initialLookupIp={initialLookupIp}
      focusPlatform="claude"
      showSearchBar
      collapseDetailsByDefault
      renderDedicatedBody={renderClaudeBody}
    />
  );
}

/* ============================================================================
 * 2. ChatGPT Dedicated Workbench
 * Focused First Screen: chatgpt.com egress + OpenAI compliance response +
 *                       Objective "Browser-only measurement scope" note
 * ============================================================================ */
export function ChatGptWorkbench({
  initialLookupIp = null,
}: {
  initialLookupIp?: string | null;
}) {
  const renderChatGptBody = (ctx: DedicatedRenderContext) => {
    const {
      state,
      effectiveReport: report,
      hasRealIpReport,
      maskIp,
      isLookup,
      isErrorNoReport,
      targetIp,
      displayIpRaw,
      onInspectScore,
      onRetest,
    } = ctx;
    const gpt = hasRealIpReport ? state.platforms.chatgpt : null;
    const seenCountry = gpt?.seenCountry || report?.geo.primary.countryCode || null;
    const gptIp = gpt?.targetIp || (!isLookup ? displayIpRaw : targetIp);

    const complianceText = !gpt
      ? isErrorNoReport
        ? '暂未识别出口'
        : !hasRealIpReport
          ? '等待公网出口识别…'
          : isLookup
            ? '指定 IP 模式不发起浏览器实连'
            : '正在探测 OpenAI 地区合规接口…'
      : isLookup
        ? '未从此地址直连（按归属地与信誉库推断）'
        : gpt.apiDetail || gpt.evidence;

    return (
      <div>
        <PlatformVerdictBanner
          platformName="ChatGPT"
          verdict={gpt}
          report={report}
          hasRealIpReport={hasRealIpReport}
          isLookup={isLookup}
          isErrorNoReport={isErrorNoReport}
          onInspectScore={onInspectScore}
          onRetest={onRetest}
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left: OpenAI Egress & Compliance Probe */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex items-center gap-2 text-[13.5px] font-semibold">
              <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
              <span>OpenAI 出口与合规信号核验</span>
            </div>

            <div className="space-y-2.5 text-[12.5px]">
              <div
                className="rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {isLookup ? '目标 IP 识别归属地区' : 'chatgpt.com 实际看到的出口'}
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {seenCountry
                      ? `${countryCodeToFlag(seenCountry)} ${countryCodeToZhName(seenCountry)} (${seenCountry})`
                      : '探测中'}
                  </span>
                  {gptIp && !isLookup ? (
                    <span
                      className="font-mono-qc text-[12px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {formatDisplayIp(gptIp, maskIp)}
                    </span>
                  ) : null}
                </div>
                {gpt?.usesDifferentEgress ? (
                  <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
                    访问 chatgpt.com 时走了与本站不同的出口地址
                    {gpt.egressReputationVerified === false ? '（该独立出口信誉尚未单独查库）' : ''}。
                  </p>
                ) : null}
              </div>

              <div
                className="rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span style={{ color: 'var(--ink-muted)' }}>OpenAI 地区检查响应</span>
                  <code className="font-mono-qc text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                    cookie_requirements
                  </code>
                </div>
                <div className="mt-1 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {complianceText}
                </div>
              </div>

              {gpt && gpt.reasons.length > 0 ? (
                <div
                  className="rounded-lg border px-3 py-2.5"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    判定依据摘要
                  </div>
                  <ul
                    className="m-0 mt-1 list-disc space-y-1 pl-4 text-[12px] leading-[1.55]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {gpt.reasons.slice(0, 3).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>

          {/* Right: Objective Browser Scope Notice (self mode) OR Target Facts (lookup mode) */}
          {isLookup ? (
            <LookupTargetFactsCard report={report} />
          ) : (
            <div
              className="flex flex-col justify-between gap-3 rounded-xl border p-4"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <div>
                <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                  <Info className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                  <span>检测边界：本次仅测当前浏览器网络</span>
                </div>
                <div
                  className="mt-2.5 space-y-2.5 text-[12.5px] leading-[1.62]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <p className="m-0">
                    本页仅实测当前浏览器访问 OpenAI 时的出口地区、合规接口响应及该 IP 的机房/黑名单/同网段邻居信誉。
                  </p>
                  <p className="m-0">
                    如果网页端与手机 App 或命令行工具表现不一致，常见原因是不同客户端走了不同的出口网络，或触发了移动端/账号侧额外的风控校验——这些客户端内部状态本站无法直接读取。
                  </p>
                </div>
              </div>

              <div
                className="rounded-lg border px-3 py-2.5 text-[12px]"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  高频触发人机验证的两类常见特征
                </div>
                <p className="m-0 mt-1 text-[11.5px] leading-[1.55]" style={{ color: 'var(--ink-secondary)' }}>
                  一是高复用商业 VPN 或公共 VPS 机房段；二是同 /24 网段内异常邻居较多。可展开下方完整账单逐项核对。
                </p>
              </div>
            </div>
          )}
        </div>

        <SiblingPlatformLinks current="chatgpt" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="ChatGPT IP 专检"
      subheading="核验 chatgpt.com 实际出口、OpenAI 地区合规响应与 IP 信誉信号"
      initialLookupIp={initialLookupIp}
      focusPlatform="chatgpt"
      showSearchBar
      collapseDetailsByDefault
      renderDedicatedBody={renderChatGptBody}
    />
  );
}

/* ============================================================================
 * 3. Gemini Dedicated Workbench
 * Focused First Screen: Two explicit App vs API region support rows +
 *                       "Google account region & billing invisible to us" note
 * ============================================================================ */
export function GeminiWorkbench({
  initialLookupIp = null,
}: {
  initialLookupIp?: string | null;
}) {
  const renderGeminiBody = (ctx: DedicatedRenderContext) => {
    const {
      state,
      effectiveReport: report,
      hasRealIpReport,
      isLookup,
      isErrorNoReport,
      targetIp,
      onInspectScore,
      onRetest,
    } = ctx;
    const gemini = hasRealIpReport ? state.platforms.gemini : null;
    const seenCountry = gemini?.seenCountry || report?.geo.primary.countryCode || null;
    const hasIpv6 = Boolean(!isLookup && state.egress?.data?.hasIpv6);

    const renderSupportBadge = (supported: boolean | null | undefined) => {
      if (supported === true) {
        return (
          <span
            className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
            style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
          >
            在支持名单内
          </span>
        );
      }
      if (supported === false) {
        return (
          <span
            className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
            style={{ background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }}
          >
            不在支持名单
          </span>
        );
      }
      return (
        <span
          className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
          style={{ background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' }}
        >
          {isErrorNoReport ? '未识别' : !gemini ? '核验中' : '待核对'}
        </span>
      );
    };

    return (
      <div>
        <PlatformVerdictBanner
          platformName="Gemini"
          verdict={gemini}
          report={report}
          hasRealIpReport={hasRealIpReport}
          isLookup={isLookup}
          isErrorNoReport={isErrorNoReport}
          onInspectScore={onInspectScore}
          onRetest={onRetest}
        />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Left: Explicit Dual-Track Region Table (Web/App vs API) */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <Layers className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                <span>当前地区双轨支持名单核对</span>
              </div>
              {seenCountry ? (
                <span className="font-mono-qc text-[12px] font-semibold">
                  {countryCodeToFlag(seenCountry)} {countryCodeToZhName(seenCountry)} ({seenCountry})
                </span>
              ) : null}
            </div>

            <div className="space-y-2.5 text-[12.5px]">
              {/* Row 1: Web / App Support */}
              <div
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Globe2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
                    <span>此地区在 Gemini 网页 / App 支持名单吗？</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    面向消费级网页与客户端的官方地区清单
                  </div>
                </div>
                {renderSupportBadge(gemini?.appSupported)}
              </div>

              {/* Row 2: API / AI Studio Support */}
              <div
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Terminal className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--active-tone)' }} />
                    <span>此地区在 Gemini API（AI Studio）支持名单吗？</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    面向开发者接口与 AI Studio 的独立地区名单
                  </div>
                </div>
                {renderSupportBadge(gemini?.apiSupported)}
              </div>

              {/* Row 3: Live Interface / IPv6 signal */}
              <div
                className="rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
              >
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  接口连通与双栈提醒
                </div>
                <div className="mt-1 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                  {!gemini
                    ? isErrorNoReport
                      ? '暂未识别公网出口，无法核对接口连通性。'
                      : !hasRealIpReport
                        ? '等待公网出口识别…'
                        : isLookup
                          ? '正在核对目标 IP 地区支持名单…'
                          : '正在探测 generativelanguage.googleapis.com 连通信号…'
                    : isLookup
                      ? '指定 IP 模式仅核对归属地名单与 IP 信誉，未发起浏览器实连。'
                      : gemini.apiDetail || '已完成 generativelanguage.googleapis.com 辅助连通核验。'}
                  {hasIpv6 ? ' 另检测到当前网络存在公网 IPv6，Google 优先走 IPv6，请留意双栈归属地是否一致。' : ''}
                </div>
              </div>
            </div>
          </div>

          {/* Right: Google Account Region Notice (self mode) OR Target Facts (lookup mode) */}
          {isLookup ? (
            <LookupTargetFactsCard report={report} />
          ) : (
            <div
              className="flex flex-col justify-between gap-3 rounded-xl border p-4"
              style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
            >
              <div>
                <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                  <AlertTriangle className="h-4 w-4" style={{ color: 'var(--tone-warn)' }} />
                  <span>Google 账号归属地与付款资料本站看不到</span>
                </div>
                <p
                  className="m-0 mt-2.5 text-[12.5px] leading-[1.62]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  即使上方两项名单均通过、IP 纯净度也很高，打开 Gemini 仍可能提示“所在地区暂不支持”。这是因为 Google 同时参考以下本站无法读取的账号信息：
                </p>
                <ul
                  className="m-0 mt-2 list-disc space-y-1.5 pl-4 text-[12px] leading-[1.58]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>Google 账号关联国家 / 地区</strong>
                    （优先级常高于实时 IP）；
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>Google Play 与历史付款资料国家</strong>；
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink-primary)' }}>广播段与 IPv6 定位漂移</strong>
                    （Google 自有地理库对部分跨区广播段收敛较慢）。
                  </li>
                </ul>
              </div>
            </div>
          )}
        </div>

        <SiblingPlatformLinks current="gemini" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="Gemini IP 专检"
      subheading="分开核对 Gemini 网页 / App 与 Gemini API 地区支持名单，并提示账号归属地优先级"
      initialLookupIp={initialLookupIp}
      focusPlatform="gemini"
      showSearchBar
      collapseDetailsByDefault
      renderDedicatedBody={renderGeminiBody}
    />
  );
}
