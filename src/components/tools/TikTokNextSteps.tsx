'use client';

import Link from 'next/link';
import { useState, type CSSProperties } from 'react';
import type { Action, Anchor, Assessment } from '@/lib/tiktok/rules';
import { formatNextSteps } from './tiktok-copy';
import s from './tiktok-workbench.module.css';

export type SymptomKey = 'zero' | 'twohundred';

interface SymptomItem {
  title: string;
  body: string;
}

const SYMPTOM_BULLETS: Record<
  SymptomKey,
  {
    zhLabel: string;
    enLabel: string;
    zh: readonly [SymptomItem, SymptomItem, SymptomItem];
    en: readonly [SymptomItem, SymptomItem, SymptomItem];
  }
> = {
  zero: {
    zhLabel: '0 播放 / 刷不出网',
    enLabel: '0 views / no feed',
    zh: [
      {
        title: 'SIM 卡与地区设置',
        body: '跨区运营时先核对账号、应用与设备的地区及手动时区；若插有非目标区 SIM 卡（Android 仍可读运营商信息）或开启了定位，建议按目标区环境隔离。',
      },
      {
        title: '官方原版客户端',
        body: '仅使用官方应用商店原版应用，排查第三方修改或重签名安装包。',
      },
      {
        title: '作品可见范围与设备记录',
        body: '先看视频是否被设为私密（使用未通过审核的三方 Direct Post 接口发布会被限制为仅自己可见），并排查自动化点击注入或同机旧封号残留。',
      },
    ],
    en: [
      {
        title: 'SIM & region settings',
        body: 'When operating cross-region, check account, app, and device region plus manual time zone first; a non-target SIM (readable on Android) or active Location Services can conflict.',
      },
      {
        title: 'Official app build',
        body: 'Use the unmodified app from the official store and rule out altered or re-signed packages.',
      },
      {
        title: 'Post visibility & device history',
        body: 'Check whether posts are restricted to private/self-only (common with unreviewed Direct Post API tools), and rule out UI automation or prior bans on the same phone.',
      },
    ],
  },
  twohundred: {
    zhLabel: '稳定卡 200–300 播',
    enLabel: 'Stuck at 200–300 views',
    zh: [
      {
        title: '别仅凭播放量换 IP',
        body: '仅凭播放量无法判断网络是否正常；本页未检出硬伤时，频繁更换出口反而增加环境波动。',
      },
      {
        title: '先查推荐资格提示',
        body: '在 App 内打开 Account check 与单条视频 Analytics，查看是否有 Ineligible for the For You feed 或非原创提示。',
      },
      {
        title: '再比较留存与完播',
        body: '若账号与视频均无受限提示，优先比较前几秒留存与完播数据，而非反复折腾网络。',
      },
    ],
    en: [
      {
        title: 'Do not judge IP by views',
        body: 'View counts alone cannot prove network status; when no hard IP conflict appears here, frequent exit rotation adds instability.',
      },
      {
        title: 'Check feed eligibility',
        body: 'Open in-app Account check and video Analytics to check for Ineligible for the For You feed or unoriginal content notices.',
      },
      {
        title: 'Compare retention metrics',
        body: 'If neither account nor video shows a restriction notice, compare early retention and completion data before changing networks.',
      },
    ],
  },
};

function SymptomTriage({
  en,
  listId,
  containerId,
  active,
  onToggle,
}: {
  en: boolean;
  listId: string;
  containerId?: string;
  active: SymptomKey | null;
  onToggle: (next: SymptomKey | null) => void;
}) {
  const bullets = active ? (en ? SYMPTOM_BULLETS[active].en : SYMPTOM_BULLETS[active].zh) : null;
  return (
    <div id={containerId} tabIndex={-1} className={s.triageWrap}>
      <div className={s.symptomPills}>
        {(['zero', 'twohundred'] as const).map((key) => {
          const isActive = active === key;
          return (
            <button
              key={key}
              type="button"
              className={`${s.symptomPill}${isActive ? ` ${s.symptomPillActive}` : ''}`}
              aria-expanded={isActive}
              aria-controls={listId}
              onClick={() => onToggle(isActive ? null : key)}
            >
              {en ? SYMPTOM_BULLETS[key].enLabel : SYMPTOM_BULLETS[key].zhLabel}
            </button>
          );
        })}
      </div>
      <div
        id={listId}
        tabIndex={-1}
        className="accordion-grid"
        data-open={active !== null ? 'true' : 'false'}
        inert={active === null}
      >
        <div className="accordion-inner">
          {bullets && (
            <ul className={s.stopChecklist}>
              {bullets.map((item) => (
                <li key={item.title}>
                  <strong>{item.title}</strong>
                  <span>{item.body}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

interface TikTokNextStepsProps {
  en: boolean;
  mounted: boolean;
  assessment: Assessment;
  rdapSupported: boolean;
  registryNeedsRdap?: boolean;
  checkingRdap: boolean;
  expanded: boolean;
  symptom?: SymptomKey | null;
  onSelectSymptom?: (next: SymptomKey | null) => void;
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
  symptom,
  onSelectSymptom,
  skipPrimary = null,
  onToggleExpand,
  onAction,
  onSelectSeller,
}: TikTokNextStepsProps) {
  const [localSymptom, setLocalSymptom] = useState<SymptomKey | null>(null);
  const [triageOpen, setTriageOpen] = useState(false);

  if (!mounted || assessment.status === 'pending') return null;

  const activeSymptom = symptom !== undefined ? symptom : localSymptom;
  const setActiveSymptom = (next: SymptomKey | null) => {
    if (onSelectSymptom) onSelectSymptom(next);
    else setLocalSymptom(next);
  };

  if (assessment.canStop) {
    return (
      <section
        className={`qc-panel qc-rise ${s.nextPanel}`}
        style={{ '--dl': '90ms' } as CSSProperties}
        aria-label={en ? 'Next checks' : '下一步排查'}
      >
        <div className="qc-panel-h">
          <h2>{en ? 'Pause IP changes' : '暂时不用再换 IP'}</h2>
        </div>
        <p className={s.stopLead}>
          {en
            ? 'No clear network or browser conflict surfaced (web checks cannot measure relay jitter; keep one stable exit). If reach is still limited, pick what you see:'
            : '已测网络与浏览器项目未见明显异常（网页测不到中转延迟跳变，选定稳定出口后请固定使用）。若仍受限，按你的现象排查：'}
        </p>
        <SymptomTriage
          en={en}
          listId="tk-stop-list"
          containerId="tk-symptom-triage"
          active={activeSymptom}
          onToggle={setActiveSymptom}
        />
      </section>
    );
  }

  const allSteps = formatNextSteps(assessment, en, rdapSupported, registryNeedsRdap);
  const isSkipped = (st: (typeof allSteps)[number]) =>
    !st.href &&
    Boolean(skipPrimary?.some((k) => k.action === st.action && k.anchor === st.anchor));
  const steps = allSteps.filter((st) => !isSkipped(st));
  const skipIdx = steps.length < allSteps.length ? 0 : -1;
  const showZeroHardRow =
    assessment.mode === 'self' &&
    assessment.hard.length === 0 &&
    !assessment.canStop &&
    assessment.score !== null;

  if (steps.length === 0 && !showZeroHardRow) return null;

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
      {steps.length > 0 && (
        <>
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
        </>
      )}

      {showZeroHardRow && (
        <div className={steps.length > 0 ? s.zeroHardRow : s.zeroHardRowSolo}>
          <div className={s.zeroHardLine}>
            <span className={s.zeroHardText}>
              {en
                ? 'No hard IP conflict · Seeing 0 or 200–300 views?'
                : '未见网络硬伤 · 若遇 0 播放或卡在 200–300 播：'}
            </span>
            <button
              type="button"
              className={s.panelToggleLink}
              aria-expanded={triageOpen}
              aria-controls="tk-zero-hard-triage"
              onClick={() => setTriageOpen((v) => !v)}
            >
              {en
                ? triageOpen ? 'Hide' : 'Check by symptom ›'
                : triageOpen ? '收起' : '按症状自查 ›'}
            </button>
          </div>
          {triageOpen && (
            <div id="tk-zero-hard-triage">
              <SymptomTriage
                en={en}
                listId="tk-stop-list"
                containerId="tk-symptom-triage"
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
