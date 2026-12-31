import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ZhTikTokPage from '@/app/tiktok-ip-check/page';
import EnTikTokPage from '@/app/en/tiktok-ip-check/page';
import { ToolPage } from '@/components/tools/ToolPage';
import { TikTokEvidence } from '@/components/tools/TikTokEvidence';
import { TikTokIdentity } from '@/components/tools/TikTokIdentity';
import { TikTokNextSteps, type SymptomKey } from '@/components/tools/TikTokNextSteps';
import { isDesktopNonTouchPointer, TikTokWorkbench } from '@/components/tools/TikTokWorkbench';
import {
  buildLookupScanState,
  buildRedactedMarkdownReceipt,
  countPblNotices,
  evaluateBlacklistTone,
  evaluateEnvIntegrityTone,
  evaluateMarketMatch,
  formatCompactOrg,
  formatNeighborFact,
  formatNeighborSummary,
  maskCidr24,
} from '@/components/tools/tiktok-view';
import {
  formatNextSteps,
  formatVerdictAndPrimaryAction,
  formatZoneSummaryLine,
} from '@/components/tools/tiktok-copy';
import { evaluateDnsResolvers } from '@/lib/probes/dns';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { evaluateWebRtcCandidates } from '@/lib/probes/webrtc';
import { formatDisplayIp } from '@/components/ui/theme-tokens';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { buildEnPurityView } from '@/lib/en/purity-en-view';
import { buildPurityView } from '@/lib/purity/view-model';
import { assessTikTok } from '@/lib/tiktok/assessment';
import { checkResidential, summarizeLists } from '@/lib/tools/address';
import type { EgressReport, IpReport, ResidentialEvaluationResult } from '@/types/ipqc';

const useIpqcScanSpy = vi.fn((..._args: unknown[]) => ({
  state: {
    phase: 'idle',
    mode: 'self',
    targetIp: null,
    progress: 0,
    whoami: null,
    ipReport: null,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: '',
    historyDiff: null,
    feedbackToken: null,
    startedAt: null,
    completedAt: null,
  },
  restoredFromCache: false,
  rescan: vi.fn(),
  startSelfScan: vi.fn(),
}));

vi.mock('@/lib/probes/use-ipqc-scan', () => ({
  useIpqcScan: (...args: unknown[]) => useIpqcScanSpy(...args),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/tiktok-ip-check',
}));

const CJK_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
const FORBIDDEN_VERSION_RE = /\bv1\.\d+\b|\bai-v\d+\b/i;
const FORBIDDEN_CLIENT_RE =
  /\b(clash|sing-box|v2ray|xray|shadowrocket|surge|loon|quantumult|hysteria|tuic|mihomo)\b/i;
const FORBIDDEN_PROMISE_RE = /保证不封|保活|能用/;
const FORBIDDEN_AD_RE = /\b(?:ad-free|no-ads|no ads)\b/i;

function extractMainVisibleText(html: string): string {
  const main = html.split('<main')[1]?.split('</main>')[0] ?? html;
  return main
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ');
}

function countZhChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length;
}

function countEnWords(text: string): number {
  return (text.match(/[A-Za-z0-9'-]+/g) || []).length;
}

function makePrivateTestReport(ip = '203.0.113.42'): IpReport {
  return {
    ip,
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-31T00:00:00.000Z',
    cacheStatus: 'miss',
    asn: {
      asn: 64500,
      org: `Example Hosting ${ip}`,
      handle: 'EX-TEST',
      description: 'Test range',
      countryCode: 'US',
      source: 'test',
    },
    geo: {
      primary: {
        countryCode: 'US',
        countryName: 'United States',
        region: 'California',
        city: 'Los Angeles',
        latitude: null,
        longitude: null,
        timezone: 'America/Los_Angeles',
        isp: 'Example Hosting',
        org: 'Example Hosting',
        source: 'test',
      },
      sources: [],
      sourceCount: 2,
      hasDiscrepancy: false,
      discrepancyLevel: 'none',
      discrepancyNote: '',
    },
    ipType: 'datacenter',
    ipTypeLabel: '机房/数据中心网络',
    ipTypeReason: 'test',
    ipTypeReasonCode: 'datacenter_network',
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: 'test',
      source: 'test',
    },
    flags: {
      isDatacenter: true,
      isProxy: false,
      isVpn: false,
      isTor: false,
      isWarp: false,
      isAbuser: false,
      isResidentialProxy: false,
      isMobile: false,
      isSubleased: false,
      isAppleRelay: false,
      isRelay: false,
      ipsumHits: 0,
      inBitwire: false,
      inSpamhausDrop: false,
      inSpamhausDropOffline: false,
      inAsnDrop: false,
      isBotProxy: false,
      avastel1d: false,
      infrastructureKind: null,
      cloudProvider: null,
      effectiveDnsblHits: [],
    },
    subleaseInfo: {
      status: 'unknown',
      label: 'unknown',
      detail: '',
      source: 'test',
    },
    registry: {
      status: 'unavailable',
      handle: null,
      name: null,
      country: null,
      description: null,
      remarks: [],
      source: 'test',
    },
    ptr: {
      status: 'missing',
      hostname: null,
      badges: [],
      source: 'test',
    },
    neighbor: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 3,
      highConfidenceCount: 1,
      ratio: 0.01,
      level: 'low',
      summary: '',
      source: 'test',
    },
    dnsblResults: [
      { zoneId: 'barracuda', name: 'b.barracudacentral.org', category: 'attack', status: 'clean' },
      { zoneId: 'spamcop', name: 'bl.spamcop.net', category: 'attack', status: 'clean' },
    ],
    signals: [],
    score: {
      value: 85,
      grade: 'clean',
      label: '纯净',
      shortLabel: '纯净',
      riskLabel: '低风险',
      verdict: '干净',
      evidenceCount: 3,
      insufficientEvidence: false,
      appliedCap: null,
      breakdown: [
        {
          id: 'datacenter_type',
          label: `机房段 ${ip}`,
          reason: 'datacenter',
          source: 'ipverse',
          delta: -15,
          severity: 'medium',
          category: 'type',
        },
      ],
    },
    dataFreshness: {
      degraded: false,
      sources: [],
    },
    asnTraffic: null,
  } as unknown as IpReport;
}

function makeCleanLocal(mainIp: string) {
  const egress: EgressReport = {
    ipv4: mainIp,
    ipv6: null,
    hasIpv6: false,
    chinaIp: null,
    splitRoutingDetected: false,
    uniqueIps: [mainIp],
    summary: '',
    endpoints: [
      { id: 'ipify_dual', name: 'ipify dual', url: 'https://api64.ipify.org', reachable: true, latencyMs: 90, ip: mainIp, group: 'international' },
      { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/robots.txt', reachable: true, latencyMs: 120, group: 'international' },
    ],
  } as unknown as EgressReport;
  const webrtc = evaluateWebRtcCandidates(
    [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: [mainIp], status: 'ok', latencyMs: 80 }],
    { httpExitIps: [mainIp], primaryCountry: 'US', chinaIp: null },
  );
  const dns = evaluateDnsResolvers(
    [{ ip: '172.217.34.1', country: 'US', isp: 'Google LLC', source: 'bash.ws' }],
    { exitCountry: 'US', latencyMs: 100 },
  );
  const split = assessSplitRouting({ mainIp, mainCountry: 'US', webrtc, egress });
  return {
    egress,
    webrtc,
    dns,
    environment: { items: [] } as never,
    split,
    fp: {
      locale: { timezone: 'America/Los_Angeles', languages: ['en-US'], dateOffsetMinutes: 480, intlOffsetMinutes: 480 },
      browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' as const },
      integrity: { iframeTamperDetected: false },
    },
    fpState: 'done' as const,
    scanDone: true,
  };
}

function makeCleanResidentialReport(): { report: IpReport; residential: ResidentialEvaluationResult } {
  const base = makePrivateTestReport('198.51.100.10');
  const report: IpReport = {
    ...base,
    asn: { ...base.asn, asn: 7922, org: 'Comcast Cable' },
    ipType: 'residential',
    ipTypeReasonCode: 'residential_network',
    flags: {
      ...base.flags,
      isDatacenter: false,
      inBitwire: false,
      inSpamhausDrop: false,
      inSpamhausDropOffline: false,
      inAsnDrop: false,
      ipsumHits: 0,
    },
    subleaseInfo: { status: 'native_isp', label: 'native_isp', asnOrg: 'Comcast', registrantOrg: 'Comcast', evidence: '' },
    registry: {
      registry: 'arin',
      status: 'ok',
      handle: 'COMCAST',
      name: 'Comcast Residential Broadband',
      rawType: 'DIRECT ALLOCATION',
      rdapStatus: ['active'],
      range: null,
      directRegistrant: { name: 'Comcast Cable', handle: 'COMCAST', source: 'rdap' },
      curatedMatch: null,
      keywordTags: { hosting: [], access: ['broadband'], static: [] },
      rwhoisHint: false,
      officialUrl: '',
    },
    ptr: {
      status: 'found',
      hostname: 'c-198-51-100-10.hsd1.ca.comcast.net',
      forwardConfirmed: true,
      ownershipVerified: true,
      source: 'dns',
    },
    neighbor: { cidr24: '198.51.100.0/24', flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'clean', summary: '', source: 'offline' },
    dataFreshness: { degraded: false, offlineBuiltAt: '2026-12-10T10:47:45.597Z', sources: [] },
    score: { ...base.score, value: 100, grade: 'pure', evidenceCount: 6, breakdown: [] },
  } as unknown as IpReport;
  const residential = checkResidential(report);
  expect(residential.verdict).toBe('真住宅');
  return { report, residential };
}

function renderMountedStack({
  report,
  en,
  maskIp,
  phase = 'ready',
  errorText = '',
  evidenceOpen = true,
  billOpen = true,
  localOpen = false,
  isLookup = true,
  overrideMeta,
  residentialOverride,
  marketKind = isLookup ? 'none' : 'auto',
  manualCountry = 'JP',
  checkingRdap = false,
  rdapSupported = true,
  registryNeedsRdap = false,
  fpPending = false,
  webdriver = false,
  symptom,
  localOverride,
}: {
  report: IpReport | null;
  en: boolean;
  maskIp: boolean;
  phase?: 'loading' | 'ready' | 'error';
  errorText?: string;
  evidenceOpen?: boolean;
  billOpen?: boolean;
  localOpen?: boolean;
  isLookup?: boolean;
  overrideMeta?: string;
  residentialOverride?: ResidentialEvaluationResult;
  marketKind?: 'none' | 'auto' | 'seller' | 'manual';
  manualCountry?: string;
  checkingRdap?: boolean;
  rdapSupported?: boolean;
  registryNeedsRdap?: boolean;
  fpPending?: boolean;
  webdriver?: boolean;
  symptom?: SymptomKey | null;
  localOverride?: ReturnType<typeof makeCleanLocal>;
}) {
  const baseState = report ? buildLookupScanState(report) : buildLookupScanState(makePrivateTestReport());
  const scanState = isLookup ? baseState : { ...baseState, mode: 'self' as const, targetIp: null };
  const zhView = !en && report ? buildPurityView(scanState, report, { maskIp }) : null;
  const enView = en && report ? buildEnPurityView(scanState, report, { maskIp }) : null;
  if (overrideMeta && zhView && zhView.exits.length > 0) {
    zhView.exits[0] = { ...zhView.exits[0], meta: overrideMeta, note: overrideMeta };
  }
  if (overrideMeta && enView && enView.exits.length > 0) {
    enView.exits[0] = { ...enView.exits[0], note: overrideMeta };
  }
  const residentialResult = residentialOverride ?? (report ? checkResidential(report) : null);
  const dualIsp = classifyDualIsp(report);
  const lists = report ? summarizeLists(report, en) : null;
  const pblCount = report && lists ? countPblNotices(report, lists) : 0;
  const atMs = Date.parse('2026-12-31T00:00:00.000Z');
  const localObj = report
    ? localOverride ??
      (() => {
        const l = makeCleanLocal(report.ip);
        if (fpPending) return { ...l, fpState: 'pending' as const };
        if (webdriver) {
          return {
            ...l,
            fp: {
              ...l.fp,
              browserSignals: { ...l.fp.browserSignals, webdriver: true },
            },
          };
        }
        return l;
      })()
    : null;
  const assessment =
    report && residentialResult && lists
      ? isLookup
        ? assessTikTok({
            mode: 'lookup',
            report,
            residential: residentialResult,
            dual: dualIsp,
            lists,
            pblCount,
            atMs,
            rdap: checkingRdap ? 'pending' : 'idle',
            market: marketKind === 'manual' ? { kind: 'manual', country: manualCountry } : { kind: 'none' },
          })
        : assessTikTok({
            mode: 'self',
            report,
            residential: residentialResult,
            dual: dualIsp,
            lists,
            pblCount,
            atMs,
            rdap: checkingRdap ? 'pending' : 'idle',
            market:
              marketKind === 'seller'
                ? { kind: 'seller' }
                : marketKind === 'manual'
                  ? { kind: 'manual', country: manualCountry }
                  : { kind: 'auto' },
            local: localObj!,
          })
      : null;

  const locCompact = report ? `${report.geo.primary.countryCode} · AS${report.asn.asn}` : null;
  const locTitle = report ? formatCompactOrg(report.asn.org, en, maskIp, 26) : null;

  const idHtml = renderToStaticMarkup(
    createElement(TikTokIdentity, {
      en,
      mounted: true,
      phase,
      scanComplete: phase !== 'loading' && !fpPending,
      isLookup,
      report,
      residentialResult,
      dualIsp,
      lists,
      pblCount,
      assessment,
      rdapSupported,
      registryNeedsRdap,
      checkingRdap,
      atMs,
      runKey: report ? `tk:test:${report.ip}` : null,
      displayIp: report ? formatDisplayIp(report.ip, maskIp) : null,
      locCompact,
      locTitle,
      maskIp,
      errorText,
      copiedMd: false,
      tiktokEp: undefined,
      probesRunning: fpPending,
      onCompareScores: () => {},
      onRetry: () => {},
      onPrimaryAction: () => {},
      onJumpAnchor: () => {},
    }),
  );

  const nextHtml = assessment
    ? renderToStaticMarkup(
        createElement(TikTokNextSteps, {
          en,
          mounted: true,
          assessment,
          rdapSupported,
          registryNeedsRdap,
          checkingRdap,
          expanded: false,
          symptom,
          onToggleExpand: () => {},
          onAction: () => {},
          onSelectSeller: () => {},
        }),
      )
    : '';

  const evHtml = renderToStaticMarkup(
    createElement(TikTokEvidence, {
      en,
      mounted: true,
      isLookup,
      probesRunning: fpPending,
      report,
      zhView,
      enView,
      lists,
      pblCount,
      assessment,
      maskIp,
      residentialResult,
      dualIsp,
      needsRdap: registryNeedsRdap,
      rdapSupported,
      checkingRdap,
      onVerifyRdap: () => {},
      onLookupIp: () => {},
      webrtcData: null,
      dnsData: null,
      tiktokEp: undefined,
      browserTz: null,
      browserLang: null,
      clockSevere: false,
      clockDeltaMinutes: null,
      browserSignals: null,
      tamperDetected: false,
      tamperNotes: [],
      fpSnapshot: null,
      fpFailed: false,
      localOpen,
      onToggleLocal: () => {},
      evidenceOpen,
      onToggleEvidence: () => {},
      billOpen,
      onToggleBill: () => {},
    }),
  );

  return { idHtml, nextHtml, evHtml, fullHtml: `${idHtml}\n${nextHtml}\n${evHtml}`, zhView, enView, residentialResult, dualIsp, assessment };
}

describe('TikTokWorkbench v3 SSR rendering & isolation', () => {
  it('renders strictly empty SSR skeleton without placeholder copy when unmounted', () => {
    useIpqcScanSpy.mockClear();
    const html = renderToStaticMarkup(
      createElement(TikTokWorkbench, { id: 'tiktok-ip-check', initial: null }),
    );
    expect(html).toContain('aria-hidden="true"');
    const skSection = html.match(/<section[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(skSection).not.toBe('');
    expect(skSection.replace(/<[^>]+>/g, '').trim()).toBe('');
    expect(html).not.toContain('ipsteady.com');
    expect(useIpqcScanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        autoStart: true,
        scanOptions: { skipAi: true, egressProfile: 'home' },
      }),
    );
  });

  it('keeps English mode strictly zero-CJK and never mounts IpsteadyPromo', () => {
    for (const initial of [null, '52.95.110.1']) {
      const html = renderToStaticMarkup(
        createElement(TikTokWorkbench, { id: 'en/tiktok-ip-check', initial }),
      );
      expect(html).not.toMatch(CJK_RE);
      expect(html).not.toContain('ipsteady');
    }
  });

  it('isolates Lookup mode by disabling autoStart and omitting Self-mode copy button & local blocks', () => {
    useIpqcScanSpy.mockClear();
    const zhHtml = renderToStaticMarkup(
      createElement(TikTokWorkbench, { id: 'tiktok-ip-check', initial: '52.95.110.1' }),
    );
    expect(useIpqcScanSpy).toHaveBeenCalledWith(
      expect.objectContaining({ autoStart: false }),
    );
    expect(zhHtml).toContain('指定 IP 验货 · 不含本机探针');
    expect(zhHtml).not.toContain('aria-label="本机证据"');
    expect(zhHtml).not.toContain('ipsteady.com');
    expect(zhHtml).not.toContain('复制脱敏单');

    const enHtml = renderToStaticMarkup(
      createElement(TikTokWorkbench, { id: 'en/tiktok-ip-check', initial: '52.95.110.1' }),
    );
    expect(enHtml).toContain('Lookup mode: local probes off');
    expect(enHtml).not.toContain('Local evidence');
    expect(enHtml).not.toMatch(CJK_RE);
    expect(enHtml).not.toContain('ipsteady');
  });

  it('keeps full-route SSR counts (EN <= 915 words, ZH >= 1100 chars), JSON-LD, FAQ, and zero forbidden text', async () => {
    for (const ip of [undefined, '52.95.110.1', 'invalid-input']) {
      const zhEl = await ZhTikTokPage({ searchParams: Promise.resolve(ip ? { ip } : {}) });
      const zhHtml = renderToStaticMarkup(zhEl);
      expect(countZhChars(extractMainVisibleText(zhHtml))).toBeGreaterThanOrEqual(1100);
      expect(zhHtml).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(zhHtml).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(zhHtml).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(zhHtml).not.toMatch(FORBIDDEN_AD_RE);
      expect(zhHtml).not.toContain('aside');
      expect(zhHtml.match(/data-tool-faq=/g)).toHaveLength(5);
      const zhSchemas = [...zhHtml.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map((m) => JSON.parse(m[1]));
      expect(zhSchemas.find((x) => x['@type'] === 'FAQPage')?.mainEntity).toHaveLength(6);

      const enEl = await EnTikTokPage({ searchParams: Promise.resolve(ip ? { ip } : {}) });
      const enHtml = renderToStaticMarkup(enEl);
      const enMainHtml = enHtml.split('<main')[1]?.split('</main>')[0] ?? enHtml;
      const enWords = countEnWords(extractMainVisibleText(enHtml));
      expect(enWords).toBeGreaterThanOrEqual(700);
      expect(enWords).toBeLessThanOrEqual(915);
      expect(enMainHtml).not.toMatch(CJK_RE);
      expect(enHtml).not.toMatch(FORBIDDEN_VERSION_RE);
      expect(enHtml).not.toMatch(FORBIDDEN_CLIENT_RE);
      expect(enHtml).not.toMatch(FORBIDDEN_PROMISE_RE);
      expect(enHtml).not.toMatch(FORBIDDEN_AD_RE);
      expect(enHtml.match(/data-tool-faq=/g)).toHaveLength(5);
      const enSchemas = [...enHtml.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map((m) => JSON.parse(m[1]));
      expect(enSchemas.find((x) => x['@type'] === 'FAQPage')?.mainEntity).toHaveLength(6);
    }
  });

  it('preserves default sidebar layout and <aside> for existing tool pages', () => {
    const html = renderToStaticMarkup(
      createElement(ToolPage, {
        id: 'residential-ip-check',
        children: createElement('div', { id: 'tool-body' }),
      }),
    );
    expect(html).toContain('<aside');
    expect(html).toContain('columns');
  });

  it('keeps weak-evidence tone helpers conservative', () => {
    expect(evaluateBlacklistTone({ abuseListed: 0, answered: 0, policyNoticeCount: 0, offlineHits: 0 })).toBe('neutral');
    expect(evaluateBlacklistTone({ abuseListed: 0, answered: 3, policyNoticeCount: 1, offlineHits: 0 })).toBe('neutral');
    expect(evaluateBlacklistTone({ abuseListed: 0, answered: 3, policyNoticeCount: 0, offlineHits: 0 })).toBe('ok');
    expect(
      evaluateEnvIntegrityTone({ loaded: false, failed: true, clockSevere: false, webdriver: false, headlessCount: 0, platformMismatch: false, tamperDetected: false }).tone,
    ).toBe('neutral');
    expect(maskCidr24('203.0.113.0/24', true)).toBe('203.0.***.0/24');
  });
});

describe('TikTok v3 mounted regressions (P0-01, P1-01..P1-04, dual ledger, receipt, canStop)', () => {
  it('P0-01: masks injected IPv4, compressed IPv6, and /24 when maskIp=true and always in receipt', () => {
    const rawV4 = '203.0.113.42';
    const rawV6 = '2001:db8:abcd::42';
    const rawCidr = '203.0.113.0/24';
    const base = makePrivateTestReport(rawV4);
    const report: IpReport = {
      ...base,
      asn: { ...base.asn, org: `Example Hosting ${rawV4} ${rawV6} ${rawCidr}` },
      score: {
        ...base.score,
        value: 70,
        appliedCap: { cap: 70, reason: `Cap near ${rawV4} ${rawV6} ${rawCidr}`, source: `rule ${rawV4}` },
        breakdown: [
          { id: 'datacenter_type', label: `机房段 ${rawV4} ${rawV6}`, reason: `near ${rawCidr}`, source: `feed ${rawV4} ${rawV6}`, delta: -15, severity: 'medium', category: 'type' },
        ],
      },
    };
    const errorText = `Upstream failed for ${rawV4} ${rawV6} ${rawCidr}`;

    for (const en of [false, true]) {
      const masked = renderMountedStack({
        report,
        en,
        maskIp: true,
        isLookup: false,
        errorText,
        localOpen: true,
        overrideMeta: `Node ${rawV4} ${rawV6} ${rawCidr}`,
      });
      expect(masked.fullHtml).not.toContain(rawV4);
      expect(masked.fullHtml).not.toContain(rawV6);
      expect(masked.fullHtml).not.toContain(rawCidr);
      // P0-01: no reconstructible 3-octet IPv4 prefix may appear after masking+truncating org
      expect(masked.fullHtml).not.toContain('203.0.113');
      expect(formatCompactOrg(`Example Hosting ${rawV4}`, en, true, 26)).not.toContain('203.0.113');
      expect(formatCompactOrg(`ExampleHost${rawV4}`, en, true, 26)).not.toContain('203.0.113');
      expect(formatCompactOrg(`Example Hosting ${rawCidr}`, en, true, 26)).not.toContain('203.0.113');

      const errMasked = renderMountedStack({ report: null, en, maskIp: true, phase: 'error', errorText });
      expect(errMasked.idHtml).not.toContain(rawV4);
      expect(errMasked.idHtml).not.toContain(rawV6);
      expect(errMasked.idHtml).not.toContain(rawCidr);

      const receipt = buildRedactedMarkdownReceipt({
        report,
        en,
        isLookup: false,
        targetMarket: 'US',
        residentialResult: masked.residentialResult!,
        dualIsp: masked.dualIsp,
        enView: masked.enView,
        assessment: masked.assessment,
        exportedAt: '2026-12-31T00:05:00.000Z',
      });
      expect(receipt).not.toContain(rawV4);
      expect(receipt).not.toContain(rawV6);
      expect(receipt).not.toContain(rawCidr);
      // Self receipt never leaks raw browser timezone or STUN details
      expect(receipt).not.toContain('Asia/Shanghai');
      expect(receipt).not.toContain('America/Los_Angeles');
      if (en) {
        expect(receipt).not.toMatch(CJK_RE);
        expect(receipt).toContain('TikTok Fit Score');
        expect(receipt).toContain('General IP Purity (separate)');
      } else {
        expect(receipt).toContain('TikTok 场景适配');
        expect(receipt).toContain('通用 IP 纯净度（独立计算）');
      }
    }
  });

  it('P1-01: keeps English ScoreGauge aria-label 100% English with TikTok fit score subject', () => {
    const base = makePrivateTestReport('52.95.110.1');
    const insufficient: IpReport = { ...base, score: { ...base.score, value: null, insufficientEvidence: true } };
    for (const c of [
      { phase: 'loading' as const, report: null },
      { phase: 'ready' as const, report: base },
      { phase: 'error' as const, report: null },
      { phase: 'ready' as const, report: insufficient },
    ]) {
      const { idHtml } = renderMountedStack({ report: c.report, en: true, maskIp: true, phase: c.phase, errorText: 'Lookup failed.' });
      expect(idHtml).not.toMatch(CJK_RE);
      expect(idHtml).toContain('TikTok fit score');
    }
  });

  it('P1-02: never reports 0 flagged when /24 neighbor data is unknown or missing', () => {
    const base = makePrivateTestReport('203.0.113.42');
    const unknownWithCidr: IpReport = {
      ...base,
      neighbor: { ...base.neighbor, cidr24: '203.0.113.0/24', level: 'unknown', flaggedCount: 0, highConfidenceCount: 0 },
    };
    const v6: IpReport = {
      ...base,
      ip: '2001:db8::1',
      version: 6,
      neighbor: { ...base.neighbor, cidr24: null, level: 'unknown', flaggedCount: 0, highConfidenceCount: 0 },
    };
    expect(formatNeighborFact(unknownWithCidr, false)).toBe('暂无数据');
    expect(formatNeighborFact(unknownWithCidr, true)).toBe('Unavailable');
    expect(formatNeighborSummary(v6, false)).toBe('IPv6 不适用');
    expect(formatNeighborSummary(v6, true)).toBe('N/A for IPv6');

    const enUnknown = renderMountedStack({ report: unknownWithCidr, en: true, maskIp: true });
    expect(enUnknown.idHtml).toContain('Unavailable');
    expect(enUnknown.idHtml).not.toContain('0 flagged');
    expect(enUnknown.evHtml).toContain('Unavailable');
  });

  it('P1-03: aligns ZH anonymizer and separates general policy notices from Spamhaus PBL', () => {
    const base = makePrivateTestReport('198.51.100.7');
    const resProxy: IpReport = {
      ...base,
      flags: { ...base.flags, isResidentialProxy: true },
      anonymousNetwork: { overallState: 'hit', headline: '住宅代理池信号', rows: [], allApplicableCheckedClean: false },
    };
    const zhProxy = renderMountedStack({ report: resProxy, en: false, maskIp: true });
    expect(zhProxy.evHtml).toContain('住宅代理池信号');
    expect(zhProxy.evHtml).not.toContain('未见显著标记');

    const mobileExempt: IpReport = {
      ...base,
      ipType: 'mobile',
      flags: { ...base.flags, isDatacenter: false, isMobile: true, effectiveDnsblHits: [] },
      dnsblResults: [{ zoneId: 'dronebl', name: 'dnsbl.dronebl.org', category: 'proxy_abuse', status: 'listed', codes: ['127.0.0.8'] }],
    };
    const enMobile = renderMountedStack({ report: mobileExempt, en: true, maskIp: true });
    const enMobileEvidence = enMobile.evHtml.split('id="tk-evidence-panel"')[1]?.split('id="tk-bill"')[0] ?? '';
    expect(enMobileEvidence).toContain('1 policy notices (+0)');
    expect(enMobileEvidence).not.toContain('PBL');

    const pbl: IpReport = {
      ...base,
      flags: { ...base.flags, effectiveDnsblHits: [] },
      dnsblResults: [{ zoneId: 'spamhaus_zen', name: 'zen.spamhaus.org', category: 'policy_info', status: 'listed', codes: ['127.0.0.11'] }],
    };
    const enPbl = renderMountedStack({ report: pbl, en: true, maskIp: true });
    expect(enPbl.evHtml).toContain('1 policy notices (+0) (incl. 1 Spamhaus PBL)');
  });

  it('P1-04 & v3 features: dual ledger, AWS 49 vs purity 85, canStop checklist, and market delta wording', () => {
    const aws = makePrivateTestReport('52.95.110.1');
    const enAws = renderMountedStack({ report: aws, en: true, maskIp: true });
    expect(enAws.idHtml).toContain('49');
    expect(enAws.idHtml).toContain('Copy redacted receipt');
    expect(enAws.evHtml).toContain('Residential order · IPQC checklist');
    expect(enAws.evHtml).toContain('General IP purity · Original report');
    expect(enAws.evHtml).toContain('85');
    expect(enAws.fullHtml).not.toMatch(CJK_RE);
    expect(enAws.fullHtml).not.toMatch(FORBIDDEN_VERSION_RE);
    expect(enAws.fullHtml).not.toMatch(FORBIDDEN_CLIENT_RE);

    const clean = makeCleanResidentialReport();
    const stopRendered = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
    });
    expect(stopRendered.assessment?.canStop).toBe(true);
    expect(stopRendered.nextHtml).toContain('暂时不用再换 IP');
    expect(stopRendered.nextHtml).toContain('id="tk-symptom-triage"');
    expect(stopRendered.nextHtml).toContain('0 播放 / 刷不出网');
    expect(stopRendered.nextHtml).toContain('稳定卡 200–300 播');
    expect(stopRendered.nextHtml).toContain('data-open="false"');
    expect(stopRendered.nextHtml).not.toContain('SIM 卡与地区设置');

    const stopZero = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
      symptom: 'zero',
    });
    expect(stopZero.nextHtml).toContain('data-open="true"');
    expect(stopZero.nextHtml).toContain('<strong>SIM 卡与地区设置</strong>');
    expect(stopZero.nextHtml).toContain('Direct Post');

    const stop200 = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
      symptom: 'twohundred',
    });
    expect(stop200.nextHtml).toContain('<strong>别仅凭播放量换 IP</strong>');
    expect(stop200.nextHtml).toContain('Ineligible for the For You feed');

    // P1-02: sourceCount=1 manual JP renders pending target and JP ref (never US = JP or Nearest US ref)
    const singleSource = { ...clean.report, geo: { ...clean.report.geo, sourceCount: 1 } };
    const jpPendingZh = renderMountedStack({
      report: singleSource,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
      marketKind: 'manual',
      manualCountry: 'JP',
    });
    expect(jpPendingZh.idHtml).toContain('定位待核 · 目标 JP');
    expect(jpPendingZh.idHtml).not.toContain('US = JP');
    expect(jpPendingZh.assessment?.score).toBeNull();
    expect(formatZoneSummaryLine(jpPendingZh.assessment!, true)).toContain('Nearest JP ref');

    // P1-04: M247 hosting receipt qualifies backbone ASN, uses localized titles, and separates sections
    const m247Base = makePrivateTestReport('146.70.116.1');
    const m247: IpReport = {
      ...m247Base,
      asn: { ...m247Base.asn, asn: 9009, org: 'M247 Europe SRL' },
      flags: { ...m247Base.flags, isDatacenter: true, isVpn: true, vpnLabelKind: null },
      score: {
        ...m247Base.score,
        value: 68,
        breakdown: [
          { id: 'vpn_backbone_asn', label: 'M247 VPN', reason: 'vpn', source: 'asn', delta: -12, cap: 72, severity: 'medium', category: 'anonymizer' },
          { id: 'datacenter_type', label: 'M247 DC', reason: 'dc', source: 'ipverse', delta: -15, severity: 'medium', category: 'type' },
        ],
      },
    };
    const m247En = renderMountedStack({ report: m247, en: true, maskIp: true, isLookup: true });
    const m247ReceiptEn = buildRedactedMarkdownReceipt({
      report: m247,
      en: true,
      isLookup: true,
      targetMarket: 'US',
      residentialResult: m247En.residentialResult!,
      dualIsp: m247En.dualIsp,
      enView: m247En.enView,
      assessment: m247En.assessment,
      exportedAt: '2026-12-31T00:05:00.000Z',
    });
    expect(m247ReceiptEn).toContain('VPN hosting network (exit unverified)');
    expect(m247ReceiptEn).not.toContain('Commercial VPN exit');
    expect(m247ReceiptEn).not.toMatch(/\b(vpnHost|low|targetDiff):/);
    expect(m247ReceiptEn).toContain('**TikTok Hard Conflicts**');
    expect(m247ReceiptEn).toContain('**Merged Evidence**');

    const m247Zh = renderMountedStack({ report: m247, en: false, maskIp: true, isLookup: true });
    const m247ReceiptZh = buildRedactedMarkdownReceipt({
      report: m247,
      en: false,
      isLookup: true,
      targetMarket: 'US',
      residentialResult: m247Zh.residentialResult!,
      dualIsp: m247Zh.dualIsp,
      enView: null,
      assessment: m247Zh.assessment,
      exportedAt: '2026-12-31T00:05:00.000Z',
    });
    expect(m247ReceiptZh).toContain('VPN 承载机房网段（未核实出口）');
    expect(m247ReceiptZh).not.toContain('商业 VPN 出口');

    // P1-04: isProxy=true shows Proxy signal instead of bare 0 hits
    const proxyBase = makePrivateTestReport('198.51.100.88');
    const proxyReport: IpReport = {
      ...proxyBase,
      ipType: 'residential',
      flags: {
        ...proxyBase.flags,
        isDatacenter: false,
        isProxy: true,
        inBitwire: false,
        inSpamhausDrop: false,
        inSpamhausDropOffline: false,
        inAsnDrop: false,
        ipsumHits: 0,
      },
      dataFreshness: { degraded: false, offlineBuiltAt: '2026-12-10T10:47:45.597Z', onlineFetchedAt: null, onlineSource: null },
      score: {
        ...proxyBase.score,
        value: 50,
        breakdown: [
          { id: 'proxy_confirmed', label: 'proxy', reason: 'proxy', source: 'proxycheck', delta: -40, cap: 50, severity: 'high', category: 'anonymizer' },
        ],
      },
    };
    const proxyEn = renderMountedStack({ report: proxyReport, en: true, maskIp: true, isLookup: true });
    expect(proxyEn.idHtml).toContain('Proxy signal · 0 abuse hits');
    const proxyZh = renderMountedStack({ report: proxyReport, en: false, maskIp: true, isLookup: true });
    expect(proxyZh.idHtml).toContain('代理标记 · 0 滥用');

    // P1-06: pending Self shows progress only (no retest CTA); Seller Center + webdriver targets browser; copy disabled during RDAP
    const pendingSelf = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: true,
      maskIp: true,
      isLookup: false,
      fpPending: true,
    });
    expect(pendingSelf.idHtml).toContain('Running local checks…');
    expect(pendingSelf.idHtml).not.toContain('Review details');
    expect(pendingSelf.idHtml).not.toContain('Retry check');

    const sellerDriver = renderMountedStack({
      report: aws,
      en: true,
      maskIp: true,
      isLookup: false,
      marketKind: 'seller',
      webdriver: true,
    });
    expect(sellerDriver.idHtml).toContain('Inspect browser');
    expect(sellerDriver.idHtml).not.toContain('Review checks');

    const rdapBusy = renderMountedStack({
      report: aws,
      en: true,
      maskIp: true,
      isLookup: true,
      checkingRdap: true,
      rdapSupported: true,
      registryNeedsRdap: false,
    });
    expect(rdapBusy.idHtml).toMatch(/disabled=""[^>]*>Copy redacted receipt/);
    expect(
      formatVerdictAndPrimaryAction(rdapBusy.assessment!, aws, true, false, true, false).primaryAction,
    ).not.toBe('rdap');

    // P1-02 / P1-06: Lookup targetDiff omits Seller Center; Self cloud omits "订单" / "order"
    const awsJpLookup = assessTikTok({
      mode: 'lookup',
      report: aws,
      residential: checkResidential(aws),
      dual: classifyDualIsp(aws),
      lists: summarizeLists(aws, false),
      pblCount: 0,
      atMs: Date.parse('2026-12-31T00:00:00.000Z'),
      rdap: 'idle',
      market: { kind: 'manual', country: 'JP' },
    });
    expect(formatNextSteps(awsJpLookup, false, true, false).map((x) => x.text).join(' ')).not.toContain('跨境后台');
    const awsSelf = assessTikTok({
      mode: 'self',
      report: aws,
      residential: checkResidential(aws),
      dual: classifyDualIsp(aws),
      lists: summarizeLists(aws, false),
      pblCount: 0,
      atMs: Date.parse('2026-12-31T00:00:00.000Z'),
      rdap: 'idle',
      market: { kind: 'auto' },
      local: makeCleanLocal(aws.ip),
    });
    expect(formatNextSteps(awsSelf, false, true, false).map((x) => x.text).join(' ')).not.toContain('订单');

    // Partial live DNSBL (answered < 2, failed > 0) must not render bare "0 hits"
    const partialDnsblReport: IpReport = {
      ...aws,
      dnsblResults: [
        { zoneId: 'barracuda', name: 'b.barracudacentral.org', category: 'attack', status: 'clean' },
        { zoneId: 'spamcop', name: 'bl.spamcop.net', category: 'attack', status: 'error' },
      ],
    };
    const partialEn = renderMountedStack({ report: partialDnsblReport, en: true, maskIp: true, isLookup: true });
    expect(partialEn.idHtml).toContain('Partial · 0 hits');
    const partialZh = renderMountedStack({ report: partialDnsblReport, en: false, maskIp: true, isLookup: true });
    expect(partialZh.idHtml).toContain('部分未回 · 0 滥用');

    // TikTokLedger documents same-group deduplication & unscored thresholds (Lookup omits Self timezone merge text)
    expect(partialEn.evHtml).toContain('Only the strictest rule per group is scored');
    expect(partialEn.evHtml).not.toContain('time-zone gap is merged into the market mismatch');
    expect(partialEn.evHtml).toContain('Missing required sources withhold the 90–100 tier');
    expect(partialEn.evHtml).toContain('auxiliary feeds at daily quota are exempted');
    expect(partialZh.evHtml).toContain('同组规则仅计最严一项，其余标为合并');
    expect(partialZh.evHtml).not.toContain('时区差合并计入目标市场');
    expect(partialZh.evHtml).toContain('关键来源缺失时扣留 90–100 最高档');
    expect(partialZh.evHtml).toContain('其余外部源仅因日额度用尽可豁免');

    // Pass-5 P1-01: missing optional offline flags -> Partial · 0 hits & 2 unavailable in #tk-lists
    const cleanFull = makeCleanResidentialReport();
    const missOfflineFlags = { ...cleanFull.report.flags };
    delete (missOfflineFlags as Partial<typeof missOfflineFlags>).inSpamhausDrop;
    delete (missOfflineFlags as Partial<typeof missOfflineFlags>).inSpamhausDropOffline;
    delete (missOfflineFlags as Partial<typeof missOfflineFlags>).inAsnDrop;
    const missOfflineReport: IpReport = { ...cleanFull.report, flags: missOfflineFlags };
    const missOffEn = renderMountedStack({ report: missOfflineReport, en: true, maskIp: true, isLookup: false });
    expect(missOffEn.idHtml).toContain('Partial · 0 hits');
    expect(missOffEn.evHtml).toContain('2 unavailable');
    expect(missOffEn.assessment?.canStop).toBe(false);
    const missOffZh = renderMountedStack({ report: missOfflineReport, en: false, maskIp: true, isLookup: false });
    expect(missOffZh.idHtml).toContain('部分未回 · 0 滥用');
    expect(missOffZh.evHtml).toContain('2 不可用');

    // Pass-5 P1-01: pure cross-family & mixed WebRTC in expanded #tk-route and ledger
    const baseLocal = makeCleanLocal(cleanFull.report.ip);
    const pureCrossRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['2001:db8::9'], status: 'ok', latencyMs: 90 }],
      { httpExitIps: [cleanFull.report.ip], primaryCountry: 'US', chinaIp: null },
    );
    const pureCrossSplit = assessSplitRouting({ mainIp: cleanFull.report.ip, mainCountry: 'US', webrtc: pureCrossRtc, egress: baseLocal.egress });
    const pureCrossEn = renderMountedStack({
      report: cleanFull.report,
      en: true,
      maskIp: true,
      isLookup: false,
      localOpen: true,
      localOverride: { ...baseLocal, webrtc: pureCrossRtc, split: pureCrossSplit },
    });
    const pureCrossRouteEn = pureCrossEn.evHtml.split('id="tk-route"')[1]?.split('id="tk-market"')[0] ?? '';
    expect(pureCrossRouteEn).toContain('Global STUN returned another IP family');
    expect(pureCrossRouteEn).not.toContain('qc-cell is-bad');
    const pureCrossZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      localOpen: true,
      localOverride: { ...baseLocal, webrtc: pureCrossRtc, split: pureCrossSplit },
    });
    const pureCrossRouteZh = pureCrossZh.evHtml.split('id="tk-route"')[1]?.split('id="tk-market"')[0] ?? '';
    expect(pureCrossRouteZh).toContain('国外 STUN 返回不同协议族地址');
    expect(pureCrossRouteZh).not.toContain('qc-cell is-bad');

    const mixedRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['2001:db8::9', '203.0.113.77'], status: 'ok', latencyMs: 90 }],
      { httpExitIps: [cleanFull.report.ip], primaryCountry: 'US', chinaIp: null },
    );
    const mixedSplit = assessSplitRouting({ mainIp: cleanFull.report.ip, mainCountry: 'US', webrtc: mixedRtc, egress: baseLocal.egress });
    const mixedEn = renderMountedStack({
      report: cleanFull.report,
      en: true,
      maskIp: true,
      isLookup: false,
      localOpen: true,
      localOverride: { ...baseLocal, webrtc: mixedRtc, split: mixedSplit },
    });
    expect(mixedEn.evHtml).toContain('qc-cell is-bad');
    expect(mixedEn.evHtml).toContain('Same-family STUN mismatch scored (cross-family candidate not scored)');
    expect(mixedEn.assessment?.score).toBe(39);
    const mixedZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      localOpen: true,
      localOverride: { ...baseLocal, webrtc: mixedRtc, split: mixedSplit },
    });
    expect(mixedZh.evHtml).toContain('同协议族 STUN 差异计分（跨协议族候选不计分）');

    // Pass-5 P1-05: manual DE + 17h gap -> tzFar merged into targetDiff in BOTH ledger & receipt
    const local17h = {
      ...baseLocal,
      fp: {
        ...baseLocal.fp,
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -480, intlOffsetMinutes: -480 },
      },
    };
    const mergedEn = renderMountedStack({
      report: cleanFull.report,
      en: true,
      maskIp: true,
      isLookup: false,
      marketKind: 'manual',
      manualCountry: 'DE',
      localOverride: local17h,
    });
    expect(mergedEn.assessment?.score).toBe(69);
    expect(mergedEn.evHtml).toContain('When a manual market mismatches, time-zone gap is merged into the market mismatch');
    expect(mergedEn.evHtml).toContain('Included in Exit country ≠ target market');
    const mergedReceiptEn = buildRedactedMarkdownReceipt({
      report: cleanFull.report,
      en: true,
      isLookup: false,
      targetMarket: 'DE',
      residentialResult: mergedEn.residentialResult!,
      dualIsp: mergedEn.dualIsp,
      enView: mergedEn.enView,
      assessment: mergedEn.assessment,
      exportedAt: '2026-12-31T00:05:00.000Z',
    });
    expect(mergedReceiptEn).toContain('**Merged Evidence**');
    expect(mergedReceiptEn).toContain('merged into Exit country ≠ target market');
    expect(mergedReceiptEn).not.toContain('Asia/Shanghai');

    const mergedZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      marketKind: 'manual',
      manualCountry: 'DE',
      localOverride: local17h,
    });
    expect(mergedZh.evHtml).toContain('手选市场不符时，时区差合并计入目标市场');
    expect(mergedZh.evHtml).toContain('合并计入「出口国与目标市场不符」');
    const mergedReceiptZh = buildRedactedMarkdownReceipt({
      report: cleanFull.report,
      en: false,
      isLookup: false,
      targetMarket: 'DE',
      residentialResult: mergedZh.residentialResult!,
      dualIsp: mergedZh.dualIsp,
      enView: null,
      assessment: mergedZh.assessment,
      exportedAt: '2026-12-31T00:05:00.000Z',
    });
    expect(mergedReceiptZh).toContain('**已合并项**');
    expect(mergedReceiptZh).toContain('已合并入「出口国与目标市场不符」');

    // Pass-5 P1-05 & P1-06: clockGap (60m) + 16h tzFar -> primary action clock -> tk-locale-panel, paused tz in ledger & receipt
    const localClockGap = {
      ...baseLocal,
      fp: {
        ...baseLocal.fp,
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -420, intlOffsetMinutes: -480 },
      },
    };
    const clkZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      localOverride: localClockGap,
    });
    const clkAction = formatVerdictAndPrimaryAction(clkZh.assessment!, cleanFull.report, false, true, true, false);
    expect(clkAction.primaryAction).toBe('clock');
    expect(clkAction.primaryAnchor).toBe('tk-locale-panel');
    expect(clkZh.idHtml).toContain('（待核）');
    expect(clkZh.evHtml).toContain('时钟自相矛盾，时差暂按待核计 +0');
    const clkReceiptZh = buildRedactedMarkdownReceipt({
      report: cleanFull.report,
      en: false,
      isLookup: false,
      targetMarket: '自动 (US)',
      residentialResult: clkZh.residentialResult!,
      dualIsp: clkZh.dualIsp,
      enView: null,
      assessment: clkZh.assessment,
      exportedAt: '2026-12-31T00:05:00.000Z',
    });
    expect(clkReceiptZh).toContain('时钟矛盾，暂待核');
    expect(clkReceiptZh).not.toContain('Asia/Shanghai');

    // Pass-5 P1-06: dnsAll + 16h tzFar -> primary action dns -> tk-route; standalone tzFar -> zone -> tk-market
    const dnsAll = evaluateDnsResolvers(
      [{ ip: '223.5.5.5', country: 'CN', isp: 'Alibaba Cloud DNS', source: 'bash.ws' }],
      { exitCountry: 'US', latencyMs: 110 },
    );
    const dnsZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      localOverride: { ...local17h, dns: dnsAll },
    });
    const dnsAction = formatVerdictAndPrimaryAction(dnsZh.assessment!, cleanFull.report, false, true, true, false);
    expect(dnsAction.primaryAction).toBe('dns');
    expect(dnsAction.primaryAnchor).toBe('tk-route');

    const tzOnlyZh = renderMountedStack({
      report: cleanFull.report,
      en: false,
      maskIp: true,
      isLookup: false,
      localOverride: local17h,
    });
    const tzAction = formatVerdictAndPrimaryAction(tzOnlyZh.assessment!, cleanFull.report, false, true, true, false);
    expect(tzAction.primaryAction).toBe('zone');
    expect(tzAction.primaryAnchor).toBe('tk-market');

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-15T00:00:00.000Z'));
      expect(evaluateMarketMatch({ marketCode: 'JP', exitCountry: 'US', isSelf: true, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', en: false })?.tzText).toBe('相差 1 小时（容差内）');
      expect(evaluateMarketMatch({ marketCode: 'JP', exitCountry: 'US', isSelf: true, browserTz: 'Asia/Shanghai', browserLang: 'zh-CN', en: true })?.tzText).toBe('1h gap (within tolerance)');
    } finally {
      vi.useRealTimers();
    }
  });

  it('v4: homepage-style toolbar without sample chips, problems-first facts, and no duplicated next step', () => {
    for (const id of ['tiktok-ip-check', 'en/tiktok-ip-check'] as const) {
      const html = renderToStaticMarkup(createElement(TikTokWorkbench, { id, initial: null }));
      expect(html).not.toMatch(/>AWS<|>VPN<|aria-label="Retest my IP"|重测本机 IP/);
      expect(html).toContain(id.startsWith('en/') ? 'Check another IP (order audit)' : '查其他 IP（验货）');
    }

    const report = makePrivateTestReport();
    for (const en of [false, true]) {
      const r = renderMountedStack({ report, en, maskIp: true, isLookup: true });
      const a = r.assessment!;
      // Facts render problems first: no ok-tone fact precedes a bad/warn one.
      const tones = [...r.idHtml.matchAll(/class="qc-fact is-in (qc-[a-z]+)/g)].map((m) => m[1]);
      const firstOk = tones.indexOf('qc-ok');
      if (firstOk >= 0) {
        expect(tones.slice(firstOk).every((t) => t === 'qc-ok')).toBe(true);
      }
      expect(r.idHtml).not.toMatch(/25–49|本机适配 ·|查看两项评分|Compare scores/);

      const v = formatVerdictAndPrimaryAction(a, report, en, true, true, false);
      const keys = [{ action: v.primaryAction, anchor: v.primaryAnchor }];
      if (v.secondaryAction) keys.push({ action: v.secondaryAction, anchor: v.secondaryAnchor ?? null });
      const deduped = renderToStaticMarkup(
        createElement(TikTokNextSteps, {
          en,
          mounted: true,
          assessment: a,
          rdapSupported: true,
          registryNeedsRdap: false,
          checkingRdap: false,
          expanded: true,
          skipPrimary: keys,
          onToggleExpand: () => {},
          onAction: () => {},
          onSelectSeller: () => {},
        }),
      );
      const before = (r.nextHtml.match(/<li /g) ?? []).length;
      const after = (deduped.match(/<li /g) ?? []).length;
      expect(after).toBeLessThanOrEqual(before);
      for (const k of keys) {
        const label = v.primaryAction === k.action ? v.primaryLabel : v.secondaryLabel;
        if (label && after > 0) expect(deduped).not.toContain(`>${label} ›<`);
      }
    }
  });

  it('v4.1: self-mode copy report single home, zero-hard triage row, ZH-only /network-boost, and evidence/ledger copy', async () => {
    const clean = makeCleanResidentialReport();
    const selfClean = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
      localOpen: true,
    });
    expect(selfClean.idHtml).toContain('复制脱敏单');
    expect(selfClean.idHtml.match(/复制脱敏单/g)).toHaveLength(1);
    expect(selfClean.evHtml).toContain('/network-boost');
    expect(selfClean.evHtml).toContain('上方结果卡顶栏');
    expect(selfClean.evHtml).toContain('并非官方认证');
    expect(selfClean.evHtml).toContain('商业回连遥测');

    const selfCleanEn = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: true,
      maskIp: true,
      isLookup: false,
      localOpen: true,
    });
    expect(selfCleanEn.idHtml).toContain('Copy report');
    expect(selfCleanEn.evHtml).not.toContain('/network-boost');
    expect(selfCleanEn.evHtml).toContain('at the top of the card above');
    expect(selfCleanEn.evHtml).toContain('not an official certification');
    expect(selfCleanEn.evHtml).toContain('commercial callback telemetry');
    expect(selfCleanEn.fullHtml).not.toMatch(CJK_RE);

    // Lookup mode has NO IP-row Copy report pill (only primary Copy redacted receipt button)
    const lookupRes = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: true,
    });
    expect(lookupRes.idHtml).toContain('复制脱敏举证单');
    expect(lookupRes.idHtml).not.toContain('>复制脱敏单<');

    // Zero-hard non-canStop Self state renders collapsed symptom triage row
    const baseLocal = makeCleanLocal(clean.report.ip);
    const local17h = {
      ...baseLocal,
      fp: {
        ...baseLocal.fp,
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -480, intlOffsetMinutes: -480 },
      },
    };
    const zeroHardZh = renderMountedStack({
      report: clean.report,
      residentialOverride: clean.residential,
      en: false,
      maskIp: true,
      isLookup: false,
      localOverride: local17h,
    });
    expect(zeroHardZh.assessment?.hard).toHaveLength(0);
    expect(zeroHardZh.assessment?.canStop).toBe(false);
    expect(zeroHardZh.assessment?.score).not.toBeNull();
    expect(zeroHardZh.nextHtml).toContain('未见网络硬伤 · 若遇 0 播放或卡在 200–300 播：');
    expect(zeroHardZh.nextHtml).toContain('按症状自查 ›');

    // P1-2: quota-exempt anonymizer evidence row (ZH/EN singular + cached)
    const quotaReport: IpReport = {
      ...clean.report,
      ip: '73.158.20.5',
      anonymousNetwork: {
        overallState: 'partial_unavailable',
        headline: '部分来源本次未查询',
        allApplicableCheckedClean: false,
        rows: [
          { group: 'own_list', groupLabel: '本站名单', sourceId: 'own_list', sourceLabel: '离线与自有名单', state: 'clean', summary: '未命中', scored: false },
          { group: 'external', groupLabel: '外部来源', sourceId: 'ipquery_io', sourceLabel: 'ipquery.io', state: 'clean', summary: '查完未命中', scored: false },
          { group: 'external', groupLabel: '外部来源', sourceId: 'proxycheck', sourceLabel: 'proxycheck.io', state: 'unavailable', summary: '今日额度已用完', unavailableReason: 'quota_exhausted', scored: false },
        ],
      },
      externalConsensus: {
        checkedSources: 2,
        succeededSources: 1,
        proxyVotes: 0,
        vpnVotes: 0,
        hostingVotes: 0,
        abuserVotes: 0,
        sources: [
          { id: 'ipquery_io', label: 'ipquery.io', status: 'clean', flags: [], scope: 'ip', observedAt: '2026-12-31T04:48:44.183Z' },
          { id: 'proxycheck', label: 'proxycheck.io', status: 'unavailable', flags: [], scope: 'ip', observedAt: '2026-12-31T04:48:43.908Z', unavailableReason: 'quota_exhausted' },
        ],
      },
    };
    const qZh = renderMountedStack({ report: quotaReport, residentialOverride: clean.residential, en: false, maskIp: true, isLookup: true });
    expect(qZh.evHtml).toContain('离线与 1 个在线源未命中 · 另 1 源今日额度已满');
    const qEn = renderMountedStack({ report: quotaReport, residentialOverride: clean.residential, en: true, maskIp: true, isLookup: true });
    expect(qEn.evHtml).toContain('Offline + 1 online source clean · 1 at daily quota');

    const qCached: IpReport = {
      ...quotaReport,
      queriedAt: '2026-12-31T00:00:00.000Z',
      dataFreshness: {
        ...quotaReport.dataFreshness,
        upstreamObservedAt: '2026-12-30T00:00:00.000Z',
        cacheExpiresAt: '2027-01-01T00:00:00.000Z',
      },
      anonymousNetwork: {
        ...quotaReport.anonymousNetwork!,
        rows: quotaReport.anonymousNetwork!.rows.map((r) =>
          r.sourceId === 'ipquery_io' ? { ...r, state: 'cached' as const, cachedAt: '2026-12-30T00:00:00.000Z' } : r,
        ),
      },
      externalConsensus: {
        ...quotaReport.externalConsensus!,
        sources: quotaReport.externalConsensus!.sources.map((s) =>
          s.id === 'ipquery_io' ? { ...s, cached: true, cachedAt: '2026-12-30T00:00:00.000Z' } : s,
        ),
      },
    };
    const qCachedZh = renderMountedStack({ report: qCached, residentialOverride: clean.residential, en: false, maskIp: true, isLookup: true });
    expect(qCachedZh.evHtml).toContain('离线与 1 个在线源未命中（含有效期内缓存） · 另 1 源今日额度已满');
    const qCachedEn = renderMountedStack({ report: qCached, residentialOverride: clean.residential, en: true, maskIp: true, isLookup: true });
    expect(qCachedEn.evHtml).toContain('Offline + 1 online source clean (incl. active cache) · 1 at daily quota');

    // Pass-2 P1-2: hint_only (avastel_1d / non-scored open proxy) + quota exemption keeps warning and never says 未命中 / clean
    const hintOnlyQuota: IpReport = {
      ...quotaReport,
      flags: { ...quotaReport.flags, avastel1d: { matched: true, source: 'avastel_1d', lastObserved: '2026-12-30' } },
      anonymousNetwork: {
        overallState: 'hint_only',
        headline: '曾见代理观测提示（不计分）',
        allApplicableCheckedClean: false,
        rows: [
          ...quotaReport.anonymousNetwork!.rows,
          { group: 'external', groupLabel: '外部来源', sourceId: 'avastel_1d', sourceLabel: 'avastel 1d', state: 'hit', summary: '仅提示', scored: false },
        ],
      },
    };
    const hZh = renderMountedStack({ report: hintOnlyQuota, residentialOverride: clean.residential, en: false, maskIp: true, isLookup: true });
    const hZhAnonRow = hZh.evHtml.split('id="tk-lists"')[1]?.split('实时 DNSBL')[0] ?? '';
    expect(hZhAnonRow).toContain('（1 个在线源返回 · 另 1 源今日额度已满）');
    expect(hZhAnonRow).not.toContain('未命中');
    const hEn = renderMountedStack({ report: hintOnlyQuota, residentialOverride: clean.residential, en: true, maskIp: true, isLookup: true });
    const hEnAnonRow = hEn.evHtml.split('id="tk-lists"')[1]?.split('Live DNSBL')[0] ?? '';
    expect(hEnAnonRow).toContain('(1 online source replied · 1 at daily quota)');
    expect(hEnAnonRow).not.toContain('clean');

    // Pass-2 P1-2: scored proxy hit uses singular "1 source ·" in EN (never "1 sources ·")
    const scoredProxyHit: IpReport = {
      ...quotaReport,
      flags: { ...quotaReport.flags, isProxy: true },
      anonymousNetwork: {
        overallState: 'hit',
        headline: '命中代理',
        allApplicableCheckedClean: false,
        rows: [
          { group: 'own_list', groupLabel: '本站名单', sourceId: 'own_list', sourceLabel: '离线与自有名单', state: 'clean', summary: '未命中', scored: false },
          { group: 'external', groupLabel: '外部来源', sourceId: 'ipquery_io', sourceLabel: 'ipquery.io', state: 'hit', summary: 'proxy', scored: true },
          { group: 'external', groupLabel: '外部来源', sourceId: 'proxycheck', sourceLabel: 'proxycheck.io', state: 'unavailable', summary: 'quota', unavailableReason: 'quota_exhausted', scored: false },
        ],
      },
      externalConsensus: {
        ...quotaReport.externalConsensus!,
        succeededSources: 1,
        proxyVotes: 1,
        sources: [
          { id: 'ipquery_io', label: 'ipquery.io', status: 'hit', flags: ['proxy'], scope: 'ip', observedAt: '2026-12-31T04:48:44.183Z' },
          { id: 'proxycheck', label: 'proxycheck.io', status: 'unavailable', flags: [], scope: 'ip', observedAt: '2026-12-31T04:48:43.908Z', unavailableReason: 'quota_exhausted' },
        ],
      },
    };
    const pHitEn = renderMountedStack({ report: scoredProxyHit, residentialOverride: clean.residential, en: true, maskIp: true, isLookup: true });
    expect(pHitEn.evHtml).toContain('1 source ·');
    expect(pHitEn.evHtml).not.toContain('1 sources ·');

    // Pass-2 P1-2: expired cache withholds score and omits clean quota exemption text
    const qExpired: IpReport = {
      ...qCached,
      dataFreshness: {
        ...qCached.dataFreshness,
        cacheExpiresAt: '2026-12-30T23:59:59.000Z',
      },
    };
    const qExpZh = renderMountedStack({ report: qExpired, residentialOverride: clean.residential, en: false, maskIp: true, isLookup: true });
    expect(qExpZh.assessment?.status).toBe('partial');
    expect(qExpZh.assessment?.score).toBeNull();
    const qExpZhAnonRow = qExpZh.evHtml.split('id="tk-lists"')[1]?.split('id="tk-neighbors"')[0] ?? '';
    expect(qExpZhAnonRow).not.toContain('含有效期内缓存');

    // P1-6: touch-capable desktop (e.g. Windows/tablet hybrid with maxTouchPoints=5) excludes QR
    expect(
      isDesktopNonTouchPointer({ isMobile: false, maxTouchPoints: 5, fineHoverMatch: true, anyCoarseMatch: false }),
    ).toBe(false);
    expect(
      isDesktopNonTouchPointer({ isMobile: false, maxTouchPoints: 0, fineHoverMatch: true, anyCoarseMatch: true }),
    ).toBe(false);
    expect(
      isDesktopNonTouchPointer({ isMobile: false, maxTouchPoints: 0, fineHoverMatch: true, anyCoarseMatch: false }),
    ).toBe(true);

    // P2-2: IPv6 address gets full-width row class on phones
    const v6Report: IpReport = {
      ...clean.report,
      ip: '2001:db8:abcd::42',
      version: 6,
      neighbor: { cidr24: null, flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'unknown', summary: '', source: 'none' },
    };
    const v6Rendered = renderMountedStack({ report: v6Report, residentialOverride: clean.residential, en: false, maskIp: true, isLookup: false });
    expect(v6Rendered.idHtml).toContain('ipLongFull');

    // Full-route SSR check: ZH has /network-boost & step 3 timing, EN has NO /network-boost & clean step 3 timing
    const zhPageHtml = renderToStaticMarkup(await ZhTikTokPage({ searchParams: Promise.resolve({}) }));
    expect(zhPageHtml).toContain('href="/network-boost"');
    expect(zhPageHtml).toContain('建议在新设备安装客户端前先用本机模式核对');

    const enPageHtml = renderToStaticMarkup(await EnTikTokPage({ searchParams: Promise.resolve({}) }));
    expect(enPageHtml).not.toContain('/network-boost');
    expect(enPageHtml).toContain('Before installing the app on a phone, run self-check mode there');
  });
});

describe('TikTokPhoneCheck（桌面换设备入口：按钮 + 扫码弹窗）', () => {
  it('renders a dialog-trigger button only, without inline QR markup', async () => {
    const { TikTokPhoneCheck } = await import('@/components/tools/TikTokPhoneCheck');
    const zh = renderToStaticMarkup(createElement(TikTokPhoneCheck, { en: false, url: 'https://ipqc.cc/tiktok-ip-check' }));
    expect(zh).toContain('在手机上测');
    expect(zh).toContain('aria-haspopup="dialog"');
    expect(zh).not.toContain('<svg role="img"');
    expect(zh).not.toContain('<dialog');
    const en = renderToStaticMarkup(createElement(TikTokPhoneCheck, { en: true, url: 'https://ipqc.cc/en/tiktok-ip-check' }));
    expect(en).toContain('Test on phone');
    expect(en).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
