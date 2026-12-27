'use client';

import { trackFeature } from '@/lib/analytics/client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ActionGuide, ActionGuideBranch } from '@/types/ipqc';

type DetectedBrowser = 'chrome' | 'edge' | 'firefox' | 'safari' | 'other';
type DetectedOs = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'other';

export interface DetectedClientDevice {
  browser: DetectedBrowser;
  os: DetectedOs;
  isMobile: boolean;
}

export function detectClientDevice(uaOverride?: string): DetectedClientDevice {
  const ua =
    typeof uaOverride === 'string'
      ? uaOverride
      : typeof navigator !== 'undefined'
        ? navigator.userAgent || ''
        : '';
  if (!ua) {
    return { browser: 'other', os: 'other', isMobile: false };
  }

  let os: DetectedOs = 'other';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'ios';
  else if (/Android/i.test(ua)) os = 'android';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macos';
  else if (/Windows/i.test(ua)) os = 'windows';
  else if (/Linux|CrOS/i.test(ua)) os = 'linux';

  const isMobile = os === 'ios' || os === 'android' || /iPhone|iPad|iPod|Android/i.test(ua);

  let browser: DetectedBrowser = 'other';
  if (/Edg\//i.test(ua)) browser = 'edge';
  else if (/Firefox\//i.test(ua)) browser = 'firefox';
  else if (/Chrome\//i.test(ua) && !/OPR\//i.test(ua)) browser = 'chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'safari';

  return { browser, os, isMobile };
}

function branchMatchesDevice(
  branch: ActionGuideBranch,
  device: DetectedClientDevice,
): boolean {
  const m = branch.matchDevice;
  if (!m) return false;
  // 手机端绝不给桌面浏览器或桌面系统分支标「当前」，仅当分支显式声明对应移动 OS 时才匹配
  if (device.isMobile) {
    return Boolean(m.oses && (device.os === 'ios' || device.os === 'android') && m.oses.includes(device.os));
  }
  if (m.browsers && device.browser !== 'other' && m.browsers.includes(device.browser)) {
    return true;
  }
  if (m.oses && device.os !== 'other' && m.oses.includes(device.os)) {
    return true;
  }
  return false;
}

const DESKTOP_STEP_CODE_RE =
  /^(chrome|edge):\/\/|^about:|^ncpa\.cpl$|^printenv\b|^Get-ChildItem\b|^WebRTC Network Limiter$/i;
const DESKTOP_STEP_PATH_RE = /系统设置|System Settings|Safari 设置|Safari|F12|扩展图标|Extension icon/i;

export function isDesktopOrientedGuide(guide: ActionGuide): boolean {
  return guide.branches.some((branch) => {
    const m = branch.matchDevice;
    if (m?.browsers && m.browsers.length > 0) return true;
    if (m?.oses?.some((o) => o === 'macos' || o === 'windows' || o === 'linux')) return true;
    return branch.steps.some((step) => {
      if (step.code && DESKTOP_STEP_CODE_RE.test(step.code.trim())) return true;
      if (step.path?.some((seg) => DESKTOP_STEP_PATH_RE.test(seg))) return true;
      return false;
    });
  });
}

export function resolveGuideDeviceState(
  guide: ActionGuide,
  uaOverride?: string,
): {
  device: DetectedClientDevice;
  matchedBranchId: string | null;
  showMobileDesktopNotice: boolean;
} {
  const device = detectClientDevice(uaOverride);
  const matched = guide.branches.find((b) => branchMatchesDevice(b, device)) ?? null;
  const showMobileDesktopNotice = Boolean(device.isMobile && !matched && isDesktopOrientedGuide(guide));
  return {
    device,
    matchedBranchId: matched?.id ?? null,
    showMobileDesktopNotice,
  };
}

export interface ActionGuideCardProps {
  guide: ActionGuide;
  /** 可选：独立展示时可附简短观测事实（弹窗模式下不重复展示） */
  observed?: string | null;
  whenToCare?: string | null;
  locale?: 'zh' | 'en';
  compact?: boolean;
  embeddedInModal?: boolean;
  /** 仅用于确定性单测传入 UA；生产不传，由客户端 useEffect 读取 navigator.userAgent 保证 SSR 零水合冲突 */
  userAgent?: string;
}

export function ActionGuideCard({
  guide,
  observed,
  whenToCare,
  locale = 'zh',
  compact = false,
  embeddedInModal = false,
  userAgent,
}: ActionGuideCardProps) {
  const isEn = locale === 'en';
  const branches = guide.branches;
  const initialDeviceState = useMemo(
    () => (typeof userAgent === 'string' ? resolveGuideDeviceState(guide, userAgent) : null),
    [guide, userAgent],
  );
  const [activeId, setActiveId] = useState<string>(
    initialDeviceState?.matchedBranchId ?? branches[0]?.id ?? '',
  );
  const [matchedBranchId, setMatchedBranchId] = useState<string | null>(
    initialDeviceState?.matchedBranchId ?? null,
  );
  const [showMobileDesktopNotice, setShowMobileDesktopNotice] = useState<boolean>(
    initialDeviceState?.showMobileDesktopNotice ?? false,
  );
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    const resolved = resolveGuideDeviceState(guide, userAgent);
    setShowMobileDesktopNotice(resolved.showMobileDesktopNotice);
    if (resolved.matchedBranchId) {
      setMatchedBranchId(resolved.matchedBranchId);
      setActiveId(resolved.matchedBranchId);
    } else if (branches[0]) {
      setMatchedBranchId(null);
      setActiveId((prev) => (branches.some((b) => b.id === prev) ? prev : branches[0].id));
    }
  }, [guide, branches, userAgent]);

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

        {showMobileDesktopNotice ? (
          <div className="qc-guide-tip" role="note" data-mobile-desktop-notice="">
            <span className="qc-guide-tip-tag">{isEn ? 'Mobile' : '手机端提示'}</span>
            <span>
              {isEn
                ? 'These steps apply to desktop browsers/computers; on mobile, switch networks and re-test on this device.'
                : '以下操作适用于桌面浏览器/电脑端；手机端请先切换网络后在本机重新检测。'}
            </span>
          </div>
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
  onRetest?: (origin: 'guide') => void;
  /** 自定义弹窗底部复测按钮文案（如指定查询模式下显示「复查当前 IP」） */
  retestLabel?: string;
  /** 指定查询模式：把换出口指引中「回来点『重新检测』」改写为「点下方『查新 IP』输入更换后的地址」 */
  lookupMode?: boolean;
  /** 可选附加操作按钮（如指定查询模式下将「查新 IP」设为主按钮） */
  secondaryAction?: {
    label: string;
    onClick: () => void;
    primary?: boolean;
  };
  buttonLabel?: string;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 在指定 IP 查询换段场景下，把步骤里面向本机自检的「重新检测」自然改写为「查新 IP」 */
export function adaptGuideForLookupMode(guide: ActionGuide): ActionGuide {
  const rewrite = (text: string): string =>
    text
      .replace(/回来点「重新检测」/g, '点下方「查新 IP」输入更换后的地址')
      .replace(/换完点「重新检测」/g, '点下方「查新 IP」输入更换后的地址')
      .replace(/重新检测后/g, '查新地址后')
      .replace(/复测后/g, '查新地址后');

  return {
    ...guide,
    doneWhen: rewrite(guide.doneWhen),
    branches: guide.branches.map((branch) => ({
      ...branch,
      steps: branch.steps.map((step) => ({
        ...step,
        title: rewrite(step.title),
        detail: rewrite(step.detail),
      })),
    })),
  };
}

export function ActionGuideTrigger({
  title,
  guide,
  delta,
  tone = 'bad',
  locale = 'zh',
  onRetest,
  retestLabel,
  lookupMode = false,
  secondaryAction,
  buttonLabel,
}: ActionGuideTriggerProps) {
  const isEn = locale === 'en';
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const effectiveGuide = useMemo(
    () => (lookupMode && !isEn ? adaptGuideForLookupMode(guide) : guide),
    [guide, isEn, lookupMode],
  );

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusInitial = () => {
      if (closeBtnRef.current) {
        closeBtnRef.current.focus();
      } else if (modalRef.current) {
        modalRef.current.focus();
      }
    };
    const rafId = window.requestAnimationFrame(focusInitial);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          e.preventDefault();
          modalRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      const restoreTarget =
        triggerBtnRef.current?.isConnected
          ? triggerBtnRef.current
          : previousFocusRef.current?.isConnected
            ? previousFocusRef.current
            : null;
      restoreTarget?.focus();
    };
  }, [open]);

  const label = buttonLabel ?? (isEn ? 'How to fix' : '怎么改？看步骤');
  const resolvedRetestLabel =
    retestLabel ?? (isEn ? 'Done, Re-test' : '改好了，重新检测');
  const promoteSecondary = Boolean(secondaryAction?.primary);
  const retestFromGuide = () => {
    if (!onRetest) return;
    setOpen(false);
    trackFeature('guide_action', { action: 'retest' });
    onRetest('guide');
  };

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
              ref={modalRef}
              tabIndex={-1}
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
                    {effectiveGuide.effort ? (
                      <span className="qc-guide-effort">{effectiveGuide.effort}</span>
                    ) : null}
                  </div>
                  <h3 id={titleId} className="qc-gmodal-title">
                    {title}
                  </h3>
                </div>
                <button
                  ref={closeBtnRef}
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
                  guide={effectiveGuide}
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
                {promoteSecondary ? (
                  <>
                    {onRetest ? (
                      <button
                        type="button"
                        className="qc-gmodal-btn"
                        onClick={retestFromGuide}
                      >
                        {resolvedRetestLabel}
                      </button>
                    ) : null}
                    {secondaryAction ? (
                      <button
                        type="button"
                        className="qc-gmodal-btn is-primary"
                        onClick={() => {
                          setOpen(false);
                          secondaryAction.onClick();
                        }}
                      >
                        {secondaryAction.label}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    {secondaryAction ? (
                      <button
                        type="button"
                        className="qc-gmodal-btn"
                        onClick={() => {
                          setOpen(false);
                          secondaryAction.onClick();
                        }}
                      >
                        {secondaryAction.label}
                      </button>
                    ) : null}
                    {onRetest ? (
                      <button
                        type="button"
                        className="qc-gmodal-btn is-primary"
                        onClick={retestFromGuide}
                      >
                        {resolvedRetestLabel}
                      </button>
                    ) : null}
                  </>
                )}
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
          ref={triggerBtnRef}
          type="button"
          className={`qc-guide-open-btn is-${tone}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
            trackFeature('guide_action', { action: 'open' });
          }}
        >
          <span>{label}</span>
          <span className="qc-guide-open-arr" aria-hidden="true">
            →
          </span>
        </button>
        {effectiveGuide.effort ? (
          <span className="qc-guide-open-hint">{effectiveGuide.effort}</span>
        ) : null}
      </div>
      {modalNode}
    </>
  );
}
