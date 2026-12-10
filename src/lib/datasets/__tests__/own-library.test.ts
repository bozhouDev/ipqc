import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeRangeIndexV4 } from '@/lib/datasets/binary-format';
import { ipv4ToInt, parseIp } from '@/lib/datasets/ip-utils';
import {
  assertValidCuratedRangeRecord,
  assertValidObservationRecord,
  buildOwnLibraryRuntimeIndex,
  computeObservationExpiresAt,
  type CuratedRangeRecord,
  deduplicateObservations,
  getBundledCuratedRanges,
  getCuratedEffectiveStatus,
  getObservationDedupKey,
  isCuratedRecordActive,
  isForbiddenCommercialSource,
  isObservationExpired,
  lookupOwnLibrary,
  matchCuratedLeasingEntity,
  normalizeObservationTarget,
  type ObservationRecord,
  OWN_LIBRARY_TTL_DAYS,
  OwnLibraryIsolationError,
  projectPublicOwnLibrary,
  validateCuratedRangeRecord,
} from '@/lib/datasets/own-library';
import { DatasetStore } from '@/lib/datasets/store';
import { mergePublicOwnLibrary } from '../../../../scripts/own-library/merge-public.mjs';
import {
  DEFAULT_HOLDOUT_VENDORS,
  resolveVpnHostnames,
} from '../../../../scripts/own-library/resolve-vpn-hostnames.mjs';
import { validateCuratedRecords } from '../../../../scripts/own-library/validate-curated.mjs';
import {
  validateOpenProxyConfig,
  verifyOpenProxies,
} from '../../../../scripts/own-library/verify-open-proxies.mjs';

function makeObs(overrides: Partial<ObservationRecord> = {}): ObservationRecord {
  const observed_at = overrides.observed_at ?? '2026-12-10T02:00:00.000Z';
  const role = overrides.role ?? 'entry';
  const pool_type = overrides.pool_type ?? 'vpn_entry';
  return {
    ip: '198.51.100.10',
    role,
    source: 'vpn_hostname_doh:cyberghost',
    source_version: 'cg-v1',
    hostname: '87-1-us.cg-dialup.net',
    batch_id: 'vpn-doh-2026-12-10',
    vendor_id: 'internal_vendor_cg_01',
    pool_type,
    observed_at,
    expires_at:
      overrides.expires_at ?? computeObservationExpiresAt({ role, pool_type, observed_at }),
    provider: role === 'entry' ? 'CyberGhost' : null,
    ...overrides,
  };
}

function makeCurated(overrides: Partial<CuratedRangeRecord> = {}): CuratedRangeRecord {
  return {
    target_type: 'registrant',
    target: 'Internet Utilities NA LLC',
    list: 'leasing_entity',
    evidence: 'ARIN RDAP registry record for 16.221.x block verified 2026-12-10',
    license: 'ARIN Public RDAP',
    reviewer: 'bozhou',
    added_at: '2026-12-10',
    review_due: '2027-06-10',
    status: 'active',
    ...overrides,
  };
}

describe('own-library 3.0 isolation & schema rules', () => {
  it('explicitly rejects commercial/external API sources in observations and curated_ranges', () => {
    const forbiddenSources = [
      'proxycheck',
      'proxycheck.io',
      'ipquery',
      'ipquery_io',
      'ipapi.is',
      'scamalytics',
      'ip-api',
      'ip-api.com',
      'ipqs',
      'ipqualityscore',
      'abuseipdb',
      'net.coffee',
      'ippure',
      'ipok',
      'avastel_1d',
      'user_query_log',
    ];

    for (const bad of forbiddenSources) {
      expect(isForbiddenCommercialSource(bad), `expected ${bad} to be forbidden`).toBe(true);
      expect(() => assertValidObservationRecord(makeObs({ source: bad }))).toThrow(
        OwnLibraryIsolationError
      );
      expect(() =>
        assertValidCuratedRangeRecord(makeCurated({ evidence: `derived from ${bad} lookup` }))
      ).toThrow(OwnLibraryIsolationError);
      expect(() => assertValidCuratedRangeRecord(makeCurated({ license: bad }))).toThrow(
        OwnLibraryIsolationError
      );
    }

    // 独立证据源应正常通过
    expect(isForbiddenCommercialSource('vpn_hostname_doh:cyberghost')).toBe(false);
    expect(isForbiddenCommercialSource('ARIN Public RDAP')).toBe(false);
    expect(() => assertValidObservationRecord(makeObs())).not.toThrow();
    expect(() => assertValidCuratedRangeRecord(makeCurated())).not.toThrow();
  });

  it('computes exact expiry windows per Plan B §3.1', () => {
    const base = '2026-12-10T00:00:00.000Z';
    expect(OWN_LIBRARY_TTL_DAYS).toEqual({
      dynamic_residential: 14,
      static_isp: 60,
      datacenter: 60,
      vpn_entry: 30,
      open_proxy: 7,
      unknown: 14,
    });

    expect(
      computeObservationExpiresAt({ role: 'exit', pool_type: 'dynamic_residential', observed_at: base })
    ).toBe('2026-12-24T00:00:00.000Z');
    expect(
      computeObservationExpiresAt({ role: 'exit', pool_type: 'static_isp', observed_at: base })
    ).toBe('2027-02-08T00:00:00.000Z');
    expect(
      computeObservationExpiresAt({ role: 'exit', pool_type: 'datacenter', observed_at: base })
    ).toBe('2027-02-08T00:00:00.000Z');
    expect(
      computeObservationExpiresAt({ role: 'entry', pool_type: 'vpn_entry', observed_at: base })
    ).toBe('2027-01-09T00:00:00.000Z');
    expect(
      computeObservationExpiresAt({ role: 'open_proxy', pool_type: 'open_proxy', observed_at: base })
    ).toBe('2026-12-17T00:00:00.000Z');
    expect(
      computeObservationExpiresAt({ role: 'exit', pool_type: 'unknown', observed_at: base })
    ).toBe('2026-12-24T00:00:00.000Z');

    const obs7d = makeObs({
      role: 'open_proxy',
      pool_type: 'open_proxy',
      provider: null,
      observed_at: base,
      expires_at: '2026-12-17T00:00:00.000Z',
    });
    expect(isObservationExpired(obs7d, '2026-12-16T23:59:59.000Z')).toBe(false);
    expect(isObservationExpired(obs7d, '2026-12-17T00:00:01.000Z')).toBe(true);
  });

  it('prevents spreading single IPv4 to /24 or ASN, aggregates IPv6 to /64, and deduplicates by (ip, role, source, day)', () => {
    // 禁止 /24、/16 或 ASN 进入 observations
    expect(() => normalizeObservationTarget('198.51.100.0/24')).toThrow(/Anti-spread/i);
    expect(() => normalizeObservationTarget('AS5065')).toThrow(/Anti-spread/i);
    expect(() => normalizeObservationTarget('2001:db8:abcd::/48')).toThrow(/Anti-spread/i);

    // IPv4 单 IP 精确规范化，IPv6 聚合到 /64
    expect(normalizeObservationTarget('198.51.100.10/32')).toEqual({
      target: '198.51.100.10',
      version: 4,
      aggregatedCidr64: null,
    });
    expect(normalizeObservationTarget('2001:4860:4860:0001::0010')).toEqual({
      target: '2001:4860:4860:1::/64',
      version: 6,
      aggregatedCidr64: '2001:4860:4860:1::/64',
    });

    // 同天同 (ip, role, source) 去重为 1 条；跨天保留 2 条；同 /64 下两个 IPv6 聚合去重
    const obsA1 = makeObs({ ip: '198.51.100.10', observed_at: '2026-12-10T01:00:00.000Z' });
    const obsA2 = makeObs({ ip: '198.51.100.10', observed_at: '2026-12-10T18:00:00.000Z' });
    const obsA3 = makeObs({ ip: '198.51.100.10', observed_at: '2026-12-11T01:00:00.000Z' });
    const obsV6a = makeObs({ ip: '2001:4860:4860:1::10', observed_at: '2026-12-10T01:00:00.000Z' });
    const obsV6b = makeObs({ ip: '2001:4860:4860:1::20', observed_at: '2026-12-10T05:00:00.000Z' });

    expect(getObservationDedupKey(obsA1)).toBe(getObservationDedupKey(obsA2));
    expect(getObservationDedupKey(obsA1)).not.toBe(getObservationDedupKey(obsA3));
    expect(getObservationDedupKey(obsV6a)).toBe(getObservationDedupKey(obsV6b));

    const deduped = deduplicateObservations([obsA1, obsA2, obsA3, obsV6a, obsV6b]);
    expect(deduped).toHaveLength(3);
    const v6Entry = deduped.find((r) => r.ip === '2001:4860:4860:1::/64');
    expect(v6Entry?.observed_at).toBe('2026-12-10T05:00:00.000Z');
  });

  it('auto-degrades overdue curated records to needs_review and excludes revoked records', () => {
    const active = makeCurated({ review_due: '2026-12-31' });
    expect(getCuratedEffectiveStatus(active, '2026-12-15T00:00:00Z')).toBe('active');
    expect(isCuratedRecordActive(active, '2026-12-31T23:59:59Z')).toBe(true);
    // 超过 review_due 自动降级为 needs_review，不再参与判型
    expect(getCuratedEffectiveStatus(active, '2027-01-01T00:00:01Z')).toBe('needs_review');
    expect(isCuratedRecordActive(active, '2027-01-01T00:00:01Z')).toBe(false);

    // revoked 必须提供 revoke_reason，保留记录但不参与判型
    const revokedWithoutReason = makeCurated({ status: 'revoked' });
    expect(validateCuratedRangeRecord(revokedWithoutReason).ok).toBe(false);

    const revoked = makeCurated({ status: 'revoked', revoke_reason: 'False positive confirmed' });
    expect(validateCuratedRangeRecord(revoked).ok).toBe(true);
    expect(getCuratedEffectiveStatus(revoked, '2026-12-15T00:00:00Z')).toBe('revoked');
    expect(isCuratedRecordActive(revoked, '2026-12-15T00:00:00Z')).toBe(false);

    // matchCuratedLeasingEntity 严格遵守 review_due 与 revoked
    expect(
      matchCuratedLeasingEntity('Internet Utilities NA LLC', '2026-12-15T00:00:00Z', [active])
    ).not.toBeNull();
    expect(
      matchCuratedLeasingEntity('Internet Utilities NA LLC', '2027-01-02T00:00:00Z', [active])
    ).toBeNull();
    expect(
      matchCuratedLeasingEntity('Internet Utilities NA LLC', '2026-12-15T00:00:00Z', [revoked])
    ).toBeNull();
  });

  it('verifies bundled src/data/curated-ranges.json has ONLY Internet Utilities NA LLC and zero unverified ASN candidates', () => {
    const records = getBundledCuratedRanges();
    expect(records).toHaveLength(1);
    expect(records[0].target_type).toBe('registrant');
    expect(records[0].target).toBe('Internet Utilities NA LLC');
    expect(records[0].list).toBe('leasing_entity');
    expect(records[0].license).toBe('ARIN Public RDAP');
    expect(records[0].status).toBe('active');
    expect(records[0].evidence).toContain('16.221');
    expect(records[0].evidence).toContain('2026-12-10');

    const validation = validateCuratedRecords(records, { now: '2026-12-10T12:00:00Z' });
    expect(validation.ok).toBe(true);
    expect(validation.active).toHaveLength(1);

    // 确认方案 3.4 的 6 个调查线索 ASN 均未混入 curated-ranges.json
    const serialized = JSON.stringify(records).toLowerCase();
    for (const candidate of ['5065', 'bunny', 'b2 net', 'octopus web', 'netlab global', 'liasail']) {
      expect(serialized).not.toContain(candidate);
    }

    // 确认词边界匹配：命中准确主体，拒绝子串欺骗
    const match = matchCuratedLeasingEntity('INTERNET UTILITIES NA LLC', '2026-12-10T12:00:00Z');
    expect(match?.matched).toBe(true);
    expect(match?.target).toBe('Internet Utilities NA LLC');
    expect(
      matchCuratedLeasingEntity('FakeInternet Utilities NA LLCX', '2026-12-10T12:00:00Z')
    ).toBeNull();
  });

  it('projectPublicOwnLibrary strips vendor_id, raw evidence, expired records, and revoked/needs_review curated entries', () => {
    const now = '2026-12-20T00:00:00.000Z';
    const activeVpn = makeObs({
      ip: '198.51.100.10',
      role: 'entry',
      pool_type: 'vpn_entry',
      vendor_id: 'SECRET_VENDOR_ID_CG_999',
      hostname: 'secret-host.cg-dialup.net',
      provider: 'CyberGhost',
      observed_at: '2026-12-10T00:00:00.000Z',
    });
    const expiredOpenProxy = makeObs({
      ip: '198.51.100.20',
      role: 'open_proxy',
      pool_type: 'open_proxy',
      source: 'mit_open_proxy_feed',
      vendor_id: 'SECRET_PROXY_SRC',
      provider: null,
      observed_at: '2026-12-10T00:00:00.000Z', // 7d -> 12-17 过期
    });
    const activeOpenProxy = makeObs({
      ip: '198.51.100.21',
      role: 'open_proxy',
      pool_type: 'open_proxy',
      source: 'mit_open_proxy_feed',
      vendor_id: 'SECRET_PROXY_ACTIVE',
      provider: null,
      observed_at: '2026-12-18T00:00:00.000Z', // 7d -> 12-25 仍有效
    });
    const exitPool = makeObs({
      ip: '198.51.100.30',
      role: 'exit',
      pool_type: 'dynamic_residential',
      source: 'own_exit_collector',
      vendor_id: 'SECRET_RES_PROXY_VENDOR_XYZ',
      provider: null,
      observed_at: '2026-12-18T00:00:00.000Z',
    });

    const curatedActive = makeCurated({
      target_type: 'asn',
      target: 'AS64512',
      list: 'isp_proxy_asn',
      evidence: 'SECRET_INTERNAL_INVESTIGATION_LINK_123',
      reviewer: 'internal-reviewer-bob',
      review_due: '2027-06-10',
    });
    const curatedOverdue = makeCurated({
      target_type: 'asn',
      target: 'AS64513',
      list: 'isp_proxy_asn',
      review_due: '2026-12-15',
    });
    const curatedRevoked = makeCurated({
      target_type: 'asn',
      target: 'AS64514',
      list: 'isp_proxy_asn',
      status: 'revoked',
      revoke_reason: 'Revoked on audit',
    });

    const projected = projectPublicOwnLibrary({
      observations: [activeVpn, expiredOpenProxy, activeOpenProxy, exitPool],
      curatedRanges: [curatedActive, curatedOverdue, curatedRevoked],
      now,
    });

    expect(projected.vpnEntries).toHaveLength(1);
    expect(projected.vpnEntries[0].target).toBe('198.51.100.10');
    expect(projected.vpnEntries[0].provider).toBe('CyberGhost');

    expect(projected.openProxies).toHaveLength(1);
    expect(projected.openProxies[0].target).toBe('198.51.100.21');

    expect(projected.curated).toHaveLength(1);
    expect(projected.curated[0].target).toBe('AS64512');

    // 彻底剥离内部 vendor_id、原始 evidence、hostname、reviewer、revoke_reason、batch_id
    const jsonText = JSON.stringify(projected);
    expect(jsonText).not.toContain('vendor_id');
    expect(jsonText).not.toContain('SECRET_VENDOR_ID_CG_999');
    expect(jsonText).not.toContain('SECRET_RES_PROXY_VENDOR_XYZ');
    expect(jsonText).not.toContain('SECRET_INTERNAL_INVESTIGATION_LINK_123');
    expect(jsonText).not.toContain('internal-reviewer-bob');
    expect(jsonText).not.toContain('secret-host.cg-dialup.net');
    expect(jsonText).not.toContain('Revoked on audit');
    expect(jsonText).not.toContain('batch_id');
  });

  it('wires own-library lookup into DatasetStore with exact IPv4 /32, IPv6 /64, runtime expiry, and hot-reload sanitization guard', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-ownlib-store-'));
    try {
      const publicData = projectPublicOwnLibrary({
        observations: [
          makeObs({
            ip: '198.51.100.10',
            role: 'entry',
            pool_type: 'vpn_entry',
            provider: 'CyberGhost',
            observed_at: '2026-12-10T00:00:00.000Z',
          }),
          makeObs({
            ip: '2001:4860:4860:9::10',
            role: 'open_proxy',
            pool_type: 'open_proxy',
            source: 'mit_open_proxy_feed',
            provider: null,
            observed_at: '2026-12-10T00:00:00.000Z',
          }),
        ],
        curatedRanges: [
          makeCurated({
            target_type: 'asn',
            target: 'AS64512',
            list: 'isp_proxy_asn',
            license: 'Verified Direct Probe + ARIN RDAP',
            review_due: '2027-01-15',
          }),
        ],
        now: '2026-12-11T00:00:00.000Z',
      });

      fs.writeFileSync(
        path.join(tmpDir, 'asn-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([ipv4ToInt('198.51.100.0')!]),
          Uint32Array.from([ipv4ToInt('198.51.100.255')!]),
          Uint32Array.from([64512])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'asn-meta.json'),
        JSON.stringify({ '64512': { o: 'Example Proxy ASN', c: 'US', cat: 'isp' } })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'own-library-public.json'),
        JSON.stringify(publicData)
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-11T00:00:00Z', sources: {} })
      );

      const store = new DatasetStore(tmpDir);
      const hitExact = store.lookup('198.51.100.10', '2026-12-12T00:00:00Z');
      expect(hitExact.ownLibrary?.vpnEntry).toEqual({
        matched: true,
        provider: 'CyberGhost',
        observedAt: '2026-12-10T00:00:00.000Z',
      });
      expect(hitExact.ownLibrary?.curatedIspProxyAsn).toEqual({
        matched: true,
        entry: 'AS64512',
        source: 'Verified Direct Probe + ARIN RDAP',
      });

      // 防扩散：同 /24 内相邻 IPv4 绝不命中 vpnEntry（但命中同一 AS64512 的人工名单）
      const siblingV4 = store.lookup('198.51.100.11', '2026-12-12T00:00:00Z');
      expect(siblingV4.ownLibrary?.vpnEntry).toBeNull();
      expect(siblingV4.ownLibrary?.curatedIspProxyAsn?.matched).toBe(true);

      // IPv6 按 /64 聚合匹配，不同 /64 不匹配
      const sameV6Slash64 = store.lookup('2001:4860:4860:9::99', '2026-12-12T00:00:00Z');
      expect(sameV6Slash64.ownLibrary?.openProxy).toEqual({
        matched: true,
        observedAt: '2026-12-10T00:00:00.000Z',
        source: 'mit_open_proxy_feed',
      });
      const otherV6Slash64 = store.lookup('2001:4860:4860:a::99', '2026-12-12T00:00:00Z');
      expect(otherV6Slash64.ownLibrary).toBeNull();

      // 运行时过期校验：超过 7 天后 openProxy 失效；超过 30 天后 vpnEntry 失效；超过 review_due 后 ASN 失效
      expect(
        store.lookup('2001:4860:4860:9::99', '2026-12-18T00:00:00Z').ownLibrary
      ).toBeNull();
      expect(
        store.lookup('198.51.100.10', '2027-01-20T00:00:00Z').ownLibrary
      ).toBeNull();

      // 篡改 own-library-public.json 注入 vendor_id：热重载必须拒绝并保留上一份健康内存索引
      const idx = buildOwnLibraryRuntimeIndex(publicData);
      expect(lookupOwnLibrary(idx, parseIp('198.51.100.10')!, null, '2026-12-12T00:00:00Z')?.vpnEntry?.matched).toBe(true);

      fs.writeFileSync(
        path.join(tmpDir, 'own-library-public.json'),
        JSON.stringify({ ...publicData, vpnEntries: [{ ...publicData.vpnEntries[0], vendor_id: 'LEAKED' }] })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-11T01:00:00Z', sources: {} })
      );
      store.forceReload();
      // 依然保持旧版 builtAt（拒绝加载被污染的新包）
      expect(store.getMetadata().builtAt).toBe('2026-12-11T00:00:00Z');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('own-library free collection & validation scripts (Plan B §3.3 / §3.5)', () => {
  it('resolve-vpn-hostnames enforces holdout vendors, 30-day TTL, IPv6 /64 aggregation, and strips vendor_id', async () => {
    expect(DEFAULT_HOLDOUT_VENDORS).toHaveLength(2);

    const mockDns: Record<string, string[]> = {
      '87-1-us.cg-dialup.net:A': ['198.51.100.10'],
      '87-1-us.cg-dialup.net:AAAA': ['2606:4700:4700:1::10'],
      'us.lazerpenguin.com:A': ['203.0.113.50'], // TunnelBear (holdout)
      'nl.hideservers.net:A': ['203.0.113.60'], // hide.me (holdout)
    };

    const result = await resolveVpnHostnames({
      catalog: [
        {
          provider: 'CyberGhost',
          vendorId: 'internal_cg',
          source: 'vpn_hostname_doh:cyberghost',
          sourceVersion: 'v1',
          hostnames: ['87-1-us.cg-dialup.net'],
        },
        {
          provider: 'TunnelBear',
          vendorId: 'internal_tb',
          source: 'vpn_hostname_doh:tunnelbear',
          sourceVersion: 'v1',
          hostnames: ['us.lazerpenguin.com'],
        },
        {
          provider: 'hide.me',
          vendorId: 'internal_hm',
          source: 'vpn_hostname_doh:hideme',
          sourceVersion: 'v1',
          hostnames: ['nl.hideservers.net'],
        },
      ],
      holdoutVendors: ['TunnelBear', 'hide.me'],
      observedAt: '2026-12-10T00:00:00.000Z',
      rejectPrivate: false,
      dohQuery: async (host: string, rtype: string) => ({
        ok: true,
        ips: mockDns[`${host}:${rtype}`] ?? [],
      }),
    });

    // 留出的 2 家厂商严禁进入公开派生表，只进 holdoutObservations
    expect(result.holdoutObservations).toHaveLength(2);
    expect(result.publicVpnEntries).toHaveLength(2);
    const providers = result.publicVpnEntries.map((e: { provider: string | null }) => e.provider);
    expect(providers).toEqual(['CyberGhost', 'CyberGhost']);
    expect(JSON.stringify(result.publicVpnEntries)).not.toContain('TunnelBear');
    expect(JSON.stringify(result.publicVpnEntries)).not.toContain('hide.me');
    expect(JSON.stringify(result.publicVpnEntries)).not.toContain('vendor_id');
    expect(JSON.stringify(result.publicVpnEntries)).not.toContain('internal_cg');

    // 验证 30 天过期与 IPv6 /64 聚合
    const v6Item = result.publicVpnEntries.find((e: { version: number }) => e.version === 6);
    expect(v6Item.target).toBe('2606:4700:4700:1::/64');
    expect(v6Item.expiresAt).toBe('2027-01-09T00:00:00.000Z');
  });

  it('verify-open-proxies requires explicit license & whoami-url, rejects spoofed headers, and sets 7-day expiry', async () => {
    expect(
      validateOpenProxyConfig({
        whoamiUrl: '',
        license: 'MIT',
        source: 'open_feed',
      }).ok
    ).toBe(false);
    expect(
      validateOpenProxyConfig({
        whoamiUrl: 'https://engine.ipqc.cc/v1/whoami',
        license: 'unknown',
        source: 'open_feed',
      }).ok
    ).toBe(false);
    expect(
      validateOpenProxyConfig({
        whoamiUrl: 'https://engine.ipqc.cc/v1/whoami',
        license: 'MIT',
        source: 'proxycheck',
      }).ok
    ).toBe(false);

    const res = await verifyOpenProxies({
      proxies: [
        { protocol: 'http', host: '198.51.100.1', port: 8080, raw: 'http://198.51.100.1:8080' },
        { protocol: 'socks5', host: '198.51.100.2', port: 1080, raw: 'socks5://198.51.100.2:1080' },
      ],
      whoamiUrl: 'https://engine.ipqc.cc/v1/whoami',
      license: 'MIT',
      source: 'licensed_open_proxy_feed',
      observedAt: '2026-12-10T00:00:00.000Z',
      rejectPrivate: false,
      probeFn: async (proxy: { host: string }) => {
        if (proxy.host === '198.51.100.1') {
          // 真实出口 IP 与代理入口 IP 不同时，记录真实出口 IP
          return { ip: '203.0.113.88', trustedProxy: true };
        }
        // 伪造转发头回显必须拒绝
        return { ip: '203.0.113.99', trustedProxy: false };
      },
    });

    expect(res.verifiedCount).toBe(1);
    expect(res.rejectedCount).toBe(1);
    expect(res.observations[0].ip).toBe('203.0.113.88');
    expect(res.observations[0].role).toBe('open_proxy');
    expect(res.observations[0].expires_at).toBe('2026-12-17T00:00:00.000Z');
    expect(res.publicOpenProxies[0].target).toBe('203.0.113.88');

    // merge-public 合并后丢弃已过期条目
    const merged = mergePublicOwnLibrary({
      openProxies: res.publicOpenProxies,
      now: '2026-12-18T00:00:00.000Z',
    });
    expect(merged.openProxies).toHaveLength(0);
  });
});
