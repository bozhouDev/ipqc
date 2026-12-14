'use client';

import { ArrowRight, Check, ChevronDown, Copy, Info, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  formatSafetyLevelLabel,
  formatSafetyOverallBadge,
} from '@/lib/scoring/network-boost-rules';
import {
  BOOST_ALL_OS,
  BOOST_SAFETY_CORP_NOTE,
  BOOST_SAFETY_OS_GUIDE,
} from '@/lib/tools/network-boost-presets';
import type {
  BoostEnvId,
  BoostOs,
  BoostReport,
  BoostRetestComparison,
  BoostSafetyCheckKey,
  BoostSafetyLevel,
  BoostSafetyRetestSummary,
  BoostStepItem,
} from '@/lib/tools/network-boost-types';
import { copyToClipboard, SAFE_DOM_SAFETY_ID } from './client-utils';
import s from './network-boost.module.css';

interface SecurityCheckCardProps {
  report: BoostReport;
  retest: BoostRetestComparison | null;
  os: BoostOs;
  osCustom: boolean;
  env: BoostEnvId | '';
  envDisplayLabel: string;
  hasFixSection: boolean;
  animateEnter: boolean;
  enterDelay?: string;
  pulseSeq: number;
  retestBarRef?: React.RefObject<HTMLDivElement | null>;
  onSelectOs: (nextOs: BoostOs) => void;
  onCopiedAction: () => void;
  onOpenSecurityDrawer: () => void;
  onRunRetest: () => void;
}

function safetyBadgeClass(level: BoostSafetyLevel): string {
  switch (level) {
    case 'ok':
      return s.badgeOk;
    case 'warn':
      return s.badgeWarn;
    case 'risk':
      return s.badgeBad;
    case 'unknown':
      return s.badgeNeu;
  }
}

function safetyStatusToneClass(level: BoostSafetyLevel): string {
  switch (level) {
    case 'ok':
      return s.toneOk;
    case 'warn':
      return s.toneWarn;
    case 'risk':
      return s.toneBad;
    case 'unknown':
      return s.toneSkip;
  }
}

function safetyDeltaBadgeClass(delta: BoostSafetyRetestSummary): string {
  if (delta.newRiskCount > 0) return s.badgeBad;
  if (delta.resolvedRiskCount > 0 || delta.resolvedWarnCount > 0) return s.badgeOk;
  if (delta.newWarnCount > 0) return s.badgeWarn;
  return s.badgeNeu;
}

function envMetaLabel(env: BoostEnvId | '', envDisplayLabel: string, scenarioId: BoostReport['scenarioId']): string {
  if (env === 'hotel' || (!env && scenarioId === 'hotel-dns')) {
    return '酒店 / 公共 Wi-Fi · 重点关注';
  }
  if (env === 'corp') return '公司 / 学校 · 受管环境';
  if (env === 'home') return '家里宽带';
  if (env === 'hotspot') return '手机热点';
  return envDisplayLabel;
}

function blindSpotEnvSubtitle(env: BoostEnvId | '', scenarioId: BoostReport['scenarioId']): string {
  if (env === 'hotel' || (!env && scenarioId === 'hotel-dns')) {
    return '公共 Wi-Fi 下优先核对前两项，勿装陌生认证插件或描述文件';
  }
  if (env === 'corp') {
    return '受管设备请勿私删公司根证书，敏感操作建议改用个人设备或手机流量';
  }
  if (env === 'home') {
    return '家里宽带重点核对路由器加密与本机残留代理或自装证书';
  }
  if (env === 'hotspot') {
    return '个人热点保持高强度密码，并排查本机残留全局代理';
  }
  return '公共网络下优先核对前两项，所有场景都建议定期核对第三项';
}

function SecurityCopyCapsule({
  value,
  label,
  onCopied,
}: {
  value: string;
  label?: string;
  onCopied: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>(0);

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  const handleCopy = async () => {
    await copyToClipboard(value);
    onCopied();
    setCopied(true);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button
      type="button"
      className={`${s.copyChip}${copied ? ` ${s.copyChipCopied}` : ''}`}
      title={`点击复制 ${value}`}
      onClick={handleCopy}
    >
      <span>{copied ? '已复制' : (label ?? value)}</span>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    </button>
  );
}

function SecurityStepLine({ step, onCopied }: { step: BoostStepItem; onCopied: () => void }) {
  return (
    <div>
      {step.parts.map((part, idx) => {
        if (part.type === 'bold') {
          return <b key={idx}>{part.value}</b>;
        }
        if (part.type === 'copy') {
          return (
            <SecurityCopyCapsule
              key={idx}
              value={part.value}
              label={part.label}
              onCopied={onCopied}
            />
          );
        }
        return <span key={idx}>{part.value}</span>;
      })}
    </div>
  );
}

export function SecurityCheckCard({
  report,
  retest,
  os,
  osCustom,
  env,
  envDisplayLabel,
  hasFixSection,
  animateEnter,
  enterDelay = '130ms',
  pulseSeq,
  retestBarRef,
  onSelectOs,
  onCopiedAction,
  onOpenSecurityDrawer,
  onRunRetest,
}: SecurityCheckCardProps) {
  const safety = report.safety;
  const safetyDelta = retest?.safetyDelta ?? null;
  const firstRiskKey = safety.checks.find((item) => item.level === 'risk')?.key ?? null;
  const isHotelContext = env === 'hotel' || (!env && report.scenarioId === 'hotel-dns');
  const defaultProtectOpen =
    safety.overall === 'risk' || safety.overall === 'warn' || isHotelContext;

  const [openChecks, setOpenChecks] = useState<Set<BoostSafetyCheckKey>>(() =>
    firstRiskKey ? new Set([firstRiskKey]) : new Set(),
  );
  const [protectOpen, setProtectOpen] = useState(defaultProtectOpen);
  const [osMenuOpen, setOsMenuOpen] = useState(false);
  const [openDisc, setOpenDisc] = useState<'' | 'cmd' | 'rollback'>('');
  const [cmdCopied, setCmdCopied] = useState(false);
  const cmdTimerRef = useRef<number>(0);

  const isDesktop = os === 'macOS' || os === 'Windows';
  const osLabel = osCustom ? `${os} 步骤 · 已切换` : `${os} 步骤 · 已自动识别`;
  const steps = BOOST_SAFETY_OS_GUIDE.steps[os] ?? BOOST_SAFETY_OS_GUIDE.steps.macOS;
  const cmdText = BOOST_SAFETY_OS_GUIDE.readonlyCmd[os] ?? '';

  // Sync default expanded risk row & protection fold when report/safety level switches
  useEffect(() => {
    setOpenChecks(firstRiskKey ? new Set([firstRiskKey]) : new Set());
  }, [report.id, safety.overall, firstRiskKey]);

  useEffect(() => {
    setProtectOpen(defaultProtectOpen);
  }, [report.id, defaultProtectOpen]);

  useEffect(() => {
    if (!isDesktop && openDisc === 'cmd') {
      setOpenDisc('');
    }
  }, [isDesktop, openDisc]);

  useEffect(() => {
    return () => window.clearTimeout(cmdTimerRef.current);
  }, []);

  const toggleCheck = (key: BoostSafetyCheckKey) => {
    setOpenChecks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleDisc = (key: 'cmd' | 'rollback') => {
    setOpenDisc((prev) => (prev === key ? '' : key));
  };

  const handleCopyCmd = async () => {
    if (!cmdText) return;
    await copyToClipboard(cmdText);
    onCopiedAction();
    setCmdCopied(true);
    window.clearTimeout(cmdTimerRef.current);
    cmdTimerRef.current = window.setTimeout(() => setCmdCopied(false), 1600);
  };

  const enterCls = animateEnter ? ` ${s.stageEnter}` : '';
  const badgeLabel = formatSafetyOverallBadge(safety.overall, safety.counts);
  const showFallbackRetestBar = !hasFixSection && !retest && safety.overall !== 'ok';

  const changeByKey = new Map(
    (safetyDelta?.itemChanges ?? []).map((item) => [item.key, item] as const),
  );

  const renderProtectContent = (foldedWrapper: boolean) => (
    <div className={foldedWrapper ? s.secProtectBodyFolded : s.secProtectBody}>
      <div className={s.secProtectHead}>
        <h4>{BOOST_SAFETY_OS_GUIDE.title}</h4>
        <span>{BOOST_SAFETY_OS_GUIDE.meta}</span>
      </div>

      {env === 'corp' ? (
        <div className={s.envNote} style={{ marginTop: 8, marginBottom: 10 }}>
          <Info size={14} aria-hidden="true" />
          <span>{BOOST_SAFETY_CORP_NOTE}</span>
        </div>
      ) : null}

      <div className={`${s.osHeadRow} ${s.secOsHeadRow}`}>
        <span>{osLabel}</span>
        <button
          type="button"
          className={s.btnLink}
          aria-expanded={osMenuOpen}
          aria-controls="sec-os-picker-panel"
          onClick={() => setOsMenuOpen((v) => !v)}
        >
          换系统
          <ChevronDown
            size={14}
            className={`${s.accChev}${osMenuOpen ? ` ${s.isExpandedChev}` : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        id="sec-os-picker-panel"
        className={`${s.accPanel}${osMenuOpen ? ` ${s.isOpen}` : ''}`}
        aria-hidden={!osMenuOpen}
      >
        <div className={s.accInner}>
          <div className={s.osPickerRow} role="group" aria-label="切换安全防护步骤的系统">
            {BOOST_ALL_OS.map((candidate) => (
              <button
                key={candidate}
                type="button"
                className={s.pill}
                aria-pressed={os === candidate}
                onClick={() => {
                  onSelectOs(candidate);
                  setOsMenuOpen(false);
                }}
              >
                {candidate}
              </button>
            ))}
          </div>
        </div>
      </div>

      <ol className={`${s.fixSteps} ${s.isSoftSwap}`} key={`sec-steps-${os}`}>
        {steps.map((step, idx) => (
          <li key={idx}>
            <span className={s.stepIdx}>{idx + 1}</span>
            <SecurityStepLine step={step} onCopied={onCopiedAction} />
          </li>
        ))}
      </ol>
    </div>
  );

  return (
    <>
      <div
        id="security-section"
        className={`${s.secHead}${enterCls}`}
        style={{ ['--enter-d' as string]: enterDelay }}
      >
        <h2>安全与隐私体检</h2>
        <span>不计入流畅度分 · 独立核查当前网络可见风险</span>
      </div>

      <section
        id="security-card"
        className={`${s.card} ${s.secCard}${enterCls}`}
        style={{ ['--enter-d' as string]: enterDelay }}
        aria-label="安全与隐私专项体检报告"
      >
        {/* 1. 顶部结论徽章 + 环境标签 + 复测变化行 + 诚实边界一行 */}
        <div
          key={pulseSeq > 0 ? `sec-pulse-${pulseSeq}` : 'sec-static'}
          className={`${s.secCardHeadWrap}${pulseSeq > 0 ? ` ${s.secCardPulse}` : ''}`}
        >
          <div className={s.secTopRow}>
            <div className={s.secTopMain}>
              <span className={`${s.badge} ${safetyBadgeClass(safety.overall)}`}>
                {badgeLabel}
              </span>
              <h3 className={s.secHeadline}>{safety.headline}</h3>
            </div>
            <span className={s.secEnvMeta}>
              {envMetaLabel(env, envDisplayLabel, report.scenarioId)}
            </span>
          </div>

          {retest && safetyDelta ? (
            <div className={s.secRetestLine}>
              <span className={`${s.badge} ${safetyDeltaBadgeClass(safetyDelta)}`}>
                {safetyDelta.badgeText}
              </span>
              <span>{safetyDelta.summary}</span>
            </div>
          ) : null}

          <div className={s.secBoundaryLine}>
            <Info size={14} className={s.secBoundaryIcon} aria-hidden="true" />
            <span>{safety.boundaryNote}</span>
          </div>
        </div>

        {/* 2. 5 项网页实测手风琴（仅自动展开最高优先级 1 条 risk 项） */}
        <div className={s.secChecksWrap} aria-label="网页可测安全项明细">
          {safety.checks.map((item) => {
            const safeId = SAFE_DOM_SAFETY_ID[item.key];
            const isOpen = openChecks.has(item.key);
            const change = retest ? changeByKey.get(item.key) : undefined;
            const statusText =
              change && change.changed
                ? `${formatSafetyLevelLabel(change.before)} → ${formatSafetyLevelLabel(change.after)}`
                : formatSafetyLevelLabel(item.level);

            return (
              <div key={item.key} id={`sec-check-${safeId}`} className={s.billRow}>
                <button
                  type="button"
                  className={s.secCheckTrigger}
                  aria-expanded={isOpen}
                  aria-controls={`sec-panel-${safeId}`}
                  onClick={() => toggleCheck(item.key)}
                >
                  <span className={s.secCheckName}>{item.label}</span>
                  <span className={s.secCheckRead}>{item.shortReadout}</span>
                  <span className={`${s.secCheckStatus} ${safetyStatusToneClass(item.level)}`}>
                    {statusText}
                  </span>
                  <ChevronDown
                    size={15}
                    className={`${s.billChev} ${s.accChev}${isOpen ? ` ${s.isExpandedChev}` : ''}`}
                    aria-hidden="true"
                  />
                </button>

                <div
                  id={`sec-panel-${safeId}`}
                  className={`${s.accPanel}${isOpen ? ` ${s.isOpen}` : ''}`}
                  aria-hidden={!isOpen}
                >
                  <div className={s.accInner}>
                    <div className={s.secCheckDetail}>
                      <div>{item.detail}</div>
                      {item.actionHint ? (
                        <div className={s.secCheckHint}>
                          <b>建议：</b>
                          {item.actionHint}
                        </div>
                      ) : null}
                      {item.boundary ? <div className={s.billBound}>{item.boundary}</div> : null}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 3. 分割线下无框 3 列盲区 */}
        <div className={s.secBlindSection} aria-label="网页测不到的本机与无线核对项">
          <div className={s.secBlindHead}>
            <h4>网页测不到的 3 件事（需在本机核对）</h4>
            <span>{blindSpotEnvSubtitle(env, report.scenarioId)}</span>
          </div>

          <div className={s.secBlindGrid}>
            {safety.blindSpots.map((spot) => (
              <div key={spot.key} className={s.secBlindCol}>
                <h5 className={s.secBlindTitle}>
                  <span>{spot.label}</span>
                  {spot.isPrimaryForEnv ? (
                    <span className={s.secBlindFocusTag}>· 当前场景重点</span>
                  ) : null}
                </h5>
                <p className={s.secBlindReason}>{spot.reason}</p>
                <p className={s.secBlindEnv}>{spot.envFocus}</p>
              </div>
            ))}
          </div>
        </div>

        {/* 4 & 5. 分系统 1 分钟防护动作 + 桌面端只读自查命令 & 恢复说明轻折叠 */}
        <div className={s.secProtectSection}>
          {defaultProtectOpen ? (
            renderProtectContent(false)
          ) : (
            <>
              <button
                type="button"
                className={s.secProtectFoldTrigger}
                aria-expanded={protectOpen}
                aria-controls="sec-protect-fold-panel"
                onClick={() => setProtectOpen((v) => !v)}
              >
                <ChevronDown
                  size={15}
                  className={`${s.accChev}${protectOpen ? ` ${s.isExpandedChev}` : ''}`}
                  aria-hidden="true"
                />
                <span>顺手做一次 1 分钟基础防护（{os}）</span>
                <span className={s.secProtectFoldMeta}>随时可还原</span>
              </button>
              <div
                id="sec-protect-fold-panel"
                className={`${s.accPanel}${protectOpen ? ` ${s.isOpen}` : ''}`}
                aria-hidden={!protectOpen}
              >
                <div className={s.accInner}>{renderProtectContent(true)}</div>
              </div>
            </>
          )}

          <div
            className={s.discRow}
            style={{ marginTop: defaultProtectOpen || protectOpen ? 4 : 10 }}
          >
            {isDesktop && cmdText ? (
              <button
                type="button"
                className={s.discToggle}
                aria-expanded={openDisc === 'cmd'}
                aria-controls="sec-disc-panel-cmd"
                onClick={() => toggleDisc('cmd')}
              >
                <ChevronDown
                  size={14}
                  className={`${s.accChev}${openDisc === 'cmd' ? ` ${s.isExpandedChev}` : ''}`}
                  aria-hidden="true"
                />
                本机安全只读自查命令（可选 · 绝不修改设置）
              </button>
            ) : null}

            <button
              type="button"
              className={s.discToggle}
              aria-expanded={openDisc === 'rollback'}
              aria-controls="sec-disc-panel-rollback"
              onClick={() => toggleDisc('rollback')}
            >
              <ChevronDown
                size={14}
                className={`${s.accChev}${openDisc === 'rollback' ? ` ${s.isExpandedChev}` : ''}`}
                aria-hidden="true"
              />
              怎么恢复默认设置
            </button>
          </div>

          {isDesktop && cmdText ? (
            <div
              id="sec-disc-panel-cmd"
              className={`${s.accPanel} ${s.discPanel}${openDisc === 'cmd' ? ` ${s.isOpen}` : ''}`}
              aria-hidden={openDisc !== 'cmd'}
            >
              <div className={s.accInner}>
                <div className={s.discBody}>
                  <pre className={s.cmdPre}>{cmdText}</pre>
                  <button
                    type="button"
                    className={`${s.btnOutline} ${s.btnXs}${cmdCopied ? ` ${s.isCopied}` : ''}`}
                    onClick={handleCopyCmd}
                  >
                    {cmdCopied ? (
                      <>
                        <Check size={14} aria-hidden="true" />
                        已复制 ✓
                      </>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden="true" />
                        复制只读命令
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <div
            id="sec-disc-panel-rollback"
            className={`${s.accPanel} ${s.discPanel}${openDisc === 'rollback' ? ` ${s.isOpen}` : ''}`}
            aria-hidden={openDisc !== 'rollback'}
          >
            <div className={s.accInner}>
              <div className={s.discBody}>{BOOST_SAFETY_OS_GUIDE.rollback}</div>
            </div>
          </div>
        </div>

        {/* 6. AI 安全深查触发条（严守一屏一主按钮：描边次按钮） */}
        <div className={s.aiBridge}>
          <div className={s.aiBridgeCopy}>
            <strong>✦ 想彻底查清网页测不到的 Wi-Fi 加密、本机代理与根证书？</strong>
            <span>
              把安全体检结果整理成脱敏提示词，让 AI 先只读核查再给加固建议 · 不含公网 IP 与{' '}
              <span className={s.nowrap}>Wi-Fi 名</span>
            </span>
          </div>
          <button
            type="button"
            className={`${s.btnOutline} ${s.btnSm}`}
            onClick={onOpenSecurityDrawer}
          >
            <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
            交给 AI 深查安全风险
            <ArrowRight size={15} className={s.icRight} aria-hidden="true" />
          </button>
        </div>

        {/* 仅当无 ActionPlanCard 且非复测态且安全非 ok 时补位唯一复测条 */}
        {showFallbackRetestBar ? (
          <div ref={retestBarRef} id="security-retest-bar" className={s.secRetestBar}>
            <div className={s.retestStickyMsg}>
              <b>加固完了吗？</b>
              <span>再测一次确认风险是否消除</span>
            </div>
            <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onRunRetest}>
              加固完了，复测
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
