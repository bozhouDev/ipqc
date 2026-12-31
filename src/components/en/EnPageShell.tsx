'use client';

import {
  Activity,
  BarChart3,
  ChevronDown,
  Fingerprint,
  Globe2,
  House,
  ListChecks,
  Moon,
  Network,
  ScanSearch,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import styles from '@/components/layout/navigation.module.css';
import { UiProvider, useUi } from '@/components/layout/ToastProvider';
import { ContactEmail } from '@/components/ui/ContactEmail';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';

const EN_PRIMARY = [
  ['/en', 'IP Purity'],
  ['/en/claude', 'Claude'],
  ['/en/residential-ip-check', 'Residential IP'],
  ['/en/browser-fingerprint-test', 'What Sites See'],
] as const;

const EN_TOOL_GROUPS = [
  [
    'Address & Risk',
    [
      ['/en/residential-ip-check', 'Residential IP'],
      ['/en/ip-fraud-score', 'IP Fraud Score'],
      ['/en/ip-blacklist-check', 'IP Blacklist'],
      ['/en/tiktok-ip-check', 'TikTok IP Check'],
    ],
  ],
  [
    'Privacy & Leaks',
    [
      ['/en/browser-fingerprint-test', 'What Websites See'],
      ['/en/ip-leak-test', 'IP Leak Test'],
      ['/en/ipv6-test', 'IPv6 Test'],
    ],
  ],
  [
    'AI & Reference',
    [
      ['/en/claude', 'Claude Check'],
      ['/en/benchmarks', 'Benchmarks'],
    ],
  ],
] as const;

const EN_MENU_ICONS = {
  '/en/residential-ip-check': House,
  '/en/ip-fraud-score': ShieldAlert,
  '/en/ip-blacklist-check': ListChecks,
  '/en/tiktok-ip-check': Globe2,
  '/en/browser-fingerprint-test': ScanSearch,
  '/en/ip-leak-test': Fingerprint,
  '/en/ipv6-test': Network,
  '/en/claude': Activity,
  '/en/benchmarks': BarChart3,
} as const;

const EN_TOOL_ROUTES = new Set([
  '/en/residential-ip-check',
  '/en/ip-fraud-score',
  '/en/ip-blacklist-check',
  '/en/tiktok-ip-check',
  '/en/browser-fingerprint-test',
  '/en/ip-leak-test',
  '/en/ipv6-test',
  '/en/benchmarks',
]);

const EN_FOOTER_LINKS = [
  { href: '/en/browser-fingerprint-test', label: 'Browser fingerprint' },
  { href: '/en/ip-fraud-score', label: 'IP fraud score' },
  { href: '/en/residential-ip-check', label: 'Residential IP check' },
  { href: '/en/ip-blacklist-check', label: 'IP blacklist check' },
  { href: '/en/tiktok-ip-check', label: 'TikTok IP check' },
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
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const isDark =
      document.documentElement.dataset.theme === 'dark' ||
      document.documentElement.classList.contains('dark');
    setTheme(isDark ? 'dark' : 'light');
  }, []);

  useEffect(() => {
    document.documentElement.lang = 'en';
  }, [pathname]);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const onNavigate = (href: string, source: 'header' | 'tools_menu') => {
    setMenuOpen(false);
    if (href === '/en' || href === pathname) return;
    const from = resolveAnalyticsPage(pathname);
    if (href === '/en/claude') {
      trackEvent('ai_nav_click', { from, to: 'en/claude', source });
    } else {
      trackEvent('tool_action', { tool: href.slice(1), action: source, from });
    }
  };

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
  const inTools = EN_TOOL_ROUTES.has(pathname);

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
      <div className="ipqc-container relative flex h-[50px] items-center gap-1.5 max-[380px]:px-3 sm:gap-2.5 md:h-[56px] md:gap-4">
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
          <span className="font-mono-qc max-[410px]:hidden text-[14.5px] font-bold tracking-[-0.03em] sm:text-[17px]">
            ipqc<span className="max-[430px]:hidden" style={{ color: 'var(--ink-muted)' }}>.cc</span>
          </span>
        </Link>

        <nav className={styles.primary} aria-label="Primary navigation">
          {EN_PRIMARY.map(([href, label]) => {
            const active = href === '/en' ? pathname === '/en' : pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(href, 'header')}
              >
                {href === '/en' ? (
                  <>
                    <span className={styles.wide}>IP </span>Purity
                  </>
                ) : (
                  label
                )}
              </Link>
            );
          })}

          <div
            ref={menuRef}
            onBlur={(e) => {
              if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
                setMenuOpen(false);
              }
            }}
          >
            <button
              ref={triggerRef}
              type="button"
              aria-expanded={menuOpen}
              aria-controls="ipqc-en-tool-menu"
              className={styles.trigger}
              data-tool={inTools}
              onClick={() => {
                if (!menuOpen) {
                  trackEvent('tool_menu_open', { from: resolveAnalyticsPage(pathname) });
                }
                setMenuOpen(!menuOpen);
              }}
            >
              <span>
                <span className={styles.wide}>All </span>Tools
              </span>
              <ChevronDown size={14} aria-hidden />
            </button>
            <div id="ipqc-en-tool-menu" className={styles.menu} hidden={!menuOpen}>
              {EN_TOOL_GROUPS.map(([heading, items]) => (
                <section key={heading}>
                  <strong>{heading}</strong>
                  {items.map(([href, label]) => {
                    const Icon = EN_MENU_ICONS[href];
                    return (
                      <Link
                        key={href}
                        href={href}
                        prefetch={false}
                        aria-current={pathname === href ? 'page' : undefined}
                        onClick={() => onNavigate(href, 'tools_menu')}
                      >
                        <Icon size={16} strokeWidth={1.8} aria-hidden />
                        {label}
                      </Link>
                    );
                  })}
                </section>
              ))}
            </div>
          </div>

          <Link
            href="/en/residential-ip-check"
            className={styles.mobileResidentialLink}
            aria-current={pathname === '/en/residential-ip-check' ? 'page' : undefined}
            onClick={() => onNavigate('/en/residential-ip-check', 'header')}
          >
            <House size={14} strokeWidth={2} aria-hidden />
            Residential
          </Link>
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1">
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
            className="inline-flex h-9 min-w-9 items-center justify-center rounded-full border px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] sm:px-3"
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
