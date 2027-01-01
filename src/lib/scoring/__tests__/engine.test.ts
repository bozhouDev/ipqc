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
  POLICY_INFO_DNSBL_NAMES,
  PROXY_ABUSE_DNSBL_NAMES,
  resolveDnsblZoneRules,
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
    geoLite2: 'geoLite2' in overrides ? overrides.geoLite2 : null,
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

    const singnetPtr = {
      status: 'found' as const,
      hostname: 'bb116-14-10-5.singnet.com.sg',
      forwardConfirmed: true,
      ownershipVerified: true,
    };

    const mailPolicyReport = evaluateIpReport({
      parsed: parseIp('116.14.10.5')!,
      offline: singtelOffline,
      ptr: singnetPtr,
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
      ptr: singnetPtr,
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
      parsed: parseIp('45.78.72.10')!,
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

    // 三库多数决：主流 MaxMind GeoLite2 (US) + sapics (US) 覆盖滞后的 DB-IP Lite (FR)
    // 不把错误城市 Marseille 拼到 US 上，也不误触发 broadcast_ip 或 geo_country_split 扣分
    const geoliteConsensusReport = evaluateIpReport({
      parsed: parseIp('216.205.84.34')!,
      offline: makeOffline({
        registeredCountry: 'US',
        geoLite2: {
          countryCode: 'US',
          region: 'New York',
          city: 'New York',
          source: 'MaxMind GeoLite2',
        },
        geo: {
          countryCode: 'FR',
          region: "Provence-Alpes-Cote d'Azur",
          city: 'Marseille',
          source: 'DB-IP Lite',
        },
        secondaryGeoCountry: 'US',
      }),
    });
    expect(geoliteConsensusReport.geo.sourceCount).toBe(3);
    expect(geoliteConsensusReport.geo.primary.countryCode).toBe('US');
    expect(geoliteConsensusReport.geo.primary.city).toBe('New York');
    expect(geoliteConsensusReport.geo.primary.source).toBe('MaxMind GeoLite2');
    expect(geoliteConsensusReport.nativeCheck.status).toBe('native');
    expect(geoliteConsensusReport.geo.discrepancyLevel).toBe('none');
    expect(geoliteConsensusReport.geo.discrepancyNote).toContain('DB-IP Lite');
    expect(
      geoliteConsensusReport.score.breakdown.some((b) => b.id === 'broadcast_ip')
    ).toBe(false);
    expect(
      geoliteConsensusReport.score.breakdown.some((b) => b.id === 'geo_country_split')
    ).toBe(false);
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
    expect(SCORING_MODEL_VERSION).toBe('v1.8');
    expect(SCORING_TIERS[0].description).toBe('未见明显滥用记录，网络类型请另看家宽、移动或骨干网等标识。');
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
    expect(ATTACK_DNSBL_NAMES.has('Spamhaus ZEN')).toBe(true);
    expect(ATTACK_DNSBL_NAMES.has('SpamRATS Auth')).toBe(true);
    expect(PROXY_ABUSE_DNSBL_NAMES.has('DroneBL')).toBe(true);
    expect(PROXY_ABUSE_DNSBL_NAMES.has('Spamhaus ZEN')).toBe(true);
    expect(TOR_EXIT_DNSBL_NAMES.has('dan.me.uk Tor Exit')).toBe(true);
    expect(POLICY_INFO_DNSBL_NAMES.has('Spamhaus ZEN')).toBe(true);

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
    expect(byId.get('backbone_transit')?.numericDelta).toBe(SCORING_CONSTANTS.backboneTransit.delta);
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
      parsed: parseIp('45.78.72.10')!,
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

  // =========================================================================
  // Codex P0/P1 核心回归与正交判型测试集 (v1.6)
  // =========================================================================

  it('handles Spamhaus ZEN exact codes: .10/.11 PBL 0 penalty, .4+.11 preserves XBL <=35, .9 DROP deduplicates, unknown zones/codes downgrade safely', () => {
    // 1. ZEN .10 (PBL) 在住宅/机房/未确认家宽下均 0 扣分、不置 isAbuser、且不单独作为确认家宽的证据
    const pblRes = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      online: {
        source: 'Engine Unbound DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            codes: ['127.0.0.10'],
          },
        ],
        dnsblStats: { applicable: 10, succeeded: 10, listed: 1, failed: 0 },
      },
    });
    expect(pblRes.score.value).toBe(100);
    expect(pblRes.score.appliedCap).toBeNull();
    expect(pblRes.flags.isAbuser).toBe(false);
    expect(pblRes.flags.isProxy).toBe(false);
    expect(pblRes.flags.blacklistHitCount).toBe(0);
    expect(pblRes.flags.effectiveDnsblHits).toEqual([]);

    // 未确认 ISP 仅命中 PBL .10/.11 时不得被误升为 residential
    const pblUnverified = evaluateIpReport({
      parsed: parseIp('1.11.20.10')!,
      offline: makeOffline({
        asn: {
          asn: 38091,
          org: 'LG HelloVision Corp.',
          country: 'KR',
          category: 'isp',
          networkRole: 'access_provider',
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
      }),
      online: {
        source: 'Engine Unbound DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            codes: ['127.0.0.10', '127.0.0.11'],
          },
        ],
      },
    });
    expect(pblUnverified.ipType).toBe('isp_unverified');
    expect(pblUnverified.score.value).toBe(96);
    expect(pblUnverified.flags.isAbuser).toBe(false);

    // 2. 同一查询同时返回 [127.0.0.4, 127.0.0.11]：必须保留并生效 .4 (XBL)，cap <= 35, isProxy=true, isAbuser=true
    const xblPlusPbl = evaluateIpReport({
      parsed: parseIp('45.33.32.44')!,
      offline: makeOffline({
        asn: {
          asn: 64510,
          org: 'Example Access Net',
          country: 'US',
          category: 'isp',
          networkRole: 'stub',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 10_000,
          inAsnDrop: false,
        },
      }),
      online: {
        source: 'Engine Unbound DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info', // 即使上游错标为 policy_info，引擎也必须按码表识别 .4
            status: 'listed',
            codes: ['127.0.0.4', '127.0.0.11'],
          },
        ],
      },
    });
    expect(xblPlusPbl.flags.isProxy).toBe(true);
    expect(xblPlusPbl.flags.isAbuser).toBe(true);
    expect(xblPlusPbl.flags.effectiveDnsblHits).toEqual(['Spamhaus ZEN']);
    expect(xblPlusPbl.score.value).toBeLessThanOrEqual(35);
    expect(xblPlusPbl.score.appliedCap?.cap).toBeLessThanOrEqual(35);

    // 3. ZEN .9 (DROP) 与离线 DROP 去重不重复扣分
    const zenDropWithOffline = evaluateIpReport({
      parsed: parseIp('45.194.92.46')!,
      offline: makeOffline({
        risk: {
          ipsumHits: 0,
          inBitwire: false,
          inBitwireInbound: false,
          isTorExit: false,
          isBotProxy: false,
          inSpamhausDrop: true,
        },
      }),
      online: {
        source: 'Engine Unbound DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'attack',
            status: 'listed',
            codes: ['127.0.0.9'],
          },
        ],
      },
    });
    expect(zenDropWithOffline.flags.inSpamhausDrop).toBe(true);
    expect(zenDropWithOffline.score.value).toBe(25);
    expect(
      zenDropWithOffline.score.breakdown.filter((b) => b.id === 'spamhaus_drop'),
    ).toHaveLength(1);
    expect(
      zenDropWithOffline.score.breakdown.some((b) => b.id === 'realtime_dnsbl'),
    ).toBe(false);

    // 4. 未登记 DNSBL zone 与未知返回码一律降级为 0 扣分、canCap=false、includeInAiActiveBlacklist=false
    const unknownZoneRule = resolveDnsblZoneRules('unknown_bl.example.org', ['127.0.0.2']);
    expect(unknownZoneRule.deltaWeight).toBe(0);
    expect(unknownZoneRule.canCap).toBe(false);
    expect(unknownZoneRule.includeInAiActiveBlacklist).toBe(false);

    const unknownCodeRule = resolveDnsblZoneRules('blocklist_de', ['127.0.0.99']);
    expect(unknownCodeRule.deltaWeight).toBe(0);
    expect(unknownCodeRule.canCap).toBe(false);
    expect(unknownCodeRule.includeInAiActiveBlacklist).toBe(false);

    const unknownDnsblReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      online: {
        source: 'DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        dnsblResults: [
          {
            zoneId: 'unknown_zone',
            name: 'Unknown Zone',
            category: 'attack',
            status: 'listed',
            codes: ['127.0.0.2'],
          },
          {
            zoneId: 'blocklist_de',
            name: 'Blocklist.de',
            category: 'attack',
            status: 'listed',
            codes: ['127.0.0.99'],
          },
        ],
      },
    });
    expect(unknownDnsblReport.score.value).toBe(100);
    expect(unknownDnsblReport.flags.isAbuser).toBe(false);
    expect(unknownDnsblReport.flags.blacklistHitCount).toBe(0);

    // 5. offline.risk.inBlocklistDe 在 ipsumHits===0 时独立扣分并置 isAbuser，在 ipsumHits>0 时去重
    const offlineBlocklistOnly = evaluateIpReport({
      parsed: parseIp('73.158.20.6')!,
      offline: {
        ...makeOffline(),
        risk: {
          ...makeOffline().risk,
          inBlocklistDe: true,
        } as OfflineLookupResult['risk'] & { inBlocklistDe: boolean },
      },
    });
    expect(offlineBlocklistOnly.flags.isAbuser).toBe(true);
    expect(offlineBlocklistOnly.flags.blacklistHitCount).toBe(1);
    expect(
      offlineBlocklistOnly.score.breakdown.some((b) => b.id === 'blocklist_de'),
    ).toBe(true);
    expect(offlineBlocklistOnly.score.value).toBeLessThanOrEqual(62);

    const offlineBlocklistDeduped = evaluateIpReport({
      parsed: parseIp('73.158.20.7')!,
      offline: {
        ...makeOffline(),
        risk: {
          ...makeOffline().risk,
          ipsumHits: 3,
          inBlocklistDe: true,
        } as OfflineLookupResult['risk'] & { inBlocklistDe: boolean },
      },
    });
    expect(
      offlineBlocklistDeduped.score.breakdown.some((b) => b.id === 'blocklist_de'),
    ).toBe(false);
  });

  it('strips Cloudflare WARP out of Anycast exemption (isWarp/isProxy/datacenter cap<=58) while keeping 1.1.1.1 exempt', () => {
    const warpReport = evaluateIpReport({
      parsed: parseIp('104.28.198.10')!,
      offline: {
        ...makeOffline({
          asn: {
            asn: 13335,
            org: 'Cloudflare, Inc.',
            country: 'US',
            category: 'hosting',
            networkRole: null,
            handle: 'CLOUDFLARENET',
            domain: 'cloudflare.com',
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 5_000_000,
            inAsnDrop: false,
          },
          neighbor24: { cidr24: '104.28.198.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
        cloud: {
          matched: true,
          provider: 'Cloudflare WARP',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
          isWarp: true,
        } as OfflineLookupResult['cloud'] & { isWarp: boolean },
      },
    });
    expect(warpReport.ipType).toBe('datacenter');
    expect(warpReport.flags.isWarp).toBe(true);
    expect(warpReport.flags.isProxy).toBe(true);
    expect(warpReport.flags.isDatacenter).toBe(true);
    expect(warpReport.score.value).toBe(53);
    expect(warpReport.score.value!).toBeLessThanOrEqual(58);
    const warpBreakdownItem = warpReport.score.breakdown.find(
      (b) => b.id === 'cloudflare_warp',
    );
    expect(warpBreakdownItem?.delta).toBe(-32);
    expect(warpBreakdownItem?.cap).toBe(58);
    expect(extractConciseScoreTags(warpReport)).toContain('WARP 隧道');

    // 在线引擎返回 ipapi.is 的 Cloudflare WARP 标（含 isVpn/isProxy）时不得重复叠扣商业 VPN/代理分
    const warpWithOnlineReport = evaluateIpReport({
      parsed: parseIp('104.28.198.10')!,
      offline: {
        ...makeOffline({
          asn: {
            asn: 13335,
            org: 'Cloudflare, Inc.',
            country: 'US',
            category: 'hosting',
            networkRole: null,
            handle: 'CLOUDFLARENET',
            domain: 'cloudflare.com',
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 5_000_000,
            inAsnDrop: false,
          },
          neighbor24: { cidr24: '104.28.198.0/24', flaggedCount: 0, highConfidenceCount: 0 },
        }),
        cloud: {
          matched: true,
          provider: 'Cloudflare WARP',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
          isWarp: true,
        } as OfflineLookupResult['cloud'] & { isWarp: boolean },
      },
      online: {
        source: 'ipapi.is',
        fetchedAt: '2026-12-10T00:00:00Z',
        isWarp: true,
        isVpn: true,
        isProxy: true,
        isDatacenter: true,
        vpnService: 'Cloudflare WARP',
      },
    });
    expect(warpWithOnlineReport.flags.isWarp).toBe(true);
    expect(warpWithOnlineReport.flags.isVpn).toBe(false);
    expect(warpWithOnlineReport.flags.isProxy).toBe(true);
    expect(warpWithOnlineReport.score.value).toBe(53);
    expect(warpWithOnlineReport.score.breakdown.some((b) => b.id === 'vpn_confirmed')).toBe(false);
    expect(warpWithOnlineReport.score.breakdown.some((b) => b.id === 'proxy_confirmed')).toBe(false);

    // 1.1.1.1 公共 Anycast DNS 不受 WARP 误伤
    const cfDnsReport = evaluateIpReport({
      parsed: parseIp('1.1.1.1')!,
      offline: {
        ...makeOffline({
          asn: {
            asn: 13335,
            org: 'Cloudflare, Inc.',
            country: 'AU',
            category: 'hosting',
            networkRole: null,
            handle: null,
            domain: null,
            pollutionRate: 0,
            flaggedIps: 0,
            totalIpv4: 5_000_000,
            inAsnDrop: false,
          },
        }),
        cloud: {
          matched: true,
          provider: 'Cloudflare',
          isDatacenter: true,
          isCdnEdge: true,
          isRelay: false,
          isVpn: false,
          isWarp: true, // 即使误标也必须豁免公共 Anycast DNS
        } as OfflineLookupResult['cloud'] & { isWarp: boolean },
      },
    });
    expect(cfDnsReport.flags.isWarp).toBe(false);
    expect(cfDnsReport.flags.isProxy).toBe(false);
    expect(cfDnsReport.score.value).toBe(85);
  });

  it('vetoes subleased ISP blocks (BT AS2856 -> Eleven Holdings, Oxylabs, Evoxt) and enforces cap<=75 without relaxing proxy 50 cap', () => {
    const btOffline = makeOffline({
      asn: {
        asn: 2856,
        org: 'British Telecommunications PLC',
        country: 'GB',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'BT-UK-AS',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 13_874_176,
        inAsnDrop: false,
      },
      geo: { countryCode: 'GB', region: 'England', city: 'London', source: 'DB-IP Lite' },
      secondaryGeoCountry: 'GB',
      registeredCountry: 'GB',
      neighbor24: { cidr24: '86.54.81.0/24', flaggedCount: 0, highConfidenceCount: 0 },
    });

    // 1. BT AS2856 外租给 Eleven Holdings (RDAP 反证) -> 否决为 datacenter + subleased_hosting (cap 75)
    const btSubleased = evaluateIpReport({
      parsed: parseIp('86.54.81.10')!,
      offline: btOffline,
      online: {
        source: 'Engine RDAP',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'ripe',
          status: 'ok',
          handle: 'NET-86-54-81-0-24',
          name: 'HK-ELEVEN',
          rawType: 'ASSIGNED PA',
          rdapStatus: ['active'],
          range: { start: '86.54.81.0', end: '86.54.81.255' },
          directRegistrant: {
            name: 'Eleven Holdings Limited',
            handle: 'EHL-RIPE',
            source: 'RIPE RDAP',
          },
          curatedMatch: null,
          keywordTags: { hosting: [], access: [], static: [] },
          rwhoisHint: false,
          officialUrl: 'https://rdap.db.ripe.net/ip/86.54.81.10',
        },
      },
    });
    expect(btSubleased.ipType).toBe('datacenter');
    expect(btSubleased.flags.isDatacenter).toBe(true);
    expect(btSubleased.flags.isSubleased).toBe(true);
    expect(btSubleased.subleaseInfo?.status).toBe('subleased_hosting');
    expect(btSubleased.subleaseInfo?.label).toBe('运营商子段外租托管（伪双 ISP）');
    expect(btSubleased.score.value).toBe(75);
    expect(btSubleased.score.appliedCap?.cap).toBe(75);

    // 2. BT 外租段同时命中确认代理 -> 严禁放宽确认代理的 50 分上限
    const btSubleasedWithProxy = evaluateIpReport({
      parsed: parseIp('86.54.81.10')!,
      offline: btOffline,
      online: {
        source: 'Engine RDAP + Consensus',
        fetchedAt: '2026-12-10T00:00:00Z',
        isProxy: true,
        registry: {
          registry: 'ripe',
          status: 'ok',
          handle: 'NET-86-54-81-0-24',
          name: 'HK-ELEVEN',
          rawType: 'ASSIGNED PA',
          rdapStatus: ['active'],
          range: { start: '86.54.81.0', end: '86.54.81.255' },
          directRegistrant: {
            name: 'Eleven Holdings Limited',
            handle: 'EHL-RIPE',
            source: 'RIPE RDAP',
          },
          curatedMatch: null,
          keywordTags: { hosting: [], access: [], static: [] },
          rwhoisHint: false,
          officialUrl: 'https://rdap.db.ripe.net/ip/86.54.81.10',
        },
      },
    });
    expect(btSubleasedWithProxy.score.value).toBeLessThanOrEqual(50);
    expect(btSubleasedWithProxy.score.appliedCap?.cap).toBe(50);

    // 3. Oxylabs (CLOUD-INTERNET-SERVICES / AS396319) 判为商业代理 datacenter + isProxy + cap<=50，且 RDAP 同主体不误报 unknown
    const oxylabsReport = evaluateIpReport({
      parsed: parseIp('23.226.40.10')!,
      offline: makeOffline({
        asn: {
          asn: 396319,
          org: 'CLOUD-INTERNET-SERVICES',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 50_000,
          inAsnDrop: false,
        },
      }),
      online: {
        source: 'Server RDAP + ipquery.io',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'arin',
          status: 'ok',
          handle: 'NET-23-226-40-0-1',
          name: 'OXYLA',
          rawType: 'DIRECT ALLOCATION',
          rdapStatus: ['active'],
          range: { start: '23.226.40.0', end: '23.226.40.255' },
          directRegistrant: { name: 'Oxylabs', handle: 'OXYLA', source: 'ARIN RDAP' },
          curatedMatch: { list: 'cloud_hosting', entry: 'Oxylabs', source: 'RIPE & ARIN RDAP' },
          keywordTags: { hosting: ['CLOUD'], access: [], static: [] },
          rwhoisHint: false,
          officialUrl: 'https://search.arin.net/rdap/?query=23.226.40.10',
        },
      },
    });
    expect(oxylabsReport.ipType).toBe('datacenter');
    expect(oxylabsReport.flags.isDatacenter).toBe(true);
    expect(oxylabsReport.flags.isProxy).toBe(true);
    expect(oxylabsReport.flags.isVpn).toBe(false);
    expect(oxylabsReport.score.value).toBeLessThanOrEqual(50);
    expect(oxylabsReport.score.appliedCap?.cap).toBe(50);
    expect(oxylabsReport.subleaseInfo?.status).toBe('single_org');
    expect(oxylabsReport.subleaseInfo?.label).toBe('ASN 与网段登记归属同一机构');

    // 3b. IPRoyal (AS209043) 商业代理专属网段同样触发 isProxy + cap<=50
    const iproyalReport = evaluateIpReport({
      parsed: parseIp('5.44.248.10')!,
      offline: makeOffline({
        asn: {
          asn: 209043,
          org: 'IPRoyal Services FZE LLC',
          country: 'AE',
          category: 'business',
          networkRole: 'stub',
          handle: 'IPROYAL',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 53_760,
          inAsnDrop: false,
        },
      }),
    });
    expect(iproyalReport.ipType).toBe('datacenter');
    expect(iproyalReport.flags.isProxy).toBe(true);
    expect(iproyalReport.score.value).toBeLessThanOrEqual(50);
    expect(iproyalReport.score.appliedCap?.cap).toBe(50);

    // 4. Evoxt：FCrDNS 已回验 PTR (.ip.evoxt.io) 否决为 datacenter，且同主体的 Evoxt (HK) 不误报 unknown 或 subleased_org
    const evoxtFcrdnsConfirmed = evaluateIpReport({
      parsed: parseIp('23.26.20.10')!,
      offline: makeOffline({
        asn: {
          asn: 149440,
          org: 'Evoxt Sdn. Bhd.',
          country: 'MY',
          category: 'business',
          networkRole: 'stub',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 10_000,
          inAsnDrop: false,
        },
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: 'EVOXT-MY',
          name: 'EVOXT',
          rawType: 'ASSIGNED PORTABLE',
          rdapStatus: ['active'],
          range: { start: '23.26.20.0', end: '23.26.20.255' },
          directRegistrant: { name: 'Evoxt (HK)', handle: 'ORG-EH-AP', source: 'APNIC RDAP' },
          curatedMatch: { list: 'cloud_hosting', entry: 'Evoxt', source: 'APNIC RDAP' },
          keywordTags: { hosting: [], access: [], static: [] },
          rwhoisHint: false,
          officialUrl: 'https://wq.apnic.net/static/search.html?query=23.26.20.10',
        },
      },
      ptr: {
        status: 'found',
        hostname: 'vm10.ip.evoxt.io',
        forwardConfirmed: true,
        ownershipVerified: false,
      },
    });
    expect(evoxtFcrdnsConfirmed.ipType).toBe('datacenter');
    expect(evoxtFcrdnsConfirmed.subleaseInfo?.status).toBe('single_org');
    expect(evoxtFcrdnsConfirmed.flags.isDatacenter).toBe(true);

    const evoxtUnconfirmedPtr = evaluateIpReport({
      parsed: parseIp('23.26.20.11')!,
      offline: makeOffline({
        asn: {
          asn: 64900,
          org: 'Generic ISP LLC',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 10_000,
          inAsnDrop: false,
        },
      }),
      ptr: {
        status: 'found',
        hostname: 'vm11.ip.evoxt.io',
        forwardConfirmed: false, // 未正向回验，严禁一票否决
        ownershipVerified: false,
      },
    });
    expect(evoxtUnconfirmedPtr.ipType).not.toBe('datacenter');
    expect(evoxtUnconfirmedPtr.flags.isDatacenter).toBe(false);
  });

  it('preserves residential ipType for true residential IPs in proxy pools (single deduction) and protects home NAS / high bot-ratio tolerance', () => {
    // 1. 真家宽参与住宅代理池：保留 residential，置 isResidentialProxy=true，仅 proxy_confirmed 单次扣分（cap 50），绝不叠扣机房/外租分
    const resProxy = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      ptr: {
        status: 'found',
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
      },
      online: {
        source: 'ipapi.is + proxycheck',
        fetchedAt: '2026-12-10T00:00:00Z',
        isProxy: true,
        isDatacenter: true, // 有受控家宽 PTR 回验护城河，不误杀为机房
        externalConsensus: {
          checkedSources: 2,
          succeededSources: 2,
          proxyVotes: 2,
          vpnVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [],
        },
      },
    });
    expect(resProxy.ipType).toBe('residential');
    expect(resProxy.flags.isDatacenter).toBe(false);
    expect(resProxy.flags.isSubleased).toBe(false);
    expect(resProxy.flags.isProxy).toBe(true);
    expect(resProxy.flags.isResidentialProxy).toBe(true);
    expect(resProxy.score.value).toBe(50);
    expect(resProxy.score.appliedCap?.cap).toBe(50);
    expect(
      resProxy.score.breakdown.filter((b) => b.delta < 0 || typeof b.cap === 'number'),
    ).toHaveLength(1);
    expect(resProxy.score.breakdown[0]?.id).toBe('proxy_confirmed');

    // 2. 家宽 NAS（对外开放 22/80/443）+ ASN 高机器流量比防误杀
    const homeNas = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: makeOffline(),
      ptr: {
        status: 'found',
        hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
      },
      online: {
        source: 'Cloudflare Radar + Shodan InternetDB',
        fetchedAt: '2026-12-10T00:00:00Z',
        exposedServices: {
          ports: [22, 80, 443],
          tags: ['ssh', 'http', 'https'],
          cpes: [],
          observedAt: '2026-12-10T00:00:00Z',
          source: 'Shodan InternetDB',
        },
        asnTraffic: {
          humanRatio: 0.15,
          botRatio: 0.85,
          windowDays: 30,
          source: 'Cloudflare Radar',
        },
      },
    });
    expect(homeNas.ipType).toBe('residential');
    expect(homeNas.score.value).toBe(100);
    expect(homeNas.flags.isAbuser).toBe(false);
    expect(homeNas.exposedServices?.ports).toEqual([22, 80, 443]);
    expect(homeNas.signals.some((s) => s.id === 'sig-exposed-services')).toBe(true);

    // 非已验证真家宽的 ASN 高机器比仅加 -8 轻度背景扣分（不封顶、不置 isAbuser）
    const unverifiedHighBot = evaluateIpReport({
      parsed: parseIp('1.11.20.10')!,
      offline: makeOffline({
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
      }),
      online: {
        source: 'Cloudflare Radar',
        fetchedAt: '2026-12-10T00:00:00Z',
        asnTraffic: {
          humanRatio: 0.12,
          botRatio: 0.88,
          windowDays: 30,
          source: 'Cloudflare Radar',
        },
      },
    });
    expect(unverifiedHighBot.flags.isAbuser).toBe(false);
    expect(unverifiedHighBot.score.appliedCap).toBeNull();
    expect(unverifiedHighBot.score.value).toBe(88); // 100 - 4 (isp_unverified) - 8 (bot traffic)
  });

  it('respects online.isAbuser=true even when online.source contains "DNSBL", and avoids inflating IPv6 evidenceCount', () => {
    const abuserReport = evaluateIpReport({
      parsed: parseIp('73.158.20.88')!,
      offline: makeOffline(),
      online: {
        source: 'ipapi.is + Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-10T00:00:00Z',
        isAbuser: true,
      },
    });
    expect(abuserReport.flags.isAbuser).toBe(true);
    expect(abuserReport.score.value).toBeLessThanOrEqual(62);

    // IPv6 在无离线/在线风控覆盖且仅 0~1 条基础定位信号时，严禁虚增 +2 风控证据计数
    const sparseV6 = evaluateIpReport({
      parsed: parseIp('2001:db9::1')!,
      offline: makeOffline({
        datasetsLoaded: true,
        asn: {
          asn: 64512,
          org: 'Sparse V6 Net',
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
        registeredCountry: null,
      }),
    });
    expect(sparseV6.score.evidenceCount).toBe(1);
    expect(sparseV6.score.insufficientEvidence).toBe(true);
    expect(sparseV6.score.value).toBeNull();
  });

  it('prevents HiNet TWNIC false datacenter and Vodafone DSL false mobile, while tightening subleased_org (IPNetZone) and preserving mobile/pseudo-ISP detection', () => {
    // 1. HiNet (114.32.20.5) 无 netname 机房词且备注已清洗 SERVER，保持 residential 且高分
    const hinet = evaluateIpReport({
      parsed: parseIp('114.32.20.5')!,
      offline: makeOffline({
        asn: {
          asn: 3462,
          org: 'Chunghwa Telecom Co., Ltd.',
          country: 'TW',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 5_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'TW', region: null, city: 'Taipei', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'TW',
        registeredCountry: 'TW',
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: '114.32.0.0 - 114.32.255.255',
          name: 'HINET-NET',
          rawType: 'ASSIGNED NON-PORTABLE',
          rdapStatus: ['active'],
          range: { start: '114.32.0.0', end: '114.32.255.255' },
          directRegistrant: null,
          curatedMatch: null,
          keywordTags: { hosting: [], access: ['ADSL', 'RESIDENTIAL'], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: [],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://wq.apnic.net/static/search.html?query=114.32.20.5',
        },
      },
    });
    expect(hinet.ipType).toBe('residential');
    expect(hinet.flags.isDatacenter).toBe(false);
    expect(hinet.flags.isSubleased).toBe(false);
    expect(hinet.score.value).toBeGreaterThanOrEqual(96);

    // 2. Vodafone DE 固定宽带 (94.216.10.5) 含 FCrDNS DSL PTR 与 DSL 网段标签 -> 不得误判为 mobile
    const vodafoneDsl = evaluateIpReport({
      parsed: parseIp('94.216.10.5')!,
      offline: makeOffline({
        asn: {
          asn: 3209,
          org: 'Vodafone GmbH',
          country: 'DE',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 4_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'DE', region: null, city: 'Berlin', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'DE',
        registeredCountry: 'DE',
      }),
      ptr: {
        status: 'found',
        hostname: 'dslb-094-216-010-005.094.216.pools.vodafone-ip.de',
        forwardConfirmed: true,
        ownershipVerified: true,
        template: 'vodafone_de',
      },
      online: {
        source: 'Server RDAP + Cloudflare DoH PTR',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'ripe',
          status: 'ok',
          handle: '94.216.0.0 - 94.216.63.255',
          name: 'ARCOR-DSL-NET17',
          rawType: 'ASSIGNED PA',
          rdapStatus: ['active'],
          range: { start: '94.216.0.0', end: '94.216.63.255' },
          directRegistrant: { name: 'Vodafone Deutschland GmbH', handle: 'VD-RIPE', source: 'RIPE RDAP' },
          curatedMatch: null,
          keywordTags: { hosting: [], access: ['DSL'], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: [],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://apps.db.ripe.net/db-web-ui/query?searchtext=94.216.10.5',
        },
      },
    });
    expect(vodafoneDsl.ipType).toBe('residential');
    expect(vodafoneDsl.flags.isMobile).toBe(false);

    // 3. Cox + IPNetZone (66.166.32.5) 无宽带 PTR/接入标签 -> 从白名单家宽收紧为 isp_unverified
    const coxSubleased = evaluateIpReport({
      parsed: parseIp('66.166.32.5')!,
      offline: makeOffline({
        asn: {
          asn: 22773,
          org: 'Cox Communications Inc.',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: null,
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 3_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'US', region: null, city: 'Las Vegas', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'US',
        registeredCountry: 'US',
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-10T00:00:00Z',
        registry: {
          registry: 'arin',
          status: 'ok',
          handle: 'NET-66-166-32-0-1',
          name: 'GTT-CUSTOMER',
          rawType: 'REASSIGNED',
          rdapStatus: ['active'],
          range: { start: '66.166.32.0', end: '66.166.32.255' },
          directRegistrant: { name: 'IPNetZone', handle: 'IPNETZONE', source: 'ARIN RDAP' },
          curatedMatch: { list: 'ip_leasing', entry: 'IPNetZone', source: 'ARIN RDAP' },
          keywordTags: { hosting: [], access: [], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: [],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://search.arin.net/rdap/?query=66.166.32.5',
        },
      },
    });
    expect(coxSubleased.subleaseInfo?.status).toBe('subleased_org');
    expect(coxSubleased.ipType).toBe('isp_unverified');
    expect(coxSubleased.ipTypeReasonCode).toBe('curated_leasing_entity');
    expect(coxSubleased.ipTypeLabel).toBe('运营商网络 · 疑似转租');

    // 4. T-Mobile (172.56.110.5) 无固定宽带 PTR/接入词，保持 mobile
    const tmobile = evaluateIpReport({
      parsed: parseIp('172.56.110.5')!,
      offline: makeOffline({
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
          totalIpv4: 2_000_000,
          inAsnDrop: false,
        },
      }),
    });
    expect(tmobile.ipType).toBe('mobile');
  });

  it('keeps broadband ISP subleased subnets with keyword-only RDAP names (e.g. AS2497 WISDOM-CLOUD) as isp_unverified with 90+ score instead of datacenter', () => {
    const iijSubleased = evaluateIpReport({
      parsed: parseIp('133.169.5.38')!,
      offline: makeOffline({
        asn: {
          asn: 2497,
          org: 'Internet Initiative Japan Inc.',
          country: 'JP',
          category: 'isp',
          networkRole: 'major_transit',
          handle: 'IIJ',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 7_988_224,
          inAsnDrop: false,
        },
        geo: { countryCode: 'JP', region: 'Tokyo', city: 'Chiyoda City', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'JP',
        registeredCountry: 'JP',
        neighbor24: { cidr24: '133.169.5.0/24', flaggedCount: 0, highConfidenceCount: 0 },
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-22T11:28:09Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: '133.169.0.0 - 133.169.7.255',
          name: 'WISDOM-CLOUD',
          rawType: 'ASSIGNED PORTABLE',
          rdapStatus: ['active'],
          range: { start: '133.169.0.0', end: '133.169.7.255' },
          directRegistrant: {
            name: 'WISDOM CLOUD INTERNET TECHNOLOGY PTE. LTD',
            handle: 'JP00233178',
            source: 'JPNIC RDAP',
          },
          curatedMatch: null,
          keywordTags: { hosting: ['CLOUD'], access: [], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: ['CLOUD'],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://rdap.apnic.net/ip/133.169.5.38',
        },
      },
    });

    expect(iijSubleased.ipType).toBe('isp_unverified');
    expect(iijSubleased.flags.isDatacenter).toBe(false);
    expect(iijSubleased.flags.isSubleased).toBe(true);
    expect(iijSubleased.subleaseInfo?.status).toBe('subleased_org');
    expect(iijSubleased.subleaseInfo?.label).toContain('运营商网络');
    expect(iijSubleased.score.value).toBe(96);
    expect(iijSubleased.score.appliedCap).toBeNull();
    expect(
      iijSubleased.score.breakdown.some(
        (b) => b.id === 'isp_unverified' && b.label === '运营商网络 · 子段外租',
      ),
    ).toBe(true);

    // 强机房关键词（VPS/DATACENTER/HOSTING）在宽带 ASN 下仍必须维持 datacenter + subleased_hosting (cap 75)
    const iijStrongKw = evaluateIpReport({
      parsed: parseIp('133.169.6.38')!,
      offline: makeOffline({
        asn: {
          asn: 2497,
          org: 'Internet Initiative Japan Inc.',
          country: 'JP',
          category: 'isp',
          networkRole: 'major_transit',
          handle: 'IIJ',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 7_988_224,
          inAsnDrop: false,
        },
        geo: { countryCode: 'JP', region: 'Tokyo', city: 'Chiyoda City', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'JP',
        registeredCountry: 'JP',
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-22T11:28:09Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: '133.169.6.0/24',
          name: 'VPS-DATACENTER-HOSTING',
          rawType: 'ASSIGNED PORTABLE',
          rdapStatus: ['active'],
          range: { start: '133.169.6.0', end: '133.169.6.255' },
          directRegistrant: {
            name: 'Example Hosting Ltd',
            handle: 'EX-AP',
            source: 'JPNIC RDAP',
          },
          curatedMatch: null,
          keywordTags: {
            hosting: ['VPS', 'DATACENTER', 'HOSTING'],
            access: [],
            static: [],
            sanitizerVersion: 2,
          },
          nameHostingKeywords: ['VPS', 'DATACENTER', 'HOSTING'],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://rdap.apnic.net/ip/133.169.6.38',
        },
      },
    });
    expect(iijStrongKw.ipType).toBe('datacenter');
    expect(iijStrongKw.subleaseInfo?.status).toBe('subleased_hosting');
    expect(iijStrongKw.score.value).toBe(75);

    // 离线云库或 companyType=hosting 叠加 CLOUD 词时仍保留 subleased_hosting 75 封顶（不可退化为 85 分）
    const iijOfflineCloud = evaluateIpReport({
      parsed: parseIp('133.169.7.38')!,
      offline: makeOffline({
        asn: {
          asn: 2497,
          org: 'Internet Initiative Japan Inc.',
          country: 'JP',
          category: 'isp',
          networkRole: 'major_transit',
          handle: 'IIJ',
          domain: null,
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 7_988_224,
          inAsnDrop: false,
        },
        cloud: {
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
          isWarp: false,
          provider: null,
          matched: true,
        },
        geo: { countryCode: 'JP', region: 'Tokyo', city: 'Chiyoda City', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'JP',
        registeredCountry: 'JP',
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-22T11:28:09Z',
        registry: {
          registry: 'apnic',
          status: 'ok',
          handle: '133.169.7.0/24',
          name: 'WISDOM-CLOUD',
          rawType: 'ASSIGNED PORTABLE',
          rdapStatus: ['active'],
          range: { start: '133.169.7.0', end: '133.169.7.255' },
          directRegistrant: {
            name: 'WISDOM CLOUD INTERNET TECHNOLOGY PTE. LTD',
            handle: 'JP00233178',
            source: 'JPNIC RDAP',
          },
          curatedMatch: null,
          keywordTags: { hosting: ['CLOUD'], access: [], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: ['CLOUD'],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://rdap.apnic.net/ip/133.169.7.38',
        },
      },
    });
    expect(iijOfflineCloud.ipType).toBe('datacenter');
    expect(iijOfflineCloud.subleaseInfo?.status).toBe('subleased_hosting');
    expect(iijOfflineCloud.score.value).toBe(75);

    // 白名单家宽 ASN（如 Comcast AS7922）命中 FTTH-CLOUD 且同主体时，落入 isp_unverified(96) 且不谎称异机构外租
    const comcastFtthCloud = evaluateIpReport({
      parsed: parseIp('73.162.148.40')!,
      offline: makeOffline({
        asn: {
          asn: 7922,
          org: 'Comcast Cable Communications, LLC',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: 'COMCAST',
          domain: 'comcast.com',
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 50_000_000,
          inAsnDrop: false,
        },
        geo: { countryCode: 'US', region: 'California', city: 'San Jose', source: 'DB-IP Lite' },
        secondaryGeoCountry: 'US',
        registeredCountry: 'US',
      }),
      online: {
        source: 'Server RDAP',
        fetchedAt: '2026-12-22T11:28:09Z',
        registry: {
          registry: 'arin',
          status: 'ok',
          handle: 'NET-73-162-0-0-1',
          name: 'FTTH-CLOUD',
          rawType: 'DIRECT ALLOCATION',
          rdapStatus: ['active'],
          range: { start: '73.162.0.0', end: '73.162.255.255' },
          directRegistrant: {
            name: 'Comcast Cable Communications, LLC',
            handle: 'CCCS',
            source: 'ARIN RDAP',
          },
          curatedMatch: null,
          keywordTags: {
            hosting: ['CLOUD'],
            access: ['FTTH'],
            static: [],
            sanitizerVersion: 2,
          },
          nameHostingKeywords: ['CLOUD'],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://rdap.arin.net/registry/ip/73.162.148.40',
        },
      },
    });
    expect(comcastFtthCloud.ipType).toBe('isp_unverified');
    expect(comcastFtthCloud.flags.isDatacenter).toBe(false);
    expect(comcastFtthCloud.flags.isSubleased).toBe(false);
    expect(comcastFtthCloud.subleaseInfo?.status).toBe('single_org');
    expect(comcastFtthCloud.score.value).toBe(96);
  });

  it('overrides ipverse hosting mislabel for AS38082 (True International Gateway) to isp_unverified without disabling strong hosting evidence', () => {
    const baseOffline = makeOffline({
      asn: {
        asn: 38082,
        org: 'True International Gateway Co. Ltd.',
        country: 'TH',
        category: 'hosting',
        networkRole: 'midsize_transit',
        handle: 'IIT-TIG-AS-AP',
        domain: 'trueinternet.co.th',
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 6912,
        inAsnDrop: false,
      },
      geo: { countryCode: 'TH', region: 'Bangkok', city: 'Bangkok', source: 'DB-IP Lite' },
      secondaryGeoCountry: 'TH',
      registeredCountry: 'TH',
    });

    const report = evaluateIpReport({
      parsed: parseIp('103.14.164.113')!,
      offline: baseOffline,
    });
    expect(report.asn.category).toBe('isp');
    expect(report.ipType).toBe('isp_unverified');
    expect(report.flags.isDatacenter).toBe(false);
    expect(report.score.breakdown.some((item) => item.id === 'datacenter_type')).toBe(false);

    // Strong per-IP hosting evidence must still classify as datacenter.
    const hostingSubrangeReport = evaluateIpReport({
      parsed: parseIp('103.14.164.113')!,
      offline: {
        ...baseOffline,
        cloud: {
          matched: true,
          provider: 'Test Cloud',
          isDatacenter: true,
          isCdnEdge: false,
          isRelay: false,
          isVpn: false,
        },
      },
    });
    expect(hostingSubrangeReport.ipType).toBe('datacenter');
    expect(hostingSubrangeReport.flags.isDatacenter).toBe(true);
  });
});
