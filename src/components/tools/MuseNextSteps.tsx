'use client';

import Link from 'next/link';
import { useState, type CSSProperties } from 'react';
import {
  MUSE_SYMPTOMS,
  type MuseAction,
  type MuseAnchor,
  type MuseAssessment,
  type MuseSymptomKey,
} from '@/lib/muse/rules';
import { formatMuseNextSteps } from './muse-copy';
import ms from './muse-workbench.module.css';
import s from './tiktok-workbench.module.css';

function MuseSymptomTriage({
  listId,
  containerId,
  active,
  onToggle,
}: {
  listId: string;
  containerId?: string;
  active: MuseSymptomKey | null;
  onToggle: (next: MuseSymptomKey | null) => void;
}) {
  const activeDef = active ? MUSE_SYMPTOMS.find((x) => x.key === active) ?? null : null;
  return (
    <div id={containerId} tabIndex={-1} className={s.triageWrap}>
      <div className={s.symptomPills}>
        {MUSE_SYMPTOMS.map((item) => {
          const isActive = active === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`${s.symptomPill}${isActive ? ` ${s.symptomPillActive}` : ''}`}
              aria-expanded={isActive}
              aria-controls={listId}
              onClick={() => onToggle(isActive ? null : item.key)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div
        id={listId}
        tabIndex={-1}
        className="accordion-grid"
        data-open={activeDef !== null ? 'true' : 'false'}
        inert={activeDef === null}
      >
        <div className="accordion-inner">
          {activeDef && (
            <>
              <ul className={s.stopChecklist}>
                {activeDef.items.map((row) => (
                  <li key={row.title}>
                    <strong>{row.title}</strong>
                    <span>{row.body}</span>
                  </li>
                ))}
              </ul>
              {activeDef.link && (
                <div className={ms.symptomLinkRow}>
                  <Link href={activeDef.link.href} className={ms.cliShortcut}>
                    {activeDef.link.label} ›
                  </Link>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface MuseNextStepsProps {
  mounted: boolean;
  assessment: MuseAssessment;
  rdapSupported: boolean;
  registryNeedsRdap?: boolean;
  checkingRdap: boolean;
  expanded: boolean;
  symptom?: MuseSymptomKey | null;
  onSelectSymptom?: (next: MuseSymptomKey | null) => void;
  skipPrimary?: ReadonlyArray<{ action: MuseAction; anchor: MuseAnchor | null }> | null;
  onToggleExpand: () => void;
  onAction: (action: MuseAction, anchor: MuseAnchor | null) => void;
}

export function MuseNextSteps({
  mounted,
  assessment,
  rdapSupported,
  registryNeedsRdap = rdapSupported,
  checkingRdap,
  expanded,
  symptom,
  onSelectSymptom,
  skipPrimary = null,
  onToggleExpand,
  onAction,
}: MuseNextStepsProps) {
  const [localSymptom, setLocalSymptom] = useState<MuseSymptomKey | null>(null);
  const [triageOpen, setTriageOpen] = useState(false);

  if (!mounted || assessment.status === 'pending') return null;

  const activeSymptom = symptom !== undefined ? symptom : localSymptom;
  const setActiveSymptom = (next: MuseSymptomKey | null) => {
    if (onSelectSymptom) onSelectSymptom(next);
    else setLocalSymptom(next);
  };

  if (assessment.canStop) {
    return (
      <section
        className={`qc-panel qc-rise ${s.nextPanel}`}
        style={{ '--dl': '90ms' } as CSSProperties}
        aria-label="下一步排查"
      >
        <div className="qc-panel-h">
          <h2>暂时不用再换 IP</h2>
        </div>
        <p className={s.stopLead}>
          已测网络出口、开放地区快照与本机环境未见明显异常。若仍遇到卡顿或验证提示，按以下 4 类高频症状分流排查：
        </p>
        <MuseSymptomTriage
          listId="ms-stop-list"
          containerId="ms-symptom-triage"
          active={activeSymptom}
          onToggle={setActiveSymptom}
        />
      </section>
    );
  }

  const allSteps = formatMuseNextSteps(assessment, rdapSupported, registryNeedsRdap);
  const isSkipped = (st: (typeof allSteps)[number]) =>
    !st.href &&
    Boolean(skipPrimary?.some((k) => k.action === st.action && k.anchor === st.anchor));
  const steps = allSteps.filter((st) => !isSkipped(st));
  const showSymptomTriageRow = assessment.mode === 'self' && assessment.score !== null;

  if (steps.length === 0 && !showSymptomTriageRow) return null;

  const heading =
    assessment.mode === 'lookup'
      ? '验收前建议核对'
      : steps.length < allSteps.length
        ? '还要核对'
        : '先核对这几项';

  const hasMoreDesktop = steps.length > 2;
  const hasMoreMobile = steps.length > 1;

  return (
    <section
      className={`qc-panel qc-rise ${s.nextPanel}`}
      style={{ '--dl': '90ms' } as CSSProperties}
      aria-label={heading}
    >
      {steps.length > 0 && (
        <>
          <div className="qc-panel-h">
            <h2>{heading}</h2>
            {(hasMoreDesktop || hasMoreMobile) && (
              <button
                type="button"
                className={`${s.panelToggleLink}${!hasMoreDesktop ? ` ${s.mobileOnlyInline}` : ''}`}
                aria-expanded={expanded}
                aria-controls="ms-next-list"
                onClick={onToggleExpand}
              >
                {expanded ? '收起' : `全部 ${steps.length} 项 ›`}
              </button>
            )}
          </div>

          <ol id="ms-next-list" className={s.nextList}>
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
                  <span className={s.nextText}>{step.text}</span>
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
                        {isRdapBtn && checkingRdap ? '补查中…' : `${step.ctaLabel} ›`}
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      )}

      {showSymptomTriageRow && (
        <div className={steps.length > 0 ? s.zeroHardRow : s.zeroHardRowSolo}>
          <div className={s.zeroHardLine}>
            <span className={s.zeroHardText}>
              {assessment.hard.length === 0
                ? '未见网络硬伤 · 仍遇 Waitlist / 验证 / CLI 403 / 解除关联？'
                : '按 4 类 Muse 高频卡点快速区分网络层与账号层：'}
            </span>
            <button
              type="button"
              className={s.panelToggleLink}
              aria-expanded={triageOpen}
              aria-controls="ms-symptom-triage-panel"
              onClick={() => setTriageOpen((v) => !v)}
            >
              {triageOpen ? '收起' : '按症状自查 ›'}
            </button>
          </div>
          {triageOpen && (
            <div id="ms-symptom-triage-panel">
              <MuseSymptomTriage
                listId="ms-stop-list"
                containerId="ms-symptom-triage"
                active={activeSymptom}
                onToggle={setActiveSymptom}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
