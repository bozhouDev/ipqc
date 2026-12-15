'use client';

import { Check, Copy, Mail } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalUi } from '@/components/layout/ToastProvider';
import { SITE_CONTACT_EMAIL, SITE_CONTACT_MAILTO } from '@/config/site-contact';

interface ContactEmailProps {
  locale?: 'zh' | 'en';
  variant?: 'inline' | 'card';
  showIcon?: boolean;
  subject?: string;
}

function buildMailtoHref(subject?: string): string {
  if (!subject) return SITE_CONTACT_MAILTO;
  return `${SITE_CONTACT_MAILTO}?subject=${encodeURIComponent(subject)}`;
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below
    }
  }

  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function ContactEmail({
  locale = 'zh',
  variant = 'inline',
  showIcon = false,
  subject,
}: ContactEmailProps) {
  const ui = useOptionalUi();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const isEn = locale === 'en';
  const mailtoHref = buildMailtoHref(subject);

  const handleCopy = useCallback(async () => {
    const ok = await copyText(SITE_CONTACT_EMAIL);
    if (!ok) {
      ui?.showToast(
        isEn ? 'Copy failed — please select the address manually' : '复制失败，请手动选中邮箱地址',
        'warn',
      );
      return;
    }

    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1800);
    ui?.showToast(
      isEn ? `Copied ${SITE_CONTACT_EMAIL}` : `已复制邮箱 ${SITE_CONTACT_EMAIL}`,
      'success',
    );
  }, [isEn, ui]);

  if (variant === 'card') {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3"
        style={{
          borderColor: 'var(--border-default)',
          background: 'var(--bg-elevated)',
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ background: 'var(--bg-subtle)', color: 'var(--ink-primary)' }}
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
          </span>
          <a
            href={mailtoHref}
            className="font-mono-qc truncate text-[14px] font-semibold underline-offset-4 transition-colors hover:underline"
            style={{ color: 'var(--ink-primary)' }}
          >
            {SITE_CONTACT_EMAIL}
          </a>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <a
            href={mailtoHref}
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isEn ? 'Send email' : '发送邮件'}</span>
          </a>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: copied ? 'var(--tone-ok)' : 'var(--ink-secondary)',
            }}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{copied ? (isEn ? 'Copied' : '已复制') : isEn ? 'Copy email' : '复制邮箱'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 align-baseline">
      {showIcon ? <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      <a
        href={mailtoHref}
        className="font-mono-qc underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
        style={{ color: 'var(--ink-secondary)' }}
      >
        {SITE_CONTACT_EMAIL}
      </a>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={isEn ? `Copy ${SITE_CONTACT_EMAIL}` : `复制邮箱 ${SITE_CONTACT_EMAIL}`}
        title={isEn ? 'Copy email address' : '复制邮箱地址'}
        className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
        style={{ color: copied ? 'var(--tone-ok)' : 'var(--ink-muted)' }}
      >
        {copied ? (
          <Check className="h-3 w-3" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
    </span>
  );
}
