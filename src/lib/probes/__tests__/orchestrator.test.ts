import { describe, expect, it } from 'vitest';
import type { FullScanState, IpReport, WhoamiResponse } from '@/types/ipqc';
import type { BrowserEnvironmentSnapshot } from '../environment';
import { loadHistory, type StorageLike } from '../history';
import { createScanOrchestrator } from '../orchestrator';
import { wrapDnsProbeResult } from '../dns';
import { wrapWebRtcProbeResult } from '../webrtc';
import { evaluateEgressEndpoints } from '../egress';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeIpReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '203.0.113.16',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-09T01:00:00.000Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-09T00:00:00.000Z',
      onlineFetchedAt: null,
      onlineSource: null,
      degraded: false,
    },
    score: {
      value: 76,
      grade: 'clean',
      label: '纯净',
      verdict: '干净',
      insufficientEvidence: false,
      evidenceCount: 5,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
      modelVersion: 'v1.3',
    },
    ipType: 'datacenter',
    ipTypeLabel: '数据中心/机房',
    ipTypeSource: 'detect-radar',
    asn: { asn: 25820, org: 'IT7 Networks Inc', source: 'iptoasn' },
    geo: {
      primary: {
        source: 'dbip',
        countryCode: 'US',
        countryName: '美国',
        city: 'Los Angeles',
        timezone: 'America/Los_Angeles',
      },
      sources: [],
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: '登记国与定位国一致不等于一定原生',
      source: 'nro',
    },
    neighbor: {
      cidr24: '203.0.113.0/24',
      flaggedCount: 1,
      highConfidenceCount: 0,
      ratio: 0.004,
      level: 'low',
      summary: '同网段污染很低',
      source: 'ipsum',
    },
    flags: {
      isTor: false,
      isVpn: false,
      isProxy: false,
      isDatacenter: true,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isRelay: false,
      isBogon: false,
      ipsumHits: 0,
      inBitwire: false,
      cloudProvider: 'IT7 Networks',
    },
    signals: [],
    feedbackToken: 'tok_demo_123',
    latencyMs: 45,
    ...overrides,
  };
}

const cnBrowserSnapshot: BrowserEnvironmentSnapshot = {
  timezone: 'Asia/Shanghai',
  dateOffsetMinutes: -480,
  intlOffsetMinutes: -480,
  languages: ['zh-CN', 'en'],
  intlLocale: 'zh-CN',
  simplifiedChineseFonts: ['PingFang SC'],
  traditionalChineseFonts: [],
  fontProbeSupported: true,
  speechVoiceLangs: ['zh-CN', 'en-US'],
  speechVoicesSupported: true,
  currencySample: { cny: '¥100.00', usd: 'US$100.00' },
  flagEmoji: { supported: true, rendersAsFlagGlyph: true, note: '低权重参考' },
  osFamily: 'macos',
  browserFamily: 'chrome',
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('orchestrator', () => {
  it('blocks 127.0.0.1 completely: zero /api/ip/127.0.0.1 calls, never emits 127.0.0.1 or 证据不足 in any snapshot', async () => {
    const snapshots: FullScanState[] = [];
    const fetchedUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.endsWith('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '127.0.0.1',
            version: 4,
            isPrivate: true,
            detectedVia: 'local-fallback',
            timestamp: '2026-12-09T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      if (url.includes('/api/ip/203.0.113.16')) {
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      onUpdate: (s) => snapshots.push(s),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      probeRunners: {
        fastPublicIpv4: async () => {
          await delay(20);
          return { ip: '203.0.113.16', source: 'ipv4.icanhazip.com', latencyMs: 20 };
        },
        egress: async () => {
          await delay(40);
          return {
            probe: evaluateEgressEndpoints([
              {
                id: 'ipv4',
                label: '国际 IPv4 出口',
                category: 'ipv4',
                ip: '203.0.113.16',
                reachable: true,
                status: 'ok',
                latencyMs: 40,
                source: 'ipv4.icanhazip.com',
              },
            ]),
            traces: { claude: null, chatgpt: null, cloudflare: null },
            domesticDirectIpv6: null,
          };
        },
        webrtc: async () => {
          await delay(60);
          return wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['203.0.113.16'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 60,
          });
        },
        dns: async () => {
          await delay(70);
          return wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: 'DNS 正常',
            evidence: '正常',
            latencyMs: 70,
            source: 'fastly',
          });
        },
        claude: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{"type":"error"}',
          apiError: null,
          latencyMs: 5,
        }),
        chatgpt: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 5,
        }),
        gemini: async () => ({
          seenIp: '203.0.113.16',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: 'API_KEY_INVALID',
          apiError: null,
          latencyMs: 5,
        }),
      },
    });

    const finalState = await orch.startSelfScan();

    // 0 次请求 /api/ip/127.0.0.1 或裸 /api/ip
    expect(fetchedUrls.some((u) => u.includes('127.0.0.1'))).toBe(false);
    expect(fetchedUrls.some((u) => /\/api\/ip(?:\?|$)/.test(u))).toBe(false);

    // 任何历史快照中都绝不允许出现 127.0.0.1 或「证据不足」
    for (const snap of snapshots) {
      expect(snap.ipReport?.ip).not.toBe('127.0.0.1');
      expect(snap.targetIp).not.toBe('127.0.0.1');
      expect(snap.ipReport?.score.label).not.toBe('证据不足');
      expect(snap.headline).not.toContain('证据不足');
    }

    expect(finalState.phase).toBe('complete');
    expect(finalState.ipReport?.ip).toBe('203.0.113.16');
  });

  it('prevents AI green-to-orange flip-flop: holds platforms as null before datacenter ipReport arrives, then publishes risky once', async () => {
    const snapshots: FullScanState[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '203.0.113.16',
            version: 4,
            isPrivate: false,
            detectedVia: 'cf-connecting-ip',
            cfCountry: 'US',
            timestamp: '2026-12-09T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      if (url.includes('/api/ip/203.0.113.16')) {
        // 模拟 ipReport 比 AI 探针慢到达
        await delay(50);
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      onUpdate: (s) => snapshots.push(s),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () => {
          await delay(80);
          return wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['203.0.113.16'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 80,
          });
        },
        dns: async () => {
          await delay(90);
          return wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 90,
            source: 'fastly',
          });
        },
        // AI 探针在 5ms 即返回（远早于 50ms 到达的机房 ipReport！）
        claude: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{"type":"error"}',
          apiError: null,
          latencyMs: 5,
        }),
        chatgpt: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 5,
        }),
        gemini: async () => ({
          seenIp: '203.0.113.16',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: 'API_KEY_INVALID',
          apiError: null,
          latencyMs: 5,
        }),
      },
    });

    const finalState = await orch.startSelfScan();

    // 在 ipReport 到达前，所有快照中 claude 必须保持 null，且全程绝不曾闪现绿色 accessible！
    for (const snap of snapshots) {
      if (!snap.ipReport) {
        expect(snap.platforms.claude).toBeNull();
        expect(snap.platforms.chatgpt).toBeNull();
        expect(snap.platforms.gemini).toBeNull();
      }
      expect(snap.platforms.claude?.status).not.toBe('accessible');
      expect(snap.platforms.chatgpt?.status).not.toBe('accessible');
      expect(snap.platforms.gemini?.status).not.toBe('accessible');
    }

    // 最终一次性输出 risky
    expect(finalState.platforms.claude?.status).toBe('risky');
    expect(finalState.platforms.chatgpt?.status).toBe('risky');
    expect(finalState.platforms.gemini?.status).toBe('risky');
  });

  it('never emits premature all-clear headline (未见明显异常) while phase !== complete', async () => {
    const snapshots: FullScanState[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '73.158.20.5',
            version: 4,
            isPrivate: false,
            detectedVia: 'cf-connecting-ip',
            cfCountry: 'US',
            timestamp: '2026-12-09T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      if (url.includes('/api/ip/73.158.20.5')) {
        return new Response(
          JSON.stringify(
            makeIpReport({
              ip: '73.158.20.5',
              score: { ...makeIpReport().score, value: 96, grade: 'extremely_clean', label: '极度纯净' },
              ipType: 'residential',
              ipTypeLabel: '住宅家宽',
              flags: { ...makeIpReport().flags, isDatacenter: false, cloudProvider: null },
            }),
          ),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      onUpdate: (s) => snapshots.push(s),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => {
          await delay(30);
          return {
            probe: evaluateEgressEndpoints([]),
            traces: { claude: null, chatgpt: null, cloudflare: null },
            domesticDirectIpv6: null,
          };
        },
        webrtc: async () => {
          await delay(60);
          return wrapWebRtcProbeResult({
            status: 'critical',
            leakedIps: ['198.51.100.77'],
            globalStunIps: ['198.51.100.77'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [
              {
                stunServer: 'stun:stun.l.google.com:19302',
                region: 'global',
                ips: ['198.51.100.77'],
                status: 'ok',
                latencyMs: 55,
              },
            ],
            conclusion: '国外 STUN 观察到额外地址',
            evidence: '泄露',
            latencyMs: 60,
          });
        },
        dns: async () => {
          await delay(70);
          return wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 70,
            source: 'fastly',
          });
        },
        claude: async () => ({
          traceIp: '73.158.20.5',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{"type":"error"}',
          apiError: null,
          latencyMs: 10,
        }),
        chatgpt: async () => ({
          traceIp: '73.158.20.5',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 10,
        }),
        gemini: async () => ({
          seenIp: '73.158.20.5',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: 'API_KEY_INVALID',
          apiError: null,
          latencyMs: 10,
        }),
      },
    });

    const finalState = await orch.startSelfScan();

    // 所有 phase !== 'complete' 的快照中，绝不允许提前出现「未见明显异常」，且绝不允许家宽+国外STUN泄露场景出现先绿后橙！
    const incompleteSnaps = snapshots.filter((s) => s.phase !== 'complete');
    expect(incompleteSnaps.length).toBeGreaterThan(0);
    for (const snap of incompleteSnaps) {
      expect(snap.headline).not.toContain('未见明显异常');
      expect(snap.platforms.claude?.status).not.toBe('accessible');
    }

    expect(finalState.phase).toBe('complete');
    expect(finalState.platforms.claude?.status).toBe('risky');
  });

  it('enters friendly error state when whoami is private and all browser public IP probes fail', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '127.0.0.1',
            version: 4,
            isPrivate: true,
            detectedVia: 'local-fallback',
            timestamp: '2026-12-09T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
      },
    });

    const finalState = await orch.startSelfScan({
      skipWebRtc: true,
      skipDns: true,
      skipAi: true,
    });

    expect(finalState.phase).toBe('error');
    expect(finalState.ipReport).toBeNull();
    expect(finalState.targetIp).toBeNull();
    expect(finalState.error).toContain('暂时未能识别公网出口 IP');
  });

  it('verifies independent AI egress IP B without misattribution and saves dimension summary in history', async () => {
    const storage = createMemoryStorage();
    const fetchedUrls: string[] = [];

    const cleanResiReport = makeIpReport({
      ip: '73.158.20.5',
      score: {
        ...makeIpReport().score,
        value: 98,
        grade: 'extremely_clean',
        label: '极度纯净',
      },
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      flags: { ...makeIpReport().flags, isDatacenter: false, cloudProvider: null },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.endsWith('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '203.0.113.16',
            version: 4,
            isPrivate: false,
            detectedVia: 'cf-connecting-ip',
            cfCountry: 'US',
            timestamp: '2026-12-09T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      if (url.includes('/api/ip/73.158.20.5?offline=1')) {
        return new Response(JSON.stringify(cleanResiReport), { status: 200 });
      }
      if (url.includes('/api/ip/203.0.113.16')) {
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected API URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([
            {
              id: 'ipv4',
              label: '国际 IPv4 出口',
              category: 'ipv4',
              ip: '203.0.113.16',
              reachable: true,
              status: 'ok',
              latencyMs: 120,
              source: 'ipv4.icanhazip.com',
            },
            {
              id: 'china',
              label: '国内站出口',
              category: 'china',
              ip: '198.51.100.240',
              country: 'CN',
              reachable: true,
              status: 'ok',
              latencyMs: 110,
              source: 'myip.ipip.net/json',
            },
          ]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'notice',
            leakedIps: ['198.51.100.240'],
            globalStunIps: ['203.0.113.16'],
            chinaStunIps: ['198.51.100.240'],
            hasDomesticLeak: true,
            hasMdnsOnly: false,
            candidates: [
              {
                stunServer: 'stun:stun.l.google.com:19302',
                region: 'global',
                ips: ['203.0.113.16'],
                status: 'ok',
                latencyMs: 200,
              },
              {
                stunServer: 'stun:stun.chat.bilibili.com:3478',
                region: 'china',
                ips: ['198.51.100.240'],
                status: 'ok',
                latencyMs: 90,
              },
            ],
            conclusion: '国内 STUN（Bilibili 国内 STUN）观察到另一公网地址（198.51.100.240）',
            evidence: '若属于预期网络分流可保留现状。',
            latencyMs: 210,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [
              { ip: '172.253.10.1', country: 'US', isp: 'Google Public DNS', source: 'fastly' },
            ],
            hasLeak: false,
            conclusion: 'DNS 解析位于美国（Google Public DNS），与出口一致',
            evidence: 'US Google DNS',
            latencyMs: 300,
            source: 'fastly',
          }),
        claude: async () => ({
          traceIp: '73.158.20.5',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{"type":"error"}',
          apiError: null,
          latencyMs: 220,
        }),
        chatgpt: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: '{"cookie_consent_required":false}',
          apiError: null,
          latencyMs: 210,
        }),
        gemini: async () => ({
          seenIp: '203.0.113.16',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: 'API_KEY_INVALID',
          apiError: null,
          latencyMs: 200,
        }),
      },
    });

    const finalState = await orch.startSelfScan();

    expect(fetchedUrls.some((u) => u.includes('/api/ip/73.158.20.5?offline=1'))).toBe(true);
    expect(finalState.platforms.claude?.targetIp).toBe('73.158.20.5');
    expect(finalState.platforms.claude?.usesDifferentEgress).toBe(true);
    expect(finalState.platforms.claude?.egressReputationVerified).toBe(true);
    expect(finalState.platforms.claude?.label).toBe('地区可访问');
    expect(finalState.platforms.claude?.displayLabel).toBe('接口已连通 · 地区放行');
    expect(finalState.platforms.chatgpt?.riskTone).toBe('datacenter-only');
    expect(finalState.platforms.chatgpt?.displayLabel).toBe('接口已连通 · 机房出口');
    expect(finalState.platforms.gemini?.displayLabel).toBe('接口已连通 · 机房出口');
    expect(finalState.platforms.claude?.endpoints?.length).toBeGreaterThanOrEqual(2);
    expect(finalState.platforms.claude?.diagnostics?.summary).toBeTruthy();
    expect(JSON.stringify(finalState.platforms)).not.toContain('能用');
    expect(finalState.suggestions).toHaveLength(1);
    expect(finalState.suggestions[0].id).toBe('fix-webrtc-domestic');

    const saved = loadHistory(storage);
    expect(saved).toHaveLength(1);
    expect(saved[0].webrtcHasExtraIp).toBe(true);
    expect(saved[0].hasSplitEgress).toBe(true);
  });

  it('supports lookup mode (IP-only, no browser probes) and rejects invalid IP', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/ip/203.0.113.16')) {
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
    });

    const invalid = await orch.lookupIp('not-an-ip');
    expect(invalid.phase).toBe('error');
    expect(invalid.error).toContain('合法');

    const valid = await orch.lookupIp('203.0.113.16');
    expect(valid.mode).toBe('lookup');
    expect(valid.phase).toBe('complete');
    expect(valid.ipReport?.ip).toBe('203.0.113.16');
    expect(valid.egress).toBeNull();
    expect(valid.webrtc).toBeNull();
    expect(valid.dns).toBeNull();
    expect(valid.environment).toBeNull();
    expect(valid.platforms.claude?.evidenceBasis).toBe('ip-inferred');
    expect(valid.platforms.claude?.riskTone).toBe('datacenter-only');
    expect(valid.platforms.claude?.displayLabel).toBe('地区可访问 · 机房段');
    expect(JSON.stringify(valid.platforms)).not.toContain('能用');
    expect(valid.suggestions).toHaveLength(0);
    expect(valid.headline).not.toContain('指定 IP 离线与在线核验完成');
  });
});
