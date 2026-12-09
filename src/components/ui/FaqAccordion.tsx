'use client';

import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

export interface FaqEntry {
  q: string;
  a: string;
}

interface FaqAccordionProps {
  items: FaqEntry[];
  defaultOpenFirst?: boolean;
}

export function FaqAccordion({ items, defaultOpenFirst = false }: FaqAccordionProps) {
  const [openSet, setOpenSet] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    if (defaultOpenFirst) initial[0] = true;
    return initial;
  });

  const toggle = (idx: number) => {
    setOpenSet((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
      {items.map((item, idx) => {
        const isOpen = Boolean(openSet[idx]);
        return (
          <div
            key={idx}
            className="overflow-hidden rounded-[10px] border"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
            }}
          >
            <h3 className="m-0 font-inherit">
              <button
                type="button"
                onClick={() => toggle(idx)}
                aria-expanded={isOpen}
                className="flex w-full cursor-pointer items-center justify-between gap-2.5 px-4 py-3.5 text-left text-[13.5px] font-semibold transition-colors hover:bg-[var(--bg-elevated)]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span>{item.q}</span>
                <ChevronDown
                  className="h-4 w-4 shrink-0 transition-transform duration-220"
                  style={{
                    color: 'var(--ink-muted)',
                    transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  }}
                />
              </button>
            </h3>
            <div className="accordion-grid" data-open={isOpen ? 'true' : 'false'}>
              <div className="accordion-inner">
                <p
                  className="m-0 px-4 pb-3.5 text-[12.5px] leading-[1.68]"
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
