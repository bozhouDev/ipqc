'use client';

import { ChevronDown } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { resolveAnalyticsPage, trackEvent } from '@/lib/analytics/client';

export interface FaqSourceLink {
  label: string;
  url: string;
  /** 外部非官方延伸参考可附加 nofollow（拼接在 noopener noreferrer 之后） */
  rel?: 'nofollow';
  /** 可选分组：basis = 检测依据，further = 延伸阅读（第三方，与本站结论无关） */
  group?: 'basis' | 'further';
}

export interface FaqEntry {
  id?: string;
  q: string;
  a: string;
  sources?: FaqSourceLink[];
  updatedAt?: string;
}

interface FaqAccordionProps {
  items: FaqEntry[];
  defaultOpenFirst?: boolean;
  defaultOpenId?: string;
}

export function FaqAccordion({
  items,
  defaultOpenFirst = false,
  defaultOpenId,
}: FaqAccordionProps) {
  const pathname = usePathname() || '/';
  const [openSet, setOpenSet] = useState<Record<number, boolean>>(() => {
    const initial: Record<number, boolean> = {};
    if (defaultOpenFirst) initial[0] = true;
    if (defaultOpenId) {
      const targetIdx = items.findIndex((item) => item.id === defaultOpenId);
      if (targetIdx !== -1) initial[targetIdx] = true;
    }
    return initial;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const openById = (targetId: string, shouldScroll = false) => {
      if (!targetId) return;
      const idx = items.findIndex((item) => item.id === targetId);
      if (idx === -1) return;
      setOpenSet((prev) => (prev[idx] ? prev : { ...prev, [idx]: true }));
      if (shouldScroll) {
        requestAnimationFrame(() => {
          const el = document.getElementById(targetId);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
    };

    const syncFromHash = () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (hash) {
        openById(hash, false);
      }
    };

    const handleCustomOpen = (event: Event) => {
      const customEvent = event as CustomEvent<{ id?: string }>;
      if (customEvent.detail?.id) {
        openById(customEvent.detail.id, true);
      }
    };

    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('ipqc:open-faq', handleCustomOpen);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('ipqc:open-faq', handleCustomOpen);
    };
  }, [items]);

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
            key={item.id ?? idx}
            id={item.id}
            style={{
              borderColor: 'var(--border-hairline)',
              background: isOpen ? 'var(--bg-elevated)' : 'var(--bg-paper)',
            }}
            className="scroll-mt-24 transition-colors duration-150"
          >
            <h3 className="m-0 font-inherit">
              <button
                type="button"
                onClick={() => toggle(idx)}
                aria-expanded={isOpen}
                className="group flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-[var(--bg-elevated)] sm:px-6 sm:py-4.5"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span className="flex min-w-0 flex-1 items-baseline gap-3.5">
                  <span
                    aria-hidden="true"
                    data-faq-index={indexLabel}
                    className="font-mono-qc tabular-nums-qc hidden shrink-0 rounded-md px-1.5 py-[1px] text-[12px] font-semibold before:content-[attr(data-faq-index)] sm:inline-block"
                    style={{
                      background: isOpen ? 'var(--active-tone-bg)' : 'var(--bg-subtle)',
                      color: isOpen ? 'var(--active-tone)' : 'var(--ink-secondary)',
                    }}
                  />
                  <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-[15px] leading-[1.55] font-semibold">
                    {item.q}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors"
                  style={{
                    background: isOpen ? 'var(--active-tone-bg)' : 'var(--bg-subtle)',
                    color: isOpen ? 'var(--active-tone)' : 'var(--ink-secondary)',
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
                {isOpen && ((item.sources && item.sources.length > 0) || item.updatedAt) ? (
                  <div
                    className="-mt-2 flex flex-col gap-1 px-5 pb-5 text-[12px] leading-[1.6] sm:pr-14 sm:pl-[62px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {item.sources && item.sources.length > 0 ? (() => {
                      const hasGroups = item.sources.some((s) => Boolean(s.group));
                      const renderLinks = (list: FaqSourceLink[]) =>
                        list.map((src, sIdx) => (
                          <span key={src.url} className="inline-flex items-center gap-2">
                            <a
                              href={src.url}
                              target="_blank"
                              rel={
                                src.rel === 'nofollow'
                                  ? 'noopener noreferrer nofollow'
                                  : 'noopener noreferrer'
                              }
                              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              {src.label}
                            </a>
                            {sIdx < list.length - 1 ? <span aria-hidden="true">·</span> : null}
                          </span>
                        ));

                      if (!hasGroups) {
                        return (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>参考来源：</span>
                            {renderLinks(item.sources)}
                            {item.updatedAt ? (
                              <span className="font-mono-qc">（更新日期：{item.updatedAt}）</span>
                            ) : null}
                          </div>
                        );
                      }

                      const basisLinks = item.sources.filter((s) => s.group !== 'further');
                      const furtherLinks = item.sources.filter((s) => s.group === 'further');
                      return (
                        <>
                          {basisLinks.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span>检测依据：</span>
                              {renderLinks(basisLinks)}
                            </div>
                          ) : null}
                          {furtherLinks.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span>延伸阅读（第三方，与本站结论无关）：</span>
                              {renderLinks(furtherLinks)}
                              {item.updatedAt ? (
                                <span className="font-mono-qc">（更新日期：{item.updatedAt}）</span>
                              ) : null}
                            </div>
                          ) : item.updatedAt ? (
                            <span className="font-mono-qc">（更新日期：{item.updatedAt}）</span>
                          ) : null}
                        </>
                      );
                    })() : item.updatedAt ? (
                      <span className="font-mono-qc">（更新日期：{item.updatedAt}）</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
