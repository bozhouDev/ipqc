'use client';

import { ChevronDown, History, Moon, Star, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useUi } from '@/components/layout/ToastProvider';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import { loadHistory } from '@/lib/probes/history';

const DESKTOP_NAV = [
  { href: '/', label: '纯净度' },
  { href: '/claude', label: 'Claude' },
  { href: '/chatgpt', label: 'ChatGPT' },
  { href: '/gemini', label: 'Gemini' },
  { href: '/cli', label: '终端对比' },
  { href: '/tools', label: '全部工具' },
];

const MOBILE_MORE_ITEMS = [
  { href: '/cli', label: '终端对比', sub: '浏览器与终端出口是否一致' },
  { href: '/tools', label: '全部工具', sub: '家宽验收 · 出口 · DNS · IPv6' },
  { href: '/compare', label: '网络变化对比', sub: '固定正常状态，换网后复测' },
  { href: '/chatgpt', label: 'ChatGPT 专检', sub: '网站出口 · OpenAI 地区检查' },
  { href: '/gemini', label: 'Gemini 专检', sub: 'App / API 双轨地区名单' },
];

const TOOL_NAV_ROUTES = new Set([
  '/tools',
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
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const aiMenuRef = useRef<HTMLDivElement | null>(null);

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
    setAiMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.documentElement.lang = 'zh-CN';
  }, [pathname]);

  useEffect(() => {
    if (!aiMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (aiMenuRef.current && !aiMenuRef.current.contains(e.target as Node)) {
        setAiMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAiMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [aiMenuOpen]);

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

  const isMoreAiRoute = MOBILE_MORE_ITEMS.some(item => pathname === item.href);

  const mobileMoreLabel = pathname.startsWith('/chatgpt')
    ? 'ChatGPT'
    : pathname.startsWith('/gemini')
      ? 'Gemini'
      : '更多';

  return (
    <header
      className="sticky top-0 z-40 border-b transition-[background-color,border-color] duration-240"
      style={{
        background: 'var(--bg-header)',
        borderColor: 'var(--border-hairline)',
        backdropFilter: 'saturate(180%) blur(14px)',
        WebkitBackdropFilter: 'saturate(180%) blur(14px)',
      }}
    >
      <div className="ipqc-container flex h-[50px] items-center gap-1 max-[380px]:px-3 sm:gap-2 md:h-[56px] md:gap-2 lg:gap-5">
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
          <span className="font-mono-qc max-[370px]:hidden text-[14.5px] font-bold tracking-[-0.03em] sm:text-[17px]">
            ipqc<span className="max-[420px]:hidden" style={{ color: 'var(--ink-muted)' }}>.cc</span>
          </span>
        </Link>

        {/* Desktop Nav (5 core items; 方法可从分数旁与页脚直达) */}
        <nav aria-label="主导航" className="ml-1 hidden items-center gap-0.5 md:flex">
          {DESKTOP_NAV.map((item) => {
            const active =
              item.href === '/'
                ? pathname === '/'
                : item.href === '/tools'
                  ? isToolNavActive(pathname)
                  : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (item.href === '/tools') {
                    trackEvent('tool_action', { tool: 'tools', action: 'header' });
                  } else if (item.href !== '/') {
                    trackEvent('ai_nav_click', {
                      from: resolveAnalyticsPage(pathname),
                      to: item.href.slice(1),
                      source: 'header',
                    });
                  }
                }}
                className="relative whitespace-nowrap rounded-full px-2 py-1.5 text-[13px] lg:px-3.5 lg:text-[14px] transition-colors duration-150 hover:text-[var(--ink-primary)]"
                style={{
                  background: active ? 'var(--bg-subtle)' : 'transparent',
                  color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  fontWeight: active ? 600 : 500,
                }}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Compact Single-Row Mobile Nav: 纯净度 / Claude / 更多(ChatGPT·Gemini) / 终端 */}
        <nav aria-label="移动端主导航" className="flex min-w-0 items-center gap-0 min-[390px]:gap-0.5 md:hidden">
          <Link
            href="/"
            aria-current={pathname === '/' ? 'page' : undefined}
            className="whitespace-nowrap rounded-full px-1 py-1 text-[11.5px] transition-colors min-[390px]:px-1.5 min-[390px]:text-[12px]"
            style={{
              background: pathname === '/' ? 'var(--bg-subtle)' : 'transparent',
              color: pathname === '/' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              fontWeight: pathname === '/' ? 600 : 500,
            }}
          >
            纯净度
          </Link>

          <Link
            href="/claude"
            aria-current={pathname.startsWith('/claude') ? 'page' : undefined}
            onClick={() =>
              trackEvent('ai_nav_click', {
                from: resolveAnalyticsPage(pathname),
                to: 'claude',
                source: 'header',
              })
            }
            className="whitespace-nowrap rounded-full px-1 py-1 text-[11.5px] transition-colors min-[390px]:px-1.5 min-[390px]:text-[12px]"
            style={{
              background: pathname.startsWith('/claude') ? 'var(--bg-subtle)' : 'transparent',
              color: pathname.startsWith('/claude') ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              fontWeight: pathname.startsWith('/claude') ? 600 : 500,
            }}
          >
            Claude
          </Link>

          <div ref={aiMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setAiMenuOpen((o) => !o)}
              aria-expanded={aiMenuOpen}
              aria-haspopup="menu"
              className="inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded-full px-1 py-1 text-[11.5px] transition-colors min-[390px]:px-1.5 min-[390px]:text-[12px]"
              style={{
                background: isMoreAiRoute || aiMenuOpen ? 'var(--bg-subtle)' : 'transparent',
                color: isMoreAiRoute || aiMenuOpen ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                fontWeight: isMoreAiRoute ? 600 : 500,
              }}
            >
              <span className="hidden min-[480px]:inline">{mobileMoreLabel}</span>
              <span className="min-[480px]:hidden">工具</span>
              <ChevronDown
                className="h-3 w-3 shrink-0 transition-transform duration-150"
                style={{ transform: aiMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
              />
            </button>

            {aiMenuOpen ? (
              <div
                role="menu"
                className="absolute top-full left-1/2 z-50 mt-1.5 w-[204px] -translate-x-1/2 overflow-hidden rounded-xl border p-1 sm:left-0 sm:translate-x-0"
                style={{
                  background: 'var(--bg-paper)',
                  borderColor: 'var(--border-default)',
                  boxShadow: 'var(--shadow-float)',
                }}
              >
                {MOBILE_MORE_ITEMS.map((sub) => {
                  const active = pathname.startsWith(sub.href);
                  return (
                    <Link
                      key={sub.href}
                      href={sub.href}
                      role="menuitem"
                      onClick={() => {
                        setAiMenuOpen(false);
                        if (sub.href === '/tools' || sub.href === '/compare') {
                          trackEvent('tool_action', { tool: sub.href.slice(1), action: 'header' });
                          return;
                        }
                        trackEvent('ai_nav_click', {
                          from: resolveAnalyticsPage(pathname),
                          to: sub.href.slice(1),
                          source: 'header',
                        });
                      }}
                      className={`${sub.href === '/cli' ? 'min-[480px]:hidden' : ''} block rounded-lg px-2.5 py-2 transition-colors hover:bg-[var(--bg-subtle)]`}
                      style={{
                        background: active ? 'var(--bg-elevated)' : 'transparent',
                      }}
                    >
                      <div
                        className="text-[12.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {sub.label}
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {sub.sub}
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : null}
          </div>

          <Link
            href="/cli"
            aria-current={pathname.startsWith('/cli') ? 'page' : undefined}
            onClick={() =>
              trackEvent('ai_nav_click', {
                from: resolveAnalyticsPage(pathname),
                to: 'cli',
                source: 'header',
              })
            }
            className="hidden min-[480px]:inline whitespace-nowrap rounded-full px-1.5 py-1 text-[12px] transition-colors"
            style={{
              background: pathname.startsWith('/cli') ? 'var(--bg-subtle)' : 'transparent',
              color: pathname.startsWith('/cli') ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              fontWeight: pathname.startsWith('/cli') ? 600 : 500,
            }}
          >
            终端
          </Link>
        </nav>

        {/* Right Utility Controls */}
        <div className="ml-auto flex shrink-0 items-center gap-0 sm:gap-1.5">
          <button
            type="button"
            onClick={openBookmark}
            title="收藏本站或添加到桌面（切换网络出口后随时复测）"
            aria-label="收藏本站"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] sm:h-8 sm:w-8 md:w-auto md:gap-1.5 md:px-2.5"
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
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-1.5 text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] sm:h-8 sm:gap-1.5 sm:px-2.5"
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
              pathname === '/residential-ip-check' ? '/en/residential-ip-check'
                : pathname === '/benchmarks' ? '/en/benchmarks'
                : pathname === '/webrtc-leak-test' ||
                    pathname === '/dns-leak-test' ||
                    pathname === '/ipv6-test'
                  ? '/en/ip-leak-test'
                  : pathname.startsWith('/claude') ? '/en/claude' : '/en'
            }
            hrefLang="en"
            lang="en"
            aria-label="English version"
            title="English version"
            className="font-mono-qc inline-flex h-7 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tracking-tight transition-colors duration-150 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)] sm:h-8 sm:px-2 sm:text-[11.5px]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            EN
          </Link>

          <button
            type="button"
            onClick={(e) => toggleTheme(e)}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            title="切换浅色 / 深色"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.94] sm:h-8 sm:w-8"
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
  );
}
