'use client';

import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { ScrambleText, TypeLine } from '@/components/purity/motion';
import { hasRevealedGaugeRun, ScoreGauge } from '@/components/purity/ScoreGauge';
import type { classifyDualIsp } from '@/lib/ai-page/view-model';
import type { MuseFaviconProbeResult } from '@/lib/muse/probe';
import {
  MUSE_INK_COLORS,
  MUSE_SCALE,
  MUSE_SEGMENT_COLORS,
  type MuseAction,
  type MuseAnchor,
  type MuseAssessment,
} from '@/lib/muse/rules';
import type { summarizeLists } from '@/lib/tools/address';
import type { IpReport, ResidentialEvaluationResult } from '@/types/ipqc';
import {
  formatMuseFaviconProbe,
  formatMuseKickerSummary,
  formatMuseMrz,
  formatMuseSixFacts,
  formatMuseTierLabels,
  formatMuseVerdictAndPrimaryAction,
  maskFreeText,
} from './muse-copy';
import s from './tiktok-workbench.module.css';

export type MuseIdentityPhase = 'loading' | 'ready' | 'error';

interface MuseIdentityProps {
  mounted: boolean;
  phase: MuseIdentityPhase;
  scanComplete: boolean;
  isLookup: boolean;
  report: IpReport | null;
  residentialResult: ResidentialEvaluationResult | null;
  dualIsp: ReturnType<typeof classifyDualIsp>;
  lists: ReturnType<typeof summarizeLists> | null;
  pblCount: number;
  assessment: MuseAssessment | null;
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
  museProbe: MuseFaviconProbeResult | null;
  notice?: ReactNode;
  regionSlot?: ReactNode;
  phoneSlot?: ReactNode;
  onToggleMask?: () => void;
  onCopyReport?: () => void;
  onCompareScores: () => void;
  onRetry: () => void;
  onPrimaryAction: (action: MuseAction, anchor: MuseAnchor | null) => void;
  onJumpAnchor: (anchor: MuseAnchor) => void;
}

export function MuseIdentity({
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
  museProbe,
  notice,
  regionSlot = null,
  phoneSlot = null,
  onToggleMask,
  onCopyReport,
  onCompareScores,
  onRetry,
  onPrimaryAction,
  onJumpAnchor,
}: MuseIdentityProps) {
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);
  const [okOpen, setOkOpen] = useState(false);

  // SSR-safe empty CSS skeleton: zero textContent so SSR word counts and ARIA stay clean.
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

  const gaugeStatus: MuseAssessment['status'] | 'error' =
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
  const tierMeta = formatMuseTierLabels(tier, gaugeStatus);
  const orbLabel = settled || isGaugeLoading || tier === null ? tierMeta.orbLabel : '';

  const cardStyle: CSSProperties =
    settled && tier !== null
      ? ({
          '--qc-tier': MUSE_SEGMENT_COLORS[tier],
          '--qc-tier-ink': MUSE_INK_COLORS[tier],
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
      ? formatMuseKickerSummary(assessment)
      : {
          left: isLookup ? 'Muse · 代理验货' : 'Muse · 本机排查',
          right: phase === 'error' ? '未完成' : '核对中…',
        };

  const verdictInfo =
    phase === 'ready' && assessment && report
      ? formatMuseVerdictAndPrimaryAction(
          assessment,
          report,
          rdapSupported,
          maskIp,
          registryNeedsRdap,
        )
      : null;

  const facts =
    phase === 'ready' && assessment && report && residentialResult && lists
      ? formatMuseSixFacts(
          assessment,
          report,
          residentialResult,
          dualIsp,
          lists,
          pblCount,
          museProbe,
          maskIp,
        )
      : null;

  const locSource = locTitle ?? locCompact;
  const safeLocLine = locSource ? maskFreeText(locSource, maskIp) : null;
  const isLongIp = Boolean(displayIp && displayIp.includes(':'));
  const safeError = errorText ? maskFreeText(errorText, maskIp) : '';
  const mrzText =
    phase === 'ready' && assessment && report
      ? settled
        ? formatMuseMrz(assessment, report, maskIp, atMs)
        : assessment.score === null && assessment.status !== 'pending'
          ? 'MUSE · 证据不足'
          : null
      : null;

  const staticReach = !isLookup ? formatMuseFaviconProbe(museProbe) : null;
  const primaryLabel =
    verdictInfo?.primaryAction === 'copy' && copiedMd
      ? '已复制脱敏验收单 ✓'
      : verdictInfo?.primaryAction === 'rdap' && checkingRdap
        ? '补查中…'
        : verdictInfo?.primaryLabel ?? '';
  const secondaryLabel =
    verdictInfo?.secondaryAction === 'copy' && copiedMd
      ? '已复制 ✓'
      : verdictInfo?.secondaryLabel ?? '';

  const issueParts = kicker.right.split(' · ');
  const issueHead = issueParts[0] ?? '';
  const issueSub = issueParts.slice(1).join(' · ');
  const showWhy = phase === 'ready' && Boolean(assessment) && assessment?.status !== 'pending';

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
      aria-label="Muse 场景检测结果"
      aria-description="IPQC 开放地区与环境核对 · 不保证通过 Waitlist 或账号结果"
    >
      <div className={`qc-spine ${s.tkSpine}`}>
        <ScoreGauge
          locale="zh"
          subject="Muse 场景适配分"
          scale={MUSE_SCALE}
          segmentColors={MUSE_SEGMENT_COLORS}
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
              怎么算的 ↓
            </button>
          )}
        </div>
      </div>

      <div className="qc-main">
        <div className="qc-body">
          <div className={`qc-kicker ${s.tkKicker}`}>
            <span>{kicker.left}</span>
            {regionSlot}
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
                        title={maskIp ? '恢复显示完整 IP' : '隐藏页面上所有 IP 的中间段，方便截图'}
                      >
                        {maskIp ? '已打码' : '打码'}
                      </button>
                    ) : null}
                    {!isLookup ? (
                      <button
                        type="button"
                        className={`qc-mini ${s.ipRowCopyBtn}`}
                        disabled={!report || !residentialResult || checkingRdap}
                        aria-label="复制脱敏 Markdown 验收单"
                        onClick={() =>
                          onCopyReport ? onCopyReport() : onPrimaryAction('copy', null)
                        }
                      >
                        {copiedMd ? '已复制 ✓' : '复制脱敏单'}
                      </button>
                    ) : null}
                  </span>
                ) : null}
              </>
            ) : phase === 'error' ? (
              <span className="qc-ip is-long" style={{ fontFamily: 'inherit' }}>
                暂未能识别公网出口
              </span>
            ) : (
              <span className="qc-status">
                <span className="qc-status-dot is-live" aria-hidden="true" />
                正在识别出口…
              </span>
            )}
          </div>

          {safeLocLine || staticReach ? (
            <div className={`qc-loc ${s.tkLoc}`}>
              {safeLocLine ? <span>{safeLocLine}</span> : null}
              {staticReach && (
                <button
                  type="button"
                  className={`${s.tkReachInline} ${TONE_CLASS[staticReach.tone]}`}
                  aria-label={`静态连通：${staticReach.text}。查看详情。`}
                  title="仅测 favicon.ico 静态耗时，无法读取服务端真实 IP 或地区放行"
                  onClick={() => onJumpAnchor('ms-reach')}
                >
                  {staticReach.shortText}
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
                    本机探测进行中…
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
                  重新核验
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
              {okOpen ? '收起正常项' : `其余 ${okFacts.length} 项未见异常`}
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
            ? 'IPQC<<MUSE<< 正在核验 …'
            : phase === 'ready' && assessment?.score === null
              ? 'MUSE · 证据不足'
              : ' '
        }
      />
    </section>
  );
}
