'use client';

import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';
import type { FeedbackOutcome, FeedbackPlatform } from '@/types/ipqc';

interface FeedbackBarProps {
  ip: string | null;
  feedbackToken: string | null;
  platform?: FeedbackPlatform;
  disabled?: boolean;
}

const PLATFORM_OPTIONS: Array<{ id: FeedbackPlatform; label: string }> = [
  { id: 'general', label: '通用' },
  { id: 'claude', label: 'Claude' },
  { id: 'chatgpt', label: 'ChatGPT' },
  { id: 'gemini', label: 'Gemini' },
];

export function FeedbackBar({
  ip,
  feedbackToken,
  platform = 'general',
  disabled = false,
}: FeedbackBarProps) {
  const ui = useOptionalUi();
  const effectiveMaskIp = ui ? (ui.maskIpReady ? ui.maskIp : true) : true;
  const showToast = ui?.showToast;
  const [selectedPlatform, setSelectedPlatform] = useState<FeedbackPlatform>(platform);
  const [submitting, setSubmitting] = useState<FeedbackOutcome | null>(null);
  const [submitted, setSubmitted] = useState<FeedbackOutcome | null>(null);

  useEffect(() => {
    setSelectedPlatform(platform);
  }, [platform]);

  useEffect(() => {
    setSubmitted(null);
    setSubmitting(null);
  }, [ip, feedbackToken]);

  const handleSubmit = async (outcome: FeedbackOutcome) => {
    if (!ip || !feedbackToken || submitting || submitted || disabled) return;
    setSubmitting(outcome);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip,
          feedbackToken,
          kind: outcome,
          outcome,
          platform: selectedPlatform,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (res.ok && data?.ok !== false) {
        setSubmitted(outcome);
        trackEvent('feedback_submit', {
          platform: selectedPlatform,
          outcome,
        });
        const toastMap: Record<FeedbackOutcome, string> = {
          normal: '已匿名记录「一直正常」校准样本，谢谢反馈',
          challenge: '已匿名记录「遇到人机验证」校准样本，谢谢反馈',
          blocked: '已匿名记录「账号异常或被封」校准样本，谢谢反馈',
        };
        showToast?.(toastMap[outcome]);
      } else {
        showToast?.(data?.message || '提交未能完成，请重新检测后再试', 'warn');
      }
    } catch {
      showToast?.('网络波动，回报提交未成功', 'warn');
    } finally {
      setSubmitting(null);
    }
  };

  if (!ip || !feedbackToken || disabled) {
    return null;
  }

  return (
    <div
      data-replay-block=""
      className="mt-3.5 rounded-[12px] border border-dashed px-4 py-3 transition-colors"
      style={{
        background: 'var(--bg-paper)',
        borderColor: 'var(--border-dashed)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] leading-[1.55]" style={{ color: 'var(--ink-secondary)' }}>
            <strong style={{ color: 'var(--ink-primary)' }}>真实使用回报（匿名）：</strong>
            这个出口最近访问海外服务或 AI 平台的情况如何？用于持续校准评分模型。
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
            {platform === 'general' ? (
              <div className="inline-flex items-center gap-1" role="group" aria-label="回报对应平台">
                <span style={{ color: 'var(--ink-muted)' }}>场景：</span>
                {PLATFORM_OPTIONS.map((opt) => {
                  const active = selectedPlatform === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={Boolean(submitted)}
                      onClick={() => setSelectedPlatform(opt.id)}
                      className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] transition-colors disabled:cursor-default"
                      style={
                        active
                          ? {
                              background: 'var(--bg-subtle)',
                              color: 'var(--ink-primary)',
                              fontWeight: 600,
                            }
                          : { color: 'var(--ink-muted)' }
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            ) : null}

            <Link
              href={effectiveMaskIp ? '/corrections' : `/corrections?ip=${encodeURIComponent(ip)}`}
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-muted)' }}
            >
              判错了（类型 / 地区）？去提交纠错 →
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={Boolean(submitting) || Boolean(submitted)}
            onClick={() => handleSubmit('normal')}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all disabled:cursor-default"
            style={
              submitted === 'normal'
                ? {
                    borderColor: 'var(--tone-ok)',
                    background: 'var(--tone-ok-bg)',
                    color: 'var(--tone-ok)',
                  }
                : {
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-primary)',
                    opacity: submitted ? 0.45 : 1,
                  }
            }
          >
            {submitting === 'normal' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            <span>{submitted === 'normal' ? '已回报：一直正常' : '一直正常'}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(submitting) || Boolean(submitted)}
            onClick={() => handleSubmit('challenge')}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all disabled:cursor-default"
            style={
              submitted === 'challenge'
                ? {
                    borderColor: 'var(--tone-warn)',
                    background: 'var(--tone-warn-bg)',
                    color: 'var(--tone-warn)',
                  }
                : {
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-primary)',
                    opacity: submitted ? 0.45 : 1,
                  }
            }
          >
            {submitting === 'challenge' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            <span>{submitted === 'challenge' ? '已回报：人机验证' : '遇到人机验证'}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(submitting) || Boolean(submitted)}
            onClick={() => handleSubmit('blocked')}
            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all disabled:cursor-default"
            style={
              submitted === 'blocked'
                ? {
                    borderColor: 'var(--tone-bad)',
                    background: 'var(--tone-bad-bg)',
                    color: 'var(--tone-bad)',
                  }
                : {
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-primary)',
                    opacity: submitted ? 0.45 : 1,
                  }
            }
          >
            {submitting === 'blocked' ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" />
            )}
            <span>{submitted === 'blocked' ? '已回报：异常或被封' : '账号异常 / 被封'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
