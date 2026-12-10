/**
 * 纯净度首页测试共用的样本：你本次的真实分流结果（美国搬瓦工公共 VPS 段 + 国内直连 + 国内 IPv6）
 */
import type { EgressReport, FullScanState, IpReport, ProbeResult, WebRtcReport } from '@/types/ipqc';

/** 构造你本次真实样本：美国搬瓦工公共 VPS 段、登记加拿大 */
export function makeReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '203.0.113.16',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-10T00:00:00Z',
    cacheStatus: 'miss',
    dataFreshness: { offlineBuiltAt: null, onlineFetchedAt: null, onlineSource: null, degraded: false },
    score: {
      value: 72,
      grade: 'moderate',
      label: '中性',
      verdict: '中性',
      insufficientEvidence: false,
      evidenceCount: 8,
      baseScore: 100,
      appliedCap: null,
      breakdown: [
        { id: 'datacenter_type', label: '数据中心 / 云机房段（IT7）', reason: '', delta: -15, source: 'rdap', severity: 'medium', category: 'type' },
        { id: 'high_turnover_vps', label: '高频公共 VPS 段', reason: '', delta: -8, cap: 78, source: 'ipqc', severity: 'medium', category: 'type' },
        { id: 'broadcast', label: '广播 IP', reason: '', delta: -5, source: 'rir', severity: 'low', category: 'origin' },
        { id: 'info_only', label: '信息项', reason: '', delta: 0, source: 'x', severity: 'info', category: 'network' },
      ],
    },
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    ipTypeSource: 'detect-radar',
    asn: { asn: 25820, org: 'IT7 Networks Inc', source: 'iptoasn' },
    geo: {
      primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
      sources: [],
      sourceCount: 3,
      discrepancyLevel: 'none',
      hasDiscrepancy: false,
    },
    nativeCheck: { status: 'broadcast', label: '广播 IP', registeredCountry: 'CA', locatedCountry: 'US', note: '', source: 'nro' },
    neighbor: { cidr24: '203.0.113.0/24', flaggedCount: 0, highConfidenceCount: 0, ratio: 0, level: 'clean', summary: '', source: 'ipsum' },
    flags: {
      isTor: false, isVpn: false, isProxy: false, isDatacenter: true, isMobile: false, isAbuser: false, isBot: false,
      isRelay: false, isBogon: false, ipsumHits: 0, inBitwire: false, blacklistHitCount: 0,
      cloudProvider: 'IT7 Networks (BandwagonHost)',
    },
    dnsblStats: { applicable: 11, succeeded: 11, listed: 0, failed: 0 },
    externalConsensus: { checkedSources: 1, succeededSources: 1, proxyVotes: 0, vpnVotes: 0, hostingVotes: 1, abuserVotes: 0, sources: [] },
    signals: [],
    latencyMs: 30,
    ...overrides,
  };
}

/** 包一层探测结果 */
export function probe<T>(data: T, status: ProbeResult['status'] = 'ok'): ProbeResult<T> {
  return { id: 'x', name: 'x', status, conclusion: '', evidence: '', source: 'x', latencyMs: 1, data, updatedAt: '' };
}

export const V6 = '2408:8000:abc:d4f1:1111:2222:3333:4444';

/** 开梯子分流的完整自检状态 */
export function makeSplitState(report: IpReport): FullScanState {
  const webrtc: WebRtcReport = {
    status: 'notice', leakedIps: ['198.51.100.240'], globalStunIps: ['203.0.113.16'], chinaStunIps: ['198.51.100.240'],
    hasDomesticLeak: true, hasMdnsOnly: false, candidates: [], conclusion: '', evidence: '', latencyMs: 1,
  };
  const egress: EgressReport = {
    ipv4: '203.0.113.16', ipv6: null, hasIpv6: false, chinaIp: '198.51.100.240', splitRoutingDetected: true, uniqueIps: [], summary: '',
    endpoints: [
      { id: 'ipify_dual', label: 'ipify', category: 'global', ip: '203.0.113.16', reachable: true, echoesIp: true, status: 'ok', latencyMs: 1, source: 'ipify' },
      { id: 'china_cf', label: 'cf-cn', category: 'china', ip: V6, country: 'CN', reachable: true, echoesIp: true, status: 'ok', latencyMs: 1, source: 'cf-cn' },
    ],
  };
  return {
    mode: 'self', targetIp: null, phase: 'complete', progress: 100, whoami: null, ipReport: report,
    egress: probe(egress), webrtc: probe(webrtc, 'notice'),
    dns: probe({ status: 'ok', beta: false, resolvers: [{ ip: '172.253.1.21', country: 'US', isp: 'Google LLC', source: 'x' }], hasLeak: false, conclusion: '', evidence: '', source: 'x', latencyMs: 1 }),
    environment: null,
    platforms: { claude: null, chatgpt: null, gemini: null },
    suggestions: [], headline: '', historyDiff: null, feedbackToken: null, startedAt: null, completedAt: null,
  };
}
