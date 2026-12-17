'use client';

/**
 * AI 专页「环境身份页」主卡（方向 B 仪器工作台升级版）：
 * - 左侧书脊：五档环境分仪表 + 档位说明 +（/claude）21 格体检覆盖度条与官方状态指示灯；
 * - 右侧正文：IP 地址与打码复制 + 归属地与漂移徽章 + 一句话结论 +（/claude）同分不同命四连证 + 六条固定事实 +（/claude）三端路径直览；
 * - 底部：机读行（含覆盖度摘要）。
 *
 * 档位色只在指针落定后写入（--qc-tier），扫动过程中书脊保持中性灰。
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
  /** 归属地行尾「与上次对比」轻徽章（无历史时不传或 null） */
  drift?: AiExitDrift | 'pending' | null;
  onDriftClick?: () => void;
  /** 方向 B（仅 /claude 挂载后）：21 项体检覆盖度（绝不影响 0-100 分） */
  coverage?: AiCoverageMeta | null;
  onCoverageClick?: () => void;
  /** 方向 B（仅 /claude 挂载后）：书脊底部精简官方状态灯 */
  officialStatus?: { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string } | null;
  onOfficialStatusClick?: () => void;
  /** 方向 B（仅 /claude 挂载后）：同分不同命四连证 */
  evidenceCards?: EvidenceCardItem[];
  /** 方向 B（仅 /claude 挂载后）：三端路径直览 */
  paths?: ThreePathSummary | null;
  onGotoPath?: (target: 'term' | 'phone') => void;
  quickTasks?: ReactNode;
  isScanning?: boolean;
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
  officialStatus,
  onOfficialStatusClick,
  evidenceCards,
  paths,
  onGotoPath,
  quickTasks,
  isScanning = false,
}: AiIdentityCardProps) {
  // 指针落定的那次检测；从缓存秒开、已揭晓过的检测直接视为已落定
  const [settledRun, setSettledRun] = useState<string | null>(() =>
    hasRevealedGaugeRun(runKey) ? runKey : null,
  );
  const handleSettled = useCallback((key: string) => setSettledRun(key), []);
  const [openEvidenceIdx, setOpenEvidenceIdx] = useState<number | null>(null);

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
    coverage ? 'is-workbench' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isLongIp = Boolean(displayIp && displayIp.includes(':') && displayIp.length > 20);
  const showFacts = phase === 'ready' && view.facts.length > 0;
  const activeEvidence =
    openEvidenceIdx !== null && evidenceCards ? (evidenceCards[openEvidenceIdx] ?? null) : null;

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
      <div className="qc-scan" aria-hidden="true" />

      {/* ---- 书脊：五档环境分仪表 + 档位说明 + 覆盖度条 + 官方状态 ---- */}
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

          {/* 方向 B：21 格体检覆盖度条（只出覆盖度，绝不改分） */}
          {coverage && phase !== 'error' ? (
            <button
              type="button"
              className="qc-cov"
              onClick={onCoverageClick}
              title="只出体检覆盖度，不参与 0-100 网络环境分计算；点击查看体检清单"
            >
              <span className="qc-cov-top">
                <span>体检覆盖度</span>
                <span>
                  <b>{coverage.done}</b>/{coverage.total} 项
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

          {/* 方向 B：书脊底部官方状态指示灯（仅客户端挂载且状态返回后显示） */}
          {officialStatus ? (
            <button
              type="button"
              className="qc-sp-status"
              onClick={onOfficialStatusClick}
              title="查看 Claude 官方服务状态详情"
            >
              <span className={`qc-dot-live is-${officialStatus.tone}`} aria-hidden="true" />
              <span>官方状态 · {officialStatus.label}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* ---- 正文 ---- */}
      <div className="qc-main">
        <div className="qc-body">
          <div className="qc-kicker">
            <span>{coverage ? `${platformName} 环境体检台 · 你的出口` : `${platformName} 环境检测 · 你的出口`}</span>
            {coverage && phase === 'ready' ? (
              <span className="qc-kicker-r">
                自动 <b>{coverage.autoDone}</b> · 联动 <b>{coverage.interactiveDone}</b> · 手动{' '}
                <b>{coverage.manualDone}</b> · 待核对 <b>{coverage.total - coverage.done}</b>
              </span>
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

          {/* 归属地 · ASN + 与上次对比徽章 */}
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

        {/* 方向 B：同分不同命四连证（点击展开来源、时间窗口与诚实边界） */}
        {phase === 'ready' && evidenceCards && evidenceCards.length > 0 ? (
          <div className="qc-ev-wrap">
            <div className="qc-ev-strip" aria-label="同分不同命：四项深层证据">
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
                    <span className="qc-ev-s">{item.subtitle} · 来源与边界</span>
                  </button>
                );
              })}
            </div>
            {activeEvidence ? (
              <div className="qc-ev-pop" role="region" aria-label={`${activeEvidence.headline} 证据说明`}>
                <div>
                  <b>来源</b>
                  {activeEvidence.source}
                  {activeEvidence.href ? (
                    <a href={activeEvidence.href} className="qc-lookup" style={{ marginLeft: 8 }}>
                      看判定口径 ↓
                    </a>
                  ) : null}
                </div>
                <div>
                  <b>时间窗口</b>
                  {activeEvidence.windowLabel}
                </div>
                <div className="is-cant">
                  <b>说明不了什么</b>
                  {activeEvidence.cannotTell}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 六条固定事实：顺序永远不变（保留 SSR 骨架与双 ISP / 首页纯净度链接） */}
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

        {/* 方向 B：三条使用路径一行直览（① 浏览器 ② Claude Code 终端 ③ 手机 App） */}
        {phase === 'ready' && paths ? (
          <div className="qc-paths" aria-label="三条使用路径出口对照">
            <div className="qc-paths-h">
              <span>三条使用路径 · 出口对照</span>
              <span>{paths.checkedCount}/3 已测</span>
            </div>

            <div className={`qc-path is-${paths.browser.tone}`}>
              <div className="qc-path-h">
                <b>① 浏览器</b>
                <span className={`qc-pill is-${paths.browser.tone}`}>自动</span>
              </div>
              <div className="qc-path-v">{paths.browser.headline}</div>
              <div className="qc-path-s">{paths.browser.detail}</div>
            </div>

            <div className={`qc-path is-${paths.terminal.checked ? paths.terminal.tone : 'neutral'}`}>
              <div className="qc-path-h">
                <b>② Claude Code 终端</b>
                <span className={`qc-pill is-${paths.terminal.checked ? paths.terminal.tone : 'neutral'}`}>
                  {paths.terminal.checked ? '已回传' : '未核对'}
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
                  {paths.terminal.checked ? '查看终端详情 →' : '一键核对 →'}
                </button>
              ) : null}
            </div>

            <div className={`qc-path is-${paths.mobile.checked ? paths.mobile.tone : 'neutral'}`}>
              <div className="qc-path-h">
                <b>③ 另一台设备</b>
                <span className={`qc-pill is-${paths.mobile.checked ? paths.mobile.tone : 'neutral'}`}>
                  {paths.mobile.checked ? '已回传' : '未测'}
                </span>
              </div>
              <div className={`qc-path-v${paths.mobile.checked ? '' : ' is-muted'}`}>
                {paths.mobile.headline}
              </div>
              <div className="qc-path-s">{paths.mobile.checked ? paths.mobile.detail : '用另一台设备的浏览器核对出口，无法直接测量 App。'}</div>
              {onGotoPath ? (
                <button
                  type="button"
                  className="qc-path-btn"
                  onClick={() => onGotoPath('phone')}
                >
                  {paths.mobile.checked ? '查看手机详情 →' : '跨设备核对 →'}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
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
