import Link from 'next/link';

const FOOTER_LINKS = [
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
            <span>中立、无广告、评分算法公开的中文 IP 纯净度检测站</span>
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
          </nav>
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-[11.5px]"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <span>
            完整数据源与开源许可详见{' '}
            <Link
              href="/methodology"
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              评分方法
            </Link>
          </span>
          <span className="shrink-0">
            <a
              href="https://db-ip.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-3 transition-colors hover:text-[var(--ink-primary)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              IP Geolocation by DB-IP
            </a>{' '}
            (CC BY 4.0)
          </span>
        </div>
      </div>
    </footer>
  );
}
