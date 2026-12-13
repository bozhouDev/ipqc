'use client';

import { Check, ChevronDown, Copy, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { trackEvent } from '@/lib/analytics/client';
import styles from './tools.module.css';

export type Tone = 'good' | 'warn' | 'muted';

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
  title,
  children,
  tone = 'muted',
}: {
  title: string;
  children: ReactNode;
  tone?: Tone;
}) {
  return (
    <div role="status" className={styles.finding} data-tone={tone}>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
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
