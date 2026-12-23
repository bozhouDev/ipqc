'use client';

/**
 * English Claude Environment Identity Card (Instrument Workbench Hero):
 * - Left spine: 5-segment environment gauge + tier range + 21-cell checkup coverage bar + official status dot
 * - Right main: IP address with Copy/Mask controls + geolocation & exit drift badge + 1-sentence verdict
 *   + 4-card deep evidence strip (Radar / RDAP / /24 Neighbors / Canvas-Audio) + 6 fixed facts
 *   + 3 access paths at a glance (Browser / Claude Code CLI / Mobile App)
 * - Footer: Typewriter MRZ fingerprint with coverage summary
 *
 * Tier accent (--qc-tier) applies only after the gauge needle settles.
 */
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import { CountUp, ScrambleText, TypeLine, usePrefersReducedMotion } from '@/components/purity/motion';
import { hasRevealedGaugeRun } from '@/components/purity/ScoreGauge';
import type { AiExitDrift } from '@/lib/ai-page/view-model';
import type { EvidenceCardItem, ThreePathSummary } from '@/lib/en/claude-checkup-en';
import {
  EN_CLAUDE_FACT_LABELS,
  EN_CLAUDE_GAUGE_SCALE,
  EN_CLAUDE_GAUGE_TIERS,
  EN_CLAUDE_INK_COLORS,
  EN_CLAUDE_SEGMENT_COLORS,
  type EnClaudeViewModel,
} from '@/lib/en/claude-en-view';
import {
  GAUGE,
  angleInScale,
  easeOutBack,
  pointAt,
  tierIndexInScale,
  type GaugeScale,
} from '@/lib/purity/gauge';

export type EnAiIdentityPhase = 'loading' | 'ready' | 'error';

export interface EnAiCoverageMeta {
  done: number;
  total: number;
  autoDone: number;
  interactiveLeft: number;
  manualLeft: number;
}

const GAUGE_ENDS: readonly [string, string] = ['Restricted', 'Natural'];

const SPARKS: ReadonlyArray<[number, number, number]> = [
  [-70, -48, 0],
  [64, -56, 80],
  [-84, 8, 140],
  [86, 10, 60],
  [-34, -78, 200],
  [40, -82, 120],
];

const revealedEnCardGaugeRuns = new Set<string>();

function hasRevealedEnGaugeRun(runKey: string | null): boolean {
  if (typeof window === 'undefined' || !runKey) return false;
  return revealedEnCardGaugeRuns.has(runKey) || hasRevealedGaugeRun(runKey);
}

function markEnGaugeRunRevealed(runKey: string): void {
  if (typeof window === 'undefined') return;
  revealedEnCardGaugeRuns.add(runKey);
  if (revealedEnCardGaugeRuns.size > 50) {
    const first = revealedEnCardGaugeRuns.values().next().value;
    if (first) revealedEnCardGaugeRuns.delete(first);
  }
}

interface EnScoreGaugeProps {
  value: number | null;
  tierIndex: number | null;
  runKey: string | null;
  tierName: string;
  onSettled?: (runKey: string) => void;
  scale?: GaugeScale;
  segmentColors?: readonly string[];
  ends?: readonly [string, string];
  subject?: string;
}

function EnScoreGauge({
  value,
  tierIndex,
  runKey,
  tierName,
  onSettled,
  scale = EN_CLAUDE_GAUGE_SCALE,
  segmentColors = EN_CLAUDE_SEGMENT_COLORS,
  ends = GAUGE_ENDS,
  subject = 'Claude Env Score',
}: EnScoreGaugeProps) {
  const colorsRef = useRef(segmentColors);
  useEffect(() => {
    colorsRef.current = segmentColors;
  }, [segmentColors]);

  const reduced = usePrefersReducedMotion();
  const alreadyRevealed = hasRevealedEnGaugeRun(runKey);
  const segRefs = useRef<Array<SVGPathElement | null>>([]);
  const needleRef = useRef<SVGCircleElement | null>(null);
  const numRef = useRef<HTMLElement | null>(null);
  const [drawn, setDrawn] = useState(alreadyRevealed);
  const labelId = useId();

  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  const shownRef = useRef(0);
  const settledRunRef = useRef<string | null>(null);

  useEffect(() => {
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setDrawn(true));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, []);

  useEffect(() => {
    const paint = (v: number | null, ti?: number | null) => {
      const idx = v === null ? -1 : (ti ?? tierIndexInScale(scale, v));
      segRefs.current.forEach((p, i) => p?.classList.toggle('is-on', i === idx));
      const needle = needleRef.current;
      if (needle && v !== null && idx >= 0) {
        const [x, y] = pointAt(angleInScale(scale, v, ti));
        needle.setAttribute('cx', x.toFixed(2));
        needle.setAttribute('cy', y.toFixed(2));
        needle.style.stroke = colorsRef.current[idx] ?? '';
      }
      if (numRef.current) {
        numRef.current.textContent = v === null ? '' : String(Math.round(v));
      }
    };

    if (value === null || runKey === null) {
      paint(null);
      shownRef.current = 0;
      return;
    }

    const isNewRun = settledRunRef.current !== runKey;
    const from = isNewRun ? 0 : shownRef.current;
    const finish = () => {
      paint(value, tierIndex);
      shownRef.current = value;
      settledRunRef.current = runKey;
      markEnGaugeRunRevealed(runKey);
      onSettledRef.current?.(runKey);
    };

    if (reduced || hasRevealedEnGaugeRun(runKey) || (!isNewRun && from === value)) {
      setDrawn(true);
      finish();
      return;
    }

    const duration = isNewRun ? 1500 : 700;
    const delay = isNewRun ? 380 : 0;
    paint(from);
    let raf = 0;
    const timer = window.setTimeout(() => {
      const t0 = performance.now();
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / duration);
        const v = Math.max(0, Math.min(100, from + (value - from) * easeOutBack(p)));
        paint(v);
        shownRef.current = v;
        if (p < 1) raf = requestAnimationFrame(step);
        else finish();
      };
      raf = requestAnimationFrame(step);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [value, tierIndex, runKey, reduced, scale]);

  const idle = value === null;
  const [nx, ny] = pointAt(GAUGE.start);

  return (
    <div
      className={`qc-gauge${drawn ? ' is-drawn' : ''}${idle ? ' is-idle' : ''}`}
      role="img"
      aria-labelledby={labelId}
    >
      <span id={labelId} className="sr-only">
        {idle
          ? `${subject}: ${tierName || 'Pending'}`
          : `${subject}: ${Math.round(value)} out of 100${tierName ? `, ${tierName}` : ''}`}
      </span>
      <svg viewBox={GAUGE.viewBox} aria-hidden="true">
        {scale.segmentPaths.map((d, i) => (
          <path
            key={d}
            ref={(el) => {
              segRefs.current[i] = el;
            }}
            className="qc-seg"
            pathLength={1}
            d={d}
            style={
              {
                '--k': i,
                '--qc-seg-color': segmentColors[i],
                stroke: 'var(--qc-seg-color)',
              } as CSSProperties
            }
          />
        ))}
        <circle ref={needleRef} className="qc-needle" r={5} cx={nx.toFixed(2)} cy={ny.toFixed(2)} />
      </svg>
      <div className="qc-gnum" aria-hidden="true">
        <b ref={numRef} />
        <span className="qc-tname">{tierName}</span>
      </div>
      <div className="qc-gends" aria-hidden="true">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </div>
      <div className="qc-ring" aria-hidden="true" />
      {SPARKS.map(([x, y, d]) => (
        <span
          key={`${x}-${y}`}
          className="qc-sp"
          aria-hidden="true"
          style={{ '--x': `${x}px`, '--y': `${y}px`, '--d': `${d}ms` } as CSSProperties}
        />
      ))}
    </div>
  );
}

function EnExitDriftBadge({
  drift,
  onClick,
}: {
  drift?: AiExitDrift | 'pending' | null;
  onClick?: () => void;
}) {
  if (!drift) return null;

  if (drift === 'pending') {
    return (
      <span className="qc-drift is-pending" aria-hidden="true">
        Comparing…
      </span>
    );
  }

  const cls = [
    'qc-drift',
    drift.soft ? 'is-soft' : '',
    drift.interactive ? 'is-link' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!drift.interactive) {
    return (
      <span className={cls} title={drift.title} aria-label={drift.ariaLabel}>
        <span>{drift.text}</span>
        <span className="qc-drift-ic" aria-hidden="true">
          ✓
        </span>
      </span>
    );
  }

  return (
    <button
      type="button"
      className={cls}
      title={drift.title}
      aria-label={drift.ariaLabel}
      onClick={onClick}
    >
      <span>{drift.text}</span>
    </button>
  );
}

export interface EnClaudeIdentityCardProps {
  mounted?: boolean;
  phase: EnAiIdentityPhase;
  platformName?: 'Claude';
  view: EnClaudeViewModel;
  runKey: string | null;
  displayIp: string | null;
  locLine: string | null;
  maskIp: boolean;
  copied: boolean;
  checked: { done: number; total: number } | null;
  onCopy: () => void;
  onToggleMask: () => void;
  onWhy: () => void;
  onRetry: () => void;
  drift?: AiExitDrift | 'pending' | null;
  onDriftClick?: () => void;
  coverage?: EnAiCoverageMeta | null;
  onCoverageClick?: () => void;
  officialStatus?: { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string } | null;
  onOfficialStatusClick?: () => void;
  evidenceCards?: EvidenceCardItem[];
  paths?: ThreePathSummary | null;
  onGotoPath?: (target: 'term' | 'phone') => void;
}

export function EnClaudeIdentityCard({
  mounted = true,
  phase,
  platformName = 'Claude',
  view,
  runKey,
  displayIp,
  locLine,
  maskIp,
  copied,
  checked,
  onCopy,
  onToggleMask,
  onWhy,
  onRetry,
  drift,
  onDriftClick,
  coverage,
  onCoverageClick,
  officialStatus,
  onOfficialStatusClick,
  evidenceCards,
  paths,
  onGotoPath,
}: EnClaudeIdentityCardProps) {
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedEnGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);
  const [openEvidenceIdx, setOpenEvidenceIdx] = useState<number | null>(null);

  const value = mounted && phase === 'ready' ? view.score : null;
  const tier = mounted && phase === 'ready' ? view.tierIndex : null;
  const scoring = mounted && phase === 'ready' && value === null;
  const settled =
    mounted &&
    runKey !== null &&
    (settledRun === runKey || hasRevealedEnGaugeRun(runKey)) &&
    value !== null &&
    tier !== null;
  const tierMeta = tier !== null ? EN_CLAUDE_GAUGE_TIERS[tier] : null;

  const tierName = !mounted
    ? ''
    : phase === 'loading'
      ? 'Checking'
      : phase === 'error'
        ? 'Unavailable'
        : scoring
          ? 'Evaluating'
          : settled && tierMeta
            ? tierMeta.shortGaugeLabel
            : '';

  const cardStyle: CSSProperties =
    settled && tier !== null
      ? ({
          '--qc-tier': EN_CLAUDE_SEGMENT_COLORS[tier],
          '--qc-tier-ink': EN_CLAUDE_INK_COLORS[tier],
        } as CSSProperties)
      : {};

  const cardClass = [
    'qc-card',
    'is-workbench',
    !mounted || phase === 'loading' ? 'is-loading' : '',
    settled ? 'is-done' : '',
    settled && tier === EN_CLAUDE_GAUGE_TIERS.length - 1 ? 'is-celebrate' : '',
    settled && tier === 0 ? 'is-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLongIp = Boolean(displayIp && displayIp.includes(':') && displayIp.length > 20);
  const showFacts = mounted && phase === 'ready' && view.facts.length > 0;
  const activeEvidence =
    openEvidenceIdx !== null && evidenceCards ? (evidenceCards[openEvidenceIdx] ?? null) : null;

  const mrzText =
    mounted && settled && view.mrz
      ? coverage
        ? `${view.mrz.replace(/<+$/, '')}<<COV${coverage.done}<${coverage.total}<<<<<<`
        : view.mrz
      : null;

  const handleFaqAnchorClick = (href: string) => {
    if (!href.startsWith('#') || typeof window === 'undefined') return;
    const id = href.slice(1);
    window.dispatchEvent(new CustomEvent('ipqc:open-faq', { detail: { id } }));
  };

  return (
    <section
      className={cardClass}
      style={cardStyle}
      aria-label={`${platformName} environment audit result`}
      data-nosnippet
      data-replay-block=""
    >
      <div className="qc-scan" aria-hidden="true" />

      {/* Left Spine: Score Gauge + Risk Band + 21-Cell Coverage + Official Status */}
      <div className="qc-spine">
        <EnScoreGauge
          value={value}
          tierIndex={tier}
          runKey={mounted ? runKey : null}
          tierName={tierName}
          onSettled={handleSettled}
          scale={EN_CLAUDE_GAUGE_SCALE}
          segmentColors={EN_CLAUDE_SEGMENT_COLORS}
          ends={GAUGE_ENDS}
          subject="Claude Env Score"
        />

        <div className="qc-side">
          <span>{platformName} Env Score · / 100</span>
          {!mounted ? (
            <span
              className="qc-sk"
              style={{ width: '74%', margin: '6px auto 0' }}
              aria-hidden="true"
            />
          ) : phase === 'loading' ? (
            <span className="qc-risk">Checking</span>
          ) : phase === 'error' ? (
            <span className="qc-risk">Public exit unavailable</span>
          ) : scoring ? (
            <span className="qc-risk">Scoring after all probes finish</span>
          ) : phase === 'ready' && tierMeta ? (
            <>
              <span className="qc-risk">
                {settled ? (
                  <>
                    {tierMeta.riskLabel} · <span className="qc-band">{tierMeta.range}</span>
                  </>
                ) : ' '}
              </span>
              <button type="button" className="qc-why" onClick={onWhy}>
                Why {value} pts ↓
              </button>
            </>
          ) : null}

          {mounted && coverage && phase !== 'error' ? (
            <button
              type="button"
              className="qc-cov"
              onClick={onCoverageClick}
              title="Coverage tracks checked items only and does not change the 0-100 environment score; click to view checklist"
            >
              <span className="qc-cov-top">
                <span>Checkup Coverage</span>
                <span>
                  <b>{coverage.done}</b>/{coverage.total}
                </span>
              </span>
              <span className="qc-cov-bar" aria-hidden="true">
                {Array.from({ length: coverage.total }).map((_, idx) => {
                  const cls =
                    idx < coverage.autoDone
                      ? 'is-a'
                      : idx < coverage.done
                        ? 'is-m'
                        : '';
                  return <i key={idx} className={cls} />;
                })}
              </span>
            </button>
          ) : null}

          {mounted && officialStatus ? (
            <button
              type="button"
              className="qc-sp-status"
              onClick={onOfficialStatusClick}
              title="View official Claude service status details"
            >
              <span className={`qc-dot-live is-${officialStatus.tone}`} aria-hidden="true" />
              <span>Official · {officialStatus.label}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Right Body */}
      <div className="qc-main">
        <div className="qc-body">
          <div className="qc-kicker">
            <span>{platformName} Environment Bench · Your Exit</span>
            {!mounted ? (
              <span className="qc-sk" style={{ width: 124 }} aria-hidden="true" />
            ) : coverage && phase === 'ready' ? (
              <span className="qc-kicker-r">
                <b>{coverage.autoDone}</b> auto-checked · <b>{coverage.interactiveLeft}</b> path syncs ·{' '}
                <b>{coverage.manualLeft}</b> manual
              </span>
            ) : checked && checked.total > 0 ? (
              <span>
                <b>
                  <CountUp value={checked.done} />
                </b>{' '}
                / {checked.total} checked
                {view.endpoints.length > 0 ? (
                  <span className="qc-dk"> · {view.endpoints.length} domains probed</span>
                ) : null}
              </span>
            ) : null}
          </div>

          {/* Primary Exit IP + Copy / Mask */}
          <div className="qc-iprow">
            {!mounted ? (
              <span
                className="qc-sk"
                style={{ width: 204, height: 32, borderRadius: 8 }}
                aria-hidden="true"
              />
            ) : displayIp ? (
              <>
                <span className={`qc-ip${isLongIp ? ' is-long' : ''}`} title={displayIp}>
                  <ScrambleText text={displayIp} />
                </span>
                <span className="qc-ip-actions">
                  <button
                    type="button"
                    className={`qc-mini${copied ? ' is-on' : ''}`}
                    onClick={onCopy}
                    title={maskIp ? 'Copy full IP' : 'Copy IP address'}
                    aria-label={maskIp ? 'Copy full IP' : 'Copy IP address'}
                  >
                    {copied ? 'Copied ✓' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    className={`qc-mini${maskIp ? ' is-on' : ''}`}
                    onClick={onToggleMask}
                    aria-pressed={maskIp}
                    title={
                      maskIp
                        ? 'Show full IP addresses across this page'
                        : 'Mask middle IP segments across this page for screenshots'
                    }
                  >
                    {maskIp ? 'Masked' : 'Mask'}
                  </button>
                </span>
              </>
            ) : phase === 'error' ? (
              <span className="qc-ip is-long" style={{ fontFamily: 'inherit' }}>
                Unable to detect public exit IP
              </span>
            ) : (
              <span className="qc-status">
                <span className="qc-status-dot is-live" aria-hidden="true" />
                Detecting your public exit IP…
              </span>
            )}
          </div>

          {/* Geolocation · ASN + Drift Badge */}
          {mounted && locLine ? (
            <div className={`qc-loc${drift ? ' has-drift' : ''}`}>
              <span className="qc-loc-t" title={drift ? locLine : undefined}>
                {locLine}
              </span>
              <EnExitDriftBadge drift={drift} onClick={onDriftClick} />
            </div>
          ) : !mounted || phase === 'loading' ? (
            <span className="qc-sk" style={{ width: '46%', marginTop: 8 }} aria-hidden="true" />
          ) : null}

          {/* 1-Sentence Verdict */}
          {mounted && phase === 'ready' && view.verdictSummary ? (
            <p key={runKey ?? 'verdict'} className="qc-verdict is-in">
              {view.verdictSummary}
            </p>
          ) : mounted && phase === 'error' ? (
            <div className="qc-note">
              <p style={{ margin: 0 }}>
                Check your local network connectivity and retry. Claude IP Check tests your live device exit only; static third-party IP lookups run on IP Purity Home.
              </p>
              <div className="qc-acts" style={{ marginTop: 10 }}>
                <button type="button" className="qc-btn is-primary" onClick={onRetry}>
                  Retry
                </button>
                <Link href="/en" className="qc-btn" style={{ textDecoration: 'none' }}>
                  Look up static IP on /en
                </Link>
              </div>
            </div>
          ) : (
            <>
              <span className="qc-sk is-verdict" aria-hidden="true" />
              <span className="qc-sk is-verdict2" aria-hidden="true" />
            </>
          )}
        </div>

        {/* Same-Score 4-Card Deep Evidence Strip */}
        {mounted && phase === 'ready' && evidenceCards && evidenceCards.length > 0 ? (
          <div className="qc-ev-wrap">
            <div className="qc-ev-strip" aria-label="Same-score deep evidence">
              {evidenceCards.map((item, idx) => {
                const isOpen = openEvidenceIdx === idx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`qc-ev-b${isOpen ? ' is-on' : ''}`}
                    aria-expanded={isOpen}
                    onClick={() => setOpenEvidenceIdx((prev) => (prev === idx ? null : idx))}
                  >
                    <span className="qc-ev-k">
                      <span className={`qc-ev-dot is-${item.tone}`} aria-hidden="true" />
                      <span>{item.headline}</span>
                    </span>
                    <span className="qc-ev-s">{item.subtitle} · Source &amp; limits</span>
                  </button>
                );
              })}
            </div>
            {activeEvidence ? (
              <div
                className="qc-ev-pop"
                role="region"
                aria-label={`${activeEvidence.headline} evidence details`}
              >
                <div>
                  <b>Source</b>
                  {activeEvidence.source}
                  {activeEvidence.href ? (
                    <a
                      href={activeEvidence.href}
                      className="qc-lookup"
                      style={{ marginLeft: 8 }}
                      onClick={() => handleFaqAnchorClick(activeEvidence.href!)}
                    >
                      See definition ↓
                    </a>
                  ) : null}
                </div>
                <div>
                  <b>Window</b>
                  {activeEvidence.windowLabel}
                </div>
                <div className="is-cant">
                  <b>What It Cannot Prove</b>
                  {activeEvidence.cannotTell}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 6 Fixed Facts */}
        <dl className="qc-facts" key={mounted ? (runKey ?? phase) : 'ssr'}>
          {showFacts
            ? view.facts.map((f, i) => (
                <div
                  key={f.key}
                  id={`qc-fact-${f.key}`}
                  className={`qc-fact qc-jump is-in ${TONE_CLASS[f.tone]}`}
                  style={{ '--i': i } as CSSProperties}
                >
                  <dt>{f.label}</dt>
                  <dd>
                    <span className="qc-dot" aria-hidden="true" />
                    {f.href?.startsWith('#') ? (
                      <a
                        href={f.href}
                        title="Jump to definition below"
                        onClick={() => handleFaqAnchorClick(f.href!)}
                      >
                        {f.value} ↓
                      </a>
                    ) : f.href ? (
                      <Link href={f.href} title="View full IP Purity breakdown">
                        {f.value} ↗
                      </Link>
                    ) : (
                      f.value
                    )}
                  </dd>
                </div>
              ))
            : EN_CLAUDE_FACT_LABELS.map((f) => (
                <div key={f.key} className="qc-fact">
                  <dt>{f.label}</dt>
                  <dd>
                    {mounted && phase === 'error' ? (
                      <span style={{ color: 'var(--ink-muted)', fontWeight: 500 }}>—</span>
                    ) : (
                      <span className="qc-sk" aria-hidden="true" />
                    )}
                  </dd>
                </div>
              ))}
        </dl>

        {/* 3 Access Paths At-a-Glance */}
        {mounted && phase === 'ready' && paths ? (
          <div className="qc-paths" aria-label="Three access paths egress comparison">
            <div className="qc-paths-h">
              <span>3 Access Paths · Egress Comparison</span>
              <span>{paths.checkedCount}/3 checked</span>
            </div>

            <div className={`qc-path is-${paths.browser.tone}`}>
              <div className="qc-path-h">
                <b>① Browser</b>
                <span className={`qc-pill is-${paths.browser.tone}`}>Auto</span>
              </div>
              <div className="qc-path-v">{paths.browser.headline}</div>
              <div className="qc-path-s">{paths.browser.detail}</div>
            </div>

            <div className={`qc-path is-${paths.terminal.checked ? paths.terminal.tone : 'neutral'}`}>
              <div className="qc-path-h">
                <b>② Claude Code CLI</b>
                <span
                  className={`qc-pill is-${paths.terminal.checked ? paths.terminal.tone : 'neutral'}`}
                >
                  {paths.terminal.checked ? 'Synced' : 'Unchecked'}
                </span>
              </div>
              <div className={`qc-path-v${paths.terminal.checked ? '' : ' is-muted'}`}>
                {paths.terminal.headline}
              </div>
              <div className="qc-path-s">{paths.terminal.detail}</div>
              {onGotoPath ? (
                <button
                  type="button"
                  className={`qc-path-btn${paths.terminal.checked ? '' : ' is-pri'}`}
                  onClick={() => onGotoPath('term')}
                >
                  {paths.terminal.checked ? 'View CLI details →' : 'Verify CLI →'}
                </button>
              ) : null}
            </div>

            <div className={`qc-path is-${paths.mobile.checked ? paths.mobile.tone : 'neutral'}`}>
              <div className="qc-path-h">
                <b>③ Mobile App</b>
                <span
                  className={`qc-pill is-${paths.mobile.checked ? paths.mobile.tone : 'neutral'}`}
                >
                  {paths.mobile.checked ? 'Synced' : 'Unchecked'}
                </span>
              </div>
              <div className={`qc-path-v${paths.mobile.checked ? '' : ' is-muted'}`}>
                {paths.mobile.headline}
              </div>
              <div className="qc-path-s">{paths.mobile.detail}</div>
              {onGotoPath ? (
                <button
                  type="button"
                  className="qc-path-btn"
                  onClick={() => onGotoPath('phone')}
                >
                  {paths.mobile.checked ? 'View mobile details →' : 'Scan QR →'}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* MRZ Fingerprint Footer */}
      <TypeLine
        className="qc-mrz"
        text={mrzText}
        runKey={mounted ? runKey : null}
        placeholder={mounted && (phase === 'loading' || scoring) ? 'IPQC<<CLAUDE<<SCANNING...' : ' '}
      />
    </section>
  );
}
