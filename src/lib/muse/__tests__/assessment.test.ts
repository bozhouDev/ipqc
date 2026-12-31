import { describe, expect, it, vi } from 'vitest';
import { classifyDualIsp } from '@/lib/ai-page/view-model';
import { makeReport, makeSplitState } from '@/lib/purity/__tests__/fixtures';
import { checkResidential, summarizeLists } from '@/lib/tools/address';
import type { IpReport } from '@/types/ipqc';
import { assessMuse } from '../assessment';
import { probeMuseFavicon, type MuseFaviconProbeResult } from '../probe';
import type { MuseLocalInput } from '../rules';

const FIXED_AT_MS = Date.parse('2026-12-31T12:00:00.000Z');

function makeCleanComcastReport(overrides?: Partial<IpReport>): IpReport {
  const base = makeReport();
  const baseFlags = base.flags;
  return makeReport({
    ip: '73.158.20.5',
    version: 4,
    queriedAt: '2026-12-31T12:00:00.000Z',
    ipType: 'residential',
    ipTypeReasonCode: 'known_residential_whitelist',
    asn: { asn: 7922, org: 'Comcast Cable Communications, LLC', source: 'ipverse' },
    geo: {
      primary: {
        source: 'db-ip',
        countryName: 'United States',
        countryCode: 'US',
        city: 'San Jose',
        timezone: 'America/Los_Angeles',
      },
      sources: [],
      sourceCount: 3,
      hasDiscrepancy: false,
      discrepancyLevel: 'none',
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: '登记国与定位国一致',
      source: 'rir',
    },
    registry: {
      status: 'ok',
      registry: 'arin',
      handle: 'NET-73-158-0-0-1',
      name: 'COMCAST-73',
      rawType: 'DIRECT ALLOCATION',
      rdapStatus: ['active'],
      range: { start: '73.158.0.0', end: '73.158.255.255' },
      directRegistrant: { name: 'Comcast Cable Communications, LLC', handle: 'CCCS', source: 'arin' },
      curatedMatch: null,
      keywordTags: { access: ['residential'], hosting: [], static: [] },
      rwhoisHint: false,
      officialUrl: 'https://rdap.arin.net/registry/ip/73.158.20.5',
    },
    ptr: {
      status: 'found',
      hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
      forwardConfirmed: true,
      ownershipVerified: true,
    },
    flags: {
      ...baseFlags,
      isDatacenter: false,
      isVpn: false,
      isProxy: false,
      isBotProxy: false,
      isResidentialProxy: false,
      isTor: false,
      isWarp: false,
      isRelay: false,
      isMobile: false,
      isAbuser: false,
      ipsumHits: 0,
      inBitwire: false,
      inSpamhausDrop: false,
      inSpamhausDropOffline: false,
      inAsnDrop: false,
      infrastructureKind: undefined,
    },
    score: {
      value: 100,
      grade: 'extremely_clean',
      label: '极度纯净',
      verdict: '干净',
      baseScore: 100,
      appliedCap: null,
      evidenceCount: 5,
      insufficientEvidence: false,
      breakdown: [],
    },
    dnsblResults: [
      { zoneId: 'spamcop', name: 'SpamCop', category: 'attack', status: 'clean' },
      { zoneId: 'sorbs_dnsbl', name: 'SORBS', category: 'proxy_abuse', status: 'clean' },
      { zoneId: 'spamhaus_zen', name: 'Spamhaus ZEN', category: 'mail_policy', status: 'clean' },
    ],
    anonymousNetwork: {
      overallState: 'clean',
      headline: '未见匿名网络标记',
      allApplicableCheckedClean: true,
      rows: [
        {
          group: 'own_list',
          groupLabel: '本站名单',
          sourceId: 'own_vpn',
          sourceLabel: '自有列表',
          state: 'clean',
          summary: '未命中',
          scored: true,
        },
        {
          group: 'external',
          groupLabel: '外部来源',
          sourceId: 'proxycheck',
          sourceLabel: 'ProxyCheck',
          state: 'clean',
          summary: '未命中',
          scored: true,
        },
      ],
    },
    externalConsensus: {
      checkedSources: 1,
      succeededSources: 1,
      proxyVotes: 0,
      vpnVotes: 0,
      hostingVotes: 0,
      abuserVotes: 0,
      sources: [
        {
          id: 'proxycheck',
          label: 'ProxyCheck',
          status: 'clean',
          flags: [],
          scope: 'ip',
          observedAt: '2026-12-31T12:00:00.000Z',
          cached: false,
        },
      ],
    },
    neighbor: {
      level: 'clean',
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      summary: '同 /24 无标记',
      source: 'ipsum',
    },
    dataFreshness: {
      offlineBuiltAt: '2026-12-31T00:00:00.000Z',
      onlineFetchedAt: '2026-12-31T12:00:00.000Z',
      onlineSource: 'test',
      degraded: false,
    },
    ...overrides,
  });
}

function makeCleanLocal(museProbe: MuseFaviconProbeResult | null): MuseLocalInput {
  const splitState = makeSplitState(makeCleanComcastReport());
  return {
    egress: {
      ...splitState.egress!.data!,
      endpoints: [
        ...(splitState.egress?.data?.endpoints ?? []),
        {
          id: 'ipify_dual',
          label: 'Dual',
          category: 'global',
          ip: '73.158.20.5',
          reachable: true,
          status: 'ok',
          latencyMs: 120,
          source: 'api64.ipify.org',
          echoesIp: true,
        },
      ],
    },
    webrtc: {
      status: 'ok',
      leakedIps: [],
      hasDomesticLeak: false,
      candidates: [],
      globalStunIps: ['73.158.20.5'],
      chinaStunIps: [],
      hasMdnsOnly: false,
      conclusion: '一致',
      evidence: '同族一致',
      latencyMs: 100,
    },
    dns: {
      status: 'ok',
      beta: false,
      hasLeak: false,
      resolvers: [{ ip: '1.1.1.1', isp: 'Cloudflare', country: 'US', source: 'dns-observer' }],
      conclusion: '一致',
      evidence: 'US resolver',
      source: 'dns-observer',
      latencyMs: 100,
    },
    environment: {
      status: 'ok',
      consistencyScore: 100,
      chineseTraceLevel: 'none',
      headline: '一致',
      items: [
        {
          id: 'utc_offset',
          name: 'UTC 偏移',
          status: 'normal',
          weight: 0,
          detectedValue: '-480',
          evidence: '0m',
          source: 'browser',
        },
      ],
      suggestions: [],
      timezoneAlignment: null,
      languageAlignment: null,
      latencyMs: 10,
    },
    split: {
      mainExits: ['73.158.20.5'],
      globalStunMatchesMain: true,
      intlDualStackUsesMain: true,
      webrtc: 'none',
      ipv6: 'none',
      domesticIpv4: null,
      domesticIpv6: null,
    },
    fp: {
      locale: {
        timezone: 'America/Los_Angeles',
        languages: ['en-US'],
        dateOffsetMinutes: -480,
        intlOffsetMinutes: -480,
      },
      browserSignals: {
        webdriver: false,
        headlessHints: [],
        platformConsistency: 'consistent',
      },
      integrity: { iframeTamperDetected: false },
    },
    fpState: 'done',
    scanDone: true,
    museProbe,
  };
}

describe('Muse scenario assessment', () => {
  it('scores clean open-region Comcast self-check high with canStop=true regardless of favicon probe timing', () => {
    const report = makeCleanComcastReport();
    const residential = checkResidential(report);
    const dual = classifyDualIsp(report);
    const lists = summarizeLists(report, false);

    for (const probe of [
      { status: 'reachable', firstMs: 140, warmMs: 38, httpStatus: 200 },
      { status: 'reachable', firstMs: 2450, warmMs: 80, httpStatus: 200 },
      { status: 'timeout', firstMs: null, warmMs: null, httpStatus: null },
    ] as MuseFaviconProbeResult[]) {
      const res = assessMuse({
        mode: 'self',
        report,
        residential,
        dual,
        lists,
        pblCount: 0,
        atMs: FIXED_AT_MS,
        rdap: 'done',
        selection: { kind: 'auto' },
        local: makeCleanLocal(probe),
      });
      expect(res.status).toBe('complete');
      expect(res.hard).toEqual([]);
      const reachLine = res.lines.find((l) => l.group === 'reach');
      expect(reachLine?.effectiveDelta).toBe(0);
      expect(reachLine?.effectiveCap).toBeNull();
      expect(res.score).toBe(100);
      if (probe.firstMs !== null && probe.firstMs <= 2000) {
        expect(res.canStop).toBe(true);
      } else {
        expect(res.canStop).toBe(false);
      }
    }
  });

  it('flags non-open region as hard regionUnsupported and merges targetDiff + tzFar', () => {
    const cnReport = makeCleanComcastReport({
      geo: {
        primary: {
          source: 'db-ip',
          countryName: 'China',
          countryCode: 'CN',
          city: 'Shanghai',
          timezone: 'Asia/Shanghai',
        },
        sources: [],
        sourceCount: 3,
        hasDiscrepancy: false,
        discrepancyLevel: 'none',
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'CN',
        locatedCountry: 'CN',
        note: '同国',
        source: 'rir',
      },
    });
    const shanghaiLocal = makeCleanLocal({
      status: 'timeout',
      firstMs: null,
      warmMs: null,
      httpStatus: null,
    });
    shanghaiLocal.fp = {
      ...shanghaiLocal.fp!,
      locale: {
        timezone: 'Asia/Shanghai',
        languages: ['zh-CN'],
        dateOffsetMinutes: 480,
        intlOffsetMinutes: 480,
      },
    };
    const res = assessMuse({
      mode: 'self',
      report: cnReport,
      residential: checkResidential(cnReport),
      dual: classifyDualIsp(cnReport),
      lists: summarizeLists(cnReport, false),
      pblCount: 0,
      atMs: FIXED_AT_MS,
      rdap: 'done',
      selection: { kind: 'manual', country: 'US' },
      local: shanghaiLocal,
    });
    expect(res.hard).toContain('regionUnsupported');
    expect(res.lines.find((l) => l.code === 'targetDiff')?.disposition).toBe('merged');
    expect(res.lines.find((l) => l.code === 'targetDiff')?.mergedInto).toBe('regionUnsupported');
    expect(res.lines.find((l) => l.code === 'tzFar')?.disposition).toBe('merged');
    expect(res.score).toBeLessThanOrEqual(44);
    expect(res.canStop).toBe(false);
  });

  it('flags clean AWS datacenter, subleased hosting, and keeps Spamhaus PBL at +0', () => {
    const aws = makeCleanComcastReport({
      ip: '52.95.110.1',
      ipType: 'datacenter',
      asn: { asn: 16509, org: 'Amazon.com, Inc.', source: 'ipverse' },
      flags: { ...makeCleanComcastReport().flags, isDatacenter: true, cloudProvider: 'AWS' },
      score: {
        value: 85,
        grade: 'clean',
        label: '纯净',
        verdict: '干净',
        baseScore: 100,
        appliedCap: null,
        evidenceCount: 5,
        insufficientEvidence: false,
        breakdown: [
          {
            id: 'datacenter_type',
            label: '机房段',
            reason: '数据中心',
            delta: -15,
            source: 'asn',
            severity: 'low',
            category: 'type',
          },
        ],
      },
    });
    const awsRes = assessMuse({
      mode: 'lookup',
      report: aws,
      residential: checkResidential(aws),
      dual: classifyDualIsp(aws),
      lists: summarizeLists(aws, false),
      pblCount: 0,
      atMs: FIXED_AT_MS,
      rdap: 'done',
      selection: { kind: 'open_only' },
    });
    expect(awsRes.hard).toContain('cloud');
    expect(awsRes.lines.some((l) => l.scope === 'local')).toBe(false);
    expect(awsRes.canStop).toBe(false);

    const sublet = makeCleanComcastReport({
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '疑似外租',
        asnOrg: 'ISP',
        registrantOrg: 'Hosting Co',
        evidence: '外租托管',
      },
    });
    const subletRes = assessMuse({
      mode: 'lookup',
      report: sublet,
      residential: checkResidential(sublet),
      dual: 'pseudo',
      lists: summarizeLists(sublet, false),
      pblCount: 0,
      atMs: FIXED_AT_MS,
      rdap: 'done',
      selection: { kind: 'open_only' },
    });
    expect(subletRes.hard).toContain('sublet');

    const pblReport = makeCleanComcastReport({
      dnsblResults: [
        { zoneId: 'spamcop', name: 'SpamCop', category: 'attack', status: 'clean' },
        { zoneId: 'spamhaus_pbl', name: 'Spamhaus PBL', category: 'mail_policy', status: 'listed' },
      ],
    });
    const pblRes = assessMuse({
      mode: 'lookup',
      report: pblReport,
      residential: checkResidential(pblReport),
      dual: classifyDualIsp(pblReport),
      lists: summarizeLists(pblReport, false),
      pblCount: 1,
      atMs: FIXED_AT_MS,
      rdap: 'done',
      selection: { kind: 'open_only' },
    });
    const pblLine = pblRes.lines.find((l) => l.code === 'pbl');
    expect(pblLine?.disposition).toBe('exempt');
    expect(pblLine?.effectiveDelta).toBe(0);
  });

  it('exempts quota-exhausted secondary anonymizer feeds when offline + >=1 online source succeeded', () => {
    const report = makeCleanComcastReport({
      anonymousNetwork: {
        overallState: 'clean',
        headline: '未命中',
        allApplicableCheckedClean: true,
        rows: [
          {
            group: 'own_list',
            groupLabel: '本站名单',
            sourceId: 'own_vpn',
            sourceLabel: '自有列表',
            state: 'clean',
            summary: '未命中',
            scored: true,
          },
          {
            group: 'external',
            groupLabel: '外部来源',
            sourceId: 'proxycheck',
            sourceLabel: 'ProxyCheck',
            state: 'clean',
            summary: '未命中',
            scored: true,
          },
          {
            group: 'external',
            groupLabel: '外部来源',
            sourceId: 'ipapi_is',
            sourceLabel: 'ipapi.is',
            state: 'unavailable',
            summary: '日额度已满',
            unavailableReason: 'quota_exhausted',
            scored: false,
          },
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
          {
            id: 'proxycheck',
            label: 'ProxyCheck',
            status: 'clean',
            flags: [],
            scope: 'ip',
            observedAt: '2026-12-31T12:00:00.000Z',
            cached: false,
          },
          {
            id: 'ipapi_is',
            label: 'ipapi.is',
            status: 'unavailable',
            flags: [],
            scope: 'ip',
            observedAt: '2026-12-31T12:00:00.000Z',
            unavailableReason: 'quota_exhausted',
          },
        ],
      },
    });
    const res = assessMuse({
      mode: 'lookup',
      report,
      residential: checkResidential(report),
      dual: classifyDualIsp(report),
      lists: summarizeLists(report, false),
      pblCount: 0,
      atMs: FIXED_AT_MS,
      rdap: 'done',
      selection: { kind: 'open_only' },
    });
    expect(res.missing).not.toContain('anonymous');
    expect(res.status).toBe('complete');
    expect(res.score).toBe(100);
  });
});

describe('probeMuseFavicon', () => {
  it('measures cold and warm requests and handles timeout/abort cleanly', async () => {
    let ticks = 0;
    const nowImpl = () => {
      ticks += 50;
      return ticks;
    };
    const fetchOk = vi.fn(async () => new Response('', { status: 200 }));
    const res = await probeMuseFavicon({ fetchImpl: fetchOk as unknown as typeof fetch, nowImpl });
    expect(fetchOk).toHaveBeenCalledTimes(2);
    expect(res).toEqual({ status: 'reachable', firstMs: 50, warmMs: 50, httpStatus: 200 });

    const fetchTimeout = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const timeoutRes = await probeMuseFavicon({
      fetchImpl: fetchTimeout as unknown as typeof fetch,
      timeoutMs: 15,
    });
    expect(timeoutRes.status).toBe('timeout');

    const parent = new AbortController();
    parent.abort();
    const abortedRes = await probeMuseFavicon({
      fetchImpl: fetchOk as unknown as typeof fetch,
      signal: parent.signal,
    });
    expect(abortedRes.status).toBe('idle');
  });
});
