'use client';

import Link from 'next/link';
import { type CSSProperties } from 'react';
import type { Action, Anchor, Assessment } from '@/lib/tiktok/rules';
import { formatNextSteps } from './tiktok-copy';
import s from './tiktok-workbench.module.css';

interface TikTokNextStepsProps {
  en: boolean;
  mounted: boolean;
  assessment: Assessment;
  rdapSupported: boolean;
  registryNeedsRdap?: boolean;
  checkingRdap: boolean;
  expanded: boolean;
  /** Card already renders this action as its primary button; omit it here to avoid duplication. */
  skipPrimary?: ReadonlyArray<{ action: Action; anchor: Anchor | null }> | null;
  onToggleExpand: () => void;
  onAction: (action: Action, anchor: Anchor | null) => void;
  onSelectSeller: () => void;
}

export function TikTokNextSteps({
  en,
  mounted,
  assessment,
  rdapSupported,
  registryNeedsRdap = rdapSupported,
  checkingRdap,
  expanded,
  skipPrimary = null,
  onToggleExpand,
  onAction,
  onSelectSeller,
}: TikTokNextStepsProps) {
  if (!mounted || assessment.status === 'pending') return null;

  if (assessment.canStop) {
    return (
      <section
        className={`qc-panel qc-rise ${s.nextPanel}`}
        style={{ '--dl': '90ms' } as CSSProperties}
        aria-label={en ? 'Next checks' : '下一步排查'}
      >
        <div className="qc-panel-h">
          <h2>{en ? 'Pause IP changes' : '暂时不用再换 IP'}</h2>
          <button
            type="button"
            className={s.panelToggleLink}
            aria-expanded={expanded}
            aria-controls="tk-stop-list"
            onClick={onToggleExpand}
          >
            {en
              ? expanded ? 'Hide checklist' : 'View checklist ›'
              : expanded ? '收起清单' : '查看排查清单 ›'}
          </button>
        </div>
        <p className={s.stopLead}>
          {en
            ? 'The checks found no clear network or browser conflict. If views are still at zero, check factors outside this page before changing IPs again.'
            : '已测网络与本机项目未见明显硬伤。若仍是 0 播放，先排查网络之外的因素，别反复换 IP。'}
        </p>
        <div
          id="tk-stop-list"
          tabIndex={-1}
          className="accordion-grid"
          data-open={expanded ? 'true' : 'false'}
          inert={!expanded}
        >
          <div className="accordion-inner">
            <ul className={s.stopChecklist}>
              <li>
                {en
                  ? 'SIM / MCC carrier signal on the mobile device (not inspected here).'
                  : '手机 SIM 卡 / MCC 运营商归属残留（本页未读取）。'}
              </li>
              <li>
                {en
                  ? 'Device history, factory state, and app cache (not inspected here).'
                  : '设备历史记录、系统与应用缓存（本页未读取）。'}
              </li>
              <li>
                {en
                  ? 'Account notices, content originality, and moderation review status (not inspected here).'
                  : '账号通知、内容原创度与审核状态（本页未读取）。'}
              </li>
            </ul>
          </div>
        </div>
      </section>
    );
  }

  const allSteps = formatNextSteps(assessment, en, rdapSupported, registryNeedsRdap);
  const isSkipped = (st: (typeof allSteps)[number]) =>
    !st.href &&
    Boolean(skipPrimary?.some((k) => k.action === st.action && k.anchor === st.anchor));
  const steps = allSteps.filter((st) => !isSkipped(st));
  const skipIdx = steps.length < allSteps.length ? 0 : -1;
  if (steps.length === 0) return null;

  const isLookupOrderReady =
    assessment.mode === 'lookup' &&
    assessment.hard.length === 0 &&
    assessment.status === 'complete';

  const heading = isLookupOrderReady
    ? en ? 'Before accepting the order' : '验收前最后确认'
    : assessment.mode === 'lookup'
      ? en ? 'Before accepting the order' : '建议先核对'
      : skipIdx >= 0
        ? en ? 'Also check' : '还要核对'
        : en ? 'Next checks' : '先核对这几项';

  const hasMoreDesktop = steps.length > 2;
  const hasMoreMobile = steps.length > 1;

  return (
    <section
      className={`qc-panel qc-rise ${s.nextPanel}`}
      style={{ '--dl': '90ms' } as CSSProperties}
      aria-label={heading}
    >
      <div className="qc-panel-h">
        <h2>{heading}</h2>
        {(hasMoreDesktop || hasMoreMobile) && (
          <button
            type="button"
            className={`${s.panelToggleLink}${!hasMoreDesktop ? ` ${s.mobileOnlyInline}` : ''}`}
            aria-expanded={expanded}
            aria-controls="tk-next-list"
            onClick={onToggleExpand}
          >
            {en
              ? expanded ? 'Show fewer' : `All ${steps.length} ›`
              : expanded ? '收起' : `全部 ${steps.length} 项 ›`}
          </button>
        )}
      </div>

      <ol id="tk-next-list" className={s.nextList}>
        {steps.map((step, i) => {
          const cls = [
            s.nextItem,
            !expanded && i >= 2 ? s.nextHiddenAll : '',
            !expanded && i === 1 ? s.nextHiddenMobile : '',
          ]
            .filter(Boolean)
            .join(' ');
          const isRdapBtn = step.action === 'rdap' && rdapSupported && registryNeedsRdap;
          return (
            <li key={step.key} className={cls}>
              <span className={s.nextIdx} aria-hidden="true">
                {i + 1}
              </span>
              <span className={s.nextText}>
                {step.text}
                {step.externalHint ? (
                  <small className={s.nextSubHint}> · {step.externalHint}</small>
                ) : null}
              </span>
              <span className={s.nextActs}>
                {step.href && step.action !== 'rdap' ? (
                  <Link href={step.href} className={s.nextActionLink}>
                    {step.ctaLabel} ›
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={s.nextActionBtn}
                    disabled={isRdapBtn && checkingRdap}
                    onClick={() => onAction(step.action, step.anchor)}
                  >
                    {isRdapBtn && checkingRdap
                      ? en ? 'Checking…' : '补查中…'
                      : `${step.ctaLabel} ›`}
                  </button>
                )}
                {step.showSellerBtn && (
                  <button
                    type="button"
                    className={s.nextSellerBtn}
                    onClick={onSelectSeller}
                  >
                    {en ? 'Using Seller Center' : '我在用跨境后台'}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
