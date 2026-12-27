'use client';

import { Check, ChevronDown, Copy, RefreshCw } from 'lucide-react';
import { useState, type ReactNode, type Ref } from 'react';
import { trackEvent } from '@/lib/analytics/client';
import styles from './tools.module.css';

export type Tone = 'good' | 'warn' | 'bad' | 'muted';

export function Fact({
  label,
  children,
  detail,
  tone,
}: {
  label: string;
  children: ReactNode;
  detail?: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd data-tone={tone}>
        {children}
        {detail && <small>{detail}</small>}
      </dd>
    </div>
  );
}

export function Finding({
  viewRef,
  title,
  children,
  tone = 'muted',
  badge,
  action,
}: {
  title: string;
  children: ReactNode;
  tone?: Tone;
  badge?: string;
  action?: ReactNode;
  viewRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={viewRef} role="status" className={styles.finding} data-tone={tone}>
      {badge ? (
        <div className={styles.findingHead}>
          <span className={styles.findingBadge} data-tone={tone}>
            <span className={styles.findingDot} aria-hidden="true" />
            {badge}
          </span>
        </div>
      ) : null}
      <h2>{title}</h2>
      <p>{children}</p>
      {action ? <div className={styles.findingAction}>{action}</div> : null}
    </div>
  );
}

export function EvidenceFold({
  title,
  meta,
  defaultOpen = false,
  children,
}: {
  title: string;
  meta?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details className={styles.evidenceFold} open={defaultOpen || undefined}>
      <summary className={styles.evidenceSummary}>
        <span className={styles.evidenceTitle}>{title}</span>
        {meta ? <span className={styles.evidenceMeta}>{meta}</span> : null}
        <ChevronDown size={14} className={styles.evidenceChevron} aria-hidden="true" />
      </summary>
      <div className={styles.evidenceBody}>{children}</div>
    </details>
  );
}

export function Retry({
  onClick,
  busy,
  en = false,
}: {
  onClick: () => void;
  busy: boolean;
  en?: boolean;
}) {
  return (
    <button type="button" disabled={busy} onClick={onClick} className={styles.secondary}>
      <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />
      {en ? (busy ? 'Checking…' : 'Retest') : busy ? '检测中…' : '重新检测'}
    </button>
  );
}

// Only accept summaries assembled from fixed labels and counts, never the raw report.
export function PrivateSummary({
  text,
  tool,
  en = false,
}: {
  text: string;
  tool: string;
  en?: boolean;
}) {
  const [copied, setCopied] = useState('');
  const [failed, setFailed] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setFailed(false);
      trackEvent('tool_summary_copy', { tool });
    } catch {
      setFailed(true);
    }
  }
  return (
    <details
      className={styles.summary}
      onToggle={(event) => {
        if (event.currentTarget.open) trackEvent('tool_summary_view', { tool });
        else {
          setCopied('');
          setFailed(false);
        }
      }}
    >
      <summary>
        <Copy size={16} />
        {en ? 'Preview a redacted summary' : '预览脱敏报告'}
        <ChevronDown size={16} />
      </summary>
      <pre>{text}</pre>
      <button className={styles.primary} type="button" onClick={copy}>
        {copied === text ? <Check size={16} /> : <Copy size={16} />}
        {copied === text ? (en ? 'Copied' : '已复制') : en ? 'Copy summary' : '复制脱敏报告'}
      </button>
      {failed && (
        <p role="status">
          {en ? 'Select the text above to copy manually.' : '无法访问剪贴板，请选中上方文字复制。'}
        </p>
      )}
    </details>
  );
}
