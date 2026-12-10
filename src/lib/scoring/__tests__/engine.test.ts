import { describe, expect, it } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import { type OfflineLookupResult } from '@/lib/datasets/store';
import {
  evaluateIpReport,
  extractConciseScoreTags,
  gradeFromScore,
  normalizeCityName,
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_MODEL_VERSION,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
} from '@/lib/scoring';
import {
  ATTACK_DNSBL_NAMES,
  DNSBL_RULES_TABLE,
  MAIL_POLICY_DNSBL_NAMES,
  PROXY_ABUSE_DNSBL_NAMES,
  TOR_EXIT_DNSBL_NAMES,
} from '@/lib/scoring/rules-metadata';

function makeOffline(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  return {
    datasetsLoaded: true,
    builtAt: '2026-12-08T00:00:00Z',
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
      cidr24: '73.158.20.0/24',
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

describe('scoring engine unit rules', () => {
  it('scores clean residential ISP 95-100 (极度纯净)', () => {
    const report = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
    });
    expect(report.score.value).toBe(100);
    expect(report.score.grade).toBe('extremely_clean');
    expect(report.ipType).toBe('residential');
    expect(report.nativeCheck.status).toBe('native');
    expect(report.nativeCheck.note).toContain('一致不等于一定原生');
  });

  it('does NOT penalize restricted-region clean residential IPs on purity score', () => {
    const report = evaluateIpReport({
      parsed: parseIp('218.2.2.2')!,
      offline: makeOffline({
        asn: {
          asn: 4134,
          org: 'CHINANET-BACKBONE',
          country: 'CN',
          category: 'isp',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 80_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'CN', region: 'Jiangsu', city: 'Nanjing', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'CN',
        registeredCountry: 'CN',
      }),
    });
    expect(report.score.value).toBeGreaterThanOrEqual(95);
    expect(report.score.grade).toBe('extremely_clean');
  });

  it('caps Tor exit nodes at <= 30 (anti-happy-table)', () => {
    const report = evaluateIpReport({
      parsed: parseIp('204.8.96.141')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 2,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: true,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        neighbor24: { cidr24: '204.8.96.0/24', flaggedCount: 100, highConfidenceCount: 50 },
      }),
    });
    expect(report.score.value).not.toBeNull();
    expect(report.score.value!).toBeLessThanOrEqual(30);
    expect(report.flags.isTor).toBe(true);
    expect(report.score.breakdown.some((b) => b.id === 'tor_exit')).toBe(true);
  });

  it('scores clean cloud datacenter moderately (70-86) without violently zeroing it', () => {
    const report = evaluateIpReport({
      parsed: parseIp('5.9.1.1')!,
      offline: makeOffline({
        asn: {
          asn: 24940,
          org: 'Hetzner Online GmbH',
          country: 'DE',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.0005,
          flaggedIps: 50,
          totalIpv4: 1_500_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'DE', region: 'Saxony', city: 'Falkenstein', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'DE',
        registeredCountry: 'DE',
        cloud: {
          matched: true,
          provider: 'Hetzner',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
    });
    expect(report.ipType).toBe('datacenter');
    expect(report.score.value!).toBeGreaterThanOrEqual(75);
    expect(report.score.value!).toBeLessThanOrEqual(86);
  });

  it('separates dirty VPS + ipsum hits clearly below 50', () => {
    const report = evaluateIpReport({
      parsed: parseIp('167.99.98.129')!,
      offline: makeOffline({
        asn: {
          asn: 14061,
          org: 'DigitalOcean, LLC',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.02,
          flaggedIps: 5000,
          totalIpv4: 2_000_000,
          inAsnDrop: false,
        },
        risk: {
          ipsumHits: 7,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        cloud: {
          matched: true,
          provider: 'DigitalOcean',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
    });
    expect(report.score.value!).toBeLessThanOrEqual(48);
  });

  it('exempts Apple iCloud Private Relay from heavy datacenter/proxy penalties', () => {
    const report = evaluateIpReport({
      parsed: parseIp('172.224.226.1')!,
      offline: makeOffline({
        asn: {
          asn: 36183,
          org: 'Akamai Technologies, Inc.',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 1_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'GB', region: 'England', city: 'London', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'GB',
        registeredCountry: 'US',
        cloud: {
          matched: true,
          provider: 'Apple Private Relay',
          isDatacenter: false,
          isCdnEdge: false,
          isRelay: true,
          isVpn: false,
        },
      }),
    });
    expect(report.flags.isRelay).toBe(true);
    expect(report.score.value!).toBeGreaterThanOrEqual(75);
    expect(report.score.value!).toBeLessThanOrEqual(88);
  });

  it('handles Anycast public DNS without false broadcast or single-source VPN penalties', () => {
    const report = evaluateIpReport({
      parsed: parseIp('8.8.8.8')!,
      offline: makeOffline({
        asn: {
          asn: 15169,
          org: 'Google LLC',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 10_000_000,
          inAsnDrop: false,
        },
        cloud: {
          matched: true,
          provider: 'Google',
          isDatacenter: true,
          isCdnEdge: true,
          isRelay: false,
          isVpn: false,
        },
      }),
      online: {
        source: 'mock',
        fetchedAt: '2026-12-08T00:00:00Z',
        isVpn: true, // 模拟误报单源 VPN
      },
    });
    expect(report.flags.isVpn).toBe(false);
    expect(report.nativeCheck.status).toBe('unknown');
    expect(report.score.value!).toBeGreaterThanOrEqual(75);
    expect(report.score.value!).toBeLessThanOrEqual(88);
  });

  it('refuses to output a score when evidence is insufficient or IP is private', () => {
    const priv = evaluateIpReport({
      parsed: parseIp('192.168.1.10')!,
      offline: makeOffline({ datasetsLoaded: false }),
    });
    expect(priv.score.value).toBeNull();
    expect(priv.score.insufficientEvidence).toBe(true);

    const noEvidence = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline({
        datasetsLoaded: false,
        asn: {
          asn: null,
          org: null,
          country: null,
          category: null,
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: null,
          flaggedIps: 0,
          totalIpv4: 0,
          inAsnDrop: false,
        },
        geo: { countryCode: null, region: null, city: null, source: null },
        secondaryGeoCountry: null,
      }),
    });
    expect(noEvidence.score.value).toBeNull();
    expect(noEvidence.score.grade).toBe('insufficient');
  });

  it('exempts clean access-network IP only for single mail-policy DNSBL (e.g. Barracuda), NOT attack lists like Blocklist.de', () => {
    const singtelOffline = makeOffline({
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
    });

    const mailPolicyReport = evaluateIpReport({
      parsed: parseIp('116.14.10.5')!,
      offline: singtelOffline,
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-08T00:00:00Z',
        dnsblHits: ['Barracuda'],
        dnsblChecked: 5,
      },
    });
    expect(mailPolicyReport.score.value).toBe(100);
    expect(mailPolicyReport.score.grade).toBe('extremely_clean');
    expect(mailPolicyReport.flags.isAbuser).toBe(false);
    expect(mailPolicyReport.score.appliedCap).toBeNull();

    const attackListReport = evaluateIpReport({
      parsed: parseIp('116.14.10.5')!,
      offline: singtelOffline,
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-08T00:00:00Z',
        dnsblHits: ['Blocklist.de'],
        dnsblChecked: 5,
      },
    });
    expect(attackListReport.flags.isAbuser).toBe(true);
    expect(attackListReport.flags.effectiveDnsblHits).toEqual(['Blocklist.de']);
    expect(attackListReport.score.value).toBeLessThanOrEqual(65);
    expect(attackListReport.score.appliedCap?.cap).toBe(65);
  });

  it('attenuates correlated bitwire + DNSBL deductions when ipsum >= 3 to preserve dirty-VPS vs Tor gradient', () => {
    const report = evaluateIpReport({
      parsed: parseIp('167.99.98.129')!,
      offline: makeOffline({
        asn: {
          asn: 14061,
          org: 'DigitalOcean, LLC',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.0038,
          flaggedIps: 5000,
          totalIpv4: 2_000_000,
          inAsnDrop: false,
        },
        risk: {
          ipsumHits: 7,
          inBitwire: true,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        cloud: {
          matched: true,
          provider: 'DigitalOcean',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-08T00:00:00Z',
        dnsblHits: ['Blocklist.de', 'S5H'],
        dnsblChecked: 5,
      },
    });
    expect(report.score.value!).toBeGreaterThanOrEqual(20);
    expect(report.score.value!).toBeLessThanOrEqual(45);
  });

  it('normalizes parenthetical and administrative city suffixes to prevent false geo discrepancy', () => {
    expect(normalizeCityName('Los Angeles (Downtown Los Angeles)')).toBe('los angeles');
    expect(normalizeCityName('Los Angeles')).toBe('los angeles');
    expect(normalizeCityName('Chiyoda City')).toBe('chiyoda');
    expect(normalizeCityName('Chiyoda-ku')).toBe('chiyoda');
    expect(normalizeCityName('Moscow (Tsentralny)')).toBe('moscow');

    // 同城括号差异不应判分歧
    const sameCityReport = evaluateIpReport({
      parsed: parseIp('203.0.113.16')!,
      offline: makeOffline({
        geo: {
          countryCode: 'US',
          region: 'California',
          city: 'Los Angeles (Downtown Los Angeles)',
          source: 'DB-IP Lite',
        },
        secondaryGeoCountry: 'US',
      }),
      online: {
        source: 'ipwho.is',
        fetchedAt: '2026-12-09T00:00:00Z',
        geo: {
          source: 'ipwho.is',
          countryCode: 'US',
          countryName: '美国',
          region: 'California',
          city: 'Los Angeles',
        },
      },
    });
    expect(sameCityReport.geo.discrepancyLevel).toBe('none');
    expect(sameCityReport.geo.hasDiscrepancy).toBe(false);
    expect(sameCityReport.geo.sourceCount).toBe(3);

    // 同国不同城仅标 city，不扣跨国分歧分
    const diffCityReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline({
        geo: { countryCode: 'US', region: 'CA', city: 'San Jose', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'US',
      }),
      online: {
        source: 'ipwho.is',
        fetchedAt: '2026-12-09T00:00:00Z',
        geo: {
          source: 'ipwho.is',
          countryCode: 'US',
          countryName: '美国',
          region: 'CA',
          city: 'Palo Alto',
        },
      },
    });
    expect(diffCityReport.geo.discrepancyLevel).toBe('city');
    expect(diffCityReport.geo.hasDiscrepancy).toBe(true);
    expect(diffCityReport.score.breakdown.some((b) => b.id === 'geo_country_split')).toBe(false);

    // 单地理源不报“多库一致”
    const singleSourceReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline({ secondaryGeoCountry: null }),
    });
    expect(singleSourceReport.geo.sourceCount).toBe(1);
    expect(singleSourceReport.geo.discrepancyLevel).toBe('none');
    const geoSig = singleSourceReport.signals.find((s) => s.id === 'sig-geo');
    expect(geoSig?.value).toContain('仅 1 个来源');
    expect(geoSig?.reason).not.toContain('定位一致');
  });

  it('unifies blacklist summary across IPsum, Bitwire, Spamhaus DROP/ASN-DROP, Avastel, and effective DNSBL', () => {
    const dropReport = evaluateIpReport({
      parsed: parseIp('45.194.92.46')!,
      offline: makeOffline({
        asn: {
          asn: 215925,
          org: 'VPSVAULT',
          country: 'CA',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.6,
          flaggedIps: 500,
          totalIpv4: 1000,
          inAsnDrop: true,
        },
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: true,
          inSpamhausDrop: true,
        },
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-09T00:00:00Z',
        dnsblHits: ['Blocklist.de'],
        dnsblChecked: 5,
      },
    });
    expect(dropReport.flags.inSpamhausDrop).toBe(true);
    expect(dropReport.flags.inAsnDrop).toBe(true);
    expect(dropReport.flags.isBotProxy).toBe(true);
    expect(dropReport.flags.effectiveDnsblHits).toEqual(['Blocklist.de']);
    expect(dropReport.flags.blacklistHitCount).toBe(4);
    expect(dropReport.flags.blacklistSummary).toContain('Spamhaus DROP');
    expect(dropReport.flags.blacklistSummary).toContain('Spamhaus ASN-DROP');
    expect(dropReport.flags.blacklistSummary).toContain('Avastel');
    expect(dropReport.flags.blacklistSummary).toContain('DNSBL(Blocklist.de)');
    const blSig = dropReport.signals.find((s) => s.id === 'sig-blacklist');
    expect(blSig?.value).toBe(dropReport.flags.blacklistSummary);
  });

  it('keeps SCORING_RULES_TABLE / SCORING_CONSTANTS strictly aligned with live engine.ts deductions', () => {
    expect(SCORING_MODEL_VERSION).toBe('v1.5');
    expect(SCORING_TIERS[0].description).toBe('未见黑名单与异常记录的高信誉接入网段。');
    expect(SCORING_TIERS[0].description).not.toContain('干净住宅家宽');
    expect(SCORING_TIERS.length).toBe(6);
    expect(SCORING_DATA_SOURCES.length).toBeGreaterThanOrEqual(12);
    expect(JSON.stringify(SCORING_DATA_SOURCES)).toContain('RouteViews');
    expect(JSON.stringify(SCORING_DATA_SOURCES)).toContain('RIPE RIS');
    expect(JSON.stringify(SCORING_DATA_SOURCES)).toContain('DroneBL');

    expect(DNSBL_RULES_TABLE.length).toBeGreaterThanOrEqual(50);
    expect(MAIL_POLICY_DNSBL_NAMES.has('0spam')).toBe(true);
    expect(MAIL_POLICY_DNSBL_NAMES.has('JustSpam')).toBe(true);
    expect(ATTACK_DNSBL_NAMES.has('DroneBL')).toBe(true);
    expect(PROXY_ABUSE_DNSBL_NAMES.has('DroneBL')).toBe(true);
    expect(TOR_EXIT_DNSBL_NAMES.has('dan.me.uk Tor Exit')).toBe(true);

    const byId = new Map(SCORING_RULES_TABLE.map((r) => [r.id, r]));
    expect(byId.get('tor_exit')?.numericDelta).toBe(SCORING_CONSTANTS.torExit.delta);
    expect(byId.get('tor_exit')?.numericCap).toBe(SCORING_CONSTANTS.torExit.cap);
    expect(byId.get('ipsum_extreme')?.numericDelta).toBe(SCORING_CONSTANTS.ipsum.extreme.delta);
    expect(byId.get('ipsum_extreme')?.numericCap).toBe(SCORING_CONSTANTS.ipsum.extreme.cap);
    expect(byId.get('ipsum_critical')?.numericDelta).toBe(SCORING_CONSTANTS.ipsum.critical.delta);
    expect(byId.get('ipsum_critical')?.numericCap).toBe(SCORING_CONSTANTS.ipsum.critical.cap);
    expect(byId.get('vpn_confirmed')?.numericDelta).toBe(SCORING_CONSTANTS.vpnConfirmed.delta);
    expect(byId.get('vpn_confirmed')?.numericCap).toBe(SCORING_CONSTANTS.vpnConfirmed.cap);
    expect(byId.get('spamhaus_drop')?.numericDelta).toBe(SCORING_CONSTANTS.spamhausDrop.delta);
    expect(byId.get('datacenter_type')?.numericDelta).toBe(SCORING_CONSTANTS.datacenter.delta);
    expect(byId.get('isp_unverified')?.numericDelta).toBe(SCORING_CONSTANTS.ispUnverified.delta);
    expect(SCORING_CONSTANTS.ispUnverified.delta).toBe(-4);
    expect(JSON.stringify(SCORING_RULES_TABLE)).not.toMatch(/v\d+\.\d+/i);

    // 实测 Tor 引擎输出与规则表一致
    const torReport = evaluateIpReport({
      parsed: parseIp('204.8.96.141')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: true,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
      }),
    });
    expect(torReport.score.modelVersion).toBe(SCORING_MODEL_VERSION);
    const torItem = torReport.score.breakdown.find((b) => b.id === 'tor_exit');
    expect(torItem?.delta).toBe(byId.get('tor_exit')?.numericDelta);
    expect(torItem?.cap).toBe(byId.get('tor_exit')?.numericCap);

    // 实测 IPsum 6 源引擎输出与规则表一致
    const ipsumReport = evaluateIpReport({
      parsed: parseIp('167.99.98.129')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 6,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
      }),
    });
    const ipsumItem = ipsumReport.score.breakdown.find((b) => b.id === 'ipsum_critical');
    expect(ipsumItem?.delta).toBe(byId.get('ipsum_critical')?.numericDelta);
    expect(ipsumItem?.cap).toBe(byId.get('ipsum_critical')?.numericCap);
  });

  it('maps all 6 purity tiers, exact score boundaries, and riskScore = 100 - value consistently', () => {
    // 1. Validate SCORING_TIERS forms a contiguous 100 -> 0 partition with exact risk ranges
    expect(SCORING_TIERS).toHaveLength(6);
    expect(SCORING_TIERS[0].max).toBe(100);
    expect(SCORING_TIERS[SCORING_TIERS.length - 1].min).toBe(0);
    for (let i = 0; i < SCORING_TIERS.length; i++) {
      const tier = SCORING_TIERS[i];
      expect(tier.riskMin).toBe(100 - tier.max);
      expect(tier.riskMax).toBe(100 - tier.min);
      expect(tier.shortLabel.length).toBeLessThanOrEqual(4);
      if (i > 0) {
        expect(SCORING_TIERS[i - 1].min).toBe(tier.max + 1);
      }
    }

    // 2. Boundary checks across every single tier transition
    const cases: Array<{
      score: number | null;
      grade: string;
      label: string;
      riskScore: number | null;
      riskLabel: string;
      rangeLabel: string;
    }> = [
      { score: 100, grade: 'extremely_clean', label: '极度纯净', riskScore: 0, riskLabel: '极低风险', rangeLabel: '90–100' },
      { score: 90, grade: 'extremely_clean', label: '极度纯净', riskScore: 10, riskLabel: '极低风险', rangeLabel: '90–100' },
      { score: 89, grade: 'clean', label: '纯净', riskScore: 11, riskLabel: '低风险', rangeLabel: '80–89' },
      { score: 80, grade: 'clean', label: '纯净', riskScore: 20, riskLabel: '低风险', rangeLabel: '80–89' },
      { score: 79, grade: 'moderate', label: '中性', riskScore: 21, riskLabel: '轻度风控', rangeLabel: '65–79' },
      { score: 72, grade: 'moderate', label: '中性', riskScore: 28, riskLabel: '轻度风控', rangeLabel: '65–79' },
      { score: 65, grade: 'moderate', label: '中性', riskScore: 35, riskLabel: '轻度风控', rangeLabel: '65–79' },
      { score: 64, grade: 'mild_risk', label: '偏杂', riskScore: 36, riskLabel: '中度风控', rangeLabel: '50–64' },
      { score: 50, grade: 'mild_risk', label: '偏杂', riskScore: 50, riskLabel: '中度风控', rangeLabel: '50–64' },
      { score: 49, grade: 'risky', label: '风险偏高', riskScore: 51, riskLabel: '高风险', rangeLabel: '30–49' },
      { score: 30, grade: 'risky', label: '风险偏高', riskScore: 70, riskLabel: '高风险', rangeLabel: '30–49' },
      { score: 29, grade: 'high_risk', label: '极高风险', riskScore: 71, riskLabel: '极高风险', rangeLabel: '0–29' },
      { score: 0, grade: 'high_risk', label: '极高风险', riskScore: 100, riskLabel: '极高风险', rangeLabel: '0–29' },
      { score: null, grade: 'insufficient', label: '证据不足', riskScore: null, riskLabel: '暂不评估', rangeLabel: '—' },
    ];

    for (const c of cases) {
      const res = gradeFromScore(c.score);
      expect(res.grade).toBe(c.grade);
      expect(res.label).toBe(c.label);
      expect(res.riskScore).toBe(c.riskScore);
      expect(res.riskLabel).toBe(c.riskLabel);
      expect(res.rangeLabel).toBe(c.rangeLabel);
    }

    // 3. Verify evaluateIpReport emits riskScore/riskLabel/rangeLabel for valid, private, and insufficient reports
    const cleanRes = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
    });
    expect(cleanRes.score.riskScore).toBe(0);
    expect(cleanRes.score.riskLabel).toBe('极低风险');
    expect(cleanRes.score.rangeLabel).toBe('90–100');

    const privRes = evaluateIpReport({
      parsed: parseIp('10.0.0.1')!,
      offline: makeOffline({ datasetsLoaded: false }),
    });
    expect(privRes.score.value).toBeNull();
    expect(privRes.score.riskScore).toBeNull();
    expect(privRes.score.riskLabel).toBe('暂不评估');
    expect(privRes.score.rangeLabel).toBe('—');
  });

  it('deduplicates and compresses gauge summary tags to <= 2 items, each <= 10 chars', () => {
    // BandwagonHost (AS25820, dirty VPS + broadcast): score 72 (100 - 15 - 8 - 5)
    const bwhReport = evaluateIpReport({
      parsed: parseIp('203.0.113.16')!,
      offline: makeOffline({
        asn: {
          asn: 25820,
          org: 'IT7 Networks Inc',
          country: 'CA',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.001,
          flaggedIps: 5,
          totalIpv4: 50_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'US', region: 'California', city: 'Los Angeles', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'US',
        registeredCountry: 'CA',
        cloud: {
          matched: true,
          provider: 'IT7 Networks',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
    });
    expect(bwhReport.score.value).toBe(72);
    expect(bwhReport.score.grade).toBe('moderate');
    expect(bwhReport.score.label).toBe('中性');
    expect(bwhReport.score.riskScore).toBe(28);
    expect(bwhReport.score.riskLabel).toBe('轻度风控');
    expect(bwhReport.score.rangeLabel).toBe('65–79');

    const bwhTags = extractConciseScoreTags(bwhReport);
    expect(bwhTags).toEqual(['公共 VPS 机房', '跨区广播']);
    for (const t of bwhTags) {
      expect(t.length).toBeLessThanOrEqual(10);
      expect(t).not.toContain('IT7');
      expect(t).not.toContain('BandwagonHost');
    }

    // Clean residential -> ['住宅家宽', '未见黑名单']
    const resReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
    });
    const resTags = extractConciseScoreTags(resReport);
    expect(resTags).toEqual(['住宅家宽', '未见黑名单']);
    resTags.forEach((t) => expect(t.length).toBeLessThanOrEqual(10));

    // Clean Anycast 8.8.8.8 -> ['Anycast 节点', '未见黑名单']
    const anycastReport = evaluateIpReport({
      parsed: parseIp('8.8.8.8')!,
      offline: makeOffline({
        asn: {
          asn: 15169,
          org: 'Google LLC',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 10_000_000,
          inAsnDrop: false,
        },
        cloud: {
          matched: true,
          provider: 'Google',
          isDatacenter: true,
          isCdnEdge: true,
          isRelay: false,
          isVpn: false,
        },
      }),
    });
    expect(anycastReport.score.value).toBe(85);
    expect(anycastReport.score.grade).toBe('clean');
    expect(anycastReport.score.riskScore).toBe(15);
    expect(extractConciseScoreTags(anycastReport)).toEqual(['Anycast 节点', '未见黑名单']);

    // Multi-blacklist + dirty VPS -> deduplicated to 2 concise tags
    const dirtyReport = evaluateIpReport({
      parsed: parseIp('167.99.98.129')!,
      offline: makeOffline({
        asn: {
          asn: 14061,
          org: 'DigitalOcean, LLC',
          country: 'US',
          category: 'hosting',
          networkRole: null,
          handle: null,
          domain: null,
          pollutionRate: 0.0038,
          flaggedIps: 5000,
          totalIpv4: 2_000_000,
          inAsnDrop: false,
        },
        risk: {
          ipsumHits: 7,
          inBitwire: true,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        cloud: {
          matched: true,
          provider: 'DigitalOcean',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-08T00:00:00Z',
        dnsblHits: ['Blocklist.de', 'S5H'],
        dnsblChecked: 5,
      },
    });
    const dirtyTags = extractConciseScoreTags(dirtyReport);
    expect(dirtyTags).toHaveLength(2);
    expect(dirtyTags).toEqual(['多源黑名单', '公共 VPS 机房']);
    dirtyTags.forEach((t) => expect(t.length).toBeLessThanOrEqual(10));

    // Tor exit + heavy neighbor -> ['Tor 出口', '同段重度污染']
    const torReport = evaluateIpReport({
      parsed: parseIp('204.8.96.141')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 2,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: true,
          isBotProxy: false,
          inSpamhausDrop: false,
        },
        neighbor24: { cidr24: '204.8.96.0/24', flaggedCount: 100, highConfidenceCount: 50 },
      }),
    });
    const torTags = extractConciseScoreTags(torReport);
    expect(torTags).toHaveLength(2);
    expect(torTags[0]).toBe('Tor 出口');
    expect(torTags[1]).toBe('同段重度污染');
    torTags.forEach((t) => expect(t.length).toBeLessThanOrEqual(10));

    // Private IP -> ['内网/保留地址']
    const privReport = evaluateIpReport({
      parsed: parseIp('192.168.1.1')!,
      offline: makeOffline({ datasetsLoaded: false }),
    });
    expect(extractConciseScoreTags(privReport)).toEqual(['内网/保留地址']);
  });

  it('uses "同 /24 有 N 个地址被标记" without pseudo-precise /254 denominator while keeping neighbor.ratio', () => {
    const catastrophic = evaluateIpReport({
      parsed: parseIp('192.42.116.15')!,
      offline: makeOffline({
        neighbor24: { cidr24: '192.42.116.0/24', flaggedCount: 154, highConfidenceCount: 71 },
      }),
    });
    const catItem = catastrophic.score.breakdown.find((b) => b.id === 'neighbor_catastrophic');
    expect(catItem?.label).toContain('同 /24 有 154 个地址被标记');
    expect(catItem?.label).not.toMatch(/\/\s*254/);
    const catSig = catastrophic.signals.find((s) => s.id === 'sig-neighbor');
    expect(catSig?.value).toBe('同 /24 有 154 个地址被标记');
    expect(catSig?.value).not.toMatch(/\/\s*254/);
    expect(catastrophic.neighbor.ratio).toBeGreaterThan(0.5);

    const heavy = evaluateIpReport({
      parsed: parseIp('45.76.1.1')!,
      offline: makeOffline({
        neighbor24: { cidr24: '45.76.1.0/24', flaggedCount: 70, highConfidenceCount: 30 },
      }),
    });
    const heavyItem = heavy.score.breakdown.find((b) => b.id === 'neighbor_heavy');
    expect(heavyItem?.label).toContain('同 /24 有 70 个地址被标记');
    expect(heavyItem?.label).not.toMatch(/\/\s*254/);
  });

  it('passes through optional asnScale, bgpAdjacency, neighborPtr, ptr template/keywords, and dnsblResults/dnsblStats without altering score or ipType', () => {
    const offlineWithExtras = {
      ...makeOffline(),
      asnScale: {
        ipv4Announced: 52_000_000,
        allocatedDate: '1997-02-14',
        isTier1: false,
      },
      bgpAdjacency: {
        scope: 'origin_asn' as const,
        neighbors: [{ asn: 174, name: 'Cogent', observedPaths: 1200, tier1: true }],
        secondHop: [{ asn: 3356, via: 174 }],
        collectors: ['route-views2'],
        snapshotDate: '2026-12-10',
      },
      neighborPtr: {
        applicable: true,
        sampled: 8,
        found: 7,
        sameTemplate: 6,
        template: 'c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net',
      },
    };

    const report = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: offlineWithExtras,
      ptr: {
        status: 'found',
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
        template: 'c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net',
        keywordHits: { hosting: [], staticBusiness: [], access: ['hsd1'] },
      },
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblHits: [],
        dnsblChecked: 9,
        dnsblResults: [
          { zoneId: 'spamcop', name: 'SpamCop', category: 'mail_policy', status: 'clean' },
        ],
        dnsblStats: { applicable: 9, succeeded: 9, listed: 0, failed: 0 },
      },
    });

    expect(report.ipType).toBe('residential');
    expect(report.score.value).toBe(100);
    expect(report.asnScale?.ipv4Announced).toBe(52_000_000);
    expect(report.asnScale?.allocatedDate).toBe('1997-02-14');
    expect(report.bgpAdjacency?.neighbors[0]?.asn).toBe(174);
    expect(report.neighborPtr?.sameTemplate).toBe(6);
    expect(report.ptr?.template).toBe('c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net');
    expect(report.ptr?.keywordHits?.access).toEqual(['hsd1']);
    expect(report.dnsblResults).toHaveLength(1);
    expect(report.dnsblStats?.succeeded).toBe(9);
  });
});
