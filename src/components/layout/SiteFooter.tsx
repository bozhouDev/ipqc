import Link from 'next/link';
import { ContactEmail } from '@/components/ui/ContactEmail';

const FOOTER_LINKS = [
  { href: '/tools', label: '全部工具' },
  { href: '/compare', label: '网络对比' },
  { href: '/benchmarks', label: '评分实测' },
  { href: '/card', label: 'IP 卡片' },
  { href: '/methodology', label: '评分方法' },
  { href: '/changelog', label: '更新日志' },
  { href: '/corrections', label: '纠错记录' },
  { href: '/about', label: '关于我们' },
  { href: '/privacy', label: '隐私政策' },
  { href: '/terms', label: '使用条款' },
];

export function SiteFooter() {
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
            <span>客观透明、评分算法公开的中文 IP 纯净度检测站</span>
          </div>

          <nav aria-label="页脚导航" className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {FOOTER_LINKS.map((link) => (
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
              <span>GitHub 开源代码</span>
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
              <span>联系我们：</span>
              <ContactEmail showIcon />
            </span>
            <span aria-hidden="true">·</span>
            <span>完整数据源与开源许可详见页脚「评分方法」页</span>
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
