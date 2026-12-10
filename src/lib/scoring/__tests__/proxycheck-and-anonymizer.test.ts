import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DetailsSection } from '@/components/inspector/DetailsSection';
import { UiProvider } from '@/components/layout/ToastProvider';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import { generateMarkdownCard, generateStructuredSummary } from '@/lib/probes/export';
import { buildPurityView } from '@/lib/purity/view-model';
import { matchCuratedIpLeasingOrg } from '@/lib/residential/curated-lists';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import { evaluateIpReport, type OnlineEnrichment } from '@/lib/scoring/engine';
import { formatCliReport } from '@/lib/server/ip-service';
import type { FullScanState, IpReport } from '@/types/ipqc';

function makeOffline(overrides: Partial<OfflineLookupResult> = {}): OfflineLookupResult {
  return {
    datasetsLoaded: true,
    builtAt: '2026-12-10T00:00:00.000Z',
    geo: {
      countryCode: 'US',
      region: 'California',
      city: 'Los Angeles',
      source: 'DB-IP Lite',
    },
    secondaryGeoCountry: 'US',
    registeredCountry: 'US',
    asn: {
      asn: 7922,
      org: 'Comcast Cable Communications, LLC',
      country: 'US',
      category: 'isp',
      networkRole: 'access_provider',
      handle: 'COMCAST-7922',
      domain: 'comcast.com',
      pollutionRate: 0,
      flaggedIps: 0,
      totalIpv4: 50_000_000,
      inAsnDrop: false,
    },
    risk: {
      isTorExit: false,
      isBotProxy: false,
      inSpamhausDrop: false,
      inBlocklistDe: false,
      inBitwire: false,
      inBitwireInbound: false,
      ipsumHits: 0,
      avastel1d: null,
    },
    ownLibrary: null,
    neighbor24: {
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
    },
    cloud: {
      matched: false,
      provider: null,
      isDatacenter: false,
      isCdnEdge: false,
      isRelay: false,
      isVpn: false,
      isWarp: false,
    },
    ...overrides,
  };
}

function makeLookupState(report: IpReport): FullScanState {
  return {
    mode: 'lookup',
    targetIp: report.ip,
    phase: 'complete',
    progress: 100,
    whoami: null,
    ipReport: report,
    egress: null,
    webrtc: null,
    dns: null,
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [],
    headline: '',
    historyDiff: null,
    feedbackToken: null,
    startedAt: '2026-12-10T01:00:00.000Z',
    completedAt: '2026-12-10T01:00:01.000Z',
  };
}

describe('Plan B: proxycheck full pipeline, avastel 1d, D3 classification & unified anonymousNetwork', () => {
  it('scores external proxycheck VPN with vendor name (-26, cap 58) and distinguishes three VPN label kinds', () => {
    const externalVpn = evaluateIpReport({
      parsed: parseIp('73.158.20.101')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        isVpn: true,
        vpnService: 'TunnelBear',
        vpnServiceSource: 'proxycheck',
        vpnRole: 'external_labeled',
        externalConsensus: {
          checkedSources: 2,
          succeededSources: 2,
          proxyVotes: 0,
          vpnVotes: 1,
          torVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          skippedSources: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'hit',
              flags: ['vpn'],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              vpnService: 'TunnelBear',
              vpnRole: 'external_labeled',
            },
            {
              id: 'ipquery',
              label: 'ipquery.io',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      },
    });

    expect(externalVpn.flags.isVpn).toBe(true);
    expect(externalVpn.flags.vpnProvider).toBe('TunnelBear');
    expect(externalVpn.flags.vpnLabelKind).toBe('external_labeled');
    expect(externalVpn.flags.vpnProviderSource).toBe('proxycheck');
    const extVpnItem = externalVpn.score.breakdown.find((b) => b.id === 'vpn_confirmed');
    expect(extVpnItem?.delta).toBe(-26);
    expect(extVpnItem?.cap).toBe(58);
    expect(extVpnItem?.label).toBe('外部来源标注的 VPN（proxycheck：TunnelBear）');
    expect(externalVpn.score.value).toBe(58);
    expect(externalVpn.anonymousNetwork?.overallState).toBe('hit');
    expect(externalVpn.anonymousNetwork?.headline).toContain('TunnelBear');

    // Own library VPN server entry
    const ownEntry = evaluateIpReport({
      parsed: parseIp('73.158.20.102')!,
      offline: makeOffline({
        ownLibrary: {
          vpnEntry: {
            matched: true,
            provider: 'Mullvad',
            observedAt: '2026-12-10',
          },
          openProxy: null,
          curatedIspProxyAsn: null,
        },
      }),
    });
    expect(ownEntry.flags.isVpn).toBe(true);
    expect(ownEntry.flags.vpnLabelKind).toBe('server_entry');
    const ownEntryItem = ownEntry.score.breakdown.find((b) => b.id === 'vpn_confirmed');
    expect(ownEntryItem?.delta).toBe(-26);
    expect(ownEntryItem?.cap).toBe(58);
    expect(ownEntryItem?.label).toBe('VPN 服务器入口（Mullvad）');
    expect(ownEntry.score.value).toBe(58);

    // Offline verified VPN exit
    const verifiedExit = evaluateIpReport({
      parsed: parseIp('73.158.20.103')!,
      offline: makeOffline({
        cloud: {
          ...makeOffline().cloud,
          matched: true,
          isVpn: true,
          provider: 'ProtonVPN',
        },
      }),
    });
    expect(verifiedExit.flags.isVpn).toBe(true);
    expect(verifiedExit.flags.vpnLabelKind).toBe('verified_exit');
    const verifiedExitItem = verifiedExit.score.breakdown.find((b) => b.id === 'vpn_confirmed');
    expect(verifiedExitItem?.delta).toBe(-26);
    expect(verifiedExitItem?.cap).toBe(58);
    expect(verifiedExitItem?.label).toBe('已验证的 VPN 出口（ProtonVPN）');
    expect(verifiedExitItem?.label).not.toBe('确认商业 VPN 出口');
  });

  it('keeps proxycheck vendorless VPN/66 generic flag and WireGuard/unknown types at 0 penalty without polluting flags', () => {
    const genericVpn = evaluateIpReport({
      parsed: parseIp('73.158.20.11')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        // 防御测试：即便上游/缓存意外传入无厂商名 proxycheck VPN 标记，也必须彻底拒收
        isVpn: true,
        vpnService: null,
        vpnServiceSource: 'proxycheck',
        externalConsensus: {
          checkedSources: 2,
          succeededSources: 2,
          proxyVotes: 0,
          vpnVotes: 1,
          torVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              detail: 'proxycheck：VPN/机房类泛标',
            },
            {
              id: 'ipquery',
              label: 'ipquery.io',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      },
    });

    expect(genericVpn.flags.isVpn).toBe(false);
    expect(genericVpn.flags.isProxy).toBe(false);
    expect(genericVpn.flags.isDatacenter).toBe(false);
    expect(genericVpn.flags.isAbuser).toBe(false);
    expect(genericVpn.ipType).toBe('residential');
    expect(genericVpn.score.value).toBe(100);
    expect(genericVpn.score.appliedCap).toBeNull();
    expect(genericVpn.anonymousNetwork?.overallState).toBe('clean');
    expect(
      genericVpn.anonymousNetwork?.rows.find((r) => r.sourceId === 'proxycheck')?.detail,
    ).toContain('VPN/机房类泛标');

    const aiCheck = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: genericVpn,
    });
    expect(aiCheck.factors.some((f) => f.id === 'vpn_or_proxy')).toBe(false);

    // WireGuard / unknown rawType: 0 penalty, rawType/detail preserved
    const wireguardReport = evaluateIpReport({
      parsed: parseIp('73.158.20.12')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        externalConsensus: {
          checkedSources: 1,
          succeededSources: 1,
          proxyVotes: 0,
          vpnVotes: 0,
          torVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              rawType: 'WireGuard',
              detail: 'proxycheck：原始类型 WireGuard（不参与判型与计分）',
            },
          ],
        },
      },
    });
    expect(wireguardReport.score.value).toBe(100);
    expect(wireguardReport.flags.isVpn).toBe(false);
    expect(wireguardReport.flags.isProxy).toBe(false);
    expect(
      wireguardReport.anonymousNetwork?.rows.find((r) => r.sourceId === 'proxycheck')?.detail,
    ).toContain('WireGuard');
  });

  it('keeps proxycheck SOCKS5 / HTTP / Compromised Server proxy hint at 0 penalty, never sets isProxy, and adds residential disclaimer', () => {
    const socksHint = evaluateIpReport({
      parsed: parseIp('73.158.20.15')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        proxyHint: {
          source: 'proxycheck',
          type: 'SOCKS5',
          observedAt: '2026-12-10T02:00:00.000Z',
        },
        externalConsensus: {
          checkedSources: 2,
          succeededSources: 2,
          proxyVotes: 0,
          vpnVotes: 0,
          torVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'hit',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              proxyHintType: 'SOCKS5',
              detail: 'proxycheck 标为代理（SOCKS5）',
            },
            {
              id: 'ipquery',
              label: 'ipquery.io',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      },
    });

    expect(socksHint.flags.isProxy).toBe(false);
    expect(socksHint.flags.isBotProxy).toBe(false);
    expect(socksHint.flags.proxyHint).toEqual({
      source: 'proxycheck',
      type: 'SOCKS5',
      observedAt: '2026-12-10T02:00:00.000Z',
    });
    expect(socksHint.score.value).toBe(100);
    expect(socksHint.score.appliedCap).toBeNull();
    expect(socksHint.score.breakdown.find((b) => b.id === 'proxy_confirmed')).toBeUndefined();
    expect(socksHint.anonymousNetwork?.overallState).toBe('hint_only');
    const row = socksHint.anonymousNetwork?.rows.find((r) => r.sourceId === 'proxycheck');
    expect(row?.scored).toBe(false);
    expect(row?.isDynamicHint).toBe(true);
    expect(row?.detail).toContain('最后观测');
    expect(row?.detail).toContain('住宅代理的出口可能同时有正常家庭用户');

    const aiRes = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: socksHint,
    });
    expect(aiRes.factors.some((f) => f.id === 'vpn_or_proxy')).toBe(false);
  });

  it('connects external proxycheck TOR vote to Tor rule (-70, cap 30) while preserving Anycast protection', () => {
    const torReport = evaluateIpReport({
      parsed: parseIp('73.158.20.108')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        isTor: true,
        externalConsensus: {
          checkedSources: 1,
          succeededSources: 1,
          proxyVotes: 0,
          vpnVotes: 0,
          torVotes: 1,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'hit',
              flags: ['tor'],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      },
    });
    expect(torReport.flags.isTor).toBe(true);
    const torItem = torReport.score.breakdown.find((b) => b.id === 'tor_exit');
    expect(torItem?.delta).toBe(-70);
    expect(torItem?.cap).toBe(30);
    expect(torReport.score.value).toBe(30);
    expect(torReport.anonymousNetwork?.overallState).toBe('hit');

    // Anycast protection: 1.1.1.1 (Cloudflare DNS) must NOT be penalized as Tor
    const anycastReport = evaluateIpReport({
      parsed: parseIp('1.1.1.1')!,
      offline: makeOffline({
        asn: {
          asn: 13335,
          org: 'Cloudflare, Inc.',
          country: 'US',
          category: 'hosting',
          networkRole: 'cdn',
          handle: 'CLOUDFLARENET',
          domain: 'cloudflare.com',
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 2_000_000,
          inAsnDrop: false,
        },
        cloud: {
          ...makeOffline().cloud,
          matched: true,
          isDatacenter: true,
          isCdnEdge: true,
          provider: 'Cloudflare',
        },
      }),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        isTor: true,
        externalConsensus: {
          checkedSources: 1,
          succeededSources: 1,
          proxyVotes: 0,
          vpnVotes: 0,
          torVotes: 1,
          hostingVotes: 0,
          abuserVotes: 0,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'hit',
              flags: ['tor'],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      },
    });
    expect(anycastReport.flags.isTor).toBe(false);
    expect(anycastReport.score.breakdown.find((b) => b.id === 'tor_exit')).toBeUndefined();
  });

  it('records avastel 1d as an independent non-scoring hint (0 deduction, 0 cap, never sets isBotProxy/isProxy)', () => {
    const avastelReport = evaluateIpReport({
      parsed: parseIp('73.158.20.25')!,
      offline: makeOffline({
        risk: {
          ...makeOffline().risk,
          avastel1d: {
            matched: true,
            source: 'avastel_1d',
            lastObserved: '2026-12-09',
          },
        },
      }),
    });

    expect(avastelReport.flags.avastel1d).toEqual({
      matched: true,
      source: 'avastel_1d',
      lastObserved: '2026-12-09',
    });
    expect(avastelReport.flags.isBotProxy).toBe(false);
    expect(avastelReport.flags.isProxy).toBe(false);
    expect(avastelReport.score.value).toBe(100);
    expect(avastelReport.score.appliedCap).toBeNull();
    expect(avastelReport.anonymousNetwork?.overallState).toBe('hint_only');
    const row = avastelReport.anonymousNetwork?.rows.find((r) => r.sourceId === 'avastel_1d');
    expect(row?.scored).toBe(false);
    expect(row?.summary).toContain('2026-12-09');
    expect(row?.detail).toContain('住宅代理的出口可能同时有正常家庭用户');

    const aiRes = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: avastelReport,
    });
    expect(aiRes.factors.some((f) => f.id === 'vpn_or_proxy' || f.id === 'blacklist')).toBe(false);
  });

  it('D3 ①: downgrades residential IP in Spamhaus ASN-DROP to isp_unverified (asn_drop_unverified), never datacenter/proxy', () => {
    const asnDropReport = evaluateIpReport({
      parsed: parseIp('209.101.59.193')!,
      offline: makeOffline({
        asn: {
          ...makeOffline().asn,
          inAsnDrop: true,
        },
      }),
    });

    expect(asnDropReport.ipType).toBe('isp_unverified');
    expect(asnDropReport.ipTypeReasonCode).toBe('asn_drop_unverified');
    expect(asnDropReport.ipTypeLabel).toBe('运营商网络 · 未确认家宽');
    expect(asnDropReport.ipTypeEvidence).toContain('所属 ASN 在 Spamhaus 高风险名单上');
    expect(asnDropReport.flags.isDatacenter).toBe(false);
    expect(asnDropReport.flags.isProxy).toBe(false);
    // Keeps ASN-DROP cap 40 without stacking extra isp_unverified -4 (delta is 0 info item)
    expect(asnDropReport.score.breakdown.find((b) => b.id === 'spamhaus_asndrop')).toBeDefined();
    expect(asnDropReport.score.breakdown.find((b) => b.id === 'isp_unverified')?.delta).toBe(0);
    expect(asnDropReport.score.value).toBe(40);
  });

  it('D3 ②: matches Internet Utilities NA LLC in curated leasing orgs and shows 运营商网络 · 疑似转租 with 0 extra penalty', () => {
    const curatedHit = matchCuratedIpLeasingOrg('Internet Utilities NA LLC');
    expect(curatedHit?.entry).toBe('Internet Utilities NA LLC');
    expect(curatedHit?.source).toContain('2026-12-10');

    const leasingReport = evaluateIpReport({
      parsed: parseIp('16.221.123.250')!,
      offline: makeOffline({
        asn: {
          asn: 6079,
          org: 'RCN Corporation',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: 'RCN',
          domain: 'rcn.com',
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 1_500_000,
          inAsnDrop: false,
        },
      }),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        registry: {
          registry: 'arin',
          status: 'ok',
          handle: 'NET-16-221-120-0-1',
          name: 'IU-NA-BLOCK',
          rawType: 'REASSIGNED',
          rdapStatus: ['active'],
          range: { start: '16.221.120.0', end: '16.221.127.255' },
          directRegistrant: {
            name: 'Internet Utilities NA LLC',
            handle: 'IUNL-1',
            source: 'ARIN RDAP',
          },
          curatedMatch: {
            list: 'ip_leasing',
            entry: 'Internet Utilities NA LLC',
            source: 'ARIN RDAP (16.221.x block verified 2026-12-10)',
          },
          keywordTags: { hosting: [], access: [], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: [],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://search.arin.net/rdap/?query=16.221.123.250',
        },
      },
    });

    expect(leasingReport.flags.inCuratedLeasingEntity).toBe(true);
    expect(leasingReport.flags.curatedLeasingEntityName).toBe('Internet Utilities NA LLC');
    expect(leasingReport.ipType).toBe('isp_unverified');
    expect(leasingReport.ipTypeReasonCode).toBe('curated_leasing_entity');
    expect(leasingReport.ipTypeLabel).toBe('运营商网络 · 疑似转租');
    // 与不命中租赁名单的同基线 RCN（isp_unverified = 96）相比，首月不额外扣分
    const rcnBaseline = evaluateIpReport({
      parsed: parseIp('16.221.123.250')!,
      offline: makeOffline({
        asn: {
          asn: 6079,
          org: 'RCN Corporation',
          country: 'US',
          category: 'isp',
          networkRole: 'access_provider',
          handle: 'RCN',
          domain: 'rcn.com',
          pollutionRate: 0,
          flaggedIps: 0,
          totalIpv4: 1_500_000,
          inAsnDrop: false,
        },
      }),
    });
    expect(leasingReport.score.value).toBe(rcnBaseline.score.value);
    expect(leasingReport.score.value).toBe(96);

    // 若原判为家宽（100 分基线），命中已核验租赁主体也同样首月 0 额外扣分（保持 100 分）
    const resBaselineLeasing = evaluateIpReport({
      parsed: parseIp('73.158.20.200')!,
      offline: makeOffline(),
      ptr: {
        status: 'found',
        hostname: 'c-73-158-20-200.hsd1.ca.comcast.net',
        forwardConfirmed: true,
        ownershipVerified: true,
      },
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        registry: {
          registry: 'arin',
          status: 'ok',
          handle: 'NET-73-158-20-0-1',
          name: 'IU-NA-SUB',
          rawType: 'REASSIGNED',
          rdapStatus: ['active'],
          range: { start: '73.158.20.0', end: '73.158.20.255' },
          directRegistrant: {
            name: 'Internet Utilities NA LLC',
            handle: 'IUNL-1',
            source: 'ARIN RDAP',
          },
          curatedMatch: {
            list: 'ip_leasing',
            entry: 'Internet Utilities NA LLC',
            source: 'ARIN RDAP (16.221.x block verified 2026-12-10)',
          },
          keywordTags: { hosting: [], access: [], static: [], sanitizerVersion: 2 },
          nameHostingKeywords: [],
          sanitizerVersion: 2,
          rwhoisHint: false,
          officialUrl: 'https://search.arin.net/rdap/?query=73.158.20.200',
        },
      },
    });
    expect(resBaselineLeasing.ipTypeReasonCode).toBe('curated_leasing_entity');
    expect(resBaselineLeasing.ipTypeLabel).toBe('运营商网络 · 疑似转租');
    expect(resBaselineLeasing.score.value).toBe(100);
    expect(resBaselineLeasing.score.breakdown.find((b) => b.id === 'isp_unverified')?.delta).toBe(0);
  });

  it('enforces 4-state anonymousNetwork semantics across homepage view-model, DetailsSection, Markdown export, and CLI text', () => {
    const partialOnline: OnlineEnrichment = {
      source: 'Engine API',
      fetchedAt: '2026-12-10T02:00:00.000Z',
      externalConsensus: {
        checkedSources: 2,
        succeededSources: 1,
        proxyVotes: 0,
        vpnVotes: 0,
        torVotes: 0,
        hostingVotes: 0,
        abuserVotes: 0,
        skippedSources: 0,
        sources: [
          {
            id: 'proxycheck',
            label: 'proxycheck',
            status: 'unavailable',
            flags: [],
            scope: 'ip',
            observedAt: '2026-12-10T02:00:00.000Z',
            unavailableReason: 'quota_exhausted',
          },
          {
            id: 'ipquery',
            label: 'ipquery.io',
            status: 'clean',
            flags: [],
            scope: 'ip',
            observedAt: '2026-12-10T02:00:00.000Z',
            cached: true,
            cachedAt: '2026-12-10T01:30:00.000Z',
          },
        ],
      },
    };

    const quotaReport = evaluateIpReport({
      parsed: parseIp('73.158.20.40')!,
      offline: makeOffline(),
      online: partialOnline,
    });

    expect(quotaReport.anonymousNetwork?.overallState).toBe('partial_unavailable');
    expect(quotaReport.anonymousNetwork?.headline).toBe('部分来源本次未查询');
    expect(quotaReport.anonymousNetwork?.allApplicableCheckedClean).toBe(false);
    // 绝不出现“本站观测”行
    expect(
      quotaReport.anonymousNetwork?.rows.some((r) => (r.groupLabel as string) === '本站观测'),
    ).toBe(false);
    const pcQuotaRow = quotaReport.anonymousNetwork?.rows.find((r) => r.sourceId === 'proxycheck');
    expect(pcQuotaRow?.summary).toContain('今日额度已用完');
    const ipqCachedRow = quotaReport.anonymousNetwork?.rows.find((r) => r.sourceId === 'ipquery');
    expect(ipqCachedRow?.state).toBe('cached');
    expect(ipqCachedRow?.summary).toContain('用了缓存');

    // 超时不可用绝不能写成“今日额度已用完”
    const timeoutReport = evaluateIpReport({
      parsed: parseIp('73.158.20.41')!,
      offline: makeOffline(),
      online: {
        ...partialOnline,
        externalConsensus: {
          ...partialOnline.externalConsensus!,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'unavailable',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              unavailableReason: 'timeout',
            },
          ],
          checkedSources: 1,
          succeededSources: 0,
        },
      },
    });
    const pcTimeoutRow = timeoutReport.anonymousNetwork?.rows.find(
      (r) => r.sourceId === 'proxycheck',
    );
    expect(pcTimeoutRow?.summary).not.toContain('今日额度已用完');
    expect(timeoutReport.anonymousNetwork?.headline).toBe('部分来源本次未查询');

    // 全展示面口径一致：view-model、DetailsSection、Markdown、结构化摘要、CLI
    const lookupState = makeLookupState(quotaReport);
    const view = buildPurityView(lookupState, quotaReport);
    const anonFact = view.facts.find((f) => f.key === 'anonymizer');
    expect(anonFact?.value).toBe('部分来源本次未查询');
    expect(anonFact?.tone).toBe('neutral');

    const md = generateMarkdownCard(lookupState);
    expect(md).toContain('部分来源本次未查询');
    expect(md).not.toContain('未发现 Tor / VPN / 代理');

    const summary = generateStructuredSummary(lookupState);
    expect(summary.anonymousNetworkSummary).toContain('部分来源本次未查询');

    const cliText = formatCliReport(quotaReport, { siteOrigin: 'https://ipqc.cc' });
    expect(cliText).toContain('部分来源本次未查询');
    expect(cliText).toContain('今日额度已用完');

    const detailsHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(DetailsSection, {
          scanState: lookupState,
          maskIp: true,
          initialMounted: true,
        }),
      ),
    );
    expect(detailsHtml).toContain('匿名网络核验（按来源分行）');
    expect(detailsHtml).toContain('部分来源本次未查询');
    expect(detailsHtml).toContain('今日额度已用完');
    expect(detailsHtml).toContain('已缓存未命中');
    expect(detailsHtml).not.toContain('本站观测');

    // 所有适用来源均查完未命中（含按策略跳过）才可输出“未发现 Tor / VPN / 代理”
    const allCleanReport = evaluateIpReport({
      parsed: parseIp('73.158.20.42')!,
      offline: makeOffline(),
      online: {
        source: 'Engine API',
        fetchedAt: '2026-12-10T02:00:00.000Z',
        externalConsensus: {
          checkedSources: 2,
          succeededSources: 2,
          proxyVotes: 0,
          vpnVotes: 0,
          torVotes: 0,
          hostingVotes: 0,
          abuserVotes: 0,
          skippedSources: 1,
          sources: [
            {
              id: 'proxycheck',
              label: 'proxycheck',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
            {
              id: 'ipquery',
              label: 'ipquery.io',
              status: 'clean',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
            },
            {
              id: 'shadow_src',
              label: 'shadow',
              status: 'skipped',
              flags: [],
              scope: 'ip',
              observedAt: '2026-12-10T02:00:00.000Z',
              skipReason: 'shadow_mode',
            },
          ],
        },
      },
    });
    expect(allCleanReport.anonymousNetwork?.overallState).toBe('clean');
    expect(allCleanReport.anonymousNetwork?.headline).toBe('未发现 Tor / VPN / 代理');
    expect(allCleanReport.anonymousNetwork?.allApplicableCheckedClean).toBe(true);
    const cleanView = buildPurityView(makeLookupState(allCleanReport), allCleanReport);
    expect(cleanView.facts.find((f) => f.key === 'anonymizer')).toMatchObject({
      value: '2 源 · 未发现 Tor / VPN / 代理',
      tone: 'ok',
    });
  });
});
