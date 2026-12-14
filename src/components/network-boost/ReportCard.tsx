'use client';

import { ArrowDown, Check, ChevronDown, Share2, Shield, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from '@/components/purity/motion';
import { easeOutCubic } from '@/lib/purity/gauge';
import {
  computeReferencePercentile,
  formatSafetyOverallBadge,
  getDimensionTone,
  getScoreTier,
  isHighScoreCelebration,
} from '@/lib/scoring/network-boost-rules';
import { getGuideForReport, getSymptomOption } from '@/lib/tools/network-boost-presets';
import type {
  BoostBrowser,
  BoostChartTone,
  BoostDimensionKey,
  BoostEnvId,
  BoostOs,
  BoostReport,
  BoostReportChart,
  BoostRetestComparison,
  BoostRetestFeedback,
  BoostSafetyLevel,
  BoostSafetyRetestSummary,
  BoostSymptomId,
  BoostTone,
} from '@/lib/tools/network-boost-types';
import { HighScoreBurst } from './HighScoreBurst';
import s from './network-boost.module.css';

interface ReportCardProps {
  report: BoostReport;
  retest: BoostRetestComparison | null;
  env: BoostEnvId | '';
  envDisplayLabel: string;
  symptom: BoostSymptomId | '';
  os: BoostOs;
  browser: BoostBrowser;
  feedback: BoostRetestFeedback;
  slowTarget: string;
  animateStage: boolean;
  onRescan: () => void;
  onRescanWithSpeed: () => void;
  onBackToInitial: () => void;
  onOpenShare: () => void;
  onOpenMethod: () => void;
  onOpenDrawer: () => void;
  onOpenSecurityDrawer: () => void;
  onScrollToFix: () => void;
  onScrollToSecurity: () => void;
  onJumpDimension: (key: BoostDimensionKey, openManual: boolean) => void;
  onOpenManualBandwidth: () => void;
  onFeedbackChange: (fb: BoostRetestFeedback) => void;
  onSlowTargetChange: (val: string) => void;
}

const RING_RADIUS = 56;
const RING_CIRC = 2 * Math.PI * RING_RADIUS;

function chartToneClass(tone: BoostChartTone): string {
  switch (tone) {
    case 'ok':
      return s.cOk;
    case 'good':
      return s.cGood;
    case 'warn':
      return s.cWarn;
    case 'bad':
      return s.cBad;
  }
}

function dimTextToneClass(tone: BoostTone): string {
  switch (tone) {
    case 'ok':
      return s.toneOk;
    case 'good':
      return s.toneGood;
    case 'warn':
      return s.toneWarn;
    case 'bad':
      return s.toneBad;
    case 'skip':
      return s.toneSkip;
  }
}

function dimBarToneClass(tone: BoostTone): string {
  switch (tone) {
    case 'ok':
      return s.miniBarOk;
    case 'good':
      return s.miniBarGood;
    case 'warn':
      return s.miniBarWarn;
    case 'bad':
      return s.miniBarBad;
    default:
      return s.miniBarOk;
  }
}

function tierColorVars(score: number): { color: string; ink: string; dotCls: string } {
  if (score >= 90) return { color: 'var(--nb-ok)', ink: 'var(--nb-ok)', dotCls: '' };
  if (score >= 75) return { color: 'var(--nb-good)', ink: 'var(--nb-good)', dotCls: '' };
  if (score >= 60) return { color: 'var(--nb-warn)', ink: 'var(--nb-warn-ink)', dotCls: s.isWarn };
  return { color: 'var(--nb-bad)', ink: 'var(--nb-bad-ink)', dotCls: s.isBad };
}

function safetyStripMeta(level: BoostSafetyLevel): {
  badgeCls: string;
  iconCls: string;
  linkLabel: string;
} {
  switch (level) {
    case 'ok':
      return {
        badgeCls: s.badgeOk,
        iconCls: s.safetyStripIconOk,
        linkLabel: '查看详情与盲区',
      };
    case 'warn':
      return {
        badgeCls: s.badgeWarn,
        iconCls: s.safetyStripIconWarn,
        linkLabel: '查看防护建议',
      };
    case 'risk':
      return {
        badgeCls: s.badgeBad,
        iconCls: s.safetyStripIconBad,
        linkLabel: '立即查看加固',
      };
    case 'unknown':
      return {
        badgeCls: s.badgeNeu,
        iconCls: s.safetyStripIconNeu,
        linkLabel: '查看自查办法',
      };
  }
}

function safetyDeltaCls(delta: BoostSafetyRetestSummary): string {
  if (delta.newRiskCount > 0) return s.badgeBad;
  if (delta.resolvedRiskCount > 0 || delta.resolvedWarnCount > 0) return s.badgeOk;
  if (delta.newWarnCount > 0) return s.badgeWarn;
  return s.badgeNeu;
}

function ReportChart({ chart, entering }: { chart: BoostReportChart; entering: boolean }) {
  const wrapCls = `${s.viz}${entering ? ` ${s.isVizEntering}` : ''}`;

  if (chart.kind === 'breakdown') {
    return (
      <div className={wrapCls}>
        <div className={s.vizCaption}>
          <span>{chart.title}</span>
          <b>{chart.highlight}</b>
        </div>
        <div className={s.segBar} aria-hidden="true">
          {chart.segments.map((seg, idx) => (
            <i
              key={`${seg.label}-${idx}`}
              className={chartToneClass(seg.tone)}
              style={{ flex: Math.max(1, seg.value), ['--si' as string]: idx }}
            />
          ))}
        </div>
        <div className={s.vizLegend}>
          {chart.segments.map((seg, idx) => (
            <span key={`${seg.label}-${idx}`}>
              <i className={chartToneClass(seg.tone)} aria-hidden="true" />
              {seg.label}
              <b>{seg.value}</b> <span className={s.unit}>{seg.unit}</span>
            </span>
          ))}
        </div>
      </div>
    );
  }

  const maxV = Math.max(...chart.bars.map((b) => b.value), 1);
  return (
    <div className={wrapCls}>
      <div className={s.vizCaption}>
        <span>{chart.title}</span>
        <b>{chart.highlight}</b>
      </div>
      <div className={s.cmpList}>
        {chart.bars.map((bar, idx) => {
          const pct =
            typeof bar.percent === 'number'
              ? Math.max(4, Math.min(100, Math.round(bar.percent)))
              : Math.max(5, Math.round((bar.value / maxV) * 100));
          return (
            <div key={`${bar.label}-${idx}`} className={s.cmpRow}>
              <span>{bar.label}</span>
              <div className={s.cmpTrack}>
                <i
                  className={chartToneClass(bar.tone)}
                  style={{ width: `${pct}%`, ['--ci' as string]: idx }}
                />
              </div>
              <span className={s.cmpVal}>
                {bar.value} <span className={s.unit}>{bar.unit}</span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ReportCard({
  report,
  retest,
  env,
  envDisplayLabel,
  symptom,
  os,
  browser,
  feedback,
  slowTarget,
  animateStage,
  onRescan,
  onRescanWithSpeed,
  onBackToInitial,
  onOpenShare,
  onOpenMethod,
  onOpenDrawer,
  onOpenSecurityDrawer,
  onScrollToFix,
  onScrollToSecurity,
  onJumpDimension,
  onOpenManualBandwidth,
  onFeedbackChange,
  onSlowTargetChange,
}: ReportCardProps) {
  const reduced = usePrefersReducedMotion();
  const activeReport = retest ? retest.after : report;
  const targetScore = activeReport.totalScore ?? 0;
  const beforeScore = retest?.before.totalScore ?? 0;
  const outcome = retest?.outcome ?? null;
  const isRetest = Boolean(retest);
  const isImproved = outcome === 'improved' || outcome === 'partial';
  const isHealthy = activeReport.bottleneck === 'healthy' && activeReport.scenarioId === 'healthy';

  const tierInfo = getScoreTier(targetScore);
  const tierVars = tierColorVars(targetScore);
  const beforeTierInfo = getScoreTier(beforeScore);
  const beforeVars = tierColorVars(beforeScore);

  const spineColor =
    outcome === 'no_change'
      ? 'var(--nb-neu)'
      : outcome === 'worse'
        ? 'var(--nb-bad)'
        : tierVars.color;
  const spineInk =
    outcome === 'no_change'
      ? 'var(--nb-sub)'
      : outcome === 'worse'
        ? 'var(--nb-bad-ink)'
        : tierVars.ink;
  const dotCls =
    outcome === 'no_change' ? s.isNeu : outcome === 'worse' ? s.isBad : tierVars.dotCls;

  const finalTierLabel = outcome === 'no_change' ? '无明显变化' : tierInfo.label;
  const delta = retest?.totalDelta ?? 0;

  const isCelebration = isHighScoreCelebration({
    score: activeReport.totalScore,
    retestOutcome: outcome,
    totalDelta: isRetest ? delta : null,
  });

  const currentPct =
    activeReport.percentile?.percentile ??
    (activeReport.totalScore !== null ? computeReferencePercentile(activeReport.totalScore) : null);
  const beforePct =
    retest?.beforePercentile ??
    (retest?.before.totalScore != null ? computeReferencePercentile(retest.before.totalScore) : null);
  const afterPct = retest?.afterPercentile ?? currentPct;
  const percentileBasisLabel = activeReport.percentile?.basisLabel ?? '参考公开体验分布';

  const runSig = `${activeReport.id}|${outcome ?? 'initial'}|${targetScore}|${activeReport.measuredCount}|${activeReport.manualBandwidth?.score ?? 0}`;

  const [displayScore, setDisplayScore] = useState(targetScore);
  const [dashOffset, setDashOffset] = useState(() => RING_CIRC * (1 - targetScore / 100));
  const [tinted, setTinted] = useState(true);
  const [revealing, setRevealing] = useState(false);
  const [barsReady, setBarsReady] = useState(true);
  const [celebrationSeq, setCelebrationSeq] = useState(0);
  const [retestRollbackOpen, setRetestRollbackOpen] = useState(outcome === 'worse');
  const [hotelTipOpen, setHotelTipOpen] = useState(false);

  const prevScoreRef = useRef(targetScore);
  const wasCelebrationRef = useRef(false);
  const lastSigRef = useRef('');
  const ringWrapRef = useRef<HTMLElement | null>(null);
  const slowInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRetestRollbackOpen(outcome === 'worse');
    setHotelTipOpen(false);
  }, [outcome, retest?.after.id]);

  // 850ms easeOutCubic score ring sweep + CountUp lockstep + spine tint & celebration reveal
  useEffect(() => {
    const targetDash = RING_CIRC * (1 - targetScore / 100);
    if (reduced || lastSigRef.current === runSig) {
      lastSigRef.current = runSig;
      prevScoreRef.current = targetScore;
      wasCelebrationRef.current = isCelebration;
      setDisplayScore(targetScore);
      setDashOffset(targetDash);
      setTinted(true);
      setRevealing(false);
      setBarsReady(true);
      if (reduced || !isCelebration) {
        setCelebrationSeq(0);
      }
      return;
    }

    const sameReportUpdate =
      !isRetest &&
      Boolean(lastSigRef.current) &&
      lastSigRef.current.startsWith(`${activeReport.id}|initial|`);
    const fromScore = isRetest ? beforeScore : sameReportUpdate ? prevScoreRef.current : 0;
    const fromDash = RING_CIRC * (1 - fromScore / 100);
    const keepTint = !isRetest && fromScore > 0;
    const shouldCelebrate =
      isCelebration &&
      (!sameReportUpdate || !wasCelebrationRef.current || targetScore > fromScore);

    if (!isCelebration) {
      setCelebrationSeq(0);
    }

    setRevealing(true);
    setTinted(keepTint);
    setDisplayScore(fromScore);
    setDashOffset(fromDash);
    setBarsReady(!isRetest);

    let raf = 0;
    let barRaf = 0;
    if (isRetest) {
      barRaf = window.requestAnimationFrame(() => setBarsReady(true));
    }

    const duration = 850;
    const t0 = performance.now();
    let hasTinted = keepTint;
    let hasCelebrated = false;

    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      const eased = easeOutCubic(p);
      const val = Math.round(fromScore + (targetScore - fromScore) * eased);
      const curDash = fromDash + (targetDash - fromDash) * eased;

      setDisplayScore(val);
      setDashOffset(curDash);

      if (p >= 0.8 && !hasTinted) {
        hasTinted = true;
        setTinted(true);
      }

      // 分数环扫到终值瞬间（~750ms）触发高分三重克制特效
      if (p >= 0.88 && shouldCelebrate && !hasCelebrated) {
        hasCelebrated = true;
        setCelebrationSeq((n) => n + 1);
      }

      if (p < 1) {
        raf = window.requestAnimationFrame(tick);
      } else {
        setTinted(true);
        setDisplayScore(targetScore);
        setDashOffset(targetDash);
        setRevealing(false);
        if (shouldCelebrate && !hasCelebrated) {
          hasCelebrated = true;
          setCelebrationSeq((n) => n + 1);
        }
        lastSigRef.current = runSig;
        prevScoreRef.current = targetScore;
        wasCelebrationRef.current = isCelebration;
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      window.cancelAnimationFrame(barRaf);
    };
  }, [runSig, targetScore, beforeScore, isRetest, activeReport.id, reduced, isCelebration]);

  const guide = getGuideForReport(activeReport);
  const symObj = getSymptomOption(symptom);
  const enterCls = animateStage && !reduced ? ` ${s.stageEnter}` : '';

  const activeTierColor = tinted ? spineColor : isRetest ? beforeVars.color : 'var(--nb-neu)';
  const activeTierInk = tinted ? spineInk : isRetest ? beforeVars.ink : 'var(--nb-sub)';
  const shownTierLabel = tinted ? finalTierLabel : isRetest ? beforeTierInfo.label : '';

  const kickerText = retest ? retest.kicker : activeReport.bottleneckLabel;
  const mainHeadline = retest ? retest.headline : activeReport.headline;
  const mainSummary = retest ? retest.summary : activeReport.summary;
  const activeChart = retest ? retest.chart : activeReport.chart;

  const deltaBadgeCls = isImproved ? s.badgeOk : outcome === 'worse' ? s.badgeBad : s.badgeNeu;
  const canReplayCelebration = isCelebration && !reduced;
  const showCelebrationFx = canReplayCelebration && celebrationSeq > 0;

  const handleReplayCelebration = () => {
    if (!canReplayCelebration) return;
    setCelebrationSeq((n) => n + 1);
  };

  const showRetestPercentileJump =
    isRetest && !isHealthy && beforePct !== null && afterPct !== null && beforePct !== afterPct;
  const showTrophy = isCelebration && outcome !== 'no_change' && outcome !== 'worse';
  const showOptimizeHint = !isRetest && targetScore < 75 && currentPct !== null;
  const percentileVariantCls =
    outcome === 'no_change' || outcome === 'worse'
      ? s.percentileSoft
      : isCelebration
        ? `${s.percentileElite}${showCelebrationFx ? ` ${s.percentileShimmer}` : ''}`
        : targetScore >= 75
          ? s.percentileGood
          : s.percentileSoft;
  const percentileText = showRetestPercentileJump
    ? `超过 ${beforePct}% → 超过 ${afterPct}% 的用户`
    : currentPct !== null
      ? `超过 ${currentPct}% 的用户`
      : null;

  const isHotelReminder =
    isRetest &&
    isImproved &&
    (env === 'hotel' || (activeReport.scenarioId === 'hotel-dns' && !env));

  const isSpeedFailed = Boolean(activeReport.speedTestFailed);
  const isSpeedSkipped =
    Boolean(activeReport.speedTestSkipped) || (!activeReport.includesSpeedTest && !isSpeedFailed);
  const measuredDimensions = activeReport.dimensions.filter((d) => d.measured);
  const visibleDimensions =
    measuredDimensions.length > 0 ? measuredDimensions : activeReport.dimensions.slice(0, 3);
  const dimStripColsCls =
    visibleDimensions.length === 4
      ? ` ${s.dimsRow4}`
      : visibleDimensions.length === 3
        ? ` ${s.dimsRow3}`
        : visibleDimensions.length === 2
          ? ` ${s.dimsRow2}`
          : visibleDimensions.length === 1
            ? ` ${s.dimsRow1}`
            : '';

  const spineBasisText =
    activeReport.measuredCount >= 5
      ? '按已测 5/5 项折算'
      : isSpeedFailed
        ? `按已测 ${activeReport.measuredCount} 项折算`
        : isSpeedSkipped
          ? activeReport.manualBandwidth
            ? '省流 + 手填 · 4 项折算'
            : '省流模式 · 按 3 项折算'
          : `按已测 ${activeReport.measuredCount} 项折算`;

  const safety = activeReport.safety;
  const safetyDelta = retest?.safetyDelta ?? null;
  const safetyMeta = safetyStripMeta(safety.overall);
  const safetyBadgeText = formatSafetyOverallBadge(safety.overall, safety.counts);
  const hasSafetyDeltaPill =
    Boolean(isRetest && safetyDelta) &&
    (safetyDelta!.beforeOverall !== safetyDelta!.afterOverall ||
      safetyDelta!.resolvedRiskCount > 0 ||
      safetyDelta!.resolvedWarnCount > 0 ||
      safetyDelta!.newRiskCount > 0 ||
      safetyDelta!.newWarnCount > 0);
  const isHealthyWithRisk = isHealthy && safety.overall === 'risk';

  const renderFootContent = () => {
    // 初始报告底条
    if (!isRetest) {
      if (isHealthy) {
        if (isHealthyWithRisk) {
          return (
            <div className={s.cardFoot}>
              <div className={s.footMsg}>
                <span>网速流畅，无需提速改动；但检测到网络高风险，建议先加固。</span>
              </div>
              <div className={s.footActions}>
                <button
                  type="button"
                  className={`${s.btnPrimary} ${s.btnSm}`}
                  onClick={onScrollToSecurity}
                >
                  查看安全加固
                  <ArrowDown size={15} className={s.icDown} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`${s.btnOutline} ${s.btnSm}`}
                  onClick={onOpenSecurityDrawer}
                >
                  <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
                  交给 AI 深查安全
                </button>
              </div>
            </div>
          );
        }

        return (
          <div className={s.cardFoot}>
            <div className={s.footMsg}>网络状态良好，无需改动。只是某个网站或软件慢？</div>
            <div className={`${s.footActions} ${s.footActionsSingle}`}>
              <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
                <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
                交给 AI 定向排查
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className={s.cardFoot}>
          <div className={s.footMsg}>
            <span>
              建议先试：<b>{guide.shortAction}</b>
            </span>
            <span className={s.muted}>
              <span className={s.footDot} aria-hidden="true">
                ·{' '}
              </span>
              约 1 分钟 · 随时可还原
            </span>
          </div>
          <div className={s.footActions}>
            <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onScrollToFix}>
              看怎么改
              <ArrowDown size={15} className={s.icDown} aria-hidden="true" />
            </button>
            <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
              <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
              交给 AI 帮我提速
            </button>
          </div>
        </div>
      );
    }

    // 健康场景复测
    if (isHealthy) {
      if (isHealthyWithRisk) {
        return (
          <div className={s.cardFoot}>
            <div className={s.footMsg}>
              <b>网速持续流畅，但仍检测到网络高风险。</b>
              <span>建议先完成安全加固。</span>
            </div>
            <div className={s.footActions}>
              <button
                type="button"
                className={`${s.btnPrimary} ${s.btnSm}`}
                onClick={onScrollToSecurity}
              >
                查看安全加固
                <ArrowDown size={15} className={s.icDown} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`${s.btnOutline} ${s.btnSm}`}
                onClick={onOpenSecurityDrawer}
              >
                <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
                交给 AI 深查安全
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className={s.cardFoot}>
          <div className={s.footMsg}>
            <b>网络持续健康。</b>
            <span>只是某个网站或软件慢？</span>
          </div>
          <div className={s.footActions}>
            <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
              <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
              交给 AI 定向排查
            </button>
            <button type="button" className={s.btnLink} onClick={onOpenShare}>
              生成分享图
            </button>
          </div>
        </div>
      );
    }

    // 复测分支：改善 / 部分改善（含点「还是慢」后的体感仍慢原位分支）
    if (isImproved) {
      if (feedback === 'better') {
        return (
          <div className={`${s.cardFoot} ${s.cardFootSwap}`} key="fb-better">
            <div className={s.footMsg}>
              <b>已记录 ✓</b>
              <span>保持当前设置即可</span>
            </div>
            <div className={s.footActions}>
              <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onOpenShare}>
                <Share2 size={15} aria-hidden="true" />
                生成分享图
              </button>
              <button type="button" className={s.btnLink} onClick={onRescan}>
                再测一次
              </button>
            </div>
          </div>
        );
      }

      if (feedback === 'slow') {
        return (
          <div key="fb-slow">
            <div className={`${s.cardFoot} ${s.cardFootSwap}`}>
              <div className={s.footMsg}>
                <span>读数已经正常，慢可能出在具体网站或软件上。哪个最慢？</span>
                <input
                  ref={slowInputRef}
                  type="text"
                  className={s.slowInput}
                  placeholder="如 Zoom / 某网站"
                  value={slowTarget}
                  aria-label="输入仍然觉得慢的网站或软件"
                  onChange={(e) => onSlowTargetChange(e.target.value)}
                />
              </div>
              <div className={s.footActions}>
                <button
                  type="button"
                  className={`${s.btnOutline} ${s.btnSm}`}
                  onClick={onOpenDrawer}
                >
                  <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
                  交给 AI 定向排查
                </button>
                <button
                  type="button"
                  className={s.btnLink}
                  aria-expanded={retestRollbackOpen}
                  aria-controls="retest-rb-panel"
                  onClick={() => setRetestRollbackOpen((v) => !v)}
                >
                  想撤回这次改动
                  <ChevronDown
                    size={14}
                    className={`${s.accChev}${retestRollbackOpen ? ` ${s.isExpandedChev}` : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
            <div
              id="retest-rb-panel"
              className={`${s.accPanel}${retestRollbackOpen ? ` ${s.isOpen}` : ''}`}
              aria-hidden={!retestRollbackOpen}
            >
              <div className={s.accInner}>
                <div className={s.retestRollbackDrawer}>
                  <b>撤回本次改动：</b>
                  {guide.rollback}
                </div>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className={s.cardFoot} key="fb-ask">
          <div className={s.footMsg}>
            <b>建议保留这次改动。</b>
            <span>实际用起来也快了吗？</span>
          </div>
          <div className={s.footActions}>
            <button
              type="button"
              className={`${s.btnPrimary} ${s.btnSm}`}
              onClick={() => onFeedbackChange('better')}
            >
              <Check size={15} aria-hidden="true" />
              确实快了
            </button>
            <button
              type="button"
              className={`${s.btnOutline} ${s.btnSm}`}
              onClick={() => {
                onFeedbackChange('slow');
                window.requestAnimationFrame(() => slowInputRef.current?.focus());
              }}
            >
              还是慢
            </button>
          </div>
        </div>
      );
    }

    // 复测分支：无改善（中性灰两步流）
    if (outcome === 'no_change') {
      return (
        <div key="fb-flat">
          <div className={s.cardFoot}>
            <div className={s.footMsg}>
              <span>
                <b>① 先还原刚才的改动</b>
              </span>
              <button
                type="button"
                className={`${s.btnLink} ${s.btnLinkEm}`}
                aria-expanded={retestRollbackOpen}
                aria-controls="retest-rb-panel"
                onClick={() => setRetestRollbackOpen((v) => !v)}
              >
                {retestRollbackOpen ? '收起还原步骤' : '展开还原步骤'}
              </button>
              <span className={s.muted}>→&nbsp;&nbsp;② 已写入「{guide.shortAction}无效」</span>
            </div>
            <div className={`${s.footActions} ${s.footActionsSingle}`}>
              <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
                <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
                交给 AI 深查
              </button>
            </div>
          </div>
          <div
            id="retest-rb-panel"
            className={`${s.accPanel}${retestRollbackOpen ? ` ${s.isOpen}` : ''}`}
            aria-hidden={!retestRollbackOpen}
          >
            <div className={s.accInner}>
              <div className={s.retestRollbackDrawer}>
                <b>还原步骤：</b>
                {guide.rollback}
              </div>
            </div>
          </div>
        </div>
      );
    }

    // 复测分支：变差（告警书脊，主按钮切还原）
    return (
      <div key="fb-worse">
        <div className={s.cardFoot}>
          <div className={s.footMsg}>
            <b>分数下降了，请立刻恢复原设置</b>
          </div>
          <div className={s.footActions}>
            <button
              type="button"
              className={`${s.btnPrimary} ${s.btnSm}`}
              aria-expanded={retestRollbackOpen}
              aria-controls="retest-rb-panel"
              onClick={() => setRetestRollbackOpen((v) => !v)}
            >
              {retestRollbackOpen ? '收起还原步骤' : '查看还原步骤'}
            </button>
            <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
              <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
              交给 AI 深查
            </button>
          </div>
        </div>
        <div
          id="retest-rb-panel"
          className={`${s.accPanel}${retestRollbackOpen ? ` ${s.isOpen}` : ''}`}
          aria-hidden={!retestRollbackOpen}
        >
          <div className={s.accInner}>
            <div className={s.retestRollbackDrawer}>
              <b>立即还原：</b>
              {guide.rollback}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className={`${s.qcToolbar}${enterCls}`} style={{ ['--enter-d' as string]: '0ms' }}>
        <div className={s.qcStatus}>
          <span className={`${s.statusDot} ${dotCls}`} aria-hidden="true" />
          <span>
            <b>{isRetest ? '复测完成' : '体检完成'}</b>
            {' · '}
            {isRetest ? '与刚才同一网络' : envDisplayLabel}
            {' · '}
            {os} · {browser}
            {symObj && !isRetest ? ` · 关注 ${symObj.label}` : ''}
          </span>
          {activeReport.origin === 'preset' ? (
            <span className={s.demoTag}>示例报告</span>
          ) : null}
        </div>
        <div className={s.qcTools}>
          {isRetest ? (
            <button type="button" className={s.textBtn} onClick={onBackToInitial}>
              返回报告
            </button>
          ) : (
            <button type="button" className={s.textBtn} onClick={onRescan}>
              重新体检
            </button>
          )}
          <button type="button" className={s.textBtn} onClick={onOpenShare}>
            {isRetest ? '分享成绩' : '分享'}
          </button>
        </div>
      </div>

      <section
        id="report-card"
        className={`${s.card} ${s.reportCard}${enterCls}${revealing ? ` ${s.isRevealing}` : ''}`}
        style={{
          ['--enter-d' as string]: '45ms',
          ['--tier' as string]: activeTierColor,
          ['--tier-ink' as string]: activeTierInk,
        }}
        aria-label={isRetest ? '网络复测对比报告' : '网络体检报告'}
      >
        <div className={s.reportTop}>
          <HighScoreBurst
            triggerSeq={showCelebrationFx ? celebrationSeq : 0}
            originRef={ringWrapRef}
            disabled={reduced}
            className={s.burstCanvas}
          />

          <div className={s.spine}>
            {showCelebrationFx ? (
              <div className={s.spineSheenLayer} aria-hidden="true">
                <span key={`sheen-${celebrationSeq}`} className={s.spineSheenBeam} />
              </div>
            ) : null}

            {canReplayCelebration ? (
              <button
                ref={(el) => {
                  ringWrapRef.current = el;
                }}
                type="button"
                className={`${s.ringWrap} ${s.ringWrapInteractive}${showCelebrationFx ? ` ${s.ringWrapCelebrate}` : ''}`}
                title="点一下再放一次礼花"
                aria-label={`综合体检分 ${targetScore} 分，点一下再放一次礼花`}
                onClick={handleReplayCelebration}
              >
                {showCelebrationFx ? (
                  <>
                    <span key={`r1-${celebrationSeq}`} className={s.ringRipple} aria-hidden="true" />
                    <span
                      key={`r2-${celebrationSeq}`}
                      className={s.ringRippleOuter}
                      aria-hidden="true"
                    />
                  </>
                ) : null}
                <svg className={s.ringSvg} viewBox="0 0 132 132" aria-hidden="true">
                  <circle className={s.ringTrack} cx="66" cy="66" r={RING_RADIUS} />
                  <circle
                    className={s.ringVal}
                    cx="66"
                    cy="66"
                    r={RING_RADIUS}
                    stroke={activeTierColor}
                    strokeDasharray={RING_CIRC.toFixed(1)}
                    strokeDashoffset={dashOffset.toFixed(2)}
                  />
                </svg>
                <div className={s.ringCenter}>
                  <span className={s.ringNum}>{displayScore}</span>
                  <span className={`${s.ringSub}${tinted && !reduced ? ` ${s.ringSubPop}` : ''}`}>
                    {shownTierLabel}
                  </span>
                </div>
              </button>
            ) : (
              <div
                ref={(el) => {
                  ringWrapRef.current = el;
                }}
                className={s.ringWrap}
                aria-label={`综合体检分 ${targetScore} 分`}
              >
                <svg className={s.ringSvg} viewBox="0 0 132 132" aria-hidden="true">
                  <circle className={s.ringTrack} cx="66" cy="66" r={RING_RADIUS} />
                  <circle
                    className={s.ringVal}
                    cx="66"
                    cy="66"
                    r={RING_RADIUS}
                    stroke={activeTierColor}
                    strokeDasharray={RING_CIRC.toFixed(1)}
                    strokeDashoffset={dashOffset.toFixed(2)}
                  />
                </svg>
                <div className={s.ringCenter}>
                  <span className={s.ringNum}>{displayScore}</span>
                  <span className={`${s.ringSub}${tinted && !reduced ? ` ${s.ringSubPop}` : ''}`}>
                    {shownTierLabel}
                  </span>
                </div>
              </div>
            )}

            <div className={s.spineMeta}>
              {isRetest && !isHealthy ? (
                <div className={s.retestJump}>
                  <span className={s.retestOld}>{beforeScore}</span>
                  <span>→ {targetScore}</span>
                  <span className={`${s.deltaBadge} ${deltaBadgeCls}`}>
                    {delta >= 0 ? `+${delta}` : delta}
                  </span>
                </div>
              ) : null}

              {percentileText ? (
                <div
                  className={`${s.percentileBlock}${!tinted && !reduced ? ` ${s.percentilePending}` : ''}`}
                >
                  <span
                    key={celebrationSeq > 1 ? `pct-${celebrationSeq}` : 'pct-main'}
                    className={`${s.percentilePill} ${percentileVariantCls}${showRetestPercentileJump ? ` ${s.percentileCompact}` : ''}${tinted && !reduced ? ` ${s.percentilePop}` : ''}`}
                    title={percentileBasisLabel}
                  >
                    {showTrophy ? (
                      <i className={s.percentileTrophy} aria-hidden="true">
                        🏆
                      </i>
                    ) : null}
                    <span>{percentileText}</span>
                  </span>
                  {showOptimizeHint ? (
                    <span className={s.percentileHint}>优化后可冲进前 20%</span>
                  ) : null}
                </div>
              ) : null}

              <div className={s.spineFoot}>
                <span>{spineBasisText}</span>
                <button type="button" className={s.spineFormula} onClick={onOpenMethod}>
                  评分公式 ⓘ
                </button>
              </div>
            </div>
          </div>

          <div className={s.reportBody}>
            <div className={s.kicker}>{kickerText}</div>
            <h1 className={s.verdictH}>{mainHeadline}</h1>
            <p className={s.verdictP}>{mainSummary}</p>
            <ReportChart chart={activeChart} entering={revealing && !reduced} />
          </div>
        </div>

        <div
          className={`${s.dimStrip}${dimStripColsCls}${revealing && !reduced ? ` ${s.dimStripEntering}${!isRetest ? ` ${s.dimStripInitial}` : ''}` : ''}`}
          aria-label={`${visibleDimensions.length} 项健康度总览`}
        >
          {visibleDimensions.map((dim, i) => {
            const beforeDim = retest?.before.dimensions.find((d) => d.key === dim.key);
            const tone = getDimensionTone(dim.score);
            const changed =
              isRetest &&
              dim.measured &&
              beforeDim?.measured &&
              dim.score !== null &&
              beforeDim.score !== null &&
              dim.score !== beforeDim.score;

            const scoreText =
              !dim.measured || dim.score === null
                ? '—'
                : changed
                  ? `${beforeDim.score}→${dim.score}`
                  : `${dim.score}`;

            const shortVal =
              dim.key === 'bandwidth' && dim.source === 'manual' && activeReport.manualBandwidth
                ? activeReport.manualBandwidth.upMbps !== null
                  ? `手填 ${activeReport.manualBandwidth.downMbps.toFixed(1)} / ${activeReport.manualBandwidth.upMbps.toFixed(1)} Mbps`
                  : `手填 ${activeReport.manualBandwidth.downMbps.toFixed(1)} Mbps`
                : dim.shortReadout;

            const barWidth =
              isRetest && !barsReady && beforeDim?.measured && beforeDim.score !== null
                ? beforeDim.score
                : (dim.score ?? 0);

            return (
              <button
                key={dim.key}
                type="button"
                className={s.dimCell}
                style={{ ['--i' as string]: i }}
                onClick={() => onJumpDimension(dim.key, false)}
              >
                <span className={s.dimCellName}>{dim.label}</span>
                <span className={s.dimCellScore}>
                  <b className={dimTextToneClass(tone)}>{scoreText}</b>
                  {dim.measured && dim.score !== null ? (
                    <span className={s.miniBar} aria-hidden="true">
                      <i
                        className={dimBarToneClass(tone)}
                        style={{
                          width: `${barWidth}%`,
                          transitionDelay: isRetest ? `${180 + i * 45}ms` : undefined,
                        }}
                      />
                    </span>
                  ) : null}
                </span>
                <span className={s.dimCellRead}>{shortVal}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className={`${s.safetyStrip}${safety.overall === 'risk' ? ` ${s.safetyStripRisk}` : ''}`}
          aria-label={`安全与隐私体检：${safetyBadgeText}，点击跳转到详情`}
          onClick={onScrollToSecurity}
        >
          <span className={s.safetyStripMain}>
            <span className={s.safetyStripHead}>
              <Shield
                size={15}
                className={`${s.safetyStripIcon} ${safetyMeta.iconCls}`}
                aria-hidden="true"
              />
              <strong className={s.safetyStripTitle}>安全与隐私体检</strong>
            </span>
            <span className={s.safetyStripBadges}>
              <span
                className={`${s.badge} ${safetyMeta.badgeCls} ${s.safetyStripBadge}${hasSafetyDeltaPill ? ` ${s.safetyStripBadgeHideSm}` : ''}`}
              >
                {safetyBadgeText}
              </span>
              {hasSafetyDeltaPill && safetyDelta ? (
                <span
                  className={`${s.badge} ${safetyDeltaCls(safetyDelta)} ${s.safetyStripBadge}`}
                >
                  {safetyDelta.badgeText}
                </span>
              ) : null}
            </span>
            <span className={s.safetyStripSummary}>{safety.shortSummary}</span>
          </span>
          <span className={s.safetyStripLink}>
            <span className={s.safetyStripLinkFull}>{safetyMeta.linkLabel}</span>
            <span className={s.safetyStripLinkShort}>查看</span>
            <ArrowDown size={13} aria-hidden="true" />
          </span>
        </button>

        {isSpeedFailed ? (
          <div className={s.speedFailNotice} role="status">
            <span className={s.speedFailMsg}>
              {activeReport.manualBandwidth
                ? '本次测速节点暂不可达，已按其余 3 项与手填带宽出分。'
                : '本次测速节点暂不可达，已按其余 3 项出分。'}
            </span>
            <span className={s.speedFailActions}>
              <button
                type="button"
                className={`${s.btnLink} ${s.btnLinkEm}`}
                onClick={onOpenManualBandwidth}
              >
                {activeReport.manualBandwidth ? '修改手填测速' : '手填已有测速结果'}
              </button>
              <button type="button" className={s.btnLink} onClick={onRescanWithSpeed}>
                重试体检
              </button>
            </span>
          </div>
        ) : null}

        {renderFootContent()}
      </section>

      {isHotelReminder ? (
        <div className={`${s.hotelReminder}${enterCls}`} style={{ ['--enter-d' as string]: '100ms' }}>
          <button
            type="button"
            className={s.btnLink}
            aria-expanded={hotelTipOpen}
            aria-controls="hotel-tip-panel"
            onClick={() => setHotelTipOpen((v) => !v)}
          >
            离开这家酒店或公共 Wi-Fi 后，记得把 DNS 改回自动
            <ChevronDown
              size={14}
              className={`${s.accChev}${hotelTipOpen ? ` ${s.isExpandedChev}` : ''}`}
              aria-hidden="true"
            />
          </button>
          <div
            id="hotel-tip-panel"
            className={`${s.accPanel}${hotelTipOpen ? ` ${s.isOpen}` : ''}`}
            aria-hidden={!hotelTipOpen}
            style={{ width: '100%' }}
          >
            <div className={s.accInner}>
              <div style={{ paddingTop: 4, color: 'var(--nb-sub)' }}>
                回到系统 Wi-Fi 的 DNS 设置页删除新增地址、恢复自动获取即可。
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
