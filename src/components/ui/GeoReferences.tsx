import { countryCodeToZh } from '@/lib/datasets/ip-utils';
import { countryCodeToEnName } from '@/lib/en/formatters';
import type { IpReport } from '@/types/ipqc';

export function GeoReferences({ report, en = false }: { report: IpReport; en?: boolean }) {
  const rows = report.geo.references;
  if (!rows?.length) return null;
  return (
    <section
      className="mt-2 border-t pt-2 text-xs leading-relaxed"
      style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
      data-nosnippet
      data-replay-block=""
    >
      <p className="mb-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
        {en ? 'For comparison only. These records do not affect location or scoring.'
          : '以下记录仅供对照，不影响主定位和评分。'}
      </p>
      <dl className="space-y-1">
        {rows.map((row) => {
          const country = en ? countryCodeToEnName(row.countryCode) : countryCodeToZh(row.countryCode);
          const places = [row.region, row.city].filter(
            (v) => v && (!en || !/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u.test(v)),
          );
          return (
            <div key={row.source} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <dt>
                <a className="underline underline-offset-2" href="https://www.maxmind.com/"
                  target="_blank" rel="noopener noreferrer">{row.source}</a>
              </dt>
              <dd className="min-w-0 text-right break-words">
                {[country || row.countryCode, ...places].filter(Boolean).join(' · ')}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
