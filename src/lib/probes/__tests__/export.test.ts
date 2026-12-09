import { describe, expect, it } from 'vitest';
import { PLATFORM_DISCLAIMER, type FullScanState } from '@/types/ipqc';
import {
  buildAiExportHighlights,
  buildMarkdownReport,
  buildSafeExportFilename,
  generateMarkdownCard,
  generateStructuredSummary,
  getPendingDimensions,
  maskIpAddress,
  renderExportCardDataUrl,
} from '../export';
import { AI_RISK_DISCLAIMER, SCORING_MODEL_VERSION } from '@/lib/scoring';

function makeSampleState(overrides: Partial<FullScanState> = {}): FullScanState {
  return {
    mode: 'self',
    targetIp: '203.0.113.42',
    phase: 'complete',
    progress: 100,
    whoami: null,
    ipReport: {
      ip: '203.0.113.42',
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
        value: 78,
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
      asn: {
        asn: 20473,
        org: 'The Constant Company, LLC',
        source: 'iptoasn',
      },
      geo: {
        primary: {
          source: 'dbip',
          countryCode: 'US',
          countryName: '美国',
          region: 'California',
          city: 'Los Angeles',
          timezone: 'America/Los_Angeles',
        },
        sources: [],
        hasDiscrepancy: false,
        discrepancyLevel: 'none',
      },
      nativeCheck: {
        status: 'native',
        label: '疑似原生',
        registeredCountry: 'US',
        locatedCountry: 'US',
        note: '登记国与定位国一致不等于一定原生',
        source: 'ipverse',
      },
      neighbor: {
        cidr24: '203.0.113.0/24',
        flaggedCount: 2,
        highConfidenceCount: 0,
        ratio: 0.008,
        level: 'low',
        summary: '同网段 203.0.113.0/24 内有 2 个地址命中低权重列表',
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
        cloudProvider: 'Vultr',
      },
      signals: [],
      latencyMs: 95,
    },
    egress: {
      id: 'egress',
      name: '双栈出口与多站分流',
      status: 'notice',
      conclusion: '国内直连 IPv6',
      evidence: '',
      source: 'egress',
      latencyMs: 300,
      updatedAt: '2026-12-09T01:00:01Z',
      data: {
        ipv4: '203.0.113.42',
        ipv6: '2408:8000:abc:d4f1:1111:2222:3333:4444',
        hasIpv6: true,
        chinaIp: '198.51.100.240',
        endpoints: [],
        splitRoutingDetected: true,
        uniqueIps: ['203.0.113.42', '198.51.100.240'],
        summary: '国内站看到 198.51.100.240',
      },
    },
    webrtc: {
      id: 'webrtc',
      name: 'WebRTC 地址对比',
      status: 'notice',
      conclusion: '国内 STUN（Bilibili 国内 STUN）观察到另一公网地址（198.51.100.240）',
      evidence: '观察到 198.51.100.240',
      source: 'STUN',
      latencyMs: 400,
      updatedAt: '2026-12-09T01:00:01Z',
      data: {
        status: 'notice',
        leakedIps: ['198.51.100.240'],
        globalStunIps: ['203.0.113.42'],
        chinaStunIps: ['198.51.100.240'],
        hasDomesticLeak: true,
        hasMdnsOnly: false,
        candidates: [],
        conclusion: '国内 STUN（Bilibili 国内 STUN）观察到另一公网地址（198.51.100.240）',
        evidence: '观察到 198.51.100.240',
        latencyMs: 400,
      },
    },
    dns: null,
    environment: null,
    platforms: {
      claude: {
        platform: 'claude',
        name: 'Claude',
        status: 'risky',
        label: 'IP 有风险',
        disclaimer: PLATFORM_DISCLAIMER,
        seenIp: '203.0.113.42',
        seenCountry: 'US',
        inSupportedList: true,
        snapshotDate: '2026-12-09',
        apiProbeStatus: 'pass',
        apiHttpStatus: 401,
        reasons: ['地区可访问 · 仅机房属性'],
        evidence: '已收到认证响应，出口 203.0.113.42 属于机房段。',
        source: 'claude.ai + api.anthropic.com',
        latencyMs: 320,
      },
      chatgpt: {
        platform: 'chatgpt',
        name: 'ChatGPT',
        status: 'accessible',
        label: '地区可访问',
        disclaimer: PLATFORM_DISCLAIMER,
        seenIp: '203.0.113.42',
        seenCountry: 'US',
        inSupportedList: true,
        snapshotDate: '2026-12-09',
        apiProbeStatus: 'pass',
        apiHttpStatus: 200,
        reasons: ['地区检查接口有响应'],
        evidence: '未返回受限地区错误。',
        source: 'chatgpt.com + api.openai.com',
        latencyMs: 280,
      },
      gemini: {
        platform: 'gemini',
        name: 'Gemini',
        status: 'unavailable',
        label: '测不到',
        disclaimer: PLATFORM_DISCLAIMER,
        seenIp: null,
        seenCountry: null,
        inSupportedList: null,
        snapshotDate: '2026-12-09',
        apiProbeStatus: 'unverified',
        reasons: ['关键请求超时'],
        evidence: '探测超时，按测不到处理。',
        source: 'Gemini 地区快照',
        latencyMs: 4500,
      },
    },
    suggestions: [],
    headline: '该地址本身较干净，属于数据中心/机房段；但本机另有发现：国内 WebRTC 测试观察到 198.51.100.240。',
    historyDiff: null,
    feedbackToken: null,
    startedAt: '2026-12-09T01:00:00.000Z',
    completedAt: '2026-12-09T01:00:02.000Z',
    ...overrides,
  };
}

describe('export', () => {
  it('defaults to safe public sharing: masks primary IP, secondary WebRTC/IPv6 IPs, CIDR and URL', () => {
    const md = generateMarkdownCard(
      makeSampleState({ mode: 'lookup' }),
      { siteUrl: 'https://ipqc.cc' },
    );

    expect(md).toContain('203.0.113.***');
    expect(md).not.toContain('203.0.113.42');
    expect(md).not.toContain('198.51.100.240');
    expect(md).not.toContain('/?ip=203.0.113.42');
    expect(md).toContain('公开规则 v1.4');
    expect(md).toContain('DB-IP');
    expect(md).toContain(PLATFORM_DISCLAIMER);
    expect(md).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc)');
    expect(md).not.toContain('能用');
  });

  it('keeps secondary WebRTC & IPv6 IPs strictly masked even when maskPrimaryIp=false and includeEnvironment=true', () => {
    const md = generateMarkdownCard(makeSampleState(), {
      maskPrimaryIp: false,
      includeEnvironment: true,
      siteUrl: 'https://ipqc.cc',
    });

    // 目标主 IP 可见
    expect(md).toContain('203.0.113.42');
    // WebRTC 国内公网 IP 与 IPv6 必须仍然被脱敏，绝不明文泄漏！
    expect(md).not.toContain('198.51.100.240');
    expect(md).toContain('198.51.100.***');
    expect(md).not.toContain('2408:8000:abc:d4f1:1111:2222:3333:4444');
    expect(md).toContain('2408:8000:abc:d4f1:1111:2222:3333:4444:****');
  });

  it('explicitly lists pending async dimensions when exported mid-scan', () => {
    const partialState = makeSampleState({
      phase: 'probing',
      dns: null,
      webrtc: null,
      platforms: {
        claude: null,
        chatgpt: null,
        gemini: null,
      },
    });
    const pending = getPendingDimensions(partialState);
    expect(pending).toContain('DNS 解析服务商');
    expect(pending).toContain('Claude 接口探测');

    const md = generateMarkdownCard(partialState);
    expect(md).toContain('未完成项');
    expect(md).toContain('DNS 解析服务商');
  });

  it('masks IPv4/IPv6 and produces sanitized structured summary', () => {
    expect(maskIpAddress('203.0.113.42')).toBe('203.0.113.***');
    expect(maskIpAddress('2001:db8:85a3::8a2e:370:7334')).toBe('2001:db8:85a3:****');

    const summary = generateStructuredSummary(makeSampleState());
    expect(summary.ip).toBe('203.0.113.***');
    expect(summary.headline).not.toContain('198.51.100.240');
    expect(summary.modelVersion).toBe('v1.4');

    const base = makeSampleState();
    const withoutModelVersion = makeSampleState({
      ipReport: {
        ...base.ipReport!,
        score: {
          ...base.ipReport!.score,
          modelVersion: undefined,
        },
      },
    });
    expect(SCORING_MODEL_VERSION).toBe('v1.4');
    expect(generateMarkdownCard(withoutModelVersion)).toContain('公开规则 v1.4');
    expect(generateStructuredSummary(withoutModelVersion).modelVersion).toBe('v1.4');
    const svgUrl = renderExportCardDataUrl(withoutModelVersion);
    expect(decodeURIComponent(svgUrl)).toContain('v1.4');
  });

  it('exports faithful displayLabel and sanitized multi-domain latency & diagnostics', () => {
    const base = makeSampleState();
    const state = makeSampleState({
      platforms: {
        ...base.platforms,
        claude: {
          ...base.platforms.claude!,
          displayLabel: '接口已连通 · 机房出口',
          evidenceBasis: 'live-api',
          riskTone: 'datacenter-only',
          endpoints: [
            {
              id: 'claude-web',
              role: '网页端',
              host: 'claude.ai',
              reachable: true,
              ip: '203.0.113.42',
              country: 'US',
              colo: 'LAX',
              httpStatus: 200,
              latencyMs: 420,
              status: 'ok',
              detail: '回显正常 · CF LAX',
            },
            {
              id: 'claude-api',
              role: 'API 接口',
              host: 'api.anthropic.com',
              reachable: true,
              ip: '203.0.113.42',
              country: 'US',
              colo: 'LAX',
              httpStatus: 401,
              latencyMs: 3200,
              status: 'slow',
              detail: 'HTTP 401 · 认证层放行（响应偏慢）',
            },
          ],
          diagnostics: {
            routingConsistent: true,
            uniqueCountries: ['US'],
            uniqueIps: ['203.0.113.42'],
            splitRoutingNote: null,
            latencyGapNote: '网页可达（420ms），但 api.anthropic.com 耗时达 3.20s（约 7.6×），瓶颈在 api.anthropic.com 路由/链路。',
            summary: '网页可达（420ms），但 api.anthropic.com 耗时达 3.20s。',
          },
        },
      },
    });

    const md = generateMarkdownCard(state, { siteUrl: 'https://ipqc.cc' });
    expect(md).toContain('接口已连通 · 机房出口');
    expect(md).toContain('多域名实测耗时');
    expect(md).toContain('网页 420ms / API 3.20s（出口一致）');
    expect(md).toContain('多域名排障提示');
    expect(md).not.toContain('203.0.113.42');
    expect(md).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc)');
    expect(md).not.toContain('能用');

    const summary = generateStructuredSummary(state);
    expect(summary.platforms.claude?.displayLabel).toBe('接口已连通 · 机房出口');
    expect(summary.platforms.claude?.routingConsistent).toBe(true);
    expect(summary.platforms.claude?.endpoints).toHaveLength(2);
  });

  it('includes focused AI environment assessment in Markdown, SVG card, and structured summary with strict IP masking', () => {
    const state = makeSampleState({
      aiAssessments: {
        claude: {
          platform: 'claude',
          score: 44,
          riskIndex: 56,
          tier: 'high',
          tierLabel: '高危风控特征',
          banLikelihoodLabel: '高风控风险',
          summary: 'Claude 综合环境分 44，涉及主出口 203.0.113.42 与次级出口 198.51.100.240。',
          disclaimer: AI_RISK_DISCLAIMER,
          hardCapApplied: {
            cap: 44,
            reason: '高频公共 VPS 机房段（203.0.113.42），上限 ≤ 44',
          },
          factors: [
            {
              id: 'dirty_vps',
              category: 'ip',
              label: '高频公共 VPS 机房段（Vultr · 203.0.113.42）',
              impact: -28,
              hardCap: 44,
              severity: 'high',
              detail: '高频公共 VPS',
            },
            {
              id: 'webrtc_global_leak',
              category: 'leak',
              label: '国外 WebRTC STUN 观察到 198.51.100.240',
              impact: -22,
              hardCap: 44,
              severity: 'critical',
              detail: '观察到额外公网地址',
            },
          ],
          checks: [],
          priorityActions: [],
          evaluatedIp: '203.0.113.42',
          mode: 'self',
          isPartial: false,
        },
      },
    });

    // Markdown export with focusPlatform (default masked)
    const md = buildMarkdownReport(state, {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'claude',
    });
    expect(md).toContain('Claude 综合环境分');
    expect(md).toContain('**44 / 100**（高危风控特征 · 高风控风险）');
    expect(md).toContain('Claude 主要风控因子');
    expect(md).toContain('风控上限触发');
    expect(md).toContain(AI_RISK_DISCLAIMER);
    expect(md).not.toContain('203.0.113.42');
    expect(md).not.toContain('198.51.100.240');
    expect(md).toContain('203.0.113.***');
    expect(md).toContain('198.51.100.***');
    expect(md).toContain('[ipqc.cc Claude IP 检测](https://ipqc.cc/claude)');
    expect(md).not.toContain('能用');

    // Even when maskPrimaryIp=false, secondary IP inside risk factor MUST stay masked
    const mdRevealPrimary = generateMarkdownCard(state, {
      focusPlatform: 'claude',
      maskPrimaryIp: false,
    });
    expect(mdRevealPrimary).toContain('203.0.113.42');
    expect(mdRevealPrimary).not.toContain('198.51.100.240');
    expect(mdRevealPrimary).toContain('198.51.100.***');

    // Card data URL export
    const cardUrl = renderExportCardDataUrl(state, { focusPlatform: 'claude' });
    expect(cardUrl.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    const decodedSvg = decodeURIComponent(cardUrl.slice('data:image/svg+xml;charset=utf-8,'.length));
    expect(decodedSvg).toContain('Claude 综合环境分：44 / 100');
    expect(decodedSvg).toContain('高危风控特征 · 高风控风险');
    expect(decodedSvg).toContain('风控上限：≤ 44');
    expect(decodedSvg).toContain('IP Geolocation by DB-IP');
    expect(decodedSvg).not.toContain('203.0.113.42');
    expect(decodedSvg).not.toContain('198.51.100.240');
    expect(decodedSvg).not.toContain('能用');

    // Safe filenames never leak raw IP when masked
    expect(buildSafeExportFilename(state, { focusPlatform: 'claude' })).toBe(
      'ipqc-claude-report-20261209.png',
    );
    expect(
      buildSafeExportFilename(state, { focusPlatform: 'claude', maskPrimaryIp: false }),
    ).toBe('ipqc-claude-203.0.113.42.png');

    // Structured summary + highlights
    const summary = generateStructuredSummary(state, { focusPlatform: 'claude' });
    expect(summary.sourceUrl).toBe('https://ipqc.cc/claude');
    expect(summary.focusedAssessment?.score).toBe(44);
    expect(summary.focusedAssessment?.banLikelihoodLabel).toBe('高风控风险');
    expect(summary.focusedAssessment?.topRiskFactors).toHaveLength(2);
    expect(summary.focusedAssessment?.summary).not.toContain('203.0.113.42');
    expect(summary.focusedAssessment?.summary).not.toContain('198.51.100.240');

    expect(buildAiExportHighlights(state, 'gemini')).toBeNull();
  });

  it('points Markdown source link to focused platform path unless exporting plaintext primary-IP lookup', () => {
    const claudeSelfMd = generateMarkdownCard(makeSampleState({ mode: 'self' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'claude',
      maskPrimaryIp: false,
    });
    expect(claudeSelfMd).toContain('[ipqc.cc Claude IP 检测](https://ipqc.cc/claude)');

    const chatgptMaskedLookupMd = generateMarkdownCard(makeSampleState({ mode: 'lookup' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'chatgpt',
      maskPrimaryIp: true,
    });
    expect(chatgptMaskedLookupMd).toContain('[ipqc.cc ChatGPT IP 检测](https://ipqc.cc/chatgpt)');
    expect(chatgptMaskedLookupMd).not.toContain('/?ip=');

    const geminiSelfMd = generateMarkdownCard(makeSampleState({ mode: 'self' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'gemini',
    });
    expect(geminiSelfMd).toContain('[ipqc.cc Gemini IP 检测](https://ipqc.cc/gemini)');

    const plainLookupMd = generateMarkdownCard(makeSampleState({ mode: 'lookup' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'claude',
      maskPrimaryIp: false,
    });
    expect(plainLookupMd).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/?ip=203.0.113.42)');
  });
});
