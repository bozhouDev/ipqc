'use client';

import { ChevronDown } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';

export interface FaqEntry {
  q: string;
  a: string;
}

interface FaqAccordionProps {
  items: FaqEntry[];
  defaultOpenFirst?: boolean;
}

export function FaqAccordion({ items, defaultOpenFirst = false }: FaqAccordionProps) {
  const pathname = usePathname() || '/';
  const [openSet, setOpenSet] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    if (defaultOpenFirst) initial[0] = true;
    return initial;
  });

  const toggle = (idx: number) => {
    const nextOpen = !openSet[idx];
    setOpenSet((prev) => ({ ...prev, [idx]: nextOpen }));
    if (nextOpen) {
      trackEvent('faq_expand', {
        page: resolveAnalyticsPage(pathname),
        question_index: idx + 1,
      });
    }
  };

  return (
    <div
      data-faq-accordion="true"
      data-seo-protect="ipqc-faq-accordion"
      className="divide-y overflow-hidden rounded-2xl border"
      style={{
        background: 'var(--bg-paper)',
        borderColor: 'var(--border-default)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      {items.map((item, idx) => {
        const isOpen = Boolean(openSet[idx]);
        const indexLabel = String(idx + 1).padStart(2, '0');
        return (
          <div
            key={idx}
            style={{
              borderColor: 'var(--border-hairline)',
              background: isOpen ? 'var(--bg-elevated)' : 'var(--bg-paper)',
            }}
            className="transition-colors duration-150"
          >
            <h3 className="m-0 font-inherit">
              <button
                type="button"
                onClick={() => toggle(idx)}
                aria-expanded={isOpen}
                className="group flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-[var(--bg-elevated)] sm:px-6 sm:py-4.5"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span className="flex min-w-0 items-baseline gap-3.5">
                  <span
                    aria-hidden="true"
                    data-faq-index={indexLabel}
                    className="font-mono-qc tabular-nums-qc hidden shrink-0 rounded-md px-1.5 py-[1px] text-[12px] font-semibold before:content-[attr(data-faq-index)] sm:inline-block"
                    style={{
                      background: isOpen ? 'var(--active-tone-bg)' : 'var(--bg-subtle)',
                      color: isOpen ? 'var(--active-tone)' : 'var(--ink-muted)',
                    }}
                  />
                  <span className="text-[15px] leading-[1.55] font-semibold">
                    {item.q}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors"
                  style={{
                    background: isOpen ? 'var(--active-tone-bg)' : 'var(--bg-subtle)',
                    color: isOpen ? 'var(--active-tone)' : 'var(--ink-muted)',
                  }}
                >
                  <ChevronDown
                    className="h-4 w-4 transition-transform duration-220"
                    style={{
                      transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                    }}
                  />
                </span>
              </button>
            </h3>
            <div className="accordion-grid" data-open={isOpen ? 'true' : 'false'}>
              <div className="accordion-inner">
                <p
                  className="m-0 px-5 pb-5 text-[14px] leading-[1.82] sm:pr-14 sm:pl-[62px]"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {item.a}
                </p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
