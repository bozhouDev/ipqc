import { describe, expect, it } from 'vitest';
import { getPlatformDisplayLabel } from '@/components/ui/theme-tokens';
import { PLATFORM_DISCLAIMER, PLATFORM_STATUS_LABELS, type IpReport } from '@/types/ipqc';
import {
  classifyNetworkAndEnvRiskReasons,
  evaluateChatGptVerdict,
  evaluateClaudeVerdict,
  evaluateGeminiVerdict,
  evaluatePlatformsForLookupIp,
  runAiPlatformProbes,
} from '../ai-platforms';
import { evaluateEnvironment, type BrowserEnvironmentSnapshot } from '../environment';

const ALLOWED_LABELS = new Set(Object.values(PLATFORM_STATUS_LABELS));

function makeReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '73.158.20.5',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-09T00:00:00.000Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-09T00:00:00.000Z',
      onlineFetchedAt: null,
      onlineSource: null,
      degraded: false,
    },
    score: {
      value: 96,
      grade: 'extremely_clean',
      label: '极度纯净',
      verdict: '干净',
      insufficientEvidence: false,
      evidenceCount: 5,
      baseScore: 100,
      appliedCap: null,
      breakdown: [],
    },
    ipType: 'residential',
    ipTypeLabel: '住宅家宽',
    ipTypeSource: 'ipverse',
    asn: { asn: 7922, org: 'Comcast', source: 'iptoasn' },
    geo: {
      primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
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
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '干净',
      source: 'ipsum',
    },
    flags: {
      isTor: false,
      isVpn: false,
      isProxy: false,
      isDatacenter: false,
      isMobile: false,
      isAbuser: false,
      isBot: false,
      isRelay: false,
      isBogon: false,
      ipsumHits: 0,
      inBitwire: false,
    },
    signals: [],
    latencyMs: 80,
    ...overrides,
  };
}

describe('ai-platforms', () => {
  it('keeps clean US residential IP accessible even with normal Chinese browser settings & domestic-STUN-only split', () => {
    const cnBrowserSnap: BrowserEnvironmentSnapshot = {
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
      flagEmoji: { supported: true, rendersAsFlagGlyph: true, note: '' },
      osFamily: 'macos',
      browserFamily: 'chrome',
    };
    const envReport = evaluateEnvironment(cnBrowserSnap, { ipCountry: 'US' });

    const claude = evaluateClaudeVerdict(
      {
        traceIp: '73.158.20.5',
        traceCountry: 'US',
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error","error":{"type":"authentication_error"}}',
        apiError: null,
        latencyMs: 740,
      },
      {
        ipReport: makeReport(),
        primarySiteIp: '73.158.20.5',
        environment: envReport,
        webrtc: {
          status: 'notice',
          leakedIps: ['198.51.100.240'],
          globalStunIps: ['73.158.20.5'],
          chinaStunIps: ['198.51.100.240'],
          hasDomesticLeak: true,
          hasMdnsOnly: false,
          candidates: [],
          conclusion: '国内 STUN 观察到另一公网地址',
          evidence: '',
          latencyMs: 200,
        },
      },
    );

    expect(claude.status).toBe('accessible');
    expect(claude.label).toBe('地区可访问');
    expect(claude.riskTone).toBe('clean');
    expect(claude.apiDetail).toBe('已收到认证响应（地区放行）');
    expect(claude.evidenceBasis).toBe('live-api');
    expect(claude.disclaimer).toBe(PLATFORM_DISCLAIMER);
    expect(ALLOWED_LABELS.has(claude.label)).toBe(true);
    expect(JSON.stringify(claude)).not.toContain('能用');
    expect(JSON.stringify(claude)).not.toContain('已在官方支持名单中查到');
  });

  it('distinguishes datacenter-only riskTone from elevated-risk (Tor/blacklist) cleanly', () => {
    const cleanDc = makeReport({
      ip: '203.0.113.16',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      flags: { ...makeReport().flags, isDatacenter: true, cloudProvider: 'IT7 Networks' },
    });
    const dcVerdict = evaluateClaudeVerdict(
      {
        traceIp: '203.0.113.16',
        traceCountry: 'US',
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        latencyMs: 750,
      },
      { ipReport: cleanDc, primarySiteIp: '203.0.113.16' },
    );

    expect(dcVerdict.status).toBe('risky');
    expect(dcVerdict.label).toBe('IP 有风险');
    expect(dcVerdict.displayLabel).toBe('接口已连通 · 机房出口');
    expect(getPlatformDisplayLabel(dcVerdict)).toBe('接口已连通 · 机房出口');
    expect(dcVerdict.riskTone).toBe('datacenter-only');
    expect(dcVerdict.reasons[0]).toContain('仅机房属性');
    expect(JSON.stringify(dcVerdict)).not.toContain('能用');

    const torReport = makeReport({
      ip: '204.8.96.141',
      score: { ...makeReport().score, value: 0, grade: 'high_risk', label: '高风险' },
      flags: { ...makeReport().flags, isTor: true, isDatacenter: true, ipsumHits: 5 },
    });
    const torVerdict = evaluateClaudeVerdict(
      {
        traceIp: '204.8.96.141',
        traceCountry: 'US',
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        latencyMs: 750,
      },
      { ipReport: torReport, primarySiteIp: '204.8.96.141' },
    );
    expect(torVerdict.status).toBe('risky');
    expect(torVerdict.riskTone).toBe('elevated-risk');
    expect(torVerdict.displayLabel).toBe('接口已连通 · 出口高风险');
    expect(getPlatformDisplayLabel(torVerdict)).toBe('接口已连通 · 出口高风险');
    expect(JSON.stringify(torVerdict)).not.toContain('能用');
  });

  it('does NOT misattribute site IP A datacenter risk onto platform independent egress IP B', () => {
    const siteDcReport = makeReport({
      ip: '203.0.113.16',
      ipType: 'datacenter',
      flags: { ...makeReport().flags, isDatacenter: true, cloudProvider: 'Vultr' },
    });

    // Claude 走了独立出口 73.158.20.5，但传入的 ipReport 是本站 A 的 -> 绝不能把 A 的机房扣到 B 头上！
    const verdict = evaluateClaudeVerdict(
      {
        traceIp: '73.158.20.5',
        traceCountry: 'US',
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        latencyMs: 700,
      },
      {
        ipReport: siteDcReport,
        primarySiteIp: '203.0.113.16',
      },
    );

    expect(verdict.targetIp).toBe('73.158.20.5');
    expect(verdict.usesDifferentEgress).toBe(true);
    expect(verdict.egressReputationVerified).toBe(false);
    expect(verdict.status).toBe('accessible');
    expect(verdict.evidence).toContain('信誉暂未核实');
  });

  it('treats generic HTTP 403 without region-restriction body on supported country as 测不到 (not unsupported)', () => {
    const generic403 = evaluateClaudeVerdict({
      traceIp: '203.0.113.16',
      traceCountry: 'US',
      traceReachable: true,
      apiHttpStatus: 403,
      apiBodySnippet: 'Cloudflare WAF challenge',
      apiError: null,
      latencyMs: 500,
    });
    expect(generic403.status).toBe('unavailable');
    expect(generic403.label).toBe('测不到');
    expect(generic403.apiProbeStatus).toBe('blocked');

    const explicitRegion403 = evaluateClaudeVerdict({
      traceIp: '203.0.113.16',
      traceCountry: 'US',
      traceReachable: true,
      apiHttpStatus: 403,
      apiBodySnippet: 'Claude is not available in your region',
      apiError: null,
      latencyMs: 500,
    });
    expect(explicitRegion403.status).toBe('unsupported');
    expect(explicitRegion403.label).toBe('地区不支持');
  });

  it('requires API_KEY_INVALID for Gemini 400 and exposes independent appSupported / apiSupported booleans', () => {
    const geminiGeneric400 = evaluateGeminiVerdict({
      seenIp: '73.158.20.5',
      seenCountry: 'US',
      apiHttpStatus: 400,
      apiKeyInvalidSeen: false,
      locationUnsupportedSeen: false,
      apiBodySnippet: '{"error":{"message":"Bad request"}}',
      apiError: null,
      latencyMs: 500,
    });
    expect(geminiGeneric400.status).toBe('unavailable');
    expect(geminiGeneric400.label).toBe('测不到');

    const geminiOk = evaluateGeminiVerdict(
      {
        seenIp: '73.158.20.5',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: true,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
        apiError: null,
        latencyMs: 650,
      },
      { ipReport: makeReport(), primarySiteIp: '73.158.20.5' },
    );
    expect(geminiOk.status).toBe('accessible');
    expect(geminiOk.apiDetail).toBe('接口已响应（测试密钥按预期被拒）');
    expect(geminiOk.appSupported).toBe(true);
    expect(geminiOk.apiSupported).toBe(true);

    const geminiBlocked = evaluateGeminiVerdict({
      seenIp: '218.102.10.5',
      seenCountry: 'HK',
      apiHttpStatus: 400,
      apiKeyInvalidSeen: false,
      locationUnsupportedSeen: true,
      apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
      apiError: null,
      latencyMs: 610,
    });
    expect(geminiBlocked.status).toBe('unsupported');
    expect(geminiBlocked.appSupported).toBe(false);
    expect(geminiBlocked.apiSupported).toBe(false);
  });

  it('runs 4-domain Claude, 3-domain ChatGPT, and Gemini probes concurrently and parses endpoints + diagnostics', async () => {
    let sawAnthropicHeader = false;
    const seenUrls = new Set<string>();
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.add(url);
      if (url.includes('api.anthropic.com/v1/models')) {
        const headers = new Headers(init?.headers);
        sawAnthropicHeader =
          headers.get('anthropic-dangerous-direct-browser-access') === 'true';
        return new Response(
          JSON.stringify({ type: 'error', error: { type: 'authentication_error' } }),
          { status: 401 },
        );
      }
      if (
        url.includes('claude.ai/cdn-cgi/trace') ||
        url.includes('api.anthropic.com/cdn-cgi/trace') ||
        url.includes('platform.claude.com/cdn-cgi/trace') ||
        url.includes('console.anthropic.com/cdn-cgi/trace') ||
        url.includes('chatgpt.com/cdn-cgi/trace') ||
        url.includes('api.openai.com/cdn-cgi/trace') ||
        url.includes('platform.openai.com/cdn-cgi/trace')
      ) {
        return new Response('ip=73.158.20.5\nloc=US\ncolo=SJC\n', { status: 200 });
      }
      if (url.includes('api.openai.com/compliance/cookie_requirements')) {
        return new Response(JSON.stringify({ cookie_consent_required: false }), { status: 200 });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            error: { code: 400, details: [{ reason: 'API_KEY_INVALID' }] },
          }),
          { status: 400 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const bundle = await runAiPlatformProbes({
      fetchImpl: mockFetch,
      riskContext: { ipReport: makeReport(), primarySiteIp: '73.158.20.5' },
    });

    expect(sawAnthropicHeader).toBe(true);
    expect(seenUrls.has('https://claude.ai/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://api.anthropic.com/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://platform.claude.com/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://console.anthropic.com/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://chatgpt.com/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://api.openai.com/cdn-cgi/trace')).toBe(true);
    expect(seenUrls.has('https://platform.openai.com/cdn-cgi/trace')).toBe(true);

    // Claude 4 endpoints
    expect(bundle.verdicts.claude.displayLabel).toBe('接口已连通 · 地区放行');
    expect(bundle.verdicts.claude.apiDetail).toBe('已收到认证响应（地区放行）');
    expect(bundle.verdicts.claude.endpoints).toHaveLength(4);
    expect(bundle.verdicts.claude.endpoints?.map((e) => e.host)).toEqual([
      'claude.ai',
      'api.anthropic.com',
      'platform.claude.com',
      'console.anthropic.com',
    ]);
    expect(bundle.verdicts.claude.endpoints?.[1].colo).toBe('SJC');
    expect(bundle.verdicts.claude.endpoints?.[1].httpStatus).toBe(401);
    expect(bundle.verdicts.claude.diagnostics?.routingConsistent).toBe(true);
    expect(bundle.verdicts.claude.diagnostics?.splitRoutingNote).toBeNull();
    expect(bundle.verdicts.claude.diagnostics?.latencyGapNote).toBeNull();

    // ChatGPT 3 endpoints
    expect(bundle.verdicts.chatgpt.displayLabel).toBe('接口已连通 · 地区放行');
    expect(bundle.verdicts.chatgpt.apiDetail).toBe('地区检查接口有响应');
    expect(bundle.verdicts.chatgpt.endpoints).toHaveLength(3);
    expect(bundle.verdicts.chatgpt.endpoints?.map((e) => e.host)).toEqual([
      'chatgpt.com',
      'api.openai.com',
      'platform.openai.com',
    ]);
    expect(bundle.verdicts.chatgpt.diagnostics?.routingConsistent).toBe(true);

    // Gemini 1 endpoint
    expect(bundle.verdicts.gemini.displayLabel).toBe('接口已连通 · 地区放行');
    expect(bundle.verdicts.gemini.apiDetail).toBe('接口已响应（测试密钥按预期被拒）');
    expect(bundle.verdicts.gemini.endpoints).toHaveLength(1);
    expect(bundle.verdicts.gemini.endpoints?.[0].host).toBe(
      'generativelanguage.googleapis.com',
    );
    expect(JSON.stringify(bundle)).not.toContain('能用');

    // Lookup-mode displayLabel across all risk tones
    const cleanLookup = evaluatePlatformsForLookupIp(makeReport());
    expect(cleanLookup.claude.evidenceBasis).toBe('ip-inferred');
    expect(cleanLookup.claude.displayLabel).toBe('地区可访问');
    expect(cleanLookup.claude.apiDetail).toBe('按归属地推断（未从此地址直连）');
    expect(cleanLookup.gemini.appSupported).toBe(true);
    expect(cleanLookup.gemini.apiSupported).toBe(true);

    const dcLookup = evaluatePlatformsForLookupIp(
      makeReport({
        ipType: 'datacenter',
        flags: { ...makeReport().flags, isDatacenter: true, cloudProvider: 'Vultr' },
      }),
    );
    expect(dcLookup.claude.displayLabel).toBe('地区可访问 · 机房段');

    const torLookup = evaluatePlatformsForLookupIp(
      makeReport({
        flags: { ...makeReport().flags, isTor: true },
      }),
    );
    expect(torLookup.claude.displayLabel).toBe('出口有高危风险');

    const hkLookup = evaluatePlatformsForLookupIp(
      makeReport({
        geo: {
          primary: { source: 'dbip', countryCode: 'HK', countryName: '中国香港' },
          sources: [],
          hasDiscrepancy: false,
        },
      }),
    );
    expect(hkLookup.claude.displayLabel).toBe('地区不支持');

    const unknownLookup = evaluatePlatformsForLookupIp(
      makeReport({
        geo: {
          primary: { source: 'dbip', countryCode: null, countryName: null },
          sources: [],
          hasDiscrepancy: false,
        },
      }),
    );
    expect(unknownLookup.claude.displayLabel).toBe('暂无法推断');

    expect(
      JSON.stringify([cleanLookup, dcLookup, torLookup, hkLookup, unknownLookup]),
    ).not.toContain('能用');
  });

  it('detects cross-domain split routing (e.g. web US vs developer console HK) and flags OAuth risk', () => {
    const verdict = evaluateClaudeVerdict(
      {
        traceIp: '203.0.113.16',
        traceCountry: 'US',
        traceColo: 'LAX',
        traceLatencyMs: 420,
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        apiLatencyMs: 680,
        apiTrace: {
          reachable: true,
          ip: '203.0.113.16',
          country: 'US',
          colo: 'LAX',
          httpStatus: 200,
          latencyMs: 390,
          error: null,
        },
        platformTrace: {
          reachable: true,
          ip: '203.198.10.22',
          country: 'HK',
          colo: 'HKG',
          httpStatus: 200,
          latencyMs: 210,
          error: null,
        },
        consoleTrace: {
          reachable: true,
          ip: '203.0.113.16',
          country: 'US',
          colo: 'LAX',
          httpStatus: 200,
          latencyMs: 440,
          error: null,
        },
        latencyMs: 680,
      },
      { ipReport: makeReport({ ip: '203.0.113.16' }), primarySiteIp: '203.0.113.16' },
    );

    expect(verdict.diagnostics?.routingConsistent).toBe(false);
    expect(verdict.diagnostics?.uniqueCountries).toEqual(['US', 'HK']);
    expect(verdict.diagnostics?.uniqueIps).toEqual(['203.0.113.16', '203.198.10.22']);
    expect(verdict.diagnostics?.splitRoutingNote).toContain('跨地区分流');
    expect(verdict.diagnostics?.splitRoutingNote).toContain('platform.claude.com');
    expect(verdict.diagnostics?.splitRoutingNote).toContain('OAuth');
    expect(verdict.endpoints?.[2].status).toBe('restricted');
    expect(JSON.stringify(verdict)).not.toContain('能用');
  });

  it('detects web-fast / API-slow latency gap and partial single-domain timeout cleanly', () => {
    const slowApiVerdict = evaluateClaudeVerdict(
      {
        traceIp: '203.0.113.16',
        traceCountry: 'US',
        traceColo: 'SJC',
        traceLatencyMs: 450,
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        apiLatencyMs: 5720,
        apiTrace: {
          reachable: true,
          ip: '203.0.113.16',
          country: 'US',
          colo: 'SJC',
          httpStatus: 200,
          latencyMs: 510,
          error: null,
        },
        platformTrace: {
          reachable: true,
          ip: '203.0.113.16',
          country: 'US',
          colo: 'SJC',
          httpStatus: 200,
          latencyMs: 490,
          error: null,
        },
        consoleTrace: {
          reachable: false,
          ip: null,
          country: null,
          colo: null,
          httpStatus: null,
          latencyMs: 4500,
          error: 'AbortError',
        },
        latencyMs: 5720,
      },
      {
        ipReport: makeReport({
          ip: '203.0.113.16',
          ipType: 'datacenter',
          flags: { ...makeReport().flags, isDatacenter: true, cloudProvider: 'IT7 Networks' },
        }),
        primarySiteIp: '203.0.113.16',
      },
    );

    expect(slowApiVerdict.displayLabel).toBe('接口已连通 · 机房出口');
    expect(slowApiVerdict.endpoints?.[1].status).toBe('slow');
    expect(slowApiVerdict.endpoints?.[3].status).toBe('error');
    expect(slowApiVerdict.diagnostics?.latencyGapNote).toContain('网页可达');
    expect(slowApiVerdict.diagnostics?.latencyGapNote).toContain('api.anthropic.com');
    expect(slowApiVerdict.diagnostics?.summary).toContain('部分域名异常');
    expect(slowApiVerdict.diagnostics?.summary).toContain('console.anthropic.com');
    expect(JSON.stringify(slowApiVerdict)).not.toContain('能用');

    // Also test ChatGPT 3x latency gap (e.g. web 400ms vs API 1800ms)
    const gptGap = evaluateChatGptVerdict({
      traceIp: '73.158.20.5',
      traceCountry: 'US',
      traceColo: 'SJC',
      traceLatencyMs: 400,
      traceReachable: true,
      apiHttpStatus: 200,
      cookieConsentRequired: false,
      unsupportedCountryFlag: false,
      apiBodySnippet: '{"cookie_consent_required":false}',
      apiError: null,
      apiLatencyMs: 1800,
      apiTrace: {
        reachable: true,
        ip: '73.158.20.5',
        country: 'US',
        colo: 'SJC',
        httpStatus: 200,
        latencyMs: 420,
        error: null,
      },
      platformTrace: {
        reachable: true,
        ip: '73.158.20.5',
        country: 'US',
        colo: 'SJC',
        httpStatus: 200,
        latencyMs: 460,
        error: null,
      },
      latencyMs: 1800,
    });
    expect(gptGap.diagnostics?.latencyGapNote).toContain('api.openai.com');
    expect(JSON.stringify(gptGap)).not.toContain('能用');
  });

  it('displays backbone labels instead of datacenter labels on backbone transit IPs for lookup and live probes', () => {
    const backboneReport = makeReport({
      ip: '129.250.35.250',
      ipType: 'business',
      ipTypeLabel: '骨干网',
      ipTypeReasonCode: 'backbone_transit',
      asn: {
        asn: 2914,
        org: 'NTT America Inc.',
        category: 'isp',
        networkRole: 'transit',
        source: 'ipverse',
      },
      flags: { ...makeReport().flags, isDatacenter: false, cloudProvider: null },
    });

    const lookupVerdicts = evaluatePlatformsForLookupIp(backboneReport);
    expect(lookupVerdicts.claude.displayLabel).toBe('地区可访问 · 骨干段');
    expect(lookupVerdicts.chatgpt.displayLabel).toBe('地区可访问 · 骨干段');
    expect(lookupVerdicts.gemini.displayLabel).toBe('地区可访问 · 骨干段');
    expect(lookupVerdicts.claude.displayLabel).not.toContain('机房');

    const liveClaude = evaluateClaudeVerdict(
      {
        traceIp: '129.250.35.250',
        traceCountry: 'US',
        traceColo: 'ORD',
        traceLatencyMs: 90,
        traceReachable: true,
        apiHttpStatus: 401,
        apiBodySnippet: '{"type":"error"}',
        apiError: null,
        apiLatencyMs: 110,
        apiTrace: {
          reachable: true,
          ip: '129.250.35.250',
          country: 'US',
          colo: 'ORD',
          httpStatus: 200,
          latencyMs: 95,
          error: null,
        },
        platformTrace: {
          reachable: true,
          ip: '129.250.35.250',
          country: 'US',
          colo: 'ORD',
          httpStatus: 200,
          latencyMs: 100,
          error: null,
        },
        consoleTrace: {
          reachable: true,
          ip: '129.250.35.250',
          country: 'US',
          colo: 'ORD',
          httpStatus: 200,
          latencyMs: 105,
          error: null,
        },
        latencyMs: 150,
      },
      {
        ipReport: backboneReport,
        primarySiteIp: '129.250.35.250',
      },
    );
    expect(liveClaude.displayLabel).toBe('接口已连通 · 骨干出口');
    expect(liveClaude.displayLabel).not.toContain('机房');
  });

  it('syncs classifyNetworkAndEnvRiskReasons with resolveDnsblZoneRules and WARP/residential proxy/abuser flags', () => {
    const pblOnly = classifyNetworkAndEnvRiskReasons({
      ipReport: makeReport({
        flags: {
          ...makeReport().flags,
          isAbuser: false,
          effectiveDnsblHits: ['Spamhaus ZEN'],
        },
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            code: '127.0.0.10',
            codes: ['127.0.0.10'],
          },
        ],
      }),
    });
    expect(pblOnly.elevated).toEqual([]);

    const warpReport = classifyNetworkAndEnvRiskReasons({
      ipReport: makeReport({
        flags: {
          ...makeReport().flags,
          isWarp: true,
          isAbuser: true,
          ipsumHits: 1,
        },
      }),
    });
    expect(warpReport.elevated.some((msg) => msg.includes('WARP'))).toBe(true);
    expect(warpReport.elevated.some((msg) => msg.includes('黑名单'))).toBe(true);

    const resProxyReport = classifyNetworkAndEnvRiskReasons({
      ipReport: makeReport({
        flags: {
          ...makeReport().flags,
          isResidentialProxy: true,
        },
      }),
    });
    expect(resProxyReport.elevated.some((msg) => msg.includes('住宅代理'))).toBe(true);
  });

  it('infers Gemini API split routing (risky + apiSupported=true) instead of hard unsupported when main site is HK/CN but live API returns API_KEY_INVALID', () => {
    const geminiSplit = evaluateGeminiVerdict({
      seenIp: '218.102.10.5',
      seenCountry: 'HK',
      apiHttpStatus: 400,
      apiKeyInvalidSeen: true,
      locationUnsupportedSeen: false,
      apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
      apiError: null,
      latencyMs: 320,
    });
    expect(geminiSplit.status).toBe('risky');
    expect(geminiSplit.riskTone).toBe('elevated-risk');
    expect(geminiSplit.apiSupported).toBe(true);
    expect(geminiSplit.appSupported).toBe(false);
    expect(geminiSplit.usesDifferentEgress).toBe(true);
    expect(geminiSplit.egressReputationVerified).toBe(false);
  });
});
