import type { Metadata } from 'next';
import Link from 'next/link';
import { EnClaudeWorkbench } from '@/components/en/EnClaudeWorkbench';
import { EnMobileSyncView } from '@/components/en/EnMobileSyncView';
import { EnPageShell } from '@/components/en/EnPageShell';
import { JsonLd } from '@/components/seo/JsonLd';
import { FaqAccordion, type FaqEntry } from '@/components/ui/FaqAccordion';
import {
  extractIpFromUserInput,
  isValidIpInput,
} from '@/components/ui/theme-tokens';
import { DUAL_ISP_FAQ_ID } from '@/lib/ai-page/view-model';
import {
  ANTHROPIC_SUPPORTED_REGIONS_URL,
  CLAUDE_PRIVACY_URL,
  CLAUDE_STATUS_URL,
  EN_CLAUDE_DISCLAIMER,
  EN_CLAUDE_GAUGE_TIERS,
} from '@/lib/en/claude-en-view';
import { AI_REGION_SNAPSHOT_DATE } from '@/lib/probes/ai-platforms';
import {
  AI_RISK_PLATFORM_WEIGHTS,
  AI_RISK_TIERS,
  subleasedHostingRule,
} from '@/lib/scoring/ai-risk-rules';

const PAGE_URL = 'https://ipqc.cc/en/claude';
const SUPPORT_CENTER_URL = 'https://support.claude.com/';
const MOBILE_TOKEN_RE = /^[a-z0-9]{6,16}$/i;
const PAGE_TITLE = 'Claude IP Check (2026) – Purity, Region & CLI Test | IPQC';
const PAGE_DESCRIPTION =
  'Free Claude IP check and Claude Code network audit: verify supported region, residential vs. datacenter ASN, 9 DNSBLs, leaks, and web vs. CLI parity.';

const W = AI_RISK_PLATFORM_WEIGHTS.claude;
const SUBLEASED_RULE = subleasedHostingRule(W);
const DESCENDING_TIERS = [...AI_RISK_TIERS]
  .sort((a, b) => b.min - a.min)
  .map((tierRule) => {
    const viewTier = EN_CLAUDE_GAUGE_TIERS.find(
      (item) => item.tier === tierRule.tier,
    );
    return {
      tier: tierRule.tier,
      range: tierRule.range,
      riskRange: tierRule.riskRange,
      label: viewTier?.badgeText ?? tierRule.tier,
      description: viewTier?.description ?? '',
    };
  });

const DIMENSION_TABLE_ROWS: ReadonlyArray<{
  dimension: string;
  layer: 'Official Policy' | 'Network-Layer Heuristic';
  triggersAndWeights: string;
  capNote: string;
}> = [
  {
    dimension: '1. Supported Region & Domain Reach',
    layer: 'Official Policy',
    triggersAndWeights: `Unsupported region (${W.regionUnsupported.delta} pts); unknown error/block on api.anthropic.com (${W.apiBlockedUnknown.delta} pts).`,
    capNote: `Capped at ${W.regionUnsupported.cap} (unsupported) / ${W.apiBlockedUnknown.cap} (API block).`,
  },
  {
    dimension: '2. IP Reputation, ASN & Blocklists',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `Tor exit (${W.torExit.delta}), Spamhaus DROP (${W.spamhausDrop.delta}), active/low DNSBL (${W.blacklistActive.delta}/${W.blacklistLow.delta}), VPN/proxy ASN (${W.vpnOrBotProxy.delta}), dirty VPS (${W.dirtyVps.delta}), backbone transit (${W.backboneTransit.delta}, no cap), clean datacenter (${W.datacenterClean.delta}), subleased dual-ISP/RIR broadcast (${SUBLEASED_RULE.delta}), neighbor/ASN pollution (${W.neighborHigh.delta}/${W.neighborMedium.delta}/${W.asnPollutionHigh.delta}).`,
    capNote: `Caps ${W.torExit.cap}–${W.datacenterClean.cap} depending on active severity (${SUBLEASED_RULE.cap} for subleased/broadcast).`,
  },
  {
    dimension: '3. Domain & CLI Routing Parity',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `Cross-country split across Anthropic domains (${W.splitRoutingCrossCountry.delta}), same-country multi-IP split (${W.splitRoutingSameCountry.delta}), browser vs. Claude Code CLI mismatch (${W.cliMismatch.delta}).`,
    capNote: `Capped at ${W.splitRoutingCrossCountry.cap} (cross-country) / ${W.cliMismatch.cap} (CLI mismatch).`,
  },
  {
    dimension: '4. Recursive DNS Alignment',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `All probes exit in unsupported region (${W.dnsLeakUnsupported.delta}); mixed overseas + restricted resolvers (${W.dnsLeakMixed.delta}, no cap); non-anycast cross-region resolver (${W.dnsLeakCrossRegion.delta}).`,
    capNote: `Capped at ${W.dnsLeakUnsupported.cap} (all restricted) / ${W.dnsLeakCrossRegion.cap} (cross-region); mixed split carries no cap.`,
  },
  {
    dimension: '5. WebRTC Public IP Leak',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `STUN/ICE exposes a different public egress IP from your browser HTTP exit (${W.webrtcGlobalLeak.delta} pts).`,
    capNote: `Capped at ${W.webrtcGlobalLeak.cap}.`,
  },
  {
    dimension: '6. IPv6 Dual-Stack Consistency',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `IPv6 exit country differs from IPv4 (${W.ipv6CrossCountry.delta}); active cross-prefix dual-stack where terminal prefers v6 (${W.ipv6ActiveDualStack.delta}).`,
    capNote: `Capped at ${W.ipv6CrossCountry.cap} on cross-country v4/v6 split.`,
  },
  {
    dimension: '7. Browser Runtime & Clock',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `Clock/timezone contradiction (${W.clockContradiction.delta}), webdriver/headless automation (${W.webdriverOrHeadless.delta}), OS platform mismatch (${W.platformConsistencyMismatch.delta}), granted geolocation mismatch (${W.geolocationGranted.delta}).`,
    capNote: `Capped at ${W.clockContradiction.cap} (clock) / ${W.webdriverOrHeadless.cap} (automation).`,
  },
  {
    dimension: '8. Timezone & System Locale',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `UTC offset >1h apart from IP timezone (${W.timezoneMismatch.delta} pts); browser language mismatch (${W.languageMismatch.delta} pts).`,
    capNote: `Combined cap ${W.maxLocaleAlignmentPenalty} pts max; 0 standalone penalty for any timezone.`,
  },
  {
    dimension: '9. 7-Day Local Exit Stability',
    layer: 'Network-Layer Heuristic',
    triggersAndWeights: `High frequency country/ASN switching (${W.hoppingHigh.delta} pts); moderate exit drift (${W.hoppingModerate.delta} pts).`,
    capNote: `Capped at ${W.hoppingHigh.cap} on rapid cross-region rotation.`,
  },
];

const EN_CLAUDE_FAQS: readonly FaqEntry[] = [
  {
    q: 'Does an 86–100 score guarantee my Claude account will remain unrestricted?',
    a: 'No. IPQC checks live transport signals—supported region, ASN type, 9 DNSBLs, WebRTC/DNS leaks, and browser-versus-CLI parity. Account standing depends independently on registration, billing, and usage.',
  },
  {
    q: 'Why does IPQC deduct points for clean datacenter, VPS, or subleased dual-ISP subnets?',
    a: `Edge filters scrutinize shared hosting ranges more strictly than carrier ASNs. Under Claude rules, clean datacenter IPs take ${W.datacenterClean.delta} pts (cap ${W.datacenterClean.cap}), noisy VPS takes ${W.dirtyVps.delta} pts (cap ${W.dirtyVps.cap}), and subleased dual-ISP or broadcast ranges take ${SUBLEASED_RULE.delta} pts (cap ${SUBLEASED_RULE.cap}).`,
  },
  {
    q: 'Why does claude.ai work in Chrome while Claude Code fails with HTTP 403 or a region error?',
    a: 'Browsers and CLI tools follow separate routing rules. Chrome may exit in a supported region while your shell connects directly without proxy variables, resolves an unrouted IPv6 prefix, or overrides the base URL. Run 3-Path Sync above to compare Browser, Claude Code CLI, and Mobile exits.',
  },
  {
    q: 'Why does the domain table mark HTTP 401 on api.anthropic.com as Reachable?',
    a: 'An unauthenticated HTTP 401 proves TLS succeeded and reached Anthropic’s API auth validator without an edge block. HTTP 403 requires checking the payload to separate Cloudflare/edge rejections from permission errors.',
  },
  {
    id: DUAL_ISP_FAQ_ID,
    q: 'What does “Dual-ISP” mean, and how does IPQC distinguish Verified Dual-ISP from subleased or broadcast IPs?',
    a: `“Dual-ISP” means both the announcing BGP ASN and direct RIR/RDAP registration belong to a broadband carrier rather than a hoster. It is not proof of home fiber and adds zero bonus points. IPQC marks “Dual-ISP Verified” only when RDAP, carrier ASN, and FCrDNS PTR align with no hosting counter-evidence; carrier ASNs leased to hosters take ${SUBLEASED_RULE.delta} pts (cap ${SUBLEASED_RULE.cap}), and RIR-vs-GeoIP country mismatches flag broadcast blocks.`,
  },
  {
    q: 'How do the WebRTC, DNS, 3-path sync, and local error matcher checks protect privacy?',
    a: 'Every diagnostic runs read-only via browser APIs or explicit one-shot terminal/QR commands you trigger. WebRTC STUN stays local, DNS observes resolver country only, Error Matcher never uploads pasted logs, and exports mask middle IP octets by default.',
  },
  {
    q: 'Does IPQC inspect my Anthropic API keys or proxy credentials?',
    a: 'Never. Probes to official Anthropic domains are unauthenticated. Read-only Claude Code terminal diagnostics inspect only whitelisted proxy variable names (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, NO_PROXY) and local loopback booleans—never secret values.',
  },
  {
    id: 'faq-basis',
    q: 'Where do IPQC’s diagnostic signals come from, and where should I check account or billing issues?',
    a: 'IPQC checks only network and browser layers via open protocols: RIR RDAP registries, forward-confirmed PTR (FCrDNS), public DNSBLs, Cloudflare cdn-cgi/trace, Anthropic’s Supported Regions Policy, and official Claude Status (updated 2026-12). Account signup, billing, device logins, and quota issues lie outside network checks—use Anthropic Support.',
  },
  {
    id: 'faq-claude-code-timezone',
    q: '[Unverified] Is it true that Claude Code inspects the Asia/Shanghai system timezone?',
    a: `Third-party commentary in July 2026 alleged an internal check on Asia/Shanghai or Chinese locale strings, unconfirmed as official Anthropic policy (status as of 2026-12). Using any mainland timezone carries 0 penalty in IPQC; only a >1-hour UTC offset mismatch against the exit IP deducts ${Math.abs(W.timezoneMismatch.delta)} pts (language ${Math.abs(W.languageMismatch.delta)} pts), capped at ${W.maxLocaleAlignmentPenalty} pts combined.`,
  },
];

const CLAUDE_JSON_LD: Record<string, unknown> = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'BreadcrumbList',
      '@id': 'https://ipqc.cc/en/claude#breadcrumb',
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
          name: 'Claude IP Check',
          item: PAGE_URL,
        },
      ],
    },
    {
      '@type': 'WebApplication',
      '@id': 'https://ipqc.cc/en/claude#app',
      name: 'IPQC Claude IP Check & Claude Code Network Audit',
      url: PAGE_URL,
      inLanguage: 'en',
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'Web, macOS, Linux, Windows',
      isAccessibleForFree: true,
      browserRequirements:
        'Requires a modern web browser with JavaScript enabled.',
      description: PAGE_DESCRIPTION,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      featureList: [
        '4-card same-score deep evidence (Cloudflare Radar human traffic ratio, RDAP Dual-ISP vs. subleased hosting, /24 neighbors, Canvas/Audio determinism)',
        '21-item checkup coverage checklist (14 automated checks, 3 CLI/mobile path syncs, 4 manual self-checks)',
        '3-path read-only exit sync across Desktop Browser, Claude Code CLI, and Mobile QR (/en/claude?m=)',
        '100% local error matcher for 403, 429 reverse triage, OAuth localhost routing, CAPTCHA, CLI, and account notices',
        'Passive exit watch with 7-day local stability timeline and JSON export',
        '9-dimension environment audit and WebRTC, recursive DNS, and IPv6 dual-stack leak tests',
      ],
      publisher: {
        '@type': 'Organization',
        '@id': 'https://ipqc.cc/#organization',
        name: 'IPQC',
        url: 'https://ipqc.cc/en',
      },
    },
    {
      '@type': 'FAQPage',
      '@id': 'https://ipqc.cc/en/claude#faq',
      mainEntity: EN_CLAUDE_FAQS.map((faq) => ({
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

interface PageProps {
  searchParams: Promise<{
    ip?: string | string[];
    rejected?: string | string[];
    m?: string | string[];
  }>;
}

function readFirstSearchParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return '';
}

export async function generateMetadata({
  searchParams,
}: PageProps): Promise<Metadata> {
  const resolved = await searchParams;
  const rawIp = readFirstSearchParam(resolved?.ip);
  const rawRejected = readFirstSearchParam(resolved?.rejected);
  const rawM = readFirstSearchParam(resolved?.m);
  const hasQueryParam = Boolean(
    rawIp ||
      rawRejected ||
      rawM ||
      resolved?.ip !== undefined ||
      resolved?.rejected !== undefined ||
      resolved?.m !== undefined,
  );

  if (hasQueryParam) {
    return {
      title: { absolute: PAGE_TITLE },
      description: PAGE_DESCRIPTION,
      robots: { index: false, follow: true },
      alternates: { canonical: '/en/claude' },
      openGraph: {
        type: 'website',
        locale: 'en_US',
        url: PAGE_URL,
        siteName: 'IPQC',
        title: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
      },
      twitter: {
        card: 'summary_large_image',
        title: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
      },
    };
  }

  return {
    title: { absolute: PAGE_TITLE },
    description: PAGE_DESCRIPTION,
    alternates: {
      canonical: '/en/claude',
      languages: {
        en: '/en/claude',
        'zh-CN': '/claude',
        'x-default': '/claude',
      },
    },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      url: PAGE_URL,
      siteName: 'IPQC',
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
    },
    twitter: {
      card: 'summary_large_image',
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
    },
  };
}

export default async function EnClaudePage({ searchParams }: PageProps) {
  const resolved = await searchParams;
  const rawM = readFirstSearchParam(resolved?.m);
  if (rawM) {
    const cleanToken = MOBILE_TOKEN_RE.test(rawM) ? rawM.toLowerCase() : '';
    return (
      <EnPageShell zhHref="/claude">
        <EnMobileSyncView token={cleanToken} />
      </EnPageShell>
    );
  }

  const rawIp = readFirstSearchParam(resolved?.ip);
  const extracted = rawIp ? extractIpFromUserInput(rawIp) : null;
  const validRejectedIp =
    extracted && isValidIpInput(extracted.ip) ? extracted.ip : null;
  const rawRejected = readFirstSearchParam(resolved?.rejected);
  const rejectedFlag = rawRejected === '1' || rawRejected === 'true';
  const rejectedLookupIp =
    validRejectedIp ?? (rawIp || rejectedFlag ? 'unsupported' : null);

  return (
    <EnPageShell zhHref="/claude">
      <JsonLd data={CLAUDE_JSON_LD} />

      <header className="qc-home !pb-2">
        <nav
          aria-label="Breadcrumb"
          className="mb-3 flex flex-wrap items-center gap-1.5 text-[12px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          <Link
            href="/en"
            className="transition-colors hover:text-[var(--ink-primary)]"
          >
            IP Purity Home
          </Link>
          <span aria-hidden="true">/</span>
          <span style={{ color: 'var(--ink-primary)' }}>Claude IP Check</span>
        </nav>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p
              className="m-0 text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--accent)' }}
            >
              Live Browser &amp; Claude Code Exit Audit
            </p>
            <h1
              className="mt-1 mb-0 text-[24px] leading-tight font-bold tracking-tight text-balance sm:text-[28px]"
              style={{ color: 'var(--ink-primary)' }}
            >
              Claude IP Check &amp; Environment Audit
            </h1>
            <p
              className="mt-1.5 mb-0 max-w-2xl text-[13.5px] leading-[1.6]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              Tests your live egress IP against Anthropic&apos;s supported regions, ASN provenance, 9 DNSBL blocklists, WebRTC and DNS alignment, and browser-versus-CLI split routing.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 text-[11.5px]">
            <a
              href="#guide"
              className="rounded-lg border px-3 py-1.5 font-medium transition-colors hover:border-[var(--border-strong)]"
              style={{
                borderColor: 'var(--border-default)',
                background: 'var(--bg-elevated)',
                color: 'var(--ink-secondary)',
              }}
            >
              Scoring &amp; Guide ↓
            </a>
          </div>
        </div>

        <p
          className="mt-3 mb-0 rounded-lg border px-3 py-2 text-[12px] leading-[1.55]"
          style={{
            borderColor: 'var(--border-hairline)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-muted)',
          }}
        >
          <strong style={{ color: 'var(--ink-secondary)' }}>Scope notice:</strong>{' '}
          {EN_CLAUDE_DISCLAIMER} Supported region reference snapshot:{' '}
          <span className="font-mono-qc">{AI_REGION_SNAPSHOT_DATE}</span> (
          <a
            href={ANTHROPIC_SUPPORTED_REGIONS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            Anthropic Supported Regions
          </a>
          ).
        </p>
      </header>

      <EnClaudeWorkbench rejectedLookupIp={rejectedLookupIp} />

      <article id="guide" className="qc-home !pt-4 !pb-16">
        <div
          className="rounded-2xl border p-5 sm:p-7"
          style={{
            borderColor: 'var(--border-default)',
            background: 'var(--bg-paper)',
          }}
        >
          <p
            className="m-0 text-[11px] font-semibold tracking-wider uppercase"
            style={{ color: 'var(--accent)' }}
          >
            Diagnostic Methodology &amp; Reference
          </p>
          <h2
            className="mt-1 mb-2 text-[20px] font-bold tracking-tight sm:text-[22px]"
            style={{ color: 'var(--ink-primary)' }}
          >
            How IPQC Audits Claude Browser and Claude Code Egress
          </h2>
          <p
            className="mt-0 mb-5 text-[13.5px] leading-[1.7]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            A green country code is only step one for{' '}
            <code className="font-mono-qc">claude.ai</code> and Claude Code. The Instrument Workbench combines a 0–100 network environment score across 9 weighted dimensions with 4-card same-score deep evidence (Cloudflare Radar human traffic ratio, RDAP Dual-ISP verification, <code className="font-mono-qc">/24</code> neighbors, and Canvas/Audio determinism), a 21-item checkup coverage checklist, and 3-path read-only parity verification across Desktop Browser, Claude Code CLI, and Mobile App.
          </p>

          {/* Table 1: 5-Tier Risk Scale */}
          <h3
            className="mt-6 mb-2 text-[16px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            Claude Environment Score Tiers (0–100 Scale)
          </h3>
          <div
            className="overflow-x-auto rounded-xl border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
            }}
          >
            <table className="w-full min-w-[540px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    borderColor: 'var(--border-default)',
                    color: 'var(--ink-muted)',
                  }}
                >
                  <th className="px-3.5 py-2.5 font-semibold">Score Band</th>
                  <th className="px-3.5 py-2.5 font-semibold">Risk Index</th>
                  <th className="px-3.5 py-2.5 font-semibold">Tier Label</th>
                  <th className="px-3.5 py-2.5 font-semibold">Operational Summary</th>
                </tr>
              </thead>
              <tbody>
                {DESCENDING_TIERS.map((row) => (
                  <tr
                    key={row.tier}
                    className="border-b last:border-b-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td
                      className="font-mono-qc px-3.5 py-2.5 font-semibold tabular-nums"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {row.range}
                    </td>
                    <td
                      className="font-mono-qc px-3.5 py-2.5 tabular-nums"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {row.riskRange}
                    </td>
                    <td
                      className="px-3.5 py-2.5 font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {row.label}
                    </td>
                    <td
                      className="px-3.5 py-2.5 leading-[1.55]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {row.description}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Table 2: 9-Dimension Audit Matrix */}
          <h3
            className="mt-7 mb-2 text-[16px] font-bold"
            style={{ color: 'var(--ink-primary)' }}
          >
            9 Audit Dimensions, Deductions &amp; Hard Caps
          </h3>
          <p
            className="mt-0 mb-3 text-[13px] leading-[1.6]"
            style={{ color: 'var(--ink-secondary)' }}
          >
            Notice the clear boundary between <strong>Official Policy</strong> (published Anthropic region rules and direct endpoint reachability) and <strong>Network-Layer Heuristics</strong> (IPQC&apos;s empirical risk scoring). Hard caps keep severe triggers—such as an unsupported region—from being masked by clean DNS or browser checks.
          </p>
          <div
            className="overflow-x-auto rounded-xl border"
            style={{
              borderColor: 'var(--border-default)',
              background: 'var(--bg-elevated)',
            }}
          >
            <table className="w-full min-w-[640px] border-collapse text-left text-[12.5px]">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    borderColor: 'var(--border-default)',
                    color: 'var(--ink-muted)',
                  }}
                >
                  <th className="px-3.5 py-2.5 font-semibold">Dimension</th>
                  <th className="px-3.5 py-2.5 font-semibold">Basis</th>
                  <th className="px-3.5 py-2.5 font-semibold">Triggers &amp; Deductions</th>
                  <th className="px-3.5 py-2.5 font-semibold">Ceiling Cap</th>
                </tr>
              </thead>
              <tbody>
                {DIMENSION_TABLE_ROWS.map((row) => (
                  <tr
                    key={row.dimension}
                    className="border-b align-top last:border-b-0"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <td
                      className="px-3.5 py-2.5 font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {row.dimension}
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <span
                        className="inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold"
                        style={{
                          background:
                            row.layer === 'Official Policy'
                              ? 'var(--tone-tier4-bg)'
                              : 'var(--bg-paper)',
                          color:
                            row.layer === 'Official Policy'
                              ? 'var(--tone-tier4)'
                              : 'var(--ink-secondary)',
                          border: '1px solid var(--border-default)',
                        }}
                      >
                        {row.layer}
                      </span>
                    </td>
                    <td
                      className="px-3.5 py-2.5 leading-[1.55]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {row.triggersAndWeights}
                    </td>
                    <td
                      className="font-mono-qc px-3.5 py-2.5 text-[11.5px] leading-[1.5]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {row.capNote}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Deep-Dive Guide Sections */}
          <div
            className="mt-8 space-y-6 border-t pt-6 text-[13.5px] leading-[1.72]"
            style={{
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)',
            }}
          >
            <section>
              <h3
                className="mt-0 mb-2 text-[16.5px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                1. Same-Score Deep Evidence: Radar Human Traffic, RDAP Dual-ISP, /24 Neighbors &amp; Render Determinism
              </h3>
              <p className="mt-0 mb-2.5">
                Two IPs can share an identical score yet behave differently at the edge. IPQC pairs the 0–100 gauge with four evidence cards: Cloudflare Radar 30-day ASN human traffic ratio, RIR RDAP Dual-ISP vs. subleased hosting or broadcast status, <code className="font-mono-qc">/24</code> neighbor abuse flags, and double-render Canvas/Audio determinism.
              </p>
              <p className="m-0">
                Clean cloud VMs carry hosting penalties ({W.datacenterClean.delta} pts, cap {W.datacenterClean.cap}) and noisy VPS subnets incur {W.dirtyVps.delta} pts (cap {W.dirtyVps.cap}). When RDAP direct registrant, BGP origin, and GeoIP feeds diverge, IPQC flags subleased/broadcast blocks ({SUBLEASED_RULE.delta} pts, cap {SUBLEASED_RULE.cap})—see{' '}
                <a href={`#${DUAL_ISP_FAQ_ID}`} className="underline underline-offset-2">
                  Dual-ISP verification criteria
                </a>
                . To inspect an IP&apos;s RDAP allocation and FCrDNS PTR directly, open the{' '}
                <Link href="/en/residential-ip-check" className="underline underline-offset-2">
                  residential IP check
                </Link>
                , or inspect how scoring rules behave across reference ASNs in the{' '}
                <Link href="/en/benchmarks" className="underline underline-offset-2">
                  68-IP open benchmarks
                </Link>
                .
              </p>
            </section>

            <section>
              <h3
                className="mt-0 mb-2 text-[16.5px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                2. 3-Path Read-Only Parity Check: Browser, Claude Code CLI &amp; Mobile App
              </h3>
              <p className="mt-0 mb-2.5">
                Often <code className="font-mono-qc">claude.ai</code> loads in Chrome while Claude Code returns HTTP 403 or region errors. Browsers follow OS or PAC rules, whereas CLI binaries obey shell proxy variables (<code className="font-mono-qc">HTTP_PROXY</code>, <code className="font-mono-qc">HTTPS_PROXY</code>, <code className="font-mono-qc">ALL_PROXY</code>, <code className="font-mono-qc">NO_PROXY</code>), and mobile clients may route per app.
              </p>
              <p className="m-0">
                3-Path Sync compares Browser, Claude Code CLI, and Mobile QR side by side (updating the 21-item coverage checklist without mutating your score) and flags terminal exit splits ({W.cliMismatch.delta} pts, cap {W.cliMismatch.cap}). For 429 limits, OAuth <code className="font-mono-qc">localhost</code>/<code className="font-mono-qc">127.0.0.1</code> callbacks, or account notices, Error Matcher separates quota and loopback layers locally.
              </p>
            </section>

            <section>
              <h3
                className="mt-0 mb-2 text-[16.5px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                3. Interpreting <code className="font-mono-qc">api.anthropic.com</code> HTTP 401 vs. 403 &amp; Network-Layer Risk Signals
              </h3>
              <p className="mt-0 mb-2.5">
                IPQC runs unauthenticated probes to <code className="font-mono-qc">claude.ai</code>, <code className="font-mono-qc">api.anthropic.com</code>, <code className="font-mono-qc">platform.claude.com</code>, and <code className="font-mono-qc">console.anthropic.com</code>, reading <code className="font-mono-qc">cdn-cgi/trace</code> and HTTP status. HTTP 401 on <code className="font-mono-qc">api.anthropic.com</code> is a clean reachability pass: traffic cleared the edge and reached the token validator.
              </p>
              <p className="m-0">
                HTTP 403 does not automatically indicate an ASN ban; inspect response headers and body to distinguish Cloudflare challenges, region blocks, or permission errors. Check incidents on{' '}
                <a
                  href={CLAUDE_STATUS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  status.claude.com
                </a>
                , location policy on{' '}
                <a
                  href={CLAUDE_PRIVACY_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  privacy.claude.com
                </a>
                , or{' '}
                <a
                  href={SUPPORT_CENTER_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2"
                >
                  support.claude.com
                </a>
                .
              </p>
            </section>

            <section>
              <h3
                className="mt-0 mb-2 text-[16.5px] font-bold"
                style={{ color: 'var(--ink-primary)' }}
              >
                4. Timezone, System Locale &amp; Split-Tunnel STUN (and Why Bilingual Setups Are Capped at ≤{W.maxLocaleAlignmentPenalty} pts)
              </h3>
              <p className="mt-0 mb-2.5">
                Transport leaks outweigh OS localization. Foreign WebRTC STUN candidates ({W.webrtcGlobalLeak.delta} pts, cap {W.webrtcGlobalLeak.cap}) or unsupported-region recursive DNS ({W.dnsLeakUnsupported.delta} pts, cap {W.dnsLeakUnsupported.cap}) contradict your apparent browser exit. Isolate STUN candidates, recursive DNS resolvers, and IPv6 dual-stack routing with the dedicated{' '}
                <Link href="/en/ip-leak-test" className="underline underline-offset-2">
                  WebRTC, DNS, and IPv6 leak test
                </Link>
                .
              </p>
              <p className="m-0">
                Because developers routinely travel and use bilingual setups, timezone offset gaps beyond one hour ({W.timezoneMismatch.delta} pts) and browser language mismatches ({W.languageMismatch.delta} pts) are strictly capped at {W.maxLocaleAlignmentPenalty} points combined, with 0 standalone penalty for any timezone.
              </p>
            </section>
          </div>

          {/* 9 FAQs */}
          <div
            id="faq"
            className="mt-8 border-t pt-6"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <h3
              className="mt-0 mb-3 text-[17px] font-bold"
              style={{ color: 'var(--ink-primary)' }}
            >
              Frequently Asked Questions
            </h3>
            <FaqAccordion items={[...EN_CLAUDE_FAQS]} />
            <p
              className="mt-3 mb-0 text-[11.5px] leading-[1.6]"
              style={{ color: 'var(--ink-muted)' }}
            >
              Official references &amp; public data sources (updated 2026-12):{' '}
              <a
                href={ANTHROPIC_SUPPORTED_REGIONS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Anthropic Supported Regions
              </a>
              {' · '}
              <a
                href={CLAUDE_STATUS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Claude Status
              </a>
              {' · '}
              <a
                href={SUPPORT_CENTER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Anthropic Support
              </a>
              . External references cited in the timezone FAQ above (unverified community commentary vs. official changelog):{' '}
              <a
                href="https://the-decoder.com/hidden-code-in-claude-code-secretly-flagged-chinese-users/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                the-decoder (2026-07-01)
              </a>
              {' · '}
              <a
                href="https://aiweekly.co/node/4924"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                aiweekly (2026-07-01)
              </a>
              {' · '}
              <a
                href="https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Claude Code CHANGELOG.md
              </a>
              .
            </p>
          </div>
        </div>
      </article>
    </EnPageShell>
  );
}
