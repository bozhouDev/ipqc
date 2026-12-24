'use client';

import { Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  useEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { UiProvider, useUi } from '@/components/layout/ToastProvider';
import { ContactEmail } from '@/components/ui/ContactEmail';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';

const EN_NAV_LINKS = [
  { href: '/en', label: 'IP Purity' },
  { href: '/en/claude', label: 'Claude Check' },
] as const;

const EN_FOOTER_LINKS = [
  { href: '/en/browser-fingerprint-test', label: 'Browser fingerprint' },
  { href: '/en/ip-fraud-score', label: 'IP fraud score' },
  { href: '/en/residential-ip-check', label: 'Residential IP check' },
  { href: '/en/ip-blacklist-check', label: 'IP blacklist check' },
  { href: '/en/ip-leak-test', label: 'IP leak test' },
  { href: '/en/ipv6-test', label: 'IPv6 test' },
  { href: '/en/benchmarks', label: 'Benchmarks' },
  { href: '/en', label: 'IP Purity' },
  { href: '/en/claude', label: 'Claude Check' },
  { href: '/card', label: 'IP Card' },
  { href: '/methodology', label: 'Methodology' },
  { href: '/corrections', label: 'Corrections' },
  { href: '/about', label: 'About' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
] as const;

function EnSiteHeader({ zhHref }: { zhHref?: string }) {
  const pathname = usePathname() || '/en';
  const { showToast } = useUi();
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    const isDark =
      document.documentElement.dataset.theme === 'dark' ||
      document.documentElement.classList.contains('dark');
    setTheme(isDark ? 'dark' : 'light');
  }, []);

  useEffect(() => {
    document.documentElement.lang = 'en';
  }, [pathname]);

  const toggleTheme = (e?: ReactMouseEvent<HTMLButtonElement>) => {
    const next = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    const apply = () => {
      flushSync(() => setTheme(next));
      root.dataset.theme = next;
      root.classList.toggle('dark', next === 'dark');
      try {
        localStorage.setItem('ipqc-theme', next);
      } catch {
        // Ignore private browsing storage restrictions
      }
    };

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { finished: Promise<void> };
    };
    if (doc.startViewTransition && !reduced && e) {
      const r = e.currentTarget.getBoundingClientRect();
      root.style.setProperty('--qc-vx', `${r.left + r.width / 2}px`);
      root.style.setProperty('--qc-vy', `${r.top + r.height / 2}px`);
      root.classList.add('qc-theme-reveal');
      const vt = doc.startViewTransition(apply);
      vt.finished.finally(() => root.classList.remove('qc-theme-reveal'));
    } else {
      apply();
      showToast(next === 'dark' ? 'Switched to dark theme' : 'Switched to light theme', 'info');
    }
  };

  const targetZhHref = zhHref ?? '/';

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
      <div className="ipqc-container flex h-[50px] items-center gap-2 max-[380px]:px-3 sm:gap-3 md:h-[56px] md:gap-5">
        <Link
          href="/en"
          aria-label="IPQC English Home"
          className="group inline-flex shrink-0 items-center gap-1.5 sm:gap-2"
          style={{ color: 'var(--ink-primary)' }}
        >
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
          <span className="font-mono-qc max-[380px]:hidden text-[14.5px] font-bold tracking-[-0.03em] sm:text-[17px]">
            IPQC
          </span>
        </Link>

        <nav aria-label="Primary navigation" className="ml-1 flex min-w-0 items-center gap-0.5 sm:gap-1">
          {EN_NAV_LINKS.map((item) => {
            const active =
              item.href === '/en' ? pathname === '/en' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className="relative whitespace-nowrap rounded-full px-1.5 py-1 text-[12px] transition-colors duration-150 hover:text-[var(--ink-primary)] sm:px-3.5 sm:py-1.5 sm:text-[14px]"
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

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Link
            href={targetZhHref}
            hrefLang="zh-CN"
            lang="zh-CN"
            aria-label="Switch to Chinese version"
            title="Switch to Chinese version"
            onClick={() =>
              trackEvent('lang_switch', {
                from_page: resolveAnalyticsPage(pathname),
                to_lang: 'zh',
              })
            }
            className="inline-flex h-9 min-w-9 items-center justify-center rounded-full border px-3 text-[12px] font-medium whitespace-nowrap transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-paper)',
              color: 'var(--ink-secondary)',
            }}
          >
            中文
          </Link>

          <button
            type="button"
            onClick={(e) => toggleTheme(e)}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title="Toggle light / dark theme"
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
  );
}

function EnSiteFooter() {
  return (
    <footer
      className="mt-14 border-t py-6 text-[12px] transition-colors duration-240"
      style={{
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-muted)',
      }}
    >
      <div className="ipqc-container flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <strong
              className="font-mono-qc text-[13px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              ipqc.cc
            </strong>
            <span>
              Objective, transparent IP purity &amp; network risk audit with a public rulebook
            </span>
          </div>

          <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {EN_FOOTER_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-4"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {link.label}
              </Link>
            ))}
            <a
              href="https://github.com/bozhouDev/ipqc"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-4"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <span>Source on GitHub</span>
              <span aria-hidden="true">↗</span>
            </a>
          </nav>
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-[11.5px]"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <span>Contact:</span>
              <ContactEmail locale="en" showIcon />
            </span>
            <span aria-hidden="true">·</span>
            <span>Full dataset citations &amp; open-source licenses are listed on the Methodology page.</span>
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a
              href="https://db-ip.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              IP Geolocation by DB-IP
            </a>{' '}
            <span>(CC BY 4.0)</span>
            <span aria-hidden="true">·</span>
            <a
              href="https://www.routeviews.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              BGP data by University of Oregon RouteViews
            </a>{' '}
            <span>(CC BY 4.0)</span>
            <span aria-hidden="true">·</span>
            <a
              href="https://ris.ripe.net/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              RIPE NCC RIS
            </a>
          </span>
        </div>
      </div>
    </footer>
  );
}

export function EnPageShell({
  children,
  zhHref,
}: {
  children: ReactNode;
  zhHref?: string;
}): ReactElement {
  return (
    <UiProvider>
      <div className="flex min-h-screen flex-col">
        <EnSiteHeader zhHref={zhHref} />
        <main className="ipqc-container w-full flex-1">{children}</main>
        <EnSiteFooter />
      </div>
    </UiProvider>
  );
}
