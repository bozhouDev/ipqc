import { describe, expect, it } from 'vitest';
import {
  compareLanguageAlignment,
  compareTimezoneAlignment,
  resolvePlatformLocaleAlignment,
} from '@/lib/probes/locale-alignment';
import {
  AI_RISK_DISCLAIMER,
  AI_RISK_PLATFORM_WEIGHTS,
  AI_RISK_RULE_GROUPS,
  AI_RISK_TIERS,
  evaluateAiEnvironmentRisk,
  resolveAiRiskTier,
  type AiRiskEvaluationInput,
} from '@/lib/scoring';
import { subleasedHostingRule } from '@/lib/scoring/ai-risk-rules';
import {
  PLATFORM_DISCLAIMER,
  type BrowserAuthenticitySignals,
  type DnsLeakReport,
  type EgressReport,
  type EnvironmentReport,
  type IpReport,
  type LanguageAlignmentResult,
  type PlatformStabilitySummary,
  type PlatformVerdict,
  type TimezoneAlignmentResult,
  type WebRtcReport,
} from '@/types/ipqc';

const FORBIDDEN_COPY_RE = /能用|露馅|真实出口/;
const FORBIDDEN_PROXY_TOOL_RE =
  /\b(?:clash|surge|shadowrocket|mihomo|v2ray|sing-box|xray|shadowsocks|quantumult|loon|stash|v2rayn|nekoray)\b/i;

function makeIpReport(overrides: Partial<IpReport> = {}): IpReport {
  return {
    ip: '73.158.20.5',
    version: 4,
    isPrivate: false,
    queriedAt: '2026-12-09T01:00:00Z',
    cacheStatus: 'miss',
    dataFreshness: {
      offlineBuiltAt: '2026-12-09T00:00:00Z',
      onlineFetchedAt: null,
      onlineSource: null,
      degraded: false,
    },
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
    ipType: 'residential',
    ipTypeLabel: '住宅家宽',
    ipTypeSource: 'ipverse',
    asn: {
      asn: 7922,
      org: 'Comcast Cable Communications, LLC',
      country: 'US',
      source: 'origin-asn',
    },
    geo: {
      primary: {
        source: 'DB-IP Lite',
        countryCode: 'US',
        countryName: '美国',
        city: 'San Jose',
        timezone: 'America/Los_Angeles',
      },
      sources: [],
      sourceCount: 2,
      discrepancyLevel: 'none',
      hasDiscrepancy: false,
    },
    nativeCheck: {
      status: 'native',
      label: '疑似原生',
      registeredCountry: 'US',
      locatedCountry: 'US',
      note: '登记国与定位国一致不等于一定原生',
      source: 'RIR',
    },
    neighbor: {
      cidr24: '73.158.20.0/24',
      flaggedCount: 0,
      highConfidenceCount: 0,
      ratio: 0,
      level: 'clean',
      summary: '同网段未见黑名单邻居',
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
      inSpamhausDrop: false,
      inAsnDrop: false,
      isBotProxy: false,
      effectiveDnsblHits: [],
      abuserScore: 0,
    },
    signals: [],
    latencyMs: 20,
    ...overrides,
  };
}

function makeCleanVerdict(
  platform: 'claude' | 'chatgpt' | 'gemini',
  overrides: Partial<PlatformVerdict> = {},
): PlatformVerdict {
  return {
    platform,
    name: platform === 'claude' ? 'Claude' : platform === 'chatgpt' ? 'ChatGPT' : 'Gemini',
    status: 'accessible',
    label: '地区可访问',
    disclaimer: PLATFORM_DISCLAIMER,
    targetIp: '73.158.20.5',
    seenIp: '73.158.20.5',
    seenCountry: 'US',
    inSupportedList: true,
    appSupported: platform === 'gemini' ? true : undefined,
    apiSupported: platform === 'gemini' ? true : undefined,
    snapshotDate: '2026-12-09',
    apiProbeStatus: 'pass',
    apiHttpStatus: platform === 'claude' ? 401 : 200,
    diagnostics: {
      routingConsistent: true,
      uniqueCountries: ['US'],
      uniqueIps: ['73.158.20.5'],
      splitRoutingNote: null,
      latencyGapNote: null,
      summary: '核心域名出口一致（美国）',
    },
    reasons: [],
    evidence: '实测接口地区放行',
    source: 'live',
    latencyMs: 180,
    ...overrides,
  };
}

function makeCleanEgress(overrides: Partial<EgressReport> = {}): EgressReport {
  return {
    ipv4: '73.158.20.5',
    ipv6: null,
    hasIpv6: false,
    chinaIp: null,
    endpoints: [],
    splitRoutingDetected: false,
    uniqueIps: ['73.158.20.5'],
    summary: '已测站点出口一致',
    ...overrides,
  };
}

function makeCleanWebRtc(overrides: Partial<WebRtcReport> = {}): WebRtcReport {
  return {
    status: 'ok',
    leakedIps: [],
    globalStunIps: [],
    chinaStunIps: [],
    hasDomesticLeak: false,
    hasMdnsOnly: true,
    candidates: [],
    conclusion: '未观察到额外公网地址（mDNS 保护）',
    evidence: '',
    latencyMs: 120,
    ...overrides,
  };
}

function makeCleanDns(overrides: Partial<DnsLeakReport> = {}): DnsLeakReport {
  return {
    status: 'ok',
    beta: false,
    resolvers: [{ ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'doh' }],
    hasLeak: false,
    conclusion: 'DNS 位于美国（Cloudflare 公共解析）',
    evidence: '',
    source: 'dns-probe',
    latencyMs: 150,
    ...overrides,
  };
}

function makeCleanBrowserSignals(
  overrides: Partial<BrowserAuthenticitySignals> = {},
): BrowserAuthenticitySignals {
  return {
    geolocationPermission: 'prompt',
    webdriver: false,
    headlessHints: [],
    platformConsistency: 'consistent',
    platformMismatchDetail: null,
    osLabel: 'macOS',
    browserLabel: 'Chrome 132',
    cookieEnabled: true,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    webglRenderer: 'Apple M2',
    canvasHash: 'a1b2c3d4',
    webglHash: 'e5f60718',
    ...overrides,
  };
}

function makeCleanEnv(overrides: Partial<EnvironmentReport> = {}): EnvironmentReport {
  return {
    status: 'ok',
    consistencyScore: 100,
    chineseTraceLevel: 'none',
    headline: '未发现明显内部矛盾',
    items: [
      {
        id: 'utc_offset',
        name: '时区偏移自洽',
        status: 'normal',
        weight: 20,
        detectedValue: 'UTC-8',
        evidence: 'Date 与 Intl 一致',
        source: 'browser',
      },
    ],
    suggestions: [],
    latencyMs: 10,
    ...overrides,
  };
}

function makeStableHistory(
  platform: 'claude' | 'chatgpt' | 'gemini',
  overrides: Partial<PlatformStabilitySummary> = {},
): PlatformStabilitySummary {
  return {
    platform,
    records: [
      {
        ip: '73.158.20.5',
        countryCode: 'US',
        countryName: '美国',
        ipType: 'residential',
        asn: 7922,
        firstSeenAt: 1_700_000_000_000,
        lastSeenAt: 1_700_100_000_000,
        hits: 3,
      },
    ],
    uniqueIps7d: 1,
    uniqueCountries7d: 1,
    hoppingRisk: 'none',
    summary: '近 7 日出口地址稳定（1 个出口 IP，归属美国）。',
    ...overrides,
  };
}

function makeAlignedTz(): TimezoneAlignmentResult {
  return {
    status: 'aligned',
    browserTimezone: 'America/Los_Angeles',
    exitTimezone: 'America/Los_Angeles',
    browserOffsetMinutes: -480,
    exitOffsetMinutes: -480,
    offsetDiffMinutes: 0,
    isChinaMainlandTimezone: false,
    summary: '浏览器时区与出口时区完全一致',
    recommendation: null,
  };
}

function makeAlignedLang(): LanguageAlignmentResult {
  return {
    status: 'aligned',
    primaryLanguage: 'en-US',
    expectedLanguages: ['en', 'es'],
    exitCountry: 'US',
    isChinesePrimary: false,
    summary: '浏览器首选语言与出口地区一致',
    recommendation: null,
  };
}

function makeFullCleanInput(
  platform: 'claude' | 'chatgpt' | 'gemini',
  overrides: Partial<AiRiskEvaluationInput> = {},
): AiRiskEvaluationInput {
  return {
    platform,
    mode: 'self',
    ipReport: makeIpReport(),
    verdict: makeCleanVerdict(platform),
    egress: makeCleanEgress(),
    webrtc: makeCleanWebRtc(),
    dns: makeCleanDns(),
    environment: makeCleanEnv(),
    timezoneAlignment: makeAlignedTz(),
    languageAlignment: makeAlignedLang(),
    browserSignals: makeCleanBrowserSignals(),
    cliLinkage: { status: 'matched', browserIp: '73.158.20.5', cliIp: '73.158.20.5' },
    platformStability: makeStableHistory(platform),
    ...overrides,
  };
}

describe('AI environment & ban-risk scoring rules & tiers', () => {
  it('defines all 5 contiguous tiers covering 0-100 and per-platform rule groups', () => {
    expect(AI_RISK_TIERS).toHaveLength(5);
    expect(resolveAiRiskTier(100).tier).toBe('minimal');
    expect(resolveAiRiskTier(86).tier).toBe('minimal');
    expect(resolveAiRiskTier(85).tier).toBe('low');
    expect(resolveAiRiskTier(70).tier).toBe('low');
    expect(resolveAiRiskTier(69).tier).toBe('elevated');
    expect(resolveAiRiskTier(50).tier).toBe('elevated');
    expect(resolveAiRiskTier(49).tier).toBe('high');
    expect(resolveAiRiskTier(25).tier).toBe('high');
    expect(resolveAiRiskTier(24).tier).toBe('critical');
    expect(resolveAiRiskTier(0).tier).toBe('critical');

    expect(AI_RISK_RULE_GROUPS.map((g) => g.platform)).toEqual([
      'claude',
      'chatgpt',
      'gemini',
    ]);
    for (const group of AI_RISK_RULE_GROUPS) {
      expect(group.rules.length).toBeGreaterThanOrEqual(10);
    }
    expect(
      AI_RISK_RULE_GROUPS.find((g) => g.platform === 'gemini')?.rules.some(
        (r) => r.id === 'region_single_track_unsupported',
      ),
    ).toBe(true);
  });

  it.each(['claude', 'chatgpt', 'gemini'] as const)('keeps independent risk checks on %s backbone exits', (platform) => {
    const ipReport = makeIpReport({
      ipType: 'business', ipTypeReasonCode: 'backbone_transit', ipTypeLabel: '骨干网',
      score: { ...makeIpReport().score, value: 94 },
    });
    const input = makeFullCleanInput(platform, { ipReport });
    const clean = evaluateAiEnvironmentRisk(input);
    expect(clean).toMatchObject({ score: 94, tier: 'minimal', hardCapApplied: null });
    expect(clean.priorityActions.some((a) => a.id === 'ai_backbone_transit')).toBe(false);

    const flagged = evaluateAiEnvironmentRisk({
      ...input, ipReport: { ...ipReport, flags: { ...ipReport.flags, ipsumHits: 4 } },
    });
    expect(flagged.hardCapApplied?.cap).toBe(platform === 'gemini' ? 36 : 34);
    expect(flagged.checks.find((check) => check.key === 'ip_reputation')?.status).toBe('fail');
    const polluted = evaluateAiEnvironmentRisk({
      ...input, ipReport: { ...ipReport, flags: { ...ipReport.flags, abuserScore: 0.08 } },
    });
    expect(polluted.score).toBeLessThan(94);
    expect(polluted.checks.find((check) => check.key === 'ip_reputation')?.status).toBe('warn');
  });

  it('scores a fully clean residential environment at 100 (minimal risk) across all 3 platforms', () => {
    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const res = evaluateAiEnvironmentRisk(makeFullCleanInput(platform));
      expect(res.score).toBe(100);
      expect(res.riskIndex).toBe(0);
      expect(res.tier).toBe('minimal');
      expect(res.tierLabel).toBe('环境自然');
      expect(res.banLikelihoodLabel).toBe('极低风控风险');
      expect(res.hardCapApplied).toBeNull();
      expect(res.priorityActions).toHaveLength(0);
      expect(res.isPartial).toBe(false);
      expect(res.checks).toHaveLength(9);
      expect(res.checks.every((c) => c.status === 'pass')).toBe(true);
      expect(res.disclaimer).toBe(AI_RISK_DISCLAIMER);
    }
  });

  it('NEVER marks normal Chinese OS + clean residential US IP as red/high risk (scores ~82-93 minimal/low)', () => {
    const cnTzMismatch: TimezoneAlignmentResult = {
      status: 'mismatch',
      browserTimezone: 'Asia/Shanghai',
      exitTimezone: 'America/Los_Angeles',
      browserOffsetMinutes: 480,
      exitOffsetMinutes: -480,
      offsetDiffMinutes: 960,
      isChinaMainlandTimezone: true,
      summary: '浏览器时区 Asia/Shanghai 与出口时区 America/Los_Angeles 相差 16 小时',
      recommendation: '建议浏览器时区与出口所在时区 America/Los_Angeles 保持一致',
    };
    const cnLangMismatch: LanguageAlignmentResult = {
      status: 'mismatch',
      primaryLanguage: 'zh-CN',
      expectedLanguages: ['en', 'es'],
      exitCountry: 'US',
      isChinesePrimary: true,
      summary: '首选语言为 zh-CN，出口地区常见语言为 en / es',
      recommendation: null,
    };
    const chinaStunOnlyWebRtc = makeCleanWebRtc({
      status: 'notice',
      chinaStunIps: ['198.51.100.240'],
      hasDomesticLeak: true,
      hasMdnsOnly: false,
      conclusion: '仅国内 STUN 观察到直连地址',
    });

    const claudeRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        timezoneAlignment: cnTzMismatch,
        languageAlignment: cnLangMismatch,
        webrtc: chinaStunOnlyWebRtc,
      }),
    );

    // 100 - 3 (tz) - 2 (lang) + 0 (China STUN notice) = 95 -> minimal (环境自然)
    expect(claudeRes.score).toBe(95);
    expect(['minimal', 'low']).toContain(claudeRes.tier);
    expect(claudeRes.hardCapApplied).toBeNull();
    expect(claudeRes.priorityActions).toHaveLength(0);
    expect(claudeRes.checks.find((c) => c.key === 'webrtc_leak')?.status).toBe('notice');
    expect(claudeRes.checks.find((c) => c.key === 'locale_timezone')?.status).toBe('notice');

    // Even with active international IPv6 (-6) -> 89 (minimal)
    const claudeWithIpv6 = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        timezoneAlignment: cnTzMismatch,
        languageAlignment: cnLangMismatch,
        webrtc: chinaStunOnlyWebRtc,
        egress: makeCleanEgress({ hasIpv6: true, ipv6: '2601:646:8000::1' }),
      }),
    );
    expect(claudeWithIpv6.score).toBe(89);
    expect(claudeWithIpv6.tier).toBe('minimal');

    // ChatGPT & Gemini stay >= 90
    const gptRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('chatgpt', {
        timezoneAlignment: cnTzMismatch,
        languageAlignment: cnLangMismatch,
        webrtc: chinaStunOnlyWebRtc,
      }),
    );
    expect(gptRes.score).toBe(96);
    expect(gptRes.tier).toBe('minimal');

    const geminiRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', {
        timezoneAlignment: cnTzMismatch,
        languageAlignment: cnLangMismatch,
        webrtc: chinaStunOnlyWebRtc,
      }),
    );
    expect(geminiRes.score).toBe(96);
    expect(geminiRes.tier).toBe('minimal');
  });

  it('enforces platform-specific unsupported region hard caps (Claude <=12, ChatGPT <=15, Gemini dual-track)', () => {
    const cnReport = makeIpReport({
      ip: '218.2.2.2',
      geo: {
        primary: {
          source: 'DB-IP Lite',
          countryCode: 'CN',
          countryName: '中国',
          timezone: 'Asia/Shanghai',
        },
        sources: [],
        discrepancyLevel: 'none',
        hasDiscrepancy: false,
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'CN',
        locatedCountry: 'CN',
        note: '',
        source: 'RIR',
      },
    });

    const claudeCn = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: cnReport,
        verdict: makeCleanVerdict('claude', {
          status: 'unsupported',
          label: '地区不支持',
          seenCountry: 'CN',
          inSupportedList: false,
          apiProbeStatus: 'restricted',
        }),
      }),
    );
    expect(claudeCn.score).toBeLessThanOrEqual(12);
    expect(claudeCn.tier).toBe('critical');
    expect(claudeCn.hardCapApplied?.cap).toBe(12);
    expect(claudeCn.checks.find((c) => c.key === 'region')?.status).toBe('fail');

    const gptCn = evaluateAiEnvironmentRisk(
      makeFullCleanInput('chatgpt', {
        ipReport: cnReport,
        verdict: makeCleanVerdict('chatgpt', {
          status: 'unsupported',
          label: '地区不支持',
          seenCountry: 'HK',
          inSupportedList: false,
          apiProbeStatus: 'restricted',
        }),
      }),
    );
    expect(gptCn.score).toBeLessThanOrEqual(15);
    expect(gptCn.tier).toBe('critical');
    expect(gptCn.hardCapApplied?.cap).toBe(15);

    const geminiBothUnsupported = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', {
        ipReport: cnReport,
        verdict: makeCleanVerdict('gemini', {
          status: 'unsupported',
          label: '地区不支持',
          seenCountry: 'CN',
          appSupported: false,
          apiSupported: false,
          inSupportedList: false,
        }),
      }),
    );
    expect(geminiBothUnsupported.score).toBeLessThanOrEqual(12);
    expect(geminiBothUnsupported.tier).toBe('critical');

    const geminiSingleTrack = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', {
        verdict: makeCleanVerdict('gemini', {
          status: 'accessible',
          seenCountry: 'CF',
          appSupported: true,
          apiSupported: false,
          inSupportedList: false,
        }),
      }),
    );
    expect(geminiSingleTrack.score).toBe(55);
    expect(geminiSingleTrack.tier).toBe('elevated');
    expect(geminiSingleTrack.hardCapApplied?.cap).toBe(55);
    expect(geminiSingleTrack.checks.find((c) => c.key === 'region')?.status).toBe('warn');
  });

  it('differentiates IP reputation weights across Claude, ChatGPT, and Gemini', () => {
    // 1. Tor exit & Spamhaus DROP -> <= 20 critical
    const torReport = makeIpReport({
      flags: { ...makeIpReport().flags, isTor: true },
    });
    const claudeTor = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: torReport }),
    );
    expect(claudeTor.score).toBeLessThanOrEqual(20);
    expect(claudeTor.tier).toBe('critical');
    expect(claudeTor.hardCapApplied?.cap).toBe(20);

    // 2. Active blacklist -> Claude <= 34
    const blReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        ipsumHits: 5,
        inBitwire: true,
        blacklistSummary: '命中 IPsum 5 源 · Bitwire 出站',
      },
    });
    const claudeBl = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: blReport }),
    );
    expect(claudeBl.score).toBeLessThanOrEqual(34);
    expect(claudeBl.tier).toBe('high');
    expect(claudeBl.hardCapApplied?.cap).toBe(34);

    // 3. Clean AWS Cloud DC: ChatGPT (<=64) stricter than Claude (<=68) & Gemini (<=70)
    const awsReport = makeIpReport({
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      asn: { asn: 16509, org: 'Amazon.com, Inc.', country: 'US', source: 'origin-asn' },
      flags: { ...makeIpReport().flags, isDatacenter: true, cloudProvider: 'AWS' },
    });
    const claudeDc = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: awsReport }),
    );
    const gptDc = evaluateAiEnvironmentRisk(
      makeFullCleanInput('chatgpt', { ipReport: awsReport }),
    );
    const geminiDc = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', { ipReport: awsReport }),
    );
    expect(claudeDc.score).toBe(82);
    expect(gptDc.score).toBe(78);
    expect(geminiDc.score).toBe(84);
    expect(gptDc.score).toBeLessThan(claudeDc.score);

    // 4. Dirty VPS (Vultr AS20473) + heavy neighbor + ASN pollution: still drops to high risk (<=48)
    const dirtyVpsReport = makeIpReport({
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      asn: { asn: 20473, org: 'The Constant Company, LLC', country: 'US', source: 'origin-asn' },
      neighbor: {
        cidr24: '45.32.10.0/24',
        flaggedCount: 30,
        highConfidenceCount: 15,
        ratio: 0.12,
        level: 'heavy',
        summary: '同段 30 个异常邻居',
        source: 'ipsum',
      },
      flags: {
        ...makeIpReport().flags,
        isDatacenter: true,
        cloudProvider: 'Vultr',
        abuserScore: 0.08,
      },
    });
    const claudeDirty = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: dirtyVpsReport }),
    );
    const gptDirty = evaluateAiEnvironmentRisk(
      makeFullCleanInput('chatgpt', { ipReport: dirtyVpsReport }),
    );
    expect(claudeDirty.score).toBeLessThanOrEqual(48);
    expect(gptDirty.score).toBeLessThan(claudeDirty.score);
  });

  it('weights Gemini heaviest on IPv6 dual-stack mismatch, Broadcast IP, and multi-DB geo country discrepancy', () => {
    const broadcastAndGeoSplit = makeIpReport({
      nativeCheck: {
        status: 'broadcast',
        label: '广播 IP',
        registeredCountry: 'HK',
        locatedCountry: 'US',
        note: '跨区广播',
        source: 'RIR',
      },
      geo: {
        ...makeIpReport().geo,
        discrepancyLevel: 'country',
        hasDiscrepancy: true,
        discrepancyNote: '不同地理库国家定位分歧（美国 vs 香港）',
      },
    });

    const claudeBcast = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: broadcastAndGeoSplit }),
    );
    const geminiBcast = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', { ipReport: broadcastAndGeoSplit }),
    );
    // Claude: -2 -6 = 92; Gemini: -12 -12 = 76 capped at <= 64!
    expect(claudeBcast.score).toBe(92);
    expect(geminiBcast.score).toBe(64);
    expect(geminiBcast.hardCapApplied?.cap).toBe(64);

    // IPv6 cross-country mismatch (CN ISP IPv6 prefix while US IPv4)
    const cnIpv6Egress = makeCleanEgress({
      hasIpv6: true,
      ipv6: '240e:390:1234::1',
      endpoints: [
        {
          id: 'ipv6-cf',
          label: 'IPv6',
          category: 'ipv6',
          ip: '240e:390:1234::1',
          country: 'CN',
          reachable: true,
          status: 'ok',
          latencyMs: 60,
          source: 'cf',
        },
      ],
    });
    const claudeV6 = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { egress: cnIpv6Egress }),
    );
    const gptV6 = evaluateAiEnvironmentRisk(
      makeFullCleanInput('chatgpt', { egress: cnIpv6Egress }),
    );
    const geminiV6 = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', { egress: cnIpv6Egress }),
    );
    expect(geminiV6.score).toBe(48);
    expect(claudeV6.score).toBe(52);
    expect(gptV6.score).toBe(58);
    expect(geminiV6.score).toBeLessThan(claudeV6.score);
    expect(claudeV6.score).toBeLessThan(gptV6.score);
  });

  it('penalizes DNS leak, Global WebRTC leak, split routing, CLI mismatch, browser contradictions, and DC IP hopping', () => {
    // DNS leak to CN
    const dnsLeak = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        dns: makeCleanDns({
          status: 'critical',
          hasLeak: true,
          resolvers: [{ ip: '223.5.5.5', country: 'CN', isp: 'AliDNS', source: 'doh' }],
          conclusion: 'DNS 解析经过中国大陆服务器',
        }),
      }),
    );
    expect(dnsLeak.score).toBeLessThanOrEqual(42);
    expect(dnsLeak.hardCapApplied?.cap).toBe(42);
    expect(dnsLeak.checks.find((c) => c.key === 'dns_leak')?.status).toBe('fail');

    // Global WebRTC leak
    const webrtcLeak = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'critical',
          globalStunIps: ['198.51.100.77'],
          leakedIps: ['198.51.100.77'],
          hasMdnsOnly: false,
          conclusion: '国外 STUN 观察到非主出口公网地址',
        }),
      }),
    );
    expect(webrtcLeak.score).toBeLessThanOrEqual(44);
    expect(webrtcLeak.hardCapApplied?.cap).toBe(44);
    expect(webrtcLeak.checks.find((c) => c.key === 'webrtc_leak')?.status).toBe('fail');

    // Multi-domain split routing + CLI mismatch
    const splitAndCli = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        verdict: makeCleanVerdict('claude', {
          diagnostics: {
            routingConsistent: false,
            uniqueCountries: ['US', 'JP'],
            uniqueIps: ['73.158.20.5', '153.120.1.2'],
            splitRoutingNote: '检测到跨地区分流',
            latencyGapNote: null,
            summary: '跨地区分流',
          },
        }),
        cliLinkage: { status: 'mismatch', browserIp: '73.158.20.5', cliIp: '153.120.1.2' },
      }),
    );
    expect(splitAndCli.score).toBeLessThanOrEqual(48);
    expect(splitAndCli.checks.find((c) => c.key === 'routing_parity')?.status).toBe('fail');
    expect(splitAndCli.factors.some((f) => f.id === 'split_routing_cross_country')).toBe(true);
    expect(splitAndCli.factors.some((f) => f.id === 'cli_egress_mismatch')).toBe(true);

    // Browser contradictions: Date vs Intl + webdriver + UA mismatch + geolocation granted
    const browserBad = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        environment: makeCleanEnv({
          items: [
            {
              id: 'utc_offset',
              name: '时区偏移自洽',
              status: 'severe',
              weight: 20,
              detectedValue: 'Date UTC+8 vs Intl UTC-8',
              evidence: '时钟冲突',
              source: 'browser',
            },
          ],
        }),
        browserSignals: makeCleanBrowserSignals({
          webdriver: true,
          headlessHints: ['HeadlessChrome'],
          platformConsistency: 'mismatch',
          platformMismatchDetail: 'UA 声明 Windows，但 navigator.platform 为 MacIntel',
          geolocationPermission: 'granted',
        }),
      }),
    );
    expect(browserBad.score).toBeLessThanOrEqual(46);
    expect(browserBad.hardCapApplied?.cap).toBe(46);
    expect(browserBad.checks.find((c) => c.key === 'browser_integrity')?.status).toBe('fail');
    expect(browserBad.factors.map((f) => f.id)).toEqual(
      expect.arrayContaining([
        'clock_contradiction',
        'webdriver_or_headless',
        'platform_consistency_mismatch',
        'geolocation_granted',
      ]),
    );

    // High IP hopping
    const hopping = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        platformStability: makeStableHistory('claude', {
          uniqueIps7d: 5,
          uniqueCountries7d: 3,
          hoppingRisk: 'high',
          summary: '近 7 日在 3 个国家间切换 5 个出口 IP',
        }),
      }),
    );
    expect(hopping.score).toBeLessThanOrEqual(52);
    expect(hopping.hardCapApplied?.cap).toBe(52);
    expect(hopping.checks.find((c) => c.key === 'ip_stability')?.status).toBe('fail');
  });

  it('guards against cross-egress misattribution when platform uses an unverified independent exit IP', () => {
    const blacklistedSiteReport = makeIpReport({
      ip: '198.51.100.10',
      flags: { ...makeIpReport().flags, isTor: true, ipsumHits: 8 },
    });

    const res = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: blacklistedSiteReport,
        verdict: makeCleanVerdict('claude', {
          targetIp: '73.158.20.5',
          seenIp: '73.158.20.5',
          seenCountry: 'US',
          usesDifferentEgress: true,
          egressReputationVerified: false,
        }),
      }),
    );

    expect(res.evaluatedIp).toBe('73.158.20.5');
    expect(res.isPartial).toBe(true);
    expect(res.factors.some((f) => f.id === 'tor_exit')).toBe(false);
    expect(res.checks.find((c) => c.key === 'ip_reputation')?.status).toBe('unknown');
  });

  it('handles lookup mode cleanly: zero browser penalties, all local checks marked unknown, isPartial=true', () => {
    const lookupRes = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: makeIpReport(),
      verdict: makeCleanVerdict('claude', { evidenceBasis: 'ip-inferred' }),
      // Even if browser-local data were passed in lookup mode, it MUST be ignored!
      dns: makeCleanDns({ status: 'critical', hasLeak: true }),
      webrtc: makeCleanWebRtc({ status: 'critical' }),
      browserSignals: makeCleanBrowserSignals({ webdriver: true }),
      platformStability: makeStableHistory('claude', { hoppingRisk: 'high', uniqueIps7d: 6 }),
    });

    expect(lookupRes.mode).toBe('lookup');
    expect(lookupRes.isPartial).toBe(true);
    expect(lookupRes.score).toBe(100);
    expect(lookupRes.tier).toBe('minimal');

    const localKeys = [
      'routing_parity',
      'dns_leak',
      'webrtc_leak',
      'ipv6_stack',
      'locale_timezone',
      'browser_integrity',
      'ip_stability',
    ] as const;

    for (const key of localKeys) {
      const item = lookupRes.checks.find((c) => c.key === key);
      expect(item?.status).toBe('unknown');
      expect(item?.currentValue).toBe('查询指定 IP 未测本机');
    }
  });

  it('strictly obeys copy guardrails: zero forbidden words or proxy client names anywhere', () => {
    const corpus: string[] = [
      AI_RISK_DISCLAIMER,
      ...AI_RISK_TIERS.flatMap((t) => [t.label, t.banLikelihoodLabel, t.description]),
      ...AI_RISK_RULE_GROUPS.flatMap((g) => [
        g.focusSummary,
        ...g.rules.flatMap((r) => [r.signal, r.reason, r.delta, r.cap]),
      ]),
      ...Object.values(AI_RISK_PLATFORM_WEIGHTS).map((w) => w.focusSummary),
    ];

    const scenarios: AiRiskEvaluationInput[] = [
      makeFullCleanInput('claude'),
      makeFullCleanInput('chatgpt'),
      makeFullCleanInput('gemini'),
      makeFullCleanInput('claude', {
        ipReport: makeIpReport({
          flags: {
            ...makeIpReport().flags,
            isTor: true,
            isVpn: true,
            inSpamhausDrop: true,
            ipsumHits: 6,
            blacklistSummary: '命中 IPsum 6 源',
          },
          nativeCheck: {
            status: 'broadcast',
            label: '广播 IP',
            registeredCountry: 'CN',
            locatedCountry: 'US',
            note: '',
            source: 'RIR',
          },
        }),
        verdict: makeCleanVerdict('claude', {
          status: 'unsupported',
          inSupportedList: false,
          seenCountry: 'CN',
        }),
        dns: makeCleanDns({ status: 'critical', hasLeak: true }),
        webrtc: makeCleanWebRtc({ status: 'critical' }),
        egress: makeCleanEgress({ hasIpv6: true, ipv6: '240e:390::1' }),
        browserSignals: makeCleanBrowserSignals({
          webdriver: true,
          platformConsistency: 'mismatch',
          geolocationPermission: 'granted',
        }),
        cliLinkage: { status: 'mismatch', browserIp: '1.1.1.1', cliIp: '2.2.2.2' },
        platformStability: makeStableHistory('claude', {
          hoppingRisk: 'high',
          uniqueIps7d: 5,
          uniqueCountries7d: 3,
        }),
      }),
      makeFullCleanInput('gemini', {
        ipReport: makeIpReport({
          nativeCheck: {
            status: 'broadcast',
            label: '广播 IP',
            registeredCountry: 'HK',
            locatedCountry: 'US',
            note: '',
            source: 'RIR',
          },
          geo: { ...makeIpReport().geo, discrepancyLevel: 'country', hasDiscrepancy: true },
        }),
        verdict: makeCleanVerdict('gemini', { appSupported: true, apiSupported: false }),
        egress: makeCleanEgress({ hasIpv6: true, ipv6: '240e:390::1' }),
      }),
    ];

    for (const sc of scenarios) {
      const res = evaluateAiEnvironmentRisk(sc);
      corpus.push(
        res.summary,
        res.disclaimer,
        res.tierLabel,
        res.banLikelihoodLabel,
        res.hardCapApplied?.reason ?? '',
        ...res.factors.flatMap((f) => [f.label, f.detail]),
        ...res.checks.flatMap((c) => [c.title, c.currentValue, c.recommendedValue, c.detail]),
        ...res.priorityActions.flatMap((a) => [
          a.title,
          a.action,
          a.detail,
          a.observed ?? '',
          a.whenToCare ?? '',
          a.howToVerify ?? '',
        ]),
      );
    }

    const joined = corpus.join('\n');
    expect(joined).not.toMatch(FORBIDDEN_COPY_RE);
    expect(joined).not.toMatch(FORBIDDEN_PROXY_TOOL_RE);
  });

  it('QA 回归：高频 VPS / 广播段必须产出可操作 priorityActions，Gemini 单端点完成态不误报未测', () => {
    const vpsReport = makeIpReport({
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      asn: {
        ...makeIpReport().asn,
        asn: 20473,
        org: 'The Constant Company, LLC',
        handle: 'AS-CHOOPA',
        domain: 'vultr.com',
        category: 'hosting',
        country: 'US',
      },
      flags: {
        ...makeIpReport().flags,
        isDatacenter: true,
        cloudProvider: 'Vultr',
      },
      nativeCheck: {
        status: 'broadcast',
        label: '广播 IP',
        registeredCountry: 'CA',
        locatedCountry: 'US',
        note: '',
        source: 'RIR',
      },
    });

    const claudeRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', { ipReport: vpsReport }),
    );
    expect(claudeRes.score).toBe(78);
    expect(claudeRes.tier).toBe('low');
    expect(claudeRes.priorityActions.some((a) => a.id === 'ai_dirty_vps')).toBe(true);

    // 真实场景校准：干净个人 VPS（0 黑名单 / 0 异常邻居）+ 仅国内直连 IPv6 分流（国际走 IPv4）+ 中文系统
    const domesticOnlyV6Egress = makeCleanEgress({
      hasIpv6: true,
      ipv6: '2408:8207:1234::1',
      endpoints: [
        {
          id: 'ipv4',
          label: 'IPv4 出口',
          category: 'ipv4',
          ip: '203.0.113.16',
          country: 'US',
          reachable: true,
          status: 'ok',
          latencyMs: 120,
          source: 'ipv4.icanhazip.com',
        },
        {
          id: 'ipv6',
          label: '国际 IPv6',
          category: 'ipv6',
          ip: null,
          country: null,
          reachable: false,
          status: 'unknown',
          latencyMs: 0,
          source: 'ipv6.icanhazip.com',
        },
        {
          id: 'china_cf',
          label: '国内直连双栈',
          category: 'china',
          ip: '2408:8207:1234::1',
          country: 'CN',
          reachable: true,
          status: 'ok',
          latencyMs: 30,
          source: 'www.cloudflare-cn.com/cdn-cgi/trace',
        },
      ],
    });
    const cleanVpsSplitRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: vpsReport,
        egress: domesticOnlyV6Egress,
        timezoneAlignment: {
          status: 'mismatch',
          browserTimezone: 'Asia/Shanghai',
          exitTimezone: 'America/Los_Angeles',
          browserOffsetMinutes: 480,
          exitOffsetMinutes: -480,
          offsetDiffMinutes: 960,
          isChinaMainlandTimezone: true,
          summary: '时区差异',
          recommendation: '建议对齐',
        },
        languageAlignment: {
          status: 'mismatch',
          primaryLanguage: 'zh-CN',
          expectedLanguages: ['en'],
          exitCountry: 'US',
          isChinesePrimary: true,
          summary: '语言差异',
          recommendation: '建议对齐',
        },
      }),
    );
    // 100 - 14 (VPS, cap 78) - 2 (broadcast) - 3 (tz) - 2 (lang) + 0 (domestic-only IPv6) = 79 -> cap 78
    expect(cleanVpsSplitRes.score).toBe(78);
    expect(cleanVpsSplitRes.tier).toBe('low');
    expect(cleanVpsSplitRes.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(false);
    expect(cleanVpsSplitRes.checks.find((c) => c.key === 'ipv6_stack')?.status).toBe('notice');

    const geminiVerdict = makeCleanVerdict('gemini', {
      diagnostics: undefined,
    });
    const geminiRes = evaluateAiEnvironmentRisk(
      makeFullCleanInput('gemini', {
        ipReport: vpsReport,
        verdict: geminiVerdict,
        cliLinkage: null,
      }),
    );
    expect(geminiRes.priorityActions.some((a) => a.id === 'ai_dirty_vps')).toBe(true);
    expect(geminiRes.priorityActions.some((a) => a.id === 'ai_gemini_broadcast')).toBe(true);
    const routingCheck = geminiRes.checks.find((c) => c.key === 'routing_parity');
    expect(routingCheck?.status).toBe('notice');
    expect(routingCheck?.currentValue).toContain('单 API 端点已测');
  });

  it('treats isp_unverified neutrally (0 type penalty) across all 3 AI platforms', () => {
    const unverifiedReport = makeIpReport({
      ip: '1.11.20.10',
      ipType: 'isp_unverified',
      ipTypeLabel: '运营商网络 · 未确认家宽',
      ipTypeReasonCode: 'isp_unverified',
      score: {
        ...makeIpReport().score,
        value: 96,
      },
      asn: {
        asn: 38091,
        org: 'LG HelloVision Corp.',
        country: 'KR',
        source: 'origin-asn + ipverse/as-metadata',
      },
      geo: {
        primary: {
          source: 'DB-IP Lite',
          countryCode: 'KR',
          countryName: '韩国',
          city: 'Seoul',
          timezone: 'Asia/Seoul',
        },
        sources: [],
        sourceCount: 2,
        discrepancyLevel: 'none',
        hasDiscrepancy: false,
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'KR',
        locatedCountry: 'KR',
        note: '登记国与定位国一致不等于一定原生',
        source: 'RIR',
      },
    });

    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const res = evaluateAiEnvironmentRisk({
        platform,
        mode: 'lookup',
        ipReport: unverifiedReport,
      });
      expect(res.score).toBe(100);
      expect(res.tier).toBe('minimal');
      expect(res.factors.every((f) => f.impact >= 0)).toBe(true);
      const ipCheck = res.checks.find((c) => c.key === 'ip_reputation');
      expect(ipCheck?.status).toBe('pass');
      expect(ipCheck?.currentValue).toContain('运营商网络 · 未确认家宽');
    }
  });

  it('uses DNSBL_RULES_TABLE to decide whether effective DNSBL hits enter AI active blacklist', () => {
    // 1. dan_torexit 仅走 tor_exit，不重复进入 blacklist_active
    const danTorReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isTor: true,
        effectiveDnsblHits: ['dan.me.uk Tor Exit'],
      },
      dnsblResults: [
        {
          zoneId: 'dan_torexit',
          name: 'dan.me.uk Tor Exit',
          category: 'tor_exit',
          status: 'listed',
          code: '127.0.0.100',
          codes: ['127.0.0.100'],
        },
      ],
    });
    const danTorAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: danTorReport,
    });
    expect(danTorAi.factors.some((f) => f.id === 'tor_exit')).toBe(true);
    expect(danTorAi.factors.some((f) => f.id === 'blacklist_active')).toBe(false);

    // 2. DroneBL 非重度码 (127.0.0.12 开放解析器) 不进入 AI 活跃黑名单
    const droneOpenResolverReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isAbuser: false,
        effectiveDnsblHits: ['DroneBL'],
      },
      dnsblResults: [
        {
          zoneId: 'dronebl',
          name: 'DroneBL',
          category: 'proxy_abuse',
          status: 'listed',
          code: '127.0.0.12',
          codes: ['127.0.0.12'],
        },
      ],
    });
    const droneResolverAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: droneOpenResolverReport,
    });
    expect(droneResolverAi.factors.some((f) => f.id === 'blacklist_active')).toBe(false);

    // 3. DroneBL 127.0.0.8 (SOCKS 代理) 进入 AI 活跃黑名单
    const droneProxyReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isAbuser: true,
        effectiveDnsblHits: ['DroneBL'],
        blacklistSummary: '命中 DNSBL(DroneBL)',
      },
      dnsblResults: [
        {
          zoneId: 'dronebl',
          name: 'DroneBL',
          category: 'proxy_abuse',
          status: 'listed',
          code: '127.0.0.8',
          codes: ['127.0.0.8'],
        },
      ],
    });
    const droneProxyAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: droneProxyReport,
    });
    expect(droneProxyAi.factors.some((f) => f.id === 'blacklist_active')).toBe(true);
    expect(droneProxyAi.score).toBeLessThanOrEqual(34);

    // 4. Spamhaus ZEN .10 (PBL) 不触发 AI 活跃黑名单；.4 + .11 保留 XBL 进入活跃黑名单与代理出口
    const zenPblReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isAbuser: false,
        effectiveDnsblHits: [],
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
    });
    const zenPblAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: zenPblReport,
    });
    expect(zenPblAi.factors.some((f) => f.id === 'blacklist_active')).toBe(false);
    expect(zenPblAi.score).toBe(100);

    const zenXblPblReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isProxy: true,
        isResidentialProxy: true,
        isAbuser: true,
        effectiveDnsblHits: ['Spamhaus ZEN'],
        blacklistSummary: '命中 DNSBL(Spamhaus ZEN)',
      },
      dnsblResults: [
        {
          zoneId: 'spamhaus_zen',
          name: 'Spamhaus ZEN',
          category: 'proxy_abuse',
          status: 'listed',
          code: '127.0.0.4',
          codes: ['127.0.0.4', '127.0.0.11'],
        },
      ],
    });
    const zenXblPblAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: zenXblPblReport,
    });
    expect(zenXblPblAi.factors.some((f) => f.id === 'blacklist_active')).toBe(true);
    expect(zenXblPblAi.factors.some((f) => f.id === 'vpn_or_bot_proxy')).toBe(true);
    expect(zenXblPblAi.score).toBeLessThanOrEqual(34);
  });

  it('keeps clean residential NAS (22/80/443 exposedServices) at 100 while flagging WARP and subleased hosting', () => {
    const nasReport = makeIpReport({
      exposedServices: {
        ports: [22, 80, 443],
        tags: ['ssh', 'http'],
        cpes: [],
        observedAt: '2026-12-10T00:00:00Z',
        source: 'Shodan InternetDB',
      },
    });
    const nasAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: nasReport,
    });
    expect(nasAi.score).toBe(100);

    const warpAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: makeIpReport({
        ipType: 'datacenter',
        ipTypeLabel: '数据中心/机房',
        flags: {
          ...makeIpReport().flags,
          isDatacenter: true,
          isProxy: true,
          isWarp: true,
          cloudProvider: 'Cloudflare WARP',
        },
      }),
    });
    expect(warpAi.score).toBeLessThanOrEqual(44);
    expect(warpAi.factors.some((f) => f.label.includes('WARP'))).toBe(true);
  });

  it('enforces canonical cross-egress isolation, subleased_hosting <=75 cap, secondary API risk, Canvas/Audio notice, and dual-stack/unknown CLI linkage', () => {
    // 1. Cross-egress isolation: usesDifferentEgress=true with mismatched main report must neither reuse main reputation nor leak main country
    const crossIso = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport({
        ip: '73.158.20.5',
        geo: {
          ...makeIpReport().geo,
          primary: { source: 'DB-IP Lite', countryCode: 'US', countryName: '美国', timezone: 'America/Los_Angeles' },
        },
      }),
      verdict: makeCleanVerdict('claude', {
        displayLabel: '独立出口待核实',
        usesDifferentEgress: true,
        egressReputationVerified: false,
        seenIp: '154.17.18.5',
        targetIp: '154.17.18.5',
        seenCountry: null,
        inSupportedList: null,
        apiProbeStatus: 'unverified',
      }),
    });
    expect(crossIso.checks.find((c) => c.key === 'ip_reputation')?.status).toBe('unknown');
    const crossRegionCheck = crossIso.checks.find((c) => c.key === 'region');
    expect(crossRegionCheck?.status).toBe('unknown');
    expect(crossRegionCheck?.currentValue).not.toContain('美国');

    // 2. subleased_hosting caps <=75 across all 3 platforms while subleased_org (isp_unverified) remains uncapped
    const subleasedHostingReport = makeIpReport({
      ip: '86.54.81.10',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      flags: {
        ...makeIpReport().flags,
        isDatacenter: true,
        isSubleased: true,
        cloudProvider: 'Eleven Holdings Limited',
      },
      subleaseInfo: {
        status: 'subleased_hosting',
        label: '运营商子段外租托管（伪双 ISP）',
        asnOrg: 'British Telecommunications PLC',
        registrantOrg: 'Eleven Holdings Limited',
        evidence: 'RDAP 命中 Eleven Holdings',
      },
    });
    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const res = evaluateAiEnvironmentRisk({
        platform,
        mode: 'lookup',
        ipReport: subleasedHostingReport,
      });
      expect(res.score).toBeLessThanOrEqual(75);
      expect(res.hardCapApplied?.cap).toBeLessThanOrEqual(75);
      // 引擎实际用的扣分 / 上限，必须和方法论页规则表里那一行一模一样（同源）
      const rule = subleasedHostingRule(AI_RISK_PLATFORM_WEIGHTS[platform]);
      expect(res.factors.find((f) => f.id === 'datacenter_clean')?.impact).toBe(rule.delta);
      expect(res.hardCapApplied?.cap).toBe(rule.cap);
      const row = AI_RISK_RULE_GROUPS.find((g) => g.platform === platform)?.rules.find(
        (r) => r.id === 'subleased_hosting',
      );
      expect(row?.numericDelta).toBe(rule.delta);
      expect(row?.numericCap).toBe(rule.cap);
    }

    const subleasedOrgReport = makeIpReport({
      ip: '66.166.32.5',
      ipType: 'isp_unverified',
      ipTypeLabel: '运营商网络 · 未确认家宽',
      ipTypeReasonCode: 'isp_unverified',
      flags: {
        ...makeIpReport().flags,
        isDatacenter: false,
        isSubleased: true,
      },
      subleaseInfo: {
        status: 'subleased_org',
        label: '网段登记机构与 ASN 主体不一致',
        asnOrg: 'Cox Communications Inc.',
        registrantOrg: 'IPNetZone',
        evidence: 'IPNetZone',
      },
    });
    expect(
      evaluateAiEnvironmentRisk({
        platform: 'claude',
        mode: 'lookup',
        ipReport: subleasedOrgReport,
      }).score,
    ).toBe(100);

    // 3. Secondary dirty API egress report triggers secondary_api_ip_risk and lowers cap
    const dirtyApiReport = makeIpReport({
      ip: '45.76.9.9',
      ipType: 'datacenter',
      ipTypeLabel: '数据中心/机房',
      flags: {
        ...makeIpReport().flags,
        isDatacenter: true,
        isProxy: true,
        isAbuser: true,
        blacklistSummary: '命中代理名单',
      },
    });
    const secondaryRiskAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport({ ip: '73.158.20.5' }),
      secondaryIpReports: [dirtyApiReport],
    });
    expect(secondaryRiskAi.factors.some((f) => f.id === 'secondary_api_ip_risk')).toBe(true);
    expect(secondaryRiskAi.score).toBeLessThanOrEqual(34);

    // 4. Canvas/Audio inconsistency triggers 0-penalty 'notice' on browser_integrity
    const antiFpSignals: BrowserAuthenticitySignals = {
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
      webglRenderer: 'Apple M3',
      canvasHash: 'abc',
      webglHash: 'def',
      canvasConsistent: false,
      audioConsistent: false,
      webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
    };
    const softNoiseAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport(),
      browserSignals: antiFpSignals,
    });
    expect(softNoiseAi.score).toBe(100);
    const browserCheck = softNoiseAi.checks.find((c) => c.key === 'browser_integrity');
    expect(browserCheck?.status).toBe('notice');
    expect(browserCheck?.currentValue).toContain('防指纹波动');

    // 5. CLI linkage: dual_stack_same_asn (-4 warn), unknown (0 penalty), different (full cliMismatch)
    const dualStackAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport(),
      cliLinkage: {
        status: 'mismatch',
        browserIp: '73.158.20.5',
        cliIp: '2601:188::1',
        egressRelation: 'dual_stack_same_asn',
      },
    });
    expect(dualStackAi.score).toBe(96);
    expect(dualStackAi.checks.find((c) => c.key === 'routing_parity')?.status).toBe('warn');

    const unknownCliAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport(),
      cliLinkage: {
        status: 'mismatch',
        browserIp: null,
        cliIp: '127.0.0.1',
        egressRelation: 'unknown',
      },
    });
    expect(unknownCliAi.score).toBe(100);

    const diffCliAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport(),
      cliLinkage: {
        status: 'mismatch',
        browserIp: '73.158.20.5',
        cliIp: '45.76.1.1',
        egressRelation: 'different',
      },
    });
    expect(diffCliAi.score).toBeLessThanOrEqual(54);
    expect(diffCliAi.checks.find((c) => c.key === 'routing_parity')?.status).toBe('fail');

    // 6. 即使主跨出口 B 报告暂未核实 (usesDifferentUnverified=true)，已知脏次级 API 出口 C 仍必须扣分并更新 ip_reputation
    const unverifiedMainWithDirtySecondary = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeIpReport({ ip: '73.158.20.5' }),
      secondaryIpReports: [dirtyApiReport],
      verdict: makeCleanVerdict('claude', {
        usesDifferentEgress: true,
        egressReputationVerified: false,
        seenIp: '154.17.18.5',
        targetIp: '154.17.18.5',
        seenCountry: 'US',
      }),
    });
    expect(
      unverifiedMainWithDirtySecondary.factors.some((f) => f.id === 'secondary_api_ip_risk'),
    ).toBe(true);
    expect(unverifiedMainWithDirtySecondary.score).toBeLessThanOrEqual(34);
    expect(
      unverifiedMainWithDirtySecondary.checks.find((c) => c.key === 'ip_reputation')?.status,
    ).toBe('fail');
  });

  // =========================================================================
  // Plan A 2.1 — 大陆时区标注 + 四档偏移说明 + 比对依据 + FAQ 锚点（全部 9 组用例）
  // =========================================================================
  it('Plan A 2.1: covers all 9 timezone/locale acceptance cases with explicit Claude isolation and K1 score invariance', () => {
    const fixedDate = new Date('2026-01-15T12:00:00Z');

    const makeCountryReport = (
      countryCode: string,
      countryName: string,
      timezone: string | null,
    ) =>
      makeIpReport({
        geo: {
          primary: {
            source: 'DB-IP Lite',
            countryCode,
            countryName,
            timezone,
          },
          sources: [],
          sourceCount: 2,
          discrepancyLevel: 'none',
          hasDiscrepancy: false,
        },
        nativeCheck: {
          status: 'native',
          label: '疑似原生',
          registeredCountry: countryCode,
          locatedCountry: countryCode,
          note: '',
          source: 'RIR',
        },
      });

    // 1. Asia/Shanghai + zh-CN，出口东京
    const tokyoZhClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
        verdict: makeCleanVerdict('claude', { seenCountry: 'JP' }),
        timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', 'Asia/Tokyo', 'JP', fixedDate),
        languageAlignment: compareLanguageAlignment(['zh-CN'], 'JP'),
      }),
    );
    const tokyoZhCheck = tokyoZhClaude.checks.find((c) => c.key === 'locale_timezone');
    expect(tokyoZhClaude.score).toBe(98); // 仅语言 -2，时区 offset-match 不扣分
    expect(tokyoZhCheck?.status).toBe('notice');
    expect(tokyoZhCheck?.currentValue).toContain('Asia/Shanghai（中国大陆时区）· zh-CN');
    expect(tokyoZhCheck?.recommendedLabel).toBe('比对依据');
    expect(tokyoZhCheck?.recommendedValue).toBe(
      '出口所在地常用时区 Asia/Tokyo（仅用于比对，无需修改）',
    );
    expect(tokyoZhCheck?.detail).toContain('时区名不同，当前 UTC 偏移相差不超过 1 小时');
    expect(tokyoZhCheck?.detail).toContain('当前浏览器时区属于中国大陆时区');
    expect(tokyoZhCheck?.faqAnchor?.id).toBe('faq-claude-code-timezone');

    // 2. Asia/Shanghai + ja-JP，出口东京
    const tokyoJaClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
        verdict: makeCleanVerdict('claude', { seenCountry: 'JP' }),
        timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', 'Asia/Tokyo', 'JP', fixedDate),
        languageAlignment: compareLanguageAlignment(['ja-JP'], 'JP'),
      }),
    );
    const tokyoJaCheck = tokyoJaClaude.checks.find((c) => c.key === 'locale_timezone');
    expect(tokyoJaClaude.score).toBe(100);
    expect(tokyoJaCheck?.status).toBe('pass');
    expect(tokyoJaCheck?.currentValue).toContain('Asia/Shanghai（中国大陆时区）· ja-JP');
    expect(tokyoJaCheck?.currentValue).toContain('相差不超过 1 小时');
    expect(tokyoJaCheck?.detail).toContain('相差不超过 1 小时');
    expect(tokyoJaCheck?.detail).toContain('是不是大陆时区本身不扣分');
    expect(tokyoJaCheck?.detail).not.toContain('不据此扣分');
    expect(tokyoJaCheck?.faqAnchor?.id).toBe('faq-claude-code-timezone');

    // 3. Asia/Shanghai + zh-CN，出口新加坡
    const sgZhClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('SG', '新加坡', 'Asia/Singapore'),
        verdict: makeCleanVerdict('claude', { seenCountry: 'SG' }),
        timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', 'Asia/Singapore', 'SG', fixedDate),
        languageAlignment: compareLanguageAlignment(['zh-CN'], 'SG'),
      }),
    );
    const sgZhCheck = sgZhClaude.checks.find((c) => c.key === 'locale_timezone');
    expect(sgZhClaude.score).toBe(100);
    expect(sgZhCheck?.status).toBe('pass');
    expect(sgZhCheck?.currentValue).toContain('Asia/Shanghai（中国大陆时区）');
    expect(sgZhCheck?.recommendedValue).toBe(
      '出口所在地常用时区 Asia/Singapore（仅用于比对，无需修改）',
    );

    // 4. Asia/Shanghai + zh-CN，出口洛杉矶（扣 3 + 2 = 5 -> 95，带标注）
    const laZhClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('US', '美国', 'America/Los_Angeles'),
        verdict: makeCleanVerdict('claude', { seenCountry: 'US' }),
        timezoneAlignment: compareTimezoneAlignment(
          'Asia/Shanghai',
          'America/Los_Angeles',
          'US',
          fixedDate,
        ),
        languageAlignment: compareLanguageAlignment(['zh-CN'], 'US'),
      }),
    );
    const laZhCheck = laZhClaude.checks.find((c) => c.key === 'locale_timezone');
    expect(laZhClaude.score).toBe(95);
    expect(laZhCheck?.status).toBe('notice');
    expect(laZhCheck?.currentValue).toContain('Asia/Shanghai（中国大陆时区）');
    expect(laZhCheck?.recommendedValue).toBe(
      '出口所在地常用时区 America/Los_Angeles（仅用于比对，无需修改）',
    );
    expect(laZhCheck?.faqAnchor?.id).toBe('faq-claude-code-timezone');
    // 实际扣了时区分的情况下，文案必须承认这几分照常计算，不能再说"不据此扣分"
    expect(laZhCheck?.detail).toContain('时差超过 1 小时的，照常扣 3 分（和语言合计最多扣 5 分）');
    expect(laZhCheck?.detail).not.toContain('不据此扣分');

    // 5. 出口时区未知：偏移说明是「出口时区未知」，绝不出现「协调」或「接近」
    const unknownTzPass = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('US', '美国', null),
        verdict: makeCleanVerdict('claude', { seenCountry: 'US' }),
        timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', null, 'US', fixedDate),
        languageAlignment: compareLanguageAlignment(['en-US'], 'US'),
      }),
    );
    const unknownTzPassCheck = unknownTzPass.checks.find((c) => c.key === 'locale_timezone')!;
    expect(unknownTzPass.score).toBe(100);
    expect(unknownTzPassCheck.status).toBe('pass');
    expect(unknownTzPassCheck.currentValue).toContain('出口时区未知');
    expect(unknownTzPassCheck.recommendedValue).toBe('出口时区未知（仅用于比对，无需修改）');
    const unknownPassText = `${unknownTzPassCheck.currentValue} ${unknownTzPassCheck.recommendedValue} ${unknownTzPassCheck.detail}`;
    expect(unknownPassText).not.toMatch(/协调|接近/);

    // 6. 出口 Australia/Perth（显式传入 Perth 时区，UTC+8 offset-match）
    const perthClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('AU', '澳大利亚', 'Australia/Perth'),
        verdict: makeCleanVerdict('claude', { seenCountry: 'AU' }),
        timezoneAlignment: compareTimezoneAlignment(
          'Asia/Shanghai',
          'Australia/Perth',
          'AU',
          fixedDate,
        ),
        languageAlignment: compareLanguageAlignment(['en-AU'], 'AU'),
      }),
    );
    const perthCheck = perthClaude.checks.find((c) => c.key === 'locale_timezone')!;
    expect(perthClaude.score).toBe(100);
    expect(perthCheck.status).toBe('pass');
    expect(perthCheck.currentValue).toContain('Asia/Shanghai（中国大陆时区）');
    expect(perthCheck.recommendedValue).toBe(
      '出口所在地常用时区 Australia/Perth（仅用于比对，无需修改）',
    );

    // 7. 不得标注「中国大陆时区」的全部负向用例：
    //    Etc/GMT-8、港澳台时区、国家未知、API restricted、普通 blocked、仅旧 items 数据
    const nonAnnotatedCases = [
      // Etc/GMT-8
      evaluateAiEnvironmentRisk(
        makeFullCleanInput('claude', {
          ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
          verdict: makeCleanVerdict('claude', { seenCountry: 'JP' }),
          timezoneAlignment: compareTimezoneAlignment('Etc/GMT-8', 'Asia/Tokyo', 'JP', fixedDate),
          languageAlignment: compareLanguageAlignment(['ja-JP'], 'JP'),
        }),
      ),
      // 港澳台时区
      ...(['Asia/Hong_Kong', 'Asia/Macau', 'Asia/Taipei'] as const).map((tz) =>
        evaluateAiEnvironmentRisk(
          makeFullCleanInput('claude', {
            ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
            verdict: makeCleanVerdict('claude', { seenCountry: 'JP' }),
            timezoneAlignment: compareTimezoneAlignment(tz, 'Asia/Tokyo', 'JP', fixedDate),
            languageAlignment: compareLanguageAlignment(['ja-JP'], 'JP'),
          }),
        ),
      ),
      // 国家未知
      evaluateAiEnvironmentRisk(
        makeFullCleanInput('claude', {
          ipReport: makeIpReport({
            geo: {
              primary: { source: 'DB-IP Lite', countryCode: null, countryName: null, timezone: null },
              sources: [],
              discrepancyLevel: 'none',
              hasDiscrepancy: false,
            },
          }),
          verdict: makeCleanVerdict('claude', {
            seenCountry: null,
            inSupportedList: null,
            apiProbeStatus: 'unverified',
          }),
          timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', null, null, fixedDate),
          languageAlignment: compareLanguageAlignment(['zh-CN'], null),
        }),
      ),
      // API restricted
      evaluateAiEnvironmentRisk(
        makeFullCleanInput('claude', {
          ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
          verdict: makeCleanVerdict('claude', {
            seenCountry: 'JP',
            apiProbeStatus: 'restricted',
          }),
          timezoneAlignment: compareTimezoneAlignment('Asia/Shanghai', 'Asia/Tokyo', 'JP', fixedDate),
          languageAlignment: compareLanguageAlignment(['zh-CN'], 'JP'),
        }),
      ),
      // 普通 blocked（同时确认 K1 分数不变：cap 48）
      (() => {
        const res = evaluateAiEnvironmentRisk(
          makeFullCleanInput('claude', {
            ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
            verdict: makeCleanVerdict('claude', {
              seenCountry: 'JP',
              apiProbeStatus: 'blocked',
              apiHttpStatus: 403,
            }),
            timezoneAlignment: compareTimezoneAlignment(
              'Asia/Shanghai',
              'Asia/Tokyo',
              'JP',
              fixedDate,
            ),
            languageAlignment: compareLanguageAlignment(['zh-CN'], 'JP'),
          }),
        );
        expect(res.score).toBe(48);
        return res;
      })(),
      // 仅有旧 items 数据（缺失 timezoneAlignment）
      evaluateAiEnvironmentRisk(
        makeFullCleanInput('claude', {
          ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
          verdict: makeCleanVerdict('claude', { seenCountry: 'JP' }),
          timezoneAlignment: null,
          languageAlignment: null,
          environment: makeCleanEnv({
            timezoneAlignment: null,
            languageAlignment: null,
            items: [
              {
                id: 'timezone',
                name: '系统时区',
                status: 'notice',
                weight: 30,
                detectedValue: 'Asia/Shanghai',
                expectedValue: 'Asia/Tokyo',
                evidence: '跨区时差',
                source: 'Intl',
              },
              {
                id: 'language',
                name: '浏览器语言',
                status: 'notice',
                weight: 22,
                detectedValue: 'zh-CN',
                expectedValue: 'ja',
                evidence: '语言不同',
                source: 'navigator',
              },
            ],
          }),
        }),
      ),
    ];

    for (const res of nonAnnotatedCases) {
      const check = res.checks.find((c) => c.key === 'locale_timezone')!;
      expect(check.currentValue).not.toContain('中国大陆时区');
      expect(check.detail).not.toContain('中国大陆时区');
      expect(check.faqAnchor ?? null).toBeNull();
    }

    // 8. ChatGPT 与 Gemini 同输入对照：分数与状态完全不变，不标「中国大陆时区」，仅更新偏移说明与「比对依据」
    for (const otherPlatform of ['chatgpt', 'gemini'] as const) {
      const otherTokyoJa = evaluateAiEnvironmentRisk(
        makeFullCleanInput(otherPlatform, {
          ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
          verdict: makeCleanVerdict(otherPlatform, { seenCountry: 'JP' }),
          timezoneAlignment: compareTimezoneAlignment(
            'Asia/Shanghai',
            'Asia/Tokyo',
            'JP',
            fixedDate,
          ),
          languageAlignment: compareLanguageAlignment(['ja-JP'], 'JP'),
        }),
      );
      const otherTokyoJaCheck = otherTokyoJa.checks.find((c) => c.key === 'locale_timezone')!;
      expect(otherTokyoJa.score).toBe(100);
      expect(otherTokyoJaCheck.status).toBe('pass');
      expect(otherTokyoJaCheck.currentValue).not.toContain('中国大陆时区');
      expect(otherTokyoJaCheck.currentValue).toContain('相差不超过 1 小时');
      expect(otherTokyoJaCheck.recommendedLabel).toBe('比对依据');
      expect(otherTokyoJaCheck.recommendedValue).toBe(
        '出口所在地常用时区 Asia/Tokyo（仅用于比对，无需修改）',
      );
      expect(otherTokyoJaCheck.faqAnchor ?? null).toBeNull();

      const otherLaZh = evaluateAiEnvironmentRisk(
        makeFullCleanInput(otherPlatform, {
          ipReport: makeCountryReport('US', '美国', 'America/Los_Angeles'),
          verdict: makeCleanVerdict(otherPlatform, { seenCountry: 'US' }),
          timezoneAlignment: compareTimezoneAlignment(
            'Asia/Shanghai',
            'America/Los_Angeles',
            'US',
            fixedDate,
          ),
          languageAlignment: compareLanguageAlignment(['zh-CN'], 'US'),
        }),
      );
      expect(otherLaZh.score).toBe(96); // -2 -2 = -4，与改动前一致
      const otherLaCheck = otherLaZh.checks.find((c) => c.key === 'locale_timezone')!;
      expect(otherLaCheck.currentValue).not.toContain('中国大陆时区');
      expect(otherLaCheck.recommendedLabel).toBe('比对依据');
      expect(otherLaCheck.faqAnchor ?? null).toBeNull();
    }

    // 9. 平台出口与本站出口不同：使用平台出口重算时区对齐，而非沿用本站出口
    const siteAlignTz = compareTimezoneAlignment(
      'Asia/Shanghai',
      'America/Los_Angeles',
      'US',
      fixedDate,
    );
    const siteAlignLang = compareLanguageAlignment(['zh-CN'], 'US');
    const platformResolved = resolvePlatformLocaleAlignment({
      isLookup: false,
      usesDifferentEgress: true,
      siteExitCountry: 'US',
      platformExitCountry: 'JP',
      platformExitTimezone: 'Asia/Tokyo',
      existingTimezoneAlignment: siteAlignTz,
      existingLanguageAlignment: siteAlignLang,
      browserTimezone: 'Asia/Shanghai',
      browserLanguages: ['ja-JP'],
      hasPlatformReport: true,
      now: fixedDate,
    });
    const splitEgressClaude = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        ipReport: makeCountryReport('JP', '日本', 'Asia/Tokyo'),
        verdict: makeCleanVerdict('claude', {
          seenCountry: 'JP',
          usesDifferentEgress: true,
          egressReputationVerified: true,
        }),
        timezoneAlignment: platformResolved.timezoneAlignment,
        languageAlignment: platformResolved.languageAlignment,
      }),
    );
    const splitCheck = splitEgressClaude.checks.find((c) => c.key === 'locale_timezone')!;
    expect(splitEgressClaude.score).toBe(100);
    expect(splitCheck.recommendedValue).toBe(
      '出口所在地常用时区 Asia/Tokyo（仅用于比对，无需修改）',
    );
    expect(splitCheck.currentValue).toContain('Asia/Shanghai（中国大陆时区）');
  });

  // =========================================================================
  // Plan A 2.3 — WebRTC 6 种情形在 AI 矩阵的精准断言（仅断言 WebRTC 格）+ K1 分数不变
  // =========================================================================
  it('Plan A 2.3: renders accurate WebRTC AI matrix copy across all 6 cases while keeping scores unchanged', () => {
    // Case 1: 出口已知，国外一致，国内另一公网地址 -> notice，0 扣分，删掉「不影响海外站点视图」
    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const res = evaluateAiEnvironmentRisk(
        makeFullCleanInput(platform, {
          webrtc: makeCleanWebRtc({
            status: 'notice',
            globalStunIps: ['73.158.20.5'],
            chinaStunIps: ['198.51.100.240'],
            leakedIps: ['198.51.100.240'],
            hasDomesticLeak: true,
            hasMdnsOnly: false,
            noticeReason: 'domestic_stun_with_global_match',
          }),
        }),
      );
      expect(res.score).toBe(100);
      const cell = res.checks.find((c) => c.key === 'webrtc_leak')!;
      expect(cell.status).toBe('notice');
      expect(cell.currentValue).toBe('国内 STUN 观察到另一公网地址（不计分）');
      expect(cell.detail).toContain('Google、Cloudflare');
      expect(cell.detail).toContain('有的检测工具把它报为泄露');
      expect(cell.detail).not.toContain('不影响海外站点视图');
    }

    // Case 2: 出口已知，国内另一公网地址，国外节点无返回
    const noGlobal = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'notice',
          globalStunIps: [],
          chinaStunIps: ['198.51.100.240'],
          leakedIps: ['198.51.100.240'],
          hasDomesticLeak: true,
          hasMdnsOnly: false,
          noticeReason: 'domestic_stun_no_global_response',
        }),
      }),
    );
    expect(noGlobal.score).toBe(100);
    const noGlobalCell = noGlobal.checks.find((c) => c.key === 'webrtc_leak')!;
    expect(noGlobalCell.status).toBe('notice');
    expect(noGlobalCell.currentValue).toBe('国内 STUN 观察到另一公网地址；缺少国外对照');
    expect(noGlobalCell.detail).toContain('国外节点无返回，无法对照');

    // Case 3: 出口列表为空 -> 绝不出现「国内 STUN」
    const emptyExit = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'notice',
          globalStunIps: ['198.51.100.10'],
          chinaStunIps: [],
          leakedIps: [],
          hasDomesticLeak: false,
          hasMdnsOnly: false,
          noticeReason: 'empty_http_exit_list',
        }),
      }),
    );
    expect(emptyExit.score).toBe(100);
    const emptyExitCell = emptyExit.checks.find((c) => c.key === 'webrtc_leak')!;
    expect(emptyExitCell.status).toBe('notice');
    expect(emptyExitCell.currentValue).toBe('本次尚无可比对的 HTTP 出口地址');
    expect(`${emptyExitCell.currentValue} ${emptyExitCell.recommendedValue} ${emptyExitCell.detail}`).not.toContain(
      '国内 STUN',
    );

    // Case 4: 出口在 CN，国内节点有别的地址 -> ok/pass 不计分，绝不写「一致」
    const cnExit = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'ok',
          globalStunIps: ['198.51.100.20'],
          chinaStunIps: ['198.51.100.21'],
          leakedIps: [],
          hasDomesticLeak: false,
          hasMdnsOnly: false,
          noticeReason: 'exit_in_cn_no_split_compare',
        }),
      }),
    );
    expect(cnExit.score).toBe(100);
    const cnExitCell = cnExit.checks.find((c) => c.key === 'webrtc_leak')!;
    expect(cnExitCell.status).toBe('pass');
    expect(cnExitCell.currentValue).toBe('出口在中国大陆，不做国内外分流比对');
    expect(`${cnExitCell.currentValue} ${cnExitCell.recommendedValue} ${cnExitCell.detail}`).not.toContain(
      '一致',
    );

    // Case 5: 协议族不同（例如只有 IPv4 出口，STUN 返回 IPv6）-> 保留判断与分数，并附带「协议族不同，未直接比对」
    const protoCritical = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'critical',
          globalStunIps: ['2001:db8::1'],
          leakedIps: ['2001:db8::1'],
          hasMdnsOnly: false,
          protocolFamilyMismatch: true,
          conclusion: '国外 STUN 观察到 IPv6 公网地址',
        }),
      }),
    );
    expect(protoCritical.score).toBeLessThanOrEqual(44);
    const protoCritCell = protoCritical.checks.find((c) => c.key === 'webrtc_leak')!;
    expect(protoCritCell.status).toBe('fail');
    expect(protoCritCell.currentValue).toContain('协议族不同，未直接比对');

    const protoNotice = evaluateAiEnvironmentRisk(
      makeFullCleanInput('claude', {
        webrtc: makeCleanWebRtc({
          status: 'notice',
          chinaStunIps: ['2001:db8::2'],
          hasDomesticLeak: true,
          hasMdnsOnly: false,
          noticeReason: 'domestic_stun_with_global_match',
          protocolFamilyMismatch: true,
        }),
      }),
    );
    expect(protoNotice.score).toBe(100);
    const protoNoticeCell = protoNotice.checks.find((c) => c.key === 'webrtc_leak')!;
    expect(protoNoticeCell.currentValue).toContain('协议族不同，未直接比对');

    // Case 6: unknown 细分原因（不再合并成「暂未返回有效结果」）
    const unknownCases = [
      { reason: 'webrtc_disabled' as const, expected: '浏览器已禁用 WebRTC' },
      { reason: 'mdns_only' as const, expected: '仅返回 mDNS 匿名地址' },
      { reason: 'private_only' as const, expected: '仅返回内网地址' },
      { reason: 'all_timeout' as const, expected: 'STUN 探测全部超时' },
    ];
    for (const tc of unknownCases) {
      const res = evaluateAiEnvironmentRisk(
        makeFullCleanInput('claude', {
          webrtc: makeCleanWebRtc({
            status: 'unknown',
            hasMdnsOnly: tc.reason === 'mdns_only',
            unknownReason: tc.reason,
          }),
        }),
      );
      expect(res.score).toBe(100);
      const cell = res.checks.find((c) => c.key === 'webrtc_leak')!;
      expect(cell.status).toBe('unknown');
      expect(cell.currentValue).toBe(tc.expected);
      expect(cell.currentValue).not.toContain('暂未返回有效结果');
    }
  });

  // =========================================================================
  // Plan A 2.5 / K8 — 泄露处理建议红线回归测试 + Plan B 兼容性校验
  // =========================================================================
  it('Plan A 2.5 (K8) & Plan B compat: removes evasion-oriented advice phrasing and ignores non-scoring avastel1d/proxyHint flags', () => {
    // 1. 红线回归：所有严重告警与建议不再出现禁止话术
    const redlineForbiddenRe =
      /所有基于浏览器访问的 AI 平台页面均可能读取|确认该项转为通过|转为通过|变为通过|显示通过|逐项把严重告警项先处理干净|不影响海外站点视图|非强制，仅作高敏场景参考/;

    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const worst = evaluateAiEnvironmentRisk(
        makeFullCleanInput(platform, {
          verdict: makeCleanVerdict(platform, {
            status: 'unsupported',
            inSupportedList: false,
            seenCountry: 'CN',
            appSupported: false,
            apiSupported: false,
          }),
          dns: makeCleanDns({
            status: 'critical',
            hasLeak: true,
            resolvers: [{ ip: '223.5.5.5', country: 'CN', isp: 'AliDNS', source: 'doh' }],
          }),
          webrtc: makeCleanWebRtc({
            status: 'critical',
            globalStunIps: ['198.51.100.77'],
            leakedIps: ['198.51.100.77'],
            hasMdnsOnly: false,
            conclusion: '国外 STUN 观察到非主出口公网地址',
          }),
          egress: makeCleanEgress({
            hasIpv6: true,
            ipv6: '240e:390::1',
            endpoints: [
              {
                id: 'ipv6',
                label: 'IPv6',
                category: 'ipv6',
                ip: '240e:390::1',
                country: 'CN',
                reachable: true,
                status: 'ok',
                latencyMs: 50,
                source: 'cf',
              },
            ],
          }),
          environment: makeCleanEnv({
            items: [
              {
                id: 'utc_offset',
                name: '时区偏移自洽',
                status: 'severe',
                weight: 20,
                detectedValue: 'UTC+8 vs UTC-8',
                evidence: '时钟冲突',
                source: 'browser',
              },
            ],
          }),
        }),
      );

      const serialized = JSON.stringify({
        checks: worst.checks,
        priorityActions: worst.priorityActions,
      });
      expect(serialized).not.toMatch(redlineForbiddenRe);

      // 保留客观浏览器隐私保护说明
      const webrtcAction = worst.priorityActions.find((a) => a.id === 'ai_webrtc_global_leak');
      if (webrtcAction) {
        expect(webrtcAction.action).toContain('隐私');
        expect(webrtcAction.whenToCare).toContain('隐私');
      }
    }

    // 2. Plan B 兼容：avastel1d 与 proxyHint 独立非计分提示字段绝不当作 isBotProxy/isProxy 扣分
    const planBHintReport = makeIpReport({
      flags: {
        ...makeIpReport().flags,
        isBotProxy: false,
        isProxy: false,
        isVpn: false,
        avastel1d: {
          matched: true,
          source: 'avastel_1d',
          lastObserved: '2026-12-10',
        },
        proxyHint: {
          source: 'proxycheck',
          type: 'SOCKS5',
          observedAt: '2026-12-10T00:00:00Z',
        },
      },
    });
    const planBSecondaryReport = makeIpReport({
      ip: '73.158.20.9',
      flags: {
        ...makeIpReport().flags,
        isBotProxy: false,
        isProxy: false,
        avastel1d: {
          matched: true,
          source: 'avastel_1d',
          lastObserved: '2026-12-10',
        },
        proxyHint: {
          source: 'proxycheck',
          type: 'HTTP',
          observedAt: '2026-12-10T00:00:00Z',
        },
      },
    });

    for (const platform of ['claude', 'chatgpt', 'gemini'] as const) {
      const res = evaluateAiEnvironmentRisk(
        makeFullCleanInput(platform, {
          ipReport: planBHintReport,
          secondaryIpReports: [planBSecondaryReport],
        }),
      );
      expect(res.score).toBe(100);
      expect(res.hardCapApplied).toBeNull();
      expect(res.factors.some((f) => f.id === 'vpn_or_bot_proxy')).toBe(false);
      expect(res.factors.some((f) => f.id === 'secondary_api_ip_risk')).toBe(false);
    }
  });
});
