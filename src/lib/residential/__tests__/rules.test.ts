import { describe, expect, it } from 'vitest';
import {
  areSameIspOrg,
  CURATED_ACCESS_KEYWORDS,
  CURATED_CLOUD_HOSTING_ORGS,
  CURATED_HOSTING_KEYWORDS,
  CURATED_HOSTING_PTR_SUFFIXES,
  CURATED_IP_LEASING_ORGS,
  CURATED_ISP_ORG_ALIASES,
  CURATED_STATIC_KEYWORDS,
  extractRegistryKeywordTags,
  matchCuratedCloudHostingOrg,
  matchCuratedHostingPtrSuffix,
  matchCuratedIpLeasingOrg,
  RULE_BUNDLE_VERSION,
} from '@/lib/residential/curated-lists';
import {
  evaluateFourGates,
  evaluateGate1NetworkAttribution,
  evaluateGate2PrefixAttribution,
  evaluateGate3RegistryContent,
  evaluateGate4ReverseDns,
} from '@/lib/residential/rules';
import type { PtrInfo, RegistryLookupResult } from '@/types/ipqc';

function makeRegistry(overrides: Partial<RegistryLookupResult> = {}): RegistryLookupResult {
  return {
    registry: 'arin',
    status: 'ok',
    handle: 'NET-73-158-0-0-1',
    name: 'BAYAREA-CPE-48',
    rawType: 'ASSIGNMENT',
    rdapStatus: ['active'],
    range: { start: '73.158.0.0', end: '73.158.255.255' },
    directRegistrant: {
      name: 'Comcast IP Services, L.L.C.',
      handle: 'CISL',
      source: 'ARIN RDAP',
    },
    curatedMatch: null,
    keywordTags: { hosting: [], access: ['CPE'], static: [] },
    rwhoisHint: false,
    officialUrl: 'https://search.arin.net/rdap/?query=73.158.20.5',
    ...overrides,
  };
}

function makePtr(overrides: Partial<PtrInfo> = {}): PtrInfo {
  return {
    status: 'found',
    hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
    forwardConfirmed: true,
    ownershipVerified: true,
    ...overrides,
  };
}

describe('curated residential lists & word-boundary matching', () => {
  it('exposes RULE_BUNDLE_VERSION and attributes every curated entry with a source', () => {
    expect(RULE_BUNDLE_VERSION).toBe('2026.12.10-v1');
    for (const org of CURATED_CLOUD_HOSTING_ORGS) {
      expect(org.source.trim().length).toBeGreaterThan(0);
    }
    for (const lease of CURATED_IP_LEASING_ORGS) {
      expect(lease.source.trim().length).toBeGreaterThan(0);
    }
    for (const alias of CURATED_ISP_ORG_ALIASES) {
      expect(alias.source.trim().length).toBeGreaterThan(0);
    }
    for (const kw of [
      ...CURATED_HOSTING_KEYWORDS,
      ...CURATED_ACCESS_KEYWORDS,
      ...CURATED_STATIC_KEYWORDS,
    ]) {
      expect(kw.source.trim().length).toBeGreaterThan(0);
    }
    for (const suffix of CURATED_HOSTING_PTR_SUFFIXES) {
      expect(suffix.source.trim().length).toBeGreaterThan(0);
    }

    // 首批 4 家 IP 租赁商均可匹配
    expect(matchCuratedIpLeasingOrg('IPXO LLC')?.entry).toBe('IPXO');
    expect(matchCuratedIpLeasingOrg('IPv4.Global / Hilco Streambank')?.entry).toContain(
      'IPv4.Global',
    );
    expect(matchCuratedIpLeasingOrg('InterLIR GmbH')?.entry).toBe('InterLIR');
    expect(matchCuratedIpLeasingOrg('LogicWeb Inc.')?.entry).toBe('LogicWeb');

    // Google Fiber 不得被误判为 Google Cloud
    expect(matchCuratedCloudHostingOrg('Google Fiber Inc.')).toBeNull();
    expect(matchCuratedCloudHostingOrg('Google LLC')?.entry).toContain('Google Cloud');

    // 新增商业住宅代理 / 高频 VPS 机房名单校验
    const expectedNewHostingSamples: Array<[string, string]> = [
      ['CLOUD-INTERNET-SERVICES', 'Oxylabs'],
      ['Oxylabs UAB', 'Oxylabs'],
      ['IPRoyal Technologies', 'IPRoyal'],
      ['PacketHub S.A.', 'PacketHub'],
      ['Eleven Holdings Limited', 'Eleven Holdings'],
      ['HK-ELEVEN', 'Eleven Holdings'],
      ['Bright Data Ltd.', 'Bright Data'],
      ['Luminati Networks', 'Bright Data'],
      ['Evoxt Enterprise', 'Evoxt'],
      ['Sharon Networks LLC', 'Sharon Networks'],
      ['MoeDove LLC', 'MoeDove'],
      ['Akile Cloud', 'Akile'],
      ['Bage Cloud LLC', 'Bage Cloud'],
      ['DMIT Inc.', 'DMIT'],
      ['Misaka Network, Inc.', 'Misaka Network'],
      ['CNSERVERS LLC', 'CNSERVERS'],
      ['Hostsymbol Ltd', 'Hostsymbol'],
      ['EstNOC Oy', 'EstNOC'],
      ['Realcloud SRL', 'Realcloud'],
      ['tzulo, inc.', 'Tzulo'],
    ];
    for (const [orgInput, expectedEntry] of expectedNewHostingSamples) {
      const matched = matchCuratedCloudHostingOrg(orgInput);
      expect(matched?.list).toBe('cloud_hosting');
      expect(matched?.entry).toContain(expectedEntry);
      expect(matched?.source.trim().length).toBeGreaterThan(0);
    }

    // 新增机房 PTR 后缀校验（严格 DNS 标签边界）
    expect(matchCuratedHostingPtrSuffix('vm1.ip.evoxt.io')?.provider).toBe('Evoxt');
    expect(matchCuratedHostingPtrSuffix('node.cust.tzulo.com')?.provider).toBe('Tzulo');
    expect(matchCuratedHostingPtrSuffix('evilevoxt.io')).toBeNull();
    expect(matchCuratedHostingPtrSuffix('ip.evoxt.io.evil.com')).toBeNull();
  });

  it('enforces strict word-boundary keyword matching and DNS label PTR suffix matching', () => {
    // 禁止子串误判：TOR 不匹配 NETVIGATOR / TORONTO / OPERATOR；CLOUD 不匹配 ICLOUD；COLO 不匹配 COLORADO；HOME 不匹配 OKLAHOMA
    const cleanTags = extractRegistryKeywordTags(
      'NETVIGATOR TORONTO OPERATOR ICLOUD COLORADO OKLAHOMA',
    );
    expect(cleanTags).toEqual({ hosting: [], access: [], static: [] });

    const corbinaTags = extractRegistryKeywordTags('CORBINA-BROADBAND-STATIC');
    expect(corbinaTags).toEqual({
      hosting: [],
      access: ['BROADBAND'],
      static: ['STATIC'],
    });

    const hetznerTags = extractRegistryKeywordTags('HETZNER-fsn1-dc7 Datacenter in Falkenstein');
    expect(hetznerTags.hosting).toContain('DATACENTER');

    const dataCenterTags = extractRegistryKeywordTags('ACME DATA-CENTER BLOCK');
    expect(dataCenterTags.hosting).toContain('DATA-CENTER');

    // 完整 DNS 标签边界匹配 PTR 后缀
    expect(matchCuratedHostingPtrSuffix('ec2-1-2-3-4.compute-1.amazonaws.com')?.provider).toContain(
      'AWS',
    );
    expect(matchCuratedHostingPtrSuffix('evilamazonaws.com')).toBeNull();
    expect(matchCuratedHostingPtrSuffix('compute.amazonaws.com.evil.org')).toBeNull();
    expect(matchCuratedHostingPtrSuffix('static.1.2.3.4.clients.your-server.de')?.provider).toBe(
      'Hetzner',
    );
  });

  it('matches ISP aliases (Comcast / Charter-Spectrum) while rejecting unrelated orgs', () => {
    expect(
      areSameIspOrg('Comcast Cable Communications, LLC', 'Comcast IP Services, L.L.C.').matched,
    ).toBe(true);
    expect(
      areSameIspOrg('Charter Communications', 'Spectrum').matched,
    ).toBe(true);
    expect(
      areSameIspOrg('Comcast Cable', 'Random Hosting LLC').matched,
    ).toBe(false);
  });
});

describe('Four-gate residential evaluation pure rule engine', () => {
  it('Gate 1 (networkAttribution): enforces fail / pass / unknown boundaries including mobile message', () => {
    expect(evaluateGate1NetworkAttribution({ ipType: 'residential' }).status).toBe('pass');
    expect(evaluateGate1NetworkAttribution({ ipType: 'isp_unverified' }).status).toBe('pass');
    expect(evaluateGate1NetworkAttribution({ ipType: 'unknown' }).status).toBe('unknown');

    const mobileRes = evaluateGate1NetworkAttribution({ ipType: 'mobile' });
    expect(mobileRes.status).toBe('fail');
    expect(mobileRes.summary).toContain('移动网络不算住宅');

    for (const ipType of ['datacenter', 'business', 'education', 'government'] as const) {
      expect(evaluateGate1NetworkAttribution({ ipType }).status).toBe('fail');
    }
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'business',
        ipTypeReasonCode: 'backbone_transit',
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'business',
        ipTypeReasonCode: 'apple_private_relay',
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isVpn: true },
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isTor: true },
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isProxy: true },
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isWarp: true },
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isResidentialProxy: true },
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate1NetworkAttribution({
        ipType: 'residential',
        flags: { isSubleased: true },
      }).status,
    ).toBe('fail');
  });

  it('Gate 2 (prefixAttribution): fails curated cloud/hosting, passes alias match, keeps leasing & rwhoisHint & missing as unknown', () => {
    // 1. Comcast 家宽样本：ASN 机构名与 RDAP 登记机构名不同但通过受控别名表确认
    const comcastGate2 = evaluateGate2PrefixAttribution({
      asn: { asn: 7922, org: 'Comcast Cable Communications, LLC' },
      registry: makeRegistry(),
    });
    expect(comcastGate2.status).toBe('pass');

    // 2. Vultr 机房样本：命中受控云厂商/机房名单 -> fail
    const vultrGate2 = evaluateGate2PrefixAttribution({
      asn: { asn: 20473, org: 'The Constant Company, LLC' },
      registry: makeRegistry({
        name: 'NET-45-76-0-0-23',
        directRegistrant: {
          name: 'Vultr Holdings, LLC',
          handle: 'VHL',
          source: 'ARIN RDAP',
        },
        keywordTags: { hosting: [], access: [], static: [] },
      }),
    });
    expect(vultrGate2.status).toBe('fail');

    // 3. 仅命中 IP 租赁名单 -> unknown（弱信号不直接判 fail）
    const leasingGate2 = evaluateGate2PrefixAttribution({
      asn: { asn: 206092, org: 'Some Customer Network' },
      registry: makeRegistry({
        directRegistrant: {
          name: 'IPXO LLC',
          handle: 'IPXO',
          source: 'RIPE RDAP',
        },
      }),
    });
    expect(leasingGate2.status).toBe('unknown');

    // 4. NTT 样本（rwhoisHint: true，即使机构名相等也不直接放行 -> unknown）
    const nttGate2 = evaluateGate2PrefixAttribution({
      asn: { asn: 2914, org: 'NTT America, Inc.' },
      registry: makeRegistry({
        name: 'NTTA-207-241',
        rawType: 'DIRECT ALLOCATION',
        directRegistrant: {
          name: 'NTT America, Inc.',
          handle: 'NTTAM',
          source: 'ARIN RDAP',
        },
        rwhoisHint: true,
      }),
    });
    expect(nttGate2.status).toBe('unknown');

    // 5. 注册局不可用或机构异名不在受控名单 -> unknown
    expect(
      evaluateGate2PrefixAttribution({
        asn: { asn: 7922, org: 'Comcast Cable' },
        registry: makeRegistry({ status: 'unavailable' }),
      }).status,
    ).toBe('unknown');
    expect(
      evaluateGate2PrefixAttribution({
        asn: { asn: 64500, org: 'Example ISP A' },
        registry: makeRegistry({
          directRegistrant: { name: 'Example Customer B', handle: 'ECB', source: 'ARIN RDAP' },
        }),
      }).status,
    ).toBe('unknown');

    // 6. BT 外租给 Eleven Holdings (HK-ELEVEN) 与 Oxylabs (CLOUD-INTERNET-SERVICES) -> Gate 2 必须 fail
    expect(
      evaluateGate2PrefixAttribution({
        asn: { asn: 2856, org: 'British Telecommunications PLC' },
        registry: makeRegistry({
          registry: 'ripe',
          name: 'HK-ELEVEN',
          directRegistrant: {
            name: 'Eleven Holdings Limited',
            handle: 'EHL-RIPE',
            source: 'RIPE RDAP',
          },
        }),
      }).status,
    ).toBe('fail');
    expect(
      evaluateGate2PrefixAttribution({
        asn: { asn: 396319, org: 'Some ISP' },
        registry: makeRegistry({
          directRegistrant: {
            name: 'CLOUD-INTERNET-SERVICES',
            handle: 'CIS',
            source: 'ARIN RDAP',
          },
        }),
      }).status,
    ).toBe('fail');
  });

  it('Gate 3 (registryContent): fails hosting keywords, passes clean access keywords, marks STATIC as 固定 IP 宽带 unknown', () => {
    expect(
      evaluateGate3RegistryContent({
        registry: makeRegistry({
          name: 'HETZNER-fsn1-dc7',
          directRegistrant: null,
          keywordTags: { hosting: ['DATACENTER'], access: [], static: [] },
        }),
      }).status,
    ).toBe('fail');

    expect(
      evaluateGate3RegistryContent({
        registry: makeRegistry({
          name: 'BAYAREA-CPE-48',
          keywordTags: { hosting: [], access: ['CPE'], static: [] },
        }),
      }).status,
    ).toBe('pass');

    // Beeline 样本：CORBINA-BROADBAND-STATIC -> unknown，原因必须注明“固定 IP 宽带”
    const beelineGate3 = evaluateGate3RegistryContent({
      registry: makeRegistry({
        name: 'CORBINA-BROADBAND-STATIC',
        rawType: 'ASSIGNED PA',
        directRegistrant: null,
        keywordTags: { hosting: [], access: ['BROADBAND'], static: ['STATIC'] },
      }),
    });
    expect(beelineGate3.status).toBe('unknown');
    expect(beelineGate3.summary).toContain('固定 IP 宽带');

    // 仅 rawType='ASSIGNMENT' 但无关键词标签 -> unknown（弱信号不单独判定）
    expect(
      evaluateGate3RegistryContent({
        registry: makeRegistry({
          name: 'NET-45-76-0-0-23',
          rawType: 'ASSIGNMENT',
          keywordTags: { hosting: [], access: [], static: [] },
        }),
      }).status,
    ).toBe('unknown');
  });

  it('Gate 4 (reverseDns): requires forwardConfirmed for hosting suffix fail, trusts ownershipVerified, and treats isolated static/host/biz & neighbor counts as unknown', () => {
    // 1. 正向回验通过 + 机房后缀 -> fail
    expect(
      evaluateGate4ReverseDns({
        ptr: makePtr({
          hostname: '45.76.1.1.vultrusercontent.com',
          forwardConfirmed: true,
          ownershipVerified: false,
        }),
      }).status,
    ).toBe('fail');

    // 2. 机房后缀但未通过正向回验 -> unknown（防止反向伪造）
    expect(
      evaluateGate4ReverseDns({
        ptr: makePtr({
          hostname: '45.76.1.1.vultrusercontent.com',
          forwardConfirmed: false,
          ownershipVerified: false,
        }),
      }).status,
    ).toBe('unknown');

    // 3. ownershipVerified 为真 -> pass
    expect(
      evaluateGate4ReverseDns({
        ptr: makePtr(),
      }).status,
    ).toBe('pass');

    // 4. 孤立 static/host/biz + 邻居全同模板 -> 仍然只能是 unknown（邻居仅作说明）
    const isolatedStaticGate4 = evaluateGate4ReverseDns({
      ptr: makePtr({
        hostname: 'host-95-31-18-119.static.corbina.ru',
        forwardConfirmed: true,
        ownershipVerified: false,
      }),
      neighborPtr: {
        applicable: true,
        sampled: 8,
        found: 8,
        sameTemplate: 8,
        template: 'host-{oct1}-{oct2}-{oct3}-{oct4}.static.corbina.ru',
      },
    });
    expect(isolatedStaticGate4.status).toBe('unknown');
    expect(isolatedStaticGate4.evidence.join(' ')).toContain('同段邻居 PTR 样本');

    // 5. 无 PTR -> unknown
    expect(
      evaluateGate4ReverseDns({
        ptr: {
          status: 'nxdomain',
          hostname: null,
          forwardConfirmed: false,
          ownershipVerified: false,
        },
      }).status,
    ).toBe('unknown');
  });

  it('evaluateFourGates merges all 5 real-world samples cleanly (真住宅 / 不是住宅 / 无法确认)', () => {
    // 1. 73.158.20.5 (Comcast 家宽) -> 四关全 pass -> 真住宅
    const comcast = evaluateFourGates({
      ipType: 'residential',
      ipTypeReasonCode: 'known_residential_whitelist',
      asn: { asn: 7922, org: 'Comcast Cable Communications, LLC' },
      ptr: makePtr(),
      registry: makeRegistry(),
    });
    expect(comcast.verdict).toBe('真住宅');
    expect(comcast.passedGates).toHaveLength(4);
    expect(comcast.failedGates).toEqual([]);
    expect(comcast.ruleBundleVersion).toBe(RULE_BUNDLE_VERSION);

    // 2. 45.76.1.1 (Vultr) -> 第一关、第二关、第四关 fail -> 不是住宅
    const vultr = evaluateFourGates({
      ipType: 'datacenter',
      ipTypeReasonCode: 'known_datacenter',
      asn: { asn: 20473, org: 'The Constant Company, LLC' },
      flags: { isDatacenter: true },
      ptr: makePtr({
        hostname: '45-76-1-1.vultrusercontent.com',
        forwardConfirmed: true,
        ownershipVerified: false,
      }),
      registry: makeRegistry({
        name: 'NET-45-76-0-0-23',
        directRegistrant: { name: 'Vultr Holdings, LLC', handle: 'VHL', source: 'ARIN RDAP' },
        keywordTags: { hosting: [], access: [], static: [] },
      }),
    });
    expect(vultr.verdict).toBe('不是住宅');
    expect(vultr.failedGates).toEqual([
      'network_attribution',
      'prefix_attribution',
      'reverse_dns',
    ]);

    // 3. 95.31.18.119 (Beeline 固定 IP 宽带) -> 无 fail 但含 unknown -> 无法确认
    const beeline = evaluateFourGates({
      ipType: 'residential',
      ipTypeReasonCode: 'known_residential_whitelist',
      asn: { asn: 3216, org: 'PJSC VimpelCom' },
      ptr: makePtr({
        hostname: '95.31.18.119.static.corbina.ru',
        forwardConfirmed: true,
        ownershipVerified: false,
      }),
      registry: makeRegistry({
        registry: 'ripe',
        name: 'CORBINA-BROADBAND-STATIC',
        rawType: 'ASSIGNED PA',
        directRegistrant: null,
        keywordTags: { hosting: [], access: ['BROADBAND'], static: ['STATIC'] },
      }),
    });
    expect(beeline.verdict).toBe('无法确认');
    expect(beeline.failedGates).toEqual([]);
    expect(beeline.unknownGates).toEqual([
      'prefix_attribution',
      'registry_content',
      'reverse_dns',
    ]);

    // 4. 5.9.1.1 (Hetzner) -> 第一关、第三关、第四关 fail -> 不是住宅
    const hetzner = evaluateFourGates({
      ipType: 'datacenter',
      asn: { asn: 24940, org: 'Hetzner Online GmbH' },
      flags: { isDatacenter: true },
      ptr: makePtr({
        hostname: 'static.1.1.9.5.clients.your-server.de',
        forwardConfirmed: true,
        ownershipVerified: false,
      }),
      registry: makeRegistry({
        registry: 'ripe',
        name: 'HETZNER-fsn1-dc7',
        rawType: 'ASSIGNED PA',
        directRegistrant: null,
        keywordTags: { hosting: ['DATACENTER'], access: [], static: [] },
      }),
    });
    expect(hetzner.verdict).toBe('不是住宅');
    expect(hetzner.failedGates).toContain('registry_content');

    // 5. 207.241.90.40 (NTT 骨干网，即使注册局有 rwhoisHint=true，Gate 1 fail -> 不是住宅)
    const nttBackbone = evaluateFourGates({
      ipType: 'business',
      ipTypeReasonCode: 'backbone_transit',
      asn: { asn: 2914, org: 'NTT America, Inc.' },
      ptr: { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
      registry: makeRegistry({
        name: 'NTTA-207-241',
        rawType: 'DIRECT ALLOCATION',
        directRegistrant: { name: 'NTT America, Inc.', handle: 'NTTAM', source: 'ARIN RDAP' },
        keywordTags: { hosting: [], access: [], static: [] },
        rwhoisHint: true,
      }),
    });
    expect(nttBackbone.verdict).toBe('不是住宅');
    expect(nttBackbone.gates.prefixAttribution.status).toBe('unknown');
    expect(nttBackbone.failedGates).toEqual(['network_attribution']);

    // 6. subleased_org（如 66.166.32.5 Cox -> IPNetZone）不应在 Gate 1 误报“外租给云厂商”，整体验证应停在“无法确认”
    const coxIpNetZone = evaluateFourGates({
      ipType: 'isp_unverified',
      ipTypeReasonCode: 'isp_unverified',
      asn: { asn: 22773, org: 'Cox Communications Inc.' },
      flags: { isSubleased: true },
      subleaseStatus: 'subleased_org',
      ptr: { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
      registry: makeRegistry({
        name: 'GTT-CUSTOMER',
        directRegistrant: { name: 'IPNetZone', handle: 'IPNETZONE', source: 'ARIN RDAP' },
        curatedMatch: { list: 'ip_leasing', entry: 'IPNetZone', source: 'Curated IP Leasing' },
        keywordTags: { hosting: [], access: [], static: [] },
      }),
    });
    expect(coxIpNetZone.verdict).toBe('无法确认');
    expect(coxIpNetZone.gates.networkAttribution.status).toBe('pass');
    expect(coxIpNetZone.gates.prefixAttribution.status).toBe('unknown');
    expect(coxIpNetZone.gates.prefixAttribution.reasonCode).toBe('curated_ip_leasing_registrant');

    // 7. Gate 3 当含 STATIC 且 netname 无机房词时，抑制仅来自 remark 的 hosting 词；若 netname 含 VPS 仍判 fail
    const staticRemarkSuppressed = evaluateGate3RegistryContent({
      registry: makeRegistry({
        name: 'CORBINA-BROADBAND-STATIC',
        keywordTags: { hosting: ['SERVER'], access: ['BROADBAND'], static: ['STATIC'] },
        nameHostingKeywords: [],
      }),
    });
    expect(staticRemarkSuppressed.status).toBe('unknown');
    expect(staticRemarkSuppressed.reasonCode).toBe('registry_static_broadband');

    const vpsStaticName = evaluateGate3RegistryContent({
      registry: makeRegistry({
        name: 'ACME-VPS-STATIC',
        keywordTags: { hosting: ['VPS'], access: [], static: ['STATIC'] },
        nameHostingKeywords: ['VPS'],
      }),
    });
    expect(vpsStaticName.status).toBe('fail');
    expect(vpsStaticName.reasonCode).toBe('registry_hosting_keywords');
  });
});
