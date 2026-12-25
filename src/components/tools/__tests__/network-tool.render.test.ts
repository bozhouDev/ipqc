import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EvidenceFold, Finding } from '@/components/tools/Controls';
import {
  analyzeOutboundGroups,
  buildOutboundActionGuide,
  NetworkTool,
} from '@/components/tools/NetworkTool';
import { ActionGuideCard } from '@/components/ui/ActionGuideCard';
import { getObservedIpv6Detail, runEgressProbe } from '@/lib/probes/egress';
import type { NetworkResult } from '@/lib/tools/network';
import type { DnsLeakReport, EgressReport, WebRtcReport } from '@/types/ipqc';

const FORBIDDEN_ZH_RE =
  /能用|保证不封|保活|必过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|ANTHROPIC_BASE_URL|转为通过|变为通过|显示通过|v1\.\d|请核对/i;
const CJK_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

function makeDnsReport(overrides: Partial<DnsLeakReport> = {}): DnsLeakReport {
  return {
    status: 'ok',
    beta: false,
    resolvers: [
      {
        ip: '172.68.12.34',
        country: 'US',
        isp: 'Cloudflare DNS',
        source: 'IPQC DNS + browserleaks.net (v4)',
      },
    ],
    hasLeak: false,
    cnLeakScope: null,
    conclusion: 'DNS 解析位于美国（Cloudflare DNS（美国）），与出口一致',
    evidence: '测试证据',
    suggestion: null,
    source: 'IPQC DNS / browserleaks.net (v4)',
    latencyMs: 120,
    ...overrides,
  };
}

function makeWebRtcReport(overrides: Partial<WebRtcReport> = {}): WebRtcReport {
  return {
    status: 'ok',
    leakedIps: [],
    globalStunIps: ['203.0.113.42'],
    chinaStunIps: [],
    hasDomesticLeak: false,
    hasMdnsOnly: false,
    noticeReason: null,
    unknownReason: null,
    protocolFamilyMismatch: false,
    candidates: [
      {
        stunServer: 'stun:stun.l.google.com:19302',
        region: 'global',
        ips: ['203.0.113.42'],
        status: 'ok',
        latencyMs: 95,
      },
      {
        stunServer: 'stun:stun.chat.bilibili.com:3478',
        region: 'china',
        ips: [],
        status: 'timeout',
        latencyMs: 3800,
      },
    ],
    conclusion: '未观察到与主出口不一致的 WebRTC 公网地址',
    evidence: '测试证据',
    suggestion: null,
    latencyMs: 210,
    ...overrides,
  };
}

function makeEgressReport(overrides: Partial<EgressReport> = {}): EgressReport {
  return {
    ipv4: '203.0.113.42',
    ipv6: null,
    hasIpv6: false,
    chinaIp: null,
    endpoints: [
      {
        id: 'ipv4',
        label: '国际 IPv4 出口',
        category: 'ipv4',
        ip: '203.0.113.42',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 88,
        source: 'ipv4.icanhazip.com',
      },
      {
        id: 'ipv6',
        label: '国际 IPv6 出口',
        category: 'ipv6',
        ip: null,
        reachable: false,
        echoesIp: true,
        status: 'unknown',
        latencyMs: 400,
        source: 'ipv6.icanhazip.com / api6.ipify.org',
      },
      {
        id: 'china_cf',
        label: '国内双栈',
        category: 'china',
        ip: null,
        reachable: false,
        echoesIp: true,
        status: 'unknown',
        latencyMs: 220,
        source: 'www.cloudflare-cn.com',
      },
    ],
    splitRoutingDetected: false,
    uniqueIps: ['203.0.113.42'],
    summary: '出口一致',
    ...overrides,
  };
}

describe('Controls upgraded primitives (Finding & EvidenceFold)', () => {
  it('supports bad tone, status badge, and L2 action slot while remaining backward compatible', () => {
    const legacyHtml = renderToStaticMarkup(
      React.createElement(Finding, {
        title: '向后兼容标题',
        tone: 'warn',
        children: '向后兼容正文',
      }),
    );
    expect(legacyHtml).toContain('role="status"');
    expect(legacyHtml).toContain('data-tone="warn"');
    expect(legacyHtml).toContain('<h2>向后兼容标题</h2>');
    expect(legacyHtml).toContain('<p>向后兼容正文</p>');

    const upgradedHtml = renderToStaticMarkup(
      React.createElement(Finding, {
        title: '需要立即处理',
        tone: 'bad',
        badge: '需处理',
        action: React.createElement('button', { type: 'button' }, '看步骤'),
        children: '这是一句通俗说明',
      }),
    );
    expect(upgradedHtml).toContain('data-tone="bad"');
    expect(upgradedHtml).toContain('需处理');
    expect(upgradedHtml).toContain('看步骤');
  });

  it('renders EvidenceFold collapsed by default with title and meta, and supports defaultOpen', () => {
    const collapsed = renderToStaticMarkup(
      React.createElement(EvidenceFold, {
        title: '探测来源与去重说明',
        meta: '权威 1 · 第三方 2',
        children: React.createElement('p', null, '详细技术说明'),
      }),
    );
    expect(collapsed).toContain('<details');
    expect(collapsed).not.toContain('<details open');
    expect(collapsed).toContain('探测来源与去重说明');
    expect(collapsed).toContain('权威 1 · 第三方 2');

    const opened = renderToStaticMarkup(
      React.createElement(EvidenceFold, {
        title: '展开测试',
        defaultOpen: true,
        children: React.createElement('p', null, '内容'),
      }),
    );
    expect(opened).toMatch(/<details[^>]*\bopen=/);
  });
});

describe('NetworkTool — /dns-leak-test (L1 -> L2 -> L3)', () => {
  it('renders all_cn as bad with ActionGuideTrigger and folds probe-source stats under resolver list', () => {
    const data: NetworkResult = {
      address: '203.0.113.42',
      country: 'US',
      dns: makeDnsReport({
        status: 'critical',
        hasLeak: true,
        cnLeakScope: 'all_cn',
        resolvers: [
          {
            ip: '202.96.134.133',
            country: 'CN',
            isp: '中国电信 DNS',
            source: 'IPQC DNS + browserleaks.net (v4)',
          },
          {
            ip: '223.5.5.5',
            country: 'CN',
            isp: '阿里公共 DNS',
            source: 'fastly-analytics',
          },
        ],
        conclusion:
          '域名解析全部经过中国大陆 DNS 服务商（中国电信 DNS（中国大陆）、阿里公共 DNS（中国大陆））',
      }),
    };

    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, { id: 'dns-leak-test', initialData: data }),
    );
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('需处理');
    expect(html).toContain('域名解析全部经过国内 DNS');
    expect(html).toContain('怎么改？看步骤');
    expect(html).toContain('中国电信 DNS');
    expect(html).toContain('阿里公共 DNS');
    // L3 折叠区在解析器列表 <dl> 之后，且默认收起
    expect(html).toContain('探测来源与去重说明');
    expect(html).toContain('权威 1 · 第三方 2');
    expect(html.indexOf('</dl>')).toBeLessThan(html.indexOf('探测来源与去重说明'));
    expect(html).not.toMatch(/<details[^>]*\bopen=[^>]*>[^]*?探测来源与去重说明/);
    // 明文 IP 必须打码
    expect(html).not.toContain('203.0.113.42');
    expect(html).not.toContain('202.96.134.133');
    expect(html).not.toContain('223.5.5.5');
    expect(html).toContain('202.96.***.133');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders mixed_split as warn with calming copy and split action guide', () => {
    const data: NetworkResult = {
      address: '203.0.113.42',
      country: 'US',
      dns: makeDnsReport({
        status: 'notice',
        hasLeak: false,
        cnLeakScope: 'mixed_split',
        resolvers: [
          { ip: '172.68.12.34', country: 'US', isp: 'Cloudflare DNS', source: 'IPQC DNS' },
          { ip: '223.5.5.5', country: 'CN', isp: '阿里公共 DNS', source: 'fastly-analytics' },
        ],
      }),
    };

    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, { id: 'dns-leak-test', initialData: data }),
    );
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('分流留意');
    expect(html).toContain('同时测到海外与国内 DNS（常见于分流）');
    expect(html).toContain('想统一走海外 DNS？看步骤');
    expect(html).not.toContain('223.5.5.5');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('distinguishes cross-region public Anycast DNS (ok) from same-country DNS in both L1 and redacted summary', () => {
    const crossRegionPublicHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'dns-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          dns: makeDnsReport({
            status: 'ok',
            hasLeak: false,
            resolvers: [
              {
                ip: '172.68.12.34',
                country: 'SG',
                isp: 'Cloudflare DNS',
                source: 'IPQC DNS + browserleaks.net (v4)',
              },
            ],
            conclusion: '未发现本地运营商 DNS 泄露（使用公共 Anycast DNS：Cloudflare DNS（新加坡））',
          }),
        },
      }),
    );
    const summaryText = crossRegionPublicHtml.split('<pre>')[1].split('</pre>')[0];
    expect(crossRegionPublicHtml).toContain('data-tone="good"');
    expect(crossRegionPublicHtml).toContain('未见泄露');
    expect(crossRegionPublicHtml).toContain('使用公共 DNS，未见本地运营商接管');
    expect(crossRegionPublicHtml).not.toContain('DNS 解析归属与网页出口一致');
    expect(summaryText).toContain('使用公共 DNS，未见本地运营商接管');
    expect(summaryText).not.toContain('DNS 解析归属与网页出口一致');
    expect(crossRegionPublicHtml).not.toContain('怎么改？看步骤');
    expect(crossRegionPublicHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const sameCountryHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'dns-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          dns: makeDnsReport({ status: 'ok', hasLeak: false }),
        },
      }),
    );
    expect(sameCountryHtml).toContain('data-tone="good"');
    expect(sameCountryHtml).toContain('DNS 解析归属与网页出口一致');
    expect(sameCountryHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders non-CN cross-region non-public leak as warn with ActionGuideTrigger', () => {
    const crossRegionHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'dns-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          dns: makeDnsReport({
            status: 'risk',
            hasLeak: true,
            cnLeakScope: null,
            resolvers: [
              {
                ip: '198.51.100.77',
                country: 'DE',
                isp: 'Hetzner Resolver',
                source: 'fastly-analytics',
              },
            ],
          }),
        },
      }),
    );
    expect(crossRegionHtml).toContain('data-tone="warn"');
    expect(crossRegionHtml).toContain('跨区留意');
    expect(crossRegionHtml).toContain('DNS 解析地区与网页出口不同');
    expect(crossRegionHtml).toContain('怎么改？看步骤');
    expect(crossRegionHtml).not.toContain('198.51.100.77');
    expect(crossRegionHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });
});

describe('NetworkTool — /webrtc-leak-test', () => {
  it('renders critical exposure with bad tone, ActionGuideTrigger, and masked IPs', () => {
    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'webrtc-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
          rtc: makeWebRtcReport({
            status: 'critical',
            leakedIps: ['198.51.100.99'],
            globalStunIps: ['198.51.100.99'],
            candidates: [
              {
                stunServer: 'stun:stun.l.google.com:19302',
                region: 'global',
                ips: ['198.51.100.99'],
                status: 'ok',
                latencyMs: 80,
              },
            ],
          }),
        },
      }),
    );
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('需处理');
    expect(html).toContain('WebRTC 暴露了额外公网 IP');
    expect(html).toContain('怎么改？看步骤');
    expect(html).toContain('STUN 节点观测明细');
    expect(html).not.toContain('198.51.100.99');
    expect(html).toContain('198.51.***.99');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('renders domestic_stun_with_global_match as muted normal split without vague copy', () => {
    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'webrtc-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
          rtc: makeWebRtcReport({
            status: 'notice',
            noticeReason: 'domestic_stun_with_global_match',
            globalStunIps: ['203.0.113.42'],
            chinaStunIps: ['114.80.12.88'],
            hasDomesticLeak: true,
          }),
        },
      }),
    );
    expect(html).toContain('data-tone="muted"');
    expect(html).toContain('分流正常');
    expect(html).toContain('国外通道一致，仅国内测试走了直连');
    expect(html).toContain('开着国内分流时这是正常现象，一般不用改');
    expect(html).not.toContain('请核对');
    expect(html).not.toContain('114.80.12.88');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('unifies no-public-candidate WebRTC states to avoid confusion with the IP mask toggle', () => {
    for (const unknownReason of [
      'mdns_only',
      'private_only',
      'all_timeout',
      'webrtc_disabled',
    ] as const) {
      const html = renderToStaticMarkup(
        React.createElement(NetworkTool, {
          id: 'webrtc-leak-test',
          initialData: {
            address: '203.0.113.42',
            country: 'US',
            egress: makeEgressReport(),
            rtc: makeWebRtcReport({
              status: 'unknown',
              unknownReason,
              globalStunIps: [],
              chinaStunIps: [],
              candidates: [],
            }),
          },
        }),
      );
      expect(html).toContain('data-tone="muted"');
      expect(html).toContain('本次未取得公网地址，无法比对');
      expect(html).not.toContain('已隐藏');
      expect(html).not.toMatch(FORBIDDEN_ZH_RE);
    }
  });

  it('renders ok and domestic_stun_no_global_response clearly', () => {
    const okHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'webrtc-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
          rtc: makeWebRtcReport({ status: 'ok' }),
        },
      }),
    );
    expect(okHtml).toContain('data-tone="good"');
    expect(okHtml).toContain('未见泄露');
    expect(okHtml).toContain('WebRTC 未见额外公网地址');
    expect(okHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const noGlobalHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'webrtc-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
          rtc: makeWebRtcReport({
            status: 'notice',
            noticeReason: 'domestic_stun_no_global_response',
            globalStunIps: [],
            chinaStunIps: ['114.80.12.88'],
            hasDomesticLeak: true,
          }),
        },
      }),
    );
    expect(noGlobalHtml).toContain('data-tone="warn"');
    expect(noGlobalHtml).toContain('缺少国外对照');
    expect(noGlobalHtml).toContain('怎么改？看步骤');
    expect(noGlobalHtml).not.toContain('请核对');
    expect(noGlobalHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });
});

describe('NetworkTool — /ipv6-test', () => {
  it('renders cross-region IPv6 conflict as bad with ActionGuideTrigger', () => {
    const egress = makeEgressReport({
      ipv6: '240e:390:1234::88',
      hasIpv6: true,
      endpoints: [
        {
          id: 'ipv4',
          label: '国际 IPv4 出口',
          category: 'ipv4',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 80,
          source: 'ipv4.icanhazip.com',
        },
        {
          id: 'ipv6',
          label: '国际 IPv6 出口',
          category: 'ipv6',
          ip: '240e:390:1234::88',
          country: 'CN',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 65,
          source: 'ipv6.icanhazip.com',
        },
      ],
    });
    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: { address: '203.0.113.42', country: 'US', egress },
      }),
    );
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('需处理');
    expect(html).toContain('IPv6 与 IPv4 出口不在同一国家');
    expect(html).toContain('怎么改？看步骤');
    expect(html).not.toContain('240e:390:1234::88');
    expect(html).toContain('240e:390::****');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('never marks domestic_only IPv6 as Action needed or pushes disable-IPv6 modal, and does not fabricate CN when country is unknown', () => {
    const domesticSplitEgress = makeEgressReport({
      endpoints: [
        {
          id: 'ipv4',
          label: '国际 IPv4 出口',
          category: 'ipv4',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 80,
          source: 'ipv4.icanhazip.com',
        },
        {
          id: 'ipv6',
          label: '国际 IPv6 出口',
          category: 'ipv6',
          ip: null,
          reachable: false,
          echoesIp: true,
          status: 'unknown',
          latencyMs: 400,
          source: 'ipv6.icanhazip.com / api6.ipify.org',
        },
        {
          id: 'china_cf',
          label: '国内双栈',
          category: 'china',
          ip: '2408:8000:abc:d4f0::1',
          country: 'CN',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 45,
          source: 'www.cloudflare-cn.com',
        },
      ],
    });
    const zhDomesticHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: domesticSplitEgress },
      }),
    );
    expect(zhDomesticHtml).toContain('data-tone="muted"');
    expect(zhDomesticHtml).not.toContain('data-tone="bad"');
    expect(zhDomesticHtml).not.toContain('需处理');
    expect(zhDomesticHtml).not.toContain('qc-guide-open-btn');
    expect(zhDomesticHtml).toContain('仅国内站测得 IPv6');
    expect(zhDomesticHtml).toContain('尚不能判断海外站点的 IPv6 出口');
    expect(zhDomesticHtml).not.toContain('2408:8000:abc:d4f0::1');
    expect(zhDomesticHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const enDomesticHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'en/ipv6-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: domesticSplitEgress },
      }),
    );
    expect(enDomesticHtml).not.toMatch(CJK_RE);
    expect(enDomesticHtml).toContain('data-tone="muted"');
    expect(enDomesticHtml).not.toContain('data-tone="bad"');
    expect(enDomesticHtml).not.toContain('Action needed');
    expect(enDomesticHtml).not.toContain('qc-guide-open-btn');
    expect(enDomesticHtml).toContain('IPv6 observed on a regional endpoint only');

    // 国家码与运营商前缀均未知时，getObservedIpv6Detail 不应默认硬塞 CN
    const unknownDomesticEgress = makeEgressReport({
      endpoints: [
        {
          id: 'ipv4',
          label: '国际 IPv4 出口',
          category: 'ipv4',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 80,
          source: 'ipv4.icanhazip.com',
        },
        {
          id: 'china_cf',
          label: '国内双栈',
          category: 'china',
          ip: '2001:db8:abcd::1',
          country: null,
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 45,
          source: 'www.cloudflare-cn.com',
        },
      ],
    });
    const unknownDetail = getObservedIpv6Detail(unknownDomesticEgress, 'US');
    expect(unknownDetail.scope).toBe('domestic_only');
    expect(unknownDetail.countryCode).toBeNull();
    expect(unknownDetail.hasCrossRegionConflict).toBe(false);

    const unknownDomesticHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: unknownDomesticEgress },
      }),
    );
    expect(unknownDomesticHtml).toContain('data-tone="muted"');
    expect(unknownDomesticHtml).toContain('仅国内站测得 IPv6，尚不能判断海外站点的 IPv6 出口');
    expect(unknownDomesticHtml).not.toContain('qc-guide-open-btn');
    expect(unknownDomesticHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('keeps china_cf country null through real runEgressProbe -> getObservedIpv6Detail -> NetworkTool when loc is missing and prefix is non-CN', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('ipv4.icanhazip.com')) {
        return new Response('203.0.113.42\n', { status: 200 });
      }
      if (url.includes('www.cloudflare-cn.com/cdn-cgi/trace')) {
        // 无 loc 且非中国运营商 IPv6 前缀，绝不能无依据默认补 CN
        return new Response('ip=2606:4700:4700::1111\ncolo=HKG\n', { status: 200 });
      }
      throw new Error('simulated timeout');
    };

    const bundle = await runEgressProbe({
      stackOnly: true,
      timeoutMs: 1000,
      fetchImpl: mockFetch,
    });
    const egress = bundle.probe.data!;
    const chinaCfEp = egress.endpoints.find((e) => e.id === 'china_cf');
    expect(chinaCfEp?.ip).toBe('2606:4700:4700::1111');
    expect(chinaCfEp?.country).toBeNull();

    const detail = getObservedIpv6Detail(egress, 'US');
    expect(detail.scope).toBe('domestic_only');
    expect(detail.countryCode).toBeNull();
    expect(detail.hasCrossRegionConflict).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: { address: '203.0.113.42', country: 'US', egress },
      }),
    );
    expect(html).toContain('data-tone="muted"');
    expect(html).not.toContain('data-tone="bad"');
    expect(html).not.toContain('需处理');
    expect(html).not.toContain('qc-guide-open-btn');
    expect(html).toContain('仅国内站测得 IPv6，尚不能判断海外站点的 IPv6 出口');
    expect(html).not.toContain('2606:4700:4700::1111');
    expect(html).not.toMatch(/2606:4700::\*\*\*\*\s*CN/);
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('keeps healthy dual-stack free of cross-region failure prompts and renders IPv4-only honestly', () => {
    const dualStackHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport({
            ipv6: '2606:4700:4700::1111',
            hasIpv6: true,
            endpoints: [
              {
                id: 'ipv4',
                label: '国际 IPv4 出口',
                category: 'ipv4',
                ip: '203.0.113.42',
                country: 'US',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 80,
                source: 'ipv4.icanhazip.com',
              },
              {
                id: 'ipv6',
                label: '国际 IPv6 出口',
                category: 'ipv6',
                ip: '2606:4700:4700::1111',
                country: 'US',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 70,
                source: 'ipv6.icanhazip.com',
              },
            ],
          }),
        },
      }),
    );
    expect(dualStackHtml).toContain('data-tone="good"');
    expect(dualStackHtml).toContain('双栈可达');
    expect(dualStackHtml).toContain('IPv4 与 IPv6 均可正常访问');
    expect(dualStackHtml).toContain('可选：如需排查纯 IPv4 场景');
    expect(dualStackHtml).not.toContain('qc-guide-open-btn');
    expect(dualStackHtml).not.toContain('不在同一国家');
    expect(dualStackHtml).not.toContain('落在不同国家');
    expect(dualStackHtml).not.toContain('2606:4700:4700::1111');
    expect(dualStackHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const ipv4OnlyHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ipv6-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
        },
      }),
    );
    expect(ipv4OnlyHtml).toContain('data-tone="muted"');
    expect(ipv4OnlyHtml).toContain('仅 IPv4');
    expect(ipv4OnlyHtml).toContain('本次只测到 IPv4');
    expect(ipv4OnlyHtml).toContain('不会因 IPv6 引发跨国分流');
    expect(ipv4OnlyHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });
});

describe('NetworkTool — /ip-outbound-test', () => {
  const splitEgress = makeEgressReport({
    endpoints: [
      {
        id: 'x',
        label: 'X (Twitter)',
        category: 'global',
        ip: '203.0.113.42',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 120,
        source: 'x.com/cdn-cgi/trace',
      },
      {
        id: 'cf',
        label: 'Cloudflare',
        category: 'global',
        ip: '203.0.113.42',
        country: 'US',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 90,
        source: 'www.cloudflare.com/cdn-cgi/trace',
      },
      {
        id: 'china',
        label: '国内站点',
        category: 'china',
        ip: '114.80.12.88',
        country: 'CN',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 30,
        source: 'myip.ipip.net/json',
      },
    ],
    splitRoutingDetected: true,
    uniqueIps: ['203.0.113.42', '114.80.12.88'],
  });

  const splitModeIntraGroupDiffEgress = makeEgressReport({
    endpoints: [
      ...splitEgress.endpoints,
      {
        id: 'shopify',
        label: 'Shopify',
        category: 'global',
        ip: '198.51.100.77',
        country: 'SG',
        reachable: true,
        echoesIp: true,
        status: 'ok',
        latencyMs: 140,
        source: 'www.shopify.com/cdn-cgi/trace',
      },
    ],
    splitRoutingDetected: true,
    uniqueIps: ['203.0.113.42', '198.51.100.77', '114.80.12.88'],
  });

  it('uses an outbound-specific action guide under unified mode without reusing AI-page copy', () => {
    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: splitEgress },
      }),
    );
    expect(html).toContain('预期统一出口');
    expect(html).toContain('预期国内分流');
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain('存在分流');
    expect(html).toContain('有站点走了不同出口');
    expect(html).toContain('怎么改？看步骤');
    expect(html).not.toContain('203.0.113.42');
    expect(html).not.toContain('114.80.12.88');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);

    const groups = analyzeOutboundGroups(splitEgress, false);
    const guide = buildOutboundActionGuide(groups, false);
    const guideHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide }),
    );
    expect(guideHtml).toContain('国内站点是否原本就要单独走');
    expect(guideHtml).toContain('各可比组内未见额外出口');
    expect(guideHtml).not.toContain('域名实测');
    expect(JSON.stringify(guide)).toContain('国内站点');
    expect(JSON.stringify(guide)).not.toContain('203.0.113.42');
    expect(JSON.stringify(guide)).not.toContain('114.80.12.88');
    expect(JSON.stringify(guide)).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('shows ActionGuideTrigger for intra-group divergence in domestic split mode and flags single-site groups', () => {
    const splitDiffHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: splitModeIntraGroupDiffEgress,
        },
        initialSplit: true,
      }),
    );
    expect(splitDiffHtml).toContain('data-tone="warn"');
    expect(splitDiffHtml).toContain('存在分流');
    expect(splitDiffHtml).toContain('怎么改？看步骤');
    expect(splitDiffHtml).toContain('仅 1 站，缺少对照');
    expect(splitDiffHtml).toContain('Shopify');
    expect(splitDiffHtml).not.toContain('198.51.100.77');
    expect(splitDiffHtml).not.toMatch(FORBIDDEN_ZH_RE);

    const groups = analyzeOutboundGroups(splitModeIntraGroupDiffEgress, true);
    const guide = buildOutboundActionGuide(groups, true);
    const serialized = JSON.stringify(guide);
    expect(serialized).toContain('海外 IPv4 组');
    expect(serialized).toContain('Shopify');
    expect(serialized).toContain('国内 IPv4 组');
    expect(serialized).toContain('仅 1 站，缺少对照');
    expect(serialized).toContain('各可比组内未见额外出口');
    expect(serialized).not.toContain('域名实测');
    expect(serialized).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('preserves domestic split expectation when data is cleared during retest and marks single-sample groups', () => {
    // 复测清空 data 期间（initialData 缺失），托管在 NetworkTool 的 split 选择必须保持激活
    const retestingSplitHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialSplit: true,
      }),
    );
    expect(retestingSplitHtml).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>预期统一出口<\/button>/,
    );
    expect(retestingSplitHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>预期国内分流<\/button>/,
    );

    // 复测完成回填后，可比海外组一致、单站国内组标明“仅 1 站，缺少对照”
    const splitCleanHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: splitEgress },
        initialSplit: true,
      }),
    );
    expect(splitCleanHtml).toContain('data-tone="good"');
    expect(splitCleanHtml).toContain('出口一致');
    expect(splitCleanHtml).toContain('国内 IPv4 组');
    expect(splitCleanHtml).toContain('仅 1 站，缺少对照');
    expect(splitCleanHtml).not.toContain('怎么改？看步骤');
    expect(splitCleanHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // 1 IPv4 + 1 IPv6（多单站组，总站数 > 1 但均不可比）：主标题写“各组均缺少对照”，单组仍标“仅 1 站，缺少对照”
    const singleOnlyEgress = makeEgressReport({
      endpoints: [
        {
          id: 'x',
          label: 'X (Twitter)',
          category: 'global',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 90,
          source: 'x.com/cdn-cgi/trace',
        },
        {
          id: 'v6',
          label: '国际 IPv6 出口',
          category: 'ipv6',
          ip: '2606:4700:4700::1111',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 70,
          source: 'ipv6.icanhazip.com',
        },
      ],
    });
    const singleOnlyHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: singleOnlyEgress },
      }),
    );
    expect(singleOnlyHtml).toContain('data-tone="muted"');
    expect(singleOnlyHtml).toContain('<h2>各组均缺少对照</h2>');
    expect(singleOnlyHtml).toContain('仅 1 站，缺少对照');
    expect(singleOnlyHtml).not.toContain('怎么改？看步骤');

    // 0 站回显时明确写“本次未取得站点回显”
    const emptyEgress = makeEgressReport({
      endpoints: [
        {
          id: 'x',
          label: 'X (Twitter)',
          category: 'global',
          ip: null,
          country: null,
          reachable: false,
          echoesIp: true,
          status: 'unknown',
          latencyMs: 3000,
          source: 'x.com/cdn-cgi/trace',
        },
      ],
      uniqueIps: [],
    });
    const emptyHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: null, country: null, egress: emptyEgress },
      }),
    );
    expect(emptyHtml).toContain('data-tone="muted"');
    expect(emptyHtml).toContain('<h2>本次未取得站点回显</h2>');
    expect(emptyHtml).not.toContain('仅 1 站，缺少对照');
    expect(emptyHtml).not.toContain('怎么改？看步骤');
  });

  it('reports tied exit buckets objectively without arbitrarily calling the second bucket divergent', () => {
    const tiedEgress = makeEgressReport({
      endpoints: [
        {
          id: 'x',
          label: 'X (Twitter)',
          category: 'global',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 90,
          source: 'x.com/cdn-cgi/trace',
        },
        {
          id: 'cf',
          label: 'Cloudflare',
          category: 'global',
          ip: '203.0.113.42',
          country: 'US',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 85,
          source: 'www.cloudflare.com/cdn-cgi/trace',
        },
        {
          id: 'shopify',
          label: 'Shopify',
          category: 'global',
          ip: '198.51.100.77',
          country: 'SG',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 110,
          source: 'www.shopify.com/cdn-cgi/trace',
        },
        {
          id: 'medium',
          label: 'Medium',
          category: 'global',
          ip: '198.51.100.77',
          country: 'SG',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 115,
          source: 'medium.com/cdn-cgi/trace',
        },
      ],
      splitRoutingDetected: true,
      uniqueIps: ['203.0.113.42', '198.51.100.77'],
    });

    const groups = analyzeOutboundGroups(tiedEgress, false);
    expect(groups).toHaveLength(1);
    expect(groups[0].tieKind).toBe('all_equal');
    expect(groups[0].isTie).toBe(true);
    expect(groups[0].divergentSites).toEqual([]);
    expect(groups[0].majoritySites).toEqual([]);

    const guide = buildOutboundActionGuide(groups, false);
    const serialized = JSON.stringify(guide);
    expect(serialized).toContain('各出口站数相同（均为 2 站');
    expect(serialized).not.toContain('偏离站点：Shopify');
    expect(serialized).not.toMatch(FORBIDDEN_ZH_RE);

    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: tiedEgress },
      }),
    );
    const summaryText = html.split('<pre>')[1].split('</pre>')[0];
    expect(html).toContain('各出口站数相同（均为 2 站');
    expect(summaryText).toContain('各出口站数相同（均为 2 站');
    expect(html).not.toContain('偏离站点：Shopify');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);

    // 三出口 2/2/1 部分并列（topTie）：准确列出各出口站数，绝不写“各站数量相同”或武断指定偏离方
    const partialTieEgress = makeEgressReport({
      endpoints: [
        ...tiedEgress.endpoints,
        {
          id: 'quora',
          label: 'Quora',
          category: 'global',
          ip: '192.0.2.55',
          country: 'JP',
          reachable: true,
          echoesIp: true,
          status: 'ok',
          latencyMs: 120,
          source: 'www.quora.com/cdn-cgi/trace',
        },
      ],
      splitRoutingDetected: true,
      uniqueIps: ['203.0.113.42', '198.51.100.77', '192.0.2.55'],
    });

    const partialGroups = analyzeOutboundGroups(partialTieEgress, false);
    expect(partialGroups).toHaveLength(1);
    expect(partialGroups[0].tieKind).toBe('top_tie');
    expect(partialGroups[0].isTie).toBe(true);
    expect(partialGroups[0].divergentSites).toEqual([]);
    expect(partialGroups[0].majoritySites).toEqual([]);

    const partialGuide = buildOutboundActionGuide(partialGroups, false);
    const partialGuideHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: partialGuide }),
    );
    const partialGuideSerialized = JSON.stringify(partialGuide);
    expect(partialGuideSerialized).toContain('多个出口并列最多（2 站 / 2 站 / 1 站');
    expect(partialGuideSerialized).not.toContain('各站数量相同');
    expect(partialGuideSerialized).not.toContain('各出口站数相同');
    expect(partialGuideSerialized).not.toContain('偏离站点：');
    expect(partialGuideHtml).not.toContain('各站数量相同');
    expect(partialGuideSerialized).not.toMatch(FORBIDDEN_ZH_RE);

    const partialHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: { address: '203.0.113.42', country: 'US', egress: partialTieEgress },
      }),
    );
    const partialSummaryText = partialHtml.split('<pre>')[1].split('</pre>')[0];
    expect(partialHtml).toContain('多个出口并列最多（2 站 / 2 站 / 1 站');
    expect(partialSummaryText).toContain('多个出口并列最多（2 站 / 2 站 / 1 站');
    expect(partialHtml).not.toContain('各站数量相同');
    expect(partialHtml).not.toContain('各出口站数相同');
    expect(partialSummaryText).not.toContain('各站数量相同');
    expect(partialHtml).not.toContain('偏离站点：');
    expect(partialHtml).not.toContain('192.0.2.55');
    expect(partialHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('folds long multi-site echo lists into EvidenceFold while surfacing divergent sites first', () => {
    const manyEndpoints = Array.from({ length: 10 }, (_, idx) => ({
      id: `site-${idx}`,
      label: `Site ${idx + 1}`,
      category: 'global' as const,
      ip: idx === 9 ? '198.51.100.77' : '203.0.113.42',
      country: idx === 9 ? 'SG' : 'US',
      reachable: true,
      echoesIp: true,
      status: 'ok' as const,
      latencyMs: 80 + idx,
      source: `site-${idx}.example/cdn-cgi/trace`,
    }));

    const divergentManyHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport({
            endpoints: manyEndpoints,
            splitRoutingDetected: true,
            uniqueIps: ['203.0.113.42', '198.51.100.77'],
          }),
        },
      }),
    );
    expect(divergentManyHtml).toContain('偏离与关注站点');
    expect(divergentManyHtml).toContain('Site 10');
    expect(divergentManyHtml).toContain('查看全部 10 站回显');
    expect(divergentManyHtml.indexOf('Site 10')).toBeLessThan(
      divergentManyHtml.indexOf('查看全部 10 站回显'),
    );
    expect(divergentManyHtml).not.toMatch(/<details[^>]*\bopen=[^>]*>[^]*?查看全部 10 站回显/);
    expect(divergentManyHtml).not.toContain('203.0.113.42');
    expect(divergentManyHtml).not.toContain('198.51.100.77');

    // 全部一致且 > 6 站时，直接收进默认折叠的完整回显列表
    const consistentManyHtml = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'ip-outbound-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport({
            endpoints: manyEndpoints.map((ep) => ({ ...ep, ip: '203.0.113.42', country: 'US' })),
            splitRoutingDetected: false,
            uniqueIps: ['203.0.113.42'],
          }),
        },
      }),
    );
    expect(consistentManyHtml).toContain('data-tone="good"');
    expect(consistentManyHtml).not.toContain('偏离与关注站点');
    expect(consistentManyHtml).toContain('查看全部 10 站回显');
    expect(consistentManyHtml).not.toMatch(/<details[^>]*\bopen=[^>]*>[^]*?查看全部 10 站回显/);
  });
});

describe('NetworkTool — EN routes (/en/ip-leak-test & /en/ipv6-test) zero CJK guarantee', () => {
  it('renders /en/ip-leak-test with zero CJK even when probe payloads contain Chinese ISP names', () => {
    const html = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'en/ip-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport({
            ipv6: '240e:390:1234::88',
            hasIpv6: true,
            endpoints: [
              {
                id: 'ipv4',
                label: '国际 IPv4 出口',
                category: 'ipv4',
                ip: '203.0.113.42',
                country: 'US',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 80,
                source: 'ipv4.icanhazip.com',
              },
              {
                id: 'ipv6',
                label: '国际 IPv6 出口',
                category: 'ipv6',
                ip: '240e:390:1234::88',
                country: 'CN',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 65,
                source: 'ipv6.icanhazip.com',
              },
            ],
          }),
          rtc: makeWebRtcReport({
            status: 'critical',
            leakedIps: ['198.51.100.99'],
            globalStunIps: ['198.51.100.99'],
            candidates: [
              {
                stunServer: 'stun:stun.l.google.com:19302',
                region: 'global',
                ips: ['198.51.100.99'],
                status: 'ok',
                latencyMs: 80,
              },
              {
                stunServer: 'stun:stun.chat.bilibili.com:3478',
                region: 'china',
                ips: [],
                status: 'timeout',
                latencyMs: 3800,
              },
            ],
          }),
          dns: makeDnsReport({
            status: 'critical',
            hasLeak: true,
            cnLeakScope: 'all_cn',
            resolvers: [
              {
                ip: '202.96.134.133',
                country: 'CN',
                isp: '中国电信 DNS',
                source: 'IPQC DNS + browserleaks.net (v4)',
              },
              {
                ip: '223.5.5.5',
                country: 'CN',
                isp: '阿里公共 DNS',
                source: 'fastly-analytics',
              },
              {
                ip: '198.51.100.11',
                country: 'SG',
                isp: '㐀 Telecom',
                source: 'browserleaks.net (v4)',
              },
              {
                ip: '198.51.100.12',
                country: null,
                isp: '𠀀 DNS',
                source: '㐀 节点',
              },
            ],
          }),
        },
      }),
    );

    const summaryText = html.split('<pre>')[1].split('</pre>')[0];
    expect(html).not.toMatch(CJK_RE);
    expect(summaryText).not.toMatch(CJK_RE);
    expect(html).toContain('How to fix');
    expect(html).toContain('China Telecom DNS');
    expect(html).toContain('AliDNS (Alibaba)');
    expect(html).toContain('SG DNS resolver');
    expect(html).toContain('Recursive DNS resolver');
    expect(html).not.toContain('㐀');
    expect(html).not.toContain('𠀀');
    expect(html).toContain('Probe sources &amp; deduplication');
    expect(html).toContain('STUN probe node details');
    expect(html).not.toContain('203.0.113.42');
    expect(html).not.toContain('198.51.100.99');
    expect(html).not.toContain('198.51.100.11');
    expect(html).not.toContain('198.51.100.12');
    expect(html).not.toContain('202.96.134.133');
    expect(html).not.toContain('240e:390:1234::88');
  });

  it('renders EN cross-region public DNS ok, healthy dual-stack without mismatch guide, and IPv4-only cleanly', () => {
    const enHealthyDualAndPublicDns = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'en/ip-leak-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport({
            ipv6: '2606:4700:4700::1111',
            hasIpv6: true,
            endpoints: [
              {
                id: 'ipv4',
                label: '国际 IPv4 出口',
                category: 'ipv4',
                ip: '203.0.113.42',
                country: 'US',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 80,
                source: 'ipv4.icanhazip.com',
              },
              {
                id: 'ipv6',
                label: '国际 IPv6 出口',
                category: 'ipv6',
                ip: '2606:4700:4700::1111',
                country: 'US',
                reachable: true,
                echoesIp: true,
                status: 'ok',
                latencyMs: 70,
                source: 'ipv6.icanhazip.com',
              },
            ],
          }),
          rtc: makeWebRtcReport({
            status: 'unknown',
            unknownReason: 'mdns_only',
            globalStunIps: [],
            chinaStunIps: [],
            candidates: [],
          }),
          dns: makeDnsReport({
            status: 'ok',
            hasLeak: false,
            resolvers: [
              {
                ip: '172.68.12.34',
                country: 'SG',
                isp: 'Cloudflare DNS',
                source: 'IPQC DNS',
              },
            ],
            conclusion: '未发现本地运营商 DNS 泄露（使用公共 Anycast DNS：Cloudflare DNS（新加坡））',
          }),
        },
      }),
    );
    const summaryText = enHealthyDualAndPublicDns.split('<pre>')[1].split('</pre>')[0];
    expect(enHealthyDualAndPublicDns).not.toMatch(CJK_RE);
    expect(enHealthyDualAndPublicDns).toContain(
      'Public DNS resolvers observed; no local ISP hijacking detected',
    );
    expect(summaryText).toContain(
      'Public DNS resolvers observed; no local ISP hijacking detected',
    );
    expect(enHealthyDualAndPublicDns).not.toContain('DNS resolvers match your HTTP exit');
    expect(enHealthyDualAndPublicDns).toContain('Dual-stack IPv4 &amp; IPv6 observed');
    expect(enHealthyDualAndPublicDns).not.toContain('qc-guide-open-btn');
    expect(enHealthyDualAndPublicDns).not.toContain('different countries');
    expect(enHealthyDualAndPublicDns).toContain('No public address observed — unable to compare');

    const ipv4Only = renderToStaticMarkup(
      React.createElement(NetworkTool, {
        id: 'en/ipv6-test',
        initialData: {
          address: '203.0.113.42',
          country: 'US',
          egress: makeEgressReport(),
        },
      }),
    );
    expect(ipv4Only).not.toMatch(CJK_RE);
    expect(ipv4Only).toContain('Only IPv4 observed in this test');
    expect(ipv4Only).toContain('no public IPv6 address was observed in this test');
    expect(ipv4Only).toContain('does not establish device-level IPv6 status');
  });
});
