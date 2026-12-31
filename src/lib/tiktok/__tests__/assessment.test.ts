import { describe, expect, it } from 'vitest';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { evaluateDnsResolvers } from '@/lib/probes/dns';
import { assessSplitRouting } from '@/lib/probes/split-routing';
import { evaluateWebRtcCandidates } from '@/lib/probes/webrtc';
import { checkResidential, summarizeLists } from '@/lib/tools/address';
import { assessTikTok } from '../assessment';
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
});
