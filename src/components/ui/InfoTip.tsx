'use client';

import { HelpCircle } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export interface InfoTipProps {
  /** 简短清晰的大白话解释内容（支持纯文本或轻量 JSX） */
  content: ReactNode;
  /** 屏幕阅读器标签 */
  label?: string;
  /** 气泡水平对齐偏好，自动按视口边界防裁切 */
  align?: 'left' | 'center' | 'right';
  /** 气泡展开方向偏好，贴底时自动上翻 */
  side?: 'top' | 'bottom';
  /** 图标尺寸 */
  size?: 'sm' | 'md';
  className?: string;
}

interface TipCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
}

/**
 * 轻量渐进披露问号气泡（桌面 hover + 移动端/键盘 click）
 * 使用 Portal + fixed 定位，彻底规避父容器 overflow-hidden 裁切与屏幕边缘溢出。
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
  const [coords, setCoords] = useState<TipCoords | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estWidth = Math.min(288, vw - 24);
    const estHeight = tipRef.current?.offsetHeight ?? 92;
    const gap = 8;

    let placement: 'top' | 'bottom' = side;
    if (side === 'bottom' && rect.bottom + gap + estHeight > vh - 12 && rect.top > estHeight + gap + 12) {
      placement = 'top';
    } else if (side === 'top' && rect.top - gap - estHeight < 12 && vh - rect.bottom > estHeight + gap + 12) {
      placement = 'bottom';
    }

    let left =
      align === 'left'
        ? rect.left
        : align === 'right'
          ? rect.right - estWidth
          : rect.left + rect.width / 2 - estWidth / 2;

    left = Math.max(12, Math.min(left, vw - estWidth - 12));
    const top =
      placement === 'top'
        ? Math.max(12, rect.top - gap - estHeight)
        : Math.min(vh - estHeight - 12, rect.bottom + gap);

    setCoords({ top, left, placement });
  }, [align, side]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    const onScrollOrResize = () => updatePosition();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        tipRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setPinned(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
      }
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    if (pinned) return;
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, 120);
  };

  const handleToggleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    cancelClose();
    setPinned((prev) => {
      const next = !prev;
      setOpen(next);
      return next;
    });
  };

  const iconSize = size === 'md' ? 'h-4 w-4' : 'h-4 w-4';

  return (
    <span
      className={`relative inline-flex items-center align-middle ${className}`}
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggleClick}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        className="inline-flex cursor-pointer items-center justify-center rounded-full p-0.5 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)]"
      >
        <HelpCircle className={iconSize} />
      </button>

      {open && coords && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={tipRef}
              id={tipId}
              role="tooltip"
              onMouseEnter={cancelClose}
              onMouseLeave={scheduleClose}
              className="fixed z-[9999] w-max max-w-[288px] rounded-xl px-3.5 py-2.5 text-left text-[13px] leading-[1.65] font-normal whitespace-normal shadow-xl"
              style={{
                top: `${coords.top}px`,
                left: `${coords.left}px`,
                background: '#1c1f24',
                color: '#f3f4f6',
                border: '1px solid rgba(255,255,255,0.1)',
              }}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
