'use client';

/**
 * 轻量内联站点图标组件（零外部图标请求，自适应浅色/深色主题）
 * 内置高频站点采用精致的几何/品牌简标，自定义域名渲染低饱和度首字母微章。
 */

interface SiteBrandIconProps {
  iconKey?: string;
  name: string;
  host: string;
  size?: number;
}

const BADGE_PALETTE: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: 'rgba(14, 165, 233, 0.14)', fg: '#0284c7' },
  { bg: 'rgba(16, 185, 129, 0.14)', fg: '#059669' },
  { bg: 'rgba(245, 158, 11, 0.16)', fg: '#d97706' },
  { bg: 'rgba(99, 102, 241, 0.14)', fg: '#4f46e5' },
  { bg: 'rgba(236, 72, 153, 0.14)', fg: '#db2777' },
  { bg: 'rgba(20, 184, 166, 0.14)', fg: '#0d9488' },
];

function hashColor(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return BADGE_PALETTE[Math.abs(h) % BADGE_PALETTE.length];
}

export function SiteBrandIcon({ iconKey, name, host, size = 20 }: SiteBrandIconProps) {
  const s = size;
  switch (iconKey) {
    case 'google':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <path fill="#4285F4" d="M21.8 12.23c0-.72-.06-1.42-.18-2.09H12v3.96h5.5a4.7 4.7 0 0 1-2.04 3.09v2.57h3.3c1.93-1.78 3.04-4.4 3.04-7.53Z" />
            <path fill="#34A853" d="M12 22c2.76 0 5.07-.91 6.76-2.47l-3.3-2.57c-.92.61-2.09.98-3.46.98-2.66 0-4.92-1.8-5.73-4.22H2.86v2.65A10 10 0 0 0 12 22Z" />
            <path fill="#FBBC05" d="M6.27 13.72A5.97 5.97 0 0 1 5.95 12c0-.6.11-1.18.32-1.72V7.63H2.86A10 10 0 0 0 2 12c0 1.61.39 3.14 1.07 4.37l3.2-2.65Z" />
            <path fill="#EA4335" d="M12 6.06c1.5 0 2.85.52 3.91 1.53l2.93-2.93C17.06 2.99 14.76 2 12 2a10 10 0 0 0-9.14 5.63l3.41 2.65C7.08 7.86 9.34 6.06 12 6.06Z" />
          </svg>
        </span>
      );
    case 'youtube':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 2} height={s - 2}>
            <rect x="2" y="5" width="20" height="14" rx="4" fill="#EF4444" />
            <path d="M10 9.2 15.5 12 10 14.8V9.2Z" fill="#FFFFFF" />
          </svg>
        </span>
      );
    case 'github':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s, color: 'var(--ink-primary)' }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3} fill="currentColor">
            <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.35 1.12 2.92.86.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.72 0 0 .84-.28 2.75 1.05a9.35 9.35 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
          </svg>
        </span>
      );
    case 'cloudflare':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 2} height={s - 2}>
            <path
              fill="#F38020"
              d="M16.5 16.5H6.2a3.2 3.2 0 0 1-.4-6.37 4.8 4.8 0 0 1 9.25-1.38 3.6 3.6 0 0 1 1.45 7.75Z"
            />
            <path fill="#FAAE40" d="M18.2 11.4a2.8 2.8 0 0 1 .4 5.1h-2.1a3.6 3.6 0 0 0 1.7-5.1Z" />
          </svg>
        </span>
      );
    case 'claude':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3} stroke="#D97757" strokeWidth="2.1" strokeLinecap="round">
            <line x1="12" y1="3.5" x2="12" y2="20.5" />
            <line x1="3.5" y1="12" x2="20.5" y2="12" />
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </span>
      );
    case 'chatgpt':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s, color: '#10A37F' }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3} fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 3.2a4.5 4.5 0 0 1 4.2 6.1M19.6 7.6a4.5 4.5 0 0 1-3.1 7.6M19.6 16.4a4.5 4.5 0 0 1-7.6 1.5M12 20.8a4.5 4.5 0 0 1-4.2-6.1M4.4 16.4a4.5 4.5 0 0 1 3.1-7.6M4.4 7.6a4.5 4.5 0 0 1 7.6-1.5" />
          </svg>
        </span>
      );
    case 'wechat':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 2} height={s - 2}>
            <ellipse cx="9.6" cy="10.4" rx="6.6" ry="5.5" fill="#07C160" />
            <ellipse cx="15.4" cy="14.5" rx="5.5" ry="4.6" fill="#22C55E" stroke="var(--bg-elevated)" strokeWidth="1.1" />
            <circle cx="7.6" cy="9.7" r="0.9" fill="#FFFFFF" />
            <circle cx="11.4" cy="9.7" r="0.9" fill="#FFFFFF" />
            <circle cx="13.8" cy="14" r="0.8" fill="#FFFFFF" />
            <circle cx="17" cy="14" r="0.8" fill="#FFFFFF" />
          </svg>
        </span>
      );
    case 'gemini':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <path fill="#4E8DF5" d="M12 2c1.2 5.4 4.6 8.8 10 10-5.4 1.2-8.8 4.6-10 10-1.2-5.4-4.6-8.8-10-10 5.4-1.2 8.8-4.6 10-10Z" />
          </svg>
        </span>
      );
    case 'x':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s, color: 'var(--ink-primary)' }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 4} height={s - 4} fill="currentColor">
            <path d="M18.2 3h3l-6.6 7.5L22.3 21h-6.1l-4.8-6.3L5.9 21H2.9l7-8L2.5 3h6.3l4.3 5.7L18.2 3Zm-1.1 16.2h1.7L7.8 4.7H6l11.1 14.5Z" />
          </svg>
        </span>
      );
    case 'discord':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <rect x="2.5" y="4.5" width="19" height="14.5" rx="4.5" fill="#5865F2" />
            <circle cx="9.2" cy="11.8" r="1.5" fill="#FFFFFF" />
            <circle cx="14.8" cy="11.8" r="1.5" fill="#FFFFFF" />
          </svg>
        </span>
      );
    case 'reddit':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <circle cx="12" cy="12" r="9.5" fill="#FF4500" />
            <ellipse cx="12" cy="13.5" rx="5.5" ry="3.8" fill="#FFFFFF" />
            <circle cx="10" cy="13" r="0.9" fill="#FF4500" />
            <circle cx="14" cy="13" r="0.9" fill="#FF4500" />
          </svg>
        </span>
      );
    case 'netflix':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <rect x="3" y="3" width="18" height="18" rx="4" fill="#18181B" />
            <path d="M8 18V6h2.4l3.2 7.2V6H16v12h-2.3l-3.3-7.3V18H8Z" fill="#E50914" />
          </svg>
        </span>
      );
    case 'shopify':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <path d="M6.5 7.5 17.5 6l1.5 13.5-13 1.5.5-13.5Z" fill="#95BF47" />
            <path d="M9.5 7.5a2.5 2.5 0 0 1 5 0" fill="none" stroke="#5E8E3E" strokeWidth="1.8" />
          </svg>
        </span>
      );
    case 'notion':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s, color: 'var(--ink-primary)' }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3} fill="none" stroke="currentColor" strokeWidth="1.9">
            <rect x="4" y="4" width="16" height="16" rx="3" />
            <path d="M9 16V8l6 8V8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      );
    case 'gitlab':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 3} height={s - 3}>
            <path d="M12 20 4 12.2 6.5 4.5 9.2 11h5.6l2.7-6.5L20 12.2 12 20Z" fill="#FC6D26" />
          </svg>
        </span>
      );
    case 'bilibili':
      return (
        <span className="qc-site-ic" style={{ width: s, height: s }} aria-hidden="true">
          <svg viewBox="0 0 24 24" width={s - 2} height={s - 2}>
            <rect x="3" y="6.5" width="18" height="13" rx="3.5" fill="#00A1D6" />
            <path d="M8 4 10 6.5M16 4l-2 2.5" stroke="#00A1D6" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="9.2" cy="13" r="1.2" fill="#FFFFFF" />
            <circle cx="14.8" cy="13" r="1.2" fill="#FFFFFF" />
          </svg>
        </span>
      );
    default: {
      const palette = hashColor(host || name);
      const letter = (name.trim()[0] || host.trim()[0] || '?').toUpperCase();
      return (
        <span
          className="qc-site-ic qc-site-ic-badge"
          style={{
            width: s,
            height: s,
            background: palette.bg,
            color: palette.fg,
          }}
          aria-hidden="true"
        >
          {letter}
        </span>
      );
    }
  }
}
