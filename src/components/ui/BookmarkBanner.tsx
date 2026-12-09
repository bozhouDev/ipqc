'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { Star, X } from 'lucide-react';
import { useUi } from '@/components/layout/ToastProvider';
import { trackEvent } from '@/lib/analytics/client';

interface BookmarkBannerProps {
  /** 仅在用户第 2 次及以上完成复测对比时轻提示一次（首次检测不打扰） */
  visible: boolean;
}

export function BookmarkBanner({ visible }: BookmarkBannerProps) {
  const {
    hydrated,
    bookmarkBannerDismissed,
    isBookmarked,
    osKind,
    canInstallPwa,
    openBookmark,
    dismissBookmarkBanner,
  } = useUi();

  const shouldShow = hydrated && visible && !bookmarkBannerDismissed && !isBookmarked;
  const shortcutLabel = osKind === 'mac' ? '⌘+D' : 'Ctrl+D';

  return (
    <AnimatePresence>
      {shouldShow ? (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-4 py-2.5 text-[12.5px]"
          style={{
            background: 'var(--bg-paper)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
              style={{
                background: 'var(--tone-warn-bg)',
                color: 'var(--tone-warn)',
              }}
            >
              <Star className="h-3.5 w-3.5 fill-current" />
            </span>
            <span style={{ color: 'var(--ink-secondary)' }}>
              经常切节点复测？
              {osKind === 'ios' || osKind === 'android' ? (
                <>添加到主屏幕或书签，下次回来直接对比分差</>
              ) : (
                <>
                  按{' '}
                  <kbd
                    className="font-mono-qc rounded border px-1.5 py-[1px] text-[11px] font-semibold"
                    style={{
                      borderColor: 'var(--border-default)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    {shortcutLabel}
                  </kbd>{' '}
                  收藏本站，下次回来直接对比分差
                </>
              )}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                trackEvent('bookmark_banner_action', { action: 'open' });
                openBookmark();
              }}
              className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-primary)',
              }}
            >
              <span>{canInstallPwa ? '添加到桌面' : '收藏方法'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                trackEvent('bookmark_banner_action', { action: 'dismiss' });
                dismissBookmarkBanner();
              }}
              aria-label="不再提示收藏"
              className="inline-flex h-[28px] cursor-pointer items-center gap-0.5 rounded-full px-2 text-[11.5px] transition-colors hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <X className="h-3 w-3" />
              <span>不再提示</span>
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
