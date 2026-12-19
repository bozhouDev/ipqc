import { describe, expect, it } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { classifyNetworkAndEnvRiskReasons } from '@/lib/probes/ai-platforms';
import {
  AI_RISK_RULE_GROUPS,
  evaluateAiEnvironmentRisk,
  evaluateIpReport,
  extractConciseScoreTags,
} from '@/lib/scoring';
import type { IpReport } from '@/types/ipqc';

type ReportWithReasonCode = IpReport & { ipTypeReasonCode?: string };

function makeOffline(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  return {
    datasetsLoaded: true,
    builtAt: '2026-12-09T00:00:00Z',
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
      ...overrides.asn,
    },
    geo: {
      countryCode: 'US',
      region: 'California',
      city: 'San Jose',
      source: 'DB-IP Lite',
      ...overrides.geo,
    },
    secondaryGeoCountry:
      'secondaryGeoCountry' in overrides ? overrides.secondaryGeoCountry! : 'US',
    registeredCountry:
      'registeredCountry' in overrides ? overrides.registeredCountry! : 'US',
    risk: {
      ipsumHits: 0,
      inBitwire: false,
      inBitwireInbound: false,
      isTorExit: false,
      isBotProxy: false,
      inSpamhausDrop: false,
      ...overrides.risk,
    },
    neighbor24: {
      cidr24: '129.250.35.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ...overrides.neighbor24,
    },
    cloud: {
      matched: false,
      provider: null,
      isDatacenter: false,
      isCdnEdge: false,
      isRelay: false,
      isVpn: false,
      ...overrides.cloud,
    },
    ...(overrides.datasetsLoaded !== undefined
      ? { datasetsLoaded: overrides.datasetsLoaded }
      : {}),
  };
}

const MAJOR_BACKBONE_SAMPLES = [
  { asn: 2914, ip: '129.250.35.250', org: 'NTT America Inc.', country: 'US' },
  { asn: 3356, ip: '4.2.2.1', org: 'Level 3 Parent LLC', country: 'US' },
  { asn: 174, ip: '154.54.1.1', org: 'Cogent Communications LLC', country: 'US' },
  { asn: 6461, ip: '64.125.29.1', org: 'Zayo Bandwidth', country: 'US' },
  { asn: 3257, ip: '89.149.180.1', org: 'GTT Communications Inc.', country: 'US' },
  { asn: 1299, ip: '213.155.130.1', org: 'Arelion Sweden AB', country: 'SE' },
] as const;

const ALL_16_BACKBONE_ASNS = [
  { asn: 174, org: 'Cogent Communications LLC', country: 'US' },
  { asn: 1299, org: 'Arelion Sweden AB', country: 'SE' },
  { asn: 2914, org: 'NTT America Inc.', country: 'US' },
  { asn: 3257, org: 'GTT Communications Inc.', country: 'US' },
  { asn: 3356, org: 'Level 3 Parent LLC', country: 'US' },
  { asn: 3491, org: 'PCCW Global (HK) Limited', country: 'HK' },
  { asn: 3549, org: 'Level 3 Parent LLC', country: 'US' },
  { asn: 5511, org: 'Orange S.A.', country: 'FR' },
  { asn: 6453, org: 'TATA COMMUNICATIONS (AMERICA) INC', country: 'US' },
  { asn: 6461, org: 'Zayo Bandwidth', country: 'US' },
  { asn: 6762, org: 'TELECOM ITALIA SPARKLE S.p.A.', country: 'IT' },
  { asn: 12956, org: 'TELEFONICA GLOBAL SOLUTIONS SL', country: 'ES' },
  { asn: 23764, org: 'China Telecom Global Limited', country: 'HK' },
  { asn: 1828, org: 'Unitas Global', country: 'US' },
  { asn: 30844, org: 'Liquid Telecommunications Ltd', country: 'GB' },
  { asn: 37704, org: 'TESPOK Nairobi IX', country: 'KE' },
] as const;

describe('backbone transit ASN rules (deterministic)', () => {
  it.each(MAJOR_BACKBONE_SAMPLES)(
    'classifies major backbone AS$asn ($org) as backbone_transit business with clean score 94 and no datacenter penalties',
    ({ asn, ip, org, country }) => {
      const report = evaluateIpReport({
        parsed: parseIp(ip)!,
        offline: makeOffline({
          asn: {
            asn,
            org,
            country,
            category: 'isp',
            networkRole: 'tier1_transit',
            handle: `AS${asn}`,
            domain: null,
            pollutionRate: 0.08,
            flaggedIps: 120,
            totalIpv4: 1500,
            inAsnDrop: false,
          },
          geo: { countryCode: country, region: null, city: null, source: 'DB-IP Lite' },
          secondaryGeoCountry: country,
          registeredCountry: country,
          neighbor24: {
            cidr24: parseIp(ip)!.cidr24,
            flaggedCount: 2,
            highConfidenceCount: 1,
          },
        }),
      }) as ReportWithReasonCode;

      expect(report.ipType).toBe('business');
      expect(report.ipTypeReasonCode).toBe('backbone_transit');
      expect(report.ipTypeLabel).toBe('骨干网');
      expect(report.flags.isDatacenter).toBe(false);
      // 骨干网可进入极度纯净档，网络类型仍独立判定。
      expect(report.score.grade).toBe('extremely_clean');
      expect(report.score.appliedCap).toBeNull();
      expect(report.score.value).toBe(94);
      expect(report.score.breakdown.some((b) => b.id === 'backbone_transit' && b.delta === -6)).toBe(true);
      expect(report.score.breakdown.some((b) => b.id === 'org_network')).toBe(false);
      // 不触发仅面向机房的 neighbor_minor_dc 与 asn_pollution
      expect(report.score.breakdown.some((b) => b.id === 'neighbor_minor_dc')).toBe(false);
      expect(report.score.breakdown.some((b) => b.id.startsWith('asn_pollution'))).toBe(false);

      const typeSig = report.signals.find((s) => s.id === 'sig-type');
      expect(typeSig?.status).toBe('notice');
      expect(typeSig?.value).toBe('骨干网');
      expect(typeSig?.severity).toBe('low');

      expect(extractConciseScoreTags(report)).toEqual(['骨干网', '未见黑名单']);
    },
  );

  it.each(ALL_16_BACKBONE_ASNS)(
    'classifies all 16 verified pure backbone/IXP ASNs including AS$asn ($org) as backbone_transit',
    ({ asn, org, country }) => {
      const report = evaluateIpReport({
        parsed: parseIp('12.34.56.10')!,
        offline: makeOffline({
          asn: {
            asn,
            org,
            country,
            category: 'isp',
            networkRole: 'tier1_transit',
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 1_000_000,
            inAsnDrop: false,
          },
          geo: { countryCode: country, region: null, city: null, source: 'DB-IP Lite' },
          secondaryGeoCountry: country,
          registeredCountry: country,
          neighbor24: { cidr24: '12.34.56.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
      }) as ReportWithReasonCode;

      expect(report.ipType).toBe('business');
      expect(report.ipTypeReasonCode).toBe('backbone_transit');
      expect(report.ipTypeLabel).toBe('骨干网');
      expect(report.flags.isDatacenter).toBe(false);
      expect(report.score.value).toBe(94);
    },
  );

  it.each([
    { asn: 6830, org: 'Liberty Global Europe Holding B.V.', country: 'NL' },
    { asn: 9304, org: 'HGC Global Communications Limited', country: 'HK' },
    { asn: 20055, org: 'Wholesail networks LLC', country: 'US' },
  ])(
    'does NOT treat mixed residential-access ASN AS$asn ($org) as backbone_transit',
    ({ asn, org, country }) => {
      const report = evaluateIpReport({
        parsed: parseIp('12.34.56.20')!,
        offline: makeOffline({
          asn: {
            asn,
            org,
            country,
            category: 'isp',
            networkRole: 'major_transit',
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 1_000_000,
            inAsnDrop: false,
          },
          geo: { countryCode: country, region: null, city: null, source: 'DB-IP Lite' },
          secondaryGeoCountry: country,
          registeredCountry: country,
          neighbor24: { cidr24: '12.34.56.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
      }) as ReportWithReasonCode;

      expect(report.ipType).toBe('isp_unverified');
      expect(report.ipTypeReasonCode).toBe('isp_unverified');
      expect(report.ipTypeReasonCode).not.toBe('backbone_transit');
      expect(report.score.value).toBe(96);
    },
  );

  it.each([
    { asn: 701, ip: '71.100.10.5', org: 'Verizon Business', country: 'US' },
    { asn: 3320, ip: '84.132.10.5', org: 'Deutsche Telekom AG', country: 'DE' },
    { asn: 7018, ip: '99.50.20.9', org: 'AT&T Enterprises LLC', country: 'US' },
    { asn: 2856, ip: '86.140.10.5', org: 'British Telecommunications Limited', country: 'GB' },
    { asn: 4713, ip: '27.114.0.5', org: 'NTT DOCOMO BUSINESS Inc.', country: 'JP' },
  ])(
    'preserves mixed Tier-1 residential ISP AS$asn ($org) as residential',
    ({ asn, ip, org, country }) => {
      const report = evaluateIpReport({
        parsed: parseIp(ip)!,
        offline: makeOffline({
          asn: {
            asn,
            org,
            country,
            category: 'isp',
            networkRole: 'tier1_transit',
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 10_000_000,
            inAsnDrop: false,
          },
          geo: { countryCode: country, region: null, city: null, source: 'DB-IP Lite' },
          secondaryGeoCountry: country,
          registeredCountry: country,
          neighbor24: { cidr24: parseIp(ip)!.cidr24, flaggedCount: 0, highConfidenceCount: 0 },
        }),
      }) as ReportWithReasonCode;

      expect(report.ipType).toBe('residential');
      expect(report.ipTypeReasonCode).toBe('known_residential_whitelist');
      expect(report.flags.isMobile).toBe(false);
      expect(report.flags.isDatacenter).toBe(false);
      expect(report.score.value).toBe(100);
    },
  );

  it('catches NordVPN exit under AS2856 BT via cloud.isVpn=true as datacenter + VPN (<= 58)', () => {
    const report = evaluateIpReport({
      parsed: parseIp('86.54.81.76')!,
      offline: makeOffline({
        asn: {
          asn: 2856,
          org: 'British Telecommunications Limited',
          country: 'GB',
          category: 'isp',
          networkRole: 'major_transit',
          handle: 'BT-UK-AS',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 101,
          totalIpv4: 13_874_176,
          inAsnDrop: false,
        },
        geo: { countryCode: 'GB', region: 'England', city: 'London', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'GB',
        registeredCountry: 'GB',
        neighbor24: { cidr24: '86.54.81.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        cloud: {
          matched: true,
          provider: 'NordVPN',
          isDatacenter: false,
          isCdnEdge: false,
          isRelay: false,
          isVpn: true,
        },
      }),
    });

    expect(report.ipType).toBe('datacenter');
    expect(report.flags.isDatacenter).toBe(true);
    expect(report.flags.isVpn).toBe(true);
    expect(report.score.value!).toBeLessThanOrEqual(58);
  });
});

describe('RESIDENTIAL_ISP_KEYWORDS narrowing (both direct & hosting-suppression branches, offline + online.org)', () => {
  const nonResidentialSamples = [
    { org: 'NTT America', expectedType: 'unknown' as const },
    { org: 'XYZ Telecom', expectedType: 'unknown' as const },
    { org: 'Fast Fiber Hosting', expectedType: 'datacenter' as const },
    { org: 'Broadband Cloud', expectedType: 'datacenter' as const },
    { org: 'Cable Server', expectedType: 'datacenter' as const },
  ];

  it.each(nonResidentialSamples)(
    'does NOT classify offline org "$org" as residential (expected: $expectedType)',
    ({ org, expectedType }) => {
      const report = evaluateIpReport({
        parsed: parseIp('12.34.56.50')!,
        offline: makeOffline({
          asn: {
            asn: 64500,
            org,
            country: 'US',
            category: null,
            networkRole: null,
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 65536,
            inAsnDrop: false,
          },
          neighbor24: { cidr24: '12.34.56.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
      });

      expect(report.ipType).toBe(expectedType);
      expect(report.ipType).not.toBe('residential');
      expect(report.flags.isDatacenter).toBe(expectedType === 'datacenter');
    },
  );

  it.each(nonResidentialSamples)(
    'does NOT classify online.org "$org" as residential when offline org is null (expected: $expectedType)',
    ({ org, expectedType }) => {
      const report = evaluateIpReport({
        parsed: parseIp('12.34.56.51')!,
        offline: makeOffline({
          asn: {
            asn: 64500,
            org: null,
            country: 'US',
            category: null,
            networkRole: null,
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 65536,
            inAsnDrop: false,
          },
          neighbor24: { cidr24: '12.34.56.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
        online: {
          source: 'ipwho.is',
          fetchedAt: '2026-12-09T00:00:00Z',
          asn: 64500,
          org,
        },
      });

      expect(report.ipType).toBe(expectedType);
      expect(report.ipType).not.toBe('residential');
      expect(report.flags.isDatacenter).toBe(expectedType === 'datacenter');
    },
  );

  it.each(['China Telecom', 'Deutsche Telekom', 'British Telecom'])(
    'keeps exact residential ISP keyword match out of datacenter and routes unknown ASN "%s" to isp_unverified',
    (org) => {
      const report = evaluateIpReport({
        parsed: parseIp('12.34.56.52')!,
        offline: makeOffline({
          asn: {
            asn: 64501,
            org,
            country: 'US',
            category: null,
            networkRole: null,
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 65536,
            inAsnDrop: false,
          },
          neighbor24: { cidr24: '12.34.56.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
      }) as ReportWithReasonCode;

      expect(report.ipType).toBe('isp_unverified');
      expect(report.ipTypeReasonCode).toBe('isp_unverified');
      expect(report.flags.isDatacenter).toBe(false);
      expect(report.score.value).toBe(96);
    },
  );
});

describe('DNSBL exemption matrix by list nature and network type', () => {
  type NetKind = 'residential' | 'mobile' | 'isp_unverified' | 'backbone_transit' | 'datacenter';

  function evalDnsblCase(netKind: NetKind, dnsblHits: string[]) {
    const offlineByKind: Record<NetKind, OfflineLookupResult> = {
      residential: makeOffline({
        asn: {
          asn: 9506,
          org: 'SingNet Pte Ltd',
          country: 'SG',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 500_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'SG', region: null, city: 'Singapore', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'SG',
        registeredCountry: 'SG',
        neighbor24: { cidr24: '116.14.10.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      mobile: makeOffline({
        asn: {
          asn: 21928,
          org: 'T-Mobile USA, Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 5_000_000,
          inAsnDrop: false,
        },
        neighbor24: { cidr24: '172.58.100.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      isp_unverified: makeOffline({
        asn: {
          asn: 38091,
          org: 'LG HelloVision Corp.',
          country: 'KR',
          category: 'isp',
          networkRole: 'stub',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 500_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'KR', region: null, city: 'Seoul', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'KR',
        registeredCountry: 'KR',
        neighbor24: { cidr24: '1.11.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      backbone_transit: makeOffline({
        asn: {
          asn: 2914,
          org: 'NTT America Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'tier1_transit',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 4_854_528,
          inAsnDrop: false,
        },
        neighbor24: { cidr24: '129.250.35.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      datacenter: makeOffline({
        asn: {
          asn: 24940,
          org: 'Hetzner Online GmbH',
          country: 'DE',
          category: 'hosting',
          networkRole: 'midsize_transit',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 1_500_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'DE', region: null, city: 'Falkenstein', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'DE',
        registeredCountry: 'DE',
        neighbor24: { cidr24: '5.9.1.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        cloud: {
          matched: true,
          provider: 'Hetzner',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
    };

    const ipByKind: Record<NetKind, string> = {
      residential: '116.14.10.5',
      mobile: '172.58.100.50',
      isp_unverified: '1.11.20.10',
      backbone_transit: '129.250.35.250',
      datacenter: '5.9.1.1',
    };

    return evaluateIpReport({
      parsed: parseIp(ipByKind[netKind])!,
      offline: offlineByKind[netKind],
      ...(netKind === 'residential'
        ? {
            ptr: {
              status: 'found',
              hostname: 'bb116-14-10-5.singnet.com.sg',
              forwardConfirmed: true,
              ownershipVerified: true,
            },
          }
        : {}),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-09T00:00:00Z',
        dnsblHits,
        dnsblChecked: 5,
      },
    });
  }

  const mailPolicyLists = ['Barracuda', 'SpamCop', 'UCEPROTECT L1', 'S5H'] as const;
  const accessKinds: NetKind[] = ['residential', 'mobile', 'isp_unverified'];
  const nonAccessKinds: NetKind[] = ['backbone_transit', 'datacenter'];

  it('keeps clean transit above cloud hosting and below verified home access', () => {
    const score = (kind: NetKind) => evalDnsblCase(kind, []).score.value;
    expect([score('datacenter'), score('backbone_transit'), score('mobile'), score('residential')])
      .toEqual([85, 94, 94, 100]);
  });

  for (const netKind of accessKinds) {
    for (const list of mailPolicyLists) {
      it(`exempts single mail_policy DNSBL (${list}) on ${netKind}`, () => {
        const rep = evalDnsblCase(netKind, [list]);
        expect(rep.flags.isAbuser).toBe(false);
        expect(rep.flags.effectiveDnsblHits).toEqual([]);
        expect(rep.score.appliedCap).toBeNull();
        expect(rep.score.value).toBe(
          netKind === 'residential' ? 100 : netKind === 'isp_unverified' ? 96 : 94,
        );
      });
    }

    it(`does NOT exempt attack DNSBL (Blocklist.de) on ${netKind}`, () => {
      const rep = evalDnsblCase(netKind, ['Blocklist.de']);
      expect(rep.flags.isAbuser).toBe(true);
      expect(rep.flags.effectiveDnsblHits).toEqual(['Blocklist.de']);
      expect(rep.score.value!).toBeLessThanOrEqual(65);
    });

    it(`does NOT exempt double DNSBL hits on ${netKind}`, () => {
      const rep = evalDnsblCase(netKind, ['Barracuda', 'SpamCop']);
      expect(rep.flags.isAbuser).toBe(true);
      expect(rep.flags.effectiveDnsblHits).toEqual(['Barracuda', 'SpamCop']);
      expect(rep.score.value!).toBeLessThanOrEqual(48);
    });
  }

  for (const netKind of nonAccessKinds) {
    for (const list of [...mailPolicyLists, 'Blocklist.de']) {
      it(`does NOT exempt single DNSBL (${list}) on ${netKind}`, () => {
        const rep = evalDnsblCase(netKind, [list]);
        expect(rep.flags.isAbuser).toBe(true);
        expect(rep.flags.effectiveDnsblHits).toEqual([list]);
        expect(rep.score.value!).toBeLessThanOrEqual(65);
      });
    }

    it(`applies multi-hit cap <= 48 for double DNSBL hits on ${netKind}`, () => {
      const rep = evalDnsblCase(netKind, ['Blocklist.de', 'Barracuda']);
      expect(rep.flags.isAbuser).toBe(true);
      expect(rep.flags.effectiveDnsblHits).toEqual(['Blocklist.de', 'Barracuda']);
      expect(rep.score.value!).toBeLessThanOrEqual(48);
    });
  }
});

describe('AI risk assessment for backbone_transit', () => {
  function buildCleanBackboneReport(): IpReport {
    return evaluateIpReport({
      parsed: parseIp('129.250.35.250')!,
      offline: makeOffline({
        asn: {
          asn: 2914,
          org: 'NTT America Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'tier1_transit',
          handle: 'NTT-DATA-2914',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 4_854_528,
          inAsnDrop: false,
        },
        neighbor24: { cidr24: '129.250.35.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
    });
  }

  it.each([
    { platform: 'claude' as const, impact: -6, cap: undefined, score: 94 },
    { platform: 'chatgpt' as const, impact: -6, cap: undefined, score: 94 },
    { platform: 'gemini' as const, impact: -8, cap: 84, score: 84 },
  ])(
    'scores clean transit at $score for $platform and matches the public rule table',
    ({ platform, impact, cap, score }) => {
      const report = buildCleanBackboneReport();
      const assessment = evaluateAiEnvironmentRisk({
        platform,
        mode: 'lookup',
        ipReport: report,
      });

      const factor = assessment.factors.find((f) => f.id === 'backbone_transit');
      expect(factor).toBeDefined();
      expect(factor?.impact).toBe(impact);
      expect(factor?.hardCap).toBe(cap);
      expect(`${factor?.label} ${factor?.detail}`).toContain('骨干转接网络');
      expect(`${factor?.label} ${factor?.detail}`).not.toContain('机房');
      expect(assessment.score).toBe(score);
      expect(assessment.hardCapApplied?.cap).toBe(cap);
      expect(assessment.checks.find((item) => item.key === 'ip_reputation')?.status)
        .toBe(cap ? 'warn' : 'notice');
      const row = AI_RISK_RULE_GROUPS.find((group) => group.platform === platform)
        ?.rules.find((rule) => rule.id === 'backbone_transit');
      expect(row).toMatchObject({ numericDelta: impact, numericCap: cap ?? null });
      expect(assessment.factors.some((item) => item.id === 'datacenter_clean')).toBe(false);
    },
  );

  it('classifies backbone_transit into datacenterOnly reasons with "属于骨干转接网络" copy', () => {
    const report = buildCleanBackboneReport();
    const reasons = classifyNetworkAndEnvRiskReasons({ ipReport: report });
    expect(reasons.elevated).toEqual([]);
    expect(reasons.datacenterOnly.length).toBe(1);
    expect(reasons.datacenterOnly[0]).toContain('属于骨干转接网络');
    expect(reasons.datacenterOnly[0]).not.toContain('机房');
  });
});

describe('Evidence-gated residential scoring, isp_unverified (-4), and PTR FCrDNS upgrade', () => {
  it('classifies unverified stub ISP without PTR as isp_unverified (-4, clean score 96) with neutral AI risk', () => {
    const report = evaluateIpReport({
      parsed: parseIp('1.11.20.10')!,
      offline: makeOffline({
        asn: {
          asn: 38091,
          org: 'LG HelloVision Corp.',
          country: 'KR',
          category: 'isp',
          networkRole: 'stub',
          handle: 'HELLONET-AS',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 500_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'KR', region: null, city: 'Seoul', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'KR',
        registeredCountry: 'KR',
        neighbor24: { cidr24: '1.11.20.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      ptr: {
        status: 'nxdomain',
        hostname: null,
        forwardConfirmed: false,
        ownershipVerified: false,
        queriedAt: '2026-12-09T00:00:00.000Z',
        source: 'Cloudflare DoH PTR',
      },
    }) as ReportWithReasonCode;

    expect(report.ipType).toBe('isp_unverified');
    expect(report.ipTypeLabel).toBe('运营商网络 · 未确认家宽');
    expect(report.ipTypeReasonCode).toBe('isp_unverified');
    expect(report.flags.isDatacenter).toBe(false);
    expect(report.score.value).toBe(96);
    expect(report.score.grade).toBe('extremely_clean');
    expect(report.score.breakdown.some((b) => b.id === 'isp_unverified' && b.delta === -4)).toBe(true);
    expect(extractConciseScoreTags(report)).toEqual(['未确认家宽', '未见黑名单']);
    expect(report.ipTypeEvidence).toContain('AS38091');
    expect(report.ipTypeEvidence).toContain('运营商未确认家庭接入');
    expect(report.ipTypeEvidence).toContain('无反向解析');
    expect(report.ipTypeEvidence).not.toContain('1.11.20.10');

    // AI risk is completely neutral (0 type penalty)
    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const ai = evaluateAiEnvironmentRisk({ platform, mode: 'lookup', ipReport: report });
      expect(ai.score).toBe(100);
      expect(ai.factors.every((f) => f.impact >= 0)).toBe(true);
    }
    const reasons = classifyNetworkAndEnvRiskReasons({ ipReport: report });
    expect(reasons.all).toEqual([]);
  });

  it('upgrades AS11339 Haxtun stub ISP to residential when FCrDNS-confirmed PTR verifies ownership, without leaking IP/hostname in ipTypeEvidence', () => {
    const haxtunOffline = makeOffline({
      asn: {
        asn: 11339,
        org: 'Haxtun Telephone Company',
        country: 'US',
        category: 'isp',
        networkRole: 'stub',
        handle: 'HAX-ASN-01',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 4096,
        inAsnDrop: false,
      },
      geo: { countryCode: 'US', region: 'Colorado', city: 'Haxtun', source: 'DB-IP Lite' },
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      neighbor24: { cidr24: '67.223.196.0/24', flaggedCount: 0, highConfidenceCount: 0 },
    });

    const upgraded = evaluateIpReport({
      parsed: parseIp('67.223.196.10')!,
      offline: haxtunOffline,
      ptr: {
        status: 'found',
        hostname: '67-223-196-10.haxtuntel.net',
        forwardConfirmed: true,
        ownershipVerified: false, // engine must compute authoritatively
        queriedAt: '2026-12-09T00:00:00.000Z',
        source: 'Cloudflare DoH PTR',
      },
    }) as ReportWithReasonCode;

    expect(upgraded.ipType).toBe('residential');
    expect(upgraded.ipTypeLabel).toBe('住宅家宽');
    expect(upgraded.ipTypeReasonCode).toBe('ptr_verified_residential');
    expect(upgraded.ptr?.ownershipVerified).toBe(true);
    expect(upgraded.score.value).toBe(100);
    expect(upgraded.ipTypeEvidence).toContain('AS11339');
    expect(upgraded.ipTypeEvidence).toContain('反向解析已验证归属');
    expect(upgraded.ipTypeEvidence).not.toContain('67.223.196.10');
    expect(upgraded.ipTypeEvidence).not.toContain('67-223-196-10.haxtuntel.net');

    // Without forward confirmation, AS11339 stub stays isp_unverified (96)
    const unconfirmed = evaluateIpReport({
      parsed: parseIp('67.223.196.10')!,
      offline: haxtunOffline,
      ptr: {
        status: 'found',
        hostname: '67-223-196-10.haxtuntel.net',
        forwardConfirmed: false,
        ownershipVerified: true, // even if caller tries to force true, engine must reject!
        queriedAt: '2026-12-09T00:00:00.000Z',
        source: 'Cloudflare DoH PTR',
      },
    }) as ReportWithReasonCode;

    expect(unconfirmed.ipType).toBe('isp_unverified');
    expect(unconfirmed.ptr?.ownershipVerified).toBe(false);
    expect(unconfirmed.score.value).toBe(96);
  });

  it('never upgrades backbone ASNs (e.g. AS2914 NTT America) to residential even if PTR looks residential', () => {
    const report = evaluateIpReport({
      parsed: parseIp('129.250.35.250')!,
      offline: makeOffline({
        asn: {
          asn: 2914,
          org: 'NTT America Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'tier1_transit',
          handle: 'NTT-DATA-2914',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 4_854_528,
          inAsnDrop: false,
        },
        neighbor24: { cidr24: '129.250.35.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      ptr: {
        status: 'found',
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
        queriedAt: '2026-12-09T00:00:00.000Z',
        source: 'Cloudflare DoH PTR',
      },
    }) as ReportWithReasonCode;

    expect(report.ipType).toBe('business');
    expect(report.ipTypeReasonCode).toBe('backbone_transit');
    expect(report.ipTypeLabel).toBe('骨干网');
    expect(report.ptr?.ownershipVerified).toBe(false);
    expect(report.score.value).toBe(94);
    expect(report.ipTypeEvidence).toContain('AS2914');
    expect(report.ipTypeEvidence).toContain('骨干转接网络');
    expect(report.ipTypeEvidence).not.toContain('129.250.35.250');
    expect(report.ipTypeEvidence).not.toContain('comcast.net');
  });

  it('downgrades unverified ipverse access_provider without whitelist/PTR/RDAP to isp_unverified (-4), and upgrades when RDAP confirms native_isp', () => {
    const accessProviderOffline = makeOffline({
      asn: {
        asn: 45996,
        org: 'DAOU TECHNOLOGY',
        country: 'KR',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'DAOU-KR',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 500_000,
        inAsnDrop: false,
      },
      geo: { countryCode: 'KR', region: null, city: 'Seoul', source: 'DB-IP Lite' },
      secondaryGeoCountry: 'KR',
      registeredCountry: 'KR',
      neighbor24: { cidr24: '1.11.92.0/24', flaggedCount: 0, highConfidenceCount: 0 },
    });

    const unverified = evaluateIpReport({
      parsed: parseIp('1.11.92.10')!,
      offline: accessProviderOffline,
    }) as ReportWithReasonCode;
    expect(unverified.ipType).toBe('isp_unverified');
    expect(unverified.ipTypeReasonCode).toBe('isp_unverified');
    expect(unverified.score.value).toBe(96);

    const rdapVerified = evaluateIpReport({
      parsed: parseIp('1.11.92.10')!,
      offline: accessProviderOffline,
      online: {
        source: 'Engine RDAP',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: 'NET-1-11-92-0-24',
          name: 'DAOU-TECH-KR',
          rawType: 'ASSIGNED PORTABLE',
          rdapStatus: ['active'],
          range: { start: '1.11.92.0', end: '1.11.92.255' },
          directRegistrant: {
            name: 'DAOU TECHNOLOGY Inc.',
            handle: 'DTI-AP',
            source: 'APNIC RDAP',
          },
          curatedMatch: null,
          keywordTags: { hosting: [], access: [], static: [] },
          rwhoisHint: false,
          officialUrl: 'https://rdap.apnic.net/ip/1.11.92.10',
        },
      },
    }) as ReportWithReasonCode;
    expect(rdapVerified.ipType).toBe('residential');
    expect(rdapVerified.ipTypeReasonCode).toBe('isp_access_provider');
    expect(rdapVerified.subleaseInfo?.status).toBe('native_isp');
    expect(rdapVerified.score.value).toBe(100);
  });
});
