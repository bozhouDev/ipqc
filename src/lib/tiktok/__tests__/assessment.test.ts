import { describe, expect, it } from 'vitest';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { evaluateDnsResolvers } from '@/lib/probes/dns';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { evaluateWebRtcCandidates } from '@/lib/probes/webrtc';
import { checkResidential, summarizeLists } from '@/lib/tools/address';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { evaluateIpReport } from '@/lib/scoring';
import { analyzeAnonymousCoverage, assessTikTok, finalizeScores } from '../assessment';
import {
  BASE_RULES,
  getResolvedRuleTable,
  resolveRule,
  tierForScore,
  type Code,
  type LocalInput,
  type LookupInput,
  type SelfInput,
} from '../rules';
import type { EgressReport, IpReport, ResidentialEvaluationResult } from '@/types/ipqc';

const FIXED_MS = Date.parse('2026-12-31T00:00:00.000Z'); // Winter (PST UTC-8)

function baseReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '198.51.100.10',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-31T00:00:00.000Z',
    cacheStatus: 'miss',
    asn: {
      asn: 7922,
      org: 'Comcast Cable',
      handle: 'COMCAST',
      description: 'ISP',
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
        isp: 'Comcast',
        org: 'Comcast',
        source: 'test',
      },
      sources: [],
      sourceCount: 3,
      hasDiscrepancy: false,
      discrepancyLevel: 'none',
      discrepancyNote: '',
    },
    ipType: 'residential',
    ipTypeLabel: '住宅宽带',
    ipTypeReason: 'test',
    ipTypeReasonCode: 'residential_network',
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: 'test',
      source: 'test',
    },
    flags: {
      isDatacenter: false,
      isProxy: false,
      isVpn: false,
      isTor: false,
      isWarp: false,
      isAbuser: false,
      isResidentialProxy: false,
      isMobile: false,
      isSubleased: false,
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
      status: 'native_isp',
      label: 'native_isp',
      detail: '',
      source: 'test',
    },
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
    neighbor: {
      cidr24: '198.51.100.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '',
      source: 'offline',
    },
    dnsblResults: [
      { zoneId: 'spamhaus_zen', name: 'zen.spamhaus.org', category: 'policy_info', status: 'clean' },
      { zoneId: 'barracuda', name: 'b.barracudacentral.org', category: 'attack', status: 'clean' },
      { zoneId: 'spamcop', name: 'bl.spamcop.net', category: 'attack', status: 'clean' },
    ],
    signals: [],
    score: {
      value: 100,
      grade: 'pure',
      label: '极净',
      shortLabel: '极净',
      riskLabel: '极低',
      verdict: '极净',
      evidenceCount: 6,
      insufficientEvidence: false,
      appliedCap: null,
      breakdown: [],
    },
    dataFreshness: {
      degraded: false,
      offlineBuiltAt: '2026-12-10T10:47:45.597Z',
      sources: [],
    },
    asnTraffic: null,
    ...overrides,
  } as unknown as IpReport;
}

function cleanLocal(overrides: Partial<LocalInput> = {}): LocalInput {
  const mainIp = '198.51.100.10';
  const egress: EgressReport = {
    ipv4: mainIp,
    ipv6: null,
    hasIpv6: false,
    chinaIp: null,
    splitRoutingDetected: false,
    uniqueIps: [mainIp],
    summary: '',
    endpoints: [
      { id: 'ipify_dual', name: 'ipify dual', url: 'https://api64.ipify.org', reachable: true, latencyMs: 120, ip: mainIp, group: 'international' },
      { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/robots.txt', reachable: true, latencyMs: 180, group: 'international' },
    ],
  } as unknown as EgressReport;
  const webrtc = evaluateWebRtcCandidates(
    [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: [mainIp], status: 'ok', latencyMs: 90 }],
    { httpExitIps: [mainIp], primaryCountry: 'US', chinaIp: null },
  );
  const dns = evaluateDnsResolvers(
    [{ ip: '172.217.34.1', country: 'US', isp: 'Google LLC', source: 'bash.ws' }],
    { exitCountry: 'US', latencyMs: 110 },
  );
  const split = assessSplitRouting({ mainIp, mainCountry: 'US', webrtc, egress });
  return {
    egress,
    webrtc,
    dns,
    environment: { items: [] } as unknown as LocalInput['environment'],
    split,
    fp: {
      locale: { timezone: 'America/Los_Angeles', languages: ['en-US'], dateOffsetMinutes: 480, intlOffsetMinutes: 480 },
      browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
      integrity: { iframeTamperDetected: false },
    },
    fpState: 'done',
    scanDone: true,
    ...overrides,
  };
}

function fourGateResidential(res: ResidentialEvaluationResult): ResidentialEvaluationResult {
  return {
    ...res,
    verdict: '真住宅',
    gates: {
      networkAttribution: { gate: 'network_attribution', gateNumber: 1, name: '网络角色', status: 'pass', summary: '', evidence: [], reasonCode: 'residential_network' },
      prefixAttribution: { gate: 'prefix_attribution', gateNumber: 2, name: '网段归属', status: 'pass', summary: '', evidence: [], reasonCode: 'registrant_matches_asn_exact' },
      registryContent: { gate: 'registry_content', gateNumber: 3, name: '登记内容', status: 'pass', summary: '', evidence: [], reasonCode: 'registry_access_keywords' },
      reverseDns: { gate: 'reverse_dns', gateNumber: 4, name: '反向解析', status: 'pass', summary: '', evidence: [], reasonCode: 'ptr_ownership_verified' },
    },
    passedGates: ['network_attribution', 'prefix_attribution', 'registry_content', 'reverse_dns'],
    failedGates: [],
    unknownGates: [],
  };
}

function makeLookup(report: IpReport, market: LookupInput['market'] = { kind: 'none' }): LookupInput {
  return {
    mode: 'lookup',
    report,
    residential: checkResidential(report),
    dual: classifyDualIsp(report),
    lists: summarizeLists(report, true),
    pblCount: 0,
    atMs: FIXED_MS,
    rdap: 'idle',
    market,
  };
}

function makeSelf(
  report: IpReport,
  local: LocalInput = cleanLocal(),
  market: SelfInput['market'] = { kind: 'auto' },
): SelfInput {
  return {
    mode: 'self',
    report,
    residential: checkResidential(report),
    dual: classifyDualIsp(report),
    lists: summarizeLists(report, false),
    pblCount: 0,
    atMs: FIXED_MS,
    rdap: 'idle',
    market,
    local,
  };
}

describe('TikTok scenario assessment engine', () => {
  it('Benchmark 1: AWS 52.95.110.1 Lookup scores 49 (70 capped at 49), independent of purity 85->95', () => {
    const aws = baseReport({
      ip: '52.95.110.1',
      asn: { asn: 16509, org: 'Amazon.com Inc.', handle: 'AMAZON', country: 'US', source: 'test' },
      geo: {
        ...baseReport().geo,
        discrepancyLevel: 'city',
        hasDiscrepancy: true,
      },
      ipType: 'datacenter',
      ipTypeReasonCode: 'known_datacenter',
      flags: { ...baseReport().flags, isDatacenter: true, cloudProvider: 'AWS' },
      subleaseInfo: { status: 'unknown', label: 'unknown', asnOrg: null, registrantOrg: null, evidence: '' },
      score: {
        ...baseReport().score,
        value: 85,
        breakdown: [
          { id: 'datacenter_type', label: 'AWS', reason: 'dc', source: 'ipverse', delta: -15, severity: 'medium', category: 'type' },
        ],
      },
    });
    const res = assessTikTok(makeLookup(aws));
    expect(res.subtotal).toBe(70);
    expect(res.ruleCap).toBe(49);
    expect(res.appliedCap).toBe(49);
    expect(res.score).toBe(49);
    expect(res.tier).toBe(1);
    expect(res.purity).toBe(85);
    expect(res.hard).toEqual(['cloud']);
    expect('zone' in res).toBe(false);

    // Changing generic purity 85 -> 95 does NOT change TikTok fit score.
    const aws95 = { ...aws, score: { ...aws.score, value: 95 } };
    expect(assessTikTok(makeLookup(aws95)).score).toBe(49);
  });

  it('Benchmark 2: M247 hosting scores 39 (capped at 39); verified_exit scores 29 (capped at 29)', () => {
    const m247Base = baseReport({
      ip: '146.70.116.1',
      asn: { asn: 9009, org: 'M247 Europe SRL', handle: 'M247', country: 'RO', source: 'test' },
      geo: { ...baseReport().geo, primary: { ...baseReport().geo.primary, countryCode: 'AT', countryName: 'Austria' } },
      ipType: 'datacenter',
      ipTypeReasonCode: 'known_datacenter',
      nativeCheck: { status: 'broadcast', label: '广播 IP', registeredCountry: 'RO', locatedCountry: 'AT', note: '', source: 'rir' },
      neighbor: { cidr24: '146.70.116.0/24', flaggedCount: 1, highConfidenceCount: 0, ratio: 0.01, level: 'low', summary: '', source: 'offline' },
      flags: { ...baseReport().flags, isDatacenter: true, isVpn: true, vpnLabelKind: 'server_entry' },
      subleaseInfo: { status: 'unknown', label: 'unknown', asnOrg: null, registrantOrg: null, evidence: '' },
      score: {
        ...baseReport().score,
        value: 68,
        breakdown: [
          { id: 'vpn_backbone_asn', label: 'M247', reason: 'vpn', source: 'asn', delta: -12, cap: 72, severity: 'medium', category: 'anonymizer' },
          { id: 'datacenter_type', label: 'M247 DC', reason: 'dc', source: 'ipverse', delta: -15, severity: 'medium', category: 'type' },
        ],
      },
    });
    const hostRes = assessTikTok(makeLookup(m247Base));
    expect(hostRes.subtotal).toBe(52);
    expect(hostRes.appliedCap).toBe(39);
    expect(hostRes.score).toBe(39);
    expect(hostRes.hard).toEqual(['vpnHost']);

    const verifiedExit: IpReport = {
      ...m247Base,
      flags: { ...m247Base.flags, isVpn: true, vpnLabelKind: 'verified_exit' },
    };
    const exitRes = assessTikTok(makeLookup(verifiedExit));
    expect(exitRes.subtotal).toBe(42);
    expect(exitRes.appliedCap).toBe(29);
    expect(exitRes.score).toBe(29);
    expect(exitRes.hard).toEqual(['vpnExit']);
  });

  it('Benchmark 3: IT7 VPS + CA->US broadcast + UTC+8 vs Los Angeles (16h winter) scores 40 without clipping', () => {
    const it7 = baseReport({
      ip: '45.78.75.16',
      asn: { asn: 25820, org: 'IT7 Networks Inc', handle: 'IT7', country: 'CA', source: 'test' },
      ipType: 'datacenter',
      ipTypeReasonCode: 'known_datacenter',
      nativeCheck: { status: 'broadcast', label: '广播 IP', registeredCountry: 'CA', locatedCountry: 'US', note: '', source: 'rir' },
      flags: { ...baseReport().flags, isDatacenter: true },
      subleaseInfo: { status: 'unknown', label: 'unknown', asnOrg: null, registrantOrg: null, evidence: '' },
      score: {
        ...baseReport().score,
        value: 72,
        breakdown: [
          { id: 'datacenter_type', label: 'DC', reason: 'dc', source: 'ipverse', delta: -15, severity: 'medium', category: 'type' },
          { id: 'high_turnover_vps', label: 'IT7', reason: 'vps', source: 'ipqc', delta: -8, cap: 72, severity: 'medium', category: 'type' },
        ],
      },
    });
    const local = cleanLocal({
      fp: {
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -480, intlOffsetMinutes: -480 },
        browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
        integrity: { iframeTamperDetected: false },
      },
    });
    const res = assessTikTok(makeSelf(it7, local, { kind: 'auto' }));
    expect(res.subtotal).toBe(40);
    expect(res.ruleCap).toBe(44);
    expect(res.appliedCap).toBeNull();
    expect(res.score).toBe(40);
    expect(res.tier).toBe(1);
    expect(res.hard).toEqual(['vps']);
    expect(res.reviews).toEqual(expect.arrayContaining(['broadcast', 'tzFar']));
    expect(res.canStop).toBe(false);
  });

  it('Benchmark 4: Complete clean US residential + aligned LA timezone scores 100 with canStop=true', () => {
    const clean = baseReport();
    // Make sure residential gate check passes all 4 gates in fixture
    const resInput = makeSelf(clean, cleanLocal(), { kind: 'auto' });
    const forcedResidential: SelfInput = {
      ...resInput,
      residential: {
        ...resInput.residential,
        verdict: '真住宅',
        gates: {
          networkAttribution: { gate: 'network_attribution', gateNumber: 1, name: '网络角色', status: 'pass', summary: '', evidence: [], reasonCode: 'residential_network' },
          prefixAttribution: { gate: 'prefix_attribution', gateNumber: 2, name: '网段归属', status: 'pass', summary: '', evidence: [], reasonCode: 'registrant_matches_asn_exact' },
          registryContent: { gate: 'registry_content', gateNumber: 3, name: '登记内容', status: 'pass', summary: '', evidence: [], reasonCode: 'registry_access_keywords' },
          reverseDns: { gate: 'reverse_dns', gateNumber: 4, name: '反向解析', status: 'pass', summary: '', evidence: [], reasonCode: 'ptr_ownership_verified' },
        },
        passedGates: ['network_attribution', 'prefix_attribution', 'registry_content', 'reverse_dns'],
        failedGates: [],
        unknownGates: [],
      },
    };
    const res = assessTikTok(forcedResidential);
    expect(res.status).toBe('complete');
    expect(res.score).toBe(100);
    expect(res.tier).toBe(4);
    expect(res.hard).toHaveLength(0);
    expect(res.reviews).toHaveLength(0);
    expect(res.canStop).toBe(true);
    // Matching HTTP + STUN without domestic split should NOT claim splitOk / Expected split.
    expect(res.lines.some((l) => l.code === 'splitOk')).toBe(false);
    expect(res.facts.find((f) => f.key === 'route')?.tone).toBe('ok');
  });

  it('P1-01: treats timeouts/empty DNS/missing dual-stack/null clock as partial, and distinguishes cross-family vs mixed WebRTC', () => {
    const clean = baseReport();
    const resBase = fourGateResidential(checkResidential(clean));

    // All global STUN timed out, DNS empty, egress only has robots.txt
    const timeoutEgress = {
      ipv4: clean.ip,
      ipv6: null,
      hasIpv6: false,
      chinaIp: null,
      splitRoutingDetected: false,
      uniqueIps: [clean.ip],
      summary: '',
      endpoints: [
        { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/robots.txt', reachable: true, latencyMs: 180, group: 'international' },
      ],
    } as unknown as EgressReport;
    const timeoutRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: [], status: 'timeout', latencyMs: 3000 }],
      { httpExitIps: [clean.ip], primaryCountry: 'US', chinaIp: null },
    );
    const emptyDns = evaluateDnsResolvers([], { exitCountry: 'US', latencyMs: 2500 });
    const timeoutSplit = assessSplitRouting({ mainIp: clean.ip, mainCountry: 'US', webrtc: timeoutRtc, egress: timeoutEgress });
    const timeoutRes = assessTikTok({
      ...makeSelf(clean, cleanLocal({ egress: timeoutEgress, webrtc: timeoutRtc, dns: emptyDns, split: timeoutSplit }), { kind: 'auto' }),
      residential: resBase,
    });
    expect(timeoutRes.status).toBe('partial');
    expect(timeoutRes.score).toBeNull();
    expect(timeoutRes.canStop).toBe(false);
    expect(timeoutRes.missing).toEqual(expect.arrayContaining(['webrtc', 'dns', 'ipv6']));

    // Cross-family only: HTTP IPv4, global STUN IPv6 only -> NOT rtc hard conflict
    const crossFamRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['2001:db8::9'], status: 'ok', latencyMs: 100 }],
      { httpExitIps: [clean.ip], primaryCountry: 'US', chinaIp: null },
    );
    const crossFamSplit = assessSplitRouting({ mainIp: clean.ip, mainCountry: 'US', webrtc: crossFamRtc, egress: cleanLocal().egress });
    const crossFamRes = assessTikTok({
      ...makeSelf(clean, cleanLocal({ webrtc: crossFamRtc, split: crossFamSplit }), { kind: 'auto' }),
      residential: resBase,
    });
    expect(crossFamRes.hard).not.toContain('rtc');
    expect(crossFamRes.missing).toContain('webrtc');
    expect(crossFamRes.lines.find((l) => l.code === 'unproven')?.observation.familyMismatch).toBe(1);
    expect(crossFamRes.canStop).toBe(false);

    // Mixed: cross-family IPv6 + same-family mismatch IPv4 -> MUST still fire rtc (39)
    const mixedRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['2001:db8::9', '203.0.113.77'], status: 'ok', latencyMs: 100 }],
      { httpExitIps: [clean.ip], primaryCountry: 'US', chinaIp: null },
    );
    const mixedSplit = assessSplitRouting({ mainIp: clean.ip, mainCountry: 'US', webrtc: mixedRtc, egress: cleanLocal().egress });
    const mixedRes = assessTikTok({
      ...makeSelf(clean, cleanLocal({ webrtc: mixedRtc, split: mixedSplit }), { kind: 'auto' }),
      residential: resBase,
    });
    expect(mixedRes.hard).toContain('rtc');
    expect(mixedRes.score).toBe(39);

    // Null clock offsets with no env utc_offset item -> clock unverified
    const nullClockRes = assessTikTok({
      ...makeSelf(
        clean,
        cleanLocal({
          fp: {
            locale: { timezone: 'America/Los_Angeles', languages: ['en-US'], dateOffsetMinutes: null, intlOffsetMinutes: null },
            browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
            integrity: { iframeTamperDetected: false },
          },
        }),
        { kind: 'auto' },
      ),
      residential: resBase,
    });
    expect(nullClockRes.missing).toContain('clock');
    expect(nullClockRes.score).toBeNull();
    expect(nullClockRes.canStop).toBe(false);

    // externalConsensus unavailable source -> anonymous missing
    const unavailExt = baseReport({
      externalConsensus: {
        checkedSources: 1,
        succeededSources: 0,
        proxyVotes: 0,
        vpnVotes: 0,
        hostingVotes: 0,
        abuserVotes: 0,
        sources: [{ id: 'proxycheck', label: 'proxycheck', status: 'unavailable', flags: [], scope: 'ip', observedAt: '2026-12-31T00:00:00.000Z', unavailableReason: 'timeout' }],
      },
    });
    const unavailRes = assessTikTok({ ...makeSelf(unavailExt, cleanLocal(), { kind: 'auto' }), residential: resBase });
    expect(unavailRes.missing).toContain('anonymous');
    expect(unavailRes.canStop).toBe(false);
  });

  it('P1-02: marks manual market uncertain on single-source geo and withholds green 100 score', () => {
    const singleSource = baseReport({
      geo: { ...baseReport().geo, sourceCount: 1 },
    });
    const res = assessTikTok({
      ...makeSelf(singleSource, cleanLocal(), { kind: 'manual', country: 'JP' }),
      residential: fourGateResidential(checkResidential(singleSource)),
    });
    expect(res.country.comparison).toBe('uncertain');
    expect(res.missing).toContain('selection');
    expect(res.status).toBe('partial');
    expect(res.score).toBeNull();
    expect(res.canStop).toBe(false);
  });

  it('P1-03: prevents Gate 1 duplicate fail from overriding mobile, relay, external VPN label, institution, or XBL-only', () => {
    const clean = baseReport();
    const cases: Array<{ name: string; report: IpReport; expectedCode: Code; expectedScore: number; expectedSeverity: 'hard' | 'review' }> = [
      {
        name: 'mobile_network',
        report: baseReport({ ipType: 'mobile', ipTypeReasonCode: 'known_mobile', flags: { ...clean.flags, isMobile: true } }),
        expectedCode: 'mobile',
        expectedScore: 59,
        expectedSeverity: 'review',
      },
      {
        name: 'apple_private_relay',
        report: baseReport({ ipType: 'unknown', ipTypeReasonCode: 'apple_private_relay', flags: { ...clean.flags, isRelay: true } }),
        expectedCode: 'relay',
        expectedScore: 59,
        expectedSeverity: 'review',
      },
      {
        name: 'external_labeled VPN',
        report: baseReport({ ipType: 'residential', flags: { ...clean.flags, isVpn: true, vpnLabelKind: 'external_labeled' } }),
        expectedCode: 'vpnLabel',
        expectedScore: 64,
        expectedSeverity: 'review',
      },
      {
        name: 'institution',
        report: baseReport({ ipType: 'business', ipTypeReasonCode: 'ipverse_category' }),
        expectedCode: 'institution',
        expectedScore: 49,
        expectedSeverity: 'hard',
      },
    ];
    for (const c of cases) {
      const res = assessTikTok(makeLookup(c.report));
      const countedAccess = res.lines.find((l) => l.group === 'access' && l.disposition === 'counted');
      expect(countedAccess?.code, c.name).toBe(c.expectedCode);
      expect(res.score, c.name).toBe(c.expectedScore);
      expect(countedAccess?.severity, c.name).toBe(c.expectedSeverity);
      const gf = res.lines.find((l) => l.code === 'gateFail');
      if (gf) {
        expect(gf.disposition, c.name).toBe('merged');
        expect(gf.mergedInto, c.name).toBe(c.expectedCode);
      }
    }

    // XBL-only proxy_confirmed delta=0 should NOT fire proxy or gateFail
    const xblOnly = baseReport({
      flags: { ...clean.flags, isProxy: true },
      score: {
        ...clean.score,
        value: 100,
        breakdown: [{ id: 'proxy_confirmed', label: 'XBL', reason: 'xbl', source: 'xbl', delta: 0, severity: 'info', category: 'anonymizer' }],
      },
    });
    const xblRes = assessTikTok(makeLookup(xblOnly));
    expect(xblRes.hard).not.toContain('proxy');
    expect(xblRes.hard).not.toContain('gateFail');
  });

  it('P1-04: catches real external_abuser breakdown id as weakList (-6, cap 89) without inflating live DNSBL count', () => {
    const clean = baseReport();
    const abuser = baseReport({
      flags: { ...clean.flags, isAbuser: true },
      score: {
        ...clean.score,
        value: 80,
        breakdown: [
          { id: 'external_abuser', label: '外部情报源标记存在滥用记录', reason: 'isAbuser=true', source: 'proxycheck', delta: -20, cap: 80, severity: 'high', category: 'reputation' },
        ],
      },
    });
    const res = assessTikTok({
      ...makeSelf(abuser, cleanLocal(), { kind: 'auto' }),
      residential: fourGateResidential(checkResidential(abuser)),
    });
    expect(res.reviews).toContain('weakList');
    expect(res.score).toBe(89);
    expect(res.appliedCap).toBe(89);
    expect(res.canStop).toBe(false);
    expect(res.lines.find((l) => l.code === 'weakList')?.observation.live).toBeUndefined();
  });

  it('P1-05 & P1-06: Seller Center emits single off, retains exempt cloud + active webdriver, keeps 1:1 rule-table parity, and syncs hard[0] with steps[0]', () => {
    const aws = baseReport({
      ipType: 'datacenter',
      flags: { ...baseReport().flags, isDatacenter: true, cloudProvider: 'AWS' },
      score: { ...baseReport().score, value: 85, breakdown: [] },
    });
    const sellerWithDriver = assessTikTok(
      makeSelf(
        aws,
        cleanLocal({
          fp: {
            locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -480, intlOffsetMinutes: -480 },
            browserSignals: { webdriver: true, headlessHints: [], platformConsistency: 'consistent' },
            integrity: { iframeTamperDetected: false },
          },
        }),
        { kind: 'seller' },
      ),
    );
    expect(sellerWithDriver.lines.filter((l) => l.code === 'off')).toHaveLength(1);
    expect(sellerWithDriver.reviews).toContain('cloud');
    expect(sellerWithDriver.reviews).toContain('driver');
    expect(sellerWithDriver.reviews[0]).toBe('driver');
    expect(sellerWithDriver.steps[0]?.cause).toBe('driver');
    expect(sellerWithDriver.score).toBe(64);
    expect(sellerWithDriver.canStop).toBe(false);

    // Self cloud + real same-family WebRTC mismatch: routing wins priority over access
    const rtcMismatch = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['203.0.113.99'], status: 'ok', latencyMs: 90 }],
      { httpExitIps: [aws.ip], primaryCountry: 'US', chinaIp: null },
    );
    const rtcSplit = assessSplitRouting({ mainIp: aws.ip, mainCountry: 'US', webrtc: rtcMismatch, egress: cleanLocal().egress });
    const selfBoth = assessTikTok(makeSelf(aws, cleanLocal({ webrtc: rtcMismatch, split: rtcSplit }), { kind: 'auto' }));
    expect(selfBoth.hard[0]).toBe('rtc');
    expect(selfBoth.steps[0]?.cause).toBe('rtc');
    expect(selfBoth.steps[0]?.anchor).toBe('tk-route');

    // 1:1 parity between getResolvedRuleTable() and resolveRule()
    const lookupDocs = getResolvedRuleTable('lookup', false);
    expect(lookupDocs.every((r) => BASE_RULES[r.code].scope === 'ip')).toBe(true);
    for (const row of lookupDocs) {
      expect(row).toEqual(resolveRule(row.code, 'lookup', false));
    }
    const sellerDocs = getResolvedRuleTable('self', true);
    expect(sellerDocs.find((r) => r.code === 'cloud')?.delta).toBe(0);
    expect(sellerDocs.find((r) => r.code === 'cloud')?.noteKind).toBe('seller_exempt');

    // Empty mainExits (empty_http_exit_list) must NOT set familyMismatch=1
    const emptyExitRtc = evaluateWebRtcCandidates(
      [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['2001:db8::9'], status: 'ok', latencyMs: 100 }],
      { httpExitIps: [], primaryCountry: 'US', chinaIp: null },
    );
    const emptyExitSplit = assessSplitRouting({ mainIp: null, mainCountry: 'US', webrtc: emptyExitRtc, egress: null });
    const emptyExitRes = assessTikTok({
      ...makeSelf(baseReport(), cleanLocal({ webrtc: emptyExitRtc, egress: null, split: emptyExitSplit }), { kind: 'auto' }),
      residential: fourGateResidential(checkResidential(baseReport())),
    });
    expect(emptyExitRes.lines.find((l) => l.code === 'unproven')?.observation.familyMismatch).toBeUndefined();
    expect(emptyExitRes.missing).toContain('webrtc');

    // anonymousNetwork.rows unavailable marks 'anonymous' missing
    const anonRowUnavail = baseReport({
      anonymousNetwork: {
        overallState: 'hit',
        headline: 'test',
        allApplicableCheckedClean: false,
        rows: [
          {
            group: 'external',
            groupLabel: '外部来源',
            sourceId: 'proxycheck',
            sourceLabel: 'proxycheck',
            state: 'unavailable',
            summary: 'timeout',
            scored: false,
          },
        ],
      },
    });
    const anonRowRes = assessTikTok({
      ...makeSelf(anonRowUnavail, cleanLocal(), { kind: 'auto' }),
      residential: fourGateResidential(checkResidential(anonRowUnavail)),
    });
    expect(anonRowRes.missing).toContain('anonymous');

    // Seller Center cloud (exempt) + vpnLabel (counted): gateFail must merge into vpnLabel (the true winner)
    const cloudPlusVpnLabel = baseReport({
      ipType: 'datacenter',
      flags: { ...baseReport().flags, isDatacenter: true, cloudProvider: 'AWS', isVpn: true, vpnLabelKind: 'external_labeled' },
      score: { ...baseReport().score, value: 65, breakdown: [] },
    });
    const sellerCloudVpn = assessTikTok(makeSelf(cloudPlusVpnLabel, cleanLocal(), { kind: 'seller' }));
    const gf = sellerCloudVpn.lines.find((l) => l.code === 'gateFail');
    expect(gf?.disposition).toBe('merged');
    expect(gf?.mergedInto).toBe('vpnLabel');
  });

  it('Pass-5 P1-01/P1-05/P1-06: offline unavailable, IPv6 unsupported, tz merge/pause reasons, and clockGap/dnsAll primary action sync', () => {
    const clean = baseReport();
    const realRes = checkResidential(clean);
    expect(realRes.verdict).toBe('真住宅');

    // Full explicit false offline flags -> complete 100 canStop=true
    const fullSelf = assessTikTok(makeSelf(clean, cleanLocal(), { kind: 'auto' }));
    expect(fullSelf.status).toBe('complete');
    expect(fullSelf.missing).toEqual([]);
    expect(fullSelf.score).toBe(100);
    expect(fullSelf.canStop).toBe(true);

    // Omitted optional offline flags -> offlineUnavailable=2 -> partial, null score, canStop=false (Self & Lookup)
    const missingOfflineFlags = { ...clean.flags };
    delete (missingOfflineFlags as Partial<typeof missingOfflineFlags>).inSpamhausDrop;
    delete (missingOfflineFlags as Partial<typeof missingOfflineFlags>).inSpamhausDropOffline;
    delete (missingOfflineFlags as Partial<typeof missingOfflineFlags>).inAsnDrop;
    const missingOfflineReport = baseReport({ flags: missingOfflineFlags });
    const missSelf = assessTikTok(makeSelf(missingOfflineReport, cleanLocal(), { kind: 'auto' }));
    expect(missSelf.status).toBe('partial');
    expect(missSelf.missing).toContain('offline');
    expect(missSelf.score).toBeNull();
    expect(missSelf.tier).toBeNull();
    expect(missSelf.canStop).toBe(false);
    expect(missSelf.facts.find((f) => f.key === 'lists')?.tone).toBe('neutral');

    const missLookup = assessTikTok(makeLookup(missingOfflineReport));
    expect(missLookup.status).toBe('partial');
    expect(missLookup.missing).toContain('offline');
    expect(missLookup.score).toBeNull();
    expect(missLookup.tier).toBeNull();
    expect(missLookup.canStop).toBe(false);

    // IPv6 with explicit false DROP/ASN-DROP flags -> IPsum/Bitwire unsupported must NOT add 'offline' to missing
    const v6Clean = baseReport({
      ip: '2001:db8::10',
      version: 6,
      neighbor: { cidr24: null, flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'unknown', summary: '', source: 'offline' },
    });
    const v6Res = assessTikTok(makeLookup(v6Clean));
    expect(v6Res.missing).not.toContain('offline');

    // P1-05: manual JP with 150m (tzDiff, Asia/Yangon UTC+6:30 vs Tokyo UTC+9) and manual DE with 7h (tzFar) merge into targetDiff (score 69, no double penalty)
    const local150mJp = cleanLocal({
      fp: {
        locale: { timezone: 'Asia/Yangon', languages: ['my-MM'], dateOffsetMinutes: -390, intlOffsetMinutes: -390 },
        browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
        integrity: { iframeTamperDetected: false },
      },
    });
    const jpDiff = assessTikTok(makeSelf(clean, local150mJp, { kind: 'manual', country: 'JP' }));
    expect(jpDiff.score).toBe(69);
    const tzDiffLine = jpDiff.lines.find((l) => l.code === 'tzDiff');
    expect(tzDiffLine?.disposition).toBe('merged');
    expect(tzDiffLine?.mergedInto).toBe('targetDiff');

    const local17h = cleanLocal({
      fp: {
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -480, intlOffsetMinutes: -480 },
        browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
        integrity: { iframeTamperDetected: false },
      },
    });
    const jpFarDe = assessTikTok(makeSelf(clean, local17h, { kind: 'manual', country: 'DE' }));
    expect(jpFarDe.score).toBe(69);
    const tzFarLine = jpFarDe.lines.find((l) => l.code === 'tzFar');
    expect(tzFarLine?.disposition).toBe('merged');
    expect(tzFarLine?.mergedInto).toBe('targetDiff');

    // P1-05 & P1-06: clockGap (60m) + 16h tzFar -> tzFar paused (exempt, suspendReason='clock'), reviews=['clockGap'], steps[0]=clock
    const localClockGap = cleanLocal({
      fp: {
        locale: { timezone: 'Asia/Shanghai', languages: ['zh-CN'], dateOffsetMinutes: -420, intlOffsetMinutes: -480 },
        browserSignals: { webdriver: false, headlessHints: [], platformConsistency: 'consistent' },
        integrity: { iframeTamperDetected: false },
      },
    });
    const clockPlusTz = assessTikTok(makeSelf(clean, localClockGap, { kind: 'auto' }));
    expect(clockPlusTz.reviews).toEqual(['clockGap']);
    expect(clockPlusTz.steps[0]?.action).toBe('clock');
    expect(clockPlusTz.steps[0]?.anchor).toBe('tk-locale-panel');
    const pausedTz = clockPlusTz.lines.find((l) => l.code === 'tzFar');
    expect(pausedTz?.disposition).toBe('exempt');
    expect(pausedTz?.suspendReason).toBe('clock');

    // P1-06: dnsAll + 16h tzFar -> steps[0]=dns
    const dnsAll = evaluateDnsResolvers(
      [{ ip: '223.5.5.5', country: 'CN', isp: 'Alibaba Cloud DNS', source: 'bash.ws' }],
      { exitCountry: 'US', latencyMs: 110 },
    );
    const dnsPlusTz = assessTikTok(makeSelf(clean, { ...local17h, dns: dnsAll }, { kind: 'auto' }));
    expect(dnsPlusTz.reviews[0]).toBe('dnsAll');
    expect(dnsPlusTz.steps[0]?.action).toBe('dns');
    expect(dnsPlusTz.steps[0]?.anchor).toBe('tk-route');

    // P1-06: standalone 16h tzFar -> steps[0]=zone
    const onlyTz = assessTikTok(makeSelf(clean, local17h, { kind: 'auto' }));
    expect(onlyTz.reviews).toEqual(['tzFar']);
    expect(onlyTz.steps[0]?.action).toBe('zone');
    expect(onlyTz.steps[0]?.anchor).toBe('tk-market');
  });

  it('Benchmark 5: Insufficient evidence and unknown neighbors return null score and no zero-hits claim', () => {
    const sparse = baseReport({
      ipType: 'unknown',
      dnsblResults: [],
      neighbor: { cidr24: '198.51.100.0/24', flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'unknown', summary: '', source: 'none' },
      score: { ...baseReport().score, value: null, evidenceCount: 1, insufficientEvidence: true },
    });
    const res = assessTikTok(makeLookup(sparse));
    expect(res.status).toBe('insufficient');
    expect(res.score).toBeNull();
    expect(res.tier).toBeNull();
    expect(res.lines.some((l) => l.code === 'neighborsUnknown')).toBe(true);
    expect(res.canStop).toBe(false);
  });

  it('withholds Tier 4 green score when coverage is partial (e.g. missing offline dataset)', () => {
    const partialClean = baseReport({
      neighbor: { cidr24: '198.51.100.0/24', flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'unknown', summary: '', source: 'none' },
    });
    const resInput = makeLookup(partialClean);
    const forced = {
      ...resInput,
      residential: { ...resInput.residential, verdict: '真住宅' as const, failedGates: [], unknownGates: [] },
    };
    const res = assessTikTok(forced);
    expect(res.status).toBe('partial');
    expect(res.score).toBeNull();
    expect(res.tier).toBeNull();
    expect(res.subtotal).toBe(100);
  });

  it('exempts Seller Center Self mode from hosting/market penalties without triggering canStop', () => {
    const aws = baseReport({
      ipType: 'datacenter',
      flags: { ...baseReport().flags, isDatacenter: true, cloudProvider: 'AWS' },
      score: { ...baseReport().score, value: 85, breakdown: [] },
    });
    const res = assessTikTok(makeSelf(aws, cleanLocal(), { kind: 'seller' }));
    expect(res.hard).toHaveLength(0);
    expect(res.lines.find((l) => l.code === 'cloud')?.effectiveDelta).toBe(0);
    expect(res.canStop).toBe(false);
  });

  it('never penalizes score for robots.txt timeout, PBL +0, or Lookup with polluted local env', () => {
    const base = baseReport();
    const resOk = assessTikTok(makeSelf(base, cleanLocal(), { kind: 'auto' }));
    const localTimeout = cleanLocal({
      egress: {
        ipv4: base.ip,
        ipv6: null,
        chinaIp: null,
        endpoints: [
          { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/robots.txt', reachable: false, latencyMs: 5000 },
        ],
      } as unknown as LocalInput['egress'],
    });
    const resTimeout = assessTikTok(makeSelf(base, localTimeout, { kind: 'auto' }));
    expect(resTimeout.subtotal).toBe(resOk.subtotal);
    expect(resTimeout.canStop).toBe(false);

    // Lookup result never includes zone or local signals
    const lookupRes = assessTikTok(makeLookup(base));
    expect('zone' in lookupRes).toBe(false);
    expect(lookupRes.lines.every((l) => l.scope === 'ip')).toBe(true);
  });

  it('maps tier boundaries accurately across 0..100', () => {
    expect(tierForScore(0)).toBe(0);
    expect(tierForScore(24)).toBe(0);
    expect(tierForScore(25)).toBe(1);
    expect(tierForScore(49)).toBe(1);
    expect(tierForScore(50)).toBe(2);
    expect(tierForScore(69)).toBe(2);
    expect(tierForScore(70)).toBe(3);
    expect(tierForScore(89)).toBe(3);
    expect(tierForScore(90)).toBe(4);
    expect(tierForScore(100)).toBe(4);
  });

  it('v4.1 P0-1: enforces strict bidirectional anonymous coverage consistency in Self and Lookup modes', () => {
    const clean = baseReport({ ip: '73.158.20.5' });
    const resBase = fourGateResidential(checkResidential(clean));
    const local73 = () => {
      const base = cleanLocal();
      const egress = {
        ...base.egress!,
        ipv4: '73.158.20.5',
        uniqueIps: ['73.158.20.5'],
        endpoints: base.egress!.endpoints.map((ep) => ({ ...ep, ip: '73.158.20.5' })),
      } as unknown as EgressReport;
      const webrtc = evaluateWebRtcCandidates(
        [{ stunServer: 'stun:stun.l.google.com:19302', region: 'global', ips: ['73.158.20.5'], status: 'ok', latencyMs: 90 }],
        { httpExitIps: ['73.158.20.5'], primaryCountry: 'US', chinaIp: null },
      );
      const split = assessSplitRouting({ mainIp: '73.158.20.5', mainCountry: 'US', webrtc, egress });
      return cleanLocal({ egress, webrtc, split });
    };

    const runBoth = (report: IpReport) => ({
      self: assessTikTok({ ...makeSelf(report, local73(), { kind: 'auto' }), residential: resBase }),
      lookup: assessTikTok({ ...makeLookup(report, { kind: 'none' }), residential: resBase }),
    });

    const mkOwn = (state: 'clean' | 'skipped' | 'unavailable' = 'clean') => ({
      group: 'own_list' as const,
      groupLabel: '本站名单' as const,
      sourceId: 'own_list',
      sourceLabel: '离线与自有名单',
      state,
      summary: state === 'clean' ? '未命中' : state,
      scored: false,
    });
    const mkRow = (
      sourceId: string,
      state: 'clean' | 'cached' | 'hit' | 'unavailable',
      unavailableReason?: 'quota_exhausted' | 'timeout' | 'http_error' | 'invalid_response' | 'not_configured' | 'circuit_open',
      cachedAt?: string,
      observedAt?: string,
    ) => ({
      group: 'external' as const,
      groupLabel: '外部来源' as const,
      sourceId,
      sourceLabel: sourceId,
      state,
      summary: state,
      ...(unavailableReason ? { unavailableReason } : {}),
      ...(cachedAt ? { cachedAt } : {}),
      ...(observedAt ? { observedAt } : {}),
      scored: false,
    });
    const mkVote = (
      id: string,
      status: 'clean' | 'hit' | 'unavailable',
      opts?: { unavailableReason?: 'quota_exhausted' | 'timeout' | 'http_error' | 'invalid_response' | 'not_configured' | 'circuit_open'; cached?: boolean; cachedAt?: string },
    ) => ({
      id,
      label: id,
      status,
      flags: [],
      scope: 'ip' as const,
      observedAt: '2026-12-31T04:48:44.183Z',
      ...(opts?.unavailableReason ? { unavailableReason: opts.unavailableReason } : {}),
      ...(opts?.cached !== undefined ? { cached: opts.cached } : {}),
      ...(opts?.cachedAt ? { cachedAt: opts.cachedAt } : {}),
    });
    const mkExt = (sources: ReturnType<typeof mkVote>[]) => ({
      checkedSources: sources.length,
      succeededSources: sources.filter((s) => s.status === 'clean' || s.status === 'hit').length,
      proxyVotes: 0,
      vpnVotes: 0,
      hostingVotes: 0,
      abuserVotes: 0,
      sources,
    });
    const mkAnon = (rows: Array<ReturnType<typeof mkOwn> | ReturnType<typeof mkRow>>, overallState: 'clean' | 'hit' | 'hint_only' | 'partial_unavailable' = 'partial_unavailable') => ({
      overallState,
      headline: 'test',
      allApplicableCheckedClean: overallState === 'clean',
      rows,
    });

    const expectWithheldBoth = (label: string, report: IpReport) => {
      const { self, lookup } = runBoth(report);
      expect(self.missing, `${label} self.missing`).toContain('anonymous');
      expect(self.status, `${label} self.status`).toBe('partial');
      expect(self.score, `${label} self.score`).toBeNull();
      expect(self.canStop, `${label} self.canStop`).toBe(false);
      expect(lookup.missing, `${label} lookup.missing`).toContain('anonymous');
      expect(lookup.status, `${label} lookup.status`).toBe('partial');
      expect(lookup.score, `${label} lookup.score`).toBeNull();
    };

    // 1. Live-like Comcast: own_list clean + ipquery_io clean + proxycheck quota_exhausted (consistent)
    const c1 = baseReport({
      ip: '73.158.20.5',
      anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
      externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
    });
    const r1 = runBoth(c1);
    expect(r1.self.missing).toEqual([]);
    expect(r1.self.status).toBe('complete');
    expect(r1.self.score).toBe(100);
    expect(r1.self.canStop).toBe(true);
    expect(r1.lookup.missing).toEqual([]);
    expect(r1.lookup.status).toBe('complete');
    expect(r1.lookup.score).toBe(100);

    // 2. Both external sources quota_exhausted (consistent, no extra hints)
    expectWithheldBoth(
      'case2-all-quota',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'unavailable', 'quota_exhausted'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'unavailable', { unavailableReason: 'quota_exhausted' }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 3. Both quota_exhausted + avastel_1d hint row (hint must NOT substitute)
    expectWithheldBoth(
      'case3-avastel-hint',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([
          mkOwn(),
          mkRow('avastel_1d', 'hit'),
          mkRow('ipquery_io', 'unavailable', 'quota_exhausted'),
          mkRow('proxycheck', 'unavailable', 'quota_exhausted'),
        ]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'unavailable', { unavailableReason: 'quota_exhausted' }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 4. externalConsensus.sources empty while rows show own clean + ipquery clean + proxycheck quota_exhausted
    expectWithheldBoth(
      'case4-empty-sources',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([]),
      }),
    );

    // 5. sources both quota_exhausted while rows still show ipquery_io clean or cached
    for (const rowState of ['clean', 'cached'] as const) {
      expectWithheldBoth(
        `case5-rows-${rowState}`,
        baseReport({
          ip: '73.158.20.5',
          anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', rowState), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
          externalConsensus: mkExt([mkVote('ipquery_io', 'unavailable', { unavailableReason: 'quota_exhausted' }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
        }),
      );
    }

    // 6. sources 1 clean + 1 quota while rows both unavailable
    expectWithheldBoth(
      'case6-sources-clean-rows-unavail',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'unavailable', 'quota_exhausted'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 7. sources 1 clean + 1 quota while rows only have own_list
    expectWithheldBoth(
      'case7-rows-own-only',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn()]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 8. Single surviving vote cached=true + matching row cached + other quota_exhausted -> allowed
    const c8 = baseReport({
      ip: '73.158.20.5',
      anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'cached'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
      externalConsensus: mkExt([mkVote('ipquery_io', 'clean', { cached: true }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
    });
    const r8 = runBoth(c8);
    expect(r8.self.missing).toEqual([]);
    expect(r8.self.status).toBe('complete');
    expect(r8.self.score).toBe(100);
    expect(r8.lookup.status).toBe('complete');
    expect(r8.lookup.score).toBe(100);

    // 9. own_list missing or skipped -> withheld
    expectWithheldBoth(
      'case9-own-missing',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );
    expectWithheldBoth(
      'case9-own-skipped',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn('skipped'), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 10. degraded=true -> withheld
    expectWithheldBoth(
      'case10-degraded',
      baseReport({
        ip: '73.158.20.5',
        dataFreshness: { ...clean.dataFreshness, degraded: true },
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // 11. Each non-quota reason (plus missing reason) -> withheld
    const badReasons = ['timeout', 'http_error', 'invalid_response', 'not_configured', 'circuit_open', undefined] as const;
    for (const reason of badReasons) {
      expectWithheldBoth(
        `case11-${reason ?? 'missing'}`,
        baseReport({
          ip: '73.158.20.5',
          anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', reason)]),
          externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: reason })]),
        }),
      );
    }

    // 12. No unavailable entries, overallState='clean' but rows missing own_list or both empty -> withheld
    expectWithheldBoth(
      'case12-clean-no-own',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkRow('ipquery_io', 'clean')], 'clean'),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean')]),
      }),
    );
    expectWithheldBoth(
      'case12-clean-empty-both',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([], 'clean'),
        externalConsensus: mkExt([]),
      }),
    );

    // 13. Raw score 89 retained under partial vs raw score 90 withheld as null under partial
    const partialAnon = mkAnon([mkOwn(), mkRow('ipquery_io', 'unavailable', 'quota_exhausted'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]);
    const partialExt = mkExt([mkVote('ipquery_io', 'unavailable', { unavailableReason: 'quota_exhausted' }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]);
    const raw89 = baseReport({
      ip: '73.158.20.5',
      flags: { ...clean.flags, isAbuser: true },
      score: {
        ...clean.score,
        value: 80,
        breakdown: [{ id: 'external_abuser', label: 'abuser', reason: 'abuser', source: 'ipquery_io', delta: -20, cap: 80, severity: 'high', category: 'reputation' }],
      },
      anonymousNetwork: partialAnon,
      externalConsensus: partialExt,
    });
    const r89 = runBoth(raw89);
    expect(r89.self.status).toBe('partial');
    expect(r89.self.score).toBe(89);
    expect(r89.lookup.status).toBe('partial');
    expect(r89.lookup.score).toBe(89);

    const raw98 = baseReport({
      ip: '73.158.20.5',
      neighbor: { cidr24: '73.158.20.0/24', flaggedCount: 1, highConfidenceCount: 0, ratio: 0.004, level: 'low', summary: '', source: 'offline' },
      anonymousNetwork: partialAnon,
      externalConsensus: partialExt,
    });
    const r98 = runBoth(raw98);
    // low neighbor is -2 -> 98 (>=90) -> withheld to null under partial
    expect(r98.self.status).toBe('partial');
    expect(r98.self.score).toBeNull();
    expect(r98.lookup.status).toBe('partial');
    expect(r98.lookup.score).toBeNull();

    // P2-4: Exact 89 / 90 / 91 boundaries via exported finalizeScores
    const mkLineWithDelta = (delta: number) => ({
      code: 'low' as Code,
      group: 'neighbors' as const,
      scope: 'ip' as const,
      severity: 'info' as const,
      tone: 'neutral' as const,
      delta,
      cap: null,
      effectiveDelta: delta,
      effectiveCap: null,
      disposition: 'counted' as const,
      mergedInto: null,
      action: null,
      order: 1,
      sources: ['offline' as const],
      observation: {},
    });
    expect(finalizeScores([mkLineWithDelta(-11)], 'partial').score).toBe(89);
    expect(finalizeScores([mkLineWithDelta(-10)], 'partial').score).toBeNull();
    expect(finalizeScores([mkLineWithDelta(-9)], 'partial').score).toBeNull();
    expect(finalizeScores([mkLineWithDelta(-11)], 'complete').score).toBe(89);
    expect(finalizeScores([mkLineWithDelta(-10)], 'complete').score).toBe(90);
    expect(finalizeScores([mkLineWithDelta(-9)], 'complete').score).toBe(91);

    // Explicit zero votes { checkedSources: 0, succeededSources: 0, sources: [] } + own_list clean -> withheld
    expectWithheldBoth(
      'case14-explicit-zero-votes',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn()], 'clean'),
        externalConsensus: { checkedSources: 0, succeededSources: 0, proxyVotes: 0, vpnVotes: 0, hostingVotes: 0, abuserVotes: 0, sources: [] },
      }),
    );

    // Active cache within 72h -> allowed & anyCached: true
    const activeCached = baseReport({
      ip: '73.158.20.5',
      queriedAt: '2026-12-31T00:00:00.000Z',
      dataFreshness: {
        ...clean.dataFreshness,
        upstreamObservedAt: '2026-12-29T00:00:00.000Z',
        cacheExpiresAt: '2027-01-01T00:00:00.000Z',
      },
      anonymousNetwork: mkAnon([
        mkOwn(),
        mkRow('ipquery_io', 'cached', undefined, '2026-12-29T00:00:00.000Z'),
        mkRow('proxycheck', 'unavailable', 'quota_exhausted'),
      ]),
      externalConsensus: mkExt([
        mkVote('ipquery_io', 'clean', { cached: true, cachedAt: '2026-12-29T00:00:00.000Z' }),
        mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
      ]),
    });
    expect(analyzeAnonymousCoverage(activeCached)).toEqual({
      incomplete: false,
      quotaExempted: true,
      answeredExt: 1,
      quotaExt: 1,
      anyCached: true,
    });
    expect(runBoth(activeCached).self.score).toBe(100);
    expect(runBoth(activeCached).lookup.score).toBe(100);

    // Expired cache via cacheExpiresAt <= queriedAt -> withheld
    expectWithheldBoth(
      'case15-expired-cacheExpiresAt',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        dataFreshness: {
          ...clean.dataFreshness,
          cacheExpiresAt: '2026-12-30T23:59:59.000Z',
        },
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'cached'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean', { cached: true }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // Expired cache via upstreamObservedAt > 72h -> withheld
    expectWithheldBoth(
      'case16-expired-upstream-72h',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        dataFreshness: {
          ...clean.dataFreshness,
          upstreamObservedAt: '2026-12-27T23:59:59.000Z',
        },
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'cached'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean', { cached: true }), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
      }),
    );

    // Stray proxycheck quota row with no matching vote -> withheld
    expectWithheldBoth(
      'case17-stray-quota-row',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean')]),
      }),
    );

    // Conflicting same-id clean + unavailable rows (both orders) -> withheld
    expectWithheldBoth(
      'case18-conflict-order-a',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('ipquery_io', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean')]),
      }),
    );
    expectWithheldBoth(
      'case18-conflict-order-b',
      baseReport({
        ip: '73.158.20.5',
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'unavailable', 'quota_exhausted'), mkRow('ipquery_io', 'clean')]),
        externalConsensus: mkExt([mkVote('ipquery_io', 'clean')]),
      }),
    );

    // Duplicate identical ipquery_io clean votes -> deduplicated answeredExt === 1
    const dupClean = baseReport({
      ip: '73.158.20.5',
      anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
      externalConsensus: mkExt([mkVote('ipquery_io', 'clean'), mkVote('ipquery_io', 'clean'), mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' })]),
    });
    expect(analyzeAnonymousCoverage(dupClean).answeredExt).toBe(1);
    expect(analyzeAnonymousCoverage(dupClean).quotaExt).toBe(1);

    // Real evaluateIpReport integration feeding assessTikTok
    const cleanOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-30T00:00:00.000Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
      },
      geo: { countryCode: 'US', region: 'California', city: 'San Jose', source: 'DB-IP Lite' },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: { ipsumHits: 0, inBitwire: false, inBitwireInbound: false, isTorExit: false, isBotProxy: false, inSpamhausDrop: false },
      neighbor24: { cidr24: '73.158.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      cloud: { matched: false, provider: null, isDatacenter: false, isCdnEdge: false, isRelay: false, isVpn: false },
    };
    const integrated = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: cleanOffline,
      online: {
        source: 'ipquery.io',
        fetchedAt: '2026-12-31T00:00:00.000Z',
        dnsblHits: [],
        dnsblChecked: 3,
        dnsblResults: [
          { zoneId: 'barracuda', name: 'b.barracudacentral.org', category: 'attack', status: 'clean' },
          { zoneId: 'spamcop', name: 'bl.spamcop.net', category: 'attack', status: 'clean' },
          { zoneId: 'dronebl', name: 'dnsbl.dronebl.org', category: 'proxy_abuse', status: 'clean' },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 0, failed: 0 },
        externalConsensus: mkExt([
          mkVote('ipquery_io', 'clean'),
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      },
    });
    const integratedWithGates = assessTikTok({ ...makeLookup(integrated), residential: resBase });
    expect(integratedWithGates.missing).not.toContain('anonymous');
    expect(integratedWithGates.score).toBe(100);
    expect(integratedWithGates.status).toBe('complete');

    // Pass-3 P0-1 cache freshness edge regressions (Self + Lookup)
    // 1. observedAt 73h ago + cachedAt 1h ago (no report-level expiry) -> withheld (incl. evaluateIpReport integration)
    const oldObsFreshCache = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: cleanOffline,
      online: {
        source: 'ipquery.io',
        fetchedAt: '2026-12-31T00:00:00.000Z',
        dnsblHits: [],
        dnsblChecked: 3,
        dnsblResults: [
          { zoneId: 'barracuda', name: 'b.barracudacentral.org', category: 'attack', status: 'clean' },
          { zoneId: 'spamcop', name: 'bl.spamcop.net', category: 'attack', status: 'clean' },
          { zoneId: 'dronebl', name: 'dnsbl.dronebl.org', category: 'proxy_abuse', status: 'clean' },
        ],
        dnsblStats: { applicable: 3, succeeded: 3, listed: 0, failed: 0 },
        externalConsensus: mkExt([
          {
            ...mkVote('ipquery_io', 'clean', { cached: true, cachedAt: '2026-12-30T23:00:00.000Z' }),
            observedAt: '2026-12-27T23:00:00.000Z', // 73h ago
          },
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      },
    });
    const oldObsFixture = baseReport({
      ...oldObsFreshCache,
      ip: '73.158.20.5',
      queriedAt: '2026-12-31T00:00:00.000Z',
      dataFreshness: {
        ...oldObsFreshCache.dataFreshness,
        upstreamObservedAt: null,
        cacheExpiresAt: null,
      },
      anonymousNetwork: mkAnon([
        mkOwn(),
        mkRow('ipquery_io', 'cached', undefined, '2026-12-30T23:00:00.000Z', '2026-12-27T23:00:00.000Z'),
        mkRow('proxycheck', 'unavailable', 'quota_exhausted'),
      ]),
      externalConsensus: mkExt([
        {
          ...mkVote('ipquery_io', 'clean', { cached: true, cachedAt: '2026-12-30T23:00:00.000Z' }),
          observedAt: '2026-12-27T23:00:00.000Z',
        },
        mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
      ]),
    });
    expectWithheldBoth('pass3-observed73h-cached1h', oldObsFixture);

    // 2. Non-empty invalid timestamp string 'invalid-date' -> withheld
    expectWithheldBoth(
      'pass3-invalid-date',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        anonymousNetwork: mkAnon([
          mkOwn(),
          mkRow('ipquery_io', 'cached', undefined, undefined, 'invalid-date'),
          mkRow('proxycheck', 'unavailable', 'quota_exhausted'),
        ]),
        externalConsensus: mkExt([
          { ...mkVote('ipquery_io', 'clean', { cached: true }), observedAt: 'invalid-date' },
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      }),
    );

    // 3. Cached vote & row with no observedAt/cachedAt and no report-level expiry -> withheld
    expectWithheldBoth(
      'pass3-missing-all-timestamps',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        dataFreshness: {
          ...clean.dataFreshness,
          upstreamObservedAt: null,
          cacheExpiresAt: null,
        },
        anonymousNetwork: mkAnon([
          mkOwn(),
          mkRow('ipquery_io', 'cached'),
          mkRow('proxycheck', 'unavailable', 'quota_exhausted'),
        ]),
        externalConsensus: mkExt([
          { ...mkVote('ipquery_io', 'clean', { cached: true }), observedAt: '' },
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      }),
    );

    // 4. Report-level cacheExpiresAt <= queriedAt or upstreamObservedAt > 72h even when single vote is NOT cached
    expectWithheldBoth(
      'pass3-report-expired-non-cached-vote',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        dataFreshness: {
          ...clean.dataFreshness,
          cacheExpiresAt: '2026-12-31T00:00:00.000Z',
        },
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([
          mkVote('ipquery_io', 'clean', { cached: false }),
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      }),
    );
    expectWithheldBoth(
      'pass3-report-upstream-72h-non-cached-vote',
      baseReport({
        ip: '73.158.20.5',
        queriedAt: '2026-12-31T00:00:00.000Z',
        dataFreshness: {
          ...clean.dataFreshness,
          upstreamObservedAt: '2026-12-27T23:59:59.000Z',
        },
        anonymousNetwork: mkAnon([mkOwn(), mkRow('ipquery_io', 'clean'), mkRow('proxycheck', 'unavailable', 'quota_exhausted')]),
        externalConsensus: mkExt([
          mkVote('ipquery_io', 'clean', { cached: false }),
          mkVote('proxycheck', 'unavailable', { unavailableReason: 'quota_exhausted' }),
        ]),
      }),
    );
  });
});
