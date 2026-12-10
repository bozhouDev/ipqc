import { describe, expect, it } from 'vitest';
import { buildFacts, buildMrz, buildPurityView, buildVerdict, compactIpv6, shortOrg } from '../view-model';
import type { EgressReport, FullScanState, IpReport, ProbeResult, WebRtcReport } from '@/types/ipqc';

/** 构造你本次真实样本：美国搬瓦工公共 VPS 段、登记加拿大 */
function makeReport(overrides: Partial<IpReport> = {}): IpReport {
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
function probe<T>(data: T, status: ProbeResult['status'] = 'ok'): ProbeResult<T> {
  return { id: 'x', name: 'x', status, conclusion: '', evidence: '', source: 'x', latencyMs: 1, data, updatedAt: '' };
}

const V6 = '2408:8000:abc:d4f1:1111:2222:3333:4444';

/** 开梯子分流的完整自检状态 */
function makeSplitState(report: IpReport): FullScanState {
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

describe('purity view model', () => {
  it('builds an IP-only verdict for the real split sample', () => {
    expect(buildVerdict(makeReport())).toBe('美国机房 IP（IT7 Networks 公共 VPS 段），黑名单干净，登记在加拿大、定位在美国。');
  });

  it('keeps six facts in a fixed order with coverage counts, and never paints a single-source "not found" green', () => {
    const facts = buildFacts(makeReport());
    expect(facts.map((f) => f.key)).toEqual(['network', 'native', 'blacklist', 'geo', 'anonymizer', 'neighbor']);
    expect(facts[0]).toMatchObject({ value: '机房 · 公共 VPS 段', tone: 'warn' });
    expect(facts[1]).toMatchObject({ value: '广播 · CA → US', tone: 'warn' });
    expect(facts[2]).toMatchObject({ value: '11 家 · 0 命中', tone: 'ok' });
    expect(facts[3]).toMatchObject({ value: '3 库一致', tone: 'ok' });
    expect(facts[4]).toMatchObject({ value: '1 源 · 未发现', tone: 'neutral' });
    expect(facts[5]).toMatchObject({ value: '0 / 256 被标记', tone: 'ok' });
  });

  it('marks Tor / blacklist / polluted neighbors as bad and says so in the verdict', () => {
    const report = makeReport({
      flags: { ...makeReport().flags, isTor: true, blacklistHitCount: 3 },
      neighbor: { ...makeReport().neighbor, flaggedCount: 41, level: 'heavy' },
      nativeCheck: { status: 'native', label: '疑似原生', registeredCountry: 'DE', locatedCountry: 'DE', note: '', source: 'nro' },
      geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'DE', countryName: '德国' } },
      score: { ...makeReport().score, value: 18 },
    });
    const facts = buildFacts(report);
    expect(facts.find((f) => f.key === 'blacklist')?.tone).toBe('bad');
    expect(facts.find((f) => f.key === 'anonymizer')?.value).toContain('Tor 出口');
    expect(facts.find((f) => f.key === 'neighbor')?.tone).toBe('bad');
    const verdict = buildVerdict(report) ?? '';
    expect(verdict).toContain('命中公开 Tor 出口名单和 3 类黑名单');
    expect(verdict).toContain('同网段污染较重');
    expect(verdict).toContain('风险极高');
  });

  it('shows the three exits and calm environment cells for expected split routing', () => {
    const report = makeReport();
    const view = buildPurityView(makeSplitState(report), report, new Date(2026, 11, 10));
    expect(view.exits.map((e) => [e.label, e.ip, e.note])).toEqual([
      ['国外网站', '203.0.113.16', '本页评分'],
      ['国内网站', '198.51.100.240', '国内直连'],
      ['IPv6', V6, '仅国内站'],
    ]);
    const tones = Object.fromEntries(view.env.map((c) => [c.key, c.tone]));
    expect(tones).toMatchObject({ webrtc: 'ok', dns: 'ok', ipv6: 'ok', locale: 'neutral' });
    expect(view.envSummary?.tone).not.toBe('bad');
    expect(view.mrz).toBe('IPQC<<203.0.113.16<<US<<AS25820<<DC<BCAST<CA<<BL0/11<<072<<<<<<20261210');
  });

  it('puts the bill rows in order and skips info-only items', () => {
    const view = buildPurityView(makeSplitState(makeReport()), makeReport());
    expect(view.bill?.rows.map((r) => r.value)).toEqual(['100', '−15', '−8 · 封顶 78', '−5']);
    expect(view.bill?.total).toBe(72);
  });

  it('shows no exits or environment when looking up another IP', () => {
    const report = makeReport();
    const state = { ...makeSplitState(report), mode: 'lookup' as const };
    const view = buildPurityView(state, report);
    expect(view.exits).toEqual([]);
    expect(view.env).toEqual([]);
    expect(view.envSummary).toBeNull();
  });

  it('keeps pending cells while probes are still running (never reports "no leak" early)', () => {
    const report = makeReport();
    const state = { ...makeSplitState(report), phase: 'probing' as const, webrtc: { ...probe<WebRtcReport | undefined>(undefined), status: 'running' as const } as ProbeResult<WebRtcReport>, dns: null, environment: null };
    const view = buildPurityView(state, report);
    expect(view.env.find((c) => c.key === 'webrtc')?.tone).toBe('pending');
    expect(view.envSummary?.tone).toBe('pending');
  });

  it('formats helpers', () => {
    expect(shortOrg('IT7 Networks Inc')).toBe('IT7 Networks');
    expect(shortOrg('Google LLC')).toBe('Google');
    expect(compactIpv6(V6)).toBe('2408:8000:abc:d4f1:1111:2222:3333:4444:…:75d0');
    expect(buildMrz(makeReport({ score: { ...makeReport().score, value: null } }), '1.1.1.1', new Date())).toBeNull();
  });
});
