'use client';

import Link from 'next/link';
import { type CSSProperties } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText } from '@/components/purity/motion';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import { analyzeAnonymousCoverage } from '@/lib/muse/assessment';
import type { MuseFaviconProbeResult } from '@/lib/muse/probe';
import {
  MUSE_OPEN_REGIONS_SNAPSHOT_DATE,
  MUSE_OPEN_REGIONS_SOURCE_NOTE,
} from '@/lib/muse/regions';
import type { MuseAssessment, MuseTone } from '@/lib/muse/rules';
import type { LocalFingerprintSnapshot } from '@/lib/probes/fingerprint-profile';
import type { PurityExit, PurityView } from '@/lib/purity/view-model';
import { SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import type { summarizeLists } from '@/lib/tools/address';
import type {
  BrowserAuthenticitySignals,
  DnsLeakReport,
  IpReport,
  ResidentialEvaluationResult,
  WebRtcReport,
} from '@/types/ipqc';
import {
  evaluateBlacklistTone,
  evaluateEnvIntegrityTone,
  formatCountryLabel,
  formatDualIspLabel,
  formatGateReasonForReport,
  formatMuseFaviconProbe,
  formatMuseLineDetail,
  formatMuseRuleTitle,
  formatMuseZoneSummaryLine,
  formatNeighborSummary,
  formatResidentialVerdictLabel,
  GATE_NAMES_ZH,
  getMuseApplicableRuleDocs,
  isNeighborDataAvailable,
  maskCidr24,
  maskFreeText,
} from './muse-copy';
import ms from './muse-workbench.module.css';
import s from './tiktok-workbench.module.css';

const ENV_ICON: Record<MuseTone, string> = {
  ok: '✓',
  warn: '!',
  bad: '!',
  neutral: 'i',
};

function EnvCellBox({
  label,
  tone,
  pending,
  text,
}: {
  label: string;
  tone: MuseTone;
  pending: boolean;
  text: string;
}) {
  return (
    <div
      className={`qc-cell${!pending && tone === 'bad' ? ' is-bad' : !pending && tone === 'warn' ? ' is-warn' : ''}`}
    >
      <div className="qc-cell-t">
        <span
          className={`qc-ic ${pending ? 'is-spin' : TONE_CLASS[tone]}`}
          aria-hidden="true"
        >
          {pending ? '' : ENV_ICON[tone]}
        </span>
        <span>{label}</span>
      </div>
      <div className="qc-cell-b">{text}</div>
    </div>
  );
}

interface MuseEvidenceProps {
  mounted: boolean;
  isLookup: boolean;
  probesRunning: boolean;
  report: IpReport | null;
  zhView: PurityView | null;
  lists: ReturnType<typeof summarizeLists> | null;
  pblCount: number;
  assessment: MuseAssessment | null;
  maskIp: boolean;
  residentialResult: ResidentialEvaluationResult | null;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  needsRdap: boolean;
  rdapSupported?: boolean;
  checkingRdap: boolean;
  onVerifyRdap: () => void;
  onLookupIp: (ip: string) => void;
  // Self-mode local signals (strictly omitted in Lookup mode)
  webrtcData: WebRtcReport | null;
  dnsData: DnsLeakReport | null;
  museProbe: MuseFaviconProbeResult | null;
  browserTz: string | null;
  browserLang: string | null;
  clockSevere: boolean;
  clockDeltaMinutes: number | null;
  browserSignals: BrowserAuthenticitySignals | null;
  tamperDetected: boolean;
  tamperNotes: readonly string[];
  fpSnapshot: LocalFingerprintSnapshot | null;
  fpFailed: boolean;
  // Controlled accordions
  localOpen: boolean;
  onToggleLocal: () => void;
  evidenceOpen: boolean;
  onToggleEvidence: () => void;
  billOpen: boolean;
  onToggleBill: () => void;
}

export function MuseEvidence({
  mounted,
  isLookup,
  probesRunning,
  report,
  zhView,
  lists,
  pblCount,
  assessment,
  maskIp,
  residentialResult,
  dualIsp,
  needsRdap,
  rdapSupported = true,
  checkingRdap,
  onVerifyRdap,
  onLookupIp,
  webrtcData,
  dnsData,
  museProbe,
  browserTz,
  browserLang,
  clockSevere,
  clockDeltaMinutes,
  browserSignals,
  tamperDetected,
  tamperNotes,
  fpSnapshot,
  fpFailed,
  localOpen,
  onToggleLocal,
  evidenceOpen,
  onToggleEvidence,
  billOpen,
  onToggleBill,
}: MuseEvidenceProps) {
  if (!mounted) return null;

  const exits: PurityExit[] = zhView?.exits ?? [];
  const hasValidExits = !isLookup && exits.length > 0;
  const zhEnv = zhView?.env ?? [];
  const webrtcCell = zhEnv.find((c) => c.key === 'webrtc');
  const dnsCell = zhEnv.find((c) => c.key === 'dns');
  const ipv6Cell = zhEnv.find((c) => c.key === 'ipv6');
  const probeFormatted = formatMuseFaviconProbe(museProbe);

  const envIntegrity = evaluateEnvIntegrityTone({
    loaded: Boolean(fpSnapshot),
    failed: fpFailed,
    clockSevere,
    webdriver: Boolean(browserSignals?.webdriver),
    headlessCount: browserSignals?.headlessHints.length ?? 0,
    platformMismatch: browserSignals?.platformConsistency === 'mismatch',
    tamperDetected,
  });

  const resBadge = residentialResult ? formatResidentialVerdictLabel(residentialResult, false) : null;
  const dualBadge = formatDualIspLabel(dualIsp, false);
  const purityScore =
    report && !report.score.insufficientEvidence ? report.score.value : null;
  const riskScore = purityScore !== null ? 100 - purityScore : null;
  const fitScore = assessment?.score ?? null;

  const anonFact = zhView?.facts.find((f) => f.key === 'anonymizer');
  const hasVpnBackboneOnly = Boolean(
    report?.score.breakdown.some((b) => b.id === 'vpn_backbone_asn') &&
      report.flags.vpnLabelKind !== 'verified_exit',
  );
  const anonCoverage = report ? analyzeAnonymousCoverage(report) : null;
  const hasScoredAnonHit = Boolean(
    report &&
      (report.flags.isTor ||
        report.flags.isProxy ||
        report.flags.isVpn ||
        report.flags.isWarp ||
        report.flags.isResidentialProxy ||
        report.anonymousNetwork?.overallState === 'hit' ||
        report.externalConsensus?.sources.some((src) => src.status === 'hit')),
  );
  const hasHintOnlyAnon = Boolean(
    report &&
      (report.anonymousNetwork?.overallState === 'hint_only' ||
        report.anonymousNetwork?.rows.some((r) => r.state === 'hit' && !r.scored) ||
        Boolean(report.flags.avastel1d)),
  );
  const hasQuotaCoverage = Boolean(anonCoverage?.quotaExempted && anonCoverage.quotaExt > 0);
  const quotaCleanDisplay = !hasScoredAnonHit && !hasHintOnlyAnon && hasQuotaCoverage;
  const anonBaseText = maskFreeText(
    anonFact?.value ?? (report?.anonymousNetwork?.headline || '部分来源本次未查询'),
    maskIp,
  );
  const anonText =
    !hasScoredAnonHit && hasHintOnlyAnon && hasQuotaCoverage && anonCoverage
      ? `${anonBaseText}（${anonCoverage.answeredExt} 个在线源返回${anonCoverage.anyCached ? '，含有效期内缓存' : ''} · 另 ${anonCoverage.quotaExt} 源今日额度已满）`
      : quotaCleanDisplay && anonCoverage
        ? `离线与 ${anonCoverage.answeredExt} 个在线源未命中${anonCoverage.anyCached ? '（含有效期内缓存）' : ''} · 另 ${anonCoverage.quotaExt} 源今日额度已满`
        : hasVpnBackboneOnly && !/未核实出口/.test(anonBaseText)
          ? `${anonBaseText}（承载网段，未核实出口）`
          : anonBaseText;
  const anonTone: MuseTone = hasScoredAnonHit
    ? (anonFact?.tone ?? 'neutral')
    : hasHintOnlyAnon
      ? (anonFact?.tone ?? 'warn')
      : quotaCleanDisplay
        ? 'neutral'
        : (anonFact?.tone ?? 'neutral');

  const dnsblAnswered = lists
    ? lists.zones.filter((z) => z.status === 'clean' || z.status === 'listed').length
    : 0;
  const dnsblClean = lists ? lists.zones.filter((z) => z.status === 'clean').length : 0;
  const rawBlacklistTone = lists
    ? evaluateBlacklistTone({
        abuseListed: lists.abuseListed,
        answered: dnsblAnswered,
        policyNoticeCount: lists.policyNoticeCount,
        offlineHits: lists.offlineHits,
      })
    : 'neutral';
  const blacklistTone: MuseTone =
    lists && lists.offlineUnavailable > 0 && rawBlacklistTone === 'ok'
      ? 'neutral'
      : rawBlacklistTone;

  const webrtcPureCrossFamily = Boolean(
    assessment?.lines.some((l) => l.code === 'unproven' && l.observation.familyMismatch === 1),
  );
  const webrtcMixedCrossFamily = Boolean(
    assessment?.lines.some((l) => l.code === 'rtc' && l.observation.familyMismatch === 1),
  );
  const asnTraffic = report?.asnTraffic;
  const zoneLine = assessment ? formatMuseZoneSummaryLine(assessment) : null;
  const orgDisplay = report?.asn.org ? maskFreeText(report.asn.org, maskIp) : '';

  const localSummary = (() => {
    const parts = ['WebRTC', 'DNS', 'IPv6', 'muse.ai 静态探测'];
    if (envIntegrity.tone === 'bad' || envIntegrity.tone === 'warn') {
      parts.push(envIntegrity.summaryZh);
    }
    return parts.join(' · ');
  })();

  const openRegionStatus = (() => {
    if (!assessment) return { text: '等待地区核对', tone: 'neutral' as MuseTone };
    const exit = assessment.country.exit ?? '未知';
    if (assessment.country.exitInOpenSnapshot === true) {
      return {
        text: `${exit} 在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内`,
        tone: 'ok' as MuseTone,
      };
    }
    if (assessment.country.exitInOpenSnapshot === false) {
      return {
        text: `${exit} 不在 ${MUSE_OPEN_REGIONS_SNAPSHOT_DATE} 公开开放地区快照内`,
        tone: 'bad' as MuseTone,
      };
    }
    return {
      text:
        report?.geo.discrepancyLevel === 'country'
          ? '多地理库存在国家分歧，暂不判开放资格'
          : '定位国待核实，暂不判开放资格',
      tone: 'warn' as MuseTone,
    };
  })();

  const fitMode = assessment?.mode ?? 'lookup';
  const fitLines = assessment
    ? assessment.lines.filter(
        (l) =>
          l.disposition === 'counted' ||
          l.disposition === 'merged' ||
          l.disposition === 'exempt' ||
          l.disposition === 'unavailable' ||
          l.code === 'pbl' ||
          l.code === 'policy' ||
          l.code === 'museReachable' ||
          l.code === 'museSlow' ||
          l.code === 'museTimeout',
      )
    : [];
  const ruleDocs = getMuseApplicableRuleDocs(fitMode);
  const purityRows = (report?.score.breakdown ?? []).map((item, idx) => ({
    key: `${item.id}-${idx}`,
    label: maskFreeText(item.label, maskIp),
    reason: maskFreeText(item.reason, maskIp),
    source: item.source ? maskFreeText(item.source, maskIp) : item.source,
    delta: item.delta,
    cap: item.cap,
    tone: (item.delta < 0 ? 'bad' : item.cap !== undefined ? 'warn' : 'neutral') as MuseTone,
  }));
  const purityCap = report?.score.appliedCap ?? null;

  return (
    <>
      <section
        className={`qc-panel qc-rise ${s.evidencePanel}`}
        style={{ '--dl': '140ms' } as CSSProperties}
        aria-label="证据与评分"
      >
        <div className="qc-panel-h">
          <h2>证据与评分</h2>
          <span>点开逐项核对</span>
        </div>

        {/* Self-only local evidence drawer */}
        {!isLookup && (
          <div role="group" aria-label="本机证据">
            <button
              type="button"
              className="qc-acc-btn"
              aria-expanded={localOpen}
              aria-controls="ms-local-panel"
              onClick={onToggleLocal}
            >
              <span className={s.accSummaryText}>
                <b>本机证据</b>
                <span
                  className={
                    envIntegrity.tone === 'bad'
                      ? 'qc-bad'
                      : envIntegrity.tone === 'warn'
                        ? 'qc-warn'
                        : s.accMuted
                  }
                >
                  {localSummary}
                </span>
              </span>
              <span className={s.accToggle}>
                {localOpen ? '收起' : '展开'}
                <span className="qc-chev" aria-hidden="true">›</span>
              </span>
            </button>

            <div
              id="ms-local-panel"
              className="accordion-grid"
              data-open={localOpen ? 'true' : 'false'}
              inert={!localOpen}
            >
              <div className="accordion-inner">
                <div id="ms-route" tabIndex={-1} className={s.localSection}>
                  {(hasValidExits || probesRunning) && (
                    <div
                      className={`qc-exits ${s.inlineExits}`}
                      style={{ '--n': hasValidExits ? exits.length : 3 } as CSSProperties}
                      aria-label="出口一览"
                    >
                      <div className="qc-exits-h">出口一览</div>
                      {(hasValidExits
                        ? exits
                        : ([
                            { key: 'main', label: '国外网站', ip: null, display: null, note: '', tone: 'pending' },
                            { key: 'domestic', label: '国内网站', ip: null, display: null, note: '', tone: 'pending' },
                            { key: 'ipv6', label: 'IPv6', ip: null, display: null, note: '', tone: 'pending' },
                          ] as PurityExit[])
                      ).map((e) => (
                        <div
                          key={e.key}
                          className={`qc-exit${e.tone === 'bad' ? ' is-bad' : e.tone === 'pending' ? ' is-pending' : ''}`}
                        >
                          <span className="k">{e.label}</span>
                          <div className="qc-exit-v">
                            <b title={e.display ?? undefined}>
                              {e.flag ? (
                                <span className="qc-exit-flag" aria-hidden="true">
                                  {e.flag}
                                </span>
                              ) : null}
                              {e.display ? (
                                <ScrambleText key={`${e.key}:${maskIp ? 'm' : 'r'}:${e.display}`} text={e.display} />
                              ) : (
                                '探测中…'
                              )}
                            </b>
                            {e.meta ? (
                              <span className="qc-exit-meta" title={maskFreeText(e.meta, maskIp)}>
                                {maskFreeText(e.meta, maskIp)}
                              </span>
                            ) : null}
                          </div>
                          <span className="n">
                            {e.note ? <i>{maskFreeText(e.note, maskIp)}</i> : null}
                            {e.ip && e.key !== 'main' && e.key !== 'all' ? (
                              <button
                                type="button"
                                className="qc-lookup"
                                onClick={() => onLookupIp(e.ip as string)}
                              >
                                查这个
                              </button>
                            ) : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className={ms.probeNote}>
                    通过国内参照与海外参考站推断分流状态；实测 muse.ai 的 /cdn-cgi/trace 返回 HTTP 401，浏览器无法读取 muse.ai 服务端看到的真实 IP。
                  </p>

                  <div className={`qc-env ${s.inlineEnv}`}>
                    <EnvCellBox
                      label="WebRTC"
                      tone={
                        webrtcPureCrossFamily
                          ? 'neutral'
                          : webrtcMixedCrossFamily
                            ? 'bad'
                            : !webrtcCell || webrtcCell.tone === 'pending'
                              ? 'neutral'
                              : (webrtcCell.tone as MuseTone)
                      }
                      pending={
                        !webrtcPureCrossFamily &&
                        !webrtcMixedCrossFamily &&
                        (!webrtcCell || webrtcCell.tone === 'pending')
                      }
                      text={
                        webrtcPureCrossFamily
                          ? '国外 STUN 返回不同协议族地址，未与当前 HTTP 出口同族比对'
                          : webrtcMixedCrossFamily
                            ? '国外 STUN 同协议族地址与主出口不同（跨协议族候选不计分）'
                            : maskFreeText(
                                webrtcCell?.text ?? (probesRunning ? '探测中…' : '本次未检测'),
                                maskIp,
                              )
                      }
                    />
                    <EnvCellBox
                      label="DNS"
                      tone={!dnsCell || dnsCell.tone === 'pending' ? 'neutral' : (dnsCell.tone as MuseTone)}
                      pending={!dnsCell || dnsCell.tone === 'pending'}
                      text={maskFreeText(
                        dnsCell?.text ?? (probesRunning ? '探测中…' : '本次未检测'),
                        maskIp,
                      )}
                    />
                    <EnvCellBox
                      label="IPv6"
                      tone={!ipv6Cell || ipv6Cell.tone === 'pending' ? 'neutral' : (ipv6Cell.tone as MuseTone)}
                      pending={!ipv6Cell || ipv6Cell.tone === 'pending'}
                      text={maskFreeText(
                        ipv6Cell?.text ?? (probesRunning ? '探测中…' : '本次未检测'),
                        maskIp,
                      )}
                    />
                    <div id="ms-reach" tabIndex={-1} className={s.reachAnchor}>
                      <EnvCellBox
                        label="muse.ai 静态连通"
                        tone={probeFormatted.tone}
                        pending={museProbe?.status === 'probing'}
                        text={probeFormatted.text}
                      />
                    </div>
                  </div>
                </div>

                <div id="ms-region" tabIndex={-1} className={`qc-bill ${s.innerBill}`}>
                  <div className="qc-bill-row">
                    <span>开放地区快照核对</span>
                    <span className={`qc-mono ${TONE_CLASS[openRegionStatus.tone]}`}>
                      {openRegionStatus.text}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>时区对照依据</span>
                    <span className="qc-mono">{zoneLine ?? '暂未获取'}</span>
                  </div>
                  <div className="qc-bill-row">
                    <span>系统时区 / 语言</span>
                    <span className="qc-mono">
                      {[browserTz, browserLang].filter(Boolean).join(' · ') || '暂未读取'}
                    </span>
                  </div>
                  <p className={s.detailHint}>
                    {MUSE_OPEN_REGIONS_SOURCE_NOTE}；可在上方结果卡顶栏切换对照地区（免重测）。
                  </p>
                </div>

                <div id="ms-locale-panel" tabIndex={-1} className={`qc-bill ${s.innerBill}`}>
                  <div className="qc-bill-row">
                    <span>Date 与 Intl 时钟自洽</span>
                    <span className={`qc-mono ${clockSevere ? 'qc-bad' : 'qc-neu'}`}>
                      {clockDeltaMinutes === null
                        ? '本次未检测'
                        : clockSevere
                          ? `相差 ${clockDeltaMinutes} 分钟（异常）`
                          : `一致（差 ${clockDeltaMinutes} 分钟）`}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>navigator.webdriver</span>
                    <span className={`qc-mono ${browserSignals?.webdriver ? 'qc-bad' : 'qc-neu'}`}>
                      {!browserSignals
                        ? fpFailed ? '本次未检测' : '待读取'
                        : browserSignals.webdriver
                          ? 'true'
                          : 'false'}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>无头浏览器痕迹</span>
                    <span className={`qc-mono ${browserSignals?.headlessHints.length ? 'qc-warn' : 'qc-neu'}`}>
                      {!browserSignals
                        ? fpFailed ? '本次未检测' : '待读取'
                        : browserSignals.headlessHints.length > 0
                          ? browserSignals.headlessHints.join(', ')
                          : '未见异常'}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>系统平台一致性</span>
                    <span
                      className={`qc-mono ${browserSignals?.platformConsistency === 'mismatch' ? 'qc-warn' : 'qc-neu'}`}
                    >
                      {!browserSignals
                        ? fpFailed ? '本次未检测' : '待读取'
                        : browserSignals.platformConsistency === 'mismatch'
                          ? '不一致'
                          : browserSignals.platformConsistency === 'consistent'
                            ? '一致'
                            : '无法判断'}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>干净 iframe 原型校验</span>
                    <span className={`qc-mono ${tamperDetected ? 'qc-bad' : 'qc-neu'}`}>
                      {!fpSnapshot
                        ? fpFailed ? '本次未检测' : '待读取'
                        : tamperDetected
                          ? maskFreeText(tamperNotes[0] || '检测到差异', maskIp)
                          : '未见异常'}
                    </span>
                  </div>
                  {webrtcData?.candidates.length ? (
                    <div className="qc-bill-row">
                      <span>WebRTC 候选</span>
                      <span className="qc-mono">共 {webrtcData.candidates.length} 个候选</span>
                    </div>
                  ) : null}
                  {dnsData?.resolvers.length ? (
                    <div className="qc-bill-row">
                      <span>递归解析器</span>
                      <span className="qc-mono">{dnsData.resolvers.length} 个解析器</span>
                    </div>
                  ) : null}
                  <p className={s.detailHint}>
                    指纹仅本地计算（0 字节上传）。muse.ai/favicon.ico 带跨域允许头，仅测静态资源冷/复用连接耗时。{' '}
                    <Link href="/browser-fingerprint-test">完整指纹检测</Link>
                    {' · '}
                    <Link href="/dns-leak-test">DNS 详情</Link>
                    {' · '}
                    <Link href="/webrtc-leak-test">WebRTC 详情</Link>
                    {' · '}
                    <Link href="/ipv6-test">IPv6 详情</Link>
                    {' · '}
                    <Link href="/cli">Muse Code CLI 对比</Link>
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Shared Self & Lookup evidence */}
        <div className={s.accHeaderRow}>
          <button
            type="button"
            className="qc-acc-btn"
            aria-expanded={evidenceOpen}
            aria-controls="ms-evidence-panel"
            onClick={onToggleEvidence}
          >
            <span className={s.accSummaryText}>
              <b>住宅与网络证据</b>
              {report && resBadge ? (
                <span className={TONE_CLASS[resBadge.tone]}>
                  {resBadge.label} · {dualBadge.label}
                </span>
              ) : null}
            </span>
            <span className={s.accToggle}>
              {evidenceOpen ? '收起' : '展开'}
              <span className="qc-chev" aria-hidden="true">›</span>
            </span>
          </button>
          {needsRdap && rdapSupported && report && (
            <button
              type="button"
              className={`qc-mini ${s.rdapBtn}`}
              disabled={checkingRdap}
              onClick={onVerifyRdap}
            >
              {checkingRdap ? '补查中…' : '补查 RDAP'}
            </button>
          )}
        </div>

        <div
          id="ms-evidence-panel"
          className="accordion-grid"
          data-open={evidenceOpen ? 'true' : 'false'}
          inert={!evidenceOpen}
        >
          <div className="accordion-inner">
            {report && residentialResult && lists ? (
              <div className={`qc-bill ${s.innerBill}`}>
                <div id="ms-access" tabIndex={-1} className={s.anchorBlock}>
                  {Object.values(residentialResult.gates).map((gate, i) => {
                    const name = GATE_NAMES_ZH[i];
                    const reasonText = formatGateReasonForReport(gate, report, false);
                    const tone: MuseTone =
                      gate.status === 'pass' ? 'ok' : gate.status === 'fail' ? 'bad' : 'neutral';
                    return (
                      <div key={name} className="qc-bill-row">
                        <span>{name}</span>
                        <span className={`qc-mono ${TONE_CLASS[tone]}`}>{reasonText}</span>
                      </div>
                    );
                  })}
                  <div className="qc-bill-row">
                    <span>双 ISP 状态</span>
                    <span className={`qc-mono ${TONE_CLASS[dualBadge.tone]}`}>{dualBadge.label}</span>
                  </div>
                  <p className={s.detailHint}>
                    注：“双 ISP”并非官方认证，仅核对 ASN 与登记方是否同属宽带运营商，不代表独享。
                  </p>
                </div>

                <div id={isLookup ? 'ms-region' : undefined} tabIndex={isLookup ? -1 : undefined} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>开放地区快照</span>
                    <span className={`qc-mono ${TONE_CLASS[openRegionStatus.tone]}`}>
                      {openRegionStatus.text}
                    </span>
                  </div>
                </div>

                <div id="ms-origin" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>登记国 → 定位国</span>
                    <span className="qc-mono">
                      {formatCountryLabel(report.nativeCheck.registeredCountry, false)} →{' '}
                      {formatCountryLabel(report.nativeCheck.locatedCountry, false)}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>多库归属分歧</span>
                    <span
                      className={`qc-mono ${report.geo.discrepancyLevel === 'country' ? 'qc-bad' : 'qc-neu'}`}
                    >
                      {report.geo.sourceCount ?? 0} 库 ·{' '}
                      {report.geo.discrepancyLevel === 'country'
                        ? '国家分歧'
                        : report.geo.discrepancyLevel === 'city'
                          ? '城市差异'
                          : '一致或单源'}
                    </span>
                  </div>
                </div>

                <div id="ms-lists" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>代理 / VPN / Tor 标记</span>
                    <span className={`qc-mono ${TONE_CLASS[anonTone]}`}>{anonText}</span>
                  </div>
                  <div className="qc-bill-row">
                    <span>实时 DNSBL 与离线名单</span>
                    <span className={`qc-mono ${TONE_CLASS[blacklistTone]}`}>
                      {`${lists.abuseListed} 命中 · ${dnsblClean} 未命中 · ${lists.failed} 拒查/超时 · 策略提示 ${lists.policyNoticeCount}（+0${pblCount > 0 ? `，含 Spamhaus PBL ${pblCount}` : ''}）· 离线 ${lists.offlineHits}${lists.offlineUnavailable > 0 ? `（${lists.offlineUnavailable} 不可用）` : ''}`}
                    </span>
                  </div>
                  {pblCount > 0 && (
                    <p className={s.detailHint}>
                      Spamhaus PBL 等邮件策略名单仅作提示、计 0 扣分，不代表被 Meta Muse 拉黑。
                    </p>
                  )}
                </div>

                <div id="ms-neighbors" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>同网段邻居</span>
                    <span className="qc-mono">
                      {isNeighborDataAvailable(report) && report.neighbor.cidr24
                        ? `${maskCidr24(report.neighbor.cidr24, maskIp)} · `
                        : ''}
                      {formatNeighborSummary(report, false)}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>ASN 人机流量比</span>
                    <span className="qc-mono">
                      {asnTraffic &&
                      asnTraffic.humanRatio !== null &&
                      asnTraffic.botRatio !== null
                        ? `${Math.round(asnTraffic.humanRatio * 100)}% / ${Math.round(asnTraffic.botRatio * 100)}% (${asnTraffic.windowDays}d)`
                        : '未接入 / 暂不可用'}
                    </span>
                  </div>
                </div>

                <p className={s.detailHint}>
                  <Link href="/residential-ip-check">住宅核验详情</Link>
                  {' · '}
                  <Link href="/ip-blacklist-check">黑名单全表</Link>
                  {' · '}
                  <Link href="/native-ip-check">原生核验</Link>
                  {orgDisplay ? ` · ${orgDisplay}` : ''}
                </p>
              </div>
            ) : (
              <p className={s.detailHint}>等待 IP 报告返回后显示详细证据。</p>
            )}
          </div>
        </div>

        <button
          type="button"
          id="ms-bill"
          className={`qc-acc-btn ${s.billAnchor}`}
          aria-expanded={billOpen}
          aria-controls="ms-bill-panel"
          onClick={onToggleBill}
        >
          <span className={s.accSummaryText}>
            <b>两项评分</b>
            <span className={s.accMeta}>
              <span className={s.labelLong}>
                Muse 适配 {fitScore ?? '—'} · 通用 IP {purityScore ?? '—'}
              </span>
              <span className={s.labelShort}>
                场景 {fitScore ?? '—'} · 纯净度 {purityScore ?? '—'}
              </span>
            </span>
          </span>
          <span className={s.accToggle}>
            {billOpen ? '收起' : '展开'}
            <span className="qc-chev" aria-hidden="true">›</span>
          </span>
        </button>

        <div
          id="ms-bill-panel"
          className="accordion-grid"
          data-open={billOpen ? 'true' : 'false'}
          inert={!billOpen}
        >
          <div className="accordion-inner">
            <div className={s.dualLedger}>
              <div className={s.ledgerCol}>
                <div className={s.ledgerColHead}>
                  {fitMode === 'lookup' ? '代理验货 · Muse 核对规则' : '本机排查 · Muse 核对规则'}
                </div>
                <div className="qc-bill">
                  {assessment && assessment.status !== 'insufficient' && assessment.status !== 'pending' && (
                    <div className="qc-bill-row">
                      <span>规则起始分</span>
                      <span className="qc-mono">{assessment.base}</span>
                    </div>
                  )}
                  {fitLines.map((line, i) => {
                    const title = formatMuseRuleTitle(line.code);
                    const detail = maskFreeText(formatMuseLineDetail(line), maskIp);
                    const valueStr =
                      line.disposition === 'merged'
                        ? '合并'
                        : line.disposition === 'unavailable'
                          ? '待查'
                          : line.effectiveDelta === 0
                            ? '+0'
                            : String(line.effectiveDelta);
                    const toneClass =
                      line.disposition === 'counted' && line.effectiveDelta < 0
                        ? 'qc-bad'
                        : line.tone === 'warn'
                          ? 'qc-warn'
                          : 'qc-neu';
                    return (
                      <div key={`${line.code}-${i}`} className={`qc-bill-row ${s.ledgerRowRich}`}>
                        <div>
                          <div>{title}</div>
                          {detail && <div className={s.ledgerReason}>{detail}</div>}
                        </div>
                        <span className={`qc-mono ${toneClass} ${s.ledgerVal}`}>
                          {valueStr}
                          {line.disposition === 'counted' && line.cap !== null && (
                            <small className={s.capTag}>规则上限 {line.cap}</small>
                          )}
                        </span>
                      </div>
                    );
                  })}
                  {assessment && assessment.subtotal !== null && (
                    <div className="qc-bill-row">
                      <span>扣分小计</span>
                      <span className="qc-mono">{assessment.subtotal}</span>
                    </div>
                  )}
                  {assessment && assessment.ruleCap !== null && (
                    <div className="qc-bill-row">
                      <div>
                        {assessment.appliedCap !== null ? '生效上限' : '最低候选上限（未触发）'}
                      </div>
                      <span className={`qc-mono ${assessment.appliedCap !== null ? 'qc-warn' : 'qc-neu'}`}>
                        {assessment.appliedCap !== null
                          ? `≤ ${assessment.appliedCap}`
                          : `${assessment.ruleCap} (未触发)`}
                      </span>
                    </div>
                  )}
                  <div className="qc-bill-row is-total">
                    <span>Muse 场景适配结果</span>
                    <span className="qc-mono">
                      {assessment?.score !== null && assessment?.score !== undefined
                        ? assessment.score
                        : assessment?.status === 'partial'
                          ? '待补证 · 未出总分'
                          : '暂不评分'}
                    </span>
                  </div>
                </div>

                <details className={s.rulesDrawer}>
                  <summary>查看全部适用规则</summary>
                  <p className={s.detailHint}>
                    同组规则仅计最严一项，其余标为合并。出口不在开放地区快照内或与手选地区不符时，时区差合并计入地区项避免重复扣分；时钟矛盾或定位未确认时，时区差暂停扣分（+0）；muse.ai/favicon.ico 静态探测永远计 +0 不扣分。
                  </p>
                  <div className={s.rulesTable}>
                    {ruleDocs.map((row) => (
                      <div key={row.code} className={s.rulesRow}>
                        <span className={s.rulesGroup}>{row.group}</span>
                        <span>{row.rule}</span>
                        <span className="qc-mono">{row.impact}</span>
                      </div>
                    ))}
                  </div>
                </details>
              </div>

              <div className={s.ledgerCol}>
                <div className={s.ledgerColHead}>通用 IP 纯净度 · 原始报告</div>
                <div className="qc-bill">
                  <div className="qc-bill-row">
                    <span>起始基准分</span>
                    <span className="qc-mono">{SCORING_CONSTANTS.baseScore}</span>
                  </div>
                  {purityRows.map((row) => (
                    <div key={row.key} className={`qc-bill-row ${s.ledgerRowRich}`}>
                      <div>
                        <div>{row.label}</div>
                        {row.reason && <div className={s.ledgerReason}>{row.reason}</div>}
                        {row.source && <div className={s.ledgerSource}>{row.source}</div>}
                      </div>
                      <span className={`qc-mono ${TONE_CLASS[row.tone]} ${s.ledgerVal}`}>
                        {row.delta === 0 ? '+0' : row.delta}
                        {row.cap !== undefined && (
                          <small className={s.capTag}>规则上限 {row.cap}</small>
                        )}
                      </span>
                    </div>
                  ))}
                  {purityCap !== null && (
                    <div className="qc-bill-row">
                      <div>
                        <div>实际生效硬上限</div>
                        {purityCap.reason && (
                          <div className={s.ledgerReason}>
                            {maskFreeText(purityCap.reason, maskIp)}
                          </div>
                        )}
                      </div>
                      <span className="qc-mono qc-warn">≤ {purityCap.cap}</span>
                    </div>
                  )}
                  <div className="qc-bill-row is-total">
                    <span>纯净度 / 换算风险</span>
                    <span className="qc-mono">
                      {purityScore !== null ? `${purityScore} / ${riskScore}` : '证据不足'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
            <p className={s.detailHint}>
              不同检测站分别侧重注册归属、历史黑名单或商业回连遥测，总分差异属常见现象，建议以具体命中项为准。
            </p>
          </div>
        </div>
      </section>

      <p className={s.guideBoundaryNote}>
        仅基于当前出口 IP 与浏览器环境客观信号，不代表 Waitlist 放行或账号安全结论。
      </p>
    </>
  );
}
