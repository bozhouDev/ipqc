import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, ShieldCheck } from 'lucide-react';
import { PageShell } from '@/components/layout/PageShell';
import { EnPageShell } from '@/components/en/EnPageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { localizedTools, tools, type ToolId } from '@/lib/tools/catalog';
import s from './tools.module.css';

export function toolMetadata(id: string, title: string, description: string): Metadata {
  const path = '/' + id;
  const en = id.startsWith('en/');
  const sibling = localizedTools[id as ToolId];
  const zhPath = en ? '/' + sibling : path;
  return {
    title,
    description,
    alternates: {
      canonical: path,
      ...(sibling
        ? {
            languages: {
              'zh-CN': zhPath,
              en: en ? path : '/' + sibling,
              'x-default': zhPath,
            },
          }
        : {}),
    },
    openGraph: {
      type: 'website',
      title,
      description,
      url: path,
      locale: en ? 'en_US' : 'zh_CN',
      siteName: 'IPQC',
    },
    twitter: { card: 'summary', title, description },
  };
}

export function ToolShell({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro: string;
  children: ReactNode;
}) {
  const en = id.startsWith('en/');
  const content = (
    <div className={s.page}>
      <nav className={s.crumb} aria-label={en ? 'Breadcrumb' : '面包屑'}>
        <Link href={en ? '/en' : '/'}>{en ? 'IPQC' : '首页'}</Link>
        {id !== 'tools' && !en && (
          <>
            <ChevronRight size={14} />
            <Link href="/tools">全部工具</Link>
          </>
        )}
        <ChevronRight size={14} />
        <span>{title}</span>
      </nav>
      <h1>{title}</h1>
      <p className={s.intro}>{intro}</p>
      {children}
    </div>
  );
  return en ? (
    <EnPageShell zhHref={id === 'en/ip-leak-test' ? '/webrtc-leak-test' : '/residential-ip-check'}>
      {content}
    </EnPageShell>
  ) : (
    <PageShell>{content}</PageShell>
  );
}

export function ToolPage({ id, children }: { id: ToolId; children: ReactNode }) {
  const info = tools[id];
  const en = id.startsWith('en/');
  return (
    <ToolShell id={id} title={info.title} intro={info.intro}>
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
          {id === 'residential-ip-check' && (
            <Link href="/guides/fake-residential-backbone-ip">
              怎么区分家宽和骨干网？
              <ArrowUpRight size={15} />
            </Link>
          )}
          {en ? (
            <Link href="/en">
              IP purity report
              <ArrowUpRight size={15} />
            </Link>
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
