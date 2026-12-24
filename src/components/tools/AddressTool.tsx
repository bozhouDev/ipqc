'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import {
  addressReport,
  checkResidential,
  countryResult,
  publicAddress,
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
import { Fact, Finding, PrivateSummary, Retry, type Tone } from './Controls';
import s from './tools.module.css';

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
      <div className={s.toolbar}>
        <span>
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
              {en ? ' ' : '　'}
              <strong>{formatDisplayIp(report.ip, hidden)}</strong>{' '}
              <button type="button" className={s.link} onClick={() => setHidden(!hidden)}>
                {en ? (hidden ? 'Show' : 'Hide') : hidden ? '显示' : '打码'}
              </button>
            </>
          )}
        </span>
        {target && (
          <button type="button" className={s.link} onClick={() => inspect(null)}>
            {en ? 'Check my IP' : '检测本机'}
          </button>
        )}
        <Retry busy={busy} en={en} onClick={() => inspect(target, true)} />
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
          {report.dataFreshness.degraded && (
            <p className={s.caution}>
              {en
                ? 'Some online sources are unavailable.'
                : '部分在线数据不可用。缺失项无法作为通过依据。'}
            </p>
          )}
          {id.endsWith('residential-ip-check') ? (
            <Residential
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
        <nav className={s.toolbar} aria-label="相关地址查询">
          <span>{target && report ? '用此地址继续查' : '其他地址工具'}</span>
          {tools[id].related.filter((slug) => tools[slug].group === 'address').map((slug) => (
            <Link
              key={slug}
              className={s.link}
              prefetch={false}
              href={
                target && report && !effectiveMaskIp
                  ? `/${slug}?ip=${encodeURIComponent(report.ip)}`
                  : '/' + slug
              }
              onClick={() => {
                trackEvent('tool_action', {
                  tool: slug,
                  action: 'related',
                  from: resolveAnalyticsPage('/' + id),
                });
                if (target && report && effectiveMaskIp) {
                  ui?.requestInPageLookup(report.ip, '/' + slug);
                }
              }}
            >
              {id === 'residential-ip-check' && slug === 'native-ip-check'
                ? '登记地和定位一致吗？'
                : tools[slug].name}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}

// 脱敏验收单与页面共用固定短句，不把登记原文、主机名或地址写进复制内容。
const residentialReasons: Record<string, { zh: string; en: string; detail?: string; detailEn?: string }> = {
  unknown_network: { zh: '网络资料不足', en: 'Network role unavailable' },
  registry_not_queried: { zh: '待补查注册局', en: 'Registry lookup pending' },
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
  en,
  onRdapStateChange,
}: {
  report: IpReport;
  en: boolean;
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
  const result = checkResidential(report, registry);
  const gates = Object.values(result.gates);
  const conflict = result.failedGates.length > 0;
  const unknown = !conflict && result.unknownGates.length > 0;
  const backboneOnly =
    result.gates.networkAttribution.reasonCode === 'backbone_transit' && result.failedGates.length === 1;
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
  const advice = backboneOnly
    ? en
      ? 'The score measures IP reputation. To verify residential service, ask the provider for a record linking this address or subnet to a home broadband plan.'
      : '纯净度反映 IP 信誉。如需确认住宅接入，可请运营商提供能把该 IP 或子网段对应到家庭宽带业务的分配记录。'
    : en
      ? 'Ask the provider for the access type and allocation evidence. An IP cannot prove exclusive use.'
      : '请商家核对接入类型和网段分配依据。仅凭这个 IP 无法证明独享或具体装机地点。';
  const names = en
    ? ['Network role', 'Allocation', 'Registry record', 'Reverse DNS']
    : ['网络角色', '网段归属', '登记内容', '反向解析'];
  const status = en
    ? { pass: 'Supports', fail: 'Conflicts', unknown: 'Unknown' }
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
      value: reason ? (en ? reason.en : reason.zh) : status[gate.status],
      detail: en ? reason?.detailEn ?? enDetails[i] : reason?.detail ?? gate.summary,
    };
  });
  const summary = [
    en ? 'IPQC · Residential check' : 'IPQC · 住宅验收单',
    title,
    ...(backboneOnly ? [reputation] : []),
    ...rows.map((row) => row.label + ' · ' + row.value),
    advice,
    en ? 'https://ipqc.cc/en/residential-ip-check' : 'https://ipqc.cc/residential-ip-check',
  ].join('\n');
  return (
    <>
      <Finding title={title} tone={backboneOnly || unknown ? 'muted' : conflict ? 'warn' : 'good'}>
        {backboneOnly && (
          <>
            <strong className={s.reputation} data-grade={score.grade}>{reputation}</strong>
            <br />
          </>
        )}
        {report.asn.asn && 'AS' + report.asn.asn + ' · '}
        {report.asn.org || '—'}
        {!backboneOnly && <>{en ? ' · Reputation ' : '　纯净度 '}{score.value ?? '—'} / 100</>}
      </Finding>
      <dl>
        {rows.map((g) => (
          <Fact
            key={g.gate}
            label={g.label}
            tone={g.status === 'pass' ? 'good' : g.status === 'fail' && !backboneOnly ? 'warn' : 'muted'}
            detail={g.detail}
          >
            {g.value}
          </Fact>
        ))}
      </dl>
      {(registry ?? report.registry)?.status !== 'ok' && (
        <div className={s.inset}>
          <p>
            {en
              ? 'Optional lookup sends this IP directly to its official registry. An unavailable response stays unknown.'
              : '可从浏览器直连对应注册局补查。注册局会收到查询 IP，未响应的项目仍保留为未确认。'}
          </p>
          <button type="button" className={s.secondary} disabled={checking} onClick={verify}>
            {en
              ? checking
                ? 'Checking…'
                : 'Check public registry'
              : checking
                ? '正在核对…'
                : '补查注册局'}
          </button>
          {registry && !checking && (
            <p role="status">{en ? 'Registry unavailable.' : '未取得有效登记记录，可稍后重试。'}</p>
          )}
        </div>
      )}
      <p className={s.advice}>{advice}</p>
      <PrivateSummary tool="residential" text={summary} en={en} />
    </>
  );
}

function Native({ report }: { report: IpReport }) {
  const title = countryResult(report);
  const n = report.nativeCheck;
  const note = '登记地和使用地是两种记录。即使同国，也不能单独证明原生或住宅接入。';
  return (
    <>
      <Finding title={title}>{note}</Finding>
      <dl>
        <Fact label="注册记录" detail={n.source}>
          {n.registeredCountry ?? '未知'}
        </Fact>
        {report.geo.sources.map((geo, i) => (
          <Fact
            key={i}
            label={geo.source}
            tone={
              geo.countryCode && n.registeredCountry && geo.countryCode !== n.registeredCountry
                ? 'warn'
                : undefined
            }
          >
            {[geo.countryCode, geo.region, geo.city].filter(Boolean).join(' · ') || '缺少定位'}
          </Fact>
        ))}
        <Fact label="网络归属">
          {report.asn.org || '未知'} · {report.ipTypeLabel}
        </Fact>
      </dl>
      <PrivateSummary
        tool="native"
        text={['IPQC · 登记地核对', title, note, 'https://ipqc.cc/native-ip-check'].join('\n')}
      />
    </>
  );
}

function Reputation({ report, vps, en = false }: { report: IpReport; vps: boolean; en?: boolean }) {
  const { zones, listed, answered, failed, offline, offlineHits, text } = summarizeLists(report, en);
  const [hitsOnly, setHitsOnly] = useState(false);
  const matches = listed + offlineHits;
  const title = en
    ? matches
      ? `${matches} ${matches === 1 ? 'listing requires' : 'listings require'} review`
      : !answered
        ? 'No valid live DNSBL responses received'
        : 'No listings found in responding lists'
    : matches
      ? `有 ${matches} 项名单记录需要核对`
      : !answered
        ? '实时名单未取得有效回复'
        : '已响应的名单中未见命中';
  const n = report.neighbor;
  const neighbor =
    report.version === 4 && n.level !== 'unknown' && n.cidr24
      ? `同段 256 个地址有 ${n.flaggedCount} 个被标记`
      : '缺少可比的 IPv4 网段数据';
  return (
    <>
      <Finding title={title} tone={matches ? 'warn' : answered && !failed ? 'good' : 'muted'}>
        {text}
        {failed > 0 &&
          (en
            ? ` ${failed} ${failed === 1 ? 'lookup' : 'lookups'} failed or refused.`
            : `另有 ${failed} 项查询失败或被拒绝。`)}
      </Finding>
      {vps && (
        <dl>
          <Fact label="交付网络" detail={report.asn.org}>
            {report.flags.cloudProvider || report.ipTypeLabel}
          </Fact>
          <Fact label="定位与登记" detail={countryResult(report)}>
            {[report.geo.primary.countryCode, report.geo.primary.city]
              .filter(Boolean)
              .join(' · ') || '缺少定位'}
          </Fact>
          <Fact label="网段背景" detail="邻居有记录不代表本机有相同记录。">
            {neighbor}
          </Fact>
          <Fact label="反向解析">
            {report.ptr?.status === 'found' ? '存在 PTR 记录' : '未确认 PTR 记录'}
          </Fact>
        </dl>
      )}
      <div className={s.toolbar}>
        <strong>{en ? 'Blacklist breakdown' : '黑名单明细'}</strong>
        <label>
          <input
            type="checkbox"
            checked={hitsOnly}
            onChange={(e) => setHitsOnly(e.target.checked)}
          />{' '}
          {en ? 'Listed only' : '只看命中'}
        </label>
      </div>
      <dl>
        {zones
          .filter((z) => !hitsOnly || z.status === 'listed')
          .map((z) => (
            <Fact
              key={z.zoneId}
              label={z.name}
              tone={z.status === 'listed' ? 'warn' : z.status === 'clean' ? 'good' : 'muted'}
              detail={
                en
                  ? z.status === 'listed'
                    ? formatDnsblMeaningEn(z)
                    : z.status === 'refused' || z.status === 'error'
                      ? 'Lookup failed; not counted as clean'
                      : null
                  : z.status === 'listed'
                    ? z.category === 'mail_policy'
                      ? '邮件策略记录，单独核对用途'
                      : z.meaning
                    : null
              }
            >
              {
                (en
                  ? {
                      listed: 'Listed',
                      clean: 'Not listed',
                      refused: 'Refused',
                      error: 'No valid reply',
                      unsupported: 'Not applicable',
                    }
                  : {
                      listed: '命中',
                      clean: '未命中',
                      refused: '拒绝查询',
                      error: '无有效回复',
                      unsupported: '不适用',
                    })[z.status]
              }
            </Fact>
          ))}
        {offline
          .filter(([, hit]) => !hitsOnly || hit)
          .map(([name, hit]) => (
            <Fact key={name} label={name} tone={hit ? 'warn' : 'muted'}>
              {en
                ? hit == null
                  ? 'Unavailable'
                  : hit
                    ? 'Listed'
                    : 'Not listed'
                : hit == null
                  ? '暂无数据'
                  : hit
                    ? '命中'
                    : '未命中'}{' '}
              · {en ? 'Offline' : '离线'}
            </Fact>
          ))}
      </dl>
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
        text={(en
          ? [
              'IPQC · Blacklist summary',
              title,
              text,
              ...(failed > 0
                ? [`${failed} ${failed === 1 ? 'lookup' : 'lookups'} failed or refused.`]
                : []),
              'https://ipqc.cc/en/ip-blacklist-check',
            ]
          : [
              vps ? 'IPQC · VPS 验收单' : 'IPQC · 黑名单摘要',
              title,
              text,
              ...(vps ? [countryResult(report), neighbor] : []),
              'https://ipqc.cc/' + (vps ? 'vps-ip-check' : 'ip-blacklist-check'),
            ]
        ).join('\n')}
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
  const lookupState: FullScanState = {
    mode: 'lookup',
    targetIp: report.ip,
    phase: 'complete',
    progress: 100,
    whoami: null,
    ipReport: report,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: '',
    historyDiff: null,
    feedbackToken: null,
    startedAt: report.queriedAt,
    completedAt: report.queriedAt,
  };
  const view = buildEnPurityView(lookupState, report, { maskIp });
  const { listed, answered, failed, offlineHits } = summarizeLists(report, true);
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
  const pblNoticeListed = view.dnsblRows.some(
    (z) => z.statusLabel === 'Policy Notice',
  );

  const locationParts = [
    countryCodeToEnName(report.geo.primary.countryCode),
    report.geo.primary.city || report.geo.primary.region,
  ].filter(Boolean);
  const locationDisplay = locationParts.length > 0 ? locationParts.join(' · ') : 'Unknown';
  const asnDisplay = [
    report.asn.asn ? `AS${report.asn.asn}` : null,
    report.asn.org,
  ]
    .filter(Boolean)
    .join(' · ');

  const blacklistValue =
    listed + offlineHits > 0
      ? `${listed} live listed · ${offlineHits} offline · ${answered} answered`
      : answered > 0
        ? `0 listed · ${answered} live answered${failed > 0 ? ` · ${failed} failed` : ''}`
        : `0 live replies${failed > 0 ? ` (${failed} failed)` : ''} · ${offlineHits} offline`;
  const blacklistDetail =
    pblNoticeListed && listed === 0
      ? 'Spamhaus PBL dynamic mail-policy notice present (+0 risk penalty).'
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
    `Blacklists: ${answered} live answered, ${listed} listed, ${failed} failed, ${offlineHits} offline listed`,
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
          tone={listed + offlineHits > 0 ? 'warn' : answered > 0 && failed === 0 ? 'good' : 'muted'}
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
