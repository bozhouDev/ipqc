'use client';

import Link from 'next/link';
import { type CSSProperties } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText } from '@/components/purity/motion';
import type { EnPurityView } from '@/lib/en/purity-en-view';
import type { LocalFingerprintSnapshot } from '@/lib/probes/fingerprint-profile';
import type { PurityExit, PurityView } from '@/lib/purity/view-model';
import { analyzeAnonymousCoverage } from '@/lib/tiktok/assessment';
import type { Assessment } from '@/lib/tiktok/rules';
import { summarizeLists } from '@/lib/tools/address';
import type {
  BrowserAuthenticitySignals,
  DnsLeakReport,
  EgressEndpointResult,
  IpReport,
  ResidentialEvaluationResult,
  WebRtcReport,
} from '@/types/ipqc';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import { sanitizeEnOrg } from './AddressTool';
import {
  formatZoneSummaryLine,
} from './tiktok-copy';
import { TikTokLedger } from './TikTokLedger';
import {
  evaluateBlacklistTone,
  evaluateEnvIntegrityTone,
  formatCountryLabel,
  formatDualIspLabel,
  formatGateReasonForReport,
  formatNeighborSummary,
  formatResidentialVerdictLabel,
  formatTiktokProbe,
  GATE_NAMES_EN,
  GATE_NAMES_ZH,
  isNeighborDataAvailable,
  maskCidr24,
  maskFreeText,
  type Tone,
} from './tiktok-view';
import s from './tiktok-workbench.module.css';

const ENV_ICON: Record<Tone, string> = {
  ok: '✓',
  warn: '!',
  bad: '!',
  neutral: 'i',
};

interface TikTokEvidenceProps {
  en: boolean;
  mounted: boolean;
  isLookup: boolean;
  probesRunning: boolean;
  report: IpReport | null;
  zhView: PurityView | null;
  enView: EnPurityView | null;
  lists: ReturnType<typeof summarizeLists> | null;
  pblCount: number;
  assessment: Assessment | null;
  maskIp: boolean;
  residentialResult: ResidentialEvaluationResult | null;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  needsRdap: boolean;
  rdapSupported?: boolean;
  checkingRdap: boolean;
  onVerifyRdap: () => void;
  onLookupIp: (ip: string) => void;
  // Self-mode local signals
  webrtcData: WebRtcReport | null;
  dnsData: DnsLeakReport | null;
  tiktokEp: EgressEndpointResult | undefined;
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

function EnvCellBox({
  label,
  tone,
  pending,
  text,
}: {
  label: string;
  tone: Tone;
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

export function TikTokEvidence({
  en,
  mounted,
  isLookup,
  probesRunning,
  report,
  zhView,
  enView,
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
  tiktokEp,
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
}: TikTokEvidenceProps) {
  if (!mounted) return null;

  const exits: Array<{
    key: string;
    label: string;
    ip: string | null;
    display: string | null;
    note: string;
    tone: 'normal' | 'bad' | 'pending';
    flag?: string | null;
    meta?: string | null;
  }> = en ? (enView?.exits ?? []) : (zhView?.exits ?? []);
  const hasValidExits = !isLookup && exits.length > 0;

  const zhEnv = zhView?.env ?? [];
  const enEnv = enView?.leakCards ?? [];
  const webrtcCell = en
    ? enEnv.find((c) => c.key === 'webrtc')
    : zhEnv.find((c) => c.key === 'webrtc');
  const dnsCell = en
    ? enEnv.find((c) => c.key === 'dns')
    : zhEnv.find((c) => c.key === 'dns');
  const ipv6Cell = en
    ? enEnv.find((c) => c.key === 'ipv6')
    : zhEnv.find((c) => c.key === 'ipv6');
  const tiktokProbe = formatTiktokProbe(tiktokEp, en, probesRunning);

  const envIntegrity = evaluateEnvIntegrityTone({
    loaded: Boolean(fpSnapshot),
    failed: fpFailed,
    clockSevere,
    webdriver: Boolean(browserSignals?.webdriver),
    headlessCount: browserSignals?.headlessHints.length ?? 0,
    platformMismatch: browserSignals?.platformConsistency === 'mismatch',
    tamperDetected,
  });

  const resBadge = residentialResult ? formatResidentialVerdictLabel(residentialResult, en) : null;
  const dualBadge = formatDualIspLabel(dualIsp, en);
  const purityScore =
    report && !report.score.insufficientEvidence ? report.score.value : null;
  const fitScore = assessment?.score ?? null;

  const anonFact = en
    ? enView?.facts.find((f) => f.key === 'anonymizer')
    : zhView?.facts.find((f) => f.key === 'anonymizer');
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
        report.externalConsensus?.sources.some((s) => s.status === 'hit')),
  );
  const hasHintOnlyAnon = Boolean(
    report &&
      (report.anonymousNetwork?.overallState === 'hint_only' ||
        report.anonymousNetwork?.rows.some((r) => r.state === 'hit' && !r.scored) ||
        Boolean(report.flags.avastel1d)),
  );
  const hasQuotaCoverage = Boolean(
    anonCoverage?.quotaExempted && anonCoverage.quotaExt > 0,
  );
  const quotaCleanDisplay = !hasScoredAnonHit && !hasHintOnlyAnon && hasQuotaCoverage;
  const anonBaseText = maskFreeText(
    anonFact?.value ??
      (en ? enView?.anonHeadline ?? 'Unavailable' : report?.anonymousNetwork?.headline || '部分来源本次未查询'),
    maskIp,
  );
  const anonText = !hasScoredAnonHit && hasHintOnlyAnon && hasQuotaCoverage && anonCoverage
    ? en
      ? `${anonBaseText} (${anonCoverage.answeredExt} online ${anonCoverage.answeredExt === 1 ? 'source' : 'sources'} replied${anonCoverage.anyCached ? ', incl. active cache' : ''} · ${anonCoverage.quotaExt} at daily quota)`
      : `${anonBaseText}（${anonCoverage.answeredExt} 个在线源返回${anonCoverage.anyCached ? '，含有效期内缓存' : ''} · 另 ${anonCoverage.quotaExt} 源今日额度已满）`
    : quotaCleanDisplay && anonCoverage
      ? en
        ? `Offline + ${anonCoverage.answeredExt} online ${anonCoverage.answeredExt === 1 ? 'source' : 'sources'} clean${anonCoverage.anyCached ? ' (incl. active cache)' : ''} · ${anonCoverage.quotaExt} at daily quota`
        : `离线与 ${anonCoverage.answeredExt} 个在线源未命中${anonCoverage.anyCached ? '（含有效期内缓存）' : ''} · 另 ${anonCoverage.quotaExt} 源今日额度已满`
      : hasVpnBackboneOnly && !/未核实出口|exit unverified/i.test(anonBaseText)
        ? en
          ? `${anonBaseText} (hosting ASN; exit unverified)`
          : `${anonBaseText}（承载网段，未核实出口）`
        : anonBaseText;
  const anonTone: Tone = hasScoredAnonHit
    ? anonFact ? anonFact.tone : 'neutral'
    : hasHintOnlyAnon
      ? anonFact?.tone ?? 'warn'
      : quotaCleanDisplay
        ? 'neutral'
        : anonFact ? anonFact.tone : 'neutral';

  const dnsblAnswered = lists ? lists.zones.filter((z) => z.status === 'clean' || z.status === 'listed').length : 0;
  const dnsblClean = lists ? lists.zones.filter((z) => z.status === 'clean').length : 0;
  const rawBlacklistTone = lists
    ? evaluateBlacklistTone({
        abuseListed: lists.abuseListed,
        answered: dnsblAnswered,
        policyNoticeCount: lists.policyNoticeCount,
        offlineHits: lists.offlineHits,
      })
    : 'neutral';
  const blacklistTone: Tone =
    lists && lists.offlineUnavailable > 0 && rawBlacklistTone === 'ok'
      ? 'neutral'
      : rawBlacklistTone;
  const webrtcPureCrossFamily = Boolean(
    assessment?.lines.some((l) => l.code === 'unproven' && l.observation.familyMismatch === 1),
  );
  const webrtcMixedCrossFamily = Boolean(
    assessment?.lines.some((l) => l.code === 'rtc' && l.observation.familyMismatch === 1),
  );
  const hasPblNotice = pblCount > 0;
  const asnTraffic = report?.asnTraffic;
  const zoneLine = assessment ? formatZoneSummaryLine(assessment, en) : null;

  const orgDisplay = (() => {
    if (!report?.asn.org) return '';
    const cleaned = en ? sanitizeEnOrg(report.asn.org) : report.asn.org;
    return cleaned ? maskFreeText(cleaned, maskIp) : '';
  })();

  const localSummary = (() => {
    const parts = ['WebRTC', 'DNS', 'IPv6', en ? 'Static check' : '静态请求'];
    if (envIntegrity.tone === 'bad' || envIntegrity.tone === 'warn') {
      parts.push(en ? envIntegrity.summaryEn : envIntegrity.summaryZh);
    }
    return parts.join(' · ');
  })();

  return (
    <>
      <section
        className={`qc-panel qc-rise ${s.evidencePanel}`}
        style={{ '--dl': '140ms' } as CSSProperties}
        aria-label={en ? 'Evidence and score breakdown' : '证据与评分'}
      >
        <div className="qc-panel-h">
          <h2>{en ? 'Evidence & scoring' : '证据与评分'}</h2>
          <span>{en ? 'Open a row to verify' : '点开逐项核对'}</span>
        </div>
      {/* Block CD (Self only): local evidence row */}
      {!isLookup && (
        <div role="group" aria-label={en ? 'Local evidence' : '本机证据'}>
          <button
            type="button"
            className="qc-acc-btn"
            aria-expanded={localOpen}
            aria-controls="tk-local-panel"
            onClick={onToggleLocal}
          >
            <span className={s.accSummaryText}>
              <b>{en ? 'Local evidence' : '本机证据'}</b>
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
              {en ? (localOpen ? 'Hide' : 'Expand') : localOpen ? '收起' : '展开'}
              <span className="qc-chev" aria-hidden="true">›</span>
            </span>
          </button>

          <div
            id="tk-local-panel"
            className="accordion-grid"
            data-open={localOpen ? 'true' : 'false'}
            inert={!localOpen}
          >
            <div className="accordion-inner">
              <div id="tk-route" tabIndex={-1} className={s.localSection}>
                {(hasValidExits || probesRunning) && (
                  <div
                    className={`qc-exits ${s.inlineExits}`}
                    style={{ '--n': hasValidExits ? exits.length : 3 } as CSSProperties}
                    aria-label={en ? 'Exit overview' : '出口一览'}
                  >
                    <div className="qc-exits-h">{en ? 'Exits' : '出口一览'}</div>
                    {(hasValidExits
                      ? exits
                      : ([
                          { key: 'main', label: en ? 'Global' : '国外网站', ip: null, display: null, note: '', tone: 'pending' },
                          { key: 'domestic', label: en ? 'Domestic' : '国内网站', ip: null, display: null, note: '', tone: 'pending' },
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
                              en ? 'Probing…' : '探测中…'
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
                              {en ? 'Check' : '查这个'}
                            </button>
                          ) : null}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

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
                            : (webrtcCell.tone as Tone)
                    }
                    pending={
                      !webrtcPureCrossFamily &&
                      !webrtcMixedCrossFamily &&
                      (!webrtcCell || webrtcCell.tone === 'pending')
                    }
                    text={
                      webrtcPureCrossFamily
                        ? en
                          ? 'Global STUN returned another IP family (not comparable with HTTP exit)'
                          : '国外 STUN 返回不同协议族地址，未与当前 HTTP 出口同族比对'
                        : webrtcMixedCrossFamily
                          ? en
                            ? 'Same-family global STUN IP differs from HTTP exit (cross-family candidate excluded from penalty)'
                            : '国外 STUN 同协议族地址与主出口不同（跨协议族候选不计分）'
                          : maskFreeText(
                              en
                                ? (enEnv.find((c) => c.key === 'webrtc')?.value ?? (probesRunning ? 'Probing…' : 'Not checked'))
                                : (zhEnv.find((c) => c.key === 'webrtc')?.text ?? (probesRunning ? '探测中…' : '本次未检测')),
                              maskIp,
                            )
                    }
                  />
                  <EnvCellBox
                    label="DNS"
                    tone={!dnsCell || dnsCell.tone === 'pending' ? 'neutral' : (dnsCell.tone as Tone)}
                    pending={!dnsCell || dnsCell.tone === 'pending'}
                    text={maskFreeText(
                      en
                        ? (enEnv.find((c) => c.key === 'dns')?.value ?? (probesRunning ? 'Probing…' : 'Not checked'))
                        : (zhEnv.find((c) => c.key === 'dns')?.text ?? (probesRunning ? '探测中…' : '本次未检测')),
                      maskIp,
                    )}
                  />
                  <EnvCellBox
                    label="IPv6"
                    tone={!ipv6Cell || ipv6Cell.tone === 'pending' ? 'neutral' : (ipv6Cell.tone as Tone)}
                    pending={!ipv6Cell || ipv6Cell.tone === 'pending'}
                    text={maskFreeText(
                      en
                        ? (enEnv.find((c) => c.key === 'ipv6')?.value ?? (probesRunning ? 'Probing…' : 'Not checked'))
                        : (zhEnv.find((c) => c.key === 'ipv6')?.text ?? (probesRunning ? '探测中…' : '本次未检测')),
                      maskIp,
                    )}
                  />
                  <div id="tk-reach" tabIndex={-1} className={s.reachAnchor}>
                    <EnvCellBox
                      label={en ? 'Static reachability' : 'TikTok 静态连通'}
                      tone={tiktokProbe.tone}
                      pending={probesRunning && !tiktokEp}
                      text={maskFreeText(tiktokProbe.text, maskIp)}
                    />
                  </div>
                </div>
              </div>

              <div id="tk-market" tabIndex={-1} className={`qc-bill ${s.innerBill}`}>
                <div className="qc-bill-row">
                  <span>{en ? 'Market & time zone basis' : '市场与时区依据'}</span>
                  <span className="qc-mono">{zoneLine ?? (en ? 'Unavailable' : '暂未获取')}</span>
                </div>
                <div className="qc-bill-row">
                  <span>{en ? 'Browser timezone / language' : '系统时区 / 语言'}</span>
                  <span className="qc-mono">
                    {[browserTz, browserLang].filter(Boolean).join(' · ') ||
                      (en ? 'Unavailable' : '暂未读取')}
                  </span>
                </div>
                {assessment?.mode === 'self' && assessment.market.kind === 'auto' && (
                  <p className={s.detailHint}>
                    {en
                      ? 'Using the exit country as baseline. Change target market at the top of the card above.'
                      : '当前自动按出口国对照，可在上方结果卡顶栏切换目标市场。'}
                  </p>
                )}
              </div>

              <div id="tk-locale-panel" tabIndex={-1} className={`qc-bill ${s.innerBill}`}>
                <div className="qc-bill-row">
                  <span>{en ? 'Date vs Intl clock' : 'Date 与 Intl 时钟自洽'}</span>
                  <span className={`qc-mono ${clockSevere ? 'qc-bad' : 'qc-neu'}`}>
                    {clockDeltaMinutes === null
                      ? en ? 'Not checked' : '本次未检测'
                      : clockSevere
                        ? en ? `Gap ${clockDeltaMinutes}m (>15m)` : `相差 ${clockDeltaMinutes} 分钟（异常）`
                        : en ? `Aligned (${clockDeltaMinutes}m)` : `一致（差 ${clockDeltaMinutes} 分钟）`}
                  </span>
                </div>
                <div className="qc-bill-row">
                  <span>navigator.webdriver</span>
                  <span className={`qc-mono ${browserSignals?.webdriver ? 'qc-bad' : 'qc-neu'}`}>
                    {!browserSignals
                      ? fpFailed ? (en ? 'Not checked' : '本次未检测') : (en ? 'Pending' : '待读取')
                      : browserSignals.webdriver
                        ? 'true'
                        : 'false'}
                  </span>
                </div>
                <div className="qc-bill-row">
                  <span>{en ? 'Headless hints' : '无头浏览器痕迹'}</span>
                  <span className={`qc-mono ${browserSignals?.headlessHints.length ? 'qc-warn' : 'qc-neu'}`}>
                    {!browserSignals
                      ? fpFailed ? (en ? 'Not checked' : '本次未检测') : (en ? 'Pending' : '待读取')
                      : browserSignals.headlessHints.length > 0
                        ? browserSignals.headlessHints.join(', ')
                        : en ? 'None observed' : '未见异常'}
                  </span>
                </div>
                <div className="qc-bill-row">
                  <span>{en ? 'Platform consistency' : '系统平台一致性'}</span>
                  <span
                    className={`qc-mono ${browserSignals?.platformConsistency === 'mismatch' ? 'qc-warn' : 'qc-neu'}`}
                  >
                    {!browserSignals
                      ? fpFailed ? (en ? 'Not checked' : '本次未检测') : (en ? 'Pending' : '待读取')
                      : browserSignals.platformConsistency === 'mismatch'
                        ? en ? 'Mismatch' : '不一致'
                        : browserSignals.platformConsistency === 'consistent'
                          ? en ? 'Consistent' : '一致'
                          : en ? 'Unknown' : '无法判断'}
                  </span>
                </div>
                <div className="qc-bill-row">
                  <span>{en ? 'Clean-iframe prototype check' : '干净 iframe 原型校验'}</span>
                  <span className={`qc-mono ${tamperDetected ? 'qc-bad' : 'qc-neu'}`}>
                    {!fpSnapshot
                      ? fpFailed ? (en ? 'Not checked' : '本次未检测') : (en ? 'Pending' : '待读取')
                      : tamperDetected
                        ? maskFreeText(
                            tamperNotes[0] || (en ? 'Discrepancy detected' : '检测到差异'),
                            maskIp,
                          )
                        : en ? 'No discrepancy' : '未见异常'}
                  </span>
                </div>
                {webrtcData?.candidates.length ? (
                  <div className="qc-bill-row">
                    <span>{en ? 'WebRTC candidates' : 'WebRTC 候选'}</span>
                    <span className="qc-mono">
                      {en
                        ? `${webrtcData.candidates.length} candidate(s)`
                        : `共 ${webrtcData.candidates.length} 个候选`}
                    </span>
                  </div>
                ) : null}
                {dnsData?.resolvers.length ? (
                  <div className="qc-bill-row">
                    <span>{en ? 'DNS resolvers' : '递归解析器'}</span>
                    <span className="qc-mono">
                      {en
                        ? `${dnsData.resolvers.length} resolver(s)`
                        : `${dnsData.resolvers.length} 个解析器`}
                    </span>
                  </div>
                ) : null}
                <p className={s.detailHint}>
                  {en
                    ? 'Fingerprint runs locally (0 bytes uploaded). robots.txt uses no-cors and only checks static reachability; LIVE lag depends on uplink bandwidth and jitter.'
                    : '指纹仅本地计算（0 字节上传）。robots.txt 使用 no-cors 仅测静态连通性，直播卡顿需另查上行带宽与抖动。'}{' '}
                  <Link href={en ? '/en/browser-fingerprint-test' : '/browser-fingerprint-test'}>
                    {en ? 'Full fingerprint check' : '完整指纹检测'}
                  </Link>
                  {' · '}
                  <Link href={en ? '/en/ip-leak-test' : '/dns-leak-test'}>
                    {en ? 'Leak details' : 'DNS 详情'}
                  </Link>
                  {!en && (
                    <>
                      {' · '}
                      <Link href="/webrtc-leak-test">WebRTC 详情</Link>
                      {' · '}
                      <Link href="/ipv6-test">IPv6 详情</Link>
                      {' · '}
                      <Link href="/network-boost">测上行与抖动</Link>
                    </>
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Block E (Shared Self & Lookup): Residential evidence + Dual score breakdown */}
        <div className={s.accHeaderRow}>
          <button
            type="button"
            className="qc-acc-btn"
            aria-expanded={evidenceOpen}
            aria-controls="tk-evidence-panel"
            onClick={onToggleEvidence}
          >
            <span className={s.accSummaryText}>
              <b>{en ? 'Residential & network evidence' : '住宅与网络证据'}</b>
              {report && resBadge ? (
                <span className={TONE_CLASS[resBadge.tone]}>
                  {resBadge.label} · {dualBadge.label}
                </span>
              ) : null}
            </span>
            <span className={s.accToggle}>
              {en ? (evidenceOpen ? 'Hide' : 'Details') : evidenceOpen ? '收起' : '展开'}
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
              {checkingRdap
                ? en ? 'Checking…' : '补查中…'
                : en ? 'Check RDAP' : '补查 RDAP'}
            </button>
          )}
        </div>

        <div
          id="tk-evidence-panel"
          className="accordion-grid"
          data-open={evidenceOpen ? 'true' : 'false'}
          inert={!evidenceOpen}
        >
          <div className="accordion-inner">
            {report && residentialResult && lists ? (
              <div className={`qc-bill ${s.innerBill}`}>
                <div id="tk-access" tabIndex={-1} className={s.anchorBlock}>
                  {Object.values(residentialResult.gates).map((gate, i) => {
                    const name = en ? GATE_NAMES_EN[i] : GATE_NAMES_ZH[i];
                    const reasonText = formatGateReasonForReport(gate, report, en);
                    const tone: Tone =
                      gate.status === 'pass' ? 'ok' : gate.status === 'fail' ? 'bad' : 'neutral';
                    return (
                      <div key={name} className="qc-bill-row">
                        <span>{name}</span>
                        <span className={`qc-mono ${TONE_CLASS[tone]}`}>{reasonText}</span>
                      </div>
                    );
                  })}
                  <div className="qc-bill-row">
                    <span>{en ? 'Dual ISP status' : '双 ISP 状态'}</span>
                    <span className={`qc-mono ${TONE_CLASS[dualBadge.tone]}`}>{dualBadge.label}</span>
                  </div>
                  <p className={s.detailHint}>
                    {en
                      ? 'Note: "Dual ISP" is not an official certification; it checks whether ASN and registrant both reflect an access ISP, not exclusivity.'
                      : '注：“双 ISP”并非官方认证，仅核对 ASN 与登记方是否同属宽带运营商，不代表独享。'}
                  </p>
                </div>

                <div id="tk-origin" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>{en ? 'RIR vs located geo' : '登记国 → 定位国'}</span>
                    <span className="qc-mono">
                      {formatCountryLabel(report.nativeCheck.registeredCountry, en)} →{' '}
                      {formatCountryLabel(report.nativeCheck.locatedCountry, en)}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>{en ? 'Multi-DB geo agreement' : '多库归属分歧'}</span>
                    <span className="qc-mono">
                      {report.geo.sourceCount ?? 0} {en ? 'DBs' : '库'} ·{' '}
                      {report.geo.discrepancyLevel === 'country'
                        ? en ? 'Country split' : '国家分歧'
                        : report.geo.discrepancyLevel === 'city'
                          ? en ? 'City diff' : '城市差异'
                          : en ? 'Consistent / single' : '一致或单源'}
                    </span>
                  </div>
                </div>

                <div id="tk-lists" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>{en ? 'Anonymizer / proxy flags' : '代理 / VPN / Tor 标记'}</span>
                    <span className={`qc-mono ${TONE_CLASS[anonTone]}`}>{anonText}</span>
                  </div>
                  <div className="qc-bill-row">
                    <span>{en ? 'Live DNSBL & offline lists' : '实时 DNSBL 与离线名单'}</span>
                    <span className={`qc-mono ${TONE_CLASS[blacklistTone]}`}>
                      {en
                        ? `${lists.abuseListed} listed · ${dnsblClean} clean · ${lists.failed} failed · ${lists.policyNoticeCount} policy notices (+0)${pblCount > 0 ? ` (incl. ${pblCount} Spamhaus PBL)` : ''} · offline ${lists.offlineHits}${lists.offlineUnavailable > 0 ? ` · ${lists.offlineUnavailable} unavailable` : ''}`
                        : `${lists.abuseListed} 命中 · ${dnsblClean} 未命中 · ${lists.failed} 拒查/超时 · 策略提示 ${lists.policyNoticeCount}（+0${pblCount > 0 ? `，含 Spamhaus PBL ${pblCount}` : ''}）· 离线 ${lists.offlineHits}${lists.offlineUnavailable > 0 ? `（${lists.offlineUnavailable} 不可用）` : ''}`}
                    </span>
                  </div>
                  {hasPblNotice && (
                    <p className={s.detailHint}>
                      {en
                        ? 'Spamhaus PBL mail-policy notices carry +0 penalty and do not indicate a TikTok block.'
                        : 'Spamhaus PBL 等邮件策略名单仅作提示、计 0 扣分，不代表被 TikTok 拉黑。'}
                    </p>
                  )}
                </div>

                <div id="tk-neighbors" tabIndex={-1} className={s.anchorBlock}>
                  <div className="qc-bill-row">
                    <span>{en ? '/24 neighbors' : '同网段邻居'}</span>
                    <span className="qc-mono">
                      {isNeighborDataAvailable(report) && report.neighbor.cidr24
                        ? `${maskCidr24(report.neighbor.cidr24, maskIp)} · `
                        : ''}
                      {formatNeighborSummary(report, en)}
                    </span>
                  </div>
                  <div className="qc-bill-row">
                    <span>{en ? 'ASN human / bot ratio' : 'ASN 人机流量比'}</span>
                    <span className="qc-mono">
                      {asnTraffic &&
                      asnTraffic.humanRatio !== null &&
                      asnTraffic.botRatio !== null
                        ? `${Math.round(asnTraffic.humanRatio * 100)}% / ${Math.round(asnTraffic.botRatio * 100)}% (${asnTraffic.windowDays}d)`
                        : en ? 'Not available' : '未接入 / 暂不可用'}
                    </span>
                  </div>
                </div>

                <p className={s.detailHint}>
                  <Link href={en ? '/en/residential-ip-check' : '/residential-ip-check'}>
                    {en ? 'Residential check' : '住宅核验详情'}
                  </Link>
                  {' · '}
                  <Link href={en ? '/en/ip-blacklist-check' : '/ip-blacklist-check'}>
                    {en ? 'Blacklist table' : '黑名单全表'}
                  </Link>
                  {!en && (
                    <>
                      {' · '}
                      <Link href="/native-ip-check">原生核验</Link>
                    </>
                  )}
                  {orgDisplay ? ` · ${orgDisplay}` : ''}
                </p>
              </div>
            ) : (
              <p className={s.detailHint}>
                {en ? 'Waiting for IP report…' : '等待 IP 报告返回后显示详细证据。'}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          id="tk-bill"
          className={`qc-acc-btn ${s.billAnchor}`}
          aria-expanded={billOpen}
          aria-controls="tk-bill-panel"
          onClick={onToggleBill}
        >
          <span className={s.accSummaryText}>
            <b>{en ? 'Score breakdown' : '两项评分'}</b>
            <span className={s.accMeta}>
              <span className={s.labelLong}>
                {en
                  ? `TikTok fit ${fitScore ?? '—'} · IP purity ${purityScore ?? '—'}`
                  : `TikTok 适配 ${fitScore ?? '—'} · 通用 IP ${purityScore ?? '—'}`}
              </span>
              <span className={s.labelShort}>
                {en
                  ? `Fit ${fitScore ?? '—'} · Purity ${purityScore ?? '—'}`
                  : `场景 ${fitScore ?? '—'} · 纯净度 ${purityScore ?? '—'}`}
              </span>
            </span>
          </span>
          <span className={s.accToggle}>
            {en ? (billOpen ? 'Hide' : 'Details') : billOpen ? '收起' : '展开'}
            <span className="qc-chev" aria-hidden="true">›</span>
          </span>
        </button>

        <div
          id="tk-bill-panel"
          className="accordion-grid"
          data-open={billOpen ? 'true' : 'false'}
          inert={!billOpen}
        >
          <div className="accordion-inner">
            <TikTokLedger
              en={en}
              assessment={assessment}
              report={report}
              enView={enView}
              maskIp={maskIp}
            />
          </div>
        </div>
      </section>

      <p className={s.guideBoundaryNote}>
        {en
          ? 'The six-tier guide below explains general IP purity. Historical samples may differ from this check.'
          : '下方六档表和案例解释通用 IP 纯净度，历史样本可能与本次不同。'}
      </p>
    </>
  );
}
