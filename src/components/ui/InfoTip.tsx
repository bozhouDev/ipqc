'use client';

import { HelpCircle } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface InfoTipProps {
  /** 简短清晰的大白话解释内容（支持纯文本或轻量 JSX） */
  content: ReactNode;
  /** 屏幕阅读器标签 */
  label?: string;
  /** 气泡水平对齐方向，避免贴边裁切 */
  align?: 'left' | 'center' | 'right';
  /** 气泡展开方向 */
  side?: 'top' | 'bottom';
  /** 图标尺寸 */
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * 轻量渐进披露问号气泡（桌面 hover + 移动端/键盘 click）
 * 把专业解释、边界说明与扣分细则收进气泡，保持主界面清爽呼吸感。
 */
export function InfoTip({
  content,
  label = '查看说明',
  align = 'center',
  side = 'bottom',
  size = 'sm',
  className = '',
}: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleMouseEnter = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setOpen(true);
  };

  const handleMouseLeave = () => {
    if (pinned) return;
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, 120);
  };

  const handleToggleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setPinned((prev) => {
      const next = !prev;
      setOpen(next);
      return next;
    });
  };

  const alignClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  const sideClass = side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2';
  const iconSize = size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5';

  return (
    <span
      ref={containerRef}
      className={`relative inline-flex items-center align-middle ${className}`}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        onClick={handleToggleClick}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        className="inline-flex cursor-pointer items-center justify-center rounded-full p-0.5 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]"
      >
        <HelpCircle className={iconSize} />
      </button>

      {open ? (
        <span
          id={tipId}
          role="tooltip"
          className={`pointer-events-auto absolute z-50 w-max max-w-[272px] rounded-xl px-3 py-2 text-left text-[12px] leading-[1.6] font-normal whitespace-normal shadow-lg ${alignClass} ${sideClass}`}
          style={{
            background: '#1c1f24',
            color: '#f3f4f6',
            border: '1px solid rgba(255,255,255,0.1)',
          }}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
