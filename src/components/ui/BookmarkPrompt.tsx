'use client';

import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Download,
  Link2,
  Share,
  Smartphone,
  Star,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { useModalA11y } from '@/components/ui/use-modal-a11y';

function KeyCap({ children }: { children: string }) {
  return (
    <kbd
      className="font-mono-qc inline-flex min-w-[34px] items-center justify-center rounded-lg border px-2 py-1 text-[13px] font-bold shadow-[0_2px_0_var(--border-default)]"
      style={{
        background: 'var(--bg-paper)',
        borderColor: 'var(--border-strong)',
        color: 'var(--ink-primary)',
      }}
    >
      {children}
    </kbd>
  );
}

export function BookmarkPrompt() {
  const {
    bookmarkOpen,
    closeBookmark,
    osKind,
    canInstallPwa,
    triggerPwaInstall,
    markBookmarked,
    isBookmarked,
    showToast,
  } = useUi();

  const [siteUrl, setSiteUrl] = useState('https://ipqc.cc');
  const [copiedLink, setCopiedLink] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setSiteUrl(window.location.origin);
    }
  }, []);

  useModalA11y({
    open: bookmarkOpen,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    onEscape: closeBookmark,
  });

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(siteUrl);
      setCopiedLink(true);
      showToast(`已复制站点链接：${siteUrl}`);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      showToast('复制失败，请手动复制浏览器地址栏链接', 'info');
    }
  };

  const isMac = osKind === 'mac';
  const isIos = osKind === 'ios';
  const isAndroid = osKind === 'android';

  return (
    <AnimatePresence>
      {bookmarkOpen ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-85 flex items-center justify-center p-4"
          style={{
            background: 'rgba(8, 9, 11, 0.5)',
            backdropFilter: 'blur(4px)',
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="ipqc-bookmark-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeBookmark();
          }}
        >
          <motion.div
            ref={dialogRef}
            tabIndex={-1}
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="w-full max-w-[440px] overflow-hidden outline-none"
            style={{
              background: 'var(--bg-paper)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--r-cert)',
              boxShadow: 'var(--shadow-float)',
            }}
          >
            {/* Header */}
            <div
              className="flex items-center justify-between border-b px-4.5 py-3.5"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
              }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-full"
                  style={{
                    background: 'var(--tone-warn-bg)',
                    color: 'var(--tone-warn)',
                  }}
                >
                  <Star className="h-4 w-4 fill-current" />
                </span>
                <div>
                  <h3
                    id="ipqc-bookmark-title"
                    className="font-serif-qc m-0 text-[15.5px] font-bold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    收藏 IPQC · 换节点随时复测
                  </h3>
                </div>
              </div>

              <button
                ref={closeBtnRef}
                type="button"
                onClick={closeBookmark}
                aria-label="关闭收藏提示"
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--ink-muted)' }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="space-y-3.5 p-4.5">
              <p
                className="m-0 text-[13px] leading-[1.6]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                换节点后随时打开复测，本地自动对比上次分数变化，无需登录、免验证直出报告。
              </p>

              {/* OS-Adaptive Bookmark Instruction Card */}
              <div
                className="rounded-[10px] border p-3.5"
                style={{
                  borderColor: 'var(--border-default)',
                  background: 'var(--bg-elevated)',
                }}
              >
                {isIos ? (
                  <div className="flex items-start gap-3">
                    <span
                      className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Share className="h-4 w-4" />
                    </span>
                    <div className="text-[12.5px] leading-[1.6]">
                      <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                        iPhone / iPad Safari 添加到主屏幕
                      </strong>
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        点击浏览器底部的<strong>「分享」</strong>按钮，向下滑动选择
                        <strong>「添加到主屏幕」</strong>即可像 App 一样一键打开。
                      </span>
                    </div>
                  </div>
                ) : isAndroid ? (
                  <div className="flex items-start gap-3">
                    <span
                      className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
                      style={{
                        borderColor: 'var(--border-default)',
                        background: 'var(--bg-paper)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Smartphone className="h-4 w-4" />
                    </span>
                    <div className="text-[12.5px] leading-[1.6]">
                      <strong className="block" style={{ color: 'var(--ink-primary)' }}>
                        Android 浏览器收藏或添加到主屏幕
                      </strong>
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        点击浏览器右上角菜单，选择<strong>「添加书签」</strong>或
                        <strong>「添加到主屏幕」</strong>。
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div
                        className="text-[12.5px] font-bold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        快捷键加入书签栏
                      </div>
                      <div
                        className="mt-0.5 text-[11.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        按下后浏览器将弹出原生书签确认框
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <KeyCap>{isMac ? '⌘' : 'Ctrl'}</KeyCap>
                      <span
                        className="font-mono-qc text-[12px] font-bold"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        +
                      </span>
                      <KeyCap>D</KeyCap>
                    </div>
                  </div>
                )}
              </div>

              {/* PWA One-Click Desktop / Home Screen Install (when browser supports beforeinstallprompt) */}
              {canInstallPwa ? (
                <button
                  type="button"
                  onClick={triggerPwaInstall}
                  className="flex h-[38px] w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] text-[13px] font-bold transition-opacity hover:opacity-92 active:scale-[0.98]"
                  style={{
                    background: 'var(--bg-inverse)',
                    color: 'var(--ink-inverse)',
                  }}
                >
                  <Download className="h-4 w-4" />
                  <span>添加到桌面 / 安装为应用</span>
                </button>
              ) : null}

              {/* Copy URL + Mark Bookmarked Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex h-[36px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border px-3 text-[12.5px] font-semibold transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
                  style={
                    copiedLink
                      ? {
                          borderColor: 'var(--tone-ok)',
                          background: 'var(--tone-ok-bg)',
                          color: 'var(--tone-ok)',
                        }
                      : {
                          borderColor: 'var(--border-default)',
                          background: 'var(--bg-paper)',
                          color: 'var(--ink-primary)',
                        }
                  }
                >
                  {copiedLink ? (
                    <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedLink ? '已复制站点链接' : '复制站点链接'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    markBookmarked();
                    closeBookmark();
                    showToast('已标记收藏，换节点复测将自动对比分数');
                  }}
                  className="inline-flex h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border px-3 text-[12.5px] font-semibold transition-colors hover:border-[var(--border-strong)]"
                  style={{
                    borderColor: 'var(--border-default)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{isBookmarked ? '已收藏' : '我已收藏'}</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
