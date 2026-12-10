import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KNOWN_ASNS } from '@/lib/datasets/asn-classify';
import {
  CLOUD_KIND_CDN_EDGE,
  CLOUD_KIND_DATACENTER,
  CLOUD_KIND_RELAY,
  CLOUD_KIND_VPN,
  CLOUD_KIND_WARP,
  decodeRangeIndexV6Compat,
  decodeRangeIndexV6Full,
  decodeRangeIndexV6Hi,
  decodeRiskIndexV4,
  DROP_FLAG_SPAMHAUS,
  encodeRangeIndexV4,
  encodeRangeIndexV6Full,
  encodeRangeIndexV6Hi,
  encodeRiskIndexV4,
  flattenRangeIntervalsV6Full,
  lookupRangeIndexV6Compat,
  lookupRangeIndexV6Full,
  lookupRiskIpV4,
  RISK_V6_FLAG_BLOCKLIST_DE,
} from '@/lib/datasets/binary-format';
import {
  getIpRiskCacheKey,
  ipv4ToInt,
  isPrivateIpv6,
  parseIp,
} from '@/lib/datasets/ip-utils';
import {
  ASN_PTR_OWNERSHIP_RULES,
  evaluatePtrResidentialEvidence,
} from '@/lib/datasets/ptr-ownership';
import { DatasetStore } from '@/lib/datasets/store';

function packCloudVal(flags: number, providerId: number): number {
  return (((flags & 0xff) << 16) | (providerId & 0xffff)) >>> 0;
}

describe('IPv6 128-bit cache key isolation & RFC reserved blocks', () => {
  it('generates distinct ip6v2 cache keys for two /128 addresses inside the same /64', () => {
    const a = parseIp('2606:4700:4700:1::10')!;
    const b = parseIp('2606:4700:4700:1::20')!;
    expect(a.cidr64).toBe(b.cidr64);
    expect(getIpRiskCacheKey(a)).toBe('ip6v2:2606:4700:4700:1::10');
    expect(getIpRiskCacheKey(b)).toBe('ip6v2:2606:4700:4700:1::20');
    expect(getIpRiskCacheKey(a)).not.toBe(getIpRiskCacheKey(b));
    // 确认与旧版 ip6:<cidr64> 前缀完全隔离
    expect(getIpRiskCacheKey(a).startsWith('ip6v2:')).toBe(true);
  });

  it('identifies discard, benchmarking, ORCHID, and NAT64 IPv6 reserved ranges accurately', () => {
    const reserved = [
      '100::',
      '100::1',
      '100::ffff:ffff:ffff:ffff',
      '2001:2::1',
      '2001:2:0:ffff::1',
      '2001:10::1',
      '2001:1f:ffff::1',
      '2001:20::1',
      '64:ff9b::192.0.2.1',
      '64:ff9b::8.8.8.8',
      '64:ff9b:1::1',
      '64:ff9b:1:abcd::1',
    ];
    for (const ip of reserved) {
      const parsed = parseIp(ip);
      expect(parsed, `expected ${ip} to parse`).not.toBeNull();
      expect(parsed?.isPrivate, `expected ${ip} to be private/reserved`).toBe(true);
      expect(parsed?.isBogon, `expected ${ip} to be bogon`).toBe(true);
      expect(
        isPrivateIpv6(parsed!.ipv6Hi!, parsed!.ipv6Lo!),
        `expected isPrivateIpv6(${ip}) = true`,
      ).toBe(true);
    }

    const publicIps = [
      '100:1::1',
      '2001:2:1::1',
      '2001:200::1',
      '64:ff9b:0:1::1',
      '64:ff9b::1:0:0',
      '64:ff9b:2::1',
      '2606:4700:4700::1111',
    ];
    for (const ip of publicIps) {
      const parsed = parseIp(ip)!;
      expect(parsed.isPrivate, `expected ${ip} NOT to be private`).toBe(false);
    }
  });
});

describe('IPQ6F 128-bit exact range index & backward compatibility', () => {
  it('flattens overlapping/nested 128-bit IPv6 intervals without expanding /80 or /128 to /64', () => {
    // 构造同 /64 内的三段：大段 /48 (prio 4) 中嵌套 /80 (prio 6) 与单地址 /128 (prio 7)
    const pBase = parseIp('2a09:bac0::')!;
    const pEnd48 = parseIp('2a09:bac0:ffff:ffff:ffff:ffff:ffff:ffff')!;
    const p80Start = parseIp('2a09:bac0:0:1:100::')!;
    const p80End = parseIp('2a09:bac0:0:1:100:ffff:ffff:ffff')!;
    const p128 = parseIp('2a09:bac0:0:1::99')!;

    const flattened = flattenRangeIntervalsV6Full([
      {
        startHi: pBase.ipv6Hi!,
        startLo: pBase.ipv6Lo!,
        endHi: pEnd48.ipv6Hi!,
        endLo: pEnd48.ipv6Lo!,
        value: 100,
        priority: 4,
      },
      {
        startHi: p80Start.ipv6Hi!,
        startLo: p80Start.ipv6Lo!,
        endHi: p80End.ipv6Hi!,
        endLo: p80End.ipv6Lo!,
        value: 200,
        priority: 6,
      },
      {
        startHi: p128.ipv6Hi!,
        startLo: p128.ipv6Lo!,
        endHi: p128.ipv6Hi!,
        endLo: p128.ipv6Lo!,
        value: 300,
        priority: 7,
      },
    ]);

    const buf = encodeRangeIndexV6Full(
      flattened.startHi,
      flattened.startLo,
      flattened.endHi,
      flattened.endLo,
      flattened.values,
    );
    expect(buf.toString('ascii', 0, 5)).toBe('IPQ6F');
    const decoded = decodeRangeIndexV6Full(buf);

    // 同一 /64 (`2a09:bac0:0:1::/64`) 内的不同主机精准命中不同规则
    const siblingIn64 = parseIp('2a09:bac0:0:1::98')!;
    const in80 = parseIp('2a09:bac0:0:1:100::5')!;
    const after80 = parseIp('2a09:bac0:0:1:101::1')!;

    expect(lookupRangeIndexV6Full(decoded, p128.ipv6Hi!, p128.ipv6Lo!)).toBe(300);
    expect(lookupRangeIndexV6Full(decoded, siblingIn64.ipv6Hi!, siblingIn64.ipv6Lo!)).toBe(100);
    expect(lookupRangeIndexV6Full(decoded, in80.ipv6Hi!, in80.ipv6Lo!)).toBe(200);
    expect(lookupRangeIndexV6Full(decoded, after80.ipv6Hi!, after80.ipv6Lo!)).toBe(100);

    // 确认旧版 decodeRangeIndexV6Hi 不会把 IPQ6F 误识别为 IPQ6
    expect(() => decodeRangeIndexV6Hi(buf)).toThrow();
  });

  it('supports backward-compatible reading of legacy IPQ6 cloud-v6.bin via decodeRangeIndexV6Compat', () => {
    const p1 = parseIp('2606:4700:4700::1111')!;
    const legacyBuf = encodeRangeIndexV6Hi(
      BigUint64Array.from([p1.ipv6Hi!]),
      BigUint64Array.from([p1.ipv6Hi!]),
      Uint32Array.from([packCloudVal(CLOUD_KIND_DATACENTER | CLOUD_KIND_CDN_EDGE, 0)]),
    );
    const compat = decodeRangeIndexV6Compat(legacyBuf);
    expect(compat.format).toBe('IPQ6');
    expect(lookupRangeIndexV6Compat(compat, p1.ipv6Hi!, p1.ipv6Lo!)).toBe(
      packCloudVal(CLOUD_KIND_DATACENTER | CLOUD_KIND_CDN_EDGE, 0),
    );
  });

  it('isolates /128 IPv6 risk (Blocklist.de / DROPv6 / VPN) within the exact same /64 in DatasetStore', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-v6-iso-'));
    try {
      const targetRisk = parseIp('2001:4860:4860:999::1')!;
      const siblingClean = parseIp('2001:4860:4860:999::2')!;
      const dropStart = parseIp('2001:678:73c::')!;
      const dropEnd = parseIp('2001:678:73c:ffff:ffff:ffff:ffff:ffff')!;
      const dropProbe = parseIp('2001:678:73c::1')!;
      const warpV6Start = parseIp('2a09:bac0::')!;
      const warpV6End = parseIp('2a09:bac7:ffff:ffff:ffff:ffff:ffff:ffff')!;
      const warpV6Probe = parseIp('2a09:bac1::1')!;

      const riskV6 = flattenRangeIntervalsV6Full([
        {
          startHi: targetRisk.ipv6Hi!,
          startLo: targetRisk.ipv6Lo!,
          endHi: targetRisk.ipv6Hi!,
          endLo: targetRisk.ipv6Lo!,
          value: RISK_V6_FLAG_BLOCKLIST_DE,
        },
      ]);
      fs.writeFileSync(
        path.join(tmpDir, 'risk-v6.bin'),
        encodeRangeIndexV6Full(
          riskV6.startHi,
          riskV6.startLo,
          riskV6.endHi,
          riskV6.endLo,
          riskV6.values,
        ),
      );

      const dropV6 = flattenRangeIntervalsV6Full([
        {
          startHi: dropStart.ipv6Hi!,
          startLo: dropStart.ipv6Lo!,
          endHi: dropEnd.ipv6Hi!,
          endLo: dropEnd.ipv6Lo!,
          value: DROP_FLAG_SPAMHAUS,
        },
      ]);
      fs.writeFileSync(
        path.join(tmpDir, 'drop-v6.bin'),
        encodeRangeIndexV6Full(
          dropV6.startHi,
          dropV6.startLo,
          dropV6.endHi,
          dropV6.endLo,
          dropV6.values,
        ),
      );

      // cloud-v6.bin 中对 targetRisk 单 /128 标 VPN，同时对 2a09:bac0::/29 标 WARP
      const cloudV6 = flattenRangeIntervalsV6Full([
        {
          startHi: targetRisk.ipv6Hi!,
          startLo: targetRisk.ipv6Lo!,
          endHi: targetRisk.ipv6Hi!,
          endLo: targetRisk.ipv6Lo!,
          value: packCloudVal(CLOUD_KIND_VPN | CLOUD_KIND_DATACENTER, 0),
          priority: 6,
        },
        {
          startHi: warpV6Start.ipv6Hi!,
          startLo: warpV6Start.ipv6Lo!,
          endHi: warpV6End.ipv6Hi!,
          endLo: warpV6End.ipv6Lo!,
          value: packCloudVal(CLOUD_KIND_WARP | CLOUD_KIND_DATACENTER, 1),
          priority: 7,
        },
      ]);
      fs.writeFileSync(
        path.join(tmpDir, 'cloud-v6.bin'),
        encodeRangeIndexV6Full(
          cloudV6.startHi,
          cloudV6.startLo,
          cloudV6.endHi,
          cloudV6.endLo,
          cloudV6.values,
        ),
      );
      fs.writeFileSync(
        path.join(tmpDir, 'cloud-providers.json'),
        JSON.stringify(['X4BNet VPN', 'Cloudflare WARP']),
      );
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-10T00:00:00Z', sources: {} }),
      );

      const store = new DatasetStore(tmpDir);
      const hitRes = store.lookup(targetRisk);
      expect(hitRes.datasetsLoaded).toBe(true);
      expect(hitRes.risk.inBlocklistDe).toBe(true);
      expect(hitRes.cloud.matched).toBe(true);
      expect(hitRes.cloud.isVpn).toBe(true);
      expect(hitRes.cloud.provider).toBe('X4BNet VPN');

      // 同一 /64 内的兄弟地址绝不能受污染！
      const cleanRes = store.lookup(siblingClean);
      expect(cleanRes.risk.inBlocklistDe).toBe(false);
      expect(cleanRes.risk.inSpamhausDrop).toBe(false);
      expect(cleanRes.cloud.matched).toBe(false);
      expect(cleanRes.cloud.isVpn).toBe(false);

      // Spamhaus DROPv6 命中
      const dropRes = store.lookup(dropProbe);
      expect(dropRes.risk.inSpamhausDrop).toBe(true);

      // Cloudflare WARP IPv6 标志
      const warpRes = store.lookup(warpV6Probe);
      expect(warpRes.cloud.matched).toBe(true);
      expect(warpRes.cloud.provider).toBe('Cloudflare WARP');
      expect(warpRes.cloud.isWarp).toBe(true);
      expect(warpRes.cloud.isCdnEdge).toBe(false);
      expect(warpRes.cloud.isDatacenter).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Cloudflare WARP 104.28.0.0/16 & Blocklist.de IPv4', () => {
  it('marks 104.28.0.0/16 as isWarp=true, isCdnEdge=false while excluding 1.1.1.1/1.0.0.1 and keeping Apple Relay isolated', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipqc-warp-v4-'));
    try {
      const cfCdnStart = ipv4ToInt('104.16.0.0')!;
      const cfCdnEnd = ipv4ToInt('104.27.255.255')!;
      const warpStart = ipv4ToInt('104.28.0.0')!;
      const warpEnd = ipv4ToInt('104.28.255.255')!;
      const dns1 = ipv4ToInt('1.1.1.1')!;
      const dns2 = ipv4ToInt('1.0.0.1')!;
      const relayIp = ipv4ToInt('104.28.28.1')!;

      // 注意：刻意按有序区间放入：1.0.0.1 / 1.1.1.1(测试防御性排除) / 104.16 / 104.28(拆开给 relayIp)
      fs.writeFileSync(
        path.join(tmpDir, 'cloud-v4.bin'),
        encodeRangeIndexV4(
          Uint32Array.from([
            dns2,
            dns1,
            cfCdnStart,
            warpStart,
            relayIp,
            relayIp + 1,
          ]),
          Uint32Array.from([
            dns2,
            dns1,
            cfCdnEnd,
            relayIp - 1,
            relayIp,
            warpEnd,
          ]),
          Uint32Array.from([
            packCloudVal(CLOUD_KIND_WARP | CLOUD_KIND_DATACENTER, 1),
            packCloudVal(CLOUD_KIND_DATACENTER | CLOUD_KIND_CDN_EDGE, 0),
            packCloudVal(CLOUD_KIND_DATACENTER | CLOUD_KIND_CDN_EDGE, 0),
            packCloudVal(CLOUD_KIND_WARP | CLOUD_KIND_DATACENTER, 1),
            packCloudVal(CLOUD_KIND_RELAY, 2),
            packCloudVal(CLOUD_KIND_WARP | CLOUD_KIND_DATACENTER, 1),
          ]),
        ),
      );
      fs.writeFileSync(
        path.join(tmpDir, 'cloud-providers.json'),
        JSON.stringify(['Cloudflare', 'Cloudflare WARP', 'Apple Private Relay']),
      );

      // 同时测试 RiskIndexV4 尾部 blocklistDeIps
      const atkIp = ipv4ToInt('45.155.205.10')!;
      const ipsumIp = ipv4ToInt('45.155.205.1')!;
      const riskBuf = encodeRiskIndexV4(
        Uint32Array.from([ipsumIp]),
        Uint8Array.from([2]),
        Uint32Array.from([(ipsumIp >>> 8) >>> 0]),
        Uint16Array.from([1]),
        Uint32Array.from([atkIp]),
      );
      fs.writeFileSync(path.join(tmpDir, 'risk-v4.bin'), riskBuf);
      const decodedRisk = decodeRiskIndexV4(riskBuf);
      expect(lookupRiskIpV4(decodedRisk, atkIp)).toEqual({
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inBlocklistDe: true,
      });

      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ version: 2, builtAt: '2026-12-10T00:00:00Z', sources: {} }),
      );

      const store = new DatasetStore(tmpDir);

      const warpSample = store.lookup('104.28.198.10');
      expect(warpSample.cloud.matched).toBe(true);
      expect(warpSample.cloud.provider).toBe('Cloudflare WARP');
      expect(warpSample.cloud.isWarp).toBe(true);
      expect(warpSample.cloud.isCdnEdge).toBe(false);
      expect(warpSample.cloud.isDatacenter).toBe(true);

      const cdnSample = store.lookup('104.16.10.10');
      expect(cdnSample.cloud.isCdnEdge).toBe(true);
      expect(cdnSample.cloud.isWarp).toBe(false);

      const relaySample = store.lookup('104.28.28.1');
      expect(relaySample.cloud.isRelay).toBe(true);
      expect(relaySample.cloud.isWarp).toBe(false);

      // 1.1.1.1 / 1.0.0.1 公共 DNS 绝不被标为 WARP
      expect(store.lookup('1.1.1.1').cloud.isWarp).toBe(false);
      expect(store.lookup('1.0.0.1').cloud.isWarp).toBe(false);

      // Blocklist.de IPv4 命中
      expect(store.lookup('45.155.205.10').risk.inBlocklistDe).toBe(true);
      expect(store.lookup('45.155.205.10').risk.ipsumHits).toBe(0);
      expect(store.lookup('45.155.205.1').risk.inBlocklistDe).toBe(false);
      expect(store.lookup('45.155.205.1').risk.ipsumHits).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('asn-classify expansion', () => {
  it('includes newly added VPN/proxy and high-turnover VPS ASNs', () => {
    const vpnAsns = [136787, 141039, 147049, 207137, 58546, 9009];
    for (const asn of vpnAsns) {
      expect(KNOWN_ASNS[asn]?.kind, `AS${asn} should be vpn`).toBe('vpn');
    }

    const proxyAsns = [396319, 209043, 395925];
    for (const asn of proxyAsns) {
      expect(KNOWN_ASNS[asn]?.kind, `AS${asn} should be proxy`).toBe('proxy');
    }

    const vpsAsns = [
      53808, 149440, 212083, 202602, 149132, 396856, 61112, 63150, 152913,
      906, 54574, 32519, 917, 969, 23961, 35487, 40065, 206804, 399077, 11878,
    ];
    for (const asn of vpsAsns) {
      expect(
        KNOWN_ASNS[asn]?.kind === 'vps_dirty' || KNOWN_ASNS[asn]?.kind === 'cloud',
        `AS${asn} should be vps_dirty or cloud`,
      ).toBe(true);
    }
  });
});

describe('ptr-ownership strict subscriberPattern & ISP rules', () => {
  it('accepts AS6079 RCN cable subscriber PTR and rejects subnet.rcn.com / bare domains', () => {
    expect(ASN_PTR_OWNERSHIP_RULES[6079]?.requireSubscriberPattern).toBe(true);

    expect(
      evaluatePtrResidentialEvidence(
        6079,
        '209-6-10-5.s1025.c3-0.ded-ubr1.sbo-ded.ma.cable.rcncustomer.com',
        true,
      ).ownershipVerified,
    ).toBe(true);

    expect(
      evaluatePtrResidentialEvidence(6079, '1-2-3-4.subnet.rcn.com', true).ownershipVerified,
    ).toBe(false);

    // 即使不含 bb/res/host/static 片段，由于 requireSubscriberPattern=true 也必须拒绝非接入命名模式
    expect(
      evaluatePtrResidentialEvidence(6079, 'business-cust.rcncustomer.com', true)
        .ownershipVerified,
    ).toBe(false);
    expect(
      evaluatePtrResidentialEvidence(6079, 'ns1.cable.rcncustomer.com', true)
        .ownershipVerified,
    ).toBe(false);
  });

  it('enforces requireSubscriberPattern across newly added major residential ISPs', () => {
    const validCases: Array<[number, string]> = [
      [22773, 'ip68-100-10-5.dc.dc.cox.net'],
      [701, 'pool-71-180-10-5.nycmny.fios.verizon.net'],
      [5650, '74-40-10-5.dsl.frontiernet.net'],
      [6128, 'ool-45720a05.dyn.optonline.net'],
      [7029, 'h10.20.30.40.ip.windstream.net'],
      [30036, '173-20-10-5.client.mchsi.com'],
      [209, '71-220-10-5.hlrn.qwest.net'],
      [577, 'HSE-Toronto-ppp123456.sympatico.ca'],
      [812, '99-230-10-5.cpe.net.cable.rogers.com'],
      [852, 'd154-20-10-5.abhsia.telus.net'],
      [3209, 'dslb-088-070-010-005.088.070.pools.vodafone-ip.de'],
      [4766, '121-130-10-5.kornet.net'],
      [2527, 'fp76010a05.tkyo501.ap.nuro.jp'],
    ];

    for (const [asn, host] of validCases) {
      expect(
        evaluatePtrResidentialEvidence(asn, host, true).ownershipVerified,
        `expected AS${asn} host ${host} to pass`,
      ).toBe(true);
    }

    const rejectedCases: Array<[number, string]> = [
      [22773, 'wsip-70-168-10-5.sd.sd.cox.net'],
      [701, 'customer-gateway.verizon.net'],
      [5650, 'corp-portal.frontiernet.net'],
      [6128, 'ool-18be0a05.static.optonline.net'],
      [7029, 'corp.windstream.net'],
      [30036, 'corp.mchsi.com'],
      [209, '205-120-10-5.dia.static.qwest.net'],
      [577, 'business.bell.ca'],
      [812, 'office.rogers.com'],
      [852, 'corporate.telus.net'],
      [3209, 'vpn.vodafone-ip.de'],
      [4766, 'idc-hosting.kornet.net'],
      [2527, 'www.so-net.ne.jp'],
    ];

    for (const [asn, host] of rejectedCases) {
      expect(
        evaluatePtrResidentialEvidence(asn, host, true).ownershipVerified,
        `expected AS${asn} host ${host} to be rejected`,
      ).toBe(false);
    }
  });
});
