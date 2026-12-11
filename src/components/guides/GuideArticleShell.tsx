import Link from 'next/link';
import type { ReactNode } from 'react';
import { PageShell } from '@/components/layout/PageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

export interface GuideStarToolCard {
  badge: string;
  title: string;
  description: string;
  primaryLink: { href: string; label: string };
  secondaryLink?: { href: string; label: string };
}

export interface GuideArticleShellProps {
  breadcrumbLabel: string;
  kicker: string;
  title: string;
  publishedAt: string;
  readingTimeLabel: string;
  dataBasisLabel: string;
  protectKey: string;
  jsonLd: Record<string, unknown>;
  /** 摘要盒顶部小标签（默认「核心实证结论」） */
  leadLabel?: string;
  leadSummary: ReactNode;
  children: ReactNode;
  faqTitle: string;
  faqs: FaqEntry[];
  starSectionTitle?: string;
  starTools: readonly GuideStarToolCard[];
}

/**
 * 可复用的深度实证与技术指南母版组件（供 `/guides/*` 星形专题集群复用）。
 * 内链严格保持单向星形回流至核心工具与透明公开页，不与同级指南成环。
 */
export function GuideArticleShell({
  breadcrumbLabel,
  kicker,
  title,
  publishedAt,
  readingTimeLabel,
  dataBasisLabel,
  protectKey,
  jsonLd,
  leadLabel = '核心实证结论',
  leadSummary,
  children,
  faqTitle,
  faqs,
  starSectionTitle = '用公开工具复验你的当前出口或目标网段',
  starTools,
}: GuideArticleShellProps) {
  return (
    <PageShell>
      <JsonLd data={jsonLd} />

      <article className="mx-auto max-w-[920px] py-5 sm:py-7" data-seo-protect={protectKey}>
        {/* Breadcrumb */}
        <nav
          aria-label="面包屑"
          className="mb-4 text-[12px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
            <li>
              <Link
                href="/"
                className="transition-colors hover:text-[var(--ink-primary)] hover:underline hover:underline-offset-3"
                style={{ color: 'var(--ink-secondary)' }}
              >
                首页
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li
              className="font-medium"
              style={{ color: 'var(--ink-primary)' }}
              aria-current="page"
            >
              {breadcrumbLabel}
            </li>
          </ol>
        </nav>

        {/* Article Header */}
        <header className="mb-6">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11.5px]">
            <span
              className="font-mono-qc rounded-full px-2.5 py-0.5 font-semibold tracking-[0.04em] uppercase"
              style={{
                background: 'var(--tone-tier5-bg)',
                color: 'var(--tone-tier5)',
              }}
            >
              {kicker}
            </span>
            <time
              dateTime={publishedAt}
              className="font-mono-qc"
              style={{ color: 'var(--ink-muted)' }}
            >
              发布与校准：{publishedAt}
            </time>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>
              ·
            </span>
            <span style={{ color: 'var(--ink-muted)' }}>{readingTimeLabel}</span>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>
              ·
            </span>
            <span style={{ color: 'var(--ink-muted)' }}>{dataBasisLabel}</span>
          </div>

          <h1 className="font-serif-qc m-0 text-[23px] leading-[1.28] font-bold tracking-[-0.02em] sm:text-[29px]">
            {title}
          </h1>

          {/* Conclusion-first summary box */}
          <div
            className="mt-4 rounded-2xl border p-4.5 text-[14px] leading-[1.82] sm:p-5.5"
            style={{
              background: 'var(--bg-paper)',
              borderColor: 'var(--border-default)',
              boxShadow: 'var(--shadow-card)',
              color: 'var(--ink-secondary)',
            }}
          >
            <div
              className="mb-1.5 text-[11.5px] font-bold tracking-[0.04em] uppercase"
              style={{ color: 'var(--tone-tier5)' }}
            >
              {leadLabel}
            </div>
            {leadSummary}
          </div>
        </header>

        {/* Main Research Body */}
        <div className="space-y-7">{children}</div>

        {/* FAQ Section */}
        <section className="mt-10 border-t pt-7" style={{ borderColor: 'var(--border-default)' }}>
          <h2 className="font-serif-qc m-0 mb-3.5 text-[18px] font-bold sm:text-[20px]">
            {faqTitle}
          </h2>
          <FaqAccordion items={faqs} />
        </section>

        {/* Unidirectional Star-Topology Tool Strip */}
        <section
          className="mt-8 border-t pt-7"
          style={{ borderColor: 'var(--border-default)' }}
          aria-label="相关公开工具与透明文档"
        >
          <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-serif-qc m-0 text-[17px] font-bold sm:text-[18px]">
              {starSectionTitle}
            </h2>
            <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              中立 · 无广告 · 公开算法
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
            {starTools.map((tool) => (
              <div
                key={tool.primaryLink.href}
                className="panel-surface flex flex-col justify-between p-4.5"
              >
                <div>
                  <span
                    className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    {tool.badge}
                  </span>
                  <h3 className="font-serif-qc m-0 mt-2 text-[15px] font-bold">
                    {tool.title}
                  </h3>
                  <p
                    className="m-0 mt-1.5 text-[12.5px] leading-[1.68]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {tool.description}
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-3 pt-2 text-[12.5px]">
                  <Link
                    href={tool.primaryLink.href}
                    className="font-semibold underline underline-offset-4 transition-colors hover:opacity-80"
                    style={{ color: 'var(--tone-tier5)' }}
                  >
                    {tool.primaryLink.label} →
                  </Link>
                  {tool.secondaryLink ? (
                    <Link
                      href={tool.secondaryLink.href}
                      className="font-semibold underline underline-offset-4 transition-colors hover:text-[var(--ink-primary)]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {tool.secondaryLink.label}
                    </Link>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      </article>
    </PageShell>
  );
}
