'use client';

import { GeoReferences } from '@/components/ui/GeoReferences';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { FeedbackBar } from '@/components/ui/FeedbackBar';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  formatDisplayPtr,
  getIpTypeTone,
  getProbeTone,
  getPtrVerificationBadges,
  getToneColors,
  isPrivateOrLoopbackIp,
  maskIpsInText,
  maskPtrTemplate,
} from '@/components/ui/theme-tokens';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import { getObservedIpv6Detail } from '@/lib/probes/egress';
import type { WebGpuBasicInfo } from '@/lib/probes/browser-signals';
import type { ExtendedIpReport } from '@/lib/probes/orchestrator';
import { queryBrowserRdap } from '@/lib/probes/rdap';
import type {
  AnonymousNetworkSourceRow,
  BrowserAuthenticitySignals,
  DnsResolverInfo,
  DnsblCategory,
  DnsblZoneResult,
  EgressEndpointGroup,
  EgressEndpointResult,
  EgressReport,
  ExternalSourceVote,
  FeedbackPlatform,
  FullScanState,
  NeighborPtrSummary,
  RegistryLookupResult,
  ScoreBreakdownItem,
} from '@/types/ipqc';

type ExtendedBrowserSignals = BrowserAuthenticitySignals & {
  canvasConsistent?: boolean | null;
  audioConsistent?: boolean | null;
  webgpuInfo?: WebGpuBasicInfo | null;
};

type DetailFilter = 'all' | 'issues' | 'ip' | 'env';

interface DetailsSectionProps {
  scanState: FullScanState;
  maskIp: boolean;
  feedbackPlatform?: FeedbackPlatform;
  onBackToSelf?: () => void;
  /** 仅用于无 DOM 的静态单测展开客户端区域；页面运行始终走 false */
  initialMounted?: boolean;
}

function severityTone(
  sev: ScoreBreakdownItem['severity'],
  delta?: number,
): 'ok' | 'warn' | 'bad' | 'neutral' {
  if (sev === 'critical' || sev === 'high') return 'bad';
  if (sev === 'medium' || sev === 'low') return 'warn';
  if (typeof delta === 'number' && delta < 0) return 'neutral';
  return 'ok';
}

function getAnonymousRowBadge(row: AnonymousNetworkSourceRow): {
  label: string;
  tone: 'ok' | 'warn' | 'bad' | 'neutral';
} {
  if (row.state === 'hit') {
    return row.scored
      ? { label: '命中（计分）', tone: 'bad' }
      : { label: '提示（不计分）', tone: 'warn' };
  }
  if (row.state === 'cached') {
    return { label: '已缓存未命中', tone: 'ok' };
  }
  if (row.state === 'clean') {
    return { label: '查完未命中', tone: 'ok' };
  }
  if (row.state === 'skipped') {
    return { label: '按策略跳过', tone: 'neutral' };
  }
  return {
    label:
      row.unavailableReason === 'quota_exhausted' ? '今日额度已用完' : '本次不可用',
    tone: 'neutral',
  };
}

function getExternalVoteBadge(src: ExternalSourceVote): {
  label: string;
  tone: 'ok' | 'warn' | 'bad' | 'neutral';
} {
  if (src.status === 'hit') {
    if (src.proxyHintType && src.flags.length === 0) {
      return { label: '代理提示（不计分）', tone: 'warn' };
    }
    return { label: '命中', tone: 'bad' };
  }
  if (src.status === 'clean') {
    return { label: src.cached ? '缓存未命中' : '未见异常', tone: 'ok' };
  }
  if (src.status === 'skipped') {
    return { label: '按策略跳过', tone: 'neutral' };
  }
  return {
    label:
      src.unavailableReason === 'quota_exhausted' ? '今日额度已用完' : '本次不可用',
    tone: 'neutral',
  };
}

function formatCacheLabel(cacheStatus?: string): string {
  if (cacheStatus === 'hit') return '已缓存';
  if (cacheStatus === 'stale') return '后台刷新中';
  return '实时核验';
}

export interface EgressHeaderStatsInput {
  reachableCount: number;
  comparableIpv4Count: number;
  comparableIpv6Count: number;
  connectivityOnlyCount: number;
  primaryVersion?: 4 | 6 | null;
}

export function formatEgressHeaderStats(stats: EgressHeaderStatsInput): string {
  const primaryIsV6 =
    stats.primaryVersion === 6 ||
    (stats.primaryVersion !== 4 &&
      stats.comparableIpv4Count === 0 &&
      stats.comparableIpv6Count > 0);
  const comparableCount = primaryIsV6
    ? stats.comparableIpv6Count
    : stats.comparableIpv4Count;
  const otherFamilyNote = primaryIsV6
    ? stats.comparableIpv4Count > 0
      ? `（另含 IPv4 ${stats.comparableIpv4Count} 站）`
      : ''
    : stats.comparableIpv6Count > 0
      ? `（另含 IPv6 ${stats.comparableIpv6Count} 站）`
      : '';
  const connectivityNote =
    stats.connectivityOnlyCount > 0
      ? ` · 仅测连通 ${stats.connectivityOnlyCount} 站`
      : '';

  return `可达 ${stats.reachableCount} 站 · 可比对同族 IP ${comparableCount} 站${otherFamilyNote}${connectivityNote}`;
}

type EgressUiGroupKey = EgressEndpointGroup | 'ai' | 'global';

const EGRESS_GROUP_ORDER: readonly EgressUiGroupKey[] = [
  'core',
  'ai',
  'social',
  'ecommerce',
  'freelance',
  'crypto',
  'productivity',
  'dev_cloud',
  'global',
  'major_connectivity',
  'china',
];

const EGRESS_GROUP_LABELS: Record<EgressUiGroupKey, string> = {
  core: '基础双栈与本站参考',
  ai: 'AI 平台分流',
  social: '社媒与内容',
  ecommerce: '跨境电商',
  freelance: '自由职业与求职',
  crypto: '加密与金融',
  productivity: '办公与教育',
  dev_cloud: '开发与云服务',
  global: '海外常规站点',
  major_connectivity: '大平台静态资源连通（仅测可达与耗时，不回显 IP）',
  china: '国内参考通道',
};

function resolveEndpointUiGroup(ep: EgressEndpointResult): EgressUiGroupKey {
  if (ep.group) return ep.group;
  if (ep.category === 'self' || ep.category === 'ipv4' || ep.category === 'ipv6') return 'core';
  if (ep.category === 'china') return 'china';
  if (ep.echoesIp === false) return 'major_connectivity';
  if (ep.category === 'ai') return 'ai';
  return 'global';
}

type ExtendedDnsblCategory = DnsblCategory | 'policy_info';

const DNSBL_CATEGORY_ORDER: readonly ExtendedDnsblCategory[] = [
  'mail_policy',
  'attack',
  'proxy_abuse',
  'tor_exit',
  'policy_info',
];

const DNSBL_CATEGORY_LABELS: Record<ExtendedDnsblCategory, string> = {
  mail_policy: '邮件策略',
  attack: '攻击扫描',
  proxy_abuse: '代理滥用',
  tor_exit: 'Tor 出口',
  policy_info: '策略说明（免扣分）',
};

function getDnsblStatusBadge(
  status: DnsblZoneResult['status'],
  category?: ExtendedDnsblCategory,
): {
  label: string;
  tone: 'ok' | 'warn' | 'bad' | 'neutral';
} {
  if (category === 'policy_info' && status === 'listed') {
    return { label: '策略标注', tone: 'neutral' };
  }
  switch (status) {
    case 'listed':
      return { label: '列入', tone: 'bad' };
    case 'clean':
      return { label: '未列入', tone: 'ok' };
    case 'refused':
      return { label: '拒查', tone: 'neutral' };
    case 'error':
      return { label: '超时/失败', tone: 'warn' };
    case 'unsupported':
    default:
      return { label: '不适用', tone: 'neutral' };
  }
}

export interface EgressComparisonPanelProps {
  egress: EgressReport | null | undefined;
  reportIp?: string | null;
  reportVersion?: 4 | 6 | null;
  maskIp: boolean;
  filter: DetailFilter;
  mounted: boolean;
  webrtcLeakedIps?: string[];
  dnsResolvers?: DnsResolverInfo[];
}

export function EgressComparisonPanel({
  egress,
  reportIp,
  reportVersion,
  maskIp,
  filter,
  mounted,
  webrtcLeakedIps,
  dnsResolvers,
}: EgressComparisonPanelProps) {
  const egressEndpoints = egress?.endpoints ?? [];
  const hasSplitRouting = Boolean(egress?.splitRoutingDetected);

  const reachableCount =
    egress?.reachableCount ?? egressEndpoints.filter((ep) => ep.reachable).length;
  const connectivityOnlyCount =
    egress?.connectivityOnlyCount ??
    egressEndpoints.filter((ep) => ep.reachable && ep.echoesIp === false).length;
  const comparableIpv4Count =
    egress?.comparableIpv4Count ??
    egressEndpoints.filter(
      (ep) => ep.reachable && ep.echoesIp !== false && Boolean(ep.ip && !ep.ip.includes(':')),
    ).length;
  const comparableIpv6Count =
    egress?.comparableIpv6Count ??
    egressEndpoints.filter(
      (ep) => ep.reachable && ep.echoesIp !== false && Boolean(ep.ip && ep.ip.includes(':')),
    ).length;

  const primaryVersion =
    reportVersion ?? (reportIp ? (reportIp.includes(':') ? 6 : 4) : null);
  const headerStatsText =
    mounted && egressEndpoints.length > 0
      ? formatEgressHeaderStats({
          reachableCount,
          comparableIpv4Count,
          comparableIpv6Count,
          connectivityOnlyCount,
          primaryVersion,
        })
      : '全程通过域名请求，反映真实分流落点';

  const primaryIsV6 = primaryVersion === 6;

  return (
    <div className="panel-surface mt-3.5 overflow-hidden" data-replay-block="">
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold">
            谁看到了你哪个地址 · 多站出口分流对照
          </h3>
          {hasSplitRouting ? (
            <span
              className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
              style={{
                background: 'var(--tone-warn-bg)',
                color: 'var(--tone-warn)',
              }}
            >
              部分站点出口不同
            </span>
          ) : null}
        </div>
        <span
          data-nosnippet
          className="font-mono-qc text-[11px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          {headerStatsText}
        </span>
      </div>

      {mounted && egressEndpoints.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="qc-egress-table w-full border-collapse text-[12px]">
            <thead>
              <tr
                className="border-b text-left text-[11px]"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--ink-muted)',
                }}
              >
                <th className="px-4 py-2 font-semibold">谁观察到</th>
                <th className="px-4 py-2 font-semibold">观察结果</th>
                <th className="px-4 py-2 text-right font-semibold whitespace-nowrap">
                  与本站是否相同
                </th>
              </tr>
            </thead>
            <tbody>
              {/* Group A: Website HTTP Echoes & Connectivity Probes (ALL endpoints rendered, zero .slice truncation!) */}
              {(() => {
                const visibleEndpoints = egressEndpoints.filter((ep) => {
                  if (filter !== 'issues') return true;
                  if (ep.echoesIp === false) return false;
                  const epIsV6 = ep.category === 'ipv6' || Boolean(ep.ip?.includes(':'));
                  const sameFamily = Boolean(reportIp && epIsV6 === primaryIsV6);
                  const diffFromPrimary = Boolean(
                    ep.ip && reportIp && sameFamily && ep.ip !== reportIp,
                  );
                  return diffFromPrimary && ep.category !== 'china';
                });

                const groupedBuckets = new Map<EgressUiGroupKey, EgressEndpointResult[]>();
                for (const ep of visibleEndpoints) {
                  const key = resolveEndpointUiGroup(ep);
                  const list = groupedBuckets.get(key) ?? [];
                  list.push(ep);
                  groupedBuckets.set(key, list);
                }

                const orderedGroups = EGRESS_GROUP_ORDER.filter((g) => groupedBuckets.has(g));
                const showGroupHeaders = orderedGroups.length > 1;

                const renderEndpointRow = (ep: EgressEndpointResult) => {
                  const isConnectivityOnly = ep.echoesIp === false;
                  const isMajorConnectivity = ep.group === 'major_connectivity';
                  const isChinaEndpoint = ep.category === 'china';
                  const isIpv6Endpoint = ep.category === 'ipv6' || Boolean(ep.ip?.includes(':'));
                  const sameFamilyAsPrimary = Boolean(
                    ep.ip && reportIp && isIpv6Endpoint === primaryIsV6,
                  );
                  const isSameAsPrimary = Boolean(
                    !isConnectivityOnly && sameFamilyAsPrimary && ep.ip === reportIp,
                  );
                  const isOverseasSplit = Boolean(
                    !isConnectivityOnly &&
                      sameFamilyAsPrimary &&
                      ep.ip &&
                      reportIp &&
                      ep.ip !== reportIp &&
                      !isChinaEndpoint,
                  );

                  let relationLabel = '未测得';
                  let relationStyle = {
                    background: 'var(--tone-neutral-bg)',
                    color: 'var(--tone-neutral)',
                  };

                  if (isConnectivityOnly) {
                    relationLabel = ep.reachable ? '仅测连通（无 IP 回显）' : '连接超时';
                  } else if (ep.ip) {
                    if (isSameAsPrimary) {
                      relationLabel = '与本站相同';
                      relationStyle = {
                        background: 'var(--tone-ok-bg)',
                        color: 'var(--tone-ok)',
                      };
                    } else if (isChinaEndpoint) {
                      relationLabel = '国内直连（常见分流）';
                      relationStyle = {
                        background: 'var(--tone-neutral-bg)',
                        color: 'var(--tone-neutral)',
                      };
                    } else if (!sameFamilyAsPrimary && isIpv6Endpoint) {
                      relationLabel = 'IPv6 双栈地址';
                      relationStyle = {
                        background: 'var(--tone-warn-bg)',
                        color: 'var(--tone-warn)',
                      };
                    } else if (!sameFamilyAsPrimary && !isIpv6Endpoint) {
                      relationLabel = 'IPv4 通道地址';
                    } else if (isOverseasSplit) {
                      relationLabel = '出口不同';
                      relationStyle = {
                        background: 'var(--tone-warn-bg)',
                        color: 'var(--tone-warn)',
                      };
                    } else {
                      relationLabel = '已观测';
                    }
                  }

                  const connectivityStatusText = isMajorConnectivity
                    ? ep.reachable
                      ? `资源请求完成 · ${ep.latencyMs}ms`
                      : '连接超时'
                    : ep.reachable
                      ? '可连通'
                      : '未连通';

                  return (
                    <tr
                      key={ep.id}
                      className="border-t"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td
                        className="px-4 py-2 font-medium whitespace-nowrap"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <span>{ep.label}</span>
                          {isConnectivityOnly ? (
                            <span
                              className="rounded-full px-1.5 py-[1px] text-[10px] font-medium"
                              style={{
                                background: 'var(--tone-neutral-bg)',
                                color: 'var(--tone-neutral)',
                              }}
                            >
                              仅测连通
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2" data-nosnippet>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className="font-mono-qc font-semibold"
                            style={{
                              color: isConnectivityOnly
                                ? ep.reachable
                                  ? 'var(--tone-ok)'
                                  : 'var(--ink-muted)'
                                : ep.ip
                                  ? 'var(--ink-primary)'
                                  : 'var(--ink-muted)',
                            }}
                          >
                            {isConnectivityOnly
                              ? connectivityStatusText
                              : ep.ip
                                ? formatDisplayIp(ep.ip, maskIp)
                                : '测不到'}
                          </span>
                          {ep.country ? (
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              {countryCodeToFlag(ep.country)}{' '}
                              {countryCodeToZhName(ep.country)}
                              {ep.colo ? ` · ${ep.colo}` : ''}
                            </span>
                          ) : ep.note && !isMajorConnectivity ? (
                            <span style={{ color: 'var(--ink-muted)' }}>{ep.note}</span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap" data-nosnippet>
                        <span
                          className="inline-flex rounded-full px-2 py-[2px] text-[11px] font-semibold"
                          style={relationStyle}
                        >
                          {relationLabel}
                        </span>
                      </td>
                    </tr>
                  );
                };

                return orderedGroups.map((groupKey) => {
                  const groupRows = groupedBuckets.get(groupKey) ?? [];
                  return (
                    <Fragment key={groupKey}>
                      {showGroupHeaders ? (
                        <tr
                          className="border-t"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-subtle)',
                          }}
                        >
                          <td
                            colSpan={3}
                            className="px-4 py-1.5 text-[11px] font-semibold"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {EGRESS_GROUP_LABELS[groupKey]}（{groupRows.length}）
                          </td>
                        </tr>
                      ) : null}
                      {groupRows.map(renderEndpointRow)}
                    </Fragment>
                  );
                });
              })()}

              {/* Group B: WebRTC extra public IP row (clearly separated channel) */}
              {webrtcLeakedIps && webrtcLeakedIps.length > 0 ? (
                <tr
                  className="border-t"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <td
                    className="px-4 py-2 font-medium whitespace-nowrap"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    WebRTC 通道
                  </td>
                  <td className="font-mono-qc px-4 py-2 font-semibold" data-nosnippet>
                    {webrtcLeakedIps.map((ip) => formatDisplayIp(ip, maskIp)).join(' · ')}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap" data-nosnippet>
                    <span
                      className="inline-flex rounded-full px-2 py-[2px] text-[11px] font-semibold"
                      style={{
                        background: 'var(--tone-warn-bg)',
                        color: 'var(--tone-warn)',
                      }}
                    >
                      额外公网候选
                    </span>
                  </td>
                </tr>
              ) : null}

              {/* Group C: DNS resolver row (explicitly labeled as recursive server, never user's IP) */}
              {filter !== 'issues' && dnsResolvers && dnsResolvers.length > 0 ? (
                <tr
                  className="border-t"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                  }}
                >
                  <td
                    className="px-4 py-2 font-medium whitespace-nowrap"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    DNS 递归服务器
                  </td>
                  <td className="px-4 py-2" data-nosnippet>
                    <span className="font-mono-qc font-medium">
                      {dnsResolvers
                        .slice(0, 2)
                        .map(
                          (r) =>
                            `${resolveDnsProviderName(r)} (${formatDisplayIp(r.ip, maskIp)})${r.country ? ` · ${countryCodeToZhName(r.country)}` : ''}`,
                        )
                        .join(' / ')}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap" data-nosnippet>
                    <span
                      className="inline-flex rounded-full px-2 py-[2px] text-[11px] font-medium"
                      style={{
                        background: 'var(--tone-neutral-bg)',
                        color: 'var(--tone-neutral)',
                      }}
                    >
                      解析服务器（非本机出口）
                    </span>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4"
          aria-hidden="true"
          data-nosnippet
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="rounded-lg border px-3 py-2"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div className="skeleton-shimmer h-3 w-16 rounded" />
              <div className="skeleton-shimmer mt-2 h-4 w-24 rounded" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DetailsSection({
  scanState,
  maskIp,
  feedbackPlatform = 'general',
  onBackToSelf,
  initialMounted = false,
}: DetailsSectionProps) {
  const pathname = usePathname() || '/';
  const [mounted, setMounted] = useState(initialMounted);
  const [filter, setFilter] = useState<DetailFilter>('all');

  useEffect(() => {
    setMounted(true);
  }, []);
  const isLookup = scanState.mode === 'lookup';
  const isScanning =
    scanState.phase === 'idle' ||
    scanState.phase === 'initializing' ||
    scanState.phase === 'probing';
  // Defense in depth: never render a private/loopback report in self mode
  const rawReport = scanState.ipReport;
  const report =
    !isLookup && rawReport && isPrivateOrLoopbackIp(rawReport.ip) ? null : rawReport;

  // Never stay stuck on the hidden 'env' tab when switching into lookup mode
  useEffect(() => {
    if (isLookup && filter === 'env') {
      setFilter('all');
    }
  }, [isLookup, filter]);

  // On-demand neighbor PTR template consistency state (IPv4 only, collapsed by default)
  const [neighborPtrExpanded, setNeighborPtrExpanded] = useState(false);
  const [neighborPtrLoading, setNeighborPtrLoading] = useState(false);
  const [neighborPtrData, setNeighborPtrData] = useState<NeighborPtrSummary | null>(null);
  const [neighborPtrError, setNeighborPtrError] = useState<string | null>(null);
  const neighborAbortRef = useRef<AbortController | null>(null);

  // 服务端 RDAP 直出优先；仅当服务端未返回或不可用且用户主动展开时，才回退浏览器直连 RIR RDAP
  const extReport = report as ExtendedIpReport | null;
  const serverRegistry = extReport?.registry ?? null;
  const hasServerRdapOk = Boolean(serverRegistry && serverRegistry.status === 'ok');
  const [rdapUserToggled, setRdapUserToggled] = useState<'open' | 'closed' | null>(null);
  const [rdapLoading, setRdapLoading] = useState(false);
  const [rdapResult, setRdapResult] = useState<RegistryLookupResult | null>(null);
  const rdapAbortRef = useRef<AbortController | null>(null);

  const rdapExpanded = rdapUserToggled !== null ? rdapUserToggled === 'open' : hasServerRdapOk;
  const effectiveRdapResult =
    rdapResult ??
    (serverRegistry && serverRegistry.status !== 'unavailable' ? serverRegistry : null);
  const isServingFromServerRdap = Boolean(hasServerRdapOk && !rdapResult);

  const reportIpKey = report?.ip ?? null;
  useEffect(() => {
    neighborAbortRef.current?.abort();
    neighborAbortRef.current = null;
    rdapAbortRef.current?.abort();
    rdapAbortRef.current = null;

    setNeighborPtrExpanded(false);
    setNeighborPtrLoading(false);
    setNeighborPtrData(report?.neighborPtr ?? null);
    setNeighborPtrError(null);

    setRdapUserToggled(null);
    setRdapLoading(false);
    setRdapResult(null);

    return () => {
      neighborAbortRef.current?.abort();
      rdapAbortRef.current?.abort();
    };
  }, [reportIpKey]);

  const handleToggleNeighborPtr = async () => {
    if (!report || report.version !== 4 || report.isPrivate) return;
    const nextOpen = !neighborPtrExpanded;
    setNeighborPtrExpanded(nextOpen);
    if (!nextOpen || neighborPtrData || neighborPtrLoading) return;

    neighborAbortRef.current?.abort();
    const controller = new AbortController();
    neighborAbortRef.current = controller;
    setNeighborPtrLoading(true);
    setNeighborPtrError(null);

    try {
      const res = await fetch(`/api/ip/neighbors?ip=${encodeURIComponent(report.ip)}`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = (await res.json()) as
        | { neighborPtr?: NeighborPtrSummary; applicable?: boolean }
        | NeighborPtrSummary;
      if (controller.signal.aborted) return;
      const summary: NeighborPtrSummary =
        'neighborPtr' in raw && raw.neighborPtr
          ? raw.neighborPtr
          : (raw as NeighborPtrSummary);
      setNeighborPtrData(summary);
    } catch (err) {
      if (controller.signal.aborted) return;
      const aborted = err instanceof Error && err.name === 'AbortError';
      if (!aborted) {
        setNeighborPtrError('同网段 PTR 采样暂时不可用，请稍后重试。');
      }
    } finally {
      if (!controller.signal.aborted) {
        setNeighborPtrLoading(false);
      }
    }
  };

  const runDirectRdapLookup = async (forceRefresh = false) => {
    if (!report || report.isPrivate) return;
    if (!forceRefresh && (rdapLoading || rdapResult)) return;

    rdapAbortRef.current?.abort();
    const controller = new AbortController();
    rdapAbortRef.current = controller;
    setRdapLoading(true);

    try {
      const res = await queryBrowserRdap(report.ip, {
        timeoutMs: 4500,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setRdapResult(res);
    } finally {
      if (!controller.signal.aborted) {
        setRdapLoading(false);
      }
    }
  };

  const handleToggleRdap = () => {
    const nextOpen = !rdapExpanded;
    setRdapUserToggled(nextOpen ? 'open' : 'closed');
    // 仅当服务端未直接返回可用 RDAP 信息且用户主动展开时，才回退调用浏览器直连 RIR RDAP
    if (nextOpen && !hasServerRdapOk && !effectiveRdapResult && !rdapLoading) {
      void runDirectRdapLookup(false);
    }
  };

  // 4 streamlined, calm, non-overlapping local network & device cards (self mode only)
  const localCards = useMemo(() => {
    if (isLookup) return [];

    const envItems = scanState.environment?.data?.items ?? [];
    const byId = new Map(envItems.map((it) => [it.id, it]));

    // 1. WebRTC channel
    const webrtc = scanState.webrtc;
    const wrData = webrtc?.data ?? null;
    const webrtcStatusLabel = !webrtc
      ? '检测中'
      : wrData?.noticeReason === 'exit_in_cn_no_split_compare'
        ? '不做分流比对'
        : wrData?.noticeReason === 'empty_http_exit_list'
          ? '待比对'
          : wrData?.noticeReason === 'domestic_stun_no_global_response'
            ? '缺少国外对照'
            : wrData?.noticeReason === 'protocol_family_mismatch'
              ? '协议族不同'
              : webrtc.status === 'ok'
                ? '一致'
                : webrtc.status === 'unknown'
                  ? '无法判定'
                  : webrtc.status === 'critical' || webrtc.status === 'risk'
                    ? '见额外 IP'
                    : '留意';
    const webrtcVal = (() => {
      if (!wrData) return '正在探测 STUN 候选地址…';
      if (wrData.noticeReason === 'empty_http_exit_list') {
        return '本次尚无可比对的 HTTP 出口地址';
      }
      if (wrData.noticeReason === 'exit_in_cn_no_split_compare') {
        return wrData.protocolFamilyMismatch
          ? '出口在中国大陆，不做国内外分流比对（协议族不同，未直接比对）'
          : '出口在中国大陆，不做国内外分流比对';
      }
      if (wrData.status === 'unknown') {
        if (wrData.unknownReason === 'webrtc_disabled') return '浏览器已禁用或不支持 WebRTC';
        if (wrData.unknownReason === 'mdns_only') return '仅检测到 mDNS 隐藏候选地址';
        if (wrData.unknownReason === 'private_only') return '仅检测到内网候选地址';
        if (wrData.unknownReason === 'all_timeout') return 'STUN 探测全部超时';
        if (wrData.unknownReason === 'error') return 'WebRTC 探测异常';
        return wrData.hasMdnsOnly ? '仅本地 mDNS 候选' : '未获取到公网反射地址';
      }
      if (wrData.leakedIps.length > 0) {
        const ipsText = wrData.leakedIps.map((ip) => formatDisplayIp(ip, maskIp)).join(' · ');
        if (wrData.protocolFamilyMismatch) return `${ipsText}（协议族不同，未直接比对）`;
        if (wrData.noticeReason === 'domestic_stun_no_global_response') {
          return `${ipsText}（国外节点无返回）`;
        }
        return ipsText;
      }
      return wrData.hasMdnsOnly ? '仅本地 mDNS 候选' : '未暴露额外公网 IP';
    })();
    const webrtcCard = {
      id: 'webrtc',
      k: 'WebRTC 通道',
      ready: Boolean(webrtc),
      tone:
        wrData?.noticeReason === 'exit_in_cn_no_split_compare' ||
        wrData?.noticeReason === 'empty_http_exit_list'
          ? ('neutral' as const)
          : webrtc
            ? getProbeTone(webrtc.status)
            : ('neutral' as const),
      statusLabel: webrtcStatusLabel,
      val: webrtcVal,
      why: webrtc?.evidence
        ? maskIpsInText(webrtc.evidence, maskIp)
        : '对比海外与国内 STUN 返回的公网候选地址；仅国内 STUN 返回国内 IP 通常与分流直连有关。',
      src: webrtc?.source || '多路 STUN 对比',
    };

    // 2. DNS recursive resolver (explicitly labeled as resolver server, NOT user's own IP)
    const dns = scanState.dns;
    const dnsCard = {
      id: 'dns',
      k: 'DNS 递归解析服务器',
      ready: Boolean(dns),
      tone: dns ? getProbeTone(dns.status) : ('neutral' as const),
      statusLabel: !dns
        ? '检测中'
        : dns.status === 'ok'
          ? '正常'
          : dns.status === 'unknown' || dns.status === 'error'
            ? '测不到'
            : dns.status === 'critical'
              ? '留意分流'
              : '留意',
      val: dns?.data?.resolvers.length
        ? dns.data.resolvers
            .slice(0, 2)
            .map((r) => {
              const provider = resolveDnsProviderName(r);
              const ctry = r.country ? ` (${countryCodeToZhName(r.country)})` : '';
              return `${provider}${ctry} · ${formatDisplayIp(r.ip, maskIp)}`;
            })
            .join(' / ')
        : dns
          ? dns.conclusion
          : '正在识别当前 DNS 解析器…',
      why:
        dns?.evidence ||
        '此处显示的是替你解析域名的 DNS 服务器归属，不是你本机的另一个公网 IP（常见公共 Anycast DNS 不会误判）。',
      src: dns?.source || '解析器回显',
    };

    // 3. IPv6 connection (directly using prober's truthful getObservedIpv6Detail)
    const ipv6Detail = getObservedIpv6Detail(
      scanState.egress?.data,
      report?.geo.primary.countryCode,
    );
    const ipv6Tone: 'ok' | 'warn' | 'bad' | 'neutral' = !scanState.egress
      ? 'neutral'
      : ipv6Detail.hasCrossRegionConflict
        ? 'warn'
        : ipv6Detail.scope === 'international'
          ? 'warn'
          : 'neutral';
    const ipv6Card = {
      id: 'ipv6',
      k: 'IPv6 连接状态',
      ready: Boolean(scanState.egress),
      tone: ipv6Tone,
      statusLabel: !scanState.egress ? '检测中' : ipv6Detail.statusLabel,
      val: !scanState.egress
        ? '正在通过双栈域名探测…'
        : ipv6Detail.ip
          ? `${formatDisplayIp(ipv6Detail.ip, maskIp)}${ipv6Detail.providerHint ? ` · ${ipv6Detail.providerHint}` : ''}`
          : '本次未测得 IPv6',
      why: ipv6Detail.summary,
      src: scanState.egress ? `观测来源：${ipv6Detail.source}` : '双栈域名探测',
    };

    // 4. Local device settings (calmly merged timezone + language; NO scary 0/100, NO flag emoji card)
    const tzItem = byId.get('timezone');
    const utcItem = byId.get('utc_offset');
    const langItem = byId.get('language');
    const internalConflict = utcItem?.status === 'severe' || utcItem?.status === 'notice';
    const tzDiff = tzItem?.status === 'severe' || tzItem?.status === 'notice';
    const settingsTone: 'ok' | 'warn' | 'bad' | 'neutral' = !scanState.environment
      ? 'neutral'
      : internalConflict
        ? 'bad'
        : tzDiff
          ? 'warn'
          : 'ok';
    const tzVal = tzItem?.detectedValue || '未知时区';
    const langVal = langItem?.detectedValue || '未知语言';
    const settingsNotes = [
      internalConflict ? utcItem?.evidence : null,
      tzItem?.evidence,
      langItem?.evidence,
    ].filter(Boolean);

    const settingsCard = {
      id: 'local_settings',
      k: '本机设置（时区与语言）',
      ready: Boolean(scanState.environment),
      tone: settingsTone,
      statusLabel: !scanState.environment
        ? '检测中'
        : internalConflict
          ? '时区冲突'
          : tzDiff
            ? '与出口跨区'
            : '常规',
      val: scanState.environment ? `${tzVal} · ${langVal}` : '正在本地读取浏览器时区与语言…',
      why:
        settingsNotes.length > 0
          ? settingsNotes.join('；')
          : '仅在浏览器本地比对系统时区、UTC 偏移与首选语言，绝不上传服务器。',
      src: '仅本机浏览器本地计算',
    };

    const cards = [webrtcCard, dnsCard, ipv6Card, settingsCard];

    const browserSig = scanState.browserSignals as ExtendedBrowserSignals | null | undefined;
    if (
      browserSig &&
      (browserSig.canvasConsistent !== undefined ||
        browserSig.audioConsistent !== undefined ||
        browserSig.webgpuInfo !== undefined)
    ) {
      const hasRandomNoise =
        browserSig.canvasConsistent === false || browserSig.audioConsistent === false;
      const canvasTxt =
        browserSig.canvasConsistent === true
          ? '一致'
          : browserSig.canvasConsistent === false
            ? '两次不一致'
            : '未测得';
      const audioTxt =
        browserSig.audioConsistent === true
          ? '一致'
          : browserSig.audioConsistent === false
            ? '两次不一致'
            : '未测得';
      const gpuTxt = browserSig.webgpuInfo?.supported
        ? browserSig.webgpuInfo.vendor
          ? ` · WebGPU: ${browserSig.webgpuInfo.vendor}${browserSig.webgpuInfo.isFallbackAdapter ? ' (软件回退)' : ''}`
          : ' · WebGPU: 已支持'
        : '';

      cards.push({
        id: 'render_consistency',
        k: '浏览器渲染一致性（本地参考）',
        ready: true,
        tone: hasRandomNoise
          ? ('neutral' as const)
          : browserSig.canvasConsistent === true || browserSig.audioConsistent === true
            ? ('ok' as const)
            : ('neutral' as const),
        statusLabel: hasRandomNoise
          ? '存在随机化差异'
          : browserSig.canvasConsistent === true || browserSig.audioConsistent === true
            ? '两次一致'
            : '未测得',
        val: `Canvas: ${canvasTxt} · Audio: ${audioTxt}${gpuTxt}`,
        why: hasRandomNoise
          ? '连续两次渲染哈希不一致（常见于防指纹扩展或随机噪声策略）；仅作中性环境参考，绝不扣减 IP 纯净度分值。'
          : '同参数连续两次 Canvas 2D 与 OfflineAudioContext 渲染比对及 WebGPU 基本适配器信息，仅在浏览器本地运算，绝不上传。',
        src: '仅本机浏览器本地渲染比对',
      });
    }

    return cards;
  }, [
    isLookup,
    scanState.environment,
    scanState.webrtc,
    scanState.dns,
    scanState.egress,
    scanState.browserSignals,
    report?.geo.primary.countryCode,
    maskIp,
  ]);

  // All egress endpoints (NEVER .slice(0, 6)! Render all probed endpoints cleanly)
  const egressEndpoints = useMemo(
    () => scanState.egress?.data?.endpoints ?? [],
    [scanState.egress],
  );

  const hasSplitRouting = Boolean(scanState.egress?.data?.splitRoutingDetected);
  const hasWebrtcExtraIp = Boolean(
    scanState.webrtc?.data && scanState.webrtc.data.leakedIps.length > 0,
  );
  const hasEgressIssue = hasSplitRouting || hasWebrtcExtraIp;

  const breakdownRows = useMemo(() => {
    if (!report) return [];
    const list = report.score.breakdown;
    if (filter === 'issues') {
      return list.filter((item) => item.delta < 0 || typeof item.cap === 'number');
    }
    return list;
  }, [report, filter]);

  const visibleLocalCards = useMemo(() => {
    if (filter === 'issues') {
      return localCards.filter((c) => c.tone === 'bad' || c.tone === 'warn');
    }
    return localCards;
  }, [localCards, filter]);

  // Count only ACTUAL completed signals (never unrun placeholders)
  const completedSignalCount =
    (report?.signals.length ?? 0) +
    (isLookup
      ? 0
      : localCards.filter((c) => c.ready).length +
        egressEndpoints.filter((ep) => ep.status !== 'unknown' || Boolean(ep.ip)).length);

  const issueCount =
    (report
      ? report.score.breakdown.filter((b) => b.delta < 0 || typeof b.cap === 'number').length
      : 0) +
    (isLookup
      ? 0
      : localCards.filter((c) => c.tone === 'bad' || c.tone === 'warn').length +
        (hasSplitRouting ? 1 : 0));

  const showIpSection = filter === 'all' || filter === 'ip' || filter === 'issues';
  const showLocalSection = !isLookup && (filter === 'all' || filter === 'env' || filter === 'issues');
  // In "仅看异常", keep the egress difference table visible whenever split routing or extra WebRTC IP exists!
  const showEgressTable =
    !isLookup &&
    (filter === 'all' || filter === 'env' || (filter === 'issues' && hasEgressIssue));

  const tabs: Array<{ id: DetailFilter; label: string }> = isLookup
    ? [
        { id: 'all', label: '全部明细' },
        { id: 'issues', label: issueCount > 0 ? `仅看异常 (${issueCount})` : '仅看异常' },
        { id: 'ip', label: 'IP 扣分账单' },
      ]
    : [
        { id: 'all', label: '全部明细' },
        { id: 'issues', label: issueCount > 0 ? `仅看异常 (${issueCount})` : '仅看异常' },
        { id: 'ip', label: 'IP 扣分账单' },
        { id: 'env', label: '路由与本机' },
      ];

  // Multi-DB geo status pill (respecting sourceCount and discrepancyLevel)
  const geoBadge = useMemo(() => {
    if (!report) {
      return {
        text: '核对中',
        style: { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' },
      };
    }
    const srcCount = report.geo.sourceCount ?? report.geo.sources.length;
    const level =
      report.geo.discrepancyLevel ?? (report.geo.hasDiscrepancy ? 'country' : 'none');
    if (srcCount <= 1) {
      return {
        text: '仅 1 个地理源',
        style: { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' },
      };
    }
    if (level === 'country') {
      return {
        text: '国家定位有分歧',
        style: { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' },
      };
    }
    if (level === 'city') {
      return {
        text: '国家一致 · 城市略有差异',
        style: { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' },
      };
    }
    return {
      text: `${srcCount} 库一致`,
      style: { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' },
    };
  }, [report]);

  return (
    <section
      className="mt-10"
      id="details"
      aria-label="全维度质检明细"
      data-seo-protect="ipqc-details-section"
      data-replay-block=""
    >
      {/* Header + Filter Tabs */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-serif-qc m-0 inline-flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.015em] sm:text-[19px]">
          <span>{isLookup ? 'IP 评分账单与多库核验' : '全维度质检明细'}</span>
          {mounted && completedSignalCount > 0 ? (
            <span
              data-nosnippet
              className="font-mono-qc rounded-full px-2 py-0.5 text-[11px] font-semibold"
              style={{ background: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
            >
              已完成 {completedSignalCount} 项
            </span>
          ) : null}
        </h2>

        <div
          className="inline-flex flex-wrap gap-0.5 rounded-full border p-[3px]"
          style={{
            background: 'var(--bg-subtle)',
            borderColor: 'var(--border-default)',
          }}
          role="tablist"
          aria-label="明细筛选"
        >
          {tabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setFilter(tab.id);
                  trackEvent('details_interact', {
                    page: resolveAnalyticsPage(pathname),
                    action: 'filter_tab',
                    tab: tab.id,
                  });
                }}
                className="cursor-pointer rounded-full px-3 py-1 text-[12px] transition-all"
                style={{
                  background: active ? 'var(--bg-paper)' : 'transparent',
                  color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  fontWeight: active ? 600 : 500,
                  boxShadow: active ? 'var(--shadow-card)' : 'none',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. IP Transparent Score Ledger + Multi-DB Geo Comparison */}
      {showIpSection ? (
        <div className="mb-4 grid grid-cols-1 gap-3.5 lg:grid-cols-[1.25fr_0.75fr]">
          {/* Score Ledger */}
          <div id="score-ledger" className="panel-surface scroll-mt-20 overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
            >
              <h3 className="m-0 text-[13.5px] font-semibold">IP 纯净度打分账单</h3>
              {mounted && report ? (
                <span
                  data-nosnippet
                  className="font-mono-qc text-[11px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {report.score.evidenceCount} 个独立源 ·{' '}
                  {formatCacheLabel(report.cacheStatus)}
                </span>
              ) : (
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  每笔扣分写清来源与依据
                </span>
              )}
            </div>

            {!mounted || !report ? (
              <div className="space-y-3 p-4" aria-hidden="true" data-nosnippet>
                <div className="skeleton-shimmer h-10 rounded" />
                <div className="skeleton-shimmer h-10 rounded" />
                <div className="skeleton-shimmer h-10 rounded" />
              </div>
            ) : (
              <div className="overflow-x-auto" data-nosnippet>
                <table className="w-full border-collapse text-[12.5px]">
                  <tbody>
                    {filter !== 'issues' ? (
                      <tr style={{ borderBottom: '1px solid var(--border-default)' }}>
                        <td
                          className="px-4 py-2.5 align-top font-semibold whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          起始基准
                        </td>
                        <td
                          className="px-4 py-2.5 align-top"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          公网 IP 从 100 分起算，按公开规则逐项扣分或触发封顶上限
                          <div
                            className="font-mono-qc mt-0.5 text-[10.5px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            规则口径：IPQC 公开模型
                          </div>
                        </td>
                        <td
                          className="font-mono-qc px-4 py-2.5 text-right align-top font-semibold whitespace-nowrap"
                          style={{ color: 'var(--tone-ok)' }}
                        >
                          {report.score.baseScore}
                        </td>
                      </tr>
                    ) : null}

                    {breakdownRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={3}
                          className="px-4 py-5 text-center text-[12.5px]"
                          style={{ color: 'var(--tone-ok)' }}
                        >
                          未触发任何扣分或硬上限规则，该 IP 各项风险信号干净。
                        </td>
                      </tr>
                    ) : (
                      breakdownRows.map((item) => {
                        const tone = severityTone(item.severity, item.delta);
                        const deltaColor =
                          tone === 'bad'
                            ? 'var(--tone-bad)'
                            : tone === 'warn'
                              ? 'var(--tone-warn)'
                              : tone === 'neutral'
                                ? 'var(--tone-neutral)'
                                : 'var(--tone-ok)';
                        return (
                          <tr
                            key={item.id}
                            style={{ borderTop: '1px solid var(--border-default)' }}
                          >
                            <td
                              className="px-4 py-2.5 align-top font-semibold"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              <div>{item.label}</div>
                              {typeof item.cap === 'number' ? (
                                <span
                                  className="font-mono-qc mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                  style={{
                                    background: 'var(--tone-bad-bg)',
                                    color: 'var(--tone-bad)',
                                  }}
                                >
                                  封顶上限 ≤ {item.cap}
                                </span>
                              ) : null}
                            </td>
                            <td
                              className="px-4 py-2.5 align-top leading-[1.55]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {item.reason}
                              <div
                                className="font-mono-qc mt-0.5 text-[10.5px]"
                                style={{ color: 'var(--ink-muted)' }}
                              >
                                来源：{item.source}
                              </div>
                            </td>
                            <td
                              className="font-mono-qc px-4 py-2.5 text-right align-top font-semibold whitespace-nowrap"
                              style={{ color: deltaColor }}
                            >
                              {item.delta === 0
                                ? '+0'
                                : item.delta > 0
                                  ? `+${item.delta}`
                                  : item.delta}
                            </td>
                          </tr>
                        );
                      })
                    )}

                    {report.score.appliedCap ? (
                      <tr
                        style={{
                          borderTop: '1px solid var(--border-default)',
                          background: 'var(--tone-bad-bg)',
                        }}
                      >
                        <td
                          className="px-4 py-2.5 align-top font-semibold"
                          style={{ color: 'var(--tone-bad)' }}
                        >
                          最终触发封顶上限
                        </td>
                        <td
                          className="px-4 py-2.5 align-top text-[12px]"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {report.score.appliedCap.reason}（来源：{report.score.appliedCap.source}）
                        </td>
                        <td
                          className="font-mono-qc px-4 py-2.5 text-right align-top font-semibold whitespace-nowrap"
                          style={{ color: 'var(--tone-bad)' }}
                        >
                          ≤ {report.score.appliedCap.cap}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Multi-DB Geo, Native/Broadcast & /24 Neighbor Panel (No duplicated ASN row) */}
          <div className="panel-surface flex flex-col overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
            >
              <h3 className="m-0 text-[13.5px] font-semibold">多库归属地与网段邻居</h3>
              {mounted ? (
                <span
                  data-nosnippet
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                  style={geoBadge.style}
                >
                  {geoBadge.text}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  data-nosnippet
                  className="skeleton-shimmer inline-block h-5 w-14 rounded-full"
                />
              )}
            </div>

            {!mounted || !report ? (
              <div className="space-y-3 p-4" aria-hidden="true" data-nosnippet>
                <div className="skeleton-shimmer h-6 rounded" />
                <div className="skeleton-shimmer h-6 rounded" />
                <div className="skeleton-shimmer h-14 rounded" />
              </div>
            ) : (
              <div className="flex flex-1 flex-col gap-2.5 p-4 text-[12.5px]">
                {/* Multi-source Geo rows */}
                {report.geo.sources.length > 0 ? (
                  report.geo.sources.map((src, i) => (
                    <div
                      key={`${src.source}-${i}`}
                      className="flex items-baseline justify-between gap-2 border-b pb-2"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <span
                        className="shrink-0 text-[12px] whitespace-nowrap"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {src.source}
                      </span>
                      <span
                        data-nosnippet
                        className="text-right font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {countryCodeToFlag(src.countryCode)}{' '}
                        {[
                          src.countryName || countryCodeToZhName(src.countryCode),
                          src.region,
                          src.city,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '未知'}
                      </span>
                    </div>
                  ))
                ) : (
                  <div
                    className="flex items-baseline justify-between gap-2 border-b pb-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      地理定位
                    </span>
                    <span data-nosnippet className="font-semibold">
                      暂无地理库命中
                    </span>
                  </div>
                )}

                <GeoReferences report={report} />

                {/* Network type & visible rationale */}
                <div
                  className="border-b pb-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="shrink-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      网络类型判定
                    </span>
                    <span
                      data-nosnippet
                      className="rounded-full px-2 py-[2px] text-[11.5px] font-semibold"
                      style={getToneColors(
                        getIpTypeTone(report.ipType, report.ipTypeReasonCode),
                      )}
                    >
                      {report.ipTypeLabel}
                    </span>
                  </div>
                  {report.ipTypeEvidence ? (
                    <div
                      data-nosnippet
                      className="mt-1 text-right text-[11px] leading-[1.45] break-words"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {maskIpsInText(report.ipTypeEvidence, maskIp)}
                    </div>
                  ) : null}
                </div>

                {/* PTR Reverse DNS & FCrDNS Verification + Gate 4 Template & Keywords */}
                <div
                  className="border-b pb-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="shrink-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      PTR 反向解析
                    </span>
                    <div className="flex flex-wrap items-center justify-end gap-1" data-nosnippet>
                      {getPtrVerificationBadges(report.ptr).map((badge) => (
                        <span
                          key={badge.label}
                          className="rounded-full px-2 py-[2px] text-[10.5px] font-semibold whitespace-nowrap"
                          style={getToneColors(badge.tone)}
                        >
                          {badge.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div
                    data-nosnippet
                    className="font-mono-qc mt-1 text-right text-[11.5px] font-medium break-all"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {formatDisplayPtr(report.ptr, maskIp)}
                  </div>
                  {report.ptr?.template ? (
                    <div
                      data-nosnippet
                      className="font-mono-qc mt-1 text-right text-[11px] break-all"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      模式模板：{maskPtrTemplate(report.ptr.template, maskIp)}
                    </div>
                  ) : null}
                  {report.ptr?.keywordHits &&
                  (report.ptr.keywordHits.hosting.length > 0 ||
                    report.ptr.keywordHits.staticBusiness.length > 0 ||
                    report.ptr.keywordHits.access.length > 0) ? (
                    <div
                      data-nosnippet
                      className="mt-1.5 flex flex-wrap items-center justify-end gap-1"
                    >
                      {report.ptr.keywordHits.hosting.map((kw) => (
                        <span
                          key={`ptr-h-${kw}`}
                          className="rounded-full px-2 py-[1px] text-[10px] font-semibold"
                          style={getToneColors('bad')}
                        >
                          机房词：{kw}
                        </span>
                      ))}
                      {report.ptr.keywordHits.staticBusiness.map((kw) => (
                        <span
                          key={`ptr-s-${kw}`}
                          className="rounded-full px-2 py-[1px] text-[10px] font-semibold"
                          style={getToneColors('warn')}
                        >
                          静态/专线词：{kw}
                        </span>
                      ))}
                      {report.ptr.keywordHits.access.map((kw) => (
                        <span
                          key={`ptr-a-${kw}`}
                          className="rounded-full px-2 py-[1px] text-[10px] font-semibold"
                          style={getToneColors('ok')}
                        >
                          接入词：{kw}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Native / Broadcast */}
                <div
                  className="flex items-baseline justify-between gap-2 border-b pb-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <span className="shrink-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    归属登记核对
                  </span>
                  <span
                    data-nosnippet
                    className="text-right font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {report.nativeCheck.label}
                    {report.nativeCheck.registeredCountry && report.nativeCheck.locatedCountry
                      ? `（登记 ${countryCodeToZhName(report.nativeCheck.registeredCountry)} / 定位 ${countryCodeToZhName(report.nativeCheck.locatedCountry)}）`
                      : ''}
                  </span>
                </div>

                {/* Same /24 Neighbor summary + on-demand Neighbor PTR consistency (IPv4 only, collapsed by default) */}
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="shrink-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      同网段（/24）风险邻居
                    </span>
                    <span
                      data-nosnippet
                      className="font-mono-qc text-right text-[12px] font-semibold"
                      style={{
                        color:
                          report.neighbor.level === 'heavy'
                            ? 'var(--tone-bad)'
                            : report.neighbor.level === 'elevated' || report.neighbor.level === 'low'
                              ? 'var(--tone-warn)'
                              : 'var(--tone-ok)',
                      }}
                    >
                      {report.neighbor.cidr24
                        ? `同 /24 有 ${report.neighbor.flaggedCount} 个地址被标记（高置信 ${report.neighbor.highConfidenceCount}）`
                        : 'IPv6 暂不按 /24 统计'}
                    </span>
                  </div>

                  {report.version === 4 && !report.isPrivate ? (
                    <div className="flex flex-col items-end gap-1.5" data-nosnippet>
                      <button
                        type="button"
                        onClick={() => void handleToggleNeighborPtr()}
                        aria-expanded={neighborPtrExpanded}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                        style={{
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-elevated)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <span>
                          {neighborPtrExpanded
                            ? '收起同网段 PTR 模板一致性'
                            : '查看同网段 PTR 模板一致性（按需抽样）'}
                        </span>
                        <ChevronDown
                          className={`h-3 w-3 transition-transform ${neighborPtrExpanded ? 'rotate-180' : ''}`}
                        />
                      </button>

                      {neighborPtrExpanded ? (
                        <div
                          className="w-full rounded-lg border px-2.5 py-2 text-[11.5px] leading-[1.55]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-elevated)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          {neighborPtrLoading ? (
                            <span className="inline-flex items-center gap-1.5">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              <span>正在抽样同 /24 网段 PTR 模板一致性…</span>
                            </span>
                          ) : neighborPtrError ? (
                            <span style={{ color: 'var(--tone-warn)' }}>{neighborPtrError}</span>
                          ) : neighborPtrData ? (
                            neighborPtrData.applicable ? (
                              <div className="space-y-1">
                                <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                                  同网段抽样 {neighborPtrData.sampled} 个，{neighborPtrData.found}{' '}
                                  个有反向解析，其中 {neighborPtrData.sameTemplate} 个同模板
                                </div>
                                {neighborPtrData.template ? (
                                  <div
                                    className="font-mono-qc text-[10.5px] break-all"
                                    style={{ color: 'var(--ink-muted)' }}
                                  >
                                    匹配模板：{maskPtrTemplate(neighborPtrData.template, maskIp)}
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <span>
                                {neighborPtrData.reason || '当前网段暂不适用同网段 PTR 模板抽样'}
                              </span>
                            )
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {report.geo.discrepancyNote ? (
                  <div
                    data-nosnippet
                    className="rounded-lg px-2.5 py-2 text-[11.5px] leading-[1.5]"
                    style={{
                      background:
                        report.geo.discrepancyLevel === 'country'
                          ? 'var(--tone-warn-bg)'
                          : 'var(--bg-elevated)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {report.geo.discrepancyNote}
                  </div>
                ) : null}

                <div
                  data-nosnippet
                  className="rounded-lg px-2.5 py-2 text-[11.5px] leading-[1.55]"
                  style={{
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {report.nativeCheck.note}
                </div>

                <div
                  className="mt-auto flex items-center justify-between border-t pt-2.5 text-[11.5px]"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}
                >
                  <span>发现地区或类型判错？</span>
                  <Link
                    href={maskIp ? '/corrections' : `/corrections?ip=${encodeURIComponent(report.ip)}`}
                    className="font-semibold underline underline-offset-3 hover:text-[var(--ink-primary)]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    提交纠错 →
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* 1B. Live 9-Zone DNSBL Details + Owned Network (Gate 1 + BGP Adjacency) + On-Demand RIR RDAP (#registry) */}
      {showIpSection && mounted && report ? (
        <div className="mb-4 space-y-3.5" data-nosnippet>
          {/* Live 9-Zone DNSBL Matrix + Owned Network (AS Scale & BGP Adjacency) */}
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {/* 9-Zone DNSBL */}
            <div className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <h3 className="m-0 text-[13.5px] font-semibold">实时黑名单明细（DNSBL）</h3>
                {report.dnsblStats ? (
                  <span
                    className="font-mono-qc text-[11px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    适用 {report.dnsblStats.applicable} 家 · 成功 {report.dnsblStats.succeeded} 家 · 列入{' '}
                    {report.dnsblStats.listed} 家 · 失败 {report.dnsblStats.failed} 家
                  </span>
                ) : null}
              </div>

              <div className="p-4 text-[12px]">
                {report.dnsblResults && report.dnsblResults.length > 0 ? (
                  <div className="space-y-3">
                    {DNSBL_CATEGORY_ORDER.map((category) => {
                      const items = report.dnsblResults!.filter(
                        (z) => z.category === category && (filter !== 'issues' || z.status === 'listed'),
                      );
                      if (items.length === 0) return null;
                      return (
                        <div key={category} className="space-y-1.5">
                          <div
                            className="text-[11px] font-semibold"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            {DNSBL_CATEGORY_LABELS[category]}
                          </div>
                          <div className="space-y-1">
                            {items.map((zone) => {
                              const badge = getDnsblStatusBadge(zone.status, category);
                              const codeList =
                                zone.codes && zone.codes.length > 0
                                  ? zone.codes.join(', ')
                                  : zone.code || null;
                              return (
                                <div
                                  key={zone.zoneId}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
                                  style={{
                                    borderColor: 'var(--border-hairline)',
                                    background: 'var(--bg-paper)',
                                  }}
                                >
                                  <div className="min-w-0">
                                    <div
                                      className="font-medium"
                                      style={{ color: 'var(--ink-primary)' }}
                                    >
                                      {zone.name}
                                    </div>
                                    {codeList || zone.meaning ? (
                                      <div
                                        className="font-mono-qc text-[10.5px]"
                                        style={{ color: 'var(--ink-muted)' }}
                                      >
                                        {codeList ? `返回码 ${codeList}` : ''}
                                        {codeList && zone.meaning ? ' · ' : ''}
                                        {zone.meaning ?? ''}
                                      </div>
                                    ) : null}
                                  </div>
                                  <span
                                    className="rounded-full px-2 py-[2px] text-[10.5px] font-semibold whitespace-nowrap"
                                    style={getToneColors(badge.tone)}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                    {filter === 'issues' &&
                    !report.dnsblResults.some((z) => z.status === 'listed') ? (
                      <div style={{ color: 'var(--tone-ok)' }}>
                        实时 DNSBL 列表当前未见列入项。
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-1.5" style={{ color: 'var(--ink-secondary)' }}>
                    <div>
                      {report.flags.blacklistSummary ||
                        ((report.flags.effectiveDnsblHits?.length ?? 0) > 0
                          ? `命中黑名单：${report.flags.effectiveDnsblHits!.join('、')}`
                          : '本次查询公开黑名单未见列入记录')}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Owned Network: Gate 1 AS Scale + BGP Adjacency */}
            <div className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <h3 className="m-0 text-[13.5px] font-semibold">所属网络</h3>
                {report.asnScale?.isTier1 ? (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                    style={getToneColors('neutral')}
                  >
                    Tier-1 骨干转接网
                  </span>
                ) : null}
              </div>

              <div className="space-y-2.5 p-4 text-[12px]">
                <div
                  className="flex items-baseline justify-between gap-2 border-b pb-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <span style={{ color: 'var(--ink-muted)' }}>自治系统与机构</span>
                  <span
                    className="font-mono-qc text-right font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    {[
                      report.asn.asn ? `AS${report.asn.asn}` : null,
                      report.asn.org,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '未见公开 AS 登记'}
                  </span>
                </div>

                {extReport?.subleaseInfo ? (
                  <div
                    className="space-y-1 border-b pb-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span style={{ color: 'var(--ink-muted)' }}>子段转租与直属登记核验</span>
                      <span
                        className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                        style={getToneColors(
                          extReport.subleaseInfo.status === 'subleased_hosting'
                            ? 'bad'
                            : extReport.subleaseInfo.status === 'subleased_org'
                              ? 'warn'
                              : extReport.subleaseInfo.status === 'native_isp' ||
                                  extReport.subleaseInfo.status === 'single_org'
                                ? 'ok'
                                : 'neutral',
                        )}
                      >
                        {extReport.subleaseInfo.label}
                      </span>
                    </div>
                    {(extReport.subleaseInfo.asnOrg || extReport.subleaseInfo.registrantOrg) ? (
                      <div className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                        BGP ASN 机构：{extReport.subleaseInfo.asnOrg ?? '—'} · RDAP 直属登记：
                        {extReport.subleaseInfo.registrantOrg ?? '—'}
                      </div>
                    ) : null}
                    {extReport.subleaseInfo.evidence ? (
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {maskIpsInText(extReport.subleaseInfo.evidence, maskIp)}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {extReport?.asnTraffic &&
                (extReport.asnTraffic.humanRatio !== null ||
                  extReport.asnTraffic.botRatio !== null) ? (
                  <div
                    className="space-y-1.5 border-b pb-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span style={{ color: 'var(--ink-muted)' }}>
                        ASN 近 {extReport.asnTraffic.windowDays} 天人类/机器请求比
                      </span>
                      <span
                        className="font-mono-qc text-right font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        人类{' '}
                        {extReport.asnTraffic.humanRatio !== null
                          ? `${(extReport.asnTraffic.humanRatio * 100).toFixed(1)}%`
                          : '—'}{' '}
                        · 机器{' '}
                        {extReport.asnTraffic.botRatio !== null
                          ? `${(extReport.asnTraffic.botRatio * 100).toFixed(1)}%`
                          : '—'}
                      </span>
                    </div>
                    {extReport.asnTraffic.humanRatio !== null &&
                    extReport.asnTraffic.botRatio !== null ? (
                      <div
                        className="flex h-1.5 w-full overflow-hidden rounded-full"
                        style={{ background: 'var(--bg-subtle)' }}
                        aria-hidden="true"
                      >
                        <div
                          style={{
                            width: `${Math.max(0, Math.min(100, extReport.asnTraffic.humanRatio * 100))}%`,
                            background: 'var(--tone-ok)',
                          }}
                        />
                        <div
                          style={{
                            width: `${Math.max(0, Math.min(100, extReport.asnTraffic.botRatio * 100))}%`,
                            background: 'var(--tone-warn)',
                          }}
                        />
                      </div>
                    ) : null}
                    <div className="font-mono-qc text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      来源：{extReport.asnTraffic.source}（ASN 级聚合统计，不单独作为黑名单依据）
                    </div>
                  </div>
                ) : null}

                {extReport?.exposedServices &&
                (extReport.exposedServices.ports.length > 0 ||
                  extReport.exposedServices.tags.length > 0) ? (
                  <div
                    className="space-y-1 border-b pb-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span style={{ color: 'var(--ink-muted)' }}>近期观测到对外服务端口</span>
                      <span
                        className="rounded-full px-2 py-[1px] text-[10.5px] font-medium"
                        style={getToneColors('neutral')}
                      >
                        中性参考（不判机房）
                      </span>
                    </div>
                    {extReport.exposedServices.ports.length > 0 ? (
                      <div className="font-mono-qc text-[11.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        开放端口：{extReport.exposedServices.ports.join(', ')}
                      </div>
                    ) : null}
                    {extReport.exposedServices.tags.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {extReport.exposedServices.tags.map((tag) => (
                          <span
                            key={`svc-tag-${tag}`}
                            className="font-mono-qc rounded px-1.5 py-[1px] text-[10px]"
                            style={getToneColors('neutral')}
                          >
                            {maskIpsInText(tag, maskIp)}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                      来源：{extReport.exposedServices.source}（家用 NAS 或端口映射同样可能开放端口，仅作客观记录，不扣分）
                    </div>
                  </div>
                ) : null}

                {report.asnScale ? (
                  <>
                    <div
                      className="flex items-baseline justify-between gap-2 border-b pb-2"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <span style={{ color: 'var(--ink-muted)' }}>宣告 IPv4 空间规模</span>
                      <span
                        className="font-mono-qc text-right font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {report.asnScale.ipv4Announced !== null
                          ? `${report.asnScale.ipv4Announced.toLocaleString('en-US')} 个 IPv4`
                          : '暂无统计'}
                      </span>
                    </div>
                    <div
                      className="flex items-baseline justify-between gap-2 border-b pb-2"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <span style={{ color: 'var(--ink-muted)' }}>RIR 登记的分配日期</span>
                      <span
                        className="font-mono-qc text-right font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {report.asnScale.allocatedDate || '未见 RIR 登记日期'}
                      </span>
                    </div>
                  </>
                ) : null}

                {report.bgpAdjacency ? (
                  <div className="space-y-2 pt-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      <span className="font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                        BGP 路由观测邻接
                      </span>
                      <span className="font-mono-qc" style={{ color: 'var(--ink-muted)' }}>
                        {report.bgpAdjacency.scope === 'origin_asn'
                          ? '统计对象：源 ASN 聚合观测路由数'
                          : '统计对象：目标前缀观测路由数'}
                      </span>
                    </div>

                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      采集点：{report.bgpAdjacency.collectors.join(', ') || 'RouteViews / RIPE RIS'} · 快照日期：
                      <span className="font-mono-qc">{report.bgpAdjacency.snapshotDate}</span>
                    </div>

                    {report.bgpAdjacency.neighbors.length > 0 ? (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          一跳相邻 AS
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {report.bgpAdjacency.neighbors.map((nb) => (
                            <span
                              key={`bgp-nb-${nb.asn}`}
                              className="font-mono-qc inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px]"
                              style={{
                                borderColor: 'var(--border-default)',
                                background: 'var(--bg-elevated)',
                                color: 'var(--ink-primary)',
                              }}
                            >
                              <span>AS{nb.asn}</span>
                              {nb.name ? (
                                <span style={{ color: 'var(--ink-secondary)' }}>{nb.name}</span>
                              ) : null}
                              <span style={{ color: 'var(--ink-muted)' }}>
                                ({nb.observedPaths} 条观测路由)
                              </span>
                              {nb.tier1 ? (
                                <span style={{ color: 'var(--tone-neutral)' }}>Tier-1</span>
                              ) : null}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {report.bgpAdjacency.secondHop.length > 0 ? (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          再上一跳观测 AS
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {report.bgpAdjacency.secondHop.map((hop, idx) => (
                            <span
                              key={`bgp-2h-${hop.asn}-${hop.via}-${idx}`}
                              className="font-mono-qc rounded-md border px-2 py-0.5 text-[10.5px]"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                background: 'var(--bg-paper)',
                                color: 'var(--ink-secondary)',
                              }}
                            >
                              AS{hop.asn}（经 AS{hop.via}）
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <p className="m-0 text-[10.5px] leading-[1.45]" style={{ color: 'var(--ink-muted)' }}>
                      注：仅统计 RouteViews / RIPE RIS 公开路由表可见的观测路径频次，不构成对任何商业接入关系或带宽占比的推断。
                    </p>
                  </div>
                ) : (
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    当前网段暂无公开 BGP 观测邻接快照。
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 匿名网络按来源核验（本站名单 / 外部来源分行，四态透明展示） */}
          {report.anonymousNetwork &&
          (filter !== 'issues' ||
            report.anonymousNetwork.overallState === 'hit' ||
            report.anonymousNetwork.overallState === 'hint_only' ||
            report.anonymousNetwork.overallState === 'partial_unavailable') ? (
            <div className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 text-[13.5px] font-semibold">匿名网络核验（按来源分行）</h3>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                    style={getToneColors(
                      report.anonymousNetwork.overallState === 'hit'
                        ? 'bad'
                        : report.anonymousNetwork.overallState === 'hint_only'
                          ? 'warn'
                          : report.anonymousNetwork.overallState === 'clean' &&
                              report.anonymousNetwork.allApplicableCheckedClean
                            ? 'ok'
                            : 'neutral',
                    )}
                  >
                    {maskIpsInText(report.anonymousNetwork.headline, maskIp)}
                  </span>
                </div>
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  按本站名单与外部来源分别列出四态（查完未命中 / 已缓存 / 按策略跳过 / 本次不可用）
                </span>
              </div>
              <div className="divide-y px-4 py-1 text-[12px]" style={{ borderColor: 'var(--border-hairline)' }}>
                {report.anonymousNetwork.rows
                  .filter(
                    (row) =>
                      filter !== 'issues' ||
                      row.state === 'hit' ||
                      row.state === 'unavailable',
                  )
                  .map((row, idx) => {
                    const badge = getAnonymousRowBadge(row);
                    return (
                      <div
                        key={`anon-row-${row.group}-${row.sourceId}-${idx}`}
                        className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                        style={
                          idx > 0
                            ? { borderTop: '1px solid var(--border-hairline)' }
                            : undefined
                        }
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="rounded px-1.5 py-[1px] text-[10px] font-semibold"
                              style={getToneColors('neutral')}
                            >
                              {row.groupLabel}
                            </span>
                            <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {row.sourceLabel}
                            </span>
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              · {maskIpsInText(row.summary, maskIp)}
                            </span>
                          </div>
                          {row.detail ? (
                            <div
                              className="mt-1 text-[11px] leading-[1.45]"
                              style={{ color: 'var(--ink-muted)' }}
                            >
                              {maskIpsInText(row.detail, maskIp)}
                            </div>
                          ) : null}
                        </div>
                        <span
                          className="shrink-0 self-start rounded-full px-2 py-[2px] text-[10.5px] font-semibold whitespace-nowrap"
                          style={getToneColors(badge.tone)}
                        >
                          {badge.label}
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : null}

          {/* 外部情报多源交叉验证面板（按需展示） */}
          {extReport?.externalConsensus &&
          (filter !== 'issues' ||
            extReport.externalConsensus.sources.some((s) => s.status === 'hit')) ? (
            <div className="panel-surface overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 text-[13.5px] font-semibold">外部情报多源交叉验证</h3>
                  {extReport.flags.isResidentialProxy ? (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={getToneColors('bad')}
                    >
                      商业住宅代理信号
                    </span>
                  ) : null}
                </div>
                <span className="font-mono-qc text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  探测 {extReport.externalConsensus.checkedSources} 源 · 成功{' '}
                  {extReport.externalConsensus.succeededSources} 源
                  {(extReport.externalConsensus.skippedSources ?? 0) > 0
                    ? ` · 跳过 ${extReport.externalConsensus.skippedSources} 源`
                    : ''}{' '}
                  · 代理 {extReport.externalConsensus.proxyVotes} / VPN{' '}
                  {extReport.externalConsensus.vpnVotes}
                  {(extReport.externalConsensus.torVotes ?? 0) > 0
                    ? ` / Tor ${extReport.externalConsensus.torVotes}`
                    : ''}{' '}
                  / 机房 {extReport.externalConsensus.hostingVotes} / 滥用{' '}
                  {extReport.externalConsensus.abuserVotes}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 p-4 text-[12px] sm:grid-cols-2 lg:grid-cols-3">
                {extReport.externalConsensus.sources
                  .filter((src) => filter !== 'issues' || src.status === 'hit')
                  .map((src) => {
                    const badge = getExternalVoteBadge(src);
                    const scopeLabel =
                      src.scope === 'ip' ? '单 IP' : src.scope === 'prefix' ? '网段前缀' : 'ASN';
                    return (
                      <div
                        key={`consensus-${src.id}-${src.scope}`}
                        className="rounded-lg border px-3 py-2"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          background: 'var(--bg-paper)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {src.label}
                          </span>
                          <span
                            className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold whitespace-nowrap"
                            style={getToneColors(badge.tone)}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="font-mono-qc mt-1 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          粒度：{scopeLabel}
                          {src.flags.length > 0
                            ? ` · 标记：${maskIpsInText(src.flags.join(', '), maskIp)}`
                            : ''}
                          {src.vpnService ? ` · 厂商：${src.vpnService}` : ''}
                          {src.proxyHintType ? ` · 代理提示：${src.proxyHintType}` : ''}
                          {src.cached && (src.cachedAt || src.observedAt)
                            ? ` · 缓存：${(src.cachedAt ?? src.observedAt).slice(0, 16).replace('T', ' ')}`
                            : ''}
                        </div>
                        {src.detail ? (
                          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                            {maskIpsInText(src.detail, maskIp)}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : null}

          {/* #registry: 服务端 RDAP 机构级脱敏直出；缺省或不可用时再由用户点开浏览器直连 RIR RDAP */}
          <div id="registry" className="panel-surface scroll-mt-20 overflow-hidden">
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
              style={{
                borderBottom: rdapExpanded ? '1px solid var(--border-default)' : 'none',
                background: 'var(--bg-elevated)',
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="m-0 text-[13.5px] font-semibold">网段登记（注册局）</h3>
                <span
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={getToneColors(isServingFromServerRdap ? 'ok' : 'neutral')}
                >
                  {isServingFromServerRdap
                    ? '服务端 RDAP 机构级脱敏直出'
                    : '点开由浏览器直连 RIR RDAP（不缓存）'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {rdapExpanded && !rdapLoading && (rdapResult || !hasServerRdapOk) ? (
                  <button
                    type="button"
                    onClick={() => void runDirectRdapLookup(true)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:border-[var(--border-strong)]"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-paper)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>重新直连查询</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={handleToggleRdap}
                  aria-expanded={rdapExpanded}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-paper)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <span>
                    {rdapExpanded
                      ? '收起注册局详情'
                      : hasServerRdapOk
                        ? '展开注册局详情'
                        : '点开直连查询注册局'}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${rdapExpanded ? 'rotate-180' : ''}`}
                  />
                </button>
              </div>
            </div>

            {rdapExpanded ? (
              <div className="space-y-2.5 p-4 text-[12px]">
                {rdapLoading ? (
                  <div className="inline-flex items-center gap-2" style={{ color: 'var(--ink-muted)' }}>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>正在从浏览器直连区域互联网注册局（ARIN / RIPE / APNIC / LACNIC / AFRINIC）RDAP…</span>
                  </div>
                ) : effectiveRdapResult ? (
                  effectiveRdapResult.status !== 'ok' ? (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <div>
                        <div className="font-semibold" style={{ color: 'var(--tone-warn)' }}>
                          注册局暂时查不到
                        </div>
                        {effectiveRdapResult.reason ? (
                          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {effectiveRdapResult.reason}
                          </div>
                        ) : null}
                      </div>
                      {effectiveRdapResult.officialUrl ? (
                        <a
                          href={effectiveRdapResult.officialUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold hover:border-[var(--border-strong)]"
                          style={{
                            borderColor: 'var(--border-default)',
                            background: 'var(--bg-paper)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          <span>前往官方页面查看</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>所属注册局</span>
                          <span className="font-mono-qc font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {effectiveRdapResult.registry === 'registro_br'
                              ? 'Registro.br (LACNIC)'
                              : effectiveRdapResult.registry.toUpperCase()}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>登记句柄 (Handle)</span>
                          <span className="font-mono-qc font-semibold break-all" style={{ color: 'var(--ink-primary)' }}>
                            {effectiveRdapResult.handle ?? '—'}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>网段名称 (Name)</span>
                          <span className="font-mono-qc text-right font-semibold break-all" style={{ color: 'var(--ink-primary)' }}>
                            {effectiveRdapResult.name ?? '—'}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>原始分配类型 (Type)</span>
                          <span className="font-mono-qc text-right font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {effectiveRdapResult.rawType ?? '—'}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>记录状态 (Status)</span>
                          <span className="font-mono-qc text-right" style={{ color: 'var(--ink-secondary)' }}>
                            {effectiveRdapResult.rdapStatus.length > 0 ? effectiveRdapResult.rdapStatus.join(', ') : '—'}
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                          <span style={{ color: 'var(--ink-muted)' }}>登记地址段范围</span>
                          <span className="font-mono-qc text-right" style={{ color: 'var(--ink-primary)' }}>
                            {effectiveRdapResult.range
                              ? `${formatDisplayIp(effectiveRdapResult.range.start, maskIp)} – ${formatDisplayIp(effectiveRdapResult.range.end, maskIp)}`
                              : '—'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                        <span style={{ color: 'var(--ink-muted)' }}>直属注册机构（仅取顶层 Org 实体）</span>
                        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {effectiveRdapResult.directRegistrant
                            ? effectiveRdapResult.directRegistrant.name
                            : '未见独立组织实体（mntner/个人占位已过滤）'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                        <span style={{ color: 'var(--ink-muted)' }}>精选机构名单与关键词标签</span>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {effectiveRdapResult.curatedMatch ? (
                            <span
                              className="rounded-full px-2 py-[2px] text-[10.5px] font-semibold"
                              style={getToneColors(
                                effectiveRdapResult.curatedMatch.list === 'cloud_hosting' ? 'bad' : 'warn',
                              )}
                            >
                              {effectiveRdapResult.curatedMatch.list === 'cloud_hosting'
                                ? '已知云/机房名单'
                                : '已知 IP 租赁名单'}
                              ：{effectiveRdapResult.curatedMatch.entry}
                            </span>
                          ) : null}
                          {effectiveRdapResult.keywordTags.hosting.map((tag) => (
                            <span
                              key={`rdap-h-${tag}`}
                              className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                              style={getToneColors('bad')}
                            >
                              机房词：{tag}
                            </span>
                          ))}
                          {effectiveRdapResult.keywordTags.access.map((tag) => (
                            <span
                              key={`rdap-a-${tag}`}
                              className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                              style={getToneColors('ok')}
                            >
                              接入词：{tag}
                            </span>
                          ))}
                          {effectiveRdapResult.keywordTags.static.map((tag) => (
                            <span
                              key={`rdap-s-${tag}`}
                              className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                              style={getToneColors('warn')}
                            >
                              静态标识：{tag}
                            </span>
                          ))}
                          {effectiveRdapResult.rwhoisHint ? (
                            <span
                              className="rounded-full px-2 py-[1px] text-[10.5px] font-semibold"
                              style={getToneColors('neutral')}
                            >
                              存在 RWhois 下级委派线索
                            </span>
                          ) : null}
                          {!effectiveRdapResult.curatedMatch &&
                          effectiveRdapResult.keywordTags.hosting.length === 0 &&
                          effectiveRdapResult.keywordTags.access.length === 0 &&
                          effectiveRdapResult.keywordTags.static.length === 0 &&
                          !effectiveRdapResult.rwhoisHint ? (
                            <span style={{ color: 'var(--ink-muted)' }}>未命中敏感机构或关键词</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {isServingFromServerRdap
                            ? '服务端已脱敏提取机构名称、分配类型与关键词标签，绝不保存个人实体、联系方式或 remarks 原文；不写入导出卡。'
                            : '仅展示脱敏结构化字段，不保留联系方式、备注原文或原始 JSON；不缓存、不写入导出卡。'}
                        </span>
                        {effectiveRdapResult.officialUrl ? (
                          <a
                            href={effectiveRdapResult.officialUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold underline underline-offset-3 hover:text-[var(--ink-primary)]"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            <span>查看注册局官方页面</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  )
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Lookup Mode: One clean line instead of 6 skipped gray cards */}
      {isLookup ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-4 py-2.5 text-[12px]"
          style={{
            borderColor: 'var(--border-dashed)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>
            {feedbackPlatform === 'general'
              ? '指定 IP 模式仅检验目标 IP 本身的信誉与归属属性，不包含本机环境与多站分流实测。'
              : '指定 IP 模式仅检验目标 IP 本身的信誉与归属属性，不包含本机环境、多站分流与 AI 平台实测。'}
          </span>
          {onBackToSelf ? (
            <button
              type="button"
              onClick={onBackToSelf}
              className="shrink-0 cursor-pointer font-semibold underline underline-offset-3"
              style={{ color: 'var(--ink-primary)' }}
            >
              回到我的 IP 检测全维环境 →
            </button>
          ) : null}
        </div>
      ) : null}

      {/* 2. Local Network & Device 4 Clean Cards (self mode only) */}
      {showLocalSection ? (
        <>
          {visibleLocalCards.length === 0 && filter === 'issues' ? (
            <div
              className="panel-surface mb-3 px-4 py-4 text-center text-[12.5px]"
              style={{ color: isScanning ? 'var(--ink-muted)' : 'var(--tone-ok)' }}
            >
              {isScanning
                ? '本机网络与设置通道仍在核验中…'
                : '本机网络与设置（WebRTC / DNS / IPv6 / 时区语言）未见明显异常项。'}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {visibleLocalCards.map((card) => {
                const chipStyle =
                  card.tone === 'ok'
                    ? { background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }
                    : card.tone === 'warn'
                      ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                      : card.tone === 'bad'
                        ? { background: 'var(--tone-bad-bg)', color: 'var(--tone-bad)' }
                        : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral)' };

                const cardBorder =
                  card.tone === 'bad'
                    ? 'color-mix(in srgb, var(--tone-bad) 40%, transparent)'
                    : card.tone === 'warn'
                      ? 'color-mix(in srgb, var(--tone-warn) 38%, transparent)'
                      : 'var(--border-default)';

                return (
                  <article
                    key={card.id}
                    className="panel-surface lift-hover flex flex-col gap-1.5 px-4 py-3.5"
                    style={{ borderColor: cardBorder }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {card.k}
                      </span>
                      {mounted ? (
                        <span
                          data-nosnippet
                          className="rounded-full px-2 py-[2px] text-[11px] font-semibold whitespace-nowrap"
                          style={chipStyle}
                        >
                          {card.statusLabel}
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          data-nosnippet
                          className="skeleton-shimmer inline-block h-[22px] w-12 rounded-full"
                        />
                      )}
                    </div>

                    {mounted ? (
                      <>
                        <div
                          data-nosnippet
                          className="font-mono-qc text-[13px] font-semibold break-all"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {card.val}
                        </div>

                        <p
                          data-nosnippet
                          className="m-0 text-[12px] leading-[1.55]"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {maskIpsInText(card.why, maskIp)}
                        </p>

                        <div
                          data-nosnippet
                          className="mt-auto border-t pt-1.5 text-[11px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          {card.src}
                        </div>
                      </>
                    ) : (
                      <>
                        <div aria-hidden="true" data-nosnippet className="py-0.5">
                          <div className="skeleton-shimmer h-4 w-44 rounded" />
                        </div>
                        <div aria-hidden="true" data-nosnippet className="space-y-1.5 py-0.5">
                          <div className="skeleton-shimmer h-3 w-full rounded" />
                          <div className="skeleton-shimmer h-3 w-3/4 rounded" />
                        </div>
                        <div
                          className="mt-auto border-t pt-1.5"
                          style={{ borderColor: 'var(--border-hairline)' }}
                        >
                          <div
                            aria-hidden="true"
                            data-nosnippet
                            className="skeleton-shimmer h-3 w-24 rounded"
                          />
                        </div>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {/* 3. Multi-Site Egress Comparison Table ("谁看到了你哪个地址" — ALL endpoints, never truncated!) */}
          {showEgressTable ? (
            <EgressComparisonPanel
              egress={scanState.egress?.data}
              reportIp={report?.ip}
              reportVersion={report?.version}
              maskIp={maskIp}
              filter={filter}
              mounted={mounted}
              webrtcLeakedIps={scanState.webrtc?.data?.leakedIps}
              dnsResolvers={scanState.dns?.data?.resolvers}
            />
          ) : null}
        </>
      ) : null}

      {/* 4. Discreet Real-World Feedback Bar (self mode only) */}
      <FeedbackBar
        ip={report?.ip ?? null}
        feedbackToken={report?.feedbackToken ?? null}
        platform={feedbackPlatform}
        disabled={isLookup}
      />
    </section>
  );
}
