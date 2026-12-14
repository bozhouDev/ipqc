'use client';

import { ArrowRight, Check, ChevronDown, Copy, Info, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  BOOST_ALL_OS,
  getEnvOption,
  getGuideForReport,
} from '@/lib/tools/network-boost-presets';
import type {
  BoostEnvId,
  BoostOs,
  BoostReport,
  BoostStepItem,
} from '@/lib/tools/network-boost-types';
import { copyToClipboard } from './client-utils';
import s from './network-boost.module.css';

interface ActionPlanCardProps {
  report: BoostReport;
  os: BoostOs;
  osCustom: boolean;
  env: BoostEnvId | '';
  animateEnter: boolean;
  pulseSeq: number;
  retestWake: boolean;
  retestBarRef: React.RefObject<HTMLDivElement | null>;
  onSelectOs: (nextOs: BoostOs) => void;
  onCopiedAction: () => void;
  onOpenDrawer: () => void;
  onRunRetest: () => void;
}

function CopyCapsule({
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
      {copied ? (
        <Check size={13} aria-hidden="true" />
      ) : (
        <Copy size={13} aria-hidden="true" />
      )}
    </button>
  );
}

function StepLine({ step, onCopied }: { step: BoostStepItem; onCopied: () => void }) {
  return (
    <div>
      {step.parts.map((part, idx) => {
        if (part.type === 'bold') {
          return <b key={idx}>{part.value}</b>;
        }
        if (part.type === 'copy') {
          return (
            <CopyCapsule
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

export function ActionPlanCard({
  report,
  os,
  osCustom,
  env,
  animateEnter,
  pulseSeq,
  retestWake,
  retestBarRef,
  onSelectOs,
  onCopiedAction,
  onOpenDrawer,
  onRunRetest,
}: ActionPlanCardProps) {
  const [osMenuOpen, setOsMenuOpen] = useState(false);
  const [openDisc, setOpenDisc] = useState<'' | 'rollback' | 'cmd' | 'more'>('');
  const [cmdCopied, setCmdCopied] = useState(false);
  const [stickyActive, setStickyActive] = useState(false);

  const cardRef = useRef<HTMLElement | null>(null);
  const cmdTimerRef = useRef<number>(0);

  const guide = getGuideForReport(report);
  const isDesktop = os === 'macOS' || os === 'Windows';
  const envObj = getEnvOption(env) ?? (report.scenarioId === 'hotel-dns' ? getEnvOption('hotel') : null);
  const osLabel = osCustom ? `${os} 步骤 · 已切换` : `${os} 步骤 · 已自动识别`;
  const steps = guide.steps[os] ?? guide.steps.macOS;
  const cmdText = guide.readonlyCmd[os] ?? guide.readonlyCmd.macOS ?? '';

  useEffect(() => {
    if (!isDesktop && openDisc === 'cmd') {
      setOpenDisc('');
    }
  }, [isDesktop, openDisc]);

  useEffect(() => {
    return () => window.clearTimeout(cmdTimerRef.current);
  }, []);

  // Scoped sticky: only sticks once user scrolls down into the Fix Card
  useEffect(() => {
    const syncSticky = () => {
      const card = cardRef.current;
      if (!card) return;
      const r = card.getBoundingClientRect();
      setStickyActive(window.scrollY > 120 && r.top < window.innerHeight - 240);
    };
    syncSticky();
    window.addEventListener('scroll', syncSticky, { passive: true });
    window.addEventListener('resize', syncSticky, { passive: true });
    return () => {
      window.removeEventListener('scroll', syncSticky);
      window.removeEventListener('resize', syncSticky);
    };
  }, []);

  if (report.bottleneck === 'healthy' && report.scenarioId === 'healthy') {
    return null;
  }

  const handleCopyCmd = async () => {
    if (!cmdText) return;
    await copyToClipboard(cmdText);
    onCopiedAction();
    setCmdCopied(true);
    window.clearTimeout(cmdTimerRef.current);
    cmdTimerRef.current = window.setTimeout(() => setCmdCopied(false), 1600);
  };

  const toggleDisc = (key: 'rollback' | 'cmd' | 'more') => {
    setOpenDisc((prev) => (prev === key ? '' : key));
  };

  const enterCls = animateEnter ? ` ${s.stageEnter}` : '';

  return (
    <>
      <div
        id="fix-section"
        className={`${s.secHead}${enterCls}`}
        style={{ ['--enter-d' as string]: '100ms' }}
      >
        <h2>提速方案</h2>
        <span>按影响从大到小，一次只改一项</span>
      </div>

      <section
        ref={cardRef}
        className={`${s.card} ${s.fixCard}${enterCls}`}
        style={{ ['--enter-d' as string]: '100ms' }}
        aria-label="提速操作方案"
      >
        <div
          id="fix-primary"
          key={pulseSeq > 0 ? `fix-pulse-${pulseSeq}` : 'fix-static'}
          className={`${s.fixMain}${pulseSeq > 0 ? ` ${s.fixMainPulse}` : ''}`}
        >
          <div className={s.fixTitleRow}>
            <h3>{guide.title}</h3>
            <span className={s.fixMeta}>{guide.meta}</span>
          </div>
          <p className={s.fixDesc}>{guide.desc}</p>

          {envObj ? (
            <div className={s.envNote}>
              <Info size={14} aria-hidden="true" />
              <span>{envObj.note}</span>
            </div>
          ) : null}

          <div className={s.osHeadRow}>
            <span>{osLabel}</span>
            <button
              type="button"
              className={s.btnLink}
              aria-expanded={osMenuOpen}
              aria-controls="os-picker-panel"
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
            id="os-picker-panel"
            className={`${s.accPanel}${osMenuOpen ? ` ${s.isOpen}` : ''}`}
            aria-hidden={!osMenuOpen}
          >
            <div className={s.accInner}>
              <div className={s.osPickerRow} role="group" aria-label="切换操作步骤的系统">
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

          <ol className={`${s.fixSteps} ${s.isSoftSwap}`} key={`steps-${report.scenarioId}-${os}`}>
            {steps.map((step, idx) => (
              <li key={idx}>
                <span className={s.stepIdx}>{idx + 1}</span>
                <StepLine step={step} onCopied={onCopiedAction} />
              </li>
            ))}
          </ol>

          <div className={s.discRow}>
            <button
              type="button"
              className={s.discToggle}
              aria-expanded={openDisc === 'rollback'}
              aria-controls="disc-panel-rollback"
              onClick={() => toggleDisc('rollback')}
            >
              <ChevronDown
                size={14}
                className={`${s.accChev}${openDisc === 'rollback' ? ` ${s.isExpandedChev}` : ''}`}
                aria-hidden="true"
              />
              改坏了怎么还原
            </button>

            {isDesktop && cmdText ? (
              <button
                type="button"
                className={s.discToggle}
                aria-expanded={openDisc === 'cmd'}
                aria-controls="disc-panel-cmd"
                onClick={() => toggleDisc('cmd')}
              >
                <ChevronDown
                  size={14}
                  className={`${s.accChev}${openDisc === 'cmd' ? ` ${s.isExpandedChev}` : ''}`}
                  aria-hidden="true"
                />
                只读诊断命令（可选）
              </button>
            ) : null}

            {guide.moreTip ? (
              <button
                type="button"
                className={s.discToggle}
                aria-expanded={openDisc === 'more'}
                aria-controls="disc-panel-more"
                onClick={() => toggleDisc('more')}
              >
                <ChevronDown
                  size={14}
                  className={`${s.accChev}${openDisc === 'more' ? ` ${s.isExpandedChev}` : ''}`}
                  aria-hidden="true"
                />
                还有 1 项可能有帮助
              </button>
            ) : null}
          </div>

          <div
            id="disc-panel-rollback"
            className={`${s.accPanel} ${s.discPanel}${openDisc === 'rollback' ? ` ${s.isOpen}` : ''}`}
            aria-hidden={openDisc !== 'rollback'}
          >
            <div className={s.accInner}>
              <div className={s.discBody}>{guide.rollback}</div>
            </div>
          </div>

          {isDesktop && cmdText ? (
            <div
              id="disc-panel-cmd"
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

          {guide.moreTip ? (
            <div
              id="disc-panel-more"
              className={`${s.accPanel} ${s.discPanel}${openDisc === 'more' ? ` ${s.isOpen}` : ''}`}
              aria-hidden={openDisc !== 'more'}
            >
              <div className={s.accInner}>
                <div className={s.discBody}>{guide.moreTip}</div>
              </div>
            </div>
          ) : null}
        </div>

        <div className={s.aiBridge}>
          <div className={s.aiBridgeCopy}>
            <strong>✦ 不想自己动手？把这次体检数据整理成提示词，交给 AI 一步步帮你改</strong>
            <span>
              只读优先 · 改前先问你 · 每步可撤回 · 不含公网 IP 与{' '}
              <span className={s.nowrap}>Wi-Fi 名</span>
            </span>
          </div>
          <button type="button" className={`${s.btnOutline} ${s.btnSm}`} onClick={onOpenDrawer}>
            <Sparkles size={15} className={s.icSpark} aria-hidden="true" />
            交给 AI 帮我提速
            <ArrowRight size={15} className={s.icRight} aria-hidden="true" />
          </button>
        </div>

        <div
          ref={retestBarRef}
          id="retest-sticky"
          className={`${s.retestSticky}${stickyActive ? ` ${s.retestStickyActive}` : ''}${retestWake ? ` ${s.retestStickyWake}` : ''}`}
        >
          <div className={s.retestStickyMsg}>
            {retestWake ? (
              <>
                <b>回来了？测一下效果</b> <span>— 在同一网络下看提了多少分</span>
              </>
            ) : (
              <>
                <b>改好了吗？</b>
                <span>在同一网络下再测一次，看提了多少分</span>
              </>
            )}
          </div>
          <button type="button" className={`${s.btnPrimary} ${s.btnSm}`} onClick={onRunRetest}>
            改完了，复测
          </button>
        </div>
      </section>
    </>
  );
}
