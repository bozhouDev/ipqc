'use client';

import { useCallback, useState, type CSSProperties } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText, TypeLine } from '@/components/purity/motion';
import { hasRevealedGaugeRun, ScoreGauge } from '@/components/purity/ScoreGauge';
import {
  TK_INK_COLORS,
  TK_SCALE,
  TK_SEGMENT_COLORS,
  type Action,
  type Anchor,
  type Assessment,
} from '@/lib/tiktok/rules';
import type { summarizeLists } from '@/lib/tools/address';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import type {
  EgressEndpointResult,
  IpReport,
  ResidentialEvaluationResult,
} from '@/types/ipqc';
import {
  formatKickerSummary,
  formatSixFacts,
  formatTierLabels,
  formatTikTokMrz,
  formatVerdictAndPrimaryAction,
} from './tiktok-copy';
import { formatTiktokProbe, maskFreeText } from './tiktok-view';
import s from './tiktok-workbench.module.css';

export type IdentityPhase = 'loading' | 'ready' | 'error';

interface TikTokIdentityProps {
  en: boolean;
  mounted: boolean;
  phase: IdentityPhase;
  scanComplete: boolean;
  isLookup: boolean;
  report: IpReport | null;
  residentialResult: ResidentialEvaluationResult | null;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  lists: ReturnType<typeof summarizeLists> | null;
  pblCount: number;
  assessment: Assessment | null;
  rdapSupported: boolean;
  registryNeedsRdap?: boolean;
  checkingRdap: boolean;
  atMs: number;
  runKey: string | null;
  displayIp: string | null;
  locCompact: string | null;
  locTitle?: string | null;
  maskIp: boolean;
  errorText: string;
  copiedMd: boolean;
  tiktokEp: EgressEndpointResult | undefined;
  probesRunning: boolean;
  notice?: React.ReactNode;
  marketSlot?: React.ReactNode;
  /** 桌面本机排查：主动作旁的「在手机上测」按钮 */
  phoneSlot?: React.ReactNode;
  onToggleMask?: () => void;
  onCopyReport?: () => void;
  onCompareScores: () => void;
  onRetry: () => void;
  onPrimaryAction: (action: Action, anchor: Anchor | null) => void;
  onJumpAnchor: (anchor: Anchor) => void;
}

export function TikTokIdentity({
  en,
  mounted,
  phase,
  scanComplete,
  isLookup,
  report,
  residentialResult,
  dualIsp,
  lists,
  pblCount,
  assessment,
  rdapSupported,
  registryNeedsRdap = rdapSupported,
  checkingRdap,
  atMs,
  runKey,
  displayIp,
  locCompact,
  locTitle = null,
  maskIp,
  errorText,
  copiedMd,
  tiktokEp,
  probesRunning,
  notice,
  marketSlot = null,
  phoneSlot = null,
  onToggleMask,
  onCopyReport,
  onCompareScores,
  onRetry,
  onPrimaryAction,
  onJumpAnchor,
}: TikTokIdentityProps) {
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);
  const [okOpen, setOkOpen] = useState(false);

  // SSR-safe empty CSS skeleton: zero textContent so word counts and ARIA stay completely clean.
  if (!mounted) {
    return (
      <section className={`qc-card ${s.tkCard}`} aria-hidden="true">
        <div className={`qc-spine ${s.tkSpine}`}>
          <div className={s.skGauge} />
          <span className="qc-sk" style={{ width: '58%', marginTop: 8 }} />
        </div>
        <div className="qc-main">
          <div className="qc-body">
            <span className="qc-sk" style={{ width: '36%' }} />
            <span className="qc-sk is-verdict" />
            <span className="qc-sk is-verdict2" />
            <span className="qc-sk" style={{ width: '44%', marginTop: 10 }} />
          </div>
          <dl className="qc-facts">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="qc-fact">
                <dt>
                  <span className="qc-sk" style={{ width: '48%', height: 10 }} />
                </dt>
                <dd>
                  <span className="qc-sk" />
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="qc-mrz">
          <span className="qc-sk" style={{ width: '68%', height: 10 }} />
        </div>
      </section>
    );
  }

  const gaugeStatus: Assessment['status'] | 'error' =
    phase === 'error'
      ? 'error'
      : phase === 'loading' || !assessment || assessment.status === 'pending'
        ? 'pending'
        : assessment.status;

  const scoreVal =
    phase === 'ready' && assessment && assessment.score !== null
      ? assessment.score
      : null;
  const tier =
    phase === 'ready' && assessment && assessment.tier !== null
      ? assessment.tier
      : null;
  const settled =
    runKey !== null &&
    (settledRun === runKey || hasRevealedGaugeRun(runKey)) &&
    scoreVal !== null &&
    tier !== null;
  const isGaugeLoading = phase === 'loading' || gaugeStatus === 'pending';
  const tierMeta = formatTierLabels(tier, gaugeStatus, en);
  const orbLabel = settled || isGaugeLoading || tier === null ? tierMeta.orbLabel : '';

  const cardStyle: CSSProperties =
    settled && tier !== null
      ? ({
          '--qc-tier': TK_SEGMENT_COLORS[tier],
          '--qc-tier-ink': TK_INK_COLORS[tier],
        } as CSSProperties)
      : {};

  const cardClass = [
    'qc-card',
    s.tkCard,
    settled ? 'is-done' : '',
    settled && tier === 0 ? 'is-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const kicker =
    assessment && report
      ? formatKickerSummary(assessment, en)
      : {
          left: isLookup
            ? en ? 'TikTok · IP order audit' : 'TikTok · 住宅验货'
            : en ? 'TikTok · Self-check' : 'TikTok · 本机排查',
          right: phase === 'error' ? (en ? 'Failed' : '未完成') : en ? 'Checking…' : '核对中…',
        };

  const verdictInfo =
    phase === 'ready' && assessment && report
      ? formatVerdictAndPrimaryAction(
          assessment,
          report,
          en,
          rdapSupported,
          maskIp,
          registryNeedsRdap,
        )
      : null;

  const facts =
    phase === 'ready' && assessment && report && residentialResult && lists
      ? formatSixFacts(assessment, report, residentialResult, dualIsp, lists, pblCount, maskIp, en)
      : null;

  const locSource = locTitle ?? locCompact;
  const safeLocLine = locSource ? maskFreeText(locSource, maskIp) : null;
  const isLongIp = Boolean(displayIp && displayIp.includes(':'));
  const safeError = errorText ? maskFreeText(errorText, maskIp) : '';
  const mrzText =
    phase === 'ready' && assessment && report
      ? settled
        ? formatTikTokMrz(assessment, report, maskIp, atMs)
        : assessment.score === null && assessment.status !== 'pending'
          ? en ? 'FITNA · Not scored' : 'FITNA · 证据不足'
          : null
      : null;

  const staticReach = !isLookup ? formatTiktokProbe(tiktokEp, en, probesRunning) : null;
  const staticReachShort = (() => {
    if (isLookup) return null;
    if (!tiktokEp) {
      return probesRunning
        ? en ? 'TikTok probing…' : 'TikTok 探测中…'
        : en ? 'TikTok not tested' : 'TikTok 未测';
    }
    if (tiktokEp.reachable) {
      const ms = Math.round(tiktokEp.latencyMs);
      return en ? `TikTok reachable ${ms}ms` : `TikTok 连通 ${ms}ms`;
    }
    return en ? 'TikTok blocked' : 'TikTok 受阻';
  })();
  const primaryLabel =
    verdictInfo?.primaryAction === 'copy' && copiedMd
      ? en ? 'Receipt copied ✓' : '已复制脱敏单 ✓'
      : verdictInfo?.primaryAction === 'rdap' && checkingRdap
        ? en ? 'Checking…' : '补查中…'
        : verdictInfo?.primaryLabel ?? '';
  const secondaryLabel =
    verdictInfo?.secondaryAction === 'copy' && copiedMd
      ? en ? 'Copied ✓' : '已复制 ✓'
      : verdictInfo?.secondaryLabel ?? '';

  const issueParts = kicker.right.split(' · ');
  const issueHead = issueParts[0] ?? '';
  const issueSub = issueParts.slice(1).join(' · ');
  const showWhy = phase === 'ready' && Boolean(assessment) && assessment?.status !== 'pending';

  // Problems first: bad → warn → neutral → ok. Healthy facts fold behind one row on phones.
  const TONE_RANK: Record<string, number> = { bad: 0, warn: 1, neutral: 2, ok: 3 };
  const sortedFacts = facts
    ? [...facts].sort((a, b) => (TONE_RANK[a.tone] ?? 2) - (TONE_RANK[b.tone] ?? 2))
    : null;
  const okFacts = sortedFacts ? sortedFacts.filter((f) => f.tone === 'ok') : [];
  const foldOk = Boolean(sortedFacts && okFacts.length > 0 && okFacts.length < sortedFacts.length);

  return (
    <section
      className={cardClass}
      style={cardStyle}
      aria-label={en ? 'TikTok check result' : 'TikTok 场景检测结果'}
      aria-description={
        en
          ? 'IPQC checklist. No predictions about views or bans.'
          : 'IPQC 用途核对 · 不预测播放量或封号'
      }
    >
      <div className={`qc-spine ${s.tkSpine}`}>
        <ScoreGauge
          locale={en ? 'en' : 'zh'}
          subject={en ? 'TikTok fit score' : 'TikTok 场景适配分'}
          scale={TK_SCALE}
          segmentColors={TK_SEGMENT_COLORS}
          scanComplete={scanComplete && gaugeStatus !== 'pending'}
          value={scoreVal}
          tierIndex={tier}
          runKey={runKey}
          tierName={orbLabel}
          onSettled={handleSettled}
          loading={isGaugeLoading}
        />
        <div className={`qc-side ${s.tkSide}`}>
          <span className={s.issueHead}>{issueHead}</span>
          {issueSub ? <span className={s.issueSub}>{issueSub}</span> : null}
          {showWhy && (
            <button type="button" className={`qc-why ${s.tkWhy}`} onClick={onCompareScores}>
              {en ? 'How it is scored ↓' : '怎么算的 ↓'}
            </button>
          )}
        </div>
      </div>

      <div className="qc-main">
        <div className="qc-body">
          <div className={`qc-kicker ${s.tkKicker}`}>
            <span>{kicker.left}</span>
            {marketSlot}
          </div>

          <div className="qc-iprow">
            {displayIp ? (
              <>
                <span className={`qc-ip${isLongIp ? ` is-long ${s.ipLongFull}` : ''}`} title={displayIp}>
                  <ScrambleText key={`${runKey ?? 'ip'}:${maskIp ? 'm' : 'r'}`} text={displayIp} />
                </span>
                {(onToggleMask || !isLookup) ? (
                  <span className="qc-ip-actions">
                    {onToggleMask ? (
                      <button
                        type="button"
                        className={`qc-mini${maskIp ? ' is-on' : ''}`}
                        onClick={onToggleMask}
                        aria-pressed={maskIp}
                        title={
                          en
                            ? maskIp ? 'Show full IP' : 'Mask IP middle segments for screenshots'
                            : maskIp ? '恢复显示完整 IP' : '隐藏页面上所有 IP 的中间段，方便截图'
                        }
                      >
                        {en ? (maskIp ? 'Masked' : 'Mask') : maskIp ? '已打码' : '打码'}
                      </button>
                    ) : null}
                    {!isLookup ? (
                      <button
                        type="button"
                        className={`qc-mini ${s.ipRowCopyBtn}`}
                        disabled={!report || !residentialResult || checkingRdap}
                        aria-label={
                          en ? 'Copy redacted Markdown audit receipt' : '复制脱敏 Markdown 验收单'
                        }
                        onClick={() =>
                          onCopyReport ? onCopyReport() : onPrimaryAction('copy', null)
                        }
                      >
                        {copiedMd
                          ? en ? 'Copied ✓' : '已复制 ✓'
                          : en ? 'Copy report' : '复制脱敏单'}
                      </button>
                    ) : null}
                  </span>
                ) : null}
              </>
            ) : phase === 'error' ? (
              <span className="qc-ip is-long" style={{ fontFamily: 'inherit' }}>
                {en ? 'Could not identify public exit' : '暂未能识别公网出口'}
              </span>
            ) : (
              <span className="qc-status">
                <span className="qc-status-dot is-live" aria-hidden="true" />
                {en ? 'Identifying IP…' : '正在识别出口…'}
              </span>
            )}
          </div>

          {safeLocLine || staticReach ? (
            <div className={`qc-loc ${s.tkLoc}`}>
              {safeLocLine ? <span>{safeLocLine}</span> : null}
              {staticReach && staticReachShort && (
                <button
                  type="button"
                  className={`${s.tkReachInline} ${TONE_CLASS[staticReach.tone]}`}
                  aria-label={
                    en
                      ? `Static check: ${staticReach.text}. View details.`
                      : `静态连通：${staticReach.text}。查看详情。`
                  }
                  title={
                    en
                      ? 'robots.txt no-cors check: static reachability only, not login or view status.'
                      : 'robots.txt no-cors：仅测静态连通性，不代表登录或播放结果。'
                  }
                  onClick={() => onJumpAnchor('tk-reach')}
                >
                  {staticReachShort}
                </button>
              )}
            </div>
          ) : phase === 'loading' ? (
            <span className="qc-sk" style={{ width: '46%', marginTop: 8 }} aria-hidden="true" />
          ) : null}

          {phase === 'ready' && verdictInfo ? (
            <>
              <p key={runKey ?? 'verdict'} className={`qc-verdict is-in ${s.tkVerdict}`}>
                {maskFreeText(verdictInfo.verdict, maskIp)}
              </p>
              <div className={s.tkActionRow}>
                {verdictInfo.primaryLabel ? (
                  <button
                    type="button"
                    className={`qc-btn is-primary ${s.tkPrimaryCta}`}
                    disabled={
                      (verdictInfo.primaryAction === 'copy' && (!report || !residentialResult || checkingRdap)) ||
                      (verdictInfo.primaryAction === 'rdap' && checkingRdap)
                    }
                    onClick={() => onPrimaryAction(verdictInfo.primaryAction, verdictInfo.primaryAnchor)}
                  >
                    {primaryLabel}
                  </button>
                ) : (
                  <span className="qc-status">
                    <span className="qc-status-dot is-live" aria-hidden="true" />
                    {en ? 'Running local checks…' : '本机探测进行中…'}
                  </span>
                )}
                {verdictInfo.primaryLabel ? phoneSlot : null}
                {verdictInfo.primaryLabel && verdictInfo.secondaryLabel && verdictInfo.secondaryAction && (
                  <button
                    type="button"
                    className={s.tkSecondaryLink}
                    disabled={
                      (verdictInfo.secondaryAction === 'copy' && (!report || !residentialResult || checkingRdap)) ||
                      (verdictInfo.secondaryAction === 'rdap' && checkingRdap)
                    }
                    onClick={() =>
                      onPrimaryAction(verdictInfo.secondaryAction!, verdictInfo.secondaryAnchor ?? null)
                    }
                  >
                    {secondaryLabel}
                  </button>
                )}
              </div>
            </>
          ) : phase === 'loading' ? (
            <>
              <span className="qc-sk is-verdict" aria-hidden="true" />
              <span className="qc-sk is-verdict2" aria-hidden="true" />
            </>
          ) : (
            <div className="qc-note">
              <p style={{ margin: 0 }}>{safeError}</p>
              <div className="qc-acts" style={{ marginTop: 8 }}>
                <button type="button" className="qc-btn is-primary" onClick={onRetry}>
                  {en ? 'Retry' : '重新核验'}
                </button>
              </div>
            </div>
          )}

          {notice}
        </div>

        <dl
          className={`qc-facts ${s.tkFacts}${foldOk && !okOpen ? ` ${s.tkFactsFolded}` : ''}`}
          key={`${runKey ?? phase}:${isLookup ? 'l' : 's'}`}
        >
          {sortedFacts
            ? sortedFacts.map((f, i) => (
                <div
                  key={f.key}
                  className={`qc-fact is-in ${TONE_CLASS[f.tone]}${f.tone === 'ok' ? ` ${s.factOk}` : ''}`}
                  style={{ '--i': i } as CSSProperties}
                >
                  <dt>{f.label}</dt>
                  <dd className={s.factDd}>
                    <span className="qc-dot" aria-hidden="true" />
                    <button
                      type="button"
                      className={s.factJump}
                      aria-label={f.ariaLabel}
                      onClick={() => onJumpAnchor(f.anchor)}
                    >
                      {f.value}
                    </button>
                  </dd>
                </div>
              ))
            : [0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="qc-fact">
                  <dt>
                    <span className="qc-sk" style={{ width: '48%', height: 10 }} aria-hidden="true" />
                  </dt>
                  <dd>
                    {phase === 'error' ? (
                      <span style={{ color: 'var(--ink-muted)', fontWeight: 500 }}>—</span>
                    ) : (
                      <span className="qc-sk" aria-hidden="true" />
                    )}
                  </dd>
                </div>
              ))}
        </dl>
        {foldOk && (
          <button
            type="button"
            className={s.okToggle}
            aria-expanded={okOpen}
            onClick={() => setOkOpen((v) => !v)}
          >
            <span>
              <span className="qc-dot qc-ok" aria-hidden="true" />
              {okOpen
                ? en ? 'Hide healthy checks' : '收起正常项'
                : en
                  ? `${okFacts.length} more ${okFacts.length === 1 ? 'check looks' : 'checks look'} fine`
                  : `其余 ${okFacts.length} 项未见异常`}
            </span>
            <span className="qc-chev" aria-hidden="true">›</span>
          </button>
        )}
      </div>

      <TypeLine
        key={`${runKey ?? 'mrz'}:${maskIp ? 'm' : 'r'}:${mrzText ?? ''}`}
        className="qc-mrz"
        text={mrzText}
        runKey={runKey ? `${runKey}:${maskIp ? 'm' : 'r'}` : null}
        placeholder={
          phase === 'loading' || gaugeStatus === 'pending'
            ? en ? 'IPQC<<TK<<CHECKING …' : 'IPQC<<TK<< 正在核验 …'
            : phase === 'ready' && assessment?.score === null
              ? en ? 'FITNA · Not scored' : 'FITNA · 证据不足'
              : ' '
        }
      />
    </section>
  );
}
