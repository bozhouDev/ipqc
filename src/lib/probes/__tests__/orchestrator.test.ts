import { describe, expect, it, vi } from 'vitest';
import type {
  BrowserAuthenticitySignals,
  FullScanState,
  IpReport,
  WhoamiResponse,
} from '@/types/ipqc';
import type { BrowserEnvironmentSnapshot } from '../environment';
import { loadHistory, type StorageLike } from '../history';
import { createScanOrchestrator, resolveEffectivePlatformIpReport } from '../orchestrator';
import { readPlatformStability } from '../platform-history';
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
      modelVersion: 'v1.4',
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

const normalBrowserSignals: BrowserAuthenticitySignals = {
  geolocationPermission: 'prompt',
  webdriver: false,
  headlessHints: [],
  platformConsistency: 'consistent',
  platformMismatchDetail: null,
  osLabel: 'macOS',
  browserLabel: 'Chrome 131',
  cookieEnabled: true,
  hardwareConcurrency: 8,
  deviceMemory: 8,
  webglRenderer: 'Apple M2',
  canvasHash: 'a1b2c3d4',
  webglHash: 'e5f60718',
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('orchestrator', () => {
  it('delivers task timing once after a live home result without persisting it or reviving a superseded run', async () => {
    const storage = createMemoryStorage();
    const item = { id: 'paypal', queueMs: 2000, elapsedMs: 3000, timeouts: 0, reachable: true };
    const timing = { pooled: true, sample: item, last: item, gapMs: 10 };
    const finish = vi.fn(() => { throw new Error('measurement callback unavailable'); });
    const begin = vi.fn(() => finish);
    const egress = vi.fn(async (options?: { measureTasks?: boolean }) => ({
      probe: evaluateEgressEndpoints([]),
      traces: { claude: null, chatgpt: null, cloudflare: null },
      domesticDirectIpv6: null,
      ...(options?.measureTasks ? { timing } : {}),
    }));
    const orch = createScanOrchestrator({
      storage,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      fetchImpl: async (input) => Response.json(String(input).endsWith('/api/whoami')
        ? { ip: '203.0.113.16', version: 4, isPrivate: false }
        : makeIpReport()),
      probeRunners: { egress, fastPublicIpv4: async () => null },
    });
    const home = { skipAi: true, skipWebRtc: true, skipDns: true };
    await orch.startSelfScan(home);
    expect(egress.mock.calls[0][0]?.measureTasks).toBe(false);
    const old = orch.startSelfScan({ ...home, beginEgressTiming: begin });
    const current = await orch.startSelfScan({ ...home, beginEgressTiming: begin });
    await old;
    expect(current.phase).toBe('complete');
    expect(finish).toHaveBeenCalledExactlyOnceWith(timing, current.scanTiming);
    expect(JSON.stringify([current, loadHistory(storage)])).not.toContain('queueMs');
    await orch.startSelfScan({ ...home, skipEgress: true, beginEgressTiming: begin });
    await orch.startSelfScan({ ...home, egressProfile: 'ai', beginEgressTiming: begin });
    expect(begin).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledTimes(1);
    const noTelemetry = await orch.startSelfScan({
      ...home, beginEgressTiming: () => { throw new Error('observer unavailable'); },
    });
    expect(noTelemetry.phase).toBe('complete');
    expect(egress.mock.calls.at(-1)?.[0]?.measureTasks).toBe(false);
  });

  it.each([
    { site: '203.0.113.16', fast: '203.0.113.17', expected: '203.0.113.16' },
    { site: null, fast: '203.0.113.17', expected: '203.0.113.17' },
    { site: null, fast: null, expected: '203.0.113.18' },
  ])('does not let an early multi-site probe override the primary IP ($expected)', async ({
    site, fast, expected,
  }) => {
    const queries: string[] = [];
    const storage = createMemoryStorage();
    const orch = createScanOrchestrator({
      storage,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/whoami')) {
          await delay(10);
          return Response.json({ ip: site ?? '127.0.0.1', version: 4, isPrivate: !site });
        }
        const ip = new URL(url, 'https://ipqc.cc').pathname.split('/').at(-1)!;
        queries.push(ip);
        return Response.json(makeIpReport({ ip }));
      },
      probeRunners: {
        fastPublicIpv4: async () => {
          await delay(20);
          return fast ? { ip: fast, source: 'ipv4.icanhazip.com', latencyMs: 20 } : null;
        },
        egress: async () => ({
          probe: evaluateEgressEndpoints([{
            id: 'ipv4', label: '国际 IPv4 出口', category: 'ipv4', ip: '203.0.113.18',
            reachable: true, status: 'ok', latencyMs: 1, source: 'api4.ipify.org',
          }]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
      },
    });
    const result = await orch.startSelfScan({ skipAi: true, skipDns: true, skipWebRtc: true });
    expect(queries).toEqual([expected, expected]);
    expect(result.ipReport?.ip).toBe(expected);
    expect(result.egress?.data?.ipv4).toBe('203.0.113.18');
    expect(loadHistory(storage).map((h) => h.ip)).toEqual([expected]);
  });

  it('carries the previous self scan interval through completion and ignores intervening IP lookups', async () => {
    const storage = createMemoryStorage();
    const selfIp = '203.0.113.16';
    const lookupIp = '1.1.1.1';
    const mockFetch: typeof fetch = async (input) => {
      const url = input.toString();
      if (url.endsWith('/api/whoami')) {
        return Response.json({
          ip: selfIp,
          version: 4,
          isPrivate: false,
          detectedVia: 'cf-connecting-ip',
          timestamp: new Date().toISOString(),
        } satisfies WhoamiResponse);
      }
      if (url.includes(`/api/ip/${selfIp}`)) return Response.json(makeIpReport());
      if (url.includes(`/api/ip/${lookupIp}`)) return Response.json(makeIpReport({ ip: lookupIp }));
      throw new Error(`Unexpected URL: ${url}`);
    };
    const completed: FullScanState[] = [];
    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      onUpdate: (state) => {
        if (state.phase === 'complete') completed.push(state);
      },
    });
    const opts = { skipAi: true, skipDns: true, skipWebRtc: true, skipEgress: true };

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-07T12:00:00.000Z'));
      expect(await orch.startSelfScan(opts)).toMatchObject({ phase: 'complete', selfRevisitDays: null });
      const firstHistory = loadHistory(storage);
      expect(firstHistory).toHaveLength(1);

      vi.setSystemTime(new Date('2026-12-09T11:59:00.000Z'));
      expect(await orch.lookupIp(lookupIp)).toMatchObject({ phase: 'complete', mode: 'lookup' });
      expect(completed.at(-1)).not.toHaveProperty('selfRevisitDays');
      expect(loadHistory(storage)).toEqual(firstHistory);

      vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
      await orch.startSelfScan(opts);
      expect(loadHistory(storage)).toHaveLength(2);
      expect(completed.at(-1)).toMatchObject({ mode: 'self', selfRevisitDays: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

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
      asn: { asn: 7922, org: 'Comcast Cable Communications', source: 'iptoasn' },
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
    // 国外 STUN 看到的就是主出口：国内 STUN 的额外地址属于预期分流，不再进入优先核对
    expect(finalState.suggestions).toHaveLength(0);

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
    expect(valid.platforms).toEqual({
      claude: null,
      chatgpt: null,
      gemini: null,
    });
    expect(valid.suggestions).toHaveLength(0);
    expect(valid.headline).not.toContain('指定 IP 离线与在线核验完成');
    expect(valid.browserSignals).toBeNull();
    expect(valid.platformStability).toEqual({});
    expect(valid.aiAssessments).toEqual({});
  });

  it('wires browserSignals, platformStability, aiAssessments with zero premature flip-flop, cross-egress isolation, secondary endpoint verification, CLI linkage, and stability reset', async () => {
    const storage = createMemoryStorage();
    const snapshots: FullScanState[] = [];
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
      asn: { asn: 7922, org: 'Comcast Cable Communications', source: 'iptoasn' },
      flags: { ...makeIpReport().flags, isDatacenter: false, cloudProvider: null },
    });

    const secondaryApiReport = makeIpReport({
      ip: '198.51.100.88',
      score: {
        ...makeIpReport().score,
        value: 68,
        grade: 'moderate',
        label: '中性',
      },
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      geo: {
        primary: {
          source: 'dbip',
          countryCode: 'SG',
          countryName: '新加坡',
          city: 'Singapore',
          timezone: 'Asia/Singapore',
        },
        sources: [],
        hasDiscrepancy: false,
      },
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
      if (url.includes('/api/ip/198.51.100.88?offline=1')) {
        return new Response(JSON.stringify(secondaryApiReport), { status: 200 });
      }
      if (url.includes('/api/ip/203.0.113.16')) {
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected API URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage,
      onUpdate: (s) => snapshots.push(s),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => {
        await delay(15);
        return normalBrowserSignals;
      },
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => {
          await delay(25);
          return {
            probe: evaluateEgressEndpoints([
              {
                id: 'ipv4',
                label: '国际 IPv4 出口',
                category: 'ipv4',
                ip: '203.0.113.16',
                reachable: true,
                status: 'ok',
                latencyMs: 25,
                source: 'ipv4.icanhazip.com',
              },
            ]),
            traces: { claude: null, chatgpt: null, cloudflare: null },
            domesticDirectIpv6: null,
          };
        },
        webrtc: async () => {
          await delay(40);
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
            latencyMs: 40,
          });
        },
        dns: async () => {
          await delay(50);
          return wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: 'DNS 正常',
            evidence: '正常',
            latencyMs: 50,
            source: 'fastly',
          });
        },
        // Claude 主站走独立干净住宅出口 B (73.158.20.5)，而 api.anthropic.com 走次级跨出口 C (198.51.100.88)
        claude: async () => ({
          traceIp: '73.158.20.5',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{"type":"error"}',
          apiError: null,
          apiTrace: {
            reachable: true,
            ip: '198.51.100.88',
            country: null,
            colo: 'SIN',
            httpStatus: 200,
            latencyMs: 120,
            error: null,
          },
          latencyMs: 20,
        }),
        // ChatGPT 走本站机房出口 A (203.0.113.16)
        chatgpt: async () => ({
          traceIp: '203.0.113.16',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 200,
          cookieConsentRequired: false,
          unsupportedCountryFlag: false,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 20,
        }),
        gemini: async () => ({
          seenIp: '203.0.113.16',
          seenCountry: 'US',
          apiHttpStatus: 400,
          apiKeyInvalidSeen: true,
          locationUnsupportedSeen: false,
          apiBodySnippet: 'API_KEY_INVALID',
          apiError: null,
          latencyMs: 20,
        }),
      },
    });

    const finalState = await orch.startSelfScan();

    // 1. 严守反闪烁不变量：phase !== 'complete' 时绝不提前发布 minimal / low aiAssessments！
    const incompleteSnaps = snapshots.filter((s) => s.phase !== 'complete');
    expect(incompleteSnaps.length).toBeGreaterThan(0);
    for (const snap of incompleteSnaps) {
      expect(Object.keys(snap.aiAssessments ?? {})).toHaveLength(0);
    }

    // 2. browserSignals 与 timezoneAlignment / languageAlignment 均已就绪
    expect(finalState.phase).toBe('complete');
    expect(finalState.browserSignals).toEqual(normalBrowserSignals);
    expect(finalState.environment?.data?.timezoneAlignment?.status).toBe('mismatch');
    expect(finalState.environment?.data?.languageAlignment?.status).toBe('mismatch');

    // 3. 次级端点 api.anthropic.com 独立出口 C 已核实且补充了跨区分流诊断
    expect(fetchedUrls.some((u) => u.includes('/api/ip/198.51.100.88?offline=1'))).toBe(true);
    expect(finalState.platforms.claude?.diagnostics?.uniqueCountries).toContain('SG');
    expect(finalState.platforms.claude?.diagnostics?.splitRoutingNote).toContain(
      'api.anthropic.com 独立出口已核实为数据中心/机房',
    );

    // 4. 跨出口隔离：Claude 评估基于住宅出口 B（无 dirty_vps / datacenter_clean 错扣），ChatGPT 基于机房出口 A（有 dirty_vps / datacenter_clean）
    const claudeAssess = finalState.aiAssessments?.claude;
    const chatgptAssess = finalState.aiAssessments?.chatgpt;
    const geminiAssess = finalState.aiAssessments?.gemini;
    expect(claudeAssess?.evaluatedIp).toBe('73.158.20.5');
    expect(claudeAssess?.mode).toBe('self');
    expect(claudeAssess?.isPartial).toBe(false);
    expect(
      claudeAssess?.factors.some((f) => f.id === 'dirty_vps' || f.id === 'datacenter_clean'),
    ).toBe(false);
    expect(claudeAssess?.factors.some((f) => f.id === 'split_routing_cross_country')).toBe(true);

    expect(chatgptAssess?.evaluatedIp).toBe('203.0.113.16');
    expect(
      chatgptAssess?.factors.some((f) => f.id === 'dirty_vps' || f.id === 'datacenter_clean'),
    ).toBe(true);
    expect(geminiAssess?.evaluatedIp).toBe('203.0.113.16');

    // 5. platformStability 已按各平台有效公网出口持久化
    expect(finalState.platformStability?.claude?.records[0]?.ip).toBe('73.158.20.5');
    expect(finalState.platformStability?.chatgpt?.records[0]?.ip).toBe('203.0.113.16');
    expect(finalState.platformStability?.gemini?.records[0]?.ip).toBe('203.0.113.16');
    expect(readPlatformStability('claude', false, Date.now(), storage).uniqueIps7d).toBe(1);

    // 6. CLI 联动反馈可原地重算 aiAssessments 并继续保持跨出口隔离
    const mismatched = orch.updateCliLinkage('claude', {
      status: 'mismatch',
      browserIp: '73.158.20.5',
      cliIp: '203.0.113.16',
      checkedAt: Date.now(),
    });
    expect(mismatched.aiAssessments?.claude?.evaluatedIp).toBe('73.158.20.5');
    expect(
      mismatched.aiAssessments?.claude?.factors.some((f) => f.id === 'cli_egress_mismatch'),
    ).toBe(true);
    expect(
      mismatched.aiAssessments?.claude?.factors.some(
        (f) => f.id === 'dirty_vps' || f.id === 'datacenter_clean',
      ),
    ).toBe(false);

    const matched = orch.updateCliLinkage('claude', {
      status: 'matched',
      browserIp: '73.158.20.5',
      cliIp: '73.158.20.5',
      checkedAt: Date.now(),
    });
    expect(
      matched.aiAssessments?.claude?.factors.some((f) => f.id === 'cli_egress_mismatch'),
    ).toBe(false);

    // 7. 清空单平台稳定性记录后，仅重置该平台历史与 ip_stability 检查项，保留其他平台
    const cleared = orch.clearPlatformStability('claude');
    expect(cleared.platformStability?.claude?.records).toHaveLength(0);
    expect(cleared.platformStability?.chatgpt?.records).toHaveLength(1);
    expect(
      cleared.aiAssessments?.claude?.checks.find((c) => c.key === 'ip_stability')?.status,
    ).toBe('unknown');

    expect(JSON.stringify(cleared.aiAssessments)).not.toMatch(/能用|露馅|真实出口/);
  });

  it('isolates unverified cross-egress platform assessment from site datacenter IP A when /api/ip/B fails', async () => {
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
      if (url.includes('/api/ip/73.158.20.5?offline=1')) {
        return new Response('upstream error', { status: 500 });
      }
      if (url.includes('/api/ip/203.0.113.16')) {
        return new Response(JSON.stringify(makeIpReport()), { status: 200 });
      }
      throw new Error(`Unexpected API URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['203.0.113.16'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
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
          traceIp: '203.0.113.16',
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
          seenIp: '203.0.113.16',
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
    const claudeAssess = finalState.aiAssessments?.claude;
    expect(claudeAssess?.evaluatedIp).toBe('73.158.20.5');
    expect(claudeAssess?.isPartial).toBe(true);
    expect(
      claudeAssess?.factors.some((f) => f.id === 'dirty_vps' || f.id === 'datacenter_clean'),
    ).toBe(false);
    expect(claudeAssess?.checks.find((c) => c.key === 'ip_reputation')?.status).toBe('unknown');
    // 本站出口同源的 ChatGPT 仍然准确计入机房/VPS 扣分
    expect(
      finalState.aiAssessments?.chatgpt?.factors.some(
        (f) => f.id === 'dirty_vps' || f.id === 'datacenter_clean',
      ),
    ).toBe(true);
  });

  it('retains delayed offline ipReport when full /api/ip/:ip fetch fails with HTTP 500', async () => {
    const offlineReport = makeIpReport({
      ip: '73.158.20.5',
      score: {
        ...makeIpReport().score,
        value: 100,
        grade: 'extremely_clean',
        label: '极度纯净',
      },
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      flags: { ...makeIpReport().flags, isDatacenter: false, cloudProvider: null },
    });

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
      if (url.includes('/api/ip/73.158.20.5?offline=1')) {
        await delay(50);
        return new Response(JSON.stringify(offlineReport), { status: 200 });
      }
      if (url.includes('/api/ip/73.158.20.5') || url.endsWith('/api/ip')) {
        return new Response('Internal Server Error', { status: 500 });
      }
      throw new Error(`Unexpected API URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare DNS', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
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
    expect(finalState.phase).toBe('complete');
    expect(finalState.ipReport).not.toBeNull();
    expect(finalState.ipReport?.ip).toBe('73.158.20.5');
    expect(finalState.ipReport?.score.value).toBe(100);
  });

  it('keeps home self, lookup, back-to-self, and rescan strictly free of AI probes while supporting AI pages and progressive egress updates', async () => {
    const storage = createMemoryStorage();
    const seenEgressProfiles: Array<string | undefined> = [];
    const intermediateProgress: number[] = [];
    const intermediateEgressIps: Array<string[]> = [];
    let aiRunnerCalls = 0;

    const cleanHomeReport = makeIpReport({
      ip: '73.158.20.5',
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      score: {
        value: 96,
        grade: 'extremely_clean',
        label: '极度纯净',
        verdict: '极净',
        insufficientEvidence: false,
        evidenceCount: 5,
        baseScore: 100,
        appliedCap: null,
        breakdown: [],
      },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/whoami')) {
        return new Response(
          JSON.stringify({
            ip: '73.158.20.5',
            version: 4,
            isPrivate: false,
            detectedVia: 'cf-connecting-ip',
            cfCountry: 'US',
            timestamp: '2026-12-10T01:00:00Z',
          } satisfies WhoamiResponse),
          { status: 200 },
        );
      }
      if (url.includes('/api/ip/73.158.20.5')) {
        return new Response(JSON.stringify(cleanHomeReport), { status: 200 });
      }
      if (url.includes('/api/ip/1.1.1.1')) {
        return new Response(JSON.stringify(makeIpReport({ ip: '1.1.1.1' })), { status: 200 });
      }
      throw new Error(`Unexpected API URL: ${url}`);
    };

    const orch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage,
      onUpdate: (s) => {
        if (s.phase !== 'complete') {
          intermediateProgress.push(s.progress);
          const eps = s.egress?.data?.endpoints.map((e) => e.id) ?? [];
          if (eps.length > 0 && s.egress?.status === 'running') {
            intermediateEgressIps.push(eps);
          }
        }
        expect(s.headline).not.toContain('平台连通性');
      },
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async (opts) => {
          seenEgressProfiles.push(opts?.egressProfile);
          const partial = evaluateEgressEndpoints([
            {
              id: 'x',
              label: 'X (Twitter)',
              category: 'global',
              group: 'social',
              ip: '73.158.20.5',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 50,
              source: 'x.com/cdn-cgi/trace',
            },
          ]);
          opts?.onProgress?.({ ...partial, status: 'running' });
          return {
            probe: partial,
            traces: { claude: null, chatgpt: null, cloudflare: null },
            domesticDirectIpv6: null,
          };
        },
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
        claude: async () => {
          aiRunnerCalls += 1;
          return {
            traceIp: '73.158.20.5',
            traceCountry: 'US',
            traceReachable: true,
            apiHttpStatus: 401,
            apiBodySnippet: '{}',
            apiError: null,
            latencyMs: 10,
          };
        },
        chatgpt: async () => {
          aiRunnerCalls += 1;
          return {
            traceIp: '73.158.20.5',
            traceCountry: 'US',
            traceReachable: true,
            apiHttpStatus: 200,
            cookieConsentRequired: false,
            unsupportedCountryFlag: false,
            apiBodySnippet: '{}',
            apiError: null,
            latencyMs: 10,
          };
        },
        gemini: async () => {
          aiRunnerCalls += 1;
          return {
            seenIp: '73.158.20.5',
            seenCountry: 'US',
            apiHttpStatus: 400,
            apiKeyInvalidSeen: true,
            locationUnsupportedSeen: false,
            apiBodySnippet: 'API_KEY_INVALID',
            apiError: null,
            latencyMs: 10,
          };
        },
      },
    });

    // 1) Home self scan
    const homeSelf = await orch.startSelfScan({ skipAi: true, egressProfile: 'home' });
    expect(homeSelf.phase).toBe('complete');
    expect(homeSelf.progress).toBe(100);
    expect(aiRunnerCalls).toBe(0);
    expect(seenEgressProfiles).toEqual(['home']);
    expect(intermediateEgressIps.length).toBeGreaterThan(0);
    expect(intermediateProgress.some((p) => p > 5 && p < 100)).toBe(true);
    expect(homeSelf.platforms).toEqual({ claude: null, chatgpt: null, gemini: null });
    expect(homeSelf.aiAssessments).toEqual({});
    expect(homeSelf.platformStability).toEqual({});
    expect(storage.getItem('ipqc:platform-history:v1')).toBeNull();
    expect(loadHistory(storage).length).toBe(1);

    // 2) Lookup mode
    const lookupState = await orch.lookupIp('1.1.1.1');
    expect(lookupState.mode).toBe('lookup');
    expect(aiRunnerCalls).toBe(0);
    expect(lookupState.platforms).toEqual({ claude: null, chatgpt: null, gemini: null });

    // 3) Back to home self scan
    const backSelf = await orch.startSelfScan({ skipAi: true, egressProfile: 'home' });
    expect(backSelf.mode).toBe('self');
    expect(aiRunnerCalls).toBe(0);
    expect(seenEgressProfiles).toEqual(['home', 'home']);

    // 4) Rescan preserves home skipAi & egressProfile options
    const rescanHome = await orch.rescan({ refresh: true });
    expect(rescanHome.phase).toBe('complete');
    expect(aiRunnerCalls).toBe(0);
    expect(seenEgressProfiles).toEqual(['home', 'home', 'home']);
    expect(rescanHome.platforms).toEqual({ claude: null, chatgpt: null, gemini: null });

    // 5) Dedicated AI page scan enables AI probes
    const aiOrch = createScanOrchestrator({
      fetchImpl: mockFetch,
      storage: createMemoryStorage(),
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async (opts) => {
          seenEgressProfiles.push(opts?.egressProfile);
          return {
            probe: evaluateEgressEndpoints([]),
            traces: { claude: null, chatgpt: null, cloudflare: null },
            domesticDirectIpv6: null,
          };
        },
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
        claude: async () => {
          aiRunnerCalls += 1;
          return {
            traceIp: '73.158.20.5',
            traceCountry: 'US',
            traceReachable: true,
            apiHttpStatus: 401,
            apiBodySnippet: '{}',
            apiError: null,
            latencyMs: 10,
          };
        },
        chatgpt: async () => {
          aiRunnerCalls += 1;
          return {
            traceIp: '73.158.20.5',
            traceCountry: 'US',
            traceReachable: true,
            apiHttpStatus: 200,
            cookieConsentRequired: false,
            unsupportedCountryFlag: false,
            apiBodySnippet: '{}',
            apiError: null,
            latencyMs: 10,
          };
        },
        gemini: async () => {
          aiRunnerCalls += 1;
          return {
            seenIp: '73.158.20.5',
            seenCountry: 'US',
            apiHttpStatus: 400,
            apiKeyInvalidSeen: true,
            locationUnsupportedSeen: false,
            apiBodySnippet: 'API_KEY_INVALID',
            apiError: null,
            latencyMs: 10,
          };
        },
      },
    });

    const dedicatedAi = await aiOrch.startSelfScan({ skipAi: false, egressProfile: 'ai' });
    expect(dedicatedAi.phase).toBe('complete');
    expect(aiRunnerCalls).toBe(3);
    expect(seenEgressProfiles[seenEgressProfiles.length - 1]).toBe('ai');
    expect(dedicatedAi.platforms.claude).not.toBeNull();
    expect(dedicatedAi.aiAssessments?.claude).toBeDefined();
  });

  it('supports lookupIp two-phase concurrent offline fallback, rejects mismatched/stale responses, and preserves offline report on 429/timeout', async () => {
    const snapshots: FullScanState[] = [];
    const fetchedUrls: string[] = [];

    // 1) 离线先于在线抵达，且在线 429 时保留离线报告并展示可重试说明（严禁回退裸 /api/ip）
    const offlineReport = makeIpReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      score: {
        ...makeIpReport().score,
        value: 82,
        grade: 'clean',
        label: '纯净',
      },
      dataFreshness: {
        offlineBuiltAt: '2026-12-10T00:00:00.000Z',
        onlineFetchedAt: null,
        onlineSource: null,
        degraded: false,
      },
    });

    const mockFetch429: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.endsWith('/api/ip')) {
        throw new Error('Must NEVER call bare /api/ip in lookupIp');
      }
      if (url.includes('/api/ip/2606%3A4700%3A4700%3A%3A1111?offline=1')) {
        await delay(5);
        return new Response(JSON.stringify(offlineReport), { status: 200 });
      }
      if (url.includes('/api/ip/2606%3A4700%3A4700%3A%3A1111')) {
        await delay(30);
        return new Response(JSON.stringify({ error: 'rate limited' }), { status: 429 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const orch1 = createScanOrchestrator({
      fetchImpl: mockFetch429,
      storage: createMemoryStorage(),
      onUpdate: (s) => snapshots.push(s),
    });

    // 传入未压缩形式 IPv6，校验能规范化比对 rep.ip === '2606:4700:4700::1111'
    const res1 = await orch1.lookupIp('2606:4700:4700:0000:0000:0000:0000:1111');
    expect(fetchedUrls.some((u) => u.endsWith('/api/ip'))).toBe(false);
    expect(snapshots.some((s) => s.phase === 'probing' && s.ipReport?.score.value === 82)).toBe(true);
    expect(res1.phase).toBe('complete');
    expect(res1.ipReport?.ip).toBe('2606:4700:4700::1111');
    expect(res1.ipReport?.score.value).toBe(82);
    expect(res1.ipReport?.dataFreshness.degraded).toBe(true);
    expect(res1.error).toContain('429');

    // 2) 若完整在线结果先抵达，绝不允许晚到的旧离线结果覆盖
    const onlineRich = makeIpReport({
      ip: '73.158.20.5',
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      score: {
        ...makeIpReport().score,
        value: 98,
        grade: 'extremely_clean',
        label: '极度纯净',
      },
      dataFreshness: {
        offlineBuiltAt: '2026-12-10T00:00:00.000Z',
        onlineFetchedAt: '2026-12-10T01:00:00.000Z',
        onlineSource: 'unbound-dnsbl',
        degraded: false,
      },
    });
    const staleOffline = makeIpReport({
      ip: '73.158.20.5',
      score: { ...makeIpReport().score, value: 66, grade: 'moderate', label: '中性' },
    });

    const mockFetchFastOnline: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/ip/73.158.20.5?offline=1')) {
        await delay(50);
        return new Response(JSON.stringify(staleOffline), { status: 200 });
      }
      if (url.includes('/api/ip/73.158.20.5')) {
        await delay(5);
        return new Response(JSON.stringify(onlineRich), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const raceSnapshots: FullScanState[] = [];
    const orch2 = createScanOrchestrator({
      fetchImpl: mockFetchFastOnline,
      storage: createMemoryStorage(),
      onUpdate: (s) => raceSnapshots.push(s),
    });

    const res2 = await orch2.lookupIp('73.158.20.5');
    await delay(60);
    expect(res2.phase).toBe('complete');
    expect(res2.ipReport?.score.value).toBe(98);
    expect(raceSnapshots.every((s) => s.ipReport === null || s.ipReport.score.value === 98)).toBe(true);

    // 3) 响应 IP 与目标 IP 不一致时必须丢弃，绝不张冠李戴
    const orch3 = createScanOrchestrator({
      fetchImpl: async () =>
        new Response(JSON.stringify(makeIpReport({ ip: '1.1.1.1' })), { status: 200 }),
      storage: createMemoryStorage(),
    });
    const mismatched = await orch3.lookupIp('8.8.8.8');
    expect(mismatched.phase).toBe('error');
    expect(mismatched.ipReport).toBeNull();
  });

  it('probes opposite-family secondary stack once in self mode without altering primary token, platform attribution, or history', async () => {
    const storage = createMemoryStorage();
    const fetchedUrls: string[] = [];

    const primaryV4 = makeIpReport({
      ip: '73.158.20.5',
      version: 4,
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      score: { ...makeIpReport().score, value: 96, grade: 'extremely_clean', label: '极度纯净' },
      feedbackToken: 'primary_tok_keep_unchanged',
      flags: { ...makeIpReport().flags, isDatacenter: false, cloudProvider: null },
    });

    const secondaryV6 = makeIpReport({
      ip: '2606:4700:4700::1111',
      version: 6,
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      score: { ...makeIpReport().score, value: 78, grade: 'moderate', label: '中性' },
      feedbackToken: 'secondary_tok_must_not_overwrite',
    });

    const orch = createScanOrchestrator({
      storage,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        fetchedUrls.push(url);
        if (url.includes('/api/whoami')) {
          return new Response(
            JSON.stringify({
              ip: '73.158.20.5',
              version: 4,
              isPrivate: false,
              detectedVia: 'cf-connecting-ip',
              cfCountry: 'US',
              timestamp: '2026-12-10T01:00:00Z',
            } satisfies WhoamiResponse),
            { status: 200 },
          );
        }
        if (url.includes('/api/ip/73.158.20.5')) {
          return new Response(JSON.stringify(primaryV4), { status: 200 });
        }
        if (url.includes('/api/ip/2606%3A4700%3A4700%3A%3A1111?offline=1')) {
          return new Response(JSON.stringify(secondaryV6), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([
            {
              id: 'ipv4',
              label: '国际 IPv4 出口',
              category: 'ipv4',
              ip: '73.158.20.5',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 50,
              source: 'ipv4.icanhazip.com',
            },
            {
              id: 'ipv6',
              label: '国际 IPv6 出口',
              category: 'ipv6',
              ip: '2606:4700:4700::1111',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 60,
              source: 'ipv6.icanhazip.com',
            },
          ]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
        claude: async () => ({
          traceIp: '73.158.20.5',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{}',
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

    const finalState = (await orch.startSelfScan({ skipAi: false, egressProfile: 'ai' })) as FullScanState & {
      secondaryStack?: { ip: string; version: number; report: IpReport | null } | null;
    };

    const v6Calls = fetchedUrls.filter((u) =>
      u.includes('/api/ip/2606%3A4700%3A4700%3A%3A1111?offline=1'),
    );
    expect(v6Calls).toHaveLength(1);
    expect(finalState.secondaryStack?.ip).toBe('2606:4700:4700::1111');
    expect(finalState.secondaryStack?.version).toBe(6);
    expect(finalState.secondaryStack?.report?.score.value).toBe(78);

    // 主报告 feedbackToken、平台归属与本地历史绝不被副栈污染
    expect(finalState.ipReport?.ip).toBe('73.158.20.5');
    expect(finalState.feedbackToken).toBe('primary_tok_keep_unchanged');
    expect(finalState.platforms.claude?.targetIp).toBe('73.158.20.5');
    const history = loadHistory(storage);
    expect(history).toHaveLength(1);
    expect(history[0].ip).toBe('73.158.20.5');
  });

  it('exposes extraEgressReports with ?offline=1, feeds secondary dirty API exit to aiAssessments.claude, and updates dual-stack CLI linkage live', async () => {
    const storage = createMemoryStorage();
    const fetchedUrls: string[] = [];

    const mainRep = makeIpReport({
      ip: '73.158.20.5',
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      score: {
        value: 100,
        grade: 'extremely_clean',
        label: '极度纯净',
        verdict: '干净',
        insufficientEvidence: false,
        evidenceCount: 5,
        baseScore: 100,
        appliedCap: null,
        breakdown: [],
        modelVersion: 'v1.6',
      },
      flags: {
        ...makeIpReport().flags,
        isDatacenter: false,
        cloudProvider: null,
      },
    });

    const claudeWebRep = makeIpReport({
      ip: '8.8.8.8',
      ipType: 'residential',
      ipTypeLabel: '住宅家宽',
      score: { ...mainRep.score, value: 98 },
      flags: { ...mainRep.flags },
    });

    const claudeApiDirtyRep = makeIpReport({
      ip: '45.76.9.9',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      score: { ...mainRep.score, value: 30, grade: 'high_risk', label: '高风险' },
      flags: {
        ...mainRep.flags,
        isDatacenter: true,
        isProxy: true,
        isAbuser: true,
        blacklistSummary: '命中代理黑名单',
      },
    });

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes('/api/whoami')) {
        const w: WhoamiResponse = {
          ip: '73.158.20.5',
          version: 4,
          isPrivate: false,
          cfCountry: 'US',
          cfColo: 'SJC',
          detectedVia: 'cf-connecting-ip',
          timestamp: '2026-12-10T01:00:00Z',
        };
        return new Response(JSON.stringify(w), { status: 200 });
      }
      if (url.includes('/api/ip/73.158.20.5')) {
        return new Response(JSON.stringify(mainRep), { status: 200 });
      }
      if (url.includes('/api/ip/8.8.8.8')) {
        return new Response(JSON.stringify(claudeWebRep), { status: 200 });
      }
      if (url.includes('/api/ip/45.76.9.9')) {
        return new Response(JSON.stringify(claudeApiDirtyRep), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const orch = createScanOrchestrator({
      storage,
      fetchImpl,
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([
            {
              id: 'ipv4',
              label: '国际 IPv4 出口',
              category: 'ipv4',
              ip: '73.158.20.5',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 10,
              source: 'site',
            },
          ]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
        claude: async () => ({
          traceIp: '8.8.8.8',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 10,
          apiTrace: {
            reachable: true,
            ip: '45.76.9.9',
            country: 'US',
            colo: 'SJC',
            httpStatus: 200,
            latencyMs: 15,
            error: null,
          },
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

    const finalState = await orch.startSelfScan({ skipAi: false, egressProfile: 'ai' });
    // 跨出口与次级 api.anthropic.com 均使用轻量 ?offline=1 请求，避免放大外部免费源配额
    expect(fetchedUrls.some((u) => u.includes('/api/ip/8.8.8.8?offline=1'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('/api/ip/45.76.9.9?offline=1'))).toBe(true);
    expect(finalState.extraEgressReports?.['8.8.8.8']?.ip).toBe('8.8.8.8');
    expect(finalState.extraEgressReports?.['45.76.9.9']?.ip).toBe('45.76.9.9');

    const resolvedClaude = resolveEffectivePlatformIpReport(
      finalState.platforms.claude,
      finalState.ipReport,
      finalState.extraEgressReports,
    );
    expect(resolvedClaude?.ip).toBe('8.8.8.8');
    expect(finalState.platforms.claude?.status).toBe('risky');
    expect(finalState.platforms.claude?.riskTone).toBe('elevated-risk');
    expect(
      finalState.aiAssessments?.claude?.factors.some((f) => f.id === 'secondary_api_ip_risk'),
    ).toBe(true);

    const updated = orch.updateCliLinkage('claude', {
      status: 'mismatch',
      browserIp: '8.8.8.8',
      cliIp: '2606:4700::1',
      egressRelation: 'dual_stack_same_asn',
    });
    expect(
      updated.aiAssessments?.claude?.factors.some((f) => f.id === 'cli_dual_stack_same_asn'),
    ).toBe(true);

    // P1-B: 主站 A 为脏出口 (45.76.9.9)，claude.ai 分流到干净出口 B (8.8.8.8)，而 api.anthropic.com 回流至 A (C === A)
    const backflowStorage = createMemoryStorage();
    const backflowOrch = createScanOrchestrator({
      storage: backflowStorage,
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/whoami')) {
          return new Response(
            JSON.stringify({
              ip: '45.76.9.9',
              version: 4,
              isPrivate: false,
              cfCountry: 'US',
              cfColo: 'SJC',
              detectedVia: 'cf-connecting-ip',
              timestamp: '2026-12-10T01:00:00Z',
            } satisfies WhoamiResponse),
            { status: 200 },
          );
        }
        if (url.includes('/api/ip/45.76.9.9')) {
          return new Response(JSON.stringify(claudeApiDirtyRep), { status: 200 });
        }
        if (url.includes('/api/ip/8.8.8.8')) {
          return new Response(JSON.stringify(claudeWebRep), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      },
      collectEnvironmentSnapshot: async () => cnBrowserSnapshot,
      collectBrowserSignals: async () => normalBrowserSignals,
      probeRunners: {
        fastPublicIpv4: async () => null,
        egress: async () => ({
          probe: evaluateEgressEndpoints([
            {
              id: 'ipv4',
              label: '国际 IPv4 出口',
              category: 'ipv4',
              ip: '45.76.9.9',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 10,
              source: 'site',
            },
          ]),
          traces: { claude: null, chatgpt: null, cloudflare: null },
          domesticDirectIpv6: null,
        }),
        webrtc: async () =>
          wrapWebRtcProbeResult({
            status: 'ok',
            leakedIps: [],
            globalStunIps: ['45.76.9.9'],
            chinaStunIps: [],
            hasDomesticLeak: false,
            hasMdnsOnly: false,
            candidates: [],
            conclusion: '正常',
            evidence: '一致',
            latencyMs: 10,
          }),
        dns: async () =>
          wrapDnsProbeResult({
            status: 'ok',
            beta: false,
            resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'fastly' }],
            hasLeak: false,
            conclusion: '正常',
            evidence: '正常',
            latencyMs: 10,
            source: 'fastly',
          }),
        claude: async () => ({
          traceIp: '8.8.8.8',
          traceCountry: 'US',
          traceReachable: true,
          apiHttpStatus: 401,
          apiBodySnippet: '{}',
          apiError: null,
          latencyMs: 10,
          apiTrace: {
            reachable: true,
            ip: '45.76.9.9',
            country: 'US',
            colo: 'SJC',
            httpStatus: 200,
            latencyMs: 15,
            error: null,
          },
        }),
        chatgpt: async () => ({
          traceIp: '45.76.9.9',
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
          seenIp: '45.76.9.9',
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

    const backflowState = await backflowOrch.startSelfScan({ skipAi: false, egressProfile: 'ai' });
    expect(backflowState.platforms.claude?.status).toBe('risky');
    expect(backflowState.platforms.claude?.riskTone).toBe('elevated-risk');
    expect(
      backflowState.aiAssessments?.claude?.factors.some((f) => f.id === 'secondary_api_ip_risk'),
    ).toBe(true);
    expect(backflowState.aiAssessments?.claude?.score).toBeLessThanOrEqual(44);
  });
});
