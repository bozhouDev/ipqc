import { describe, expect, it } from 'vitest';
import { PLATFORM_DISCLAIMER, PLATFORM_STATUS_LABELS, type IpReport } from '@/types/ipqc';
import {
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
    expect(dcVerdict.riskTone).toBe('datacenter-only');
    expect(dcVerdict.reasons[0]).toContain('仅机房属性');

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

  it('runs real probe flow and lookup-mode inferred verdicts with human-friendly copy', async () => {
    let sawAnthropicHeader = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.anthropic.com/v1/models')) {
        const headers = new Headers(init?.headers);
        sawAnthropicHeader =
          headers.get('anthropic-dangerous-direct-browser-access') === 'true';
        return new Response(
          JSON.stringify({ type: 'error', error: { type: 'authentication_error' } }),
          { status: 401 },
        );
      }
      if (url.includes('claude.ai/cdn-cgi/trace')) {
        return new Response('ip=73.158.20.5\nloc=US\ncolo=SJC\n', { status: 200 });
      }
      if (url.includes('chatgpt.com/cdn-cgi/trace')) {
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
    expect(bundle.verdicts.claude.apiDetail).toBe('已收到认证响应（地区放行）');
    expect(bundle.verdicts.chatgpt.apiDetail).toBe('地区检查接口有响应');
    expect(bundle.verdicts.gemini.apiDetail).toBe('接口已响应（测试密钥按预期被拒）');

    const lookupVerdicts = evaluatePlatformsForLookupIp(makeReport());
    expect(lookupVerdicts.claude.evidenceBasis).toBe('ip-inferred');
    expect(lookupVerdicts.claude.apiDetail).toBe('按归属地推断（未从此地址直连）');
    expect(lookupVerdicts.gemini.appSupported).toBe(true);
    expect(lookupVerdicts.gemini.apiSupported).toBe(true);
    expect(JSON.stringify(lookupVerdicts)).not.toContain('能用');
  });
});
