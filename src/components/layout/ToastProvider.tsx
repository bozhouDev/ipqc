'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Check, Info } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ToastTone = 'success' | 'info' | 'warn';
export type ClientOsKind = 'mac' | 'windows' | 'ios' | 'android' | 'other';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface ToastState {
  id: number;
  message: string;
  tone: ToastTone;
}

interface PendingLookupRequest {
  ip: string;
  targetPath: string;
}

const BOOKMARK_STORAGE_KEY = 'ipqc-bookmark-dismissed';
export const MASK_IP_STORAGE_KEY = 'ipqc-mask-ip';

// In-memory bridge for cross-page masked lookup handoff (e.g. /claude HistoryDrawer -> /, HomeTasks -> /native-ip-check)
let pendingLookupMemory: PendingLookupRequest | null = null;

interface UiContextValue {
  showToast: (message: string, tone?: ToastTone) => void;
  historyOpen: boolean;
  historySource: 'header' | 'notice';
  openHistory: (source: 'header' | 'notice') => void;
  closeHistory: () => void;
  historyVersion: number;
  bumpHistory: () => void;
  bookmarkOpen: boolean;
  openBookmark: () => void;
  closeBookmark: () => void;
  isBookmarked: boolean;
  bookmarkBannerDismissed: boolean;
  dismissBookmarkBanner: () => void;
  markBookmarked: () => void;
  osKind: ClientOsKind;
  hydrated: boolean;
  canInstallPwa: boolean;
  triggerPwaInstall: () => Promise<void>;
  maskIp: boolean;
  maskIpReady: boolean;
  setMaskIp: (next: boolean) => void;
  toggleMaskIp: () => boolean;
  pendingLookupIp: string | null;
  pendingLookupTarget: string | null;
  requestInPageLookup: (ip: string, targetPath?: string) => void;
  clearPendingLookup: () => void;
}

const UiContext = createContext<UiContextValue | null>(null);

export function useUi() {
  const ctx = useContext(UiContext);
  if (!ctx) {
    throw new Error('useUi must be used within UiProvider');
  }
  return ctx;
}

export function useOptionalUi() {
  return useContext(UiContext);
}

function detectClientOs(): ClientOsKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
    navigator.platform ||
    '';
  const combined = `${platform} ${ua}`;

  if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(platform) && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  if (/Mac|Darwin/i.test(combined)) {
    return 'mac';
  }
  if (/Win/i.test(combined)) {
    return 'windows';
  }
  return 'other';
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [historySource, setHistorySource] = useState<'header' | 'notice'>('header');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);

  // Bookmark & PWA state (initialized deterministically for SSR, populated in useEffect!)
  const [hydrated, setHydrated] = useState(false);
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [bookmarkBannerDismissed, setBookmarkBannerDismissed] = useState(true);
  const [osKind, setOsKind] = useState<ClientOsKind>('windows');
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [maskIp, setMaskIpState] = useState(false);
  const [maskIpReady, setMaskIpReady] = useState(false);
  const [pendingLookup, setPendingLookup] = useState<PendingLookupRequest | null>(() =>
    typeof window !== 'undefined' ? pendingLookupMemory : null,
  );

  const maskIpRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setMaskIp = useCallback((next: boolean) => {
    maskIpRef.current = next;
    setMaskIpState(next);
    try {
      localStorage.setItem(MASK_IP_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // 忽略无痕模式存储异常
    }
  }, []);

  const toggleMaskIp = useCallback(() => {
    const next = !maskIpRef.current;
    setMaskIp(next);
    return next;
  }, [setMaskIp]);

  const requestInPageLookup = useCallback((ip: string, targetPath = '/') => {
    const next = { ip, targetPath };
    pendingLookupMemory = next;
    setPendingLookup(next);
  }, []);

  const clearPendingLookup = useCallback(() => {
    pendingLookupMemory = null;
    setPendingLookup(null);
  }, []);

  const showToast = useCallback((message: string, tone: ToastTone = 'success') => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setToast({ id: Date.now(), message, tone });
    timerRef.current = setTimeout(() => {
      setToast(null);
    }, 2400);
  }, []);

  const openHistory = useCallback((source: 'header' | 'notice') => {
    setHistorySource(source);
    setBookmarkOpen(false);
    setHistoryOpen(true);
  }, []);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  const bumpHistory = useCallback(() => setHistoryVersion((v) => v + 1), []);

  const openBookmark = useCallback(() => {
    setHistoryOpen(false);
    setBookmarkOpen(true);
  }, []);
  const closeBookmark = useCallback(() => setBookmarkOpen(false), []);

  const dismissBookmarkBanner = useCallback(() => {
    setBookmarkBannerDismissed(true);
    try {
      localStorage.setItem(BOOKMARK_STORAGE_KEY, 'dismissed');
    } catch {
      // 忽略无痕模式存储异常
    }
  }, []);

  const markBookmarked = useCallback(() => {
    setIsBookmarked(true);
    setBookmarkBannerDismissed(true);
    try {
      localStorage.setItem(BOOKMARK_STORAGE_KEY, 'bookmarked');
    } catch {
      // 忽略无痕模式存储异常
    }
  }, []);

  const triggerPwaInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        markBookmarked();
        setBookmarkOpen(false);
        showToast('已添加到桌面！换节点复测将自动对比上次分数');
      }
      setDeferredPrompt(null);
    } catch {
      showToast('浏览器未能唤起安装弹窗，可改用书签快捷收藏', 'info');
    }
  }, [deferredPrompt, markBookmarked, showToast]);

  // Post-hydration client environment detection + PWA prompt listener + Cmd/Ctrl+D hook
  useEffect(() => {
    setOsKind(detectClientOs());
    try {
      const saved = localStorage.getItem(BOOKMARK_STORAGE_KEY);
      if (saved === 'bookmarked') {
        setIsBookmarked(true);
        setBookmarkBannerDismissed(true);
      } else if (saved === 'dismissed') {
        setBookmarkBannerDismissed(true);
      } else {
        setBookmarkBannerDismissed(false);
      }
    } catch {
      setBookmarkBannerDismissed(false);
    }

    let savedMask = false;
    try {
      savedMask = localStorage.getItem(MASK_IP_STORAGE_KEY) === '1';
    } catch {
      savedMask = false;
    }
    maskIpRef.current = savedMask;
    setMaskIpState(savedMask);
    setMaskIpReady(true);

    if (pendingLookupMemory !== null) {
      setPendingLookup(pendingLookupMemory);
    }

    setHydrated(true);

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      markBookmarked();
      showToast('已安装到桌面！随时一键打开复测纯净度');
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // 严禁 preventDefault()，让浏览器原生收藏弹窗正常弹出！
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
        markBookmarked();
        setBookmarkOpen(false);
        showToast('感谢收藏！换节点复测将自动对比上次分数');
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === MASK_IP_STORAGE_KEY) {
        const next = e.newValue === '1';
        maskIpRef.current = next;
        setMaskIpState(next);
      } else if (e.key === null) {
        maskIpRef.current = false;
        setMaskIpState(false);
      }
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('storage', onStorage);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('storage', onStorage);
    };
  }, [markBookmarked, showToast]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <UiContext.Provider
      value={{
        showToast,
        historyOpen,
        historySource,
        openHistory,
        closeHistory,
        historyVersion,
        bumpHistory,
        bookmarkOpen,
        openBookmark,
        closeBookmark,
        isBookmarked,
        bookmarkBannerDismissed,
        dismissBookmarkBanner,
        markBookmarked,
        osKind,
        hydrated,
        canInstallPwa: Boolean(deferredPrompt),
        triggerPwaInstall,
        maskIp,
        maskIpReady,
        setMaskIp,
        toggleMaskIp,
        pendingLookupIp: pendingLookup?.ip ?? null,
        pendingLookupTarget: pendingLookup?.targetPath ?? null,
        requestInPageLookup,
        clearPendingLookup,
      }}
    >
      {children}

      {/* Floating Capsule Toast */}
      <div
        className="pointer-events-none fixed right-5 bottom-5 z-95 flex justify-end max-sm:right-4 max-sm:bottom-4 max-sm:left-4"
        role="status"
        aria-live="polite"
        data-replay-block=""
      >
        <AnimatePresence mode="wait">
          {toast ? (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-auto inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                background: 'var(--bg-inverse)',
                color: 'var(--ink-inverse)',
                boxShadow: 'var(--shadow-float)',
              }}
            >
              {toast.tone === 'success' ? (
                <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.6} />
              ) : toast.tone === 'warn' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
              ) : (
                <Info className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
              )}
              <span>{toast.message}</span>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </UiContext.Provider>
  );
}
