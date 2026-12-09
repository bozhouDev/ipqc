'use client';

import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  GitFork,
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
  formatEndpointLatency,
  getPlatformDisplayLabel,
  getPlatformVisualStyle,
  getTierMeta,
} from '@/components/ui/theme-tokens';
import {
  PLATFORM_DISCLAIMER,
  type IpReport,
  type PlatformEndpointProbe,
  type PlatformEndpointStatus,
  type PlatformId,
  type PlatformVerdict,
} from '@/types/ipqc';

const ENDPOINT_STATUS_STYLE: Record<
  PlatformEndpointStatus,
  { bg: string; color: string; dot: string }
> = {
  ok: { bg: 'var(--tone-ok-bg)', color: 'var(--tone-ok)', dot: 'var(--vivid-tier5)' },
  slow: { bg: 'var(--tone-warn-bg)', color: 'var(--tone-warn)', dot: 'var(--vivid-tier3)' },
  restricted: { bg: 'var(--tone-bad-bg)', color: 'var(--tone-bad)', dot: 'var(--vivid-tier1)' },
  blocked: { bg: 'var(--tone-tier2-bg)', color: 'var(--tone-tier2)', dot: 'var(--vivid-tier2)' },
  error: {
    bg: 'var(--tone-neutral-bg)',
    color: 'var(--tone-neutral)',
    dot: 'var(--vivid-tier0)',
  },
};

const CLAUDE_PLACEHOLDER_HOSTS = [
  { id: 'claude-web', role: '网页端', host: 'claude.ai' },
  { id: 'claude-api', role: 'API 接口', host: 'api.anthropic.com' },
  { id: 'claude-platform', role: '开发者控制台', host: 'platform.claude.com' },
  { id: 'claude-console', role: 'Console 控制台', host: 'console.anthropic.com' },
];

const CHATGPT_PLACEHOLDER_HOSTS = [
  { id: 'chatgpt-web', role: '网页端', host: 'chatgpt.com' },
  { id: 'chatgpt-api', role: 'API 接口', host: 'api.openai.com' },
  { id: 'chatgpt-platform', role: '开发者控制台', host: 'platform.openai.com' },
];

const GEMINI_PLACEHOLDER_HOSTS = [
  { id: 'gemini-api', role: 'API 接口', host: 'generativelanguage.googleapis.com' },
];

function getSlowestEndpointLatency(verdict: PlatformVerdict | null): number | null {
  if (!verdict?.endpoints || verdict.endpoints.length === 0) return null;
  const latencies = verdict.endpoints
    .filter((e) => e.reachable && typeof e.latencyMs === 'number' && e.latencyMs >= 0)
    .map((e) => e.latencyMs as number);
  if (latencies.length === 0) return null;
  return Math.max(...latencies);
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
  const pill = getPlatformVisualStyle(safeVerdict);
  const tier = getTierMeta(report?.score.grade ?? 'insufficient');
  const statusLabel = safeVerdict
    ? getPlatformDisplayLabel(safeVerdict)
    : isErrorNoReport
      ? '暂未识别出口'
      : '核验中';

  const slowestMs = !isLookup ? getSlowestEndpointLatency(safeVerdict) : null;
  const routingConsistent = !isLookup ? (safeVerdict?.diagnostics?.routingConsistent ?? null) : null;
  const hasSlowLatency = Boolean(
    (slowestMs !== null && slowestMs >= 2500) || safeVerdict?.diagnostics?.latencyGapNote,
  );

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

        {/* Right quick-glance metrics: routing consistency + slowest domain latency + linked IP score */}
        <div className="flex flex-wrap items-center gap-1.5">
          {routingConsistent !== null ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
              style={
                routingConsistent
                  ? {
                      borderColor: 'color-mix(in srgb, var(--vivid-tier5) 28%, var(--border-default))',
                      background: 'var(--tone-ok-bg)',
                      color: 'var(--tone-ok)',
                    }
                  : {
                      borderColor: 'color-mix(in srgb, var(--vivid-tier3) 34%, var(--border-default))',
                      background: 'var(--tone-warn-bg)',
                      color: 'var(--tone-warn)',
                    }
              }
            >
              <GitFork className="h-3 w-3" />
              <span>{routingConsistent ? '多域名出口一致' : '多域名存在分流'}</span>
            </span>
          ) : null}

          {slowestMs !== null ? (
            <span
              className="font-mono-qc tabular-nums-qc inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
              style={
                hasSlowLatency
                  ? {
                      borderColor: 'color-mix(in srgb, var(--vivid-tier3) 34%, var(--border-default))',
                      background: 'var(--tone-warn-bg)',
                      color: 'var(--tone-warn)',
                    }
                  : {
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-paper)',
                      color: 'var(--ink-secondary)',
                    }
              }
            >
              <Clock className="h-3 w-3" />
              <span>
                {(safeVerdict?.endpoints?.length ?? 0) > 1 ? '最慢' : 'API'}{' '}
                {formatEndpointLatency(slowestMs)}
              </span>
            </span>
          ) : null}

          {report ? (
            <button
              type="button"
              onClick={onInspectScore}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors hover:border-[var(--border-strong)]"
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
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold"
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
              ? `正在识别公网出口 IP，就绪后将结合实时多域名探测一次性输出 ${platformName} 结论…`
              : isLookup
                ? `正在结合目标 IP 归属地与信誉库评估 ${platformName} 网络层状态…`
                : `正在并发探测 ${platformName} 核心域名出口、节点与接口耗时…`}
      </p>

      {/* Single authoritative disclaimer per dedicated AI page */}
      <p className="m-0 mt-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
        {PLATFORM_DISCLAIMER}
        {isLookup ? ' · 指定 IP 模式未从该地址实连平台，结论仅基于归属地与 IP 属性推断。' : ''}
      </p>
    </div>
  );
}

/** Multi-domain Egress & Latency Diagnostic Matrix (core differentiator vs CleanIP) */
function PlatformEndpointMatrix({
  verdict,
  placeholderHosts,
  maskIp,
  hasRealIpReport,
  isErrorNoReport,
  compact = false,
}: {
  verdict: PlatformVerdict | null;
  placeholderHosts: Array<{ id: string; role: string; host: string }>;
  maskIp: boolean;
  hasRealIpReport: boolean;
  isErrorNoReport: boolean;
  compact?: boolean;
}) {
  const endpoints: PlatformEndpointProbe[] | null = verdict?.endpoints ?? null;
  const diag = verdict?.diagnostics ?? null;

  const hasDiagnosticAlert = Boolean(
    diag &&
      (diag.splitRoutingNote ||
        diag.latencyGapNote ||
        endpoints?.some(
          (e) =>
            e.status === 'error' || e.status === 'blocked' || e.status === 'restricted',
        )),
  );

  return (
    <div className="space-y-2.5">
      {/* Auto-diagnostic summary strip */}
      {diag ? (
        <div
          className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] leading-[1.55]"
          style={
            hasDiagnosticAlert
              ? {
                  borderColor: 'color-mix(in srgb, var(--vivid-tier3) 34%, var(--border-default))',
                  background: 'var(--tone-warn-bg)',
                  color: 'var(--tone-warn)',
                }
              : {
                  borderColor: 'color-mix(in srgb, var(--vivid-tier5) 26%, var(--border-default))',
                  background: 'var(--tone-ok-bg)',
                  color: 'var(--tone-ok)',
                }
          }
        >
          {hasDiagnosticAlert ? (
            <AlertTriangle className="mt-[2px] h-3.5 w-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="mt-[2px] h-3.5 w-3.5 shrink-0" />
          )}
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">{diag.summary}</div>
          </div>
        </div>
      ) : !isErrorNoReport ? (
        <div
          className="flex items-center gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
            color: 'var(--ink-muted)',
          }}
        >
          <Activity className="h-3.5 w-3.5 shrink-0 animate-pulse" />
          <span>
            {!hasRealIpReport
              ? '等待公网出口识别后汇总多域名排障结果…'
              : '正在并发实测各子域名出口 IP、CF 边缘节点与响应耗时…'}
          </span>
        </div>
      ) : null}

      {/* Matrix table */}
      <div
        className="overflow-hidden rounded-lg border"
        style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
      >
        {/* Header row (desktop/tablet) */}
        <div
          className="hidden border-b px-3 py-1.5 text-[10.5px] font-semibold tracking-[0.02em] sm:grid sm:grid-cols-[minmax(146px,1.35fr)_minmax(112px,1fr)_58px_minmax(150px,1.25fr)] sm:gap-2"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          <span>核心域名</span>
          <span>实测出口 / 节点</span>
          <span className="text-right">耗时</span>
          <span>状态证据</span>
        </div>

        {/* Live rows OR loading placeholders */}
        {endpoints && endpoints.length > 0 ? (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {endpoints.map((ep) => {
              const st = ENDPOINT_STATUS_STYLE[ep.status];
              const isSlow =
                ep.status === 'slow' || (ep.latencyMs !== null && ep.latencyMs >= 2500);

              return (
                <div
                  key={ep.id}
                  className="grid grid-cols-1 gap-1.5 px-3 py-2.5 text-[12px] sm:grid-cols-[minmax(146px,1.35fr)_minmax(112px,1fr)_58px_minmax(150px,1.25fr)] sm:items-center sm:gap-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {/* Col 1: Role & Host */}
                  <div className="min-w-0">
                    <div
                      className="flex items-center gap-1.5 font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <span className="truncate">{ep.role}</span>
                    </div>
                    <code
                      className="font-mono-qc block truncate text-[10.5px]"
                      style={{ color: 'var(--ink-muted)' }}
                      title={ep.host}
                    >
                      {ep.host}
                    </code>
                  </div>

                  {/* Col 2: Egress (Flag + Country + CF Colo + IP) */}
                  <div className="min-w-0">
                    {ep.country || ep.ip ? (
                      <>
                        <div className="flex flex-wrap items-center gap-1">
                          {ep.country ? (
                            <span
                              className="text-[11.5px] font-medium"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {countryCodeToFlag(ep.country)} {countryCodeToZhName(ep.country)}
                            </span>
                          ) : null}
                          {ep.colo ? (
                            <span
                              className="font-mono-qc rounded px-1 py-[1px] text-[10px] font-medium"
                              style={{
                                background: 'var(--bg-subtle)',
                                color: 'var(--ink-secondary)',
                              }}
                            >
                              CF {ep.colo}
                            </span>
                          ) : null}
                        </div>
                        {ep.ip ? (
                          <div
                            className="font-mono-qc truncate text-[10.5px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {formatDisplayIp(ep.ip, maskIp)}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {ep.reachable ? '无回显字段' : '未获取出口'}
                      </span>
                    )}
                  </div>

                  {/* Col 3: Measured Latency */}
                  <div className="flex items-center gap-1.5 sm:flex-col sm:items-end sm:gap-0.5">
                    <span
                      className="font-mono-qc tabular-nums-qc text-[12px] font-semibold"
                      style={{
                        color: isSlow
                          ? 'var(--tone-warn)'
                          : ep.reachable
                            ? 'var(--ink-primary)'
                            : 'var(--ink-muted)',
                      }}
                    >
                      {formatEndpointLatency(ep.latencyMs)}
                    </span>
                    {isSlow ? (
                      <span
                        className="rounded px-1 py-[1px] text-[10px] font-semibold"
                        style={{ background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }}
                      >
                        偏慢
                      </span>
                    ) : null}
                  </div>

                  {/* Col 4: Status Evidence */}
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-[2px] text-[11px] font-medium"
                      style={{ background: st.bg, color: st.color }}
                      title={ep.detail}
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: st.dot }}
                      />
                      <span className="truncate">{ep.detail}</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {placeholderHosts.map((ph) => (
              <div
                key={ph.id}
                className="grid grid-cols-1 gap-1.5 px-3 py-2.5 text-[12px] sm:grid-cols-[minmax(116px,1.1fr)_minmax(132px,1.25fr)_72px_minmax(124px,1.2fr)] sm:items-center sm:gap-2"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="min-w-0">
                  <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {ph.role}
                  </div>
                  <code
                    className="font-mono-qc block truncate text-[10.5px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {ph.host}
                  </code>
                </div>
                {isErrorNoReport ? (
                  <span className="text-[11.5px] sm:col-span-3" style={{ color: 'var(--ink-muted)' }}>
                    暂未识别公网出口，未发起探测
                  </span>
                ) : (
                  <>
                    <div className="skeleton-shimmer h-3.5 w-24 rounded" />
                    <div className="skeleton-shimmer h-3.5 w-12 rounded sm:ml-auto" />
                    <div className="skeleton-shimmer h-4 w-24 rounded" />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {!compact && verdict?.usesDifferentEgress ? (
        <p className="m-0 text-[11.5px]" style={{ color: 'var(--tone-warn)' }}>
          注：访问该平台时走了与本站不同的出口地址
          {verdict.egressReputationVerified === false ? '（该独立出口信誉暂未核实）' : ''}。
        </p>
      ) : null}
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
 * Focused First Screen: 4-domain egress & latency matrix (claude.ai / api.anthropic.com /
 *                       platform.claude.com / console.anthropic.com) +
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

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Claude 4-Domain Egress & Latency Diagnostic Matrix */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4 lg:col-span-7"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <ShieldCheck className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                <span>
                  {isLookup ? 'Claude 归属地与信誉推断' : 'Claude 多域名出口与耗时排障矩阵'}
                </span>
              </div>
              {!isLookup ? (
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  4 端点并发实测
                </span>
              ) : null}
            </div>

            {isLookup ? (
              <div className="space-y-2.5 text-[12.5px]">
                <div
                  className="rounded-lg border px-3 py-2.5"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    目标 IP 识别归属地区
                  </div>
                  <div className="mt-1 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {seenCountry
                      ? `${countryCodeToFlag(seenCountry)} ${countryCodeToZhName(seenCountry)} (${seenCountry})`
                      : '暂未识别'}
                  </div>
                  <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    指定 IP 模式未从该地址直连 Claude 各子域名；切回「回到我的 IP」可实测 4 个核心域名的出口、CF 节点与耗时。
                  </p>
                </div>
              </div>
            ) : (
              <PlatformEndpointMatrix
                verdict={claude}
                placeholderHosts={CLAUDE_PLACEHOLDER_HOSTS}
                maskIp={maskIp}
                hasRealIpReport={hasRealIpReport}
                isErrorNoReport={isErrorNoReport}
              />
            )}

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

          {/* Right: Claude Code Web vs CLI linkage (self mode) OR Target IP Facts (lookup mode) */}
          <div className="lg:col-span-5">
            {isLookup ? (
              <LookupTargetFactsCard report={report} />
            ) : (
              <div
                className="flex h-full flex-col rounded-xl border p-4"
                style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                    <Terminal className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                    <span>Claude Code：网页 vs 终端出口联动</span>
                  </div>
                  <Link
                    href="/cli"
                    className="shrink-0 whitespace-nowrap text-[11.5px] font-medium underline underline-offset-3"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    完整页 →
                  </Link>
                </div>
                <p
                  className="m-0 mb-3 text-[12px] leading-[1.55]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  与左侧浏览器 4 域名实测组成「浏览器多域名 + 终端出口」双重排障闭环：如果左侧网页与 API 均已连通，但终端里的 Claude Code 仍报错或卡顿，常见原因是终端走了不同出口。运行下方只读命令核对一次：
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
        </div>

        <SiblingPlatformLinks current="claude" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="Claude IP 专检"
      subheading="实测 claude.ai、api.anthropic.com 与控制台多域名出口耗时，并联动排查网页与终端出口一致性"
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
 * Focused First Screen: 3-domain egress & latency matrix (chatgpt.com /
 *                       api.openai.com / platform.openai.com) +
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
      onInspectScore,
      onRetest,
    } = ctx;
    const gpt = hasRealIpReport ? state.platforms.chatgpt : null;
    const seenCountry = gpt?.seenCountry || report?.geo.primary.countryCode || null;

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

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: OpenAI 3-Domain Egress & Compliance Matrix */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4 lg:col-span-7"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                <span>
                  {isLookup ? 'OpenAI 归属地与信誉推断' : 'OpenAI 多域名出口与耗时排障矩阵'}
                </span>
              </div>
              {!isLookup ? (
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  3 端点并发实测
                </span>
              ) : null}
            </div>

            {isLookup ? (
              <div className="space-y-2.5 text-[12.5px]">
                <div
                  className="rounded-lg border px-3 py-2.5"
                  style={{ borderColor: 'var(--border-default)', background: 'var(--bg-paper)' }}
                >
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    目标 IP 识别归属地区
                  </div>
                  <div className="mt-1 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {seenCountry
                      ? `${countryCodeToFlag(seenCountry)} ${countryCodeToZhName(seenCountry)} (${seenCountry})`
                      : '暂未识别'}
                  </div>
                  <p className="m-0 mt-1 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    指定 IP 模式未从该地址直连 OpenAI 域名；切回「回到我的 IP」可实测网页、API 与开发者控制台的独立出口与耗时。
                  </p>
                </div>
              </div>
            ) : (
              <PlatformEndpointMatrix
                verdict={gpt}
                placeholderHosts={CHATGPT_PLACEHOLDER_HOSTS}
                maskIp={maskIp}
                hasRealIpReport={hasRealIpReport}
                isErrorNoReport={isErrorNoReport}
              />
            )}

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

          {/* Right: Objective Browser Scope Notice (self mode) OR Target Facts (lookup mode) */}
          <div className="lg:col-span-5">
            {isLookup ? (
              <LookupTargetFactsCard report={report} />
            ) : (
              <div
                className="flex h-full flex-col justify-between gap-3 rounded-xl border p-4"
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
                      本页仅实测当前浏览器访问 OpenAI 三个核心域名的出口地区、CF 边缘节点、合规接口耗时及该 IP 的机房/黑名单/同网段邻居信誉。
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
                  <p
                    className="m-0 mt-1 text-[11.5px] leading-[1.55]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    一是高复用商业 VPN 或公共 VPS 机房段；二是同 /24 网段内异常邻居较多。可展开下方完整账单逐项核对。
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        <SiblingPlatformLinks current="chatgpt" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="ChatGPT IP 专检"
      subheading="实测 chatgpt.com、api.openai.com 与 platform.openai.com 出口耗时、合规响应与 IP 信誉信号"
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
 *                       generativelanguage.googleapis.com live latency probe +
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
      maskIp,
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
            不在受限名单
          </span>
        );
      }
      if (supported === false) {
        return (
          <span
            className="rounded-full px-2.5 py-[2px] text-[11.5px] font-semibold whitespace-nowrap"
            style={{ background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }}
          >
            位于受限名单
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

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Explicit Dual-Track Region Table + Live API Endpoint Probe */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-4 lg:col-span-7"
            style={{ borderColor: 'var(--border-default)', background: 'var(--bg-elevated)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                <Layers className="h-4 w-4" style={{ color: 'var(--active-tone)' }} />
                <span>双轨地区名单与 API 实测端点</span>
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
                    <span>Gemini 网页 / App 地区政策核对</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    面向消费级网页与客户端的地区快照对照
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
                    <span>Gemini API（AI Studio）地区政策核对</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    面向开发者接口与 AI Studio 的独立地区名单
                  </div>
                </div>
                {renderSupportBadge(gemini?.apiSupported)}
              </div>

              {/* Row 3: Live API Endpoint Matrix (self mode) OR Lookup explanation */}
              {!isLookup ? (
                <PlatformEndpointMatrix
                  verdict={gemini}
                  placeholderHosts={GEMINI_PLACEHOLDER_HOSTS}
                  maskIp={maskIp}
                  hasRealIpReport={hasRealIpReport}
                  isErrorNoReport={isErrorNoReport}
                  compact
                />
              ) : (
                <div
                  className="rounded-lg border px-3 py-2.5 text-[12px]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  指定 IP 模式仅核对归属地名单与 IP 信誉，未发起浏览器实连。
                </div>
              )}

              {hasIpv6 ? (
                <div
                  className="rounded-lg border px-3 py-2 text-[11.5px]"
                  style={{
                    borderColor: 'color-mix(in srgb, var(--vivid-tier3) 28%, var(--border-default))',
                    background: 'var(--tone-warn-bg)',
                    color: 'var(--tone-warn)',
                  }}
                >
                  双栈提醒：检测到当前网络存在公网 IPv6，Google 往往优先走 IPv6，请留意双栈归属地是否一致。
                </div>
              ) : null}
            </div>
          </div>

          {/* Right: Google Account Region Notice (self mode) OR Target Facts (lookup mode) */}
          <div className="lg:col-span-5">
            {isLookup ? (
              <LookupTargetFactsCard report={report} />
            ) : (
              <div
                className="flex h-full flex-col justify-between gap-3 rounded-xl border p-4"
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
        </div>

        <SiblingPlatformLinks current="gemini" isLookup={isLookup} targetIp={targetIp} />
      </div>
    );
  };

  return (
    <InspectionWorkbench
      heading="Gemini IP 专检"
      subheading="分开核对 Gemini 网页 / App 与 Gemini API 地区名单，并实测 API 响应耗时与放行证据"
      initialLookupIp={initialLookupIp}
      focusPlatform="gemini"
      showSearchBar
      collapseDetailsByDefault
      renderDedicatedBody={renderGeminiBody}
    />
  );
}
