'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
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
} from '@/components/ui/theme-tokens';
import { resolveDnsProviderName } from '@/lib/probes/dns';
import { getObservedIpv6Detail } from '@/lib/probes/egress';
import type {
  DnsResolverInfo,
  EgressReport,
  FeedbackPlatform,
  FullScanState,
  ScoreBreakdownItem,
} from '@/types/ipqc';

type DetailFilter = 'all' | 'issues' | 'ip' | 'env';

interface DetailsSectionProps {
  scanState: FullScanState;
  maskIp: boolean;
  feedbackPlatform?: FeedbackPlatform;
  onBackToSelf?: () => void;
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
    <div className="panel-surface mt-3.5 overflow-hidden">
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
          <table className="w-full border-collapse text-[12px]">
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
              {egressEndpoints
                .filter((ep) => {
                  if (filter !== 'issues') return true;
                  if (ep.echoesIp === false) return false;
                  const epIsV6 = ep.category === 'ipv6' || Boolean(ep.ip?.includes(':'));
                  const sameFamily = Boolean(reportIp && epIsV6 === primaryIsV6);
                  const diffFromPrimary = Boolean(
                    ep.ip && reportIp && sameFamily && ep.ip !== reportIp,
                  );
                  return diffFromPrimary && ep.category !== 'china';
                })
                .map((ep) => {
                  const isConnectivityOnly = ep.echoesIp === false;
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
                              ? ep.reachable
                                ? '可连通'
                                : '未连通'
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
                          ) : ep.note ? (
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
                })}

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
}: DetailsSectionProps) {
  const pathname = usePathname() || '/';
  const [mounted, setMounted] = useState(false);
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

  // 4 streamlined, calm, non-overlapping local network & device cards (self mode only)
  const localCards = useMemo(() => {
    if (isLookup) return [];

    const envItems = scanState.environment?.data?.items ?? [];
    const byId = new Map(envItems.map((it) => [it.id, it]));

    // 1. WebRTC channel
    const webrtc = scanState.webrtc;
    const webrtcCard = {
      id: 'webrtc',
      k: 'WebRTC 通道',
      ready: Boolean(webrtc),
      tone: webrtc ? getProbeTone(webrtc.status) : ('neutral' as const),
      statusLabel: !webrtc
        ? '检测中'
        : webrtc.status === 'ok'
          ? '一致'
          : webrtc.status === 'unknown'
            ? '无法判定'
            : webrtc.status === 'critical' || webrtc.status === 'risk'
              ? '见额外 IP'
              : '留意',
      val: webrtc?.data
        ? webrtc.data.leakedIps.length > 0
          ? webrtc.data.leakedIps.map((ip) => formatDisplayIp(ip, maskIp)).join(' · ')
          : webrtc.data.hasMdnsOnly
            ? '仅本地 mDNS 候选'
            : '未暴露额外公网 IP'
        : '正在探测 STUN 候选地址…',
      why:
        webrtc?.evidence ||
        '对比海外与国内 STUN 返回的公网候选地址；仅国内 STUN 返回国内 IP 通常与分流直连有关。',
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

    return [webrtcCard, dnsCard, ipv6Card, settingsCard];
  }, [
    isLookup,
    scanState.environment,
    scanState.webrtc,
    scanState.dns,
    scanState.egress,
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

                {/* PTR Reverse DNS & FCrDNS Verification */}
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

                {/* Same /24 Neighbor summary (single authoritative location when 0 hits) */}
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
                    href={`/corrections?ip=${encodeURIComponent(report.ip)}`}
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
            指定 IP 模式仅检验目标 IP 本身的信誉与归属属性，不包含本机环境、多站分流与 AI 平台实测。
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
