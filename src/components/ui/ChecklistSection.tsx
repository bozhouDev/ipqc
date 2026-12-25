'use client';

import { motion } from 'framer-motion';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ActionGuideTrigger } from '@/components/ui/ActionGuideCard';
import { maskIpsInText } from '@/components/ui/theme-tokens';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import type { FixSuggestion, FullScanState } from '@/types/ipqc';
import { usePathname } from 'next/navigation';

export interface ProbeChannelStep {
  id: string;
  label: string;
  state: 'done' | 'active' | 'queued';
}

interface ChecklistSectionProps {
  suggestions: FixSuggestion[];
  /** 是否仍在扫描中（任一通道尚未收口时严禁输出绿色「无异常 / 无需特别处理」） */
  isScanning: boolean;
  phase: FullScanState['phase'];
  isLookupMode: boolean;
  maskIp?: boolean;
  channelSteps?: ProbeChannelStep[];
  /** 步骤弹窗内「改好了，重新检测」回调 */
  onRetest?: () => void;
}

const CATEGORY_LABEL: Record<FixSuggestion['category'], string> = {
  ip: 'IP 属性',
  environment: '本机设置',
  routing: '路由分流',
  platform: '平台网络层',
};

function ChannelProgressStrip({ steps }: { steps: ProbeChannelStep[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="实时通道核验进度">
      {steps.map((step) => {
        const isDone = step.state === 'done';
        const isActive = step.state === 'active';
        return (
          <span
            key={step.id}
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[11.5px] font-medium transition-colors duration-200"
            style={
              isDone
                ? {
                    borderColor: 'color-mix(in srgb, var(--tone-ok) 24%, var(--border-default))',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-primary)',
                  }
                : isActive
                  ? {
                      borderColor: 'var(--border-strong)',
                      background: 'var(--bg-paper)',
                      color: 'var(--ink-primary)',
                    }
                  : {
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-muted)',
                    }
            }
          >
            {isDone ? (
              <Check
                className="h-3 w-3 shrink-0"
                strokeWidth={2.6}
                style={{ color: 'var(--tone-ok)' }}
              />
            ) : isActive ? (
              <span
                className="animate-breathe h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: 'var(--active-vivid)' }}
              />
            ) : (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full opacity-40"
                style={{ background: 'var(--ink-muted)' }}
              />
            )}
            <span>{step.label}</span>
          </span>
        );
      })}
    </div>
  );
}

export function ChecklistSection({
  suggestions,
  isScanning,
  phase,
  isLookupMode,
  maskIp = false,
  channelSteps = [],
  onRetest,
}: ChecklistSectionProps) {
  const pathname = usePathname() || '/';
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  const signature = suggestions.map((s) => s.id).join('|');
  useEffect(() => {
    setOpenIds({});
  }, [signature]);

  const capped = suggestions.slice(0, 3);
  const isPending = isScanning || phase === 'idle';
  const isComplete = phase === 'complete' && !isPending;
  const isError = phase === 'error';

  const toggleExpand = (item: FixSuggestion) => {
    const nextOpen = !openIds[item.id];
    setOpenIds((prev) => ({ ...prev, [item.id]: nextOpen }));
    if (nextOpen) {
      trackEvent('suggestion_click', {
        page: resolveAnalyticsPage(pathname),
        suggestion_id: item.id.slice(0, 60),
        severity: item.severity,
      });
    }
  };

  // Stage 3 error with no suggestions: handled cleanly by Workbench error card
  if (isError && capped.length === 0) {
    return null;
  }

  // Stage 2 complete with 0 issues: single compact confirmation strip (avoid redundant empty green box)
  if (isComplete && capped.length === 0) {
    return (
      <div
        data-export-hide="true"
        data-replay-block=""
        className="flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px]"
        style={{
          borderColor: 'color-mix(in srgb, var(--tone-ok) 28%, var(--border-default))',
          background: 'var(--tone-ok-bg)',
        }}
      >
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
          style={{ background: 'var(--bg-paper)', color: 'var(--tone-ok)' }}
        >
          <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
        </span>
        <span className="font-medium" style={{ color: 'var(--tone-ok)' }}>
          {isLookupMode
            ? '目标 IP 未触发高危或严重风险规则'
            : '优先核对：未发现需重点处理的异常'}
        </span>
      </div>
    );
  }

  const remainingSteps = channelSteps.filter((s) => s.state !== 'done');

  return (
    <div
      data-export-hide="true"
      data-replay-block=""
      className="overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--border-default)',
        background: 'var(--bg-elevated)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between gap-3 border-b px-4 py-2.5 text-[14px] leading-normal"
        style={{ borderColor: 'var(--border-default)' }}
      >
        <span
          className="shrink-0 font-semibold whitespace-nowrap"
          style={{ color: 'var(--ink-primary)' }}
        >
          {isPending
            ? capped.length > 0
              ? `发现 ${capped.length} 项待核对`
              : '正在检测网络环境'
            : capped.length === 0
              ? '优先核对'
              : `优先核对（${capped.length} 项）`}
        </span>

        {isPending ? (
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-[11px] whitespace-nowrap"
            style={{ color: 'var(--ink-muted)' }}
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>{capped.length > 0 ? '其余项检测中…' : '检测中…'}</span>
          </span>
        ) : capped.length === 0 ? (
          <span
            className="shrink-0 text-[11px] font-medium whitespace-nowrap"
            style={{ color: 'var(--tone-ok)' }}
          >
            未见异常
          </span>
        ) : null}
      </div>

      {/* Body */}
      {isPending && capped.length === 0 ? (
        /* Stage 0 & Stage 1 (0 findings so far): NEVER show green checkmark! Show live probe progress */
        <div
          className="flex flex-col gap-2.5 px-3.5 py-3"
          style={{ background: 'var(--bg-paper)' }}
        >
          {channelSteps.length > 0 ? (
            <ChannelProgressStrip steps={channelSteps} />
          ) : (
            <div className="flex items-center gap-2">
              <div className="skeleton-shimmer h-6 w-20 rounded-full" />
              <div className="skeleton-shimmer h-6 w-24 rounded-full" />
              <div className="skeleton-shimmer h-6 w-20 rounded-full" />
            </div>
          )}
        </div>
      ) : isComplete && capped.length === 0 ? (
        /* Stage 2 complete with 0 findings: ONLY here do we show the green checkmark! */
        <motion.div
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-center gap-2.5 px-3.5 py-3"
          style={{ background: 'var(--bg-paper)' }}
        >
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
            style={{ background: 'var(--tone-ok-bg)', color: 'var(--tone-ok)' }}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
          </span>
          <strong className="text-[14.5px] font-semibold" style={{ color: 'var(--tone-ok)' }}>
            未发现需重点核对的异常
          </strong>
        </motion.div>
      ) : (
        /* Confirmed findings (in Stage 1 partial or Stage 2 complete) */
        <div>
          <ul
            className="m-0 list-none divide-y p-0"
            style={{ borderColor: 'var(--border-default)' }}
          >
            {capped.map((item, idx) => {
              const isOpen = Boolean(openIds[item.id]);
              const isSevere = item.severity === 'critical' || item.severity === 'high';
              const displayTitle = maskIpsInText(item.title, maskIp);
              const displayAction = maskIpsInText(item.action, maskIp);
              const displayDetail = maskIpsInText(item.detail, maskIp);
              const observed = item.observed ? maskIpsInText(item.observed, maskIp) : null;
              const whenToCare = item.whenToCare ? maskIpsInText(item.whenToCare, maskIp) : null;
              const howToVerify = item.howToVerify ? maskIpsInText(item.howToVerify, maskIp) : null;
              const hasStructured = Boolean(observed || whenToCare || howToVerify);
              const hasExtraDetail = item.guide
                ? Boolean(observed || whenToCare)
                : Boolean(hasStructured || displayDetail);

              return (
                <motion.li
                  key={item.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: 0.28,
                    delay: idx * 0.06,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  style={{
                    background: 'var(--bg-paper)',
                    borderColor: 'var(--border-default)',
                  }}
                >
                  <div
                    className={`grid items-start gap-2.5 px-3.5 py-3 ${
                      hasExtraDetail
                        ? 'grid-cols-[20px_minmax(0,1fr)_auto]'
                        : 'grid-cols-[20px_minmax(0,1fr)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="font-mono-qc mt-[2px] inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-md text-[11px] font-bold"
                      style={{
                        background: isSevere ? 'var(--tone-bad-bg)' : 'var(--tone-warn-bg)',
                        color: isSevere ? 'var(--tone-bad)' : 'var(--tone-warn)',
                        border: `1px solid ${
                          isSevere
                            ? 'color-mix(in srgb, var(--tone-bad) 32%, transparent)'
                            : 'color-mix(in srgb, var(--tone-warn) 34%, transparent)'
                        }`,
                      }}
                    >
                      {idx + 1}
                    </span>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="shrink-0 rounded px-2 py-[2px] text-[11.5px] font-semibold"
                          style={{
                            background: isSevere ? 'var(--tone-bad-bg)' : 'var(--tone-warn-bg)',
                            color: isSevere ? 'var(--tone-bad)' : 'var(--tone-warn)',
                          }}
                        >
                          {isSevere ? '重点' : '留意'}
                        </span>
                        <span
                          className="text-[14.5px] font-bold sm:text-[15px]"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {displayTitle}
                        </span>
                      </div>
                      <p
                        className="m-0 mt-1 text-[13.5px] font-medium leading-[1.6]"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {displayAction}
                      </p>
                      {item.guide ? (
                        <ActionGuideTrigger
                          title={displayTitle}
                          guide={item.guide}
                          tone={isSevere ? 'bad' : 'warn'}
                          observed={observed}
                          whenToCare={whenToCare}
                          onRetest={onRetest}
                        />
                      ) : null}
                    </div>

                    {hasExtraDetail ? (
                      <button
                        type="button"
                        onClick={() => toggleExpand(item)}
                        aria-expanded={isOpen}
                        className="inline-flex min-h-[40px] sm:min-h-[32px] cursor-pointer items-center gap-0.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <span>{isOpen ? '收起' : '详情'}</span>
                        <ChevronDown
                          className="h-3.5 w-3.5 transition-transform duration-220"
                          style={{ transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
                        />
                      </button>
                    ) : null}
                  </div>

                  {hasExtraDetail ? (
                    <div className="accordion-grid" data-open={isOpen ? 'true' : 'false'}>
                      <div className="accordion-inner">
                        <div
                          className="mx-3.5 mb-2.5 rounded-lg border-l-2 px-3 py-2 text-[12px] leading-[1.58] sm:ml-[42px]"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderLeftColor: isSevere ? 'var(--tone-bad)' : 'var(--tone-warn)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          {hasStructured ? (
                            <div className="space-y-1.5">
                              {observed ? (
                                <div>
                                  <strong style={{ color: 'var(--ink-primary)' }}>测到了什么：</strong>
                                  {observed}
                                </div>
                              ) : null}
                              {whenToCare ? (
                                <div>
                                  <strong style={{ color: 'var(--ink-primary)' }}>何时需要管：</strong>
                                  {whenToCare}
                                </div>
                              ) : null}
                              {!item.guide && howToVerify ? (
                                <div>
                                  <strong style={{ color: 'var(--ink-primary)' }}>怎么复测：</strong>
                                  {howToVerify}
                                </div>
                              ) : null}
                            </div>
                          ) : (
                            <div>{displayDetail}</div>
                          )}
                          <div
                            className="font-mono-qc mt-1.5 text-[10.5px]"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            分类：{CATEGORY_LABEL[item.category]}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </motion.li>
              );
            })}
          </ul>

          {/* Subtle footer strip while remaining channels are still verifying */}
          {isPending && remainingSteps.length > 0 ? (
            <div
              className="flex flex-wrap items-center gap-2 border-t px-3.5 py-2 text-[11px]"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-muted)',
              }}
            >
              <span>仍在核验：</span>
              <ChannelProgressStrip steps={remainingSteps} />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
