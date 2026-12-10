import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decodeBgpAdjacencyIndex,
  decodeRangeIndexV4,
  decodeRangeIndexV6Hi,
  decodeRiskIndexV4,
  encodeBgpAdjacencyIndex,
  encodeRangeIndexV4,
  encodeRangeIndexV6Hi,
  encodeRiskIndexV4,
  lookupBgpAdjacency,
  lookupNeighbor24V4,
  lookupRangeIndexV4,
  lookupRangeIndexV6Hi,
  lookupRiskIpV4,
  RISK_FLAG_BITWIRE_OUT,
  RISK_FLAG_TOR_EXIT,
} from '@/lib/datasets/binary-format';
import {
  getIpRiskCacheKey,
  getNetworkCacheKey,
  intToIpv4,
  ipv4ToInt,
  parseIp,
} from '@/lib/datasets/ip-utils';
import {
  buildOfficialRegistryUrl,
  RDAP_BOOTSTRAP_VERSION,
  resolveRdapRegistry,
} from '@/lib/datasets/rdap-bootstrap';
import { DatasetStore } from '@/lib/datasets/store';
import { getTier1AsnInfo, isTier1Asn, TIER1_ASNS } from '@/lib/datasets/tier1-asns';
import { evaluateIpReport } from '@/lib/scoring';

describe('ip-utils', () => {
  it('parses IPv4, IPv6, and IPv4-mapped IPv6 accurately', () => {
    const v4 = parseIp('73.158.20.5');
    expect(v4).not.toBeNull();
    expect(v4?.version).toBe(4);
    expect(v4?.normalized).toBe('73.158.20.5');
    expect(v4?.isPrivate).toBe(false);
    expect(v4?.cidr24).toBe('73.158.20.0/24');
    expect(getNetworkCacheKey(v4!)).toBe('net4:73.158.20.0/24');
    expect(getIpRiskCacheKey(v4!)).toBe('ip4:73.158.20.5');

    const mapped = parseIp('::ffff:45.76.1.1');
    expect(mapped?.version).toBe(4);
    expect(mapped?.normalized).toBe('45.76.1.1');

    const v6 = parseIp('2606:4700:4700:0000:0000:0000:0000:1111');
    expect(v6).not.toBeNull();
    expect(v6?.version).toBe(6);
    expect(v6?.normalized).toBe('2606:4700:4700::1111');
    expect(v6?.isPrivate).toBe(false);
    expect(v6?.cidr48).toBe('2606:4700:4700::/48');
    expect(v6?.cidr64).toBe('2606:4700:4700:0::/64');
  });

  it('detects private/bogon addresses and rejects invalid strings', () => {
    expect(parseIp('127.0.0.1')?.isPrivate).toBe(true);
    expect(parseIp('10.0.0.1')?.isPrivate).toBe(true);
    expect(parseIp('192.168.1.1')?.isPrivate).toBe(true);
    expect(parseIp('100.64.0.1')?.isPrivate).toBe(true);
    expect(parseIp('::1')?.isPrivate).toBe(true);
    expect(parseIp('fe80::1')?.isPrivate).toBe(true);

    expect(parseIp('100::1')?.isPrivate).toBe(true);
    expect(parseIp('100::1')?.isBogon).toBe(true);
    expect(parseIp('100:1::1')?.isPrivate).toBe(false);
    expect(parseIp('2001:2::1')?.isPrivate).toBe(true);
    expect(parseIp('2001:2:1::1')?.isPrivate).toBe(false);
    expect(parseIp('2001:10::1')?.isPrivate).toBe(true);
    expect(parseIp('2001:200::1')?.isPrivate).toBe(false);
    expect(parseIp('64:ff9b::192.0.2.1')?.isPrivate).toBe(true);
    expect(parseIp('64:ff9b:0:1::1')?.isPrivate).toBe(false);
    expect(parseIp('64:ff9b:1::1')?.isPrivate).toBe(true);
    expect(parseIp('64:ff9b:2::1')?.isPrivate).toBe(false);

    expect(parseIp('999.1.1.1')).toBeNull();
    expect(parseIp('01.2.3.4')).toBeNull();
    expect(parseIp('not-an-ip')).toBeNull();
    expect(parseIp('')).toBeNull();
  });

  it('round-trips ipv4 integer conversions', () => {
    const n = ipv4ToInt('204.8.96.141');
    expect(n).not.toBeNull();
    expect(intToIpv4(n!)).toBe('204.8.96.141');
  });
});

describe('binary-format indexes', () => {
  it('encodes, decodes, and binary-searches RangeIndexV4', () => {
    const s1 = ipv4ToInt('1.1.1.0')!;
    const e1 = ipv4ToInt('1.1.1.255')!;
    const s2 = ipv4ToInt('8.8.8.0')!;
    const e2 = ipv4ToInt('8.8.8.255')!;

    const buf = encodeRangeIndexV4(
      Uint32Array.from([s1, s2]),
      Uint32Array.from([e1, e2]),
      Uint32Array.from([13335, 15169])
    );
    const decoded = decodeRangeIndexV4(buf);
    expect(lookupRangeIndexV4(decoded, ipv4ToInt('1.1.1.1')!)).toBe(13335);
    expect(lookupRangeIndexV4(decoded, ipv4ToInt('8.8.8.8')!)).toBe(15169);
    expect(lookupRangeIndexV4(decoded, ipv4ToInt('4.4.4.4')!)).toBeNull();
  });

  it('encodes, decodes, and binary-searches RangeIndexV6Hi', () => {
    const p1 = parseIp('2606:4700:4700::1111')!;
    const p2 = parseIp('2001:4860:4860::8888')!;
    const buf = encodeRangeIndexV6Hi(
      BigUint64Array.from([p2.ipv6Hi!, p1.ipv6Hi!]),
      BigUint64Array.from([p2.ipv6Hi! + 0xffffn, p1.ipv6Hi! + 0xffffn]),
      Uint32Array.from([15169, 13335])
    );
    const decoded = decodeRangeIndexV6Hi(buf);
    expect(lookupRangeIndexV6Hi(decoded, p2.ipv6Hi!)).toBe(15169);
    expect(lookupRangeIndexV6Hi(decoded, p1.ipv6Hi! + 10n)).toBe(13335);
  });

  it('encodes, decodes, and searches RiskIndexV4 including /24 neighbor counts', () => {
    const ip1 = ipv4ToInt('45.76.1.10')!;
    const ip2 = ipv4ToInt('204.8.96.141')!;
    const net1 = (ip1 >>> 8) >>> 0;
    const net2 = (ip2 >>> 8) >>> 0;

    const buf = encodeRiskIndexV4(
      Uint32Array.from([ip1, ip2]),
      Uint8Array.from([4 | RISK_FLAG_BITWIRE_OUT, 2 | RISK_FLAG_TOR_EXIT]),
      Uint32Array.from([net1, net2]),
      Uint16Array.from([(5 << 8) | 12, (40 << 8) | 100])
    );
    const decoded = decodeRiskIndexV4(buf);
    expect(lookupRiskIpV4(decoded, ip1)).toEqual({
      ipsumHits: 4,
      inBitwire: true,
      inBitwireInbound: false,
      isTorExit: false,
      isBotProxy: false,
      inBlocklistDe: false,
    });
    expect(lookupRiskIpV4(decoded, ip2).isTorExit).toBe(true);
    expect(lookupNeighbor24V4(decoded, ip2)).toEqual({
      flaggedCount: 100,
      highConfidenceCount: 40,
    });
  });

  it('supports atomic DatasetStore loading & hot-reload from a custom directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-ds-test-'));
    try {
      const s = ipv4ToInt('73.158.20.0')!;
      const e = ipv4ToInt('73.158.20.255')!;
      fs.writeFileSync(
        path.join(tmpDir, 'asn-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([s]),
          Uint32Array.from([e]),
          Uint32Array.from([7922])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'asn-meta.json'),
        JSON.stringify({
          '7922': {
            o: 'Comcast Cable',
            c: 'US',
            cat: 'isp',
            tv: 42193664,
            ad: '1997-02-14',
          },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-08T00:00:00Z', sources: {} })
      );

      const store = new DatasetStore(tmpDir);
      const res = store.lookup('73.158.20.5');
      expect(res.datasetsLoaded).toBe(true);
      expect(res.asn.asn).toBe(7922);
      expect(res.asn.category).toBe('isp');
      expect(res.asn.totalIpv4).toBe(42193664);
      expect(res.asn.allocatedDate).toBe('1997-02-14');
      expect(res.asn.isTier1).toBe(false);
      expect(res.asnScale).toEqual({
        ipv4Announced: 42193664,
        allocatedDate: '1997-02-14',
        isTier1: false,
      });
      expect(res.bgpAdjacency).toBeUndefined();

      // 验证 Tier 1 ASN 与缺少 BGP 文件时的安全降级
      const s2 = ipv4ToInt('129.250.35.0')!;
      const e2 = ipv4ToInt('129.250.35.255')!;
      fs.writeFileSync(
        path.join(tmpDir, 'asn-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([s, s2]),
          Uint32Array.from([e, e2]),
          Uint32Array.from([7922, 2914])
        )
      );
      fs.writeFileSync(
        path.join(tmpDir, 'asn-meta.json'),
        JSON.stringify({
          '7922': { o: 'Comcast Cable', c: 'US', cat: 'isp', tv: 42193664, ad: '1997-02-14' },
          '2914': { o: 'NTT America Inc.', c: 'US', cat: 'isp', r: 'tier1_transit', tv: 4854528, ad: '1993-08-18' },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-08T01:00:00Z', sources: {} })
      );
      store.forceReload();
      const tier1Res = store.lookup('129.250.35.250');
      expect(tier1Res.asn.isTier1).toBe(true);
      expect(tier1Res.asn.allocatedDate).toBe('1993-08-18');
      expect(tier1Res.asnScale).toEqual({
        ipv4Announced: 4854528,
        allocatedDate: '1993-08-18',
        isTier1: true,
      });
      expect(tier1Res.bgpAdjacency).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('encodes, decodes, and looks up BgpAdjacencyIndex (IPQB)', () => {
    const buf = encodeBgpAdjacencyIndex([
      {
        originAsn: 13335,
        neighbors: [
          { asn: 174, observedPaths: 120 },
          { asn: 2914, observedPaths: 90 },
        ],
        secondHop: [{ asn: 3356, via: 174 }],
      },
      {
        originAsn: 7922,
        neighbors: [{ asn: 3356, observedPaths: 50 }],
        secondHop: [],
      },
    ]);
    expect(buf.toString('ascii', 0, 4)).toBe('IPQB');
    const decoded = decodeBgpAdjacencyIndex(buf);
    expect(decoded.originCount).toBe(2);
    expect(lookupBgpAdjacency(decoded, 13335)).toEqual({
      neighbors: [
        { asn: 174, observedPaths: 120 },
        { asn: 2914, observedPaths: 90 },
      ],
      secondHop: [{ asn: 3356, via: 174 }],
    });
    expect(lookupBgpAdjacency(decoded, 7922)?.secondHop).toEqual([]);
    expect(lookupBgpAdjacency(decoded, 999999)).toBeNull();
  });
});

describe('tier1-asns', () => {
  it('contains 16+ Tier 1 networks with Wikipedia and PeeringDB citations', () => {
    const asns = Object.keys(TIER1_ASNS).map(Number);
    expect(asns.length).toBeGreaterThanOrEqual(16);
    for (const asn of [
      174, 209, 701, 1299, 2914, 3257, 3320, 3356, 3491, 5511, 6453, 6461,
      6762, 6830, 7018, 12956,
    ]) {
      expect(isTier1Asn(asn)).toBe(true);
      const info = getTier1AsnInfo(asn);
      expect(info?.wikipediaSource).toContain('Tier_1_network');
      expect(info?.peeringDbSource).toContain(`peeringdb.com/asn/${asn}`);
    }
    expect(isTier1Asn(7922)).toBe(false);
    expect(isTier1Asn(13335)).toBe(false);
    expect(isTier1Asn(null)).toBe(false);
    expect(isTier1Asn(0)).toBe(false);
    expect(isTier1Asn(-1)).toBe(false);
  });
});

describe('IANA RDAP Bootstrap (pure zero-Node module)', () => {
  it('resolves all 5 RIRs for IPv4 and IPv6 using longest-prefix match', () => {
    expect(RDAP_BOOTSTRAP_VERSION).toMatch(/^iana-cc0:/);

    expect(resolveRdapRegistry('73.158.20.5')?.registry).toBe('arin');
    expect(resolveRdapRegistry('5.9.1.1')?.registry).toBe('ripe');
    expect(resolveRdapRegistry('95.31.18.119')?.registry).toBe('ripe');
    expect(resolveRdapRegistry('116.14.10.5')?.registry).toBe('apnic');
    expect(resolveRdapRegistry('200.160.2.3')?.registry).toBe('lacnic');
    expect(resolveRdapRegistry('196.216.2.1')?.registry).toBe('afrinic');

    expect(resolveRdapRegistry('::ffff:73.158.20.5')?.registry).toBe('arin');

    expect(resolveRdapRegistry('2606:4700:4700::1111')?.registry).toBe('arin');
    expect(resolveRdapRegistry('2a00:1450:4001::1')?.registry).toBe('ripe');
    expect(resolveRdapRegistry('2400:3200::1')?.registry).toBe('apnic');
    expect(resolveRdapRegistry('2800:3f0:4001::1')?.registry).toBe('lacnic');
    expect(resolveRdapRegistry('2c0f:f248::1')?.registry).toBe('afrinic');
  });

  it('excludes RFC private, loopback, CGNAT, link-local, documentation, and multicast IPs', () => {
    const blocked = [
      '0.0.0.1',
      '10.0.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '169.254.10.20',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.0.2.1',
      '192.88.99.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
      '::ffff:192.168.1.1',
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'ff02::1',
      '2001:db8::1',
      '100::1',
      'not-an-ip',
      '',
    ];
    for (const ip of blocked) {
      expect(resolveRdapRegistry(ip)).toBeNull();
    }
  });

  it('builds official web query URLs and rdapBaseUrls for all 5 RIRs', () => {
    const arin = resolveRdapRegistry('73.158.20.5')!;
    expect(arin.rdapBaseUrls[0]).toBe('https://rdap.arin.net/registry/');
    expect(arin.officialUrl).toContain('search.arin.net/rdap');

    expect(buildOfficialRegistryUrl('ripe', '5.9.1.1')).toContain('apps.db.ripe.net');
    expect(buildOfficialRegistryUrl('apnic', '116.14.10.5')).toContain('wq.apnic.net');
    expect(buildOfficialRegistryUrl('lacnic', '200.7.84.0')).toContain('rdap.lacnic.net');
    expect(buildOfficialRegistryUrl('afrinic', '196.216.2.1')).toContain('afrinic.net/whois');
    expect(buildOfficialRegistryUrl('registro_br', '200.160.2.3')).toContain('rdap.registro.br');

    // 确保纯 TS 模块零 Node.js 内置依赖（可供浏览器与 toolkit 直接复用）
    const rdapSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/datasets/rdap-bootstrap.ts'),
      'utf8'
    );
    expect(rdapSrc).not.toMatch(/from\s+['"]node:/);
    expect(rdapSrc).not.toMatch(/\brequire\s*\(/);
  });
});

function writeValidMiniRelease(
  dir: string,
  options: { builtAt: string; comcastOrg?: string }
) {
  fs.mkdirSync(dir, { recursive: true });
  const cleanStart = ipv4ToInt('73.158.20.0')!;
  const cleanEnd = ipv4ToInt('73.158.20.255')!;
  const torStart = ipv4ToInt('204.8.96.0')!;
  const torEnd = ipv4ToInt('204.8.96.255')!;
  const torIp = ipv4ToInt('204.8.96.141')!;
  const torNet24 = (torIp >>> 8) >>> 0;

  fs.writeFileSync(
    path.join(dir, 'asn-v4.bin'),
    encodeRangeIndexV4(
      Uint32Array.from([cleanStart, torStart]),
      Uint32Array.from([cleanEnd, torEnd]),
      Uint32Array.from([7922, 62744])
    )
  );
  fs.writeFileSync(
    path.join(dir, 'asn-meta.json'),
    JSON.stringify({
      '7922': { o: options.comcastOrg ?? 'Comcast Cable', c: 'US', cat: 'isp' },
      '62744': { o: 'Quintex Alliance Consulting', c: 'US', cat: 'hosting' },
    })
  );
  fs.writeFileSync(
    path.join(dir, 'geo-v4.bin'),
    encodeRangeIndexV4(
      Uint32Array.from([cleanStart, torStart]),
      Uint32Array.from([cleanEnd, torEnd]),
      Uint32Array.from([0, 1])
    )
  );
  fs.writeFileSync(
    path.join(dir, 'geo-strings.json'),
    JSON.stringify(['US|California|San Jose', 'US|California|Los Angeles'])
  );
  fs.writeFileSync(
    path.join(dir, 'reg-v4.bin'),
    encodeRangeIndexV4(
      Uint32Array.from([cleanStart, torStart]),
      Uint32Array.from([cleanEnd, torEnd]),
      Uint32Array.from([0, 0])
    )
  );
  fs.writeFileSync(path.join(dir, 'country-codes.json'), JSON.stringify(['US']));
  fs.writeFileSync(
    path.join(dir, 'risk-v4.bin'),
    encodeRiskIndexV4(
      Uint32Array.from([torIp]),
      Uint8Array.from([5 | RISK_FLAG_TOR_EXIT | RISK_FLAG_BITWIRE_OUT]),
      Uint32Array.from([torNet24]),
      Uint16Array.from([(40 << 8) | 100])
    )
  );
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      version: 2,
      builtAt: options.builtAt,
      sources: {
        'origin-asn': {
          name: 'origin-asn',
          license: 'PDDL',
          records: 2,
          updatedAt: options.builtAt,
        },
        'dbip-lite': {
          name: 'dbip-lite',
          license: 'CC BY 4.0',
          records: 2,
          updatedAt: options.builtAt,
        },
        'stamparm-ipsum': {
          name: 'stamparm-ipsum',
          license: 'Unlicense',
          records: 1,
          updatedAt: options.builtAt,
        },
      },
    })
  );
}

function atomicSwitchSymlink(targetDir: string, linkPath: string) {
  const tmpLink = `${linkPath}.next-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.symlinkSync(targetDir, tmpLink);
  fs.renameSync(tmpLink, linkPath);
}

describe('DatasetStore hot-reload fault-tolerance & recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('preserves previous in-memory dataset on corrupt manifest, truncated bin, or missing core file, and recovers on healthy v2 symlink switch', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T01:00:00Z'));

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-hotreload-'));
    try {
      const relV1 = path.join(tmpRoot, 'rel-v1');
      const relBadManifest = path.join(tmpRoot, 'rel-bad-manifest');
      const relTruncatedBin = path.join(tmpRoot, 'rel-truncated-bin');
      const relMissingGeo = path.join(tmpRoot, 'rel-missing-geo');
      const relV2 = path.join(tmpRoot, 'rel-v2');
      const dataLink = path.join(tmpRoot, 'data');

      // 1. 准备健康 v1 并挂软链
      writeValidMiniRelease(relV1, {
        builtAt: '2026-12-09T01:00:00Z',
        comcastOrg: 'Comcast Cable v1',
      });
      atomicSwitchSymlink(relV1, dataLink);

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const store = new DatasetStore(dataLink);

      const scoreOf = (ip: string) => {
        const parsed = parseIp(ip)!;
        const offline = store.lookup(parsed);
        return evaluateIpReport({ parsed, offline });
      };

      expect(store.getMetadata().loaded).toBe(true);
      expect(store.getMetadata().builtAt).toBe('2026-12-09T01:00:00Z');
      expect(scoreOf('73.158.20.5').score.value).toBe(100);
      expect(scoreOf('204.8.96.141').flags.isTor).toBe(true);
      expect(scoreOf('204.8.96.141').score.value).toBe(0);

      // 2. 原子切换软链到损坏的 manifest.json（非合法 JSON）
      writeValidMiniRelease(relBadManifest, { builtAt: '2026-12-09T01:30:00Z' });
      fs.writeFileSync(path.join(relBadManifest, 'manifest.json'), '{broken json');
      atomicSwitchSymlink(relBadManifest, dataLink);

      // 推进超过 3s 检测窗口，普通查询触发热重载但不抛错、继续沿用 v1 内存版
      vi.advanceTimersByTime(4_000);
      const cleanAfterBadManifest = scoreOf('73.158.20.5');
      const torAfterBadManifest = scoreOf('204.8.96.141');
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(store.getMetadata().builtAt).toBe('2026-12-09T01:00:00Z');
      expect(cleanAfterBadManifest.score.value).toBe(100);
      expect(torAfterBadManifest.score.value).toBe(0);
      expect(torAfterBadManifest.flags.isTor).toBe(true);

      // 验证同指纹 60s 冷却期内不再重复读坏文件打错误日志
      vi.advanceTimersByTime(10_000);
      expect(scoreOf('73.158.20.5').score.value).toBe(100);
      expect(errSpy).toHaveBeenCalledTimes(1);

      // 3. 原子切换软链到截断的 risk-v4.bin（仅保留 12 字节）
      writeValidMiniRelease(relTruncatedBin, { builtAt: '2026-12-09T02:00:00Z' });
      const origRisk = fs.readFileSync(path.join(relTruncatedBin, 'risk-v4.bin'));
      fs.writeFileSync(path.join(relTruncatedBin, 'risk-v4.bin'), origRisk.subarray(0, 12));
      atomicSwitchSymlink(relTruncatedBin, dataLink);

      // 新指纹立即绕过旧坏版本冷却，尝试加载后被截断校验拦截并保留 v1
      vi.advanceTimersByTime(4_000);
      expect(() => store.lookup('73.158.20.5')).not.toThrow();
      expect(errSpy).toHaveBeenCalledTimes(2);
      expect(store.getMetadata().builtAt).toBe('2026-12-09T01:00:00Z');
      expect(scoreOf('73.158.20.5').score.value).toBe(100);
      expect(scoreOf('204.8.96.141').score.value).toBe(0);

      // 4. 原子切换软链到缺失核心 geo-v4.bin 的目录，同样拒绝切换并保活 v1
      writeValidMiniRelease(relMissingGeo, { builtAt: '2026-12-09T02:30:00Z' });
      fs.unlinkSync(path.join(relMissingGeo, 'geo-v4.bin'));
      atomicSwitchSymlink(relMissingGeo, dataLink);

      vi.advanceTimersByTime(4_000);
      expect(store.getMetadata().builtAt).toBe('2026-12-09T01:00:00Z');
      expect(errSpy).toHaveBeenCalledTimes(3);
      expect(scoreOf('73.158.20.5').score.value).toBe(100);

      // 5. 原子切换软链到健康 v2 目录，无需重启且无视旧坏版本冷却，立即成功热重载
      writeValidMiniRelease(relV2, {
        builtAt: '2026-12-09T03:00:00Z',
        comcastOrg: 'Comcast Cable v2',
      });
      atomicSwitchSymlink(relV2, dataLink);

      vi.advanceTimersByTime(4_000);
      expect(store.getMetadata().loaded).toBe(true);
      expect(store.getMetadata().builtAt).toBe('2026-12-09T03:00:00Z');
      expect(store.lookup('73.158.20.5').asn.org).toBe('Comcast Cable v2');
      expect(scoreOf('73.158.20.5').score.value).toBe(100);
      expect(scoreOf('204.8.96.141').score.value).toBe(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
