'use client';

/**
 * AI 专页「环境身份页」主卡：左侧书脊放五档环境分仪表，右侧放地址、一句话结论和六条固定事实，底部机读行
 *
 * 和首页纯净度身份页同一套外观（qc- 类、动效、打码、复制），区别：
 * - 仪表是 AI 环境分的五档刻度，分数只来自 AI 评估（检测完成前仪表空转，绝不借用纯净度分）；
 * - 档位、档名取引擎给的 tier，不按分数重算；
 * - 事实是 地区支持 / 接口连通 / 网络类型 / IP 纯净度 / 线路一致 / 本机泄露。
 * 档位色只在指针落定后写入（--qc-tier），扫动过程中书脊保持中性灰。
 */
import Link from 'next/link';
import { useCallback, useState, type CSSProperties } from 'react';
import { CountUp, ScrambleText, TypeLine } from '@/components/purity/motion';
import { hasRevealedGaugeRun, ScoreGauge } from '@/components/purity/ScoreGauge';
import { TONE_CLASS } from '@/components/purity/IdentityCard';
import {
  AI_FACT_LABELS,
  AI_GAUGE_SCALE,
  AI_GAUGE_TIERS,
  AI_INK_COLORS,
  AI_SEGMENT_COLORS,
  type AiPageView,
} from '@/lib/ai-page/view-model';

export type AiIdentityPhase = 'loading' | 'ready' | 'error';

/** 仪表两端的小字 */
const GAUGE_ENDS: readonly [string, string] = ['受限', '自然'];

interface AiIdentityCardProps {
  phase: AiIdentityPhase;
  platformName: 'Claude' | 'ChatGPT' | 'Gemini';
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
}: AiIdentityCardProps) {
  // 指针落定的那次检测；从缓存秒开、已揭晓过的检测直接视为已落定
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
    phase === 'loading' ? 'is-loading' : '',
    settled ? 'is-done' : '',
    settled && tier === AI_GAUGE_TIERS.length - 1 ? 'is-celebrate' : '',
    settled && tier === 0 ? 'is-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLongIp = Boolean(displayIp && displayIp.includes(':') && displayIp.length > 20);
  const showFacts = phase === 'ready' && view.facts.length > 0;

  return (
    <section className={cardClass} style={cardStyle} aria-label={`${platformName} 环境检测结果`} data-nosnippet>
      <div className="qc-scan" aria-hidden="true" />

      {/* ---- 书脊：五档环境分仪表 + 档位说明 ---- */}
      <div className="qc-spine">
        <ScoreGauge
          value={value}
          tierIndex={tier}
          runKey={runKey}
          tierName={tierName}
          onSettled={handleSettled}
          scale={AI_GAUGE_SCALE}
          segmentColors={AI_SEGMENT_COLORS}
          ends={GAUGE_ENDS}
          subject={`${platformName} 环境分`}
        />
        <div className="qc-side">
          {platformName} 环境分 · 满分 100
          {phase === 'loading' ? (
            <span className="qc-risk">正在检测</span>
          ) : scoring ? (
            <span className="qc-risk">等全部探测完成后打分</span>
          ) : phase === 'ready' && tierMeta ? (
            <>
              <span className="qc-risk">
                {settled ? `${tierMeta.riskLabel} · ${tierMeta.range}` : ' '}
              </span>
              <button type="button" className="qc-why" onClick={onWhy}>
                为什么是 {value} 分 ↓
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* ---- 正文 ---- */}
      <div className="qc-main">
        <div className="qc-body">
          <div className="qc-kicker">
            <span>{platformName} 环境检测 · 你的出口</span>
            {checked && checked.total > 0 ? (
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
                <button type="button" className={`qc-mini${copied ? ' is-on' : ''}`} onClick={onCopy}>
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

          {/* 归属地 · ASN */}
          {locLine ? (
            <div className="qc-loc">{locLine}</div>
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
        </div>

        {/* 六条固定事实：顺序永远不变 */}
        <dl className="qc-facts" key={runKey ?? phase}>
          {showFacts
            ? view.facts.map((f, i) => (
                <div
                  key={f.key}
                  className={`qc-fact is-in ${TONE_CLASS[f.tone]}`}
                  style={{ '--i': i } as CSSProperties}
                >
                  <dt>{f.label}</dt>
                  <dd>
                    <span className="qc-dot" aria-hidden="true" />
                    {f.href?.startsWith('#') ? (
                      // 本页锚点用原生 <a>：浏览器会触发 hashchange，常见问题折叠面板据此自动展开
                      <a href={f.href} title="这是什么意思？看页面下方的解释">
                        {/* 用"↓"表示跳到本页下方；不用问号，免得"已核实"读起来像存疑 */}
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
        text={settled ? view.mrz : null}
        runKey={runKey}
        placeholder={phase === 'loading' || scoring ? `IPQC<<${platformName.toUpperCase()}<< 正在核验 …` : ' '}
      />
    </section>
  );
}
