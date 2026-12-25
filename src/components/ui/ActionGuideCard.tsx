'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ActionGuide, ActionGuideBranch } from '@/types/ipqc';

type DetectedBrowser = 'chrome' | 'edge' | 'firefox' | 'safari' | 'other';
type DetectedOs = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'other';

function detectClientDevice(): { browser: DetectedBrowser; os: DetectedOs } {
  if (typeof navigator === 'undefined') {
    return { browser: 'other', os: 'other' };
  }
  const ua = navigator.userAgent || '';

  let browser: DetectedBrowser = 'other';
  if (/Edg\//i.test(ua)) browser = 'edge';
  else if (/Firefox\//i.test(ua)) browser = 'firefox';
  else if (/Chrome\//i.test(ua) && !/OPR\//i.test(ua)) browser = 'chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'safari';

  let os: DetectedOs = 'other';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'ios';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macos';
  else if (/Windows/i.test(ua)) os = 'windows';
  else if (/Android/i.test(ua)) os = 'android';
  else if (/Linux|CrOS/i.test(ua)) os = 'linux';

  return { browser, os };
}

function branchMatchesDevice(
  branch: ActionGuideBranch,
  device: { browser: DetectedBrowser; os: DetectedOs },
): boolean {
  const m = branch.matchDevice;
  if (!m) return false;
  if (m.browsers && device.browser !== 'other' && m.browsers.includes(device.browser)) {
    return true;
  }
  if (m.oses && device.os !== 'other' && m.oses.includes(device.os)) {
    return true;
  }
  return false;
}

export interface ActionGuideCardProps {
  guide: ActionGuide;
  /** 可选：独立展示时可附简短观测事实（弹窗模式下不重复展示） */
  observed?: string | null;
  whenToCare?: string | null;
  locale?: 'zh' | 'en';
  compact?: boolean;
  embeddedInModal?: boolean;
}

export function ActionGuideCard({
  guide,
  observed,
  whenToCare,
  locale = 'zh',
  compact = false,
  embeddedInModal = false,
}: ActionGuideCardProps) {
  const isEn = locale === 'en';
  const branches = guide.branches;
  const [activeId, setActiveId] = useState<string>(branches[0]?.id ?? '');
  const [matchedBranchId, setMatchedBranchId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    const device = detectClientDevice();
    const matched = branches.find((b) => branchMatchesDevice(b, device));
    if (matched) {
      setMatchedBranchId(matched.id);
      setActiveId(matched.id);
    } else if (branches[0]) {
      setMatchedBranchId(null);
      setActiveId((prev) => (branches.some((b) => b.id === prev) ? prev : branches[0].id));
    }
  }, [branches]);

  const activeBranch = useMemo(
    () => branches.find((b) => b.id === activeId) ?? branches[0] ?? null,
    [branches, activeId],
  );

  const handleCopy = async (code: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((cur) => (cur === code ? null : cur));
      }, 1800);
    } catch {
      // 忽略剪贴板异常
    }
  };

  if (!activeBranch) return null;

  return (
    <div
      className={`qc-guide-wrap${compact ? ' is-compact' : ''}${
        embeddedInModal ? ' is-in-modal' : ''
      }`}
    >
      {/* 非弹窗模式下才可选展示外部观测信息，弹窗内绝不复读主页面文字 */}
      {!embeddedInModal && (observed || whenToCare) ? (
        <div className="qc-guide-meta">
          {observed ? (
            <div className="qc-guide-meta-row">
              <span className="qc-guide-meta-k">{isEn ? 'Observed' : '测到了什么'}</span>
              <span className="qc-guide-meta-v">{observed}</span>
            </div>
          ) : null}
          {whenToCare ? (
            <div className="qc-guide-meta-row">
              <span className="qc-guide-meta-k">{isEn ? 'When to care' : '什么时候要管'}</span>
              <span className="qc-guide-meta-v">{whenToCare}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className={`qc-guide${embeddedInModal ? ' is-flat' : ''}`}
        role="region"
        aria-label={isEn ? 'Step-by-step fix' : '操作步骤'}
      >
        {!embeddedInModal ? (
          <div className="qc-guide-hd">
            <span className="qc-guide-title">
              {isEn ? 'Step-by-step fix' : '怎么处理 · 分步指引'}
            </span>
            {guide.effort ? <span className="qc-guide-effort">{guide.effort}</span> : null}
          </div>
        ) : null}

        {!embeddedInModal || branches.length <= 1 ? (
          <p className="qc-guide-summary">{guide.plainSummary}</p>
        ) : null}

        {/* 分段场景 / 设备切换器 */}
        {branches.length > 1 ? (
          <div
            className="qc-guide-tabs"
            role="tablist"
            aria-label={isEn ? 'Select scenario or platform' : '选择情况或设备'}
          >
            {branches.map((branch) => {
              const selected = branch.id === activeBranch.id;
              const isCurrentDevice = branch.id === matchedBranchId;
              return (
                <button
                  key={branch.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`qc-guide-tab${selected ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveId(branch.id);
                  }}
                >
                  <span>{branch.label}</span>
                  {isCurrentDevice ? (
                    <span className="qc-guide-dev">{isEn ? 'Current' : '当前'}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* 唯一的视觉核心决策条：一眼看清该开还是关 */}
        <div className="qc-guide-branch-bar">
          <span className="qc-guide-when">{activeBranch.when}</span>
          {activeBranch.verdictBadge ? (
            <span className={`qc-guide-verdict is-${activeBranch.verdictBadge.tone}`}>
              <span className="qc-guide-vdot" aria-hidden="true" />
              {activeBranch.verdictBadge.label}
            </span>
          ) : null}
        </div>

        {/* 极简 1-2-3 步进清单 */}
        <ol className="qc-guide-steps">
          {activeBranch.steps.map((step, idx) => (
            <li key={`${activeBranch.id}-${idx}`} className="qc-guide-step">
              <span className="qc-guide-num" aria-hidden="true">
                {idx + 1}
              </span>
              <div className="qc-guide-step-body">
                <div className="qc-guide-step-t">{step.title}</div>

                {step.path && step.path.length > 0 ? (
                  <div className="qc-guide-path" aria-label={isEn ? 'Settings path' : '设置路径'}>
                    {step.path.map((seg, segIdx) => (
                      <span key={`${seg}-${segIdx}`} className="qc-guide-path-item">
                        {segIdx > 0 ? (
                          <span className="qc-guide-path-sep" aria-hidden="true">
                            ›
                          </span>
                        ) : null}
                        <kbd className="qc-guide-kbd">{seg}</kbd>
                      </span>
                    ))}
                  </div>
                ) : null}

                {step.code ? (
                  <div className="qc-guide-code-row">
                    <code className="qc-guide-code">{step.code}</code>
                    <button
                      type="button"
                      className={`qc-guide-copy${copiedCode === step.code ? ' is-copied' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCopy(step.code!);
                      }}
                    >
                      {copiedCode === step.code
                        ? isEn
                          ? 'Copied ✓'
                          : '已复制 ✓'
                        : isEn
                          ? 'Copy'
                          : '复制'}
                    </button>
                  </div>
                ) : null}

                <p className="qc-guide-step-d">{step.detail}</p>
              </div>
            </li>
          ))}
        </ol>

        {/* 极简避坑 1 行 */}
        {activeBranch.tip ? (
          <div className="qc-guide-tip">
            <span className="qc-guide-tip-tag">{isEn ? 'Tip' : '注意'}</span>
            <span>{activeBranch.tip}</span>
          </div>
        ) : null}

        {/* 1 行翠绿验收标准 */}
        <div className="qc-guide-verify">
          <div className="qc-guide-verify-main">
            <svg
              className="qc-guide-check-ico"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6.5" fill="currentColor" fillOpacity="0.14" />
              <path
                d="M5.2 8.2 7.1 10.1 10.9 6.1"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <div>
              <strong>{isEn ? 'Done when' : '怎么算修好'}</strong>
              <span>{guide.doneWhen}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 轻量触发按钮 + 极简毛玻璃弹窗
 * ========================================================================== */

export interface ActionGuideTriggerProps {
  title: string;
  guide: ActionGuide;
  delta?: number | null;
  tone?: 'bad' | 'warn' | 'neutral';
  observed?: string | null;
  whenToCare?: string | null;
  locale?: 'zh' | 'en';
  onRetest?: () => void;
  buttonLabel?: string;
}

export function ActionGuideTrigger({
  title,
  guide,
  delta,
  tone = 'bad',
  locale = 'zh',
  onRetest,
  buttonLabel,
}: ActionGuideTriggerProps) {
  const isEn = locale === 'en';
  const [open, setOpen] = useState(false);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const label = buttonLabel ?? (isEn ? 'How to fix' : '怎么改？看步骤');

  const modalNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="qc-gmodal-backdrop"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div
              className="qc-gmodal"
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
            >
              <div className="qc-gmodal-hd">
                <div className="qc-gmodal-hd-main">
                  <div className="qc-gmodal-badges">
                    {typeof delta === 'number' ? (
                      <span className={`qc-gmodal-delta is-${tone}`}>{delta}</span>
                    ) : null}
                    {guide.effort ? (
                      <span className="qc-guide-effort">{guide.effort}</span>
                    ) : null}
                  </div>
                  <h3 id={titleId} className="qc-gmodal-title">
                    {title}
                  </h3>
                </div>
                <button
                  type="button"
                  className="qc-gmodal-close"
                  aria-label={isEn ? 'Close' : '关闭'}
                  onClick={() => setOpen(false)}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                    <path
                      d="M4 4l8 8M12 4l-8 8"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </div>

              <div className="qc-gmodal-body">
                <ActionGuideCard
                  guide={guide}
                  locale={locale}
                  embeddedInModal
                />
              </div>

              <div className="qc-gmodal-ft">
                <button
                  type="button"
                  className="qc-gmodal-btn"
                  onClick={() => setOpen(false)}
                >
                  {isEn ? 'Close' : '关闭'}
                </button>
                {onRetest ? (
                  <button
                    type="button"
                    className="qc-gmodal-btn is-primary"
                    onClick={() => {
                      setOpen(false);
                      onRetest();
                    }}
                  >
                    {isEn ? 'Done, Re-test' : '改好了，重新检测'}
                  </button>
                ) : null}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <div className="qc-guide-trigger-row">
        <button
          type="button"
          className={`qc-guide-open-btn is-${tone}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
        >
          <span>{label}</span>
          <span className="qc-guide-open-arr" aria-hidden="true">
            →
          </span>
        </button>
        {guide.effort ? <span className="qc-guide-open-hint">{guide.effort}</span> : null}
      </div>
      {modalNode}
    </>
  );
}
