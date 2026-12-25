'use client';

/**
 * IP 质检身份页主卡：左侧书脊放仪表，右侧放地址、一句话结论和六条固定事实，底部是机读行
 *
 * 三种外观：
 * - loading：还没拿到 IP 报告，显示骨架和球面扫描光带；
 * - ready：有报告，仪表扫到分数后书脊变成档位色，事实逐条出现，机读行打字；
 * - error：没能识别出口，保留重试和查指定 IP 两个出口。
 * 档位色只在光环收拢后才写到卡片上（--qc-tier），扫动过程中书脊保持中性灰。
 */
import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { GAUGE_TIERS, tierIndexOfGrade } from '@/lib/purity/gauge';
import { FACT_LABELS, type PurityView, type ViewTone } from '@/lib/purity/view-model';
import type { IpReport } from '@/types/ipqc';
import { CountUp, ScrambleText, TypeLine } from './motion';
import { hasRevealedGaugeRun, ScoreGauge } from './ScoreGauge';

/** 语义色 → 类名 */
export const TONE_CLASS: Record<ViewTone, string> = {
  ok: 'qc-ok',
  warn: 'qc-warn',
  bad: 'qc-bad',
  neutral: 'qc-neu',
};

export type IdentityPhase = 'loading' | 'ready' | 'error';

interface IdentityCardProps {
  phase: IdentityPhase;
  scanComplete: boolean;
  mode: 'self' | 'lookup';
  view: PurityView;
  report: IpReport | null;
  /** 一次检测的标识（开始时间 + IP），变了就重播入场 */
  runKey: string | null;
  /** 已按打码状态处理过的地址 */
  displayIp: string | null;
  /** 归属地一行：🇺🇸 美国 · 洛杉矶 · AS25820 IT7 Networks */
  locLine: string | null;
  maskIp: boolean;
  copied: boolean;
  errorText?: string | null;
  /** 正文底部的附加提示（离线保底结果 + 重试在线核验等） */
  notice?: ReactNode;
  onCopy: () => void;
  onToggleMask: () => void;
  onWhy: () => void;
  onRetry: () => void;
  /** 首页才有：出错时引导去查指定 IP */
  onSearch?: () => void;
}

export function IdentityCard({
  phase,
  scanComplete,
  mode,
  view,
  report,
  runKey,
  displayIp,
  locLine,
  maskIp,
  copied,
  errorText,
  notice,
  onCopy,
  onToggleMask,
  onWhy,
  onRetry,
  onSearch,
}: IdentityCardProps) {
  // 光环收拢的那次检测；和当前 runKey 相同才算"已落定"（从缓存秒开已揭晓过的检测直接视为已落定）
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);

  const value = phase === 'ready' ? (report?.score.value ?? null) : null;
  const tier = phase === 'ready' ? tierIndexOfGrade(report?.score.grade) : null;
  const settled =
    runKey !== null &&
    (settledRun === runKey || hasRevealedGaugeRun(runKey)) &&
    value !== null &&
    tier !== null;
  const tierMeta = tier !== null ? GAUGE_TIERS[tier] : null;

  // 仪表中间的小字
  const tierName =
    phase === 'loading'
      ? '检测中'
      : phase === 'error'
        ? '未识别'
        : tier === null
          ? '证据不足'
          : settled && tierMeta
            ? tierMeta.shortLabel
            : '';

  // 档位色只在落定后写入，驱动书脊底色、档名字色、光环颜色
  const cardStyle: CSSProperties =
    settled && tier !== null
      ? ({ '--qc-tier': `var(--vivid-tier${tier + 1})`, '--qc-tier-ink': `var(--tone-tier${tier + 1})` } as CSSProperties)
      : {};

  const cardClass = [
    'qc-card',
    settled ? 'is-done' : '',
    settled && tier === 5 ? 'is-celebrate' : '',
    settled && tier === 0 ? 'is-danger' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLongIp = Boolean(displayIp && displayIp.includes(':') && displayIp.length > 20);

  return (
    <section
      className={cardClass}
      style={cardStyle}
      aria-label="IP 纯净度检测结果"
      data-nosnippet
      data-replay-block=""
    >
      {/* ---- 书脊：仪表 + 档位说明 ---- */}
      <div className="qc-spine">
        <ScoreGauge
          scanComplete={scanComplete}
          value={value}
          tierIndex={tier}
          runKey={runKey}
          tierName={tierName}
          onSettled={handleSettled}
          loading={phase === 'loading'}
        />
        <div className="qc-side">
          {phase === 'loading' ? (
            <span className="qc-scale-caption">满分 100 · 正在打分</span>
          ) : phase === 'error' ? (
            <span className="qc-scale-caption">满分 100</span>
          ) : tier === null ? (
            <span className="qc-scale-caption">独立信号源不足，不强行打分</span>
          ) : (
            <>
              <span className="qc-scale-caption">
                <span>满分 100</span>
                <span aria-hidden="true">·</span>
                <span className="qc-band">当前档 {tierMeta?.range}</span>
              </span>
              <button type="button" className="qc-why" onClick={onWhy}>
                为什么是 {value} 分 ↓
              </button>
            </>
          )}
        </div>
      </div>

      {/* ---- 正文 ---- */}
      <div className="qc-main">
        <div className="qc-body">
          <div className="qc-kicker">
            <span>IP 质检身份页 · {mode === 'self' ? '你的出口' : '指定查询'}</span>
            {report ? (
              <span>
                已核验 <b><CountUp value={view.checkedCount} /></b> 项
                {view.sourceCount > 0 ? ` · ${view.sourceCount} 个独立源` : ''}
              </span>
            ) : phase === 'loading' ? (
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
                正在识别{mode === 'self' ? '你的公网出口 IP' : '目标 IP'}…
              </span>
            )}
          </div>

          {/* 归属地 · ASN */}
          {locLine ? (
            <div className="qc-loc">{locLine}</div>
          ) : phase === 'loading' ? (
            <span className="qc-sk" style={{ width: '46%', marginTop: 8 }} aria-hidden="true" />
          ) : null}

          {/* 一句话结论（只说 IP 本身） */}
          {phase === 'ready' && view.verdict ? (
            <p key={runKey ?? 'verdict'} className="qc-verdict is-in">
              {view.verdict}
            </p>
          ) : phase === 'ready' ? (
            <p className="qc-note">独立信号源不足，暂不下结论；下面是已经拿到的事实。</p>
          ) : phase === 'loading' ? (
            <>
              <span className="qc-sk is-verdict" aria-hidden="true" />
              <span className="qc-sk is-verdict2" aria-hidden="true" />
            </>
          ) : (
            <div className="qc-note">
              <p style={{ margin: 0 }}>{errorText || '当前网络环境没能拿到公网出口地址，可以检查网络后重试。'}</p>
              <div className="qc-acts" style={{ marginTop: 10 }}>
                <button type="button" className="qc-btn is-primary" onClick={onRetry}>
                  重新识别
                </button>
                {onSearch ? (
                  <button type="button" className="qc-btn" onClick={onSearch}>
                    查询指定 IP
                  </button>
                ) : null}
              </div>
            </div>
          )}

          {notice}
        </div>

        {/* 六条固定事实：顺序永远不变 */}
        <dl className="qc-facts" key={runKey ?? phase}>
          {phase === 'ready' && view.facts.length > 0
            ? view.facts.map((f, i) => (
                <div
                  key={f.key}
                  className={`qc-fact is-in ${TONE_CLASS[f.tone]}`}
                  style={{ '--i': i } as CSSProperties}
                >
                  <dt>{f.label}</dt>
                  <dd>
                    <span className="qc-dot" aria-hidden="true" />
                    {f.value}
                  </dd>
                </div>
              ))
            : FACT_LABELS.map((f) => (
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
        placeholder={
          phase === 'loading'
            ? 'IPQC<< 正在核验 …'
            : phase === 'ready' && tier === null
              ? 'IPQC<< 证据不足，不生成指纹'
              : ' '
        }
      />
    </section>
  );
}
