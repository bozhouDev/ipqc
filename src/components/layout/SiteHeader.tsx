'use client';

import { ChevronDown, History, Moon, Star, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useUi } from '@/components/layout/ToastProvider';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';
import { loadHistory } from '@/lib/probes/history';

const DESKTOP_NAV = [
  { href: '/', label: '纯净度' },
  { href: '/claude', label: 'Claude' },
  { href: '/chatgpt', label: 'ChatGPT' },
  { href: '/gemini', label: 'Gemini' },
  { href: '/cli', label: '终端对比' },
];

const AI_DROPDOWN_ITEMS = [
  { href: '/claude', label: 'Claude 专检', sub: '网站出口 · 接口响应 · 终端核对' },
  { href: '/chatgpt', label: 'ChatGPT 专检', sub: '网站出口 · OpenAI 地区检查' },
  { href: '/gemini', label: 'Gemini 专检', sub: 'App / API 双轨地区名单' },
];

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

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    document.documentElement.classList.toggle('dark', next === 'dark');
    try {
      localStorage.setItem('ipqc-theme', next);
    } catch {
      // 忽略无痕模式存储异常
    }
    showToast(next === 'dark' ? '已切换深色主题' : '已切换浅色主题', 'info');
  };

  const isAiRoute =
    pathname.startsWith('/claude') ||
    pathname.startsWith('/chatgpt') ||
    pathname.startsWith('/gemini');

  const mobileAiLabel = pathname.startsWith('/claude')
    ? 'Claude'
    : pathname.startsWith('/chatgpt')
      ? 'ChatGPT'
      : pathname.startsWith('/gemini')
        ? 'Gemini'
        : 'AI 专检';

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
      <div className="ipqc-container flex h-[50px] items-center gap-2 md:h-[56px] md:gap-5">
        {/* Brand */}
        <Link
          href="/"
          aria-label="ipqc.cc 首页"
          className="group inline-flex shrink-0 items-center gap-1.5 sm:gap-2"
          style={{ color: 'var(--ink-primary)' }}
        >
          {/* 品牌图标「查验镜」：与 public/icon.svg 同一图形，颜色走主题变量，深色主题下自动反白 */}
          <svg
            aria-hidden="true"
            viewBox="0 0 64 64"
            className="h-[20px] w-[20px] shrink-0 transition-transform duration-300 group-hover:rotate-[-8deg] sm:h-[22px] sm:w-[22px]"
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
          <span className="font-mono-qc text-[16px] font-bold tracking-[-0.03em] sm:text-[17px]">
            ipqc<span className="max-[420px]:hidden" style={{ color: 'var(--ink-muted)' }}>.cc</span>
          </span>
        </Link>

        {/* Desktop Nav (5 core items; 方法可从分数旁与页脚直达) */}
        <nav aria-label="主导航" className="ml-1 hidden items-center gap-0.5 md:flex">
          {DESKTOP_NAV.map((item) => {
            const active =
              item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  if (item.href !== '/') {
                    trackEvent('ai_nav_click', {
                      from: resolveAnalyticsPage(pathname),
                      to: item.href.slice(1),
                      source: 'header',
                    });
                  }
                }}
                className="relative whitespace-nowrap rounded-full px-3.5 py-1.5 text-[14px] transition-colors duration-150 hover:text-[var(--ink-primary)]"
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

        {/* Compact Single-Row Mobile Nav: 纯净度 / AI 专检(下拉) / 终端 */}
        <nav aria-label="移动端主导航" className="flex min-w-0 items-center gap-0.5 md:hidden">
          <Link
            href="/"
            aria-current={pathname === '/' ? 'page' : undefined}
            className="whitespace-nowrap rounded-full px-1.5 py-1 text-[12px] transition-colors"
            style={{
              background: pathname === '/' ? 'var(--bg-subtle)' : 'transparent',
              color: pathname === '/' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              fontWeight: pathname === '/' ? 600 : 500,
            }}
          >
            纯净度
          </Link>

          <div ref={aiMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setAiMenuOpen((o) => !o)}
              aria-expanded={aiMenuOpen}
              aria-haspopup="menu"
              className="inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-1 text-[12px] transition-colors"
              style={{
                background: isAiRoute || aiMenuOpen ? 'var(--bg-subtle)' : 'transparent',
                color: isAiRoute || aiMenuOpen ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                fontWeight: isAiRoute ? 600 : 500,
              }}
            >
              <span>{mobileAiLabel}</span>
              <ChevronDown
                className="h-3 w-3 transition-transform duration-150"
                style={{ transform: aiMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
              />
            </button>

            {aiMenuOpen ? (
              <div
                role="menu"
                className="absolute top-full left-0 z-50 mt-1.5 w-[216px] overflow-hidden rounded-xl border p-1"
                style={{
                  background: 'var(--bg-paper)',
                  borderColor: 'var(--border-default)',
                  boxShadow: 'var(--shadow-float)',
                }}
              >
                {AI_DROPDOWN_ITEMS.map((sub) => {
                  const active = pathname.startsWith(sub.href);
                  return (
                    <Link
                      key={sub.href}
                      href={sub.href}
                      role="menuitem"
                      onClick={() => {
                        setAiMenuOpen(false);
                        trackEvent('ai_nav_click', {
                          from: resolveAnalyticsPage(pathname),
                          to: sub.href.slice(1),
                          source: 'header',
                        });
                      }}
                      className="block rounded-lg px-2.5 py-2 transition-colors hover:bg-[var(--bg-subtle)]"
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
            className="whitespace-nowrap rounded-full px-1.5 py-1 text-[12px] transition-colors"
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
        <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1.5">
          <button
            type="button"
            onClick={openBookmark}
            title="收藏本站或添加到桌面（换节点随时复测）"
            aria-label="收藏本站"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] md:w-auto md:gap-1.5 md:px-2.5"
            style={
              isBookmarked
                ? { background: 'var(--tone-warn-bg)', color: 'var(--tone-warn)' }
                : { color: 'var(--ink-secondary)' }
            }
          >
            <Star className={`h-3.5 w-3.5 shrink-0 ${isBookmarked ? 'fill-current' : ''}`} />
            <span className="hidden md:inline">{isBookmarked ? '已收藏' : '收藏'}</span>
          </button>

          <button
            type="button"
            onClick={openHistory}
            title={historyCount >= 2 ? '和上次检测对比' : '本地检测历史'}
            aria-label="本地检测历史"
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2 text-[12.5px] font-medium transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.97] sm:gap-1.5 sm:px-2.5"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <History className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">{historyCount >= 2 ? '和上次比' : '历史'}</span>
            {historyCount > 0 ? (
              <span
                className="font-mono-qc min-w-[16px] rounded-full px-1 text-center text-[10px] leading-[16px] font-semibold sm:min-w-[18px] sm:px-1.5 sm:text-[10.5px] sm:leading-[18px]"
                style={{ background: 'var(--bg-inverse)', color: 'var(--ink-inverse)' }}
              >
                {historyCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            title="切换浅色 / 深色"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-all duration-150 hover:bg-[var(--bg-subtle)] active:scale-[0.94]"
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
