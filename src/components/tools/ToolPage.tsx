import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, ShieldCheck } from 'lucide-react';
import { PageShell } from '@/components/layout/PageShell';
import { EnPageShell } from '@/components/en/EnPageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { localizedTools, tools, type ToolId } from '@/lib/tools/catalog';
import { ToolReading } from './ToolReading';
import type { ReadingId } from '@/lib/tools/reading';
import s from './tools.module.css';

type ToolEntryWithSeo = {
  title: string;
  intro: string;
  seoTitle?: string;
  seoDescription?: string;
  keywords?: readonly string[];
};

export function toolMetadata(
  id: string,
  title: string,
  description: string,
  options?: { keywords?: readonly string[]; noindex?: boolean },
): Metadata {
  const path = '/' + id;
  const en = id.startsWith('en/');
  const ogImage = en ? '/en/opengraph-image' : '/opengraph-image';
  const sibling = localizedTools[id as ToolId];
  const languages =
    id === 'benchmarks' || id === 'en/benchmarks'
      ? {
          'zh-CN': '/benchmarks',
          en: '/en/benchmarks',
          'x-default': '/benchmarks',
        }
      : sibling
        ? {
            'zh-CN': en ? '/' + sibling : path,
            en: en ? path : '/' + sibling,
            'x-default': en ? '/' + sibling : path,
          }
        : undefined;
  return {
    title,
    description,
    ...(options?.keywords ? { keywords: [...options.keywords] } : {}),
    ...(options?.noindex ? { robots: { index: false, follow: true } } : {}),
    alternates: {
      canonical: path,
      ...(languages ? { languages } : {}),
    },
    openGraph: {
      type: 'website',
      title: `${title} | IPQC`,
      description,
      url: `https://ipqc.cc${path}`,
      locale: en ? 'en_US' : 'zh_CN',
      siteName: 'IPQC',
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          alt: `${title} | IPQC`,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${title} | IPQC`,
      description,
      images: [ogImage],
    },
  };
}

export function toolPageMetadata(id: ToolId, options?: { noindex?: boolean }): Metadata {
  const info = tools[id] as ToolEntryWithSeo;
  return toolMetadata(
    id,
    info.seoTitle ?? info.title,
    info.seoDescription ?? info.intro,
    {
      keywords: info.keywords,
      noindex: options?.noindex,
    },
  );
}

export function ToolShell({
  id,
  title,
  intro,
  leadFaq,
  children,
}: {
  id: ReadingId | 'tools' | 'en/benchmarks';
  title: string;
  intro: string;
  leadFaq?: [string, string];
  children: ReactNode;
}) {
  const en = id.startsWith('en/');
  const crumbs = [
    { name: en ? 'IPQC' : '首页', href: en ? '/en' : '/' },
    ...(!en && id !== 'tools' ? [{ name: '全部工具', href: '/tools' }] : []),
    { name: title, href: '/' + id },
  ];
  const sibling = localizedTools[id as ToolId];
  const zhHref =
    id === 'en/ip-leak-test'
      ? '/webrtc-leak-test'
      : id === 'en/ip-fraud-score'
        ? '/'
        : id === 'en/benchmarks'
          ? '/benchmarks'
          : sibling
            ? '/' + sibling
            : '/residential-ip-check';
  const content = (
    <div className={s.page}>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: crumbs.map(({ name, href }, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name,
            item: 'https://ipqc.cc' + href,
          })),
        }}
      />
      <nav className={s.crumb} aria-label={en ? 'Breadcrumb' : '面包屑'}>
        {crumbs.slice(0, -1).map(({ name, href }) => (
          <Link key={href} href={href}>
            {name}
            <ChevronRight size={14} aria-hidden />
          </Link>
        ))}
        <span aria-current="page">{title}</span>
      </nav>
      <h1 id="tool-start">{title}</h1>
      <p className={s.intro}>
        {intro}
        {id !== 'tools' && (
          <a className={s.guideLink} href="#result-guide">
            {en ? 'How to read results' : '怎么看结果？'}
          </a>
        )}
      </p>
      {children}
      {id !== 'tools' && <ToolReading id={id} leadFaq={leadFaq} />}
    </div>
  );
  return en ? (
    <EnPageShell zhHref={zhHref}>{content}</EnPageShell>
  ) : (
    <PageShell>{content}</PageShell>
  );
}

export function ToolPage({ id, children }: { id: ToolId; children: ReactNode }) {
  const info = tools[id];
  const en = id.startsWith('en/');
  return (
    <ToolShell
      id={id}
      title={info.title}
      intro={info.intro}
      leadFaq={[info.question, info.answer]}
    >
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'WebApplication',
          name: info.title,
          description: info.intro,
          applicationCategory: 'UtilitiesApplication',
          operatingSystem: 'Any',
          url: 'https://ipqc.cc/' + id,
          inLanguage: en ? 'en' : 'zh-CN',
          isAccessibleForFree: true,
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: en ? 'USD' : 'CNY',
          },
          isPartOf: { '@id': 'https://ipqc.cc/#website' },
          provider: { '@id': 'https://ipqc.cc/#organization' },
        }}
      />
      <div className={s.columns}>
        <div>
          {children}
          <div className={s.privacy}>
            <ShieldCheck size={16} />
            <span>
              {info.group === 'network'
                ? en
                  ? 'Your browser contacts external test services. Only this browser is measured.'
                  : '浏览器会访问外部探测服务，结果仅代表当前浏览器。'
                : en
                  ? 'A public IP is sent for lookup. Only submit an address you intend to check.'
                  : '查询只需公网 IP。本站会按需向数据服务查询地址信息。'}{' '}
              <Link href="/privacy">{en ? 'Privacy (Chinese)' : '数据去向'}</Link>
            </span>
          </div>
        </div>
        <aside className={s.aside}>
          <h2>{info.question}</h2>
          <p>{info.answer}</p>
          <h3>{en ? 'Related checks' : '继续核对'}</h3>
          {info.related
            .filter((k) => en || info.group === 'network' || tools[k].group === 'network')
            .map((k) => (
              <Link key={k} href={'/' + k}>
                {tools[k].name}
                <ArrowUpRight size={15} />
              </Link>
            ))}
          {en ? (
            <>
              <Link href="/en">
                IP purity report
                <ArrowUpRight size={15} />
              </Link>
              {id === 'en/ipv6-test' && (
                <Link href="/en/claude">
                  Claude IP check
                  <ArrowUpRight size={15} />
                </Link>
              )}
            </>
          ) : (
            <Link href={info.group === 'network' ? '/compare' : '/benchmarks'}>
              {info.group === 'network' ? '与正常状态对比' : '查看评分实测样本'}
              <ArrowUpRight size={15} />
            </Link>
          )}
        </aside>
      </div>
    </ToolShell>
  );
}
