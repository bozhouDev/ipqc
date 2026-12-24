import type { Metadata } from 'next';
import Link from 'next/link';
import { EnFingerprintWorkbench } from '@/components/en/EnFingerprintWorkbench';
import { EnPageShell } from '@/components/en/EnPageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';

const PAGE_TITLE = 'Browser Fingerprint Test – What Websites See About You | IPQC';
const PAGE_DESCRIPTION =
  'See what websites read about your browser without asking permission. 100% local calculation for 40+ device, GPU, font & entropy signals — zero fingerprint data uploaded — paired with a 15+ source IP purity and WebRTC/DNS leak audit.';

export const metadata: Metadata = {
  title: {
    absolute: PAGE_TITLE,
  },
  description: PAGE_DESCRIPTION,
  keywords: [
    'browser fingerprint test',
    'what websites see about you',
    'what websites know about me',
    'browser privacy test',
    'canvas fingerprint test',
    'webgl fingerprint',
    'fingerprint entropy test',
    'ipqc',
  ],
  alternates: {
    canonical: '/en/browser-fingerprint-test',
    languages: {
      en: '/en/browser-fingerprint-test',
      'zh-CN': '/browser-fingerprint-test',
      'x-default': '/browser-fingerprint-test',
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    siteName: 'IPQC',
    url: 'https://ipqc.cc/en/browser-fingerprint-test',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    images: [
      {
        url: '/en/browser-fingerprint-test/opengraph-image',
        width: 1200,
        height: 630,
        alt: 'Browser Fingerprint Test – What Websites See About You | IPQC',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    images: ['/en/browser-fingerprint-test/opengraph-image'],
  },
};

const SIGNAL_BOUNDARY_ROWS: readonly [string, string, string][] = [
  [
    'Hardware & Display',
    'Physical resolution, scaling, multi-monitor setup, GPU tier & stable hardware hints',
    'Intrinsic device traits; aggressive spoofing often introduces detectable engine mismatches',
  ],
  [
    'Render & Font Entropy',
    'Canvas, WebGL, AudioContext & font-width signatures that persist after clearing cookies',
    'Best mitigated by native browser randomization shields rather than conflicting add-ons',
  ],
  [
    'Preferences & Runtime',
    'OS dark mode, battery status, visible extension hooks & live viewport resize events',
    'User-controllable; trim extensions that inject global DOM markers into every site',
  ],
  [
    'Internal Consistency',
    'Detects UA/platform drift, overridden JS prototypes, headless flags & automation markers',
    'High-signal integrity check; review conflicting privacy extensions if flagged',
  ],
  [
    'Network & IP Risk',
    'Exit geolocation, residential vs. datacenter ASN, blacklists, WebRTC & authoritative DNS',
    'Evaluated separately from browser entropy; fix real channel leaks via native browser settings',
  ],
];

const EN_FINGERPRINT_FAQS: FaqEntry[] = [
  {
    id: 'faq-incognito',
    q: 'Can websites still recognize my browser in Incognito or after clearing cookies?',
    a: 'Yes. Private browsing isolates cookies and session storage, but standard APIs still expose screen scaling, GPU renderer, installed fonts, Canvas/Audio rendering differences, and timezone. Combined into high-entropy traits, these signals can still link repeat visits to the same machine.',
  },
  {
    id: 'faq-zero-upload',
    q: 'How is IPQC different from other fingerprint checkers — do you really upload zero fingerprint bytes?',
    a: 'All 40+ browser traits, hardware short codes, local entropy estimates, and 1200x900 redacted PNG share cards run strictly inside your browser memory with zero fingerprint data sent to any server and zero third-party ad probes. Network checks reuse IPQC public read-only endpoints, which you can inspect in DevTools Network.',
  },
  {
    id: 'faq-entropy',
    q: 'How is entropy (bits) calculated locally, and does higher entropy mean my account is at risk?',
    a: 'Entropy is estimated locally using static public browser distribution priors with correlation discounts rather than storing visitor fingerprints in a database. High entropy simply means your hardware and font combination is distinctive — common on multi-monitor or developer machines — not a vulnerability or ban signal.',
  },
  {
    id: 'faq-timezone-lang',
    q: 'Why does a timezone or language difference not trigger a harsh red risk grade?',
    a: 'Travelers, remote teams, and multilingual users frequently run different UI languages or cross-region routes. IPQC displays dual-clock gaps as neutral factual context and reserves severe flags for internal contradictions, prototype overrides, abuse blacklists, and confirmed WebRTC/DNS leaks.',
  },
  {
    id: 'faq-spoof-addons',
    q: 'Do browser extensions that spoof User-Agent or Canvas make me harder to track?',
    a: 'Often the opposite. Many spoofing extensions patch only surface JavaScript properties while leaving clean iframes, Workers, or Intl/Date offsets out of sync — creating an even more unique tamper signature. Native browser randomization (such as Brave Shields or Firefox Resist Fingerprinting) is far cleaner.',
  },
  {
    id: 'faq-next-step',
    q: 'Where should I go next to audit my exit IP purity, residential status, or blacklist hits?',
    a: 'This page focuses on browser profiling, dual-clock comparison, and a concise IP risk summary. Open the English IP Purity Check for the full 15+ source itemized breakdown, Residential IP Check for 4-gate ISP verification, or IP Leak Test for deep WebRTC and DNS inspection.',
  },
];

const EN_FINGERPRINT_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/en/browser-fingerprint-test#breadcrumb',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'IPQC Home',
          item: 'https://ipqc.cc/en',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Browser Fingerprint Test',
          item: 'https://ipqc.cc/en/browser-fingerprint-test',
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/en/browser-fingerprint-test#app',
      name: 'IPQC Browser Fingerprint Test – What Websites See About You',
      description: PAGE_DESCRIPTION,
      url: 'https://ipqc.cc/en/browser-fingerprint-test',
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Any',
      inLanguage: 'en',
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      featureList: [
        '100% local permission-free inspection of 40+ browser hardware, display, font, and render signals with zero fingerprint upload',
        'Same-instant dual timezone clock comparison between public exit IP and local browser',
        'Local public-prior entropy estimation and randomized shield detection',
        'Live telemetry strip reacting to window resize, OS dark mode, battery, and tab switches',
        'Integrated 15+ source IP purity score, blacklist summary, WebRTC, and authoritative DNS check',
        '1200x900 redacted Canvas share card, Markdown summary, and zero-backend #vs= browser comparison',
      ],
      isPartOf: { '@id': 'https://ipqc.cc/#website' },
      provider: { '@id': 'https://ipqc.cc/#organization' },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/en/browser-fingerprint-test#faq',
      mainEntity: EN_FINGERPRINT_FAQS.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.a,
        },
      })),
    },
  ],
};

export default function EnBrowserFingerprintTestPage() {
  return (
    <>
      <JsonLd data={EN_FINGERPRINT_JSON_LD} />
      <EnPageShell zhHref="/browser-fingerprint-test">
        <EnFingerprintWorkbench />

        <section
          id="guide"
          className="mt-14 border-t pt-7"
          style={{ borderColor: 'var(--border-default)' }}
          aria-label="Browser fingerprint and entropy reading guide"
        >
          <h2 className="m-0 text-[18px] font-bold sm:text-[20px]">
            How to Read Your Browser Fingerprint, Entropy &amp; Network Dossier
          </h2>
          <p
            className="m-0 mt-3 text-[14px] leading-[1.8]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            Even without location permissions or cookies, modern browsers automatically expose screen scaling, GPU renderer strings, timezone offsets, and viewport dimensions. Combined with your public exit IP, these signals form a readable profile. Follow three steps to separate harmless hardware traits from real leaks:
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <article className="panel-surface p-5 text-[13.5px] leading-[1.8]">
              <h3 className="m-0 mb-2 text-[16px] font-bold">
                Three Steps to Audit Browser Exposure
              </h3>
              <ol
                className="m-0 list-decimal space-y-2 pl-5"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Inspect what websites read locally
                  </strong>
                  : review hardware traits, font clues, and local entropy bits — click any underlined term or check row to jump directly to its underlying Web API.
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Separate region context from real anomalies
                  </strong>
                  : treat dual-clock gaps and multilingual preferences as factual context; prioritize internal tamper flags, blacklist hits, and WebRTC or DNS leaks.
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Fix only what is controllable
                  </strong>
                  : address confirmed channel leaks, noisy extensions, and persistent local storage; avoid brute-force hardware spoofing add-ons that leave prototype mismatches.
                </li>
              </ol>
            </article>

            <article className="panel-surface p-5 text-[13.5px] leading-[1.8]">
              <h3 className="m-0 mb-2 text-[16px] font-bold">
                Same Machine Comparison: Default vs. Randomized Browser
              </h3>
              <p className="m-0 mb-2.5" style={{ color: 'var(--ink-secondary)' }}>
                <strong style={{ color: 'var(--ink-primary)' }}>Observation</strong>: opening this page on the same 4K external-display laptop in a standard desktop browser versus a privacy-hardened browser with randomized Canvas/Audio shows a clear split. The default browser produces identical Canvas and Audio renders (over 18 bits with coding fonts and GPU), whereas the shielded browser zeroes out render entropy while leaving display and OS font metrics largely unchanged.
              </p>
              <p className="m-0" style={{ color: 'var(--ink-secondary)' }}>
                <strong style={{ color: 'var(--ink-primary)' }}>Takeaway</strong>: private windows isolate cookies rather than hardware traits. Copy the zero-backend{' '}
                <code className="font-mono-qc">#vs=</code> link from this page into another browser to compare both profiles side by side with zero server storage.
              </p>
            </article>
          </div>

          <div className="panel-surface mt-5 overflow-x-auto p-5">
            <h3 className="m-0 mb-3 text-[16px] font-bold">
              Five Signal Dimensions &amp; Practical Control Boundaries
            </h3>
            <table className="w-full min-w-[600px] border-collapse text-left text-[13px] leading-[1.7]">
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--border-default)',
                    color: 'var(--ink-muted)',
                  }}
                >
                  <th className="py-2.5 pr-4 font-semibold">Signal Dimension</th>
                  <th className="py-2.5 pr-4 font-semibold">What Websites Can Infer</th>
                  <th className="py-2.5 font-semibold">Control &amp; Review Boundary</th>
                </tr>
              </thead>
              <tbody>
                {SIGNAL_BOUNDARY_ROWS.map(([dim, insight, boundary]) => (
                  <tr
                    key={dim}
                    style={{
                      borderBottom: '1px solid var(--border-hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <td
                      className="py-2.5 pr-4 font-semibold align-top"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {dim}
                    </td>
                    <td className="py-2.5 pr-4 align-top">{insight}</td>
                    <td className="py-2.5 align-top">{boundary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p
              className="m-0 mt-3 text-[12.5px] leading-[1.7]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Continue auditing:{' '}
              <Link href="/en" className="font-semibold underline underline-offset-3">
                IP Purity Check
              </Link>
              ,{' '}
              <Link href="/en/ip-fraud-score" className="font-semibold underline underline-offset-3">
                IP Fraud Score
              </Link>
              ,{' '}
              <Link
                href="/en/residential-ip-check"
                className="font-semibold underline underline-offset-3"
              >
                Residential IP Check
              </Link>
              ,{' '}
              <Link
                href="/en/ip-blacklist-check"
                className="font-semibold underline underline-offset-3"
              >
                IP Blacklist Check
              </Link>
              ,{' '}
              <Link href="/en/ip-leak-test" className="font-semibold underline underline-offset-3">
                IP Leak Test (WebRTC &amp; DNS)
              </Link>
              ,{' '}
              <Link href="/en/ipv6-test" className="font-semibold underline underline-offset-3">
                IPv6 Test
              </Link>{' '}
              and{' '}
              <Link href="/en/claude" className="font-semibold underline underline-offset-3">
                Claude IP Check
              </Link>
              .
            </p>
          </div>

          <div id="faq" className="mt-6 scroll-mt-20">
            <h2 className="m-0 mb-3 text-[17px] font-bold">Frequently Asked Questions</h2>
            <FaqAccordion items={EN_FINGERPRINT_FAQS} />
          </div>
        </section>
      </EnPageShell>
    </>
  );
}
