import { describe, expect, it } from 'vitest';
import { assessSplitRouting } from '../split-routing';
import type { EgressEndpointResult, EgressReport, WebRtcReport } from '@/types/ipqc';

/** 构造一个出口探测端点 */
function ep(id: string, ip: string | null, extra: Partial<EgressEndpointResult> = {}): EgressEndpointResult {
  return {
    id,
    label: id,
    category: 'global',
    ip,
    reachable: Boolean(ip),
    echoesIp: true,
    status: 'ok',
    latencyMs: 100,
    source: id,
    ...extra,
  };
}

/** 构造多站出口报告：默认就是开梯子分流的真实样本 */
function makeEgress(endpoints: EgressEndpointResult[], chinaIp: string | null = '198.51.100.240'): EgressReport {
  return {
    ipv4: '203.0.113.16',
    ipv6: null,
    hasIpv6: false,
    chinaIp,
    endpoints,
    splitRoutingDetected: true,
    uniqueIps: [],
    summary: '',
  };
}

/** 构造 WebRTC 报告 */
function makeWebrtc(globalStunIps: string[], chinaStunIps: string[], status: WebRtcReport['status'] = 'notice'): WebRtcReport {
  return {
    status,
    leakedIps: chinaStunIps.filter((ip) => !globalStunIps.includes(ip)),
    globalStunIps,
    chinaStunIps,
    hasDomesticLeak: chinaStunIps.some((ip) => !globalStunIps.includes(ip)),
    hasMdnsOnly: false,
    candidates: [],
    conclusion: '',
    evidence: '',
    latencyMs: 100,
  };
}

const DOMESTIC_V6 = '2408:8000:abc:d4f1:1111:2222:3333:4444';

describe('assessSplitRouting', () => {
  it('treats domestic STUN + domestic-only IPv6 as expected split when foreign channels use the main exit', () => {
    const r = assessSplitRouting({
      mainIp: '203.0.113.16',
      mainCountry: 'US',
      webrtc: makeWebrtc(['203.0.113.16'], ['198.51.100.240']),
      egress: makeEgress([
        ep('ipify_dual', '203.0.113.16'),
        ep('china_cf', DOMESTIC_V6, { country: 'CN', category: 'china' }),
      ]),
    });
    expect(r.webrtc).toBe('expected_split');
    expect(r.ipv6).toBe('expected_split');
    expect(r.domesticIpv4).toBe('198.51.100.240');
    expect(r.domesticIpv6).toBe(DOMESTIC_V6);
  });

  it('keeps the finding when there is no foreign evidence (probe timeout)', () => {
    const r = assessSplitRouting({
      mainIp: '203.0.113.16',
      mainCountry: 'US',
      webrtc: makeWebrtc([], ['198.51.100.240']),
      egress: makeEgress([ep('china_cf', DOMESTIC_V6, { country: 'CN', category: 'china' })]),
    });
    expect(r.globalStunMatchesMain).toBeNull();
    expect(r.intlDualStackUsesMain).toBeNull();
    expect(r.webrtc).toBe('unproven');
    expect(r.ipv6).toBe('unproven');
  });

  it('flags cross-border leaks when foreign STUN or the foreign dual-stack site sees another address', () => {
    const r = assessSplitRouting({
      mainIp: '203.0.113.16',
      mainCountry: 'US',
      webrtc: makeWebrtc(['198.51.100.240'], ['198.51.100.240'], 'critical'),
      egress: makeEgress([
        ep('ipify_dual', DOMESTIC_V6),
        ep('ipv6', DOMESTIC_V6, { country: 'CN', category: 'ipv6' }),
      ]),
    });
    expect(r.webrtc).toBe('cross_border');
    expect(r.ipv6).toBe('cross_border');
  });

  it('reports nothing for a single-exit home connection', () => {
    const r = assessSplitRouting({
      mainIp: '198.51.100.240',
      mainCountry: 'CN',
      webrtc: makeWebrtc(['198.51.100.240'], ['198.51.100.240']),
      egress: { ...makeEgress([ep('ipify_dual', '198.51.100.240')], '198.51.100.240'), ipv4: '198.51.100.240' },
    });
    expect(r.webrtc).toBe('none');
    expect(r.ipv6).toBe('none');
    // 国内出口就是主出口，不重复列出
    expect(r.domesticIpv4).toBeNull();
  });
});
