'use client';

/**
 * AI 专页「环境身份页」主卡（回归首页黄金比例：高 ~450px，零卡中卡，左书脊垂直居中）
 * - 左侧书脊：五档环境分仪表 + 当前档区间 + "为什么是 N 分 ↓"
 * - 右侧正文：眉题（含轻量覆盖度计数）+ IP 与复制/打码 + 归属地与极轻漂移提示 + 一句话结论 + 最多 3 枚轻动作按钮 + 六条固定事实
 * - 底部：机读行
 *
 * 档位色只在光环收拢后写入（--qc-tier），扫动过程中书脊保持中性灰。
 */
import Link from 'next/link';
import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { CountUp, ScrambleText, TypeLine } from '@/components/purity/motion';
import { hasRevealedGaugeRun, ScoreGauge } from '@/components/purity/ScoreGauge';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import type { EvidenceCardItem, ThreePathSummary } from '@/lib/ai-page/checkup-model';
import {
  AI_FACT_LABELS,
  AI_GAUGE_SCALE,
  AI_GAUGE_TIERS,
  AI_INK_COLORS,
  AI_SEGMENT_COLORS,
  type AiExitDrift,
  type AiPageView,
} from '@/lib/ai-page/view-model';
import { ExitDriftBadge } from './ExitDriftBadge';

export type AiIdentityPhase = 'loading' | 'ready' | 'error';

/** 仪表两端的小字 */
const GAUGE_ENDS: readonly [string, string] = ['受限', '自然'];

export interface AiCoverageMeta {
  done: number;
  total: number;
  autoDone: number;
  interactiveDone: number;
  manualDone: number;
}

interface AiIdentityCardProps {
  phase: AiIdentityPhase;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  view: AiPageView;
  /** 一次检测的标识（平台 + 开始时间 + IP），变了就重播入场 */
  runKey: string | null;
  /** 已按打码状态处理过的主地址 */
  displayIp: string | null;
  /** 归属地一行：🇺🇸 美国 · 洛杉矶 · AS25820 IT7 Networks */
  locLine: string | null;
  maskIp: boolean;
  copied: boolean;
  /** 已出结果的体检项数 / 总数 */
  checked: { done: number; total: number } | null;
  onCopy: () => void;
  onToggleMask: () => void;
  onWhy: () => void;
  onRetry: () => void;
  /** 归属地行尾「与上次对比」轻提示（无历史时不传或 null） */
  drift?: AiExitDrift | 'pending' | null;
  onDriftClick?: () => void;
  /** 体检覆盖度计数（仅展示为眉题右侧极轻数字，不撑高书脊） */
  coverage?: AiCoverageMeta | null;
  onCoverageClick?: () => void;
  /** 保留类型兼容：深层证据与三端路径已移出主卡至下方统一区块 */
  officialStatus?: { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string } | null;
  onOfficialStatusClick?: () => void;
  evidenceCards?: EvidenceCardItem[];
  paths?: ThreePathSummary | null;
  onGotoPath?: (target: 'term' | 'phone') => void;
  quickTasks?: ReactNode;
  scanComplete: boolean;
}

export function AiIdentityCard({
  phase,
  platformName,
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
  quickTasks,
  scanComplete,
}: AiIdentityCardProps) {
  // 光环收拢的那次检测；从缓存秒开、已揭晓过的检测直接视为已落定
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);

  const value = phase === 'ready' ? view.score : null;
  const tier = phase === 'ready' ? view.tierIndex : null;
  // 有 IP 报告、但 AI 评估还没出来（要等全部探测结束）
  const scoring = phase === 'ready' && value === null;
  const settled =
    runKey !== null &&
    (settledRun === runKey || hasRevealedGaugeRun(runKey)) &&
    value !== null &&
    tier !== null;
  const tierMeta = tier !== null ? AI_GAUGE_TIERS[tier] : null;

  // 仪表中间的小字
  const tierName =
    phase === 'loading'
      ? '检测中'
      : phase === 'error'
        ? '未识别'
        : scoring
          ? '评估中'
          : settled && tierMeta
            ? tierMeta.label
            : '';

  // 档位色只在落定后写入，驱动书脊底色、档名字色、光环颜色
  const cardStyle: CSSProperties =
    settled && tier !== null
      ? ({ '--qc-tier': AI_SEGMENT_COLORS[tier], '--qc-tier-ink': AI_INK_COLORS[tier] } as CSSProperties)
      : {};

  const cardClass = [
    'qc-card',
    settled ? 'is-done' : '',
    settled && tier === AI_GAUGE_TIERS.length - 1 ? 'is-celebrate' : '',
    settled && tier === 0 ? 'is-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLongIp = Boolean(displayIp && displayIp.includes(':') && displayIp.length > 20);
  const showFacts = phase === 'ready' && view.facts.length > 0;

  const mrzText =
    settled && view.mrz
      ? coverage
        ? `${view.mrz.replace(/<+$/, '')}<<COV${coverage.done}<${coverage.total}<<<<<<`
        : view.mrz
      : null;

  return (
    <section
      className={cardClass}
      style={cardStyle}
      aria-label={`${platformName} 环境检测结果`}
      data-nosnippet
      data-replay-block=""
    >
      {/* ---- 书脊：与首页一致的居中仪表 + 档位说明 ---- */}
      <div className="qc-spine">
        <ScoreGauge
          scanComplete={scanComplete}
          value={value}
          tierIndex={tier}
          runKey={runKey}
          tierName={tierName}
          onSettled={handleSettled}
          scale={AI_GAUGE_SCALE}
          segmentColors={AI_SEGMENT_COLORS}
          ends={GAUGE_ENDS}
          subject={`${platformName} 环境分`}
          loading={phase === 'loading' || scoring}
        />
        <div className="qc-side">
          {phase === 'loading' ? (
            <span className="qc-scale-caption">{platformName} 环境分 · 正在检测</span>
          ) : scoring ? (
            <span className="qc-scale-caption">等全部探测完成后打分</span>
          ) : phase === 'ready' && tierMeta ? (
            <>
              <span className="qc-scale-caption">
                <span>满分 100</span>
                <span aria-hidden="true">·</span>
                <span className="qc-band">当前档 {tierMeta.range}</span>
              </span>
              <button type="button" className="qc-why" onClick={onWhy}>
                为什么是 {value} 分 ↓
              </button>
            </>
          ) : (
            <span className="qc-scale-caption">{platformName} 环境分 · 满分 100</span>
          )}
        </div>
      </div>

      {/* ---- 正文 ---- */}
      <div className="qc-main">
        <div className="qc-body">
          <div className="qc-kicker">
            <span>{platformName} 环境检测 · 你的出口</span>
            {coverage && phase === 'ready' ? (
              onCoverageClick ? (
                <button
                  type="button"
                  className="qc-kicker-btn"
                  onClick={onCoverageClick}
                  title="查看完整环境体检清单"
                >
                  已核对 <b>{coverage.done}</b> / {coverage.total} 项
                </button>
              ) : (
                <span>
                  已核对 <b>{coverage.done}</b> / {coverage.total} 项
                </span>
              )
            ) : checked && checked.total > 0 ? (
              <span>
                已核验 <b><CountUp value={checked.done} /></b> / {checked.total} 项
                {view.endpoints.length > 0 ? (
                  <span className="qc-dk"> · {view.endpoints.length} 个域名实测</span>
                ) : null}
              </span>
            ) : phase !== 'error' ? (
              <span>正在核验…</span>
            ) : null}
          </div>

          {/* 地址行 */}
          <div className="qc-iprow">
            {displayIp ? (
              <>
                <span className={`qc-ip${isLongIp ? ' is-long' : ''}`} title={displayIp}>
                  <ScrambleText text={displayIp} />
                </span>
                <span className="qc-ip-actions">
                  <button
                    type="button"
                    className={`qc-mini${copied ? ' is-on' : ''}`}
                    onClick={onCopy}
                    title={maskIp ? '复制完整 IP' : '复制 IP 地址'}
                    aria-label={maskIp ? '复制完整 IP' : '复制 IP 地址'}
                  >
                    {copied ? '已复制 ✓' : '复制'}
                  </button>
                  <button
                    type="button"
                    className={`qc-mini${maskIp ? ' is-on' : ''}`}
                    onClick={onToggleMask}
                    aria-pressed={maskIp}
                    title={maskIp ? '恢复显示完整 IP' : '隐藏页面上所有 IP 的中间段，方便截图'}
                  >
                    {maskIp ? '已打码' : '打码'}
                  </button>
                </span>
              </>
            ) : phase === 'error' ? (
              <span className="qc-ip is-long" style={{ fontFamily: 'inherit' }}>
                暂未能识别公网出口
              </span>
            ) : (
              <span className="qc-status">
                <span className="qc-status-dot is-live" aria-hidden="true" />
                正在识别你的公网出口 IP…
              </span>
            )}
          </div>

          {/* 归属地 · ASN + 极轻漂移提示 */}
          {locLine ? (
            <div className={`qc-loc${drift ? ' has-drift' : ''}`}>
              <span className="qc-loc-t" title={drift ? locLine : undefined}>
                {locLine}
              </span>
              <ExitDriftBadge drift={drift} onClick={onDriftClick} />
            </div>
          ) : phase === 'loading' ? (
            <span className="qc-sk" style={{ width: '46%', marginTop: 8 }} aria-hidden="true" />
          ) : null}

          {/* 一句话结论（由事实拼出） */}
          {phase === 'ready' && view.verdict ? (
            <p key={runKey ?? 'verdict'} className="qc-verdict is-in">
              {view.verdict}
            </p>
          ) : phase === 'error' ? (
            <div className="qc-note">
              <p style={{ margin: 0 }}>
                请检查本机网络连接后重试；AI 平台检测仅支持本机出口实测，查其他 IP 纯净度请前往首页。
              </p>
              <div className="qc-acts" style={{ marginTop: 10 }}>
                <button type="button" className="qc-btn is-primary" onClick={onRetry}>
                  重新识别
                </button>
                <Link href="/" className="qc-btn" style={{ textDecoration: 'none' }}>
                  去首页查指定 IP
                </Link>
              </div>
            </div>
          ) : (
            <>
              <span className="qc-sk is-verdict" aria-hidden="true" />
              <span className="qc-sk is-verdict2" aria-hidden="true" />
            </>
          )}
          {quickTasks}
        </div>

        {/* 六条固定事实：顺序永远不变，高度与首页完全一致 */}
        <dl className="qc-facts" key={runKey ?? phase}>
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
                      <a href={f.href} title="这是什么意思？看页面下方的解释">
                        {f.value} ↓
                      </a>
                    ) : f.href ? (
                      <Link href={f.href} title="去首页看 IP 纯净度明细">
                        {f.value} ↗
                      </Link>
                    ) : (
                      f.value
                    )}
                  </dd>
                </div>
              ))
            : AI_FACT_LABELS.map((f) => (
                <div key={f.key} className="qc-fact">
                  <dt>{f.label}</dt>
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
      </div>

      {/* 机读行：落定后逐字打出 */}
      <TypeLine
        className="qc-mrz"
        text={mrzText}
        runKey={runKey}
        placeholder={phase === 'loading' || scoring ? `IPQC<<${platformName.toUpperCase()}<< 正在核验 …` : ' '}
      />
    </section>
  );
}
