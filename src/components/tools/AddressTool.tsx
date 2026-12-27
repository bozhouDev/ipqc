'use client';

import { useFeatureView } from '@/lib/analytics/feature-visibility';
import { inviteObservation } from '@/lib/analytics/invite-observation';
import { GeoReferences } from '@/components/ui/GeoReferences';
import { CheckInvite } from '@/components/ui/CheckInvite';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeftRight, ChevronDown, RefreshCw, Search } from 'lucide-react';
import {
  addressReport,
  checkResidential,
  classifyListedDnsblZone,
  countryResult,
  publicAddress,
  resolveExemptNoticeKind,
  summarizeLists,
} from '@/lib/tools/address';
import {
  observeSelfScanExitForRound,
  resolveAnalyticsPage,
  trackEvent,
} from '@/lib/analytics/client';
import { tools, type ToolId } from '@/lib/tools/catalog';
import { queryBrowserRdap } from '@/lib/probes/rdap';
import { countryCodeToEnName, formatPurityGradeEn } from '@/lib/en/formatters';
import { buildEnPurityView, formatDnsblMeaningEn } from '@/lib/en/purity-en-view';
import { SCORING_TIERS } from '@/lib/scoring/rules-metadata';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import { IpsteadyPromo } from '@/components/ui/IpsteadyPromo';
import { isAddressToolEligibleForPromo } from '@/lib/experiments/promo-gate';
import { toolIdToPromoPage } from '@/lib/promo/ipsteady-scenarios';
import type { FullScanState, IpReport, RegistryLookupResult } from '@/types/ipqc';
import { Fact, PrivateSummary, Retry, type Tone } from './Controls';
import s from './tools.module.css';
import a from './address-tools.module.css';

const HAN_OR_CJK_PUNCT_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

export function sanitizeEnText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || HAN_OR_CJK_PUNCT_RE.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeEnOrg(org: string | null | undefined): string | null {
  return sanitizeEnText(org);
}

export function sanitizeEnPlace(value: string | null | undefined): string | null {
  return sanitizeEnText(value);
}

export function sanitizeReportForEn(report: IpReport): IpReport {
  return {
    ...report,
    asn: {
      ...report.asn,
      org: sanitizeEnOrg(report.asn.org),
      ...(report.asn.handle !== undefined ? { handle: sanitizeEnText(report.asn.handle) } : {}),
      ...(report.asn.domain !== undefined ? { domain: sanitizeEnText(report.asn.domain) } : {}),
    },
    flags: {
      ...report.flags,
      vpnProvider: sanitizeEnText(report.flags.vpnProvider),
      cloudProvider: sanitizeEnText(report.flags.cloudProvider),
      ...(report.flags.curatedLeasingEntityName !== undefined
        ? { curatedLeasingEntityName: sanitizeEnText(report.flags.curatedLeasingEntityName) }
        : {}),
      ...(report.flags.blacklistSummary !== undefined
        ? { blacklistSummary: sanitizeEnText(report.flags.blacklistSummary) ?? undefined }
        : {}),
      ...(report.flags.vpnProviderSource !== undefined
        ? { vpnProviderSource: sanitizeEnText(report.flags.vpnProviderSource) }
        : {}),
      ...(report.flags.proxyHint
        ? {
            proxyHint: {
              ...report.flags.proxyHint,
              source: sanitizeEnText(report.flags.proxyHint.source) ?? 'External source',
              type: sanitizeEnText(report.flags.proxyHint.type) ?? 'Proxy',
            },
          }
        : {}),
    },
    geo: {
      ...report.geo,
      primary: {
        ...report.geo.primary,
        source: sanitizeEnText(report.geo.primary.source) ?? 'GeoIP',
        countryName: countryCodeToEnName(report.geo.primary.countryCode),
        region: sanitizeEnPlace(report.geo.primary.region),
        city: sanitizeEnPlace(report.geo.primary.city),
        ...(report.geo.primary.isp !== undefined
          ? { isp: sanitizeEnText(report.geo.primary.isp) }
          : {}),
      },
      sources: report.geo.sources.map((src) => ({
        ...src,
        source: sanitizeEnText(src.source) ?? 'GeoIP',
        countryName: countryCodeToEnName(src.countryCode),
        region: sanitizeEnPlace(src.region),
        city: sanitizeEnPlace(src.city),
        ...(src.isp !== undefined ? { isp: sanitizeEnText(src.isp) } : {}),
      })),
      ...(report.geo.discrepancyNote !== undefined
        ? { discrepancyNote: sanitizeEnText(report.geo.discrepancyNote) }
        : {}),
    },
    nativeCheck: {
      ...report.nativeCheck,
      note: sanitizeEnText(report.nativeCheck.note) ?? '',
      source: sanitizeEnText(report.nativeCheck.source) ?? 'RIR',
    },
    neighbor: {
      ...report.neighbor,
      summary: sanitizeEnText(report.neighbor.summary) ?? '',
      source: sanitizeEnText(report.neighbor.source) ?? 'Offline datasets',
    },
    ...(report.subleaseInfo
      ? {
          subleaseInfo: {
            ...report.subleaseInfo,
            label: sanitizeEnText(report.subleaseInfo.label) ?? '',
            asnOrg: sanitizeEnOrg(report.subleaseInfo.asnOrg),
            registrantOrg: sanitizeEnOrg(report.subleaseInfo.registrantOrg),
            evidence: sanitizeEnText(report.subleaseInfo.evidence) ?? '',
          },
        }
      : {}),
    ...(report.ptr
      ? {
          ptr: {
            ...report.ptr,
            hostname: sanitizeEnText(report.ptr.hostname),
            template: sanitizeEnText(report.ptr.template),
            ...(report.ptr.source !== undefined
              ? { source: sanitizeEnText(report.ptr.source) ?? undefined }
              : {}),
          },
        }
      : {}),
    ...(report.externalConsensus
      ? {
          externalConsensus: {
            ...report.externalConsensus,
            sources: report.externalConsensus.sources.map((src) => ({
              ...src,
              label: sanitizeEnText(src.label) ?? src.id,
              vpnService: sanitizeEnText(src.vpnService),
              detail: sanitizeEnText(src.detail),
              proxyHintType: sanitizeEnText(src.proxyHintType),
              rawType: sanitizeEnText(src.rawType),
            })),
          },
        }
      : {}),
    ...(report.anonymousNetwork
      ? {
          anonymousNetwork: {
            ...report.anonymousNetwork,
            headline: sanitizeEnText(report.anonymousNetwork.headline) ?? '',
            rows: report.anonymousNetwork.rows.map((row) => ({
              ...row,
              sourceLabel: sanitizeEnText(row.sourceLabel) ?? row.sourceId,
              detail: sanitizeEnText(row.detail),
              summary: sanitizeEnText(row.summary) ?? '',
            })),
          },
        }
      : {}),
    ...(report.dnsblResults
      ? {
          dnsblResults: report.dnsblResults.map((z) => ({
            ...z,
            name: sanitizeEnText(z.name) ?? z.zoneId,
            ...(z.meaning !== undefined
              ? { meaning: sanitizeEnText(z.meaning) ?? undefined }
              : {}),
          })),
        }
      : {}),
  };
}

export function resolveRelatedAddressLink({
  slug,
  target,
  reportIp,
  hidden,
  effectiveMaskIp,
  hasInPageHandoff,
}: {
  slug: string;
  target: string | null;
  reportIp: string | null | undefined;
  hidden: boolean;
  effectiveMaskIp: boolean;
  hasInPageHandoff: boolean;
}): { href: string; handoffIp: string | null; carriesIp: boolean } {
  const baseHref = '/' + slug;
  if (!target || !reportIp) {
    return { href: baseHref, handoffIp: null, carriesIp: false };
  }
  if (hidden || effectiveMaskIp) {
    return {
      href: baseHref,
      handoffIp: hasInPageHandoff ? reportIp : null,
      carriesIp: hasInPageHandoff,
    };
  }
  return {
    href: `${baseHref}?ip=${encodeURIComponent(reportIp)}`,
    handoffIp: null,
    carriesIp: true,
  };
}

export function RelatedAddressNav({
  id,
  target,
  reportIp,
  hidden,
  effectiveMaskIp,
  onHandoff,
}: {
  id: ToolId;
  target: string | null;
  reportIp: string | null | undefined;
  hidden: boolean;
  effectiveMaskIp: boolean;
  onHandoff?: (ip: string, targetPath: string) => void;
}) {
  const hasInPageHandoff = Boolean(onHandoff);
  const carriesTarget = Boolean(target && reportIp && (!(hidden || effectiveMaskIp) || hasInPageHandoff));
  const relatedSlugs = tools[id].related.filter((slug) => tools[slug].group === 'address');

  return (
    <nav className={`${s.toolbar} ${a.addrRelatedNav}`} aria-label="相关地址查询">
      <span>{carriesTarget ? '用此地址继续查' : '其他地址工具'}</span>
      <div className={a.addrRelatedLinks}>
        {relatedSlugs.map((slug) => {
          const resolved = resolveRelatedAddressLink({
            slug,
            target,
            reportIp,
            hidden,
            effectiveMaskIp,
            hasInPageHandoff,
          });
          return (
            <Link
              key={slug}
              className={s.link}
              prefetch={false}
              href={resolved.href}
              onClick={() => {
                trackEvent('tool_action', {
                  tool: slug,
                  action: 'related',
                  from: resolveAnalyticsPage('/' + id),
                });
                if (resolved.handoffIp) {
                  onHandoff?.(resolved.handoffIp, '/' + slug);
                }
              }}
            >
              {id === 'residential-ip-check' && slug === 'native-ip-check'
                ? '登记地和定位一致吗？'
                : tools[slug].name}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

const FRAUD_SCORE_SAMPLES: ReadonlyArray<{ ip: string | null; label: string }> = [
  { ip: null, label: 'My IP' },
  { ip: '1.1.1.1', label: '1.1.1.1 · Anycast' },
  { ip: '52.95.110.1', label: '52.95.110.1 · AWS' },
  { ip: '146.70.116.1', label: '146.70.116.1 · VPN' },
];

export function AddressTool({ id, initial }: { id: ToolId; initial: string | null }) {
  const en = id.startsWith('en/');
  const ui = useOptionalUi();
  const effectiveMaskIp = ui ? (ui.maskIpReady ? ui.maskIp : true) : false;
  const expectedPath = '/' + id;
  const pendingLookupIp = ui?.pendingLookupIp ?? null;
  const pendingLookupTarget = ui?.pendingLookupTarget ?? null;
  const clearPendingLookup = ui?.clearPendingLookup;
  const handedOffIp =
    !initial && pendingLookupIp && pendingLookupTarget === expectedPath
      ? publicAddress(pendingLookupIp)
      : null;
  const [input, setInput] = useState('');
  const [target, setTarget] = useState(initial ?? handedOffIp);
  const [round, setRound] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const [resultEntry, setResultEntry] = useState<{
    data: Awaited<ReturnType<typeof addressReport>>;
    forTarget: string | null;
    forRound: number;
    exitObservedKey: string | null;
  }>();
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState(true);
  const [mounted, setMounted] = useState(false);
  const [rdapOverlay, setRdapOverlay] = useState<{
    ip: string;
    registry?: RegistryLookupResult;
    checking: boolean;
  } | null>(null);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!pendingLookupIp || pendingLookupTarget !== expectedPath) return;
    const nextIp = publicAddress(pendingLookupIp);
    clearPendingLookup?.();
    if (!initial && nextIp) {
      setInvalid(false);
      setError('');
      setResultEntry(undefined);
      setHidden(true);
      setTarget(nextIp);
    }
  }, [pendingLookupIp, pendingLookupTarget, clearPendingLookup, expectedPath, initial]);
  const result =
    resultEntry && resultEntry.forTarget === target && resultEntry.forRound === round
      ? resultEntry.data
      : undefined;
  const busy = !error && !result;

  useEffect(() => {
    const controller = new AbortController();
    const mode = target ? 'lookup' : 'self';
    const currentTarget = target;
    const currentRound = round;
    void addressReport(target, round > 0, controller.signal, en)
      .then((data) => {
        if (controller.signal.aborted) return;
        const roundKey = `${currentRound}|${data.report.queriedAt}`;
        let exitObservedKey: string | null = null;
        // R4 P1-4：在派发 tool_result 前同步完成本机自检出口变化观测（仅中文 4 个地址工具页 self 完检，lookup 不参与）
        if (
          !en &&
          toolIdToPromoPage(id) &&
          currentTarget === null &&
          !data.report.isPrivate &&
          !data.report.dataFreshness.degraded
        ) {
          observeSelfScanExitForRound(roundKey, data.report.ip);
          exitObservedKey = roundKey;
        }
        setResultEntry({
          data,
          forTarget: currentTarget,
          forRound: currentRound,
          exitObservedKey,
        });
        trackEvent('tool_result', {
          tool: id,
          mode,
          state: data.report.dataFreshness.degraded ? 'partial' : 'ready',
        });
        if (id === 'residential-ip-check' && mode === 'self' &&
            !data.report.isPrivate && !data.report.dataFreshness.degraded) {
          inviteObservation.complete('residential', window.location);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error && err.name === 'Error' && err.message
            ? err.message
            : en
              ? 'The lookup did not finish. Check your connection and retry.'
              : '这次查询未完成，请检查连接后重试。',
        );
        trackEvent('tool_result', { tool: id, mode, state: 'error' });
      });
    return () => controller.abort();
  }, [id, target, round, en]);

  function inspect(raw: string | null, refresh = false) {
    const ip = raw === null ? null : publicAddress(raw);
    if (raw !== null && !ip) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setError('');
    setResultEntry(undefined);
    setTarget(ip);
    setInput('');
    setHidden(true);
    setRound((n) => (refresh || ip === target ? n + 1 : 0));
    // Keep manually entered addresses out of the page URL and external referrers.
    if (window.location.search.includes('ip=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('ip');
      window.history.replaceState(window.history.state, '', url);
    }
    trackEvent('tool_action', { tool: id, action: refresh ? 'retest' : ip ? 'lookup' : 'self' });
  }

  const report = result?.report;
  const promoPage = en ? null : toolIdToPromoPage(id);
  const matchedRdapOverlay = report && rdapOverlay?.ip === report.ip ? rdapOverlay : null;
  const residentialResultForPromo =
    promoPage === 'residential_ip_check' && report
      ? checkResidential(report, matchedRdapOverlay?.registry)
      : null;
  const checkingRdap = Boolean(matchedRdapOverlay?.checking);
  const addressToolBaseEligible = Boolean(
    promoPage &&
      isAddressToolEligibleForPromo({
        mounted,
        toolId: id,
        target,
        round,
        resultForTarget: resultEntry?.forTarget,
        resultForRound: resultEntry?.forRound,
        busy,
        error,
        report,
        checkingRdap,
      }),
  );
  const addressScanRoundKey = report ? `${round}|${report.queriedAt}` : '';
  const addressPromoReady =
    addressToolBaseEligible &&
    (target !== null ||
      (Boolean(addressScanRoundKey) && resultEntry?.exitObservedKey === addressScanRoundKey));
  const isReputationView =
    !id.endsWith('residential-ip-check') &&
    id !== 'en/ip-fraud-score' &&
    id !== 'native-ip-check';
  return (
    <div className={s.panel} data-nosnippet data-replay-block="">
      <form
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          inspect(input);
        }}
      >
        <input
          aria-label={en ? 'Public IP address' : '要核验的公网 IP'}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setInvalid(false);
          }}
          autoComplete="off"
          spellCheck={false}
          placeholder={en ? 'Enter a public IPv4 or IPv6' : '输入其他公网 IPv4 或 IPv6'}
          aria-invalid={invalid}
          maxLength={96}
        />
        <button type="submit" className={s.primary} disabled={busy && (!input || input === target)}>
          <Search size={16} />
          {en ? 'Check' : '查询'}
        </button>
      </form>
      {invalid && (
        <p className={s.caution} role="alert">
          {en
            ? 'Enter a public IP only. URLs, credentials and private addresses are not accepted.'
            : '请仅输入公网 IP。不要粘贴账号、密码、节点链接或内网地址。'}
        </p>
      )}
      {id === 'en/ip-fraud-score' && (
        <div className={s.sampleChips} role="group" aria-label="Sample IP presets">
          <span className={s.sampleLabel}>Try:</span>
          {FRAUD_SCORE_SAMPLES.map((sample) => {
            const active = target === sample.ip;
            return (
              <button
                key={sample.label}
                type="button"
                className={s.sampleChip}
                aria-pressed={active}
                disabled={busy && active}
                onClick={() => inspect(sample.ip)}
              >
                {sample.label}
              </button>
            );
          })}
        </div>
      )}
      <div className={`${s.toolbar} ${a.addrToolbar}`}>
        <span className={a.addrToolbarIp}>
          {target
            ? en
              ? 'IP lookup'
              : '指定查询'
            : result?.origin === 'echo'
              ? en
                ? 'External echo'
                : '公网回显'
              : en
                ? 'This connection'
                : '当前出口'}
          {report && (
            <>
              <strong>{formatDisplayIp(report.ip, hidden)}</strong>
              <button type="button" className={s.link} onClick={() => setHidden(!hidden)}>
                {en ? (hidden ? 'Show' : 'Hide') : hidden ? '显示' : '打码'}
              </button>
            </>
          )}
        </span>
        <span className={a.addrToolbarActions}>
          {target && (
            <button type="button" className={s.link} onClick={() => inspect(null)}>
              {en ? 'Check my IP' : '检测本机'}
            </button>
          )}
          <Retry busy={busy} en={en} onClick={() => inspect(target, true)} />
        </span>
      </div>
      {mounted && busy && (
        <p className={s.pending} role="status">
          {en ? 'Checking network ownership and reputation…' : '正在核对网络归属与信誉记录…'}
        </p>
      )}
      {error && (
        <p className={s.caution} role="alert">
          {error}
        </p>
      )}
      {report && (
        <>
          {report.flags.infrastructureKind && (
            <p className={s.advice}>
              {en
                ? 'Public Anycast or CDN infrastructure. Database locations do not identify a single user.'
                : '公共 Anycast 或 CDN 基础设施。定位库记录不代表单一用户的实际所在地。'}
            </p>
          )}
          {report.dataFreshness.degraded && !isReputationView && (
            <p className={s.caution}>
              {en
                ? 'Some online sources are unavailable.'
                : '部分在线数据不可用。缺失项无法作为通过依据。'}
            </p>
          )}
          {id.endsWith('residential-ip-check') ? (
            <Residential
              roundKey={addressScanRoundKey}
              localResult={!target && !busy && !error}
              key={report.ip}
              report={report}
              en={en}
              onRdapStateChange={(registry, checking) =>
                setRdapOverlay({ ip: report.ip, registry, checking })
              }
            />
          ) : id === 'en/ip-fraud-score' ? (
            <FraudScoreView report={report} maskIp={hidden} />
          ) : id === 'native-ip-check' ? (
            <Native report={report} />
          ) : (
            <Reputation report={report} vps={id === 'vps-ip-check'} en={en} />
          )}
          <div className={s.time}>
            {en ? 'Report time ' : '报告时间　'}
            {new Date(report.queriedAt).toLocaleString(en ? 'en-US' : 'zh-CN')} ·{' '}
            {report.cacheStatus === 'hit'
              ? en
                ? 'cached'
                : '含缓存'
              : en
                ? 'IP lookup'
                : 'IP 查询'}
          </div>
          {promoPage && (
            <IpsteadyPromo
              page={promoPage}
              ready={addressPromoReady}
              scanRoundKey={addressScanRoundKey}
              mode={target ? 'lookup' : 'self'}
              score={report.score.value}
              report={report}
              residentialResult={residentialResultForPromo}
              placement="after_result"
            />
          )}
        </>
      )}
      {!en && (
        <RelatedAddressNav
          id={id}
          target={target}
          reportIp={report?.ip}
          hidden={hidden}
          effectiveMaskIp={effectiveMaskIp}
          onHandoff={ui ? (ip, targetPath) => ui.requestInPageLookup(ip, targetPath) : undefined}
        />
      )}
    </div>
  );
}

type VerdictTone = 'good' | 'warn' | 'bad' | 'muted';

function VerdictCard({
  tone,
  badge,
  meta,
  title,
  summary,
  footer,
}: {
  tone: VerdictTone;
  badge: string;
  meta?: ReactNode;
  title: string;
  summary: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={a.verdictCard} data-tone={tone} role="status">
      <div className={a.verdictHead}>
        <span className={a.verdictBadge} data-tone={tone}>
          <span className={a.statusDot} aria-hidden />
          {badge}
        </span>
        {meta && <div className={a.verdictMeta}>{meta}</div>}
      </div>
      <h2 className={a.verdictTitle}>{title}</h2>
      <p className={a.verdictSummary}>{summary}</p>
      {footer && <div className={a.verdictFooter}>{footer}</div>}
    </div>
  );
}

function ActionBox({
  tone = 'muted',
  label,
  guidance,
  action,
}: {
  tone?: VerdictTone;
  label: string;
  guidance: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={a.actionBox} data-tone={tone}>
      <div className={a.actionHead}>
        <span className={a.actionLabel}>{label}</span>
      </div>
      <p className={a.actionGuidance}>{guidance}</p>
      {action && <div className={a.actionRow}>{action}</div>}
    </div>
  );
}

function CleanFold({
  title,
  tone,
  defaultOpen = false,
  children,
}: {
  title: string;
  tone?: VerdictTone;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details className={a.cleanFold} data-tone={tone} open={defaultOpen || undefined}>
      <summary className={a.cleanFoldSummary}>
        <span className={a.cleanFoldTitle}>{title}</span>
        <span className={a.cleanFoldRight}>
          <ChevronDown size={15} className={a.cleanFoldChevron} aria-hidden />
        </span>
      </summary>
      <div className={a.cleanFoldBody}>{children}</div>
    </details>
  );
}

let zhRegionNames: Intl.DisplayNames | null | undefined;
function formatCountryZh(code: string | null | undefined, fallbackName?: string | null): string {
  if (!code || !code.trim()) return fallbackName?.trim() || '未知';
  const upper = code.trim().toUpperCase();
  if (upper === 'XX' || upper === 'ZZ' || upper === 'T1') return fallbackName?.trim() || '未知';
  if (fallbackName && fallbackName.trim() && fallbackName.trim().toUpperCase() !== upper) {
    return `${upper} · ${fallbackName.trim()}`;
  }
  if (zhRegionNames === undefined) {
    try {
      zhRegionNames =
        typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
          ? new Intl.DisplayNames(['zh-CN'], { type: 'region' })
          : null;
    } catch {
      zhRegionNames = null;
    }
  }
  if (/^[A-Z]{2}$/.test(upper) && zhRegionNames) {
    try {
      const resolved = zhRegionNames.of(upper);
      if (resolved && resolved.toUpperCase() !== upper) {
        return `${upper} · ${resolved}`;
      }
    } catch {
      // ignore unsupported code
    }
  }
  return upper;
}

// 脱敏验收单与页面共用固定短句，不把登记原文、主机名或地址写进复制内容。
const residentialReasons: Record<string, { zh: string; en: string; detail?: string; detailEn?: string }> = {
  residential_network: {
    zh: '住宅宽带网络',
    en: 'Residential broadband ISP',
    detail: '归属常见家庭宽带运营商网络。',
    detailEn: 'Assigned to a residential broadband ISP network.',
  },
  isp_access_candidate: {
    zh: '运营商接入网',
    en: 'ISP access network',
    detail: '属于运营商接入网络，需结合网段归属与登记内容核实。',
    detailEn: 'Carrier access network; check prefix allocation and registry records together.',
  },
  datacenter_network: {
    zh: '机房/数据中心网络',
    en: 'Datacenter / hosting network',
    detail: '归属数据中心、云厂商或托管机房，不是家庭宽带。',
    detailEn: 'Belongs to a datacenter, cloud, or hosting provider rather than home broadband.',
  },
  subleased_hosting_network: {
    zh: '运营商子段外租机房',
    en: 'Subleased hosting range',
    detail: '运营商子段登记给云厂商或托管机构，不属于个人家庭宽带。',
    detailEn: 'ISP sub-allocation registered to a hosting or cloud provider.',
  },
  mobile_network: {
    zh: '移动蜂窝网络',
    en: 'Mobile carrier network',
    detail: '移动蜂窝共享出口，不属于固定家庭宽带。',
    detailEn: 'Mobile cellular CGNAT network rather than fixed home broadband.',
  },
  business_network: {
    zh: '商业/企业专线',
    en: 'Business / enterprise network',
    detail: '归属企业或商业网络，不属于个人家庭宽带。',
    detailEn: 'Commercial or enterprise network rather than home broadband.',
  },
  education_network: {
    zh: '教育/科研网络',
    en: 'Education network',
    detail: '归属高校或科研机构网络，不属于家庭宽带。',
    detailEn: 'Academic or research network rather than home broadband.',
  },
  government_network: {
    zh: '政府机构网络',
    en: 'Government network',
    detail: '归属政府机构网络，不属于家庭宽带。',
    detailEn: 'Government network rather than home broadband.',
  },
  vpn_exit: {
    zh: '商业 VPN 出口',
    en: 'Commercial VPN exit',
    detail: '命中商业 VPN 共享出口，不属于真实家庭宽带。',
    detailEn: 'Matched as a shared commercial VPN exit.',
  },
  proxy_exit: {
    zh: '代理出口网段',
    en: 'Proxy exit range',
    detail: '命中开放代理或代理池信号，不属于真实家庭宽带。',
    detailEn: 'Matched open proxy or proxy-pool signals.',
  },
  tor_exit: {
    zh: 'Tor 匿名出口',
    en: 'Tor exit node',
    detail: '命中公开 Tor 匿名出口节点。',
    detailEn: 'Confirmed public Tor exit node.',
  },
  warp_exit: {
    zh: 'Cloudflare WARP 出口',
    en: 'Cloudflare WARP tunnel',
    detail: '命中共享隧道出口，不属于家庭宽带。',
    detailEn: 'Shared Cloudflare WARP tunnel egress.',
  },
  apple_private_relay: {
    zh: '隐私中继出口',
    en: 'Privacy relay exit',
    detail: '属于 Apple 私密转发中继出口，并非家庭宽带。',
    detailEn: 'Apple iCloud Private Relay egress rather than home broadband.',
  },
  private_or_bogon: {
    zh: '内网/保留地址',
    en: 'Private / reserved range',
    detail: '属于内网或保留地址段，不是公网住宅宽带。',
    detailEn: 'Private or reserved IP range.',
  },
  registrant_matches_asn_exact: {
    zh: '登记方与运营方一致',
    en: 'Registrant matches operator',
    detail: '网段直接登记机构与 ASN 网络运营方名称一致。',
    detailEn: 'Prefix registrant matches the ASN network operator.',
  },
  registrant_matches_asn_alias: {
    zh: '登记方与运营方同属一家',
    en: 'Same ISP group',
    detail: '经别名表核对，登记方与 ASN 运营方同属一家宽带运营商。',
    detailEn: 'Prefix registrant and ASN operator belong to the same ISP group.',
  },
  curated_cloud_hosting_registrant: {
    zh: '登记方为云厂商/机房',
    en: 'Cloud / hosting registrant',
    detail: '网段直接登记机构命中云厂商或机房托管名单。',
    detailEn: 'Direct prefix registrant matches a known cloud or hosting provider.',
  },
  registry_access_keywords: {
    zh: '含宽带接入标记',
    en: 'Broadband access markers',
    detail: '注册局网段名或备注包含宽带接入用途词，且无机房标记。',
    detailEn: 'Registry record contains broadband access keywords without hosting markers.',
  },
  registry_hosting_keywords: {
    zh: '登记含机房用途词',
    en: 'Hosting keywords in record',
    detail: '注册局网段名或备注中出现了机房、服务器或托管关键词。',
    detailEn: 'Registry network name or remarks contain datacenter or hosting keywords.',
  },
  ptr_ownership_verified: {
    zh: '已验证家宽反向域名',
    en: 'Verified residential PTR',
    detail: '反向域名通过正向回验，且归属已核实的宽带运营商域名。',
    detailEn: 'Reverse hostname passed forward check and matches a verified residential ISP domain.',
  },
  ptr_hosting_suffix: {
    zh: '指向机房域名后缀',
    en: 'Hosting domain PTR suffix',
    detail: '反向域名通过正向回验，后缀属于云厂商或机房托管域名。',
    detailEn: 'Forward-confirmed reverse hostname uses a known hosting or cloud suffix.',
  },
  unknown_network: { zh: '网络资料不足', en: 'Network role unavailable' },
  registry_not_queried: {
    zh: '待补查注册局',
    en: 'Registry lookup pending',
    detail: '尚未拉取注册局（RDAP）分配记录，可点击上方按钮直连补查。',
    detailEn: 'RDAP allocation record not queried yet; use the registry check button above.',
  },
  registry_unsupported: { zh: '暂不支持查询', en: 'Registry lookup unsupported' },
  registry_unavailable: { zh: '暂未取得登记记录', en: 'Registry unavailable' },
  curated_ip_leasing_registrant: { zh: '登记方为地址租赁商', en: 'IP leasing registrant' },
  missing_direct_registrant: { zh: '未列出直接登记方', en: 'Registrant not listed' },
  missing_asn_org: { zh: '缺少网络运营方名称', en: 'Network operator not listed' },
  registrant_mismatch_not_curated: { zh: '登记方与运营方名称不同', en: 'Registrant and operator names differ' },
  registry_static_broadband: { zh: '有固定宽带标记', en: 'Static broadband markers' },
  registry_static_only: { zh: '仅有静态地址标记', en: 'Static address marker only' },
  ptr_not_queried: { zh: '尚未查询 PTR', en: 'PTR lookup pending' },
  ptr_forward_unconfirmed: { zh: '域名未通过正向回验', en: 'Forward lookup unconfirmed' },
  ptr_ambiguous_static_keywords: { zh: '主机名用途不明确', en: 'Ambiguous hostname' },
  ptr_ownership_unverified: { zh: '未匹配到家宽域名', en: 'No verified residential domain match' },
  backbone_transit: {
    zh: '运营商骨干网',
    en: 'Carrier backbone',
    detail: '骨干网为家庭宽带和企业网络传输数据。仅凭骨干网归属，无法判断这个地址是否分配给家庭宽带用户。',
    detailEn: 'A backbone can carry residential traffic. Its network role does not establish home access for this address.',
  },
  rwhois_subdelegation_hint: {
    zh: '已查到上级网段',
    en: 'Parent network identified',
    detail: '注册局提供了下级查询入口。还需要更具体的分配记录，才能确认这个地址由谁使用。',
    detailEn: 'The registry refers to downstream records. The end user is unconfirmed.',
  },
  registry_no_keyword_match: {
    zh: '接入用途未明确',
    en: 'Access type unspecified',
    detail: '网段名称和备注中未识别到家宽或机房用途标记。',
    detailEn: 'No home access or hosting markers were found in the network name or remarks.',
  },
  ptr_missing: {
    zh: '未查到 PTR 记录',
    en: 'No PTR record found',
    detail: '没有可供核对的反向域名。缺少这项记录本身不影响 IP 纯净度。',
    detailEn: 'No reverse hostname was available. A missing PTR record alone does not lower the reputation score.',
  },
  ptr_error: {
    zh: '反向查询失败',
    en: 'Reverse lookup failed',
    detail: '查询失败或超时，可稍后重试。',
    detailEn: 'The lookup failed or timed out. Retry later.',
  },
};

export function Residential({
  report,
  roundKey = report.queriedAt,
  localResult = false,
  en,
  onRdapStateChange,
}: {
  report: IpReport;
  en: boolean;
  localResult?: boolean;
  roundKey?: string;
  onRdapStateChange?: (registry: RegistryLookupResult | undefined, checking: boolean) => void;
}) {
  const [registry, setRegistry] = useState<RegistryLookupResult>();
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function verify() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    onRdapStateChange?.(registry, true);
    let nextRegistry = registry;
    try {
      const data = await queryBrowserRdap(report.ip, {
        signal: controller.signal,
        fetchImpl: (input, init) =>
          fetch(input, {
            ...init,
            redirect: 'error',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          }),
      });
      if (!controller.signal.aborted) {
        nextRegistry = data;
        setRegistry(data);
      }
    } finally {
      if (!controller.signal.aborted) {
        setChecking(false);
        onRdapStateChange?.(nextRegistry, false);
      }
    }
  }
  const evidenceRef = useFeatureView(
    localResult && !checking && !report.isPrivate && !report.dataFreshness.degraded ? roundKey : null,
    'residential_evidence_view', { mode: 'self' },
  );
  const result = checkResidential(report, registry);
  const gates = Object.values(result.gates);
  const conflict = result.failedGates.length > 0;
  const unknown = !conflict && result.unknownGates.length > 0;
  const backboneOnly =
    result.gates.networkAttribution.reasonCode === 'backbone_transit' && result.failedGates.length === 1;
  const allPass = !conflict && !unknown;
  const needsRdap = (registry ?? report.registry)?.status !== 'ok';
  const { score } = report;
  const gradeLabel = en ? formatPurityGradeEn(score.grade).label : score.label;
  const reputation = [
    en ? 'IP reputation' : 'IP 纯净度',
    score.value === null ? gradeLabel : `${score.value} / 100 · ${gradeLabel}`,
  ].join(' ');
  const title = backboneOnly
    ? en ? 'Carrier backbone · Residential access unverified' : '运营商骨干网 · 住宅接入待核实'
    : conflict
      ? en ? 'Evidence conflicts with a residential claim' : '现有证据不支持家宽承诺'
      : unknown
        ? en ? 'Residential status is unconfirmed' : '还不能确认是住宅宽带'
        : en ? 'All four checks support residential access' : '四项证据均支持住宅接入';
  const scopeNote = backboneOnly
    ? en
      ? 'IP reputation is evaluated separately from broadband access type; carrier backbone ownership alone does not establish home broadband.'
      : '纯净度反映 IP 信誉，与住宅接入属性分开核验；仅凭骨干网归属无法证实该地址是否分配给家庭宽带用户。'
    : en
      ? 'Public IP records reflect network classification only and cannot prove exclusive use or physical installation address.'
      : '公开 IP 记录仅反映网络归属特征，单凭这个 IP 无法证明独享或具体装机地点。';
  const names = en
    ? ['Network role', 'Allocation', 'Registry record', 'Reverse DNS']
    : ['网络角色', '网段归属', '登记内容', '反向解析'];
  const statusLabels = en
    ? { pass: 'Supports', fail: 'Conflicts', unknown: 'Unconfirmed' }
    : { pass: '支持', fail: '冲突', unknown: '未确认' };
  const enDetails = [
    report.ipType.replaceAll('_', ' '),
    'Registrant compared with the network operator',
    'Network purpose and registration clues',
    'Hostname ownership and forward confirmation',
  ];
  const rows = gates.map((gate, i) => {
    const reason = residentialReasons[gate.reasonCode];
    return {
      ...gate,
      label: names[i],
      value: reason ? (en ? reason.en : reason.zh) : statusLabels[gate.status],
      detail: en ? reason?.detailEn ?? enDetails[i] : reason?.detail ?? gate.summary,
    };
  });
  const missingLabels = rows.filter((r) => r.status === 'unknown').map((r) => r.label);
  const failedRows = rows.filter((r) => r.status === 'fail');
  const unknownCount = missingLabels.length;
  const verdictTone: VerdictTone = backboneOnly
    ? 'muted'
    : conflict
      ? 'bad'
      : unknown
        ? 'warn'
        : 'good';
  const verdictBadge = backboneOnly
    ? en ? 'Carrier backbone' : '骨干网段 · 待核实'
    : conflict
      ? en ? 'Conflicts with residential' : '与家宽不符'
      : unknown
        ? needsRdap
          ? en ? 'Registry check needed' : '待补查注册局'
          : en ? 'Evidence incomplete' : '住宅状态未确认'
        : en ? 'All 4 checks support' : '四项均支持';
  const conflictSummaryZh =
    failedRows.length === 1
      ? `${failedRows[0].label}指向「${failedRows[0].value}」${unknownCount > 0 ? `，另 ${unknownCount} 项未确认` : ''}，与住宅家宽宣传不符。`
      : `${failedRows.map((r) => r.label).join('、')}（共 ${failedRows.length} 项）指向非住宅证据${unknownCount > 0 ? `，另 ${unknownCount} 项未确认` : ''}，与住宅家宽宣传不符。`;
  const conflictSummaryEn =
    failedRows.length === 1
      ? `${failedRows[0].label} indicates ${failedRows[0].value.toLowerCase()}${unknownCount > 0 ? `, with ${unknownCount} other ${unknownCount === 1 ? 'check' : 'checks'} unconfirmed` : ''}, conflicting with a residential claim.`
      : `${failedRows.length} checks (${failedRows.map((r) => r.label).join(', ')}) conflict with residential broadband${unknownCount > 0 ? `, with ${unknownCount} unconfirmed` : ''}.`;
  const verdictSummary = backboneOnly
    ? en
      ? 'IP reputation is evaluated separately, but this range sits on a carrier backbone, so the IP alone cannot confirm home broadband.'
      : 'IP 纯净度反映信誉本身，但该网段挂在运营商骨干网下，单看 IP 无法证实是家庭宽带，需要结合网段分配记录核实。'
    : conflict
      ? en
        ? conflictSummaryEn
        : conflictSummaryZh
      : unknown
        ? en
          ? `No hosting conflict was found, but ${missingLabels.join(', ')} still lack conclusive evidence.`
          : `暂未发现机房反证，但「${missingLabels.join('、')}」缺少足够公开证据，还不能直接认定为家宽。`
        : en
          ? 'All four public checks — network role, allocation, registry purpose, and reverse DNS — align with residential broadband.'
          : '网络角色、网段归属、登记内容与反向解析 4 项公开证据均与住宅宽带一致，未发现机房或转租反证。';

  const safeOrg = en ? sanitizeEnOrg(report.asn.org) : report.asn.org?.trim() || null;
  const asnDisplay = [report.asn.asn ? `AS${report.asn.asn}` : null, safeOrg]
    .filter(Boolean)
    .join(' · ');

  const rdapButton = needsRdap ? (
    <div className={a.rdapActionGroup}>
      <button
        type="button"
        className={unknown ? a.primaryActionBtn : a.secondaryActionBtn}
        disabled={checking}
        onClick={verify}
      >
        <RefreshCw size={14} className={checking ? 'animate-spin' : ''} aria-hidden />
        {en
          ? checking
            ? 'Checking registry…'
            : 'Check public registry (RDAP)'
          : checking
            ? '正在核对注册局…'
            : '补查注册局（RDAP）'}
      </button>
      <p className={a.rdapNotice}>
        {en
          ? 'Optional: your browser sends this IP directly to its official registry.'
          : '可选：浏览器会直接把查询 IP 发给官方注册局'}
      </p>
      {registry && !checking && (
        <p className={a.actionStatusNote} role="status">
          {en ? 'Registry unavailable. Retry later.' : '未取得有效登记记录，可稍后重试。'}
        </p>
      )}
    </div>
  ) : null;

  const summary = [
    en ? 'IPQC · Residential check' : 'IPQC · 住宅验收单',
    title,
    ...(backboneOnly ? [reputation] : []),
    ...rows.map((row) => row.label + ' · ' + row.value),
    scopeNote,
    en ? 'https://ipqc.cc/en/residential-ip-check' : 'https://ipqc.cc/residential-ip-check',
  ].join('\n');

  const verdictMeta =
    conflict && !backboneOnly ? (
      <span className={a.neutralReputation}>
        {en
          ? score.value === null
            ? 'Reputation unscored · residential checked separately'
            : `Reputation ${score.value}/100 · residential checked separately`
          : score.value === null
            ? '信誉暂未评分，家宽另核'
            : `信誉 ${score.value} 分，家宽另核`}
      </span>
    ) : (
      <strong className={a.reputationChip} data-grade={score.grade}>
        {reputation}
      </strong>
    );

  return (
    <>
      <VerdictCard
        tone={verdictTone}
        badge={verdictBadge}
        title={title}
        summary={verdictSummary}
        meta={verdictMeta}
        footer={
          asnDisplay ? (
            <span className={a.asnTag}>{asnDisplay}</span>
          ) : (
            <span className={a.asnTag}>{en ? 'ASN unavailable' : '未获取 ASN 机构'}</span>
          )
        }
      />

      {!en && localResult && (
        <CheckInvite
          topic="residential"
          observation={checking || report.dataFreshness.degraded ? undefined : {
            topic: 'residential', conflicts: result.failedGates.length, unknown: result.unknownGates.length,
          }}
        />
      )}

      {!allPass && (needsRdap || (conflict && !backboneOnly)) && (
        <ActionBox
          tone={backboneOnly ? 'muted' : 'warn'}
          label={
            needsRdap
              ? en
                ? 'Optional · Check public registry (RDAP)'
                : '补充核验 · 补查注册局（RDAP）'
              : en
                ? 'Conflict summary'
                : '冲突说明'
          }
          guidance={
            needsRdap
              ? backboneOnly
                ? en
                  ? 'Run an optional RDAP registry check to load prefix allocation records in place. IP reputation is evaluated separately from home broadband access.'
                  : '尚未拉取注册局（RDAP）网段分配记录，可补查并就地刷新结果；IP 纯净度与住宅接入属性分开核验。'
                : conflict
                  ? en
                    ? 'Existing public evidence conflicts with a residential claim. You can optionally run an RDAP registry check to complete missing prefix records; unavailable replies remain unconfirmed.'
                    : '现有公开证据已与家庭宽带特征冲突；如需补齐缺失的网段登记记录，可补查注册局（RDAP），未响应项仍保留为未确认。'
                  : en
                    ? 'Run an RDAP registry check to fill in missing prefix records in place. Unavailable replies remain unconfirmed.'
                    : '可补查注册局（RDAP）网段记录并就地刷新结果，未响应项仍保留为未确认。'
              : en
                ? 'Public records already contain non-residential or hosting markers that conflict with a home broadband claim. Public IP records cannot establish exclusive use or physical location.'
                : '现有公开记录已出现机房或非住宅宽带反证，不支持家庭宽带结论；公开 IP 记录也无法证明独享或具体装机地点。'
          }
          action={rdapButton}
        />
      )}

      <div className={a.sectionHead}>
        <h3 className={a.sectionTitle}>
          {en ? 'Four-gate residential verification' : '四项公开证据核验'}
        </h3>
        <span className={a.sectionMeta}>
          {en
            ? `${result.passedGates.length}/4 support`
            : `支持 ${result.passedGates.length} / 4 项`}
        </span>
      </div>

      <div ref={evidenceRef} className={a.cardGrid}>
        {rows.map((g) => {
          const gateTone: VerdictTone =
            g.status === 'pass'
              ? 'good'
              : g.status === 'fail' && !backboneOnly
                ? 'bad'
                : 'muted';
          return (
            <div key={g.gate} className={a.metricCard} data-tone={gateTone}>
              <div className={a.metricTop}>
                <span className={a.metricLabel}>
                  <span className={a.metricDot} aria-hidden />
                  {g.label}
                </span>
                <span className={a.metricStatus}>
                  {backboneOnly && g.status === 'fail'
                    ? en
                      ? 'Backbone'
                      : '待核实'
                    : statusLabels[g.status]}
                </span>
              </div>
              <p className={a.metricValue}>{g.value}</p>
              <p className={a.metricDetail}>{g.detail}</p>
            </div>
          );
        })}
      </div>

      {(allPass || (!needsRdap && (backboneOnly || unknown))) && (
        <p className={a.boundaryNote}>
          {allPass
            ? en
              ? 'Scope note: public IP records confirm ISP allocation only and cannot establish exclusive use or physical installation address.'
              : '核验边界：四项公开证据仅反映宽带归属特征，单凭一个 IP 无法证实是否独享或具体装机地点。'
            : en
              ? `Scope note: ${scopeNote}`
              : `说明：${scopeNote}`}
        </p>
      )}

      <PrivateSummary tool="residential" text={summary} en={en} />
    </>
  );
}

export function Native({ report }: { report: IpReport }) {
  const baseResult = countryResult(report);
  const n = report.nativeCheck;
  const isDiscrepancy = report.geo.discrepancyLevel === 'country';
  const isUnknown = !n.locatedCountry || !n.registeredCountry || n.status === 'unknown';
  const isMatch = !isUnknown && !isDiscrepancy && n.registeredCountry === n.locatedCountry;
  const isBroadcast = !isUnknown && !isDiscrepancy && n.registeredCountry !== n.locatedCountry;

  const regDisplay = formatCountryZh(n.registeredCountry);
  const locDisplay = formatCountryZh(
    n.locatedCountry ?? report.geo.primary.countryCode,
    report.geo.primary.countryName,
  );
  const locationSub =
    [report.geo.primary.region, report.geo.primary.city].filter(Boolean).join(' · ') ||
    (report.geo.sources.length > 0
      ? `已汇总 ${report.geo.sources.length} 个地理定位库`
      : '缺少城市明细');
  const rirSourceLabel = n.source
    ? /记录|登记/.test(n.source)
      ? `来源：${n.source}`
      : `来源：${n.source.toUpperCase()} 分配记录`
    : '来源：RIR 分配记录';

  const verdictTone: VerdictTone = isMatch ? 'good' : isBroadcast || isDiscrepancy ? 'warn' : 'muted';
  const verdictBadge = isMatch
    ? '原生线索'
    : isBroadcast
      ? '跨区广播'
      : isDiscrepancy
        ? '多库分歧'
        : '暂缺记录';
  const verdictTitle = isMatch
    ? '登记地与使用地一致（原生线索）'
    : isBroadcast
      ? '跨区广播段（登记国与定位国不同）'
      : isDiscrepancy
        ? '不同定位库的国家记录有分歧'
        : '暂时无法核对登记与定位';
  const verdictSummary = isMatch
    ? `注册局登记国与当前定位国均为 ${locDisplay}，地区资料吻合。注意：登记地和使用地同国只提供原生线索，不能单独证明家庭宽带或独享线路。`
    : isBroadcast
      ? `该 IP 在注册局登记于 ${regDisplay}，当前实际定位在 ${locDisplay}，属于跨区广播网段。部分对地区校验严格的流媒体或站点可能会按原登记国识别。`
      : isDiscrepancy
        ? '多个地理定位库对该 IP 给出了不同国家，访问不同服务时看到的地区可能不一致，建议结合下方各库明细核对。'
        : '当前缺少完整的注册局登记国或地理定位数据，暂时无法完成比对，可稍后重新检测。';

  const bridgeTone: VerdictTone = isMatch ? 'good' : isBroadcast || isDiscrepancy ? 'warn' : 'muted';
  const bridgeTag = isMatch
    ? '同国一致'
    : isBroadcast
      ? '跨区不同'
      : isDiscrepancy
        ? '多库分歧'
        : '待比对';

  const boundaryNote = '登记地和使用地是两种记录。即使同国，也不能单独证明原生或住宅接入。';

  const summary = [
    'IPQC · 登记地核对',
    baseResult,
    `注册局登记国 · ${regDisplay}`,
    `当前定位国 · ${locDisplay}`,
    boundaryNote,
    'https://ipqc.cc/native-ip-check',
  ].join('\n');

  return (
    <>
      <VerdictCard
        tone={verdictTone}
        badge={verdictBadge}
        title={verdictTitle}
        summary={verdictSummary}
        meta={
          <span className={a.asnTag}>
            {report.asn.org || '未知网络'} · {report.ipTypeLabel}
          </span>
        }
      />

      <div className={a.compareCard} aria-label="注册局登记国与当前定位国对照">
        <div className={a.compareSide}>
          <span className={a.compareEyebrow}>注册局登记国 (RIR)</span>
          <strong className={a.compareValue}>{regDisplay}</strong>
          <span className={a.compareSub}>{rirSourceLabel}</span>
        </div>
        <div className={a.compareBridge} data-tone={bridgeTone}>
          <ArrowLeftRight size={16} aria-hidden />
          <span className={a.compareTag}>{bridgeTag}</span>
        </div>
        <div className={a.compareSide}>
          <span className={a.compareEyebrow}>当前定位国 (多地理库)</span>
          <strong className={a.compareValue}>{locDisplay}</strong>
          <span className={a.compareSub}>{locationSub}</span>
        </div>
      </div>

      {(isBroadcast || isDiscrepancy) && (
        <ActionBox
          tone="warn"
          label="实际影响说明"
          guidance={
            isBroadcast
              ? '日常浏览普通网页通常不受影响；但对地区校验严格的服务（如部分流媒体、区服内容或风控较严的平台）仍可能按原登记国识别。'
              : '不同平台接入的地理定位库不同，访问不同服务时看到的地区识别结果可能不一致，下方已列出各定位库明细供对照。'
          }
        />
      )}

      {isMatch && (
        <p className={a.boundaryNote}>
          说明：{boundaryNote}
        </p>
      )}

      <div className={a.sectionHead}>
        <h3 className={a.sectionTitle}>多地理库与网络归属明细</h3>
        <span className={a.sectionMeta}>
          {report.geo.sources.length > 0 ? `共 ${report.geo.sources.length} 个定位源` : '基础归属信息'}
        </span>
      </div>

      <div className={a.detailBox}>
        {report.geo.sources.map((geo, i) => {
          const differs = Boolean(
            geo.countryCode && n.registeredCountry && geo.countryCode !== n.registeredCountry,
          );
          return (
            <div key={i} className={a.detailRow}>
              <span className={a.detailKey}>{geo.source}</span>
              <span className={a.detailVal} data-tone={differs ? 'warn' : undefined}>
                {[geo.countryCode, geo.region, geo.city].filter(Boolean).join(' · ') || '缺少定位'}
              </span>
            </div>
          );
        })}
        <div className={a.detailRow}>
          <span className={a.detailKey}>网络归属</span>
          <span className={a.detailVal}>
            {report.asn.asn ? `AS${report.asn.asn} · ` : ''}
            {report.asn.org || '未知'} · {report.ipTypeLabel}
          </span>
        </div>
      </div>

      <GeoReferences report={report} />
      <PrivateSummary tool="native" text={summary} />
    </>
  );
}

export function Reputation({ report, vps, en = false }: { report: IpReport; vps: boolean; en?: boolean }) {
  const {
    zones,
    listed,
    answered,
    failed,
    offline,
    offlineHits,
    offlineClean,
    offlineUnsupported,
    offlineUnavailable,
  } = summarizeLists(report, en);
  const [hitsOnly, setHitsOnly] = useState(false);

  const zoneLabel = (name: string, zoneId: string) =>
    en && HAN_OR_CJK_PUNCT_RE.test(name) ? zoneId : name;

  const policyListedZones = zones.filter(
    (z) => z.status === 'listed' && classifyListedDnsblZone(z, report) === 'policy_notice',
  );
  const abuseListedZones = zones.filter(
    (z) => z.status === 'listed' && classifyListedDnsblZone(z, report) === 'abuse',
  );
  const failedZones = zones.filter((z) => z.status === 'error' || z.status === 'refused');
  const cleanZones = zones.filter((z) => z.status === 'clean');
  const unsupportedZones = zones.filter((z) => z.status === 'unsupported');

  const offlineHitItems = offline.filter((item) => item.status === 'listed');
  const offlineCleanItems = offline.filter((item) => item.status === 'clean');
  const offlineUnavailableItems = offline.filter((item) => item.status === 'unavailable');
  const offlineUnsupportedItems = offline.filter((item) => item.status === 'unsupported');

  const riskHits = abuseListedZones.length + offlineHitItems.length;
  const policyHits = policyListedZones.length;
  const matches = listed + offlineHits;
  const unlistedCount = cleanZones.length + offlineCleanItems.length;
  const unansweredCount = failedZones.length + offlineUnavailableItems.length;
  const notApplicableCount = unsupportedZones.length + offlineUnsupportedItems.length;
  const isDegraded = report.dataFreshness.degraded;
  const liveAllUnsupported = answered === 0 && failed === 0 && unsupportedZones.length > 0;
  const offlineNoVerifiableData =
    offlineClean === 0 && offlineHits === 0 && offlineUnavailable > 0;

  const policyZoneKinds = new Map(
    policyListedZones.map((z) => [z.zoneId, resolveExemptNoticeKind(z, report)] as const),
  );
  const allMailOnlyNotices =
    policyListedZones.length > 0 &&
    policyListedZones.every((z) => {
      const kind = policyZoneKinds.get(z.zoneId);
      return kind === 'pbl' || kind === 'residential_mail';
    });
  const hasSharedMobileNotice = policyListedZones.some(
    (z) => policyZoneKinds.get(z.zoneId) === 'shared_mobile',
  );
  const hasInfraNotice = policyListedZones.some(
    (z) => policyZoneKinds.get(z.zoneId) === 'infrastructure',
  );

  const noticeLabelEn = policyHits === 0 || allMailOnlyNotices ? 'Mail notice' : 'Exempt notice';
  const noticeLabelZh = policyHits === 0 || allMailOnlyNotices ? '邮件提示' : '豁免提示';

  const unifiedCounts = en
    ? `Abuse ${riskHits} · ${noticeLabelEn} ${policyHits} · Not listed ${unlistedCount} · Unanswered ${unansweredCount}${notApplicableCount > 0 ? ` · N/A ${notApplicableCount}` : ''}`
    : `风险 ${riskHits} · ${noticeLabelZh} ${policyHits} · 未命中 ${unlistedCount} · 未响应 ${unansweredCount}${notApplicableCount > 0 ? ` · 不适用 ${notApplicableCount}` : ''}`;

  const verdictTone: VerdictTone =
    riskHits > 0
      ? 'bad'
      : policyHits > 0
        ? 'muted'
        : answered > 0 && unansweredCount === 0 && !isDegraded
          ? 'good'
          : liveAllUnsupported
            ? offlineNoVerifiableData || isDegraded || offlineUnavailable > 0
              ? 'warn'
              : 'muted'
            : answered > 0 || isDegraded || offlineNoVerifiableData
              ? 'warn'
              : 'muted';

  const verdictBadge =
    riskHits > 0
      ? en ? 'Abuse listing found' : '命中风险名单'
      : policyHits > 0
        ? allMailOnlyNotices
          ? en ? 'Mail policy notice only' : '仅邮件策略提示'
          : hasSharedMobileNotice && !hasInfraNotice
            ? en ? 'Shared mobile exit notice' : '共享移动出口豁免提示'
            : hasInfraNotice && !hasSharedMobileNotice
              ? en ? 'Anycast infrastructure notice' : '基础设施出口豁免提示'
              : en ? 'Exempt notice only' : '仅未计分豁免提示'
        : answered > 0 && unansweredCount === 0 && !isDegraded
          ? en ? 'No listings found' : '未见命中'
          : liveAllUnsupported
            ? offlineNoVerifiableData
              ? en ? 'Offline feeds unavailable' : '离线库暂无数据'
              : report.version === 6
                ? en ? 'IPv6 · Offline feeds' : 'IPv6 离线核验'
                : en ? 'Offline feeds only' : '离线核验'
            : answered > 0
              ? unansweredCount > 0
                ? en ? 'Partial replies' : '部分名单未响应'
                : en ? 'No listings found' : '未见命中'
              : offlineNoVerifiableData
                ? en ? 'No verifiable data' : '暂无可核验数据'
                : en ? 'No live replies' : '实时未响应';

  const verdictTitle =
    riskHits > 0
      ? en
        ? `${riskHits} public abuse ${riskHits === 1 ? 'listing' : 'listings'} found${policyHits > 0 ? ` (${policyHits} ${allMailOnlyNotices ? 'mail' : 'exempt'} ${policyHits === 1 ? 'notice' : 'notices'})` : ''}`
        : `命中 ${riskHits} 项公开风险名单${policyHits > 0 ? `，另有 ${policyHits} 项${allMailOnlyNotices ? '邮件提示' : '豁免提示'}` : ''}`
      : policyHits > 0
        ? allMailOnlyNotices
          ? en
            ? 'Mail-policy notice only — mainly affects direct outbound email'
            : '仅命中邮件策略记录，这条记录主要影响直接发信'
          : hasSharedMobileNotice && !hasInfraNotice
            ? en
              ? 'Shared mobile / CGNAT exit notice (+0 risk penalty)'
              : '共享移动/CGNAT 出口豁免提示（不计入扣分）'
            : hasInfraNotice && !hasSharedMobileNotice
              ? en
                ? 'Anycast / shared infrastructure notice (+0 risk penalty)'
                : '共享/基础设施出口豁免提示（不计入扣分）'
              : en
                ? 'Non-scored DNSBL notice only (+0 risk penalty)'
                : '仅未计分名单豁免提示（不计入扣分）'
        : answered > 0 && unansweredCount === 0 && !isDegraded
          ? en
            ? 'No listings found across checked lists'
            : '已核对名单均未命中'
          : liveAllUnsupported
            ? offlineNoVerifiableData
              ? report.version === 6
                ? en
                  ? 'Live DNSBLs are IPv4-only; no verifiable offline feed data'
                  : 'IPv6 不适用实时黑名单，离线库暂无可核验数据'
                : en
                  ? 'Live DNSBLs not applicable; no verifiable offline feed data'
                  : '实时黑名单不适用，离线库暂无可核验数据'
              : report.version === 6
                ? en
                  ? 'Live DNSBLs are IPv4-only; no offline hits'
                  : 'IPv6 不适用实时黑名单，离线库未见命中'
                : en
                  ? 'Live DNSBLs not applicable; no offline hits'
                  : '实时黑名单均不适用，离线库未见命中'
            : answered > 0
              ? en
                ? failed > 0
                  ? `${cleanZones.length} live ${cleanZones.length === 1 ? 'list' : 'lists'} not listed; ${failed} unanswered`
                  : unansweredCount > 0
                    ? `${cleanZones.length} live ${cleanZones.length === 1 ? 'list' : 'lists'} not listed; ${offlineUnavailable} offline unavailable`
                    : 'No listings found in checked lists (auxiliary sources degraded)'
                : failed > 0
                  ? `实时名单 ${cleanZones.length} 项未命中，${failed} 项未响应`
                  : unansweredCount > 0
                    ? `实时名单 ${cleanZones.length} 项未命中，${offlineUnavailable} 项离线库暂无数据`
                    : '已核对名单均未命中（部分辅助资料缺失）'
              : offlineNoVerifiableData
                ? en
                  ? 'No live DNSBL replies; no verifiable offline feed data'
                  : '实时名单未响应，离线库暂无可核验数据'
                : en
                  ? 'No valid live DNSBL responses received'
                  : '实时名单未取得有效回复';

  const offlineScopeNote =
    offlineHitItems.length > 0 && abuseListedZones.length === 0
      ? liveAllUnsupported
        ? en
          ? ` The ${unsupportedZones.length} live DNSBL ${unsupportedZones.length === 1 ? 'list is' : 'lists are'} IPv4-only; the hits below come from offline threat feeds.`
          : `当前 ${unsupportedZones.length} 项实时黑名单仅支持 IPv4，以下为离线库命中记录。`
        : en
          ? ' Note: this hit comes from offline threat feeds; live DNSBLs and offline feeds differ in coverage and refresh cadence.'
          : '注意：本次风险命中来自离线威胁库，实时 DNSBL 与离线库的查询范围和更新节奏不同，建议分开核对。'
      : '';

  const verdictSummary =
    riskHits > 0
      ? en
        ? `This IP appears on public abuse, attack, or threat blocklists${unansweredCount > 0 ? `, while ${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} did not reply` : ''}. Such listings lower public IP reputation and can increase verification checks on strict services.${offlineScopeNote}`
        : `该 IP 出现在公开攻击、代理滥用或威胁情报名单中${unansweredCount > 0 ? `，另有 ${unansweredCount} 项未响应` : ''}。这类记录会拉低公开信誉，部分站点可能提高校验强度。${offlineScopeNote}`
      : policyHits > 0
        ? allMailOnlyNotices
          ? en
            ? `The ${policyHits} ${policyHits === 1 ? 'listing is a' : 'listings are'} mail-policy ${policyHits === 1 ? 'notice' : 'notices'} (typically flagging dynamic ISP ranges against direct SMTP sending), not an abuse or attack record. This mainly affects direct outbound email.${unansweredCount > 0 ? ` ${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} did not reply.` : ''}`
            : `命中的 ${policyHits} 项均属于邮件发信策略提示（常见于限制动态或普通宽带网段直接 SMTP 发信），不属于恶意攻击或代理滥用记录。这条记录主要影响直接发信，仅自建发信服务器时需核对。${unansweredCount > 0 ? `另有 ${unansweredCount} 项未响应，未计入未命中项。` : ''}`
          : hasSharedMobileNotice && !hasInfraNotice
            ? en
              ? `Mobile carrier CGNAT exits are shared across many subscribers, so this live DNSBL record is shown as a non-scored shared-exit notice (+0 risk penalty) rather than an individual abuse hit.${unansweredCount > 0 ? ` ${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} did not reply.` : ''}`
              : `移动蜂窝或 CGNAT 出口由大量终端共享，该实时名单记录按共享出口豁免提示展示（不计入扣分），不归责为单个用户恶意滥用。${unansweredCount > 0 ? `另有 ${unansweredCount} 项未响应，未计入未命中项。` : ''}`
            : hasInfraNotice && !hasSharedMobileNotice
              ? en
                ? `Public Anycast / shared infrastructure prefixes are excluded from standard single-host DNSBL penalties, so this record is shown as a non-scored infrastructure notice (+0 risk penalty).${unansweredCount > 0 ? ` ${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} did not reply.` : ''}`
                : `该地址属于公共 Anycast 或共享基础设施网段，不适用常规单机 DNSBL 扣分规则，以下记录仅作基础设施出口豁免提示（不计入扣分）。${unansweredCount > 0 ? `另有 ${unansweredCount} 项未响应，未计入未命中项。` : ''}`
              : en
                ? `The ${policyHits} ${policyHits === 1 ? 'record is' : 'records are'} exempt or downgraded from scoring (+0 risk penalty), not an actionable abuse listing.${unansweredCount > 0 ? ` ${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} did not reply.` : ''}`
                : `命中的 ${policyHits} 项属于豁免或降级类非扣分提示（不计入扣分），不属于生效的攻击或代理滥用风险命中。${unansweredCount > 0 ? `另有 ${unansweredCount} 项未响应，未计入未命中项。` : ''}`
        : answered > 0 && unansweredCount === 0 && !isDegraded
          ? en
            ? `Checked ${answered} live DNSBLs and ${offlineCleanItems.length} offline threat feeds with zero listings. Public list status reflects current records only.`
            : `已核对 ${answered} 项实时 DNSBL 与 ${offlineCleanItems.length} 项离线威胁名单，均未见命中。名单结果仅反映当前公开记录。`
          : liveAllUnsupported
            ? offlineNoVerifiableData
              ? en
                ? `All ${unsupportedZones.length} live DNSBL lists are IPv4-only, and ${offlineUnavailable} offline threat ${offlineUnavailable === 1 ? 'feed is' : 'feeds are'} unavailable. Unavailable feeds are never counted as not listed.`
                : `当前 ${unsupportedZones.length} 项实时黑名单仅支持 IPv4，且 ${offlineUnavailable} 项离线威胁库未加载或暂不可用。离线库暂无可核验数据，缺失项不计为未命中。`
              : en
                ? `All ${unsupportedZones.length} live DNSBL lists are IPv4-only; applicable offline threat feeds show ${offlineClean} not listed${offlineUnavailable > 0 ? ` and ${offlineUnavailable} unavailable` : ''}. No need to retry for IPv4-only live lists.`
                : `当前 ${unsupportedZones.length} 项实时黑名单仅支持 IPv4，已通过离线网段库核验（未命中 ${offlineClean} 项${offlineUnavailable > 0 ? `，暂无数据 ${offlineUnavailable} 项` : ''}），无需因实时项反复重试。`
            : answered > 0
              ? en
                ? `${unlistedCount} responding live and offline ${unlistedCount === 1 ? 'list' : 'lists'} show no hits${unansweredCount > 0 ? `, while ${unansweredCount} did not reply or had no data` : ''}.${unansweredCount > 0 ? ' Unanswered lists are never counted as not listed — retest shortly.' : ' Checked blocklist counts are complete.'}`
                : `已取得回复的实时与离线名单共 ${unlistedCount} 项未命中${unansweredCount > 0 ? `，另有 ${unansweredCount} 项未响应或暂无数据` : ''}。${unansweredCount > 0 ? '未响应或缺失项不计为未命中，建议稍后复测。' : '当前名单核验已全部返回。'}`
              : offlineNoVerifiableData
                ? en
                  ? `Live DNSBL queries returned no valid replies (${failed} unanswered), and no verifiable offline feed data is available (${offlineUnavailable} unavailable). Unavailable feeds are never counted as not listed.`
                  : `本次实时 DNSBL 未取得有效回复（未响应 ${failed} 项），且离线库暂无可核验数据（暂无数据 ${offlineUnavailable} 项），缺失项均不计为未命中，请稍后复测。`
                : en
                  ? `Live DNSBL queries returned no valid replies (${failed} unanswered), while ${offlineCleanItems.length} offline feeds show no hits. Live and offline feeds cover different sources — retest later.`
                  : `本次实时 DNSBL 未取得有效回复（未响应 ${failed} 项），离线名单未命中 ${offlineCleanItems.length} 项。实时名单与离线库覆盖范围不同，请稍后复测确认。`;

  const degradedFooter = isDegraded ? (
    <p className={a.verdictDegraded}>
      {unansweredCount > 0
        ? en
          ? `Some online sources are unavailable (${unansweredCount} ${unansweredCount === 1 ? 'list' : 'lists'} unanswered or unavailable); missing lists are not counted as not listed.`
          : `部分在线资料缺失（含 ${unansweredCount} 项名单未响应/暂无数据），缺失项不计为未命中。`
        : en
          ? 'Some geolocation or auxiliary online sources were unavailable; this does not affect the blocklist counts above.'
          : '部分定位或在线辅助资料缺失，不影响当前名单计数。'}
    </p>
  ) : null;

  const n = report.neighbor;
  const neighbor =
    report.version === 4 && n.level !== 'unknown' && n.cidr24
      ? `同段 256 个地址有 ${n.flaggedCount} 个被标记`
      : '缺少可比的 IPv4 网段数据';

  const offlineExplain = (name: string): string => {
    if (en) {
      if (name === 'IPsum')
        return `Observed across ${report.flags.ipsumHits} public threat feeds for recent scanning or abuse (offline feed).`;
      if (name === 'Bitwire') return 'Listed on Bitwire outbound abuse/C2 threat feed (offline feed).';
      if (name === 'Spamhaus DROP') return 'Prefix listed on Spamhaus DROP hijacked/malicious space (offline feed).';
      if (name === 'Spamhaus ASN-DROP') return 'Originating ASN listed on Spamhaus ASN-DROP (offline feed).';
      return 'Listed on offline threat intelligence feed.';
    }
    if (name === 'IPsum')
      return `被 ${report.flags.ipsumHits} 个公开威胁情报源记录近期存在扫描或滥用行为（离线库）`;
    if (name === 'Bitwire') return '命中 Bitwire 实时出站攻击或异常活动名单（离线库）';
    if (name === 'Spamhaus DROP') return '所在前缀命中 Spamhaus DROP 劫持或恶意网段名单（离线库）';
    if (name === 'Spamhaus ASN-DROP') return '所属 ASN 命中 Spamhaus ASN-DROP 高危自治域名单（离线库）';
    return '命中公开离线威胁情报名单';
  };

  const abuseCategoryTag = (category: string): string => {
    if (en) {
      if (category === 'tor_exit') return 'Listed · Tor (Live)';
      if (category === 'proxy_abuse') return 'Listed · Proxy (Live)';
      if (category === 'attack') return 'Listed · Attack (Live)';
      if (category === 'mail_policy') return 'Listed · Mail (Live)';
      return 'Listed · Abuse (Live)';
    }
    if (category === 'tor_exit') return '风险 · Tor（实时）';
    if (category === 'proxy_abuse') return '风险 · 代理滥用（实时）';
    if (category === 'attack') return '风险 · 攻击记录（实时）';
    if (category === 'mail_policy') return '风险 · 邮件黑名单（实时）';
    return '风险 · 实时';
  };

  const riskHitNames = [
    ...abuseListedZones.map((z) =>
      en ? `${zoneLabel(z.name, z.zoneId)} (Live)` : `${zoneLabel(z.name, z.zoneId)}（实时）`,
    ),
    ...offlineHitItems.map((item) => (en ? `${item.name} (Offline)` : `${item.name}（离线）`)),
  ];
  const policyHitNames = policyListedZones.map((z) =>
    en ? `${zoneLabel(z.name, z.zoneId)} (Live)` : `${zoneLabel(z.name, z.zoneId)}（实时）`,
  );

  const offlineSummaryPartEn = offlineNoVerifiableData
    ? `no verifiable offline feed data (${offlineUnavailable} unavailable${offlineUnsupported > 0 ? `, ${offlineUnsupported} not applicable` : ''})`
    : `offline threat lists: ${offlineHits} listed, ${offlineClean} not listed${offlineUnsupported > 0 ? `, ${offlineUnsupported} not applicable` : ''}${offlineUnavailable > 0 ? `, ${offlineUnavailable} unavailable` : ''}`;
  const offlineSummaryPartZh = offlineNoVerifiableData
    ? `离线库暂无可核验数据（暂无数据 ${offlineUnavailable} 项${offlineUnsupported > 0 ? `，不适用 ${offlineUnsupported} 项` : ''}）`
    : `离线名单命中 ${offlineHits} 项，未命中 ${offlineClean} 项${offlineUnsupported > 0 ? `，不适用 ${offlineUnsupported} 项` : ''}${offlineUnavailable > 0 ? `，暂无数据 ${offlineUnavailable} 项` : ''}`;

  const redactedSummaryLines = en
    ? [
        'IPQC · Blacklist summary',
        unifiedCounts,
        ...(riskHitNames.length > 0 ? [`Abuse hits: ${riskHitNames.join(', ')}`] : []),
        ...(policyHitNames.length > 0
          ? [`${allMailOnlyNotices ? 'Mail notices' : 'Exempt notices'}: ${policyHitNames.join(', ')}`]
          : []),
        liveAllUnsupported
          ? `Live DNSBLs: ${unsupportedZones.length} IPv4-only (not applicable); ${offlineSummaryPartEn}.`
          : `Live DNSBL replies: ${answered} (${listed} listed), unanswered: ${failed}; ${offlineSummaryPartEn}.`,
        ...(isDegraded
          ? [
              unansweredCount > 0
                ? 'Some online sources were unavailable; missing items are not counted as not listed.'
                : 'Some geolocation or auxiliary online sources were unavailable; blocklist counts above are unaffected.',
            ]
          : []),
        'https://ipqc.cc/en/ip-blacklist-check',
      ]
    : [
        vps ? 'IPQC · VPS 验收单' : 'IPQC · 黑名单摘要',
        unifiedCounts,
        ...(riskHitNames.length > 0 ? [`风险命中：${riskHitNames.join('、')}`] : []),
        ...(policyHitNames.length > 0
          ? [`${allMailOnlyNotices ? '邮件提示' : '豁免提示'}：${policyHitNames.join('、')}`]
          : []),
        liveAllUnsupported
          ? `当前 ${unsupportedZones.length} 项实时 DNSBL 仅支持 IPv4（不适用）；${offlineSummaryPartZh}。`
          : `实时 DNSBL 有效回复 ${answered} 项（命中 ${listed} 项），未响应 ${failed} 项；${offlineSummaryPartZh}。`,
        ...(isDegraded
          ? [
              unansweredCount > 0
                ? '部分在线资料缺失，缺失项不作为通过依据。'
                : '部分定位或在线辅助资料缺失，不影响当前名单计数。',
            ]
          : []),
        ...(vps ? [countryResult(report), neighbor] : []),
        'https://ipqc.cc/' + (vps ? 'vps-ip-check' : 'ip-blacklist-check'),
      ];

  const listedCount = riskHits + policyHits;

  return (
    <>
      <VerdictCard
        tone={verdictTone}
        badge={verdictBadge}
        title={verdictTitle}
        summary={verdictSummary}
        meta={<span>{unifiedCounts}</span>}
        footer={degradedFooter}
      />

      {riskHits > 0 && (
        <ActionBox
          tone="warn"
          label={en ? 'Impact note' : '影响说明'}
          guidance={
            en
              ? `Listed on ${riskHits} public abuse or threat ${riskHits === 1 ? 'feed' : 'feeds'}, which lowers public IP reputation and can increase verification challenges or blocks on strict services. Specific hits are listed below.`
              : `命中 ${riskHits} 项公开风险名单，会拉低公开信誉并可能增加访问验证或拦截概率。公开名单通常不会即时移出，具体命中来源与明细见下方列表。`
          }
        />
      )}

      {riskHits === 0 && policyHits > 0 && (
        <ActionBox
          tone="muted"
          label={en ? 'Impact note' : '影响说明'}
          guidance={
            allMailOnlyNotices
              ? en
                ? 'This record mainly affects direct outbound email. If you send mail from this host, use an authenticated SMTP relay or check the list operator details.'
                : '这条记录主要影响直接发信，日常浏览网页通常不受影响。如确需从该机器发信，可改用正规 SMTP 中继或查看对应名单说明。'
              : hasSharedMobileNotice || hasInfraNotice
                ? en
                  ? 'This record is exempt from scoring (+0 risk penalty) on this shared or infrastructure network.'
                  : '该记录属于共享/基础设施出口豁免提示（不计入扣分），日常访问通常无需特别处理。'
                : en
                  ? 'Unrecognized or mixed non-scored DNSBL return code (+0 risk penalty). Check the zone breakdown before treating this as a risk listing.'
                  : '含未知或混合返回码的未计分记录（不计入扣分），建议查看下方名单明细后再判断是否需处理。'
          }
        />
      )}

      {vps && (
        <>
          <div className={a.sectionHead}>
            <h3 className={a.sectionTitle}>VPS 新机四项验收摘要</h3>
            <span className={a.sectionMeta}>区分单机信誉与网段背景</span>
          </div>
          <div className={a.cardGrid}>
            <div className={a.metricCard} data-tone="muted">
              <div className={a.metricTop}>
                <span className={a.metricLabel}>
                  <span className={a.metricDot} aria-hidden />
                  交付机房
                </span>
                <span className={a.metricStatus}>{report.ipTypeLabel}</span>
              </div>
              <p className={a.metricValue}>{report.flags.cloudProvider || report.ipTypeLabel}</p>
              <p className={a.metricDetail}>
                {report.asn.asn ? `AS${report.asn.asn} · ` : ''}
                {report.asn.org || '未标注网络运营方'}
              </p>
            </div>

            <div
              className={a.metricCard}
              data-tone={
                report.nativeCheck.status === 'native'
                  ? 'good'
                  : report.nativeCheck.status === 'broadcast'
                    ? 'warn'
                    : 'muted'
              }
            >
              <div className={a.metricTop}>
                <span className={a.metricLabel}>
                  <span className={a.metricDot} aria-hidden />
                  地区与登记
                </span>
                <span className={a.metricStatus}>{report.nativeCheck.label}</span>
              </div>
              <p className={a.metricValue}>
                {[report.geo.primary.countryCode, report.geo.primary.city]
                  .filter(Boolean)
                  .join(' · ') || '缺少定位'}
              </p>
              <p className={a.metricDetail}>{countryResult(report)}</p>
            </div>

            <div
              className={a.metricCard}
              data-tone={
                report.version === 4 && n.level === 'clean'
                  ? 'good'
                  : n.level === 'elevated' || n.level === 'heavy'
                    ? 'warn'
                    : 'muted'
              }
            >
              <div className={a.metricTop}>
                <span className={a.metricLabel}>
                  <span className={a.metricDot} aria-hidden />
                  /24 邻居背景
                </span>
                <span className={a.metricStatus}>
                  {report.version === 4 && n.level !== 'unknown' && n.cidr24
                    ? n.flaggedCount === 0
                      ? '未见标记'
                      : `${n.flaggedCount} 个标记`
                    : '不适用'}
                </span>
              </div>
              <p className={a.metricValue}>{neighbor}</p>
              <p className={a.metricDetail}>
                {report.version === 4 && n.level !== 'unknown' && n.cidr24
                  ? '邻居有记录仅作网段参考，不代表本机被滥用。'
                  : 'IPv6 或缺少 /24 统计时不套用同段邻居指标。'}
              </p>
            </div>

            <div
              className={a.metricCard}
              data-tone={
                report.ptr?.status === 'found' && report.ptr.forwardConfirmed ? 'good' : 'muted'
              }
            >
              <div className={a.metricTop}>
                <span className={a.metricLabel}>
                  <span className={a.metricDot} aria-hidden />
                  反向解析 PTR
                </span>
                <span className={a.metricStatus}>
                  {report.ptr?.status === 'found'
                    ? report.ptr.forwardConfirmed
                      ? '已回验'
                      : '已配置'
                    : report.ptr?.status === 'error'
                      ? '查询失败'
                      : '未配置'}
                </span>
              </div>
              <p className={a.metricValue}>
                {report.ptr?.status === 'found'
                  ? '存在 PTR 记录'
                  : report.ptr?.status === 'error'
                    ? 'PTR 查询失败'
                    : '未确认 PTR 记录'}
              </p>
              <p className={a.metricDetail}>
                {report.ptr?.status === 'found'
                  ? report.ptr.forwardConfirmed
                    ? '反向域名已通过正向 A/AAAA 回验（FCrDNS）。'
                    : '已设置反向记录，尚未通过正向回验。'
                  : report.ptr?.status === 'error'
                    ? '反向解析查询失败或超时，可稍后重试。'
                    : '无 PTR 主要影响直接发信，普通访问一般无需设置。'}
              </p>
            </div>
          </div>
        </>
      )}

      <div className={a.listHeader}>
        <div className={a.listHeaderLeft}>
          <strong>{en ? 'Blacklist breakdown' : '黑名单明细'}</strong>
          <span className={a.sectionMeta}>{unifiedCounts}</span>
        </div>
        <label className={a.listToggle}>
          <input
            type="checkbox"
            checked={hitsOnly}
            onChange={(e) => setHitsOnly(e.target.checked)}
          />
          {en ? 'Listed only' : '只看命中'}
        </label>
      </div>

      {listedCount > 0 && (
        <div className={a.attentionList}>
          {abuseListedZones.map((z) => (
            <div key={z.zoneId} className={a.listRow} data-tone="bad">
              <div className={a.listRowBody}>
                <strong className={a.listRowName}>{zoneLabel(z.name, z.zoneId)}</strong>
                <p className={a.listRowDetail}>
                  {en
                    ? formatDnsblMeaningEn(z, { scored: true }) || 'Listed on live abuse DNSBL.'
                    : z.meaning || '命中公开安全或代理滥用实时名单'}
                </p>
              </div>
              <span className={a.listRowBadge} data-tone="bad">
                {abuseCategoryTag(z.category)}
              </span>
            </div>
          ))}

          {offlineHitItems.map((item) => (
            <div key={item.name} className={a.listRow} data-tone="bad">
              <div className={a.listRowBody}>
                <strong className={a.listRowName}>{item.name}</strong>
                <p className={a.listRowDetail}>{offlineExplain(item.name)}</p>
              </div>
              <span className={a.listRowBadge} data-tone="bad">
                {en ? 'Listed · Offline' : '风险 · 离线'}
              </span>
            </div>
          ))}

          {policyListedZones.map((z) => {
            const kind = policyZoneKinds.get(z.zoneId) ?? 'other';
            const detailText = en
              ? formatDnsblMeaningEn(z, { scored: false, exemptKind: kind }) ||
                (kind === 'pbl' || kind === 'residential_mail'
                  ? 'Mail-policy notice; mainly affects direct outbound email.'
                  : kind === 'shared_mobile' || kind === 'infrastructure'
                    ? 'Shared mobile / Anycast infrastructure notice (+0 risk penalty).'
                    : 'Unrecognized or mixed non-scored DNSBL return code (+0 risk penalty).')
              : kind === 'pbl'
                ? z.meaning || '动态或宽带网段邮件策略提示，这条记录主要影响直接发信'
                : kind === 'residential_mail'
                  ? '邮件发信策略记录，这条记录主要影响直接发信，仅自建发信服务器需核对'
                  : kind === 'shared_mobile'
                    ? '共享移动/CGNAT 出口豁免提示（不计入扣分）'
                    : kind === 'infrastructure'
                      ? 'Anycast/基础设施出口豁免提示（不计入扣分）'
                      : z.meaning || '未收录或混合返回码降级提示（不计入扣分）';
            const badgeText =
              kind === 'pbl' || kind === 'residential_mail'
                ? en ? 'Mail notice · Live' : '邮件提示 · 实时'
                : kind === 'shared_mobile'
                  ? en ? 'Shared exit · Live' : '共享出口 · 实时'
                  : kind === 'infrastructure'
                    ? en ? 'Infra notice · Live' : '基础设施 · 实时'
                    : en ? 'Notice · Live' : '豁免提示 · 实时';
            return (
              <div key={z.zoneId} className={a.listRow} data-tone="muted">
                <div className={a.listRowBody}>
                  <strong className={a.listRowName}>{zoneLabel(z.name, z.zoneId)}</strong>
                  <p className={a.listRowDetail}>{detailText}</p>
                </div>
                <span className={a.listRowBadge} data-tone="muted">
                  {badgeText}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {!hitsOnly && unansweredCount > 0 && (
        <CleanFold
          tone="warn"
          title={
            en
              ? `${unansweredCount} unanswered — retest later`
              : `${unansweredCount} 项未响应，稍后复测`
          }
        >
          <p className={a.cleanFoldNote}>
            {en
              ? 'These lists timed out, refused queries, or had no data. Unanswered lists are never counted as not listed.'
              : '以下名单本次超时、拒绝查询或暂无数据，未计入未命中项，建议稍后复测。'}
          </p>
          {failedZones.map((z) => (
            <div key={z.zoneId} className={a.cleanRow}>
              <span className={a.cleanRowName}>{zoneLabel(z.name, z.zoneId)}</span>
              <span className={a.cleanRowStatus} data-tone="warn">
                {en
                  ? z.status === 'refused'
                    ? 'Refused · Live'
                    : 'No valid reply · Live'
                  : z.status === 'refused'
                    ? '拒绝查询 · 实时'
                    : '查询失败 · 实时'}
              </span>
            </div>
          ))}
          {offlineUnavailableItems.map((item) => (
            <div key={item.name} className={a.cleanRow}>
              <span className={a.cleanRowName}>{item.name}</span>
              <span className={a.cleanRowStatus} data-tone="warn">
                {en ? 'Unavailable · Offline' : '暂无数据 · 离线'}
              </span>
            </div>
          ))}
        </CleanFold>
      )}

      {!hitsOnly && (unlistedCount > 0 || notApplicableCount > 0) && (
        <CleanFold
          title={
            en
              ? unlistedCount > 0
                ? notApplicableCount > 0
                  ? `Not listed (${unlistedCount}) · N/A (${notApplicableCount})`
                  : `Not listed (${unlistedCount})`
                : `N/A (${notApplicableCount})`
              : unlistedCount > 0
                ? notApplicableCount > 0
                  ? `未命中 ${unlistedCount} 项 · 不适用 ${notApplicableCount} 项`
                  : `未命中 ${unlistedCount} 项`
                : `不适用 ${notApplicableCount} 项`
          }
        >
          {cleanZones.map((z) => (
            <div key={z.zoneId} className={a.cleanRow}>
              <span className={a.cleanRowName}>{zoneLabel(z.name, z.zoneId)}</span>
              <span className={a.cleanRowStatus} data-tone="good">
                {en ? 'Not listed · Live' : '未命中 · 实时'}
              </span>
            </div>
          ))}
          {offlineCleanItems.map((item) => (
            <div key={item.name} className={a.cleanRow}>
              <span className={a.cleanRowName}>{item.name}</span>
              <span className={a.cleanRowStatus} data-tone="good">
                {en ? 'Not listed · Offline' : '未命中 · 离线'}
              </span>
            </div>
          ))}
          {unsupportedZones.map((z) => (
            <div key={z.zoneId} className={a.cleanRow}>
              <span className={a.cleanRowName}>{zoneLabel(z.name, z.zoneId)}</span>
              <span className={a.cleanRowStatus}>
                {en ? 'Not applicable · Live' : '不适用 · 实时'}
              </span>
            </div>
          ))}
          {offlineUnsupportedItems.map((item) => (
            <div key={item.name} className={a.cleanRow}>
              <span className={a.cleanRowName}>{item.name}</span>
              <span className={a.cleanRowStatus}>
                {en ? 'Not applicable · Offline' : '不适用 · 离线'}
              </span>
            </div>
          ))}
        </CleanFold>
      )}

      {hitsOnly && !matches && (
        <p className={s.advice}>
          {en
            ? 'No listed items. Unanswered or failed lists still require separate confirmation.'
            : '没有命中项。未响应的名单仍需单独确认。'}
        </p>
      )}

      <PrivateSummary
        tool={vps ? 'vps' : 'blacklist'}
        en={en}
        text={redactedSummaryLines.join('\n')}
      />
    </>
  );
}

function mapEnToneToFactTone(tone: 'ok' | 'warn' | 'bad' | 'neutral'): Tone {
  if (tone === 'ok') return 'good';
  if (tone === 'warn' || tone === 'bad') return 'warn';
  return 'muted';
}

export function FraudScoreView({
  report,
  maskIp = true,
}: {
  report: IpReport;
  maskIp?: boolean;
}) {
  const safeReport = sanitizeReportForEn(report);
  const safeOrg = safeReport.asn.org;
  const safeCity = safeReport.geo.primary.city;
  const safeRegion = safeReport.geo.primary.region;
  const lookupState: FullScanState = {
    mode: 'lookup',
    targetIp: safeReport.ip,
    phase: 'complete',
    progress: 100,
    whoami: null,
    ipReport: safeReport,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: '',
    historyDiff: null,
    feedbackToken: null,
    startedAt: safeReport.queriedAt,
    completedAt: safeReport.queriedAt,
  };
  const view = buildEnPurityView(lookupState, safeReport, { maskIp });
  const { abuseListed, policyNoticeCount, answered, failed, offlineHits } = summarizeLists(
    safeReport,
    true,
  );
  const tierMeta = SCORING_TIERS.find((t) => t.grade === report.score.grade);
  const riskIndex = view.riskIndex;
  const riskTone: 'good' | 'warn' | 'bad' | 'muted' =
    riskIndex === null
      ? 'muted'
      : report.score.grade === 'extremely_clean' || report.score.grade === 'clean'
        ? 'good'
        : report.score.grade === 'moderate' || report.score.grade === 'mild_risk'
          ? 'warn'
          : 'bad';
  const tierBadge =
    riskIndex === null
      ? 'Not Scored · Insufficient Evidence'
      : tierMeta
        ? `${view.riskLabel} · ${tierMeta.riskRange}`
        : view.riskLabel;

  const activeTriggerCount = view.ledgerRows.filter(
    (row) => row.delta < 0 || typeof row.cap === 'number',
  ).length;
  const exemptPolicyZones = (safeReport.dnsblResults ?? []).filter(
    (z) => z.status === 'listed' && classifyListedDnsblZone(z, safeReport) === 'policy_notice',
  );
  const exemptKinds = new Set(
    exemptPolicyZones.map((z) => resolveExemptNoticeKind(z, safeReport)),
  );
  const hasPbl = exemptKinds.has('pbl');
  const hasMailPolicy = exemptKinds.has('residential_mail');
  const hasSharedMobile = exemptKinds.has('shared_mobile');
  const hasInfra = exemptKinds.has('infrastructure');

  const locationParts = [
    countryCodeToEnName(report.geo.primary.countryCode),
    safeCity || safeRegion,
  ].filter(Boolean);
  const locationDisplay = locationParts.length > 0 ? locationParts.join(' · ') : 'Unknown';
  const asnDisplay = [
    report.asn.asn ? `AS${report.asn.asn}` : null,
    safeOrg,
  ]
    .filter(Boolean)
    .join(' · ');

  const policyNoticePart =
    policyNoticeCount > 0
      ? `${policyNoticeCount} policy ${policyNoticeCount === 1 ? 'notice' : 'notices'}`
      : null;
  const blacklistValue =
    abuseListed + offlineHits > 0
      ? [
          `${abuseListed} live listed`,
          policyNoticePart,
          `${offlineHits} offline`,
          `${answered} answered`,
        ]
          .filter(Boolean)
          .join(' · ')
      : answered > 0
        ? [
            '0 listed',
            policyNoticePart,
            `${answered} live answered`,
            failed > 0 ? `${failed} failed` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : `0 live replies${failed > 0 ? ` (${failed} failed)` : ''} · ${offlineHits} offline`;
  const policyDetailNote =
    exemptKinds.size === 1 && hasPbl
      ? 'Spamhaus PBL dynamic mail-policy notice present (+0 risk penalty).'
      : exemptKinds.size === 1 && hasInfra
        ? 'Shared mobile / Anycast infrastructure notice present (+0 risk penalty).'
        : exemptKinds.size === 1 && hasSharedMobile
          ? 'Shared mobile / CGNAT exit notice present (+0 risk penalty).'
          : exemptKinds.size === 1 && hasMailPolicy
            ? `${policyNoticeCount} exempt mail-policy ${policyNoticeCount === 1 ? 'notice' : 'notices'} present (+0 risk penalty).`
            : (hasInfra || hasSharedMobile) && !hasPbl && !hasMailPolicy
              ? 'Shared mobile / Anycast infrastructure notice present (+0 risk penalty).'
              : hasPbl && hasMailPolicy && !hasInfra && !hasSharedMobile
                ? 'Spamhaus PBL and exempt mail-policy notices present (+0 risk penalty).'
                : `${policyNoticeCount} non-scored DNSBL ${policyNoticeCount === 1 ? 'notice' : 'notices'} present (+0 risk penalty).`;
  const blacklistDetail =
    policyNoticeCount > 0 && abuseListed === 0
      ? failed > 0
        ? `${policyDetailNote} ${failed} live DNSBL ${failed === 1 ? 'lookup' : 'lookups'} failed or refused; never counted as clean.`
        : policyDetailNote
      : failed > 0
        ? `${failed} live DNSBL ${failed === 1 ? 'lookup' : 'lookups'} failed or refused; never counted as clean.`
        : view.dnsblSummary;

  const ptrBadgeText = view.ptrBadges.map((b) => b.label).join(' · ');
  const extSourcesCount = report.externalConsensus?.succeededSources ?? 0;
  const anonDetail =
    extSourcesCount > 0
      ? `Checked across local feeds and ${extSourcesCount} external ${extSourcesCount === 1 ? 'source' : 'sources'}.`
      : 'Evaluated against Tor, VPN, proxy, and relay feeds.';

  const networkDetail = [
    view.ipTypeRationale,
    view.subleaseLabel && view.subleaseTone !== 'neutral' ? view.subleaseLabel : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const summaryTriggers = view.ledgerRows.map((row) => {
    const impact =
      row.delta < 0
        ? `+${Math.abs(row.delta)} risk${typeof row.cap === 'number' ? `, floor >= ${100 - row.cap}` : ''}`
        : typeof row.cap === 'number'
          ? `floor >= ${100 - row.cap}`
          : '+0 risk (exempt/info)';
    return `- ${row.label}: ${impact} [${row.source}]`;
  });

  const redactedSummary = [
    'IPQC · IP Fraud Score Audit',
    riskIndex === null
      ? 'Fraud Score: Not Scored (Insufficient Evidence)'
      : `Fraud Score: ${riskIndex} / 100 (${tierBadge})`,
    ...(view.scoreValue !== null
      ? [`IPQC Purity Score: ${view.scoreValue} / 100 (${view.gradeLabel})`]
      : []),
    `Network Type: ${view.ipTypeLabel} · ${view.nativeLabel}`,
    `VPN / Proxy / Tor: ${view.anonHeadline}`,
    `Blacklists: ${answered} live answered, ${abuseListed} listed${policyNoticePart ? `, ${policyNoticePart}` : ''}, ${failed} failed, ${offlineHits} offline listed`,
    ...(view.appliedCap
      ? [`Minimum Risk Floor: >= ${100 - view.appliedCap.cap} (Purity cap <= ${view.appliedCap.cap})`]
      : []),
    ...(summaryTriggers.length > 0 ? ['Triggers:', ...summaryTriggers] : []),
    'https://ipqc.cc/en/ip-fraud-score',
  ].join('\n');

  return (
    <>
      <div className={s.fraudHero} data-tone={riskTone} role="status">
        <div className={s.fraudHead}>
          <span className={s.fraudEyebrow}>IP FRAUD SCORE</span>
          <span className={s.fraudBadge} data-tone={riskTone}>
            {tierBadge}
          </span>
        </div>
        <div className={s.fraudValueRow}>
          {riskIndex === null ? (
            <strong className={s.fraudValue}>Not Scored</strong>
          ) : (
            <>
              <strong className={s.fraudValue}>{riskIndex}</strong>
              <span className={s.fraudScale}>/ 100</span>
            </>
          )}
        </div>
        {riskIndex !== null && (
          <div className={s.fraudMeterWrap} aria-hidden="true">
            <div className={s.fraudMeterTrack}>
              <div
                className={s.fraudMeterFill}
                data-tone={riskTone}
                style={{ width: `${Math.max(2, riskIndex)}%` }}
              />
            </div>
            <div className={s.fraudMeterLabels}>
              <span>0 Cleanest</span>
              <span>100 Highest Risk</span>
            </div>
          </div>
        )}
        <p className={s.fraudMeta}>
          {riskIndex === null ? (
            <>
              Only {view.evidenceCount} independent public{' '}
              {view.evidenceCount === 1 ? 'source' : 'sources'} returned usable data. IPQC refuses
              to guess a fraud score from missing feeds.
            </>
          ) : (
            <>
              IPQC Purity Score: <strong>{view.scoreValue} / 100</strong> ({view.gradeLabel}) ·{' '}
              {view.evidenceCount} independent public{' '}
              {view.evidenceCount === 1 ? 'source' : 'sources'}
            </>
          )}
        </p>
        {view.verdict && <p className={s.fraudVerdict}>{view.verdict}</p>}
      </div>

      <dl>
        <Fact
          label="Network Type"
          tone={mapEnToneToFactTone(view.ipTypeTone)}
          detail={networkDetail}
        >
          {view.ipTypeLabel}
        </Fact>
        <Fact
          label="VPN / Proxy / Tor"
          tone={mapEnToneToFactTone(view.anonTone)}
          detail={anonDetail}
        >
          {view.anonHeadline}
        </Fact>
        <Fact
          label="Blacklists"
          tone={abuseListed + offlineHits > 0 ? 'warn' : answered > 0 && failed === 0 ? 'good' : 'muted'}
          detail={blacklistDetail}
        >
          {blacklistValue}
        </Fact>
        <Fact label="ASN & Organization" tone="muted">
          {asnDisplay || 'Unknown ASN'}
        </Fact>
        <Fact
          label="Location & RIR"
          tone={mapEnToneToFactTone(view.nativeTone)}
          detail={view.nativeNote}
        >
          {locationDisplay} · {view.nativeLabel}
        </Fact>
        <Fact
          label="/24 Neighbors"
          tone={mapEnToneToFactTone(view.neighborTone)}
          detail={view.neighborSummary}
        >
          {view.neighborLabel}
        </Fact>
        <Fact label="Reverse DNS (PTR)" tone="muted" detail={ptrBadgeText || undefined}>
          {view.ptrDisplay}
        </Fact>
      </dl>

      <div className={s.ledgerSection}>
        <div className={s.ledgerHeader}>
          <h3>Itemized risk triggers</h3>
          <span className={s.ledgerCount}>
            {activeTriggerCount > 0
              ? `${activeTriggerCount} active ${activeTriggerCount === 1 ? 'trigger' : 'triggers'}`
              : '0 risk penalties'}
          </span>
        </div>

        {view.appliedCap && (
          <div className={s.ledgerCap}>
            <strong>
              Min risk floor &gt;= {100 - view.appliedCap.cap} (Purity cap &lt;= {view.appliedCap.cap})
            </strong>
            <p>
              {view.appliedCap.reason} · Source: {view.appliedCap.source}
            </p>
          </div>
        )}

        <ul className={s.ledgerList}>
          {view.ledgerRows.map((row) => {
            const hasRisk = row.delta < 0 || typeof row.cap === 'number';
            const impactTone: 'good' | 'warn' | 'bad' | 'muted' =
              row.id === 'all_clear'
                ? 'good'
                : !hasRisk
                  ? 'muted'
                  : row.tone === 'bad'
                    ? 'bad'
                    : 'warn';
            const impactText =
              row.delta < 0
                ? `+${Math.abs(row.delta)} risk`
                : typeof row.cap === 'number'
                  ? `Floor >= ${100 - row.cap}`
                  : row.id === 'all_clear'
                    ? '+0 risk'
                    : '+0 risk (Exempt / Info)';

            return (
              <li key={row.id} className={s.ledgerItem}>
                <div className={s.ledgerBody}>
                  <strong>{row.label}</strong>
                  <p>{row.reason}</p>
                  <small>Source: {row.source}</small>
                </div>
                <div className={s.ledgerImpacts}>
                  <span className={s.ledgerImpact} data-tone={impactTone}>
                    {impactText}
                  </span>
                  {row.delta < 0 && typeof row.cap === 'number' && (
                    <span className={s.ledgerFloor}>Floor &gt;= {100 - row.cap}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <p className={s.advice}>
        This score audits public IP-layer signals only. To check browser WebRTC, DNS, or IPv6
        leaks, run the{' '}
        <Link href="/en/ip-leak-test" className={s.link}>
          IP leak test
        </Link>
        ; for four-gate RDAP broadband verification, open the{' '}
        <Link href="/en/residential-ip-check" className={s.link}>
          residential IP check
        </Link>
        .
      </p>

      <PrivateSummary tool="fraud-score" text={redactedSummary} en />
    </>
  );
}
