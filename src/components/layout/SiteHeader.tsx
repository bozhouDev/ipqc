'use client';

import {
  Activity, ArrowRightLeft, ArrowUpRight, Boxes, ChevronDown, Database, FileCheck2,
  Fingerprint, Globe2, History, House, ListChecks, Moon, Network, Radio, ScanSearch, Star,
  Sun, Terminal, Waypoints, Zap,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useUi } from '@/components/layout/ToastProvider';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import {
  getActiveExperimentSpec,
  getPinnedDocumentAssignment,
  isRuntimeConfigFailed,
  readAssignment,
  subscribeActiveRuntimeConfig,
} from '@/lib/analytics/entry-trial';
import { preloadRuntimeExperiments } from '@/lib/analytics/runtime-experiments';
import { useExperiment } from '@/lib/analytics/use-entry-trial';
import { loadHistory } from '@/lib/probes/history';
import styles from './navigation.module.css';

const PRIMARY = [
  ['/', 'IP 纯净度'],
  ['/claude', 'Claude'],
  ['/residential-ip-check', '住宅 IP'],
  ['/browser-fingerprint-test', '网站眼中的你'],
] as const;
const PLATFORMS = [
  ['/claude', 'Claude'], ['/chatgpt', 'ChatGPT'], ['/gemini', 'Gemini'], ['/cli', '终端对比'],
] as const;
const TOOL_GROUPS = [
  ['AI 与终端', PLATFORMS],
  ['地址核验', [
    ['/residential-ip-check', '住宅 IP'], ['/native-ip-check', '原生 IP'],
    ['/ip-blacklist-check', '黑名单'], ['/vps-ip-check', 'VPS 验收'],
  ]],
  ['网络排查', [
    ['/network-boost', '网络提速'], ['/browser-fingerprint-test', '网站眼中的你'], ['/ip-outbound-test', '多站出口'], ['/ipv6-test', 'IPv6 检测'],
    ['/webrtc-leak-test', 'WebRTC'], ['/dns-leak-test', 'DNS 检测'], ['/compare', '对比变化'],
  ]],
] as const;

const menuIcons = {
  '/claude': Activity, '/chatgpt': Boxes, '/gemini': Radio, '/cli': Terminal,
  '/residential-ip-check': House, '/native-ip-check': Globe2, '/ip-blacklist-check': ListChecks,
  '/vps-ip-check': FileCheck2, '/network-boost': Zap, '/browser-fingerprint-test': ScanSearch,
  '/ip-outbound-test': Waypoints,
  '/ipv6-test': Network, '/webrtc-leak-test': Fingerprint, '/dns-leak-test': Database,
  '/compare': ArrowRightLeft,
};

const TOOL_NAV_ROUTES = new Set([
  '/tools',
  '/browser-fingerprint-test',
  '/residential-ip-check',
  '/native-ip-check',
  '/ip-blacklist-check',
  '/vps-ip-check',
  '/ip-outbound-test',
  '/webrtc-leak-test',
  '/dns-leak-test',
  '/ipv6-test',
  '/compare',
  '/benchmarks',
]);

function isToolNavActive(pathname: string): boolean {
  return TOOL_NAV_ROUTES.has(pathname) || pathname.startsWith('/tools/');
}

export function SiteHeader() {
  const pathname = usePathname() || '/';
  const { openHistory, openBookmark, isBookmarked, historyVersion, showToast } = useUi();
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [historyCount, setHistoryCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [clientReady, setClientReady] = useState(false);
  const [, setConfigTick] = useState(0);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setClientReady(true);
    void preloadRuntimeExperiments();
    return subscribeActiveRuntimeConfig(() => setConfigTick((n) => n + 1));
  }, []);

  const hasIpQuery =
    clientReady &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has('ip');
  const homeMobileEligible = clientReady && pathname === '/' && !hasIpQuery;
  const homeMobileTrial = useExperiment('home_mobile', homeMobileEligible);

  const showMobileResidentialSlot = (() => {
    if (clientReady && !isRuntimeConfigFailed()) {
      const liveSpec = getActiveExperimentSpec('home_mobile');
      // P1 收口全量放量模式（mode=off 且 control.mobileTopSlot=residential）：所有手机端访客稳定展示「住宅 IP」，无需改代码
      if (liveSpec.mode === 'off' && liveSpec.control.mobileTopSlot === 'residential') {
        return true;
      }
    }
    if (homeMobileTrial.ready && homeMobileTrial.enrolled) {
      return homeMobileTrial.params.mobileTopSlot === 'residential';
    }
    if (
      clientReady &&
      !homeMobileEligible &&
      !isRuntimeConfigFailed() &&
      typeof window !== 'undefined'
    ) {
      try {
        const spec = getActiveExperimentSpec('home_mobile');
        if (spec.mode === 'ab' && spec.variant.mobileTopSlot === 'residential') {
          const existing =
            getPinnedDocumentAssignment() ?? readAssignment(window.localStorage, Date.now());
          if (
            existing &&
            existing.test === 'home_mobile' &&
            existing.mode === 'ab' &&
            existing.runId === spec.runId &&
            existing.arm === 'variant'
          ) {
            return true;
          }
        }
      } catch {
        // 忽略受限存储异常
      }
    }
    return false;
  })();

  useEffect(() => {
    const isDark =
      document.documentElement.dataset.theme === 'dark' ||
      document.documentElement.classList.contains('dark');
    setTheme(isDark ? 'dark' : 'light');
  }, []);

  useEffect(() => {
    setHistoryCount(loadHistory().length);
  }, [historyVersion]);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.documentElement.lang = 'zh-CN';
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  /**
   * 切换深浅主题：支持 View Transitions 的浏览器从按钮位置圆形揭幕，
   * 不支持或用户要求减少动态效果时直接切换
   */
  const toggleTheme = (e?: ReactMouseEvent<HTMLButtonElement>) => {
    const next = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    // 真正写主题：React 图标状态 + html 上的 data-theme / .dark + 本地记忆
    const apply = () => {
      flushSync(() => setTheme(next));
      root.dataset.theme = next;
      root.classList.toggle('dark', next === 'dark');
      try {
        localStorage.setItem('ipqc-theme', next);
      } catch {
        // 忽略无痕模式存储异常
      }
    };

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { finished: Promise<void> };
    };
    if (doc.startViewTransition && !reduced && e) {
      // 揭幕圆心 = 按钮中心；只在这次切换期间挂类，避免影响别的页面过渡
      const r = e.currentTarget.getBoundingClientRect();
      root.style.setProperty('--qc-vx', `${r.left + r.width / 2}px`);
      root.style.setProperty('--qc-vy', `${r.top + r.height / 2}px`);
      root.classList.add('qc-theme-reveal');
      const vt = doc.startViewTransition(apply);
      vt.finished.finally(() => root.classList.remove('qc-theme-reveal'));
    } else {
      apply();
      showToast(next === 'dark' ? '已切换深色主题' : '已切换浅色主题', 'info');
    }
  };

  const inPlatform = PLATFORMS.some(([url]) => pathname === url);
  const inTools = isToolNavActive(pathname);
  const onNavigate = (href: string, source: 'header' | 'tools_menu' | 'platform_tabs') => {
    setMenuOpen(false);
    if (href === '/') return;
    const from = resolveAnalyticsPage(pathname);
    if (PLATFORMS.some(([url]) => href === url)) {
      trackEvent('ai_nav_click', { from, to: href.slice(1), source });
    } else {
      trackEvent('tool_action', { tool: href.slice(1), action: source, from });
    }
  };

  return (
    <>
    <header
      className="sticky top-0 z-40 border-b transition-[background-color,border-color] duration-240"
      style={{
        background: 'var(--bg-header)',
        borderColor: 'var(--border-hairline)',
        backdropFilter: 'saturate(180%) blur(14px)',
        WebkitBackdropFilter: 'saturate(180%) blur(14px)',
      }}
    >
      <div className="ipqc-container flex h-[50px] items-center gap-1 max-[380px]:px-2.5 sm:gap-2 md:h-[56px] md:gap-2 lg:gap-5">
        {/* Brand */}
        <Link
          href="/"
          aria-label="ipqc.cc 首页"
          className="group inline-flex shrink-0 items-center gap-1 sm:gap-2"
          style={{ color: 'var(--ink-primary)' }}
        >
          {/* 品牌图标「查验镜」：与 public/icon.svg 同一图形，颜色走主题变量，深色主题下自动反白 */}
          <svg
            aria-hidden="true"
            viewBox="0 0 64 64"
            className="h-[18px] w-[18px] shrink-0 transition-transform duration-300 group-hover:rotate-[-8deg] sm:h-[22px] sm:w-[22px]"
          >
            <rect width="64" height="64" rx="14" style={{ fill: 'var(--bg-inverse)' }} />
            <circle
              cx="28"
              cy="28"
              r="14"
              fill="none"
              strokeWidth="6.5"
              style={{ stroke: 'var(--ink-inverse)' }}
            />
            <line
              x1="18.5"
              y1="18.5"
              x2="49"
              y2="49"
              strokeWidth="7"
              strokeLinecap="round"
              style={{ stroke: 'var(--vivid-tier1)' }}
            />
          </svg>
          <span className="font-mono-qc max-[410px]:hidden text-[14.5px] font-bold tracking-[-0.03em] sm:text-[17px]">
            ipqc<span className="max-[430px]:hidden" style={{ color: 'var(--ink-muted)' }}>.cc</span>
          </span>
        </Link>

        <nav className={styles.primary} aria-label="主导航">
          {PRIMARY.map(([href, label]) => (
            <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}
              onClick={() => onNavigate(href, 'header')}>
              {href === '/' ? <><span className={styles.wide}>IP </span>纯净度</> : label}
            </Link>
          ))}
          <div ref={menuRef} onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenuOpen(false);
          }}>
            <button ref={trigger} type="button" aria-expanded={menuOpen} aria-controls="ipqc-tool-menu"
              className={styles.trigger} data-tool={inTools} onClick={() => {
                if (!menuOpen) trackEvent('tool_menu_open', { from: resolveAnalyticsPage(pathname) });
                setMenuOpen(!menuOpen);
              }}>
              <span><span className={styles.wide}>全部</span>工具</span>
              <ChevronDown size={14} aria-hidden />
            </button>
            <div id="ipqc-tool-menu" className={styles.menu} hidden={!menuOpen}>
              {TOOL_GROUPS.map(([heading, items]) => (
                <section key={heading}>
                  <strong>{heading}</strong>
                  {items.map(([href, label]) => {
                    const Icon = menuIcons[href];
                    return (
                      <Link key={href} href={href} prefetch={false}
                        aria-current={pathname === href ? 'page' : undefined}
                        onClick={() => onNavigate(href, 'tools_menu')}>
                        <Icon size={16} strokeWidth={1.8} aria-hidden />{label}
                      </Link>
                    );
                  })}
                </section>
              ))}
              <Link href="/tools" className={styles.directory} aria-current={inTools ? 'page' : undefined}
                onClick={() => onNavigate('/tools', 'tools_menu')}>
                进入全部工具目录<ArrowUpRight size={16} aria-hidden />
              </Link>
            </div>
          </div>
          <Link
            href="/network-boost"
            className={`${styles.boostLink}${showMobileResidentialSlot ? ` ${styles.hideOnMobile}` : ''}`}
            aria-current={pathname === '/network-boost' ? 'page' : undefined}
            onClick={() => onNavigate('/network-boost', 'header')}
          >
            <Zap size={14} strokeWidth={2} aria-hidden />
            网络提速
          </Link>
          {showMobileResidentialSlot && (
            <Link
              href="/residential-ip-check"
              className={styles.mobileResidentialLink}
              aria-current={pathname === '/residential-ip-check' ? 'page' : undefined}
              onClick={() => onNavigate('/residential-ip-check', 'header')}
            >
              <House size={14} strokeWidth={2} aria-hidden />
              住宅 IP
            </Link>
          )}
        </nav>

        {/* Right Utility Controls */}
        <div className="ml-auto flex shrink-0 items-center gap-0 sm:gap-1.5">
          <button
            type="button"
            onClick={openBookmark}
            title="收藏本站或添加到桌面（切换网络出口后随时复测）"
            aria-label="收藏本站"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] md:w-auto md:gap-1.5 md:px-2.5"
            style={
              isBookmarked
                ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                : { color: 'var(--ink-secondary)' }
            }
          >
            <Star className={`h-3.5 w-3.5 shrink-0 ${isBookmarked ? 'fill-current' : ''}`} />
            <span className="hidden lg:inline">{isBookmarked ? '已收藏' : '收藏'}</span>
          </button>

          <button
            type="button"
            onClick={openHistory}
            title={historyCount >= 2 ? '和上次检测对比' : '本地检测历史'}
            aria-label="本地检测历史"
            className="inline-flex h-9 min-w-9 cursor-pointer items-center justify-center gap-1 rounded-full px-2 text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] sm:gap-1.5 sm:px-2.5"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <History className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden lg:inline">{historyCount >= 2 ? '和上次比' : '历史'}</span>
            {historyCount > 0 ? (
              <span
                className="font-mono-qc max-[435px]:hidden min-w-[16px] rounded-full px-1 text-center text-[10px] leading-[16px] font-semibold sm:min-w-[18px] sm:px-1.5 sm:text-[10.5px] sm:leading-[18px]"
                style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
              >
                {historyCount}
              </span>
            ) : null}
          </button>

          <Link
            href={
              pathname === '/browser-fingerprint-test' ? '/en/browser-fingerprint-test'
                : pathname === '/residential-ip-check' ? '/en/residential-ip-check'
                : pathname === '/ip-blacklist-check' ? '/en/ip-blacklist-check'
                : pathname === '/ipv6-test' ? '/en/ipv6-test'
                : pathname === '/benchmarks' ? '/en/benchmarks'
                : pathname === '/webrtc-leak-test' || pathname === '/dns-leak-test'
                  ? '/en/ip-leak-test'
                  : pathname.startsWith('/claude') ? '/en/claude' : '/en'
            }
            hrefLang="en"
            lang="en"
            aria-label="English version"
            title="English version"
            onClick={() =>
              trackEvent('lang_switch', {
                from_page: resolveAnalyticsPage(pathname),
                to_lang: 'en',
              })
            }
            className="font-mono-qc inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-full px-2 text-[11px] font-semibold tracking-tight transition-colors duration-150 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] sm:text-[11.5px]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            EN
          </Link>

          <button
            type="button"
            onClick={(e) => toggleTheme(e)}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            title="切换浅色 / 深色"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.94]"
            style={{ color: 'var(--ink-primary)' }}
          >
            <span
              className="inline-flex transition-transform duration-500"
              style={{ transform: theme === 'dark' ? 'rotate(180deg)' : 'rotate(0deg)' }}
            >
              {theme === 'dark' ? (
                <Sun className="h-[15px] w-[15px]" />
              ) : (
                <Moon className="h-[15px] w-[15px]" />
              )}
            </span>
          </button>
        </div>
      </div>
    </header>
    {inPlatform && (
      <div className="ipqc-container w-full">
        <nav className={styles.tabs} aria-label="AI 与终端切换">
          {PLATFORMS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}
              onClick={() => onNavigate(href, 'platform_tabs')}>
              {href === '/cli' && <Terminal size={15} aria-hidden />}{label}
            </Link>
          ))}
        </nav>
      </div>
    )}
    </>
  );
}
