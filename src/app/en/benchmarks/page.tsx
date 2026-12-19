import type { Metadata } from 'next';
import Link from 'next/link';
import { JsonLd } from '@/components/seo/JsonLd';
import { ToolShell, toolMetadata } from '@/components/tools/ToolPage';
import { CLEAN_BACKBONE_SCORE, SCORING_CONSTANTS } from '@/lib/scoring/rules-metadata';
import data from '@/lib/tools/benchmark.json';
import s from '@/components/tools/tools.module.css';

const TITLE = 'IP Purity Benchmarks (2026) – 68-IP Open Data Audit';
const DESCRIPTION =
  'Open IP purity benchmark audit across 68 samples in 14 network groups, covering residential, mobile, datacenter, backbone, VPN, and Tor scoring checks.';

export const metadata: Metadata = {
  ...toolMetadata('en/benchmarks', TITLE, DESCRIPTION),
  keywords: [
    'IP purity benchmark',
    'IP reputation dataset',
    'residential vs datacenter IP',
    'ASN classification audit',
    'IPQC benchmarks',
  ],
};

const GROUP_LABELS: Record<keyof typeof data.groups, string> = {
  residential: 'Residential broadband',
  infrastructure: 'Network infrastructure',
  mobile: 'Mobile cellular',
  datacenter_clean: 'Clean datacenter',
  datacenter_dirty: 'Abused datacenter',
  proxy_airport: 'Shared proxy',
  vpn: 'Commercial VPN',
  tor: 'Tor exit',
  blacklist_high: 'High-risk blacklist',
  dns_cdn: 'Public DNS & CDN',
  restricted_residential: 'Restricted-region residential',
  private_relay: 'Private relay',
  backbone_transit: 'Backbone transit',
  small_isp: 'Regional ISP',
};

const REPRESENTATIVE_SAMPLES = [
  {
    kind: 'Comcast residential',
    sample: '73.158.x.x',
    result: 'Residential · 100 / 100',
    note: 'No deductions (Spamhaus ZEN policy notice exempt on access range)',
  },
  {
    kind: 'T-Mobile cellular',
    sample: '172.58.x.x',
    result: 'Mobile · 94 / 100',
    note: 'Mobile CGNAT adjustment (-6)',
  },
  {
    kind: 'AWS cloud host',
    sample: '52.95.110.1',
    result: 'Datacenter · 85 / 100',
    note: 'Commercial cloud ASN (-15), zero blacklist hits',
  },
  {
    kind: 'NTT backbone transit',
    sample: 'AS2914',
    result: `Backbone · ${CLEAN_BACKBONE_SCORE} / 100`,
    note: `Only deduction: backbone transit (${SCORING_CONSTANTS.backboneTransit.delta})`,
  },
  {
    kind: 'Commercial VPN exit',
    sample: '146.70.116.1',
    result: 'VPN · 54 / 100',
    note: 'VPN feed (-26), datacenter (-15), cross-region broadcast (-5)',
  },
  {
    kind: 'Tor exit node',
    sample: '192.42.x.x',
    result: 'Tor · 0 / 100',
    note: 'Tor exit and multi-feed abuse caps reduce score to zero',
  },
  {
    kind: 'Cloudflare Anycast',
    sample: '1.1.1.1',
    result: 'Public DNS & CDN · Infra',
    note: 'Global Anycast PoPs; single-city native test does not apply',
  },
] as const;

const BENCHMARK_DATASET_LD = {
  '@context': 'https://schema.org',
  '@type': 'Dataset',
  name: TITLE,
  description: DESCRIPTION,
  url: 'https://ipqc.cc/en/benchmarks',
  inLanguage: 'en',
  dateModified: data.runDate,
  temporalCoverage: data.dataDate,
  isAccessibleForFree: true,
  license: 'https://ipqc.cc/terms',
  creator: { '@id': 'https://ipqc.cc/#organization' },
  keywords: [
    'IP purity benchmarks',
    'IP reputation dataset',
    'ASN classification',
    'IPQC',
  ],
  variableMeasured: ['Network type classification', '0-100 purity score range'],
};

export default function EnBenchmarksPage() {
  return (
    <ToolShell id="en/benchmarks" title={TITLE} intro={DESCRIPTION}>
      <JsonLd data={BENCHMARK_DATASET_LD} />
      <div className={s.columns}>
        <div className="space-y-6">
          <section className={s.panel}>
            <h2>
              {data.total} fixed samples across {Object.keys(data.groups).length} network cohorts
            </h2>
            <p className={s.time}>
              Tested {data.runDate} · Data {data.dataDate} · {data.total} fixed samples
            </p>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Network cohort</th>
                  <th>Type match</th>
                  <th>Score in range</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.groups).map(([key, row]) => (
                  <tr key={key}>
                    <th>{GROUP_LABELS[key as keyof typeof GROUP_LABELS]}</th>
                    <td>
                      {row.type} / {row.total}
                    </td>
                    <td>
                      {row.score} / {row.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className={s.panel}>
            <h2>Masked representative samples by network type</h2>
            <p className={s.advice}>
              Residential and cellular examples are masked as <code>a.b.x.x</code>, while cloud,
              transit backbone, and Anycast endpoints show public infrastructure. Scores reflect
              verifiable network signals only and never promise platform eligibility.
            </p>
            <div className="overflow-x-auto">
              <table className={s.table} style={{ tableLayout: 'auto' }}>
                <thead>
                  <tr>
                    <th>Network type</th>
                    <th>Sample</th>
                    <th>Classification &amp; score</th>
                    <th>Evidence breakdown</th>
                  </tr>
                </thead>
                <tbody>
                  {REPRESENTATIVE_SAMPLES.map((item) => (
                    <tr key={item.sample}>
                      <th>{item.kind}</th>
                      <td>
                        <code>{item.sample}</code>
                      </td>
                      <td>{item.result}</td>
                      <td>{item.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={s.panel}>
            <h2>Why IP purity scores differ across checkers &amp; how to reproduce</h2>
            <p className={s.advice}>
              Fraud-feedback tools evaluate historical abuse complaints alone, so a clean VPS or{' '}
              <code>52.95.110.1</code> cloud address may show zero fraud risk there while IPQC
              deducts transparent points for datacenter ASN origin. Conversely, multi-feed flagged
              hosts such as <code>167.99.98.129</code> score low (33) due to stacked IPsum, DNSBL,
              and hosting penalties.
            </p>
            <p className={s.advice}>
              You can regenerate this summary directly from the open repository with{' '}
              <code>scripts/benchmark-summary.ts</code>, which outputs aggregate cohort counts to{' '}
              <code>src/lib/tools/benchmark.json</code> without publishing private residential IPs.
              Compare your own exit on the{' '}
              <Link href="/en" className={s.link}>
                IP purity audit
              </Link>{' '}
              or inspect{' '}
              <Link href="/en/residential-ip-check" className={s.link}>
                four-gate residential verification
              </Link>
              .
            </p>
          </section>
        </div>

        <aside className={s.aside}>
          <h2>What does this benchmark prove?</h2>
          <p>
            Each fixture checks whether the offline rulebook keeps network roles separated and scores
            within expected redline bounds. Cohort sizes vary by boundary complexity.
          </p>
          <p>
            It does not test live DNSBLs, browser WebRTC leaks, or account risk on third-party
            services.
          </p>
          <h3>Related audits &amp; tools</h3>
          <Link href="/en">IP purity report</Link>
          <Link href="/en/claude">Claude IP check</Link>
          <Link href="/en/residential-ip-check">Residential IP check</Link>
          <Link href="/en/ip-leak-test">IP leak test</Link>
          <Link href="/benchmarks">Chinese benchmark page</Link>
        </aside>
      </div>
    </ToolShell>
  );
}
