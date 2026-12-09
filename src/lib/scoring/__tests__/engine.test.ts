import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIp } from '@/lib/datasets/ip-utils';
import { getDatasetStore, type OfflineLookupResult } from '@/lib/datasets/store';
import {
  evaluateIpReport,
  normalizeCityName,
  SCORING_CONSTANTS,
  SCORING_DATA_SOURCES,
  SCORING_MODEL_VERSION,
  SCORING_RULES_TABLE,
  SCORING_TIERS,
} from '@/lib/scoring';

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

  it('does NOT penalize clean residential IP for single SMTP DNSBL false positive (e.g. Barracuda)', () => {
    const report = evaluateIpReport({
      parsed: parseIp('116.14.10.5')!,
      offline: makeOffline({
        asn: {
          asn: 9506,
          org: 'SingNet Pte Ltd',
          country: 'SG',
          category: 'isp',
          networkRole: null,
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
      }),
      online: {
        source: 'Cloudflare DoH DNSBL',
        fetchedAt: '2026-12-08T00:00:00Z',
        dnsblHits: ['Barracuda'],
        dnsblChecked: 5,
      },
    });
    expect(report.score.value).toBe(100);
    expect(report.score.grade).toBe('extremely_clean');
    expect(report.flags.isAbuser).toBe(false);
    expect(report.score.appliedCap).toBeNull();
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
    expect(SCORING_MODEL_VERSION).toBe('v1.3');
    expect(SCORING_TIERS.length).toBe(5);
    expect(SCORING_DATA_SOURCES.length).toBeGreaterThanOrEqual(10);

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
});

describe('benchmark-ips.json 53-IP anti-happy-table redlines (when offline datasets exist)', () => {
  const dataManifest = path.join(process.cwd(), 'data', 'manifest.json');
  const benchPath = path.join(process.cwd(), 'docs', 'research', 'benchmark-ips.json');
  const hasRealData = fs.existsSync(dataManifest) && fs.existsSync(benchPath);

  it.skipIf(!hasRealData)(
    'passes all anti-happy-table redlines across all 53 benchmark IPs using real offline datasets',
    () => {
      const store = getDatasetStore();
      store.forceReload();
      const bench = JSON.parse(fs.readFileSync(benchPath, 'utf8')) as {
        ips: Array<{
          ip: string;
          category: string;
          label: string;
          expected_score_range: [number, number];
        }>;
      };

      const failures: string[] = [];
      for (const item of bench.ips) {
        const parsed = parseIp(item.ip)!;
        const offline = store.lookup(parsed);
        const report = evaluateIpReport({ parsed, offline });
        const score = report.score.value;
        const [minS, maxS] = item.expected_score_range;

        if (score === null) {
          failures.push(`${item.ip} (${item.label}): got null score`);
          continue;
        }
        if (item.category === 'tor' && score > 35) {
          failures.push(`${item.ip} (${item.label}): Tor redline >35, got ${score}`);
        }
        if (item.category === 'blacklist_high' && score > 35) {
          failures.push(`${item.ip} (${item.label}): blacklist_high redline >35, got ${score}`);
        }
        if (item.category === 'datacenter_dirty' && score > 60) {
          failures.push(`${item.ip} (${item.label}): datacenter_dirty redline >60, got ${score}`);
        }
        if (item.category === 'vpn' && score > 65) {
          failures.push(`${item.ip} (${item.label}): vpn redline >65, got ${score}`);
        }
        if (
          (item.category === 'residential' || item.category === 'restricted_residential') &&
          score < 90
        ) {
          failures.push(`${item.ip} (${item.label}): residential redline <90, got ${score}`);
        }
        if (score < minS || score > maxS) {
          failures.push(
            `${item.ip} (${item.label}): score ${score} outside [${minS}, ${maxS}]`
          );
        }
      }

      expect(failures).toEqual([]);
    }
  );
});
