import { ArrowRight, BookOpen, CheckCircle2, Layers, Network, ShieldCheck } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { EnPageShell } from '@/components/en/EnPageShell';
import { EnPurityWorkbench } from '@/components/en/EnPurityWorkbench';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import {
  canonicalizeIpInput,
  isPrivateOrLoopbackIp,
  isValidIpInput,
} from '@/components/ui/theme-tokens';
import { formatPurityGradeEn } from '@/lib/en/formatters';
import { SCORING_CONSTANTS, SCORING_TIERS } from '@/lib/scoring/rules-metadata';

const DEFAULT_TITLE = 'IP Purity Check (2026) – Free IP Fraud & Leak Test | IPQC';
const DEFAULT_DESCRIPTION =
  'Free instant IP purity check and fraud risk audit with a public rulebook: residential vs. datacenter ASN, RIR native check, 9 DNSBLs, and WebRTC/DNS leaks.';

export const EN_HOME_FAQS: FaqEntry[] = [
  {
    id: 'faq-how-ipqc-scores',
    q: 'How is the 0–100 IP purity score calculated?',
    a: `Every audit starts from a ${SCORING_CONSTANTS.baseScore}-point baseline and applies transparent rulebook deductions only when verifiable public signals fire—such as commercial datacenter ASNs (-${Math.abs(SCORING_CONSTANTS.datacenter.delta)}), unverified ISP ranges (-${Math.abs(SCORING_CONSTANTS.ispUnverified.delta)}), Tier-1 backbone transit ASNs (-${Math.abs(SCORING_CONSTANTS.backboneTransit.delta)}), live DNSBL abuse hits, /24 neighbor pollution, cross-region RIR broadcasts (-${Math.abs(SCORING_CONSTANTS.broadcastIp.delta)}), or anonymizer feeds. When fewer than ${SCORING_CONSTANTS.minEvidenceCount} independent sources respond, IPQC marks the check as Insufficient Evidence rather than guessing a score.`,
  },
  {
    id: 'faq-datacenter-score-vs-captcha',
    q: 'Why can an IP score 80+ cleanly here yet still trigger CAPTCHAs on websites?',
    a: `An 80–85 score confirms that an address has zero blacklist abuse, clean /24 neighbors, and consistent geolocation—even if it sits on a commercial cloud ASN (-${Math.abs(SCORING_CONSTANTS.datacenter.delta)} pts). Consumer services and anti-bot firewalls independently restrict commercial hosting ranges based on ASN class rather than abuse history alone, so a clean VPS node naturally sees more challenges than a home broadband subscriber IP.`,
  },
  {
    id: 'faq-subleased-vs-residential',
    q: 'How does IPQC tell a verified residential IP apart from a subleased hosting range?',
    a: `IPQC checks four layers together: BGP origin ASN classification, direct RDAP subnet delegation, forward-confirmed reverse DNS (FCrDNS) ownership matching, and neighbor /24 PTR consistency. If BGP shows a consumer telecom ASN but direct RDAP inetnum registration points to a cloud operator or IP-leasing broker, IPQC flags it as a Subleased Hosting Subnet and enforces a ${SCORING_CONSTANTS.subleasedHosting.cap}-point score ceiling.`,
  },
  {
    id: 'faq-native-vs-broadcast',
    q: 'What is the difference between a native IP and a broadcast IP?',
    a: `A native IP has matching country records in both its Regional Internet Registry (ARIN, RIPE NCC, APNIC, LACNIC, or AFRINIC) allocation entry and live GeoIP routing databases. A broadcast IP is registered to one jurisdiction in RIR WHOIS/RDAP records while being BGP-announced and geolocated in another country, incurring a -${Math.abs(SCORING_CONSTANTS.broadcastIp.delta)} adjustment because regional services and banking platforms frequently rely on RIR country metadata.`,
  },
  {
    id: 'faq-split-stun-zero-penalty',
    q: 'Why does domestic split WebRTC STUN receive zero penalty in the leak audit?',
    a: 'Under normal split-routing rules, connections to domestic STUN servers travel directly through your local ISP while international traffic uses your global exit. As long as global STUN servers observe the exact same public IP as your primary overseas HTTP exit, foreign websites cannot learn your direct local address through WebRTC, so IPQC deducts 0 points.',
  },
  {
    id: 'faq-transparent-ip-fraud-score',
    q: "How does IPQC's transparent IP fraud score compare with black-box IP risk scores?",
    a: 'Conventional IP fraud score widgets often output a single 0–100 number without showing which blocklist or subnet signal caused the penalty. IPQC displays both a 0–100 Purity Score and a complementary 0–100 IP Risk Index (100 minus Purity Score, where 0 is cleanest and 100 is highest risk), and itemizes every active trigger across 9 live DNSBLs, direct RDAP subnet delegation, RIR country parity, /24 neighbor abuse density, and our 68-IP open benchmark dataset.',
  },
  {
    id: 'faq-purity-vs-claude',
    q: 'Should I also run the Claude & AI IP Risk check after checking IP purity?',
    a: 'Yes, if you plan to access Claude, ChatGPT, or Gemini. General IP purity measures network hygiene across DNSBLs, RIR records, and subnet neighbors, whereas our dedicated Claude IP check adds AI-specific risk weights including Anthropic supported-region checks, Cloudflare HTTP Bot Score telemetry, IPv4/IPv6 dual-stack parity, and browser timezone consistency.',
  },
];

function extractValidatedIpParam(
  rawParam: string | string[] | undefined,
): string | null {
  const raw =
    typeof rawParam === 'string'
      ? rawParam.trim()
      : Array.isArray(rawParam) && typeof rawParam[0] === 'string'
        ? rawParam[0].trim()
        : '';
  if (!raw) return null;
  if (!isValidIpInput(raw)) return null;
  const canonical = canonicalizeIpInput(raw) ?? raw;
  if (isPrivateOrLoopbackIp(canonical)) return null;
  return canonical;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ ip?: string | string[] }>;
}): Promise<Metadata> {
  const resolved = await searchParams;
  const hasRawIpParam = Boolean(
    typeof resolved.ip === 'string'
      ? resolved.ip.trim()
      : Array.isArray(resolved.ip) && resolved.ip[0]?.trim(),
  );
  const cleanIp = extractValidatedIpParam(resolved.ip);

  if (cleanIp) {
    const title = `IP Purity Lookup ${cleanIp} | IPQC`;
    const description = `Inspect IP purity score, ASN ownership, residential vs. datacenter classification, RIR registration, and 9 real-time DNSBLs for ${cleanIp}.`;
    return {
      title: { absolute: title },
      description,
      robots: { index: false, follow: true },
      alternates: {
        canonical: '/en',
      },
      openGraph: {
        type: 'website',
        locale: 'en_US',
        url: 'https://ipqc.cc/en',
        siteName: 'IPQC',
        title,
        description,
      },
      twitter: {
        card: 'summary_large_image',
        title,
        description,
      },
    };
  }

  return {
    title: { absolute: DEFAULT_TITLE },
    description: DEFAULT_DESCRIPTION,
    ...(hasRawIpParam ? { robots: { index: false, follow: true } } : {}),
    alternates: hasRawIpParam
      ? { canonical: '/en' }
      : {
          canonical: '/en',
          languages: {
            en: '/en',
            'zh-CN': '/',
            'x-default': '/',
          },
        },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      url: 'https://ipqc.cc/en',
      siteName: 'IPQC',
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
    },
    twitter: {
      card: 'summary_large_image',
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
    },
  };
}

export default async function EnHomePage({
  searchParams,
}: {
  searchParams: Promise<{ ip?: string | string[] }>;
}) {
  const resolved = await searchParams;
  const initialIp = extractValidatedIpParam(resolved.ip);

  const orderedTiers = [...SCORING_TIERS].sort((a, b) => b.min - a.min);
  const tierTableRows = orderedTiers.map((tier) => {
    const formatted = formatPurityGradeEn(tier.grade);
    const riskHi = 100 - tier.min;
    const riskLo = 100 - tier.max;
    return {
      grade: tier.grade,
      label: formatted.label,
      riskLabel: formatted.riskLabel,
      scoreRange: tier.range,
      riskRange: `${riskLo}–${riskHi}`,
      summary: formatted.summary,
    };
  });

  const jsonLdGraph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'IP Purity Check',
            item: 'https://ipqc.cc/en',
          },
        ],
      },
      {
        '@type': 'WebApplication',
        name: 'IPQC Free IP Purity Check',
        url: 'https://ipqc.cc/en',
        applicationCategory: 'NetworkApplication',
        operatingSystem: 'All',
        inLanguage: 'en',
        isAccessibleForFree: true,
        description: DEFAULT_DESCRIPTION,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
      },
      {
        '@type': 'FAQPage',
        mainEntity: EN_HOME_FAQS.map((faq) => ({
          '@type': 'Question',
          name: faq.q,
          acceptedAnswer: {
            '@type': 'Answer',
            text: faq.a,
          },
        })),
      },
    ],
  };

  return (
    <EnPageShell zhHref={initialIp ? `/?ip=${encodeURIComponent(initialIp)}` : '/'}>
      <JsonLd data={jsonLdGraph} />

      <div className="pb-12 pt-5 sm:pt-7">
        {/* Crawl-ready static Hero Headline */}
        <header className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-semibold"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              Open Rulebook · Live Multi-Feed IP Intelligence
            </span>
            <Link
              href="/en/claude"
              className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-emerald-700 underline-offset-4 hover:underline dark:text-emerald-400"
            >
              Need Claude or ChatGPT AI IP check?
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          <h1
            className="text-[24px] font-bold tracking-tight sm:text-[32px]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {initialIp
              ? `IP Purity & Network Audit: ${initialIp}`
              : 'Free IP Purity Check & Fraud Risk Audit'}
          </h1>

          <p
            className="max-w-3xl text-[14px] leading-relaxed sm:text-[15px]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            Audit any public IPv4 or IPv6 exit against residential versus datacenter ASN
            ownership, RDAP subnet delegation, native vs. broadcast RIR records, 9 real-time
            DNSBL blocklists, /24 neighbor abuse density, and live browser WebRTC, DNS, and
            IPv6 leaks—with every deduction itemized on a 0–100 public ledger.
          </p>
        </header>

        {/* Interactive Live Workbench */}
        <EnPurityWorkbench initialIp={initialIp} />

        {/* Technical Methodology & Deep-Dive SEO Guide */}
        <article
          aria-label="IP Purity Scoring Rulebook and Network Audit Guide"
          className="mt-10 space-y-8 border-t pt-8"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <nav
            aria-label="More IP tests"
            className="flex flex-wrap gap-4 text-sm font-medium text-[var(--tone-tier4)]"
          >
            <Link href="/en/ip-fraud-score" className="underline-offset-4 hover:underline">
              IP fraud score check
            </Link>
            <Link href="/en/residential-ip-check" className="underline-offset-4 hover:underline">
              Residential or datacenter?
            </Link>
            <Link href="/en/ip-blacklist-check" className="underline-offset-4 hover:underline">
              IP blacklist check
            </Link>
            <Link href="/en/ip-leak-test" className="underline-offset-4 hover:underline">
              WebRTC, DNS &amp; IPv6 leak test
            </Link>
            <Link href="/en/ipv6-test" className="underline-offset-4 hover:underline">
              IPv6 dual-stack test
            </Link>
            <Link href="/en/tiktok-ip-check" className="underline-offset-4 hover:underline">
              TikTok IP check
            </Link>
            <Link href="/en/benchmarks" className="underline-offset-4 hover:underline">
              68-IP open benchmarks
            </Link>
          </nav>

          {/* Section 1: 6-Tier Scale & Rulebook */}
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <h2
                className="text-[20px] font-bold tracking-tight sm:text-[22px]"
                style={{ color: 'var(--ink-primary)' }}
              >
                How the 0–100 IP Purity Rulebook Works
              </h2>
            </div>

            <p className="text-[14.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              Most IP reputation widgets output an opaque fraud number without explaining what
              triggered the penalty. IPQC evaluates every IPv4 or IPv6 address starting from a{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.baseScore}-point baseline</strong>{' '}
              and records an auditable score ledger only from verifiable public datasets.
              Deductions subtract points when live blocklists, subnet leasing indicators, or
              infrastructure feeds match; structural caps enforce a maximum ceiling when a
              high-severity condition exists regardless of other clean checks. If fewer than{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.minEvidenceCount}</strong>{' '}
              independent intelligence groups return usable evidence, IPQC refuses to guess and
              labels the result <strong style={{ color: 'var(--ink-primary)' }}>Insufficient Evidence</strong>.
            </p>

            <p className="text-[14.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              Alongside the 0–100 Purity Score, each report shows a complementary{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>
                IP Risk Index (100 minus Purity Score)
              </strong>{' '}
              that aligns directly with the standard 0–100{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IP fraud score</strong> and{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>IP risk score</strong> scale (0 =
              cleanest, 100 = highest risk), so teams comparing against black-box fraud scoring
              tools can read both scales side by side while auditing every single rulebook trigger.
              For example, a purity score of 85 maps to a Risk / Fraud Index of 15 (Clean tier),
              whereas a purity score of 25 maps to 75 (Critical Risk tier). Inspect scored
              reference samples in our{' '}
              <Link
                href="/en/benchmarks"
                className="font-semibold underline underline-offset-4"
                style={{ color: 'var(--ink-primary)' }}
              >
                68-IP open benchmarks
              </Link>
              . All six grade boundaries are generated directly from our public scoring engine
              configuration:
            </p>

            <div
              className="overflow-x-auto rounded-2xl border"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
                <thead>
                  <tr
                    className="border-b"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <th className="px-4 py-3 font-semibold">Purity Grade</th>
                    <th className="px-4 py-3 font-semibold">Purity Score</th>
                    <th className="px-4 py-3 font-semibold">Risk Index</th>
                    <th className="px-4 py-3 font-semibold">Risk Level</th>
                    <th className="px-4 py-3 font-semibold">Typical Signal Profile</th>
                  </tr>
                </thead>
                <tbody>
                  {tierTableRows.map((row) => (
                    <tr
                      key={row.grade}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <td className="px-4 py-3 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {row.label}
                      </td>
                      <td className="font-mono-qc px-4 py-3" style={{ color: 'var(--ink-primary)' }}>
                        {row.scoreRange}
                      </td>
                      <td className="font-mono-qc px-4 py-3" style={{ color: 'var(--ink-secondary)' }}>
                        {row.riskRange}
                      </td>
                      <td className="px-4 py-3" style={{ color: 'var(--ink-secondary)' }}>
                        {row.riskLabel}
                      </td>
                      <td className="px-4 py-3 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                        {row.summary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Section 2: Why a Clean Datacenter IP Scores 75-85 yet Hits CAPTCHAs */}
          <section className="grid gap-5 lg:grid-cols-2">
            <div
              className="space-y-3 rounded-2xl border p-5"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <h2
                className="flex items-center gap-2 text-[18px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                <Layers className="h-4.5 w-4.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                Why Clean Datacenter IPs Score ~75–85 Yet Hit CAPTCHAs
              </h2>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                A fresh virtual server from AWS, Hetzner, DigitalOcean, Vultr, or OVH regularly
                scores between 75 and 85 on IPQC. That happens because the IP has zero live
                Spamhaus or Barracuda abuse listings, clean adjacent neighbors, and consistent
                geolocation—receiving only the standard commercial hosting deduction of{' '}
                <strong style={{ color: 'var(--ink-primary)' }}>
                  {SCORING_CONSTANTS.datacenter.delta} points
                </strong>{' '}
                (or{' '}
                <strong style={{ color: 'var(--ink-primary)' }}>
                  {SCORING_CONSTANTS.dirtyVps.delta} points
                </strong>{' '}
                capped at {SCORING_CONSTANTS.dirtyVps.cap} if hosting neighbors show proxy churn).
              </p>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                However, consumer login portals, payment gateways, and anti-bot edges separate
                <em> network cleanliness</em> from <em>origin class</em>. Because automated scrapers
                run predominantly inside cloud ASNs, downstream platforms routinely present extra
                JavaScript challenges or CAPTCHAs to datacenter prefixes regardless of individual
                abuse history. IPQC surfaces both metrics independently: you see whether the IP is
                clean within its class and whether its ASN triggers non-consumer treatment.
              </p>
            </div>

            {/* Section 3: Verified Residential vs Unverified ISP vs Subleased Hosting vs Backbone */}
            <div
              className="space-y-3 rounded-2xl border p-5"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <h2
                className="flex items-center gap-2 text-[18px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                <Network className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Verified Residential vs. Subleased ISP &amp; Backbone Transit
              </h2>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                Simply labeling any ASN registered to a telecom company as &ldquo;Residential&rdquo;
                creates false confidence. Many IP brokers lease unused consumer IPv4 allocations
                and announce or reassign them for proxy infrastructure. IPQC cross-checks four
                distinct ownership tiers (also available in our standalone{' '}
                <Link
                  href="/en/residential-ip-check"
                  className="font-semibold underline underline-offset-4"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  residential vs. datacenter IP check
                </Link>
                ) before assigning a residential badge:
              </p>
              <ul className="space-y-2 text-[13.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>Verified Residential ISP (0 deduction):</strong>{' '}
                  Origin ASN matches consumer broadband records, direct RDAP registration belongs
                  to the ISP, and reverse DNS passes forward-confirmed PTR (FCrDNS) verification.
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Unverified ISP ({SCORING_CONSTANTS.ispUnverified.delta} pts):
                  </strong>{' '}
                  BGP ASN appears telecom-related, yet lacks ISP-owned FCrDNS proof or triggers
                  Spamhaus ASN-DROP safeguards against unverified residential badges.
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Subleased Hosting Block (capped at {SCORING_CONSTANTS.subleasedHosting.cap}):
                  </strong>{' '}
                  BGP points to a consumer ISP while direct RDAP <code className="font-mono-qc">inetnum</code>{' '}
                  delegation identifies a hosting provider, CDN, or curated IP-leasing entity.
                </li>
                <li>
                  <strong style={{ color: 'var(--ink-primary)' }}>
                    Tier-1 Backbone Transit ({SCORING_CONSTANTS.backboneTransit.delta} pts):
                  </strong>{' '}
                  Global carrier backbone ASNs (such as Cogent, Arelion, NTT, or Lumen) route
                  enterprise transit rather than home broadband access.
                </li>
              </ul>
            </div>
          </section>

          {/* Section 4: Native vs Broadcast RIR & /24 + DNSBL */}
          <section className="grid gap-5 lg:grid-cols-2">
            <div
              className="space-y-3 rounded-2xl border p-5"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <h2
                className="text-[18px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                Native vs. Broadcast RIR Check &amp; /24 Neighbor Reputation
              </h2>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                Every check compares authoritative allocation records from the five Regional
                Internet Registries (ARIN, RIPE NCC, APNIC, LACNIC, and AFRINIC) against live
                multi-database GeoIP feeds including DB-IP, Cloudflare Edge telemetry, and RDAP
                whois entries. When a prefix is registered in one jurisdiction and announced in
                another, IPQC marks it as a <strong style={{ color: 'var(--ink-primary)' }}>Broadcast IP</strong>{' '}
                ({SCORING_CONSTANTS.broadcastIp.delta} pts), and applies a{' '}
                <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.geoCountrySplit.delta} pt</strong>{' '}
                adjustment if major GeoIP providers disagree on country assignment.
              </p>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                Beyond single-IP lookups, anti-abuse engines frequently evaluate the surrounding
                IPv4 <code className="font-mono-qc">/24</code> subnet. IPQC queries nine live
                DNSBLs through Unbound recursive DNS (treating non-malicious dial-up policy
                notices such as Spamhaus PBL 127.0.0.10–11 as zero-penalty informational signals),
                audits <code className="font-mono-qc">/24</code> neighbor presence across public
                threat feeds (<code className="font-mono-qc">stamparm/ipsum</code>,{' '}
                <code className="font-mono-qc">bitwire</code>, and Tor exit lists), and supports
                sibling PTR sampling to reveal whether adjacent addresses share residential naming
                templates or server hostnames.
              </p>
            </div>

            {/* Section 5: Multi-Site Routing, Leak Matrix & Claude CTA */}
            <div
              className="space-y-3 rounded-2xl border p-5"
              style={{
                borderColor: 'var(--border-hairline)',
                background: 'var(--bg-paper)',
              }}
            >
              <h2
                className="text-[18px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                Multi-Site Routing, Browser Leak Matrix &amp; AI Compatibility
              </h2>
              <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                IP reputation alone cannot spot a broken routing setup. In self-check mode, IPQC
                simultaneously probes domestic, international, and AI service endpoints directly
                from your browser to detect outbound mismatches alongside four transport checks, or
                you can run a dedicated{' '}
                <Link
                  href="/en/ip-leak-test"
                  className="font-semibold underline underline-offset-4"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  WebRTC, DNS, and IPv6 leak test
                </Link>
                :
              </p>
              <ul className="space-y-1.5 text-[13.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>
                    <strong style={{ color: 'var(--ink-primary)' }}>WebRTC STUN Dual-Path Audit:</strong>{' '}
                    Separates domestic STUN probes from global STUN probes so normal split routing
                    receives 0 penalty while genuine cross-border UDP leaks are flagged immediately.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>
                    <strong style={{ color: 'var(--ink-primary)' }}>Recursive DNS &amp; IPv6 Parity:</strong>{' '}
                    Reveals which country resolves your recursive DNS queries and whether unrouted
                    IPv6 traffic bypasses your primary IPv4 exit.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>
                    <strong style={{ color: 'var(--ink-primary)' }}>Timezone &amp; Locale Drift:</strong>{' '}
                    Checks whether <code className="font-mono-qc">Intl</code> timezone and browser
                    language align with the exit country without claiming blanket evasion.
                  </span>
                </li>
              </ul>
              <div className="pt-1">
                <Link
                  href="/en/claude"
                  className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-emerald-700 underline-offset-4 hover:underline dark:text-emerald-400"
                >
                  Open the Claude &amp; AI Platform IP Risk Check (/en/claude)
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </section>

          {/* Section 5.5: Special Network Profiles & Operational Reading Guide */}
          <section
            className="space-y-3 rounded-2xl border p-5"
            style={{
              borderColor: 'var(--border-hairline)',
              background: 'var(--bg-paper)',
            }}
          >
            <h2
              className="text-[18px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              Special Network Profiles: Mobile CGNAT, Shared Relays &amp; High-Severity Feeds
            </h2>
            <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              Certain IP categories behave differently from ordinary consumer broadband or cloud
              servers and follow dedicated scoring rules. Mobile carrier gateways using Carrier-Grade
              NAT (CGNAT) share exits across thousands of handset subscribers simultaneously, so IPQC
              applies a modest <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.mobileCgnat.delta}-point</strong>{' '}
              concurrency adjustment rather than flagging them as hosting centers. Apple iCloud
              Private Relay nodes published in Apple&apos;s official egress feed receive a deterministic{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.applePrivateRelay.fixedScore}-point</strong>{' '}
              clean score because they isolate user identity by architecture without acting as open
              anonymizers, whereas shared multi-tenant tunnels carry explicit proxy indicators.
            </p>
            <p className="text-[14px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              At the severe end of the ledger, confirmed Tor exit relays trigger a{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.torExit.delta}-point</strong>{' '}
              penalty (capped at {SCORING_CONSTANTS.torExit.cap}), and BGP prefixes listed on
              Spamhaus DROP receive a{' '}
              <strong style={{ color: 'var(--ink-primary)' }}>{SCORING_CONSTANTS.spamhausDrop.delta}-point</strong>{' '}
              deduction (capped at {SCORING_CONSTANTS.spamhausDrop.cap}) because those ranges indicate
              hijacked or high-risk allocations. When auditing any connection, focus on the exact
              itemized triggers—RIR country parity, FCrDNS ownership, and /24 neighbor density—rather
              than treating any single summary score in isolation.
            </p>
          </section>

          {/* Section 6: FAQ Accordion matching JSON-LD FAQPage verbatim */}
          <section className="space-y-4">
            <h2
              className="text-[20px] font-bold tracking-tight sm:text-[22px]"
              style={{ color: 'var(--ink-primary)' }}
            >
              Frequently Asked Questions
            </h2>
            <FaqAccordion items={EN_HOME_FAQS} defaultOpenFirst />
          </section>
        </article>
      </div>
    </EnPageShell>
  );
}
