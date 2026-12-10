import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CorrectionForm } from '@/components/corrections/CorrectionForm';
import { UiProvider } from '@/components/layout/ToastProvider';
import { DetailsSection } from '@/components/inspector/DetailsSection';
import { CliLinkageWidget } from '@/components/ui/CliLinkageWidget';
import { resolveShareCardScore } from '@/components/ui/ExportActions';
import { getIpTypeTone, maskPtrTemplate as maskPtrTemplateToken } from '@/components/ui/theme-tokens';
import { VerdictHeadline } from '@/components/ui/VerdictHeadline';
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
import { formatDisplayPtr, maskPtrHostname, maskPtrTemplate } from '../utils';
import { AI_RISK_DISCLAIMER } from '@/lib/scoring';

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
    expect(md).not.toContain('AI 平台（网络层）');
    expect(md).toContain('仅支持本机出口实测');
    expect(md).toContain('公开规则 · 地理数据 DB-IP · 中立无广');
    expect(md).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);
    expect(md).toContain('DB-IP');
    expect(md).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)');
    expect(md).not.toContain('能用');

    const selfMd = generateMarkdownCard(makeSampleState({ mode: 'self' }), {
      siteUrl: 'https://ipqc.cc',
    });
    expect(selfMd).toContain('AI 平台（网络层）');
    expect(selfMd).toContain(PLATFORM_DISCLAIMER);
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
    expect('modelVersion' in summary).toBe(false);
    expect(JSON.stringify(summary)).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);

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
    const publicVersionRe = /\b(?:ai-)?v\d+\.\d+/i;
    expect(generateMarkdownCard(makeSampleState())).not.toMatch(publicVersionRe);
    expect(generateMarkdownCard(withoutModelVersion)).not.toMatch(publicVersionRe);
    expect(generateMarkdownCard(withoutModelVersion)).toContain('公开规则 · 地理数据 DB-IP · 中立无广');
    expect(JSON.stringify(generateStructuredSummary(withoutModelVersion))).not.toMatch(
      publicVersionRe,
    );
    const svgUrl = renderExportCardDataUrl(makeSampleState());
    expect(decodeURIComponent(svgUrl)).not.toMatch(publicVersionRe);
    const svgUrlNoVersion = renderExportCardDataUrl(withoutModelVersion);
    expect(decodeURIComponent(svgUrlNoVersion)).not.toMatch(publicVersionRe);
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
    expect(md).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)');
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

  it('always points Markdown source link to canonical home or AI platform URL without /?ip=, and excludes AI sections in lookup mode', () => {
    const claudeSelfMd = generateMarkdownCard(makeSampleState({ mode: 'self' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'claude',
      maskPrimaryIp: false,
    });
    expect(claudeSelfMd).toContain('[ipqc.cc Claude IP 检测](https://ipqc.cc/claude)');
    expect(claudeSelfMd).not.toContain('/?ip=');

    const chatgptMaskedLookupMd = generateMarkdownCard(makeSampleState({ mode: 'lookup' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'chatgpt',
      maskPrimaryIp: true,
    });
    expect(chatgptMaskedLookupMd).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)');
    expect(chatgptMaskedLookupMd).not.toContain('/chatgpt');
    expect(chatgptMaskedLookupMd).not.toContain('/?ip=');
    expect(chatgptMaskedLookupMd).not.toContain('AI 平台（网络层）');
    expect(buildAiExportHighlights(makeSampleState({ mode: 'lookup' }), 'chatgpt')).toBeNull();
    expect(generateStructuredSummary(makeSampleState({ mode: 'lookup' })).platforms).toEqual({
      claude: null,
      chatgpt: null,
      gemini: null,
    });

    const geminiSelfMd = generateMarkdownCard(makeSampleState({ mode: 'self' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'gemini',
    });
    expect(geminiSelfMd).toContain('[ipqc.cc Gemini IP 检测](https://ipqc.cc/gemini)');
    expect(geminiSelfMd).not.toContain('/?ip=');

    const plainLookupClaudeMd = generateMarkdownCard(makeSampleState({ mode: 'lookup' }), {
      siteUrl: 'https://ipqc.cc',
      focusPlatform: 'claude',
      maskPrimaryIp: false,
    });
    expect(plainLookupClaudeMd).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)');
    expect(plainLookupClaudeMd).not.toContain('/claude');
    expect(plainLookupClaudeMd).not.toContain('/?ip=');

    const plainLookupHomeMd = generateMarkdownCard(makeSampleState({ mode: 'lookup' }), {
      siteUrl: 'https://ipqc.cc',
      maskPrimaryIp: false,
    });
    expect(plainLookupHomeMd).toContain('[ipqc.cc 中文 IP 纯净度质检](https://ipqc.cc/)');
    expect(plainLookupHomeMd).not.toContain('/?ip=');
  });

  it('resolveShareCardScore displays AI assessment score on AI pages and general purity score on home page without versions', () => {
    const stateWithAi = makeSampleState({
      aiAssessments: {
        claude: {
          platform: 'claude',
          score: 44,
          riskIndex: 56,
          tier: 'high',
          tierLabel: '高危风控特征',
          banLikelihoodLabel: '高风控风险',
          summary: 'Claude 综合环境分 44',
          disclaimer: AI_RISK_DISCLAIMER,
          hardCapApplied: null,
          factors: [],
          checks: [],
          priorityActions: [],
          evaluatedIp: '203.0.113.42',
          mode: 'self',
          isPartial: false,
        },
      },
    });

    const homeScore = resolveShareCardScore(stateWithAi);
    expect(homeScore.mode).toBe('purity');
    expect(homeScore.scoreValue).toBe('78');
    expect(homeScore.badgeText).toBe('纯净');
    expect(JSON.stringify(homeScore)).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);

    const claudeScore = resolveShareCardScore(stateWithAi, 'claude');
    expect(claudeScore.mode).toBe('ai');
    expect(claudeScore.scoreValue).toBe('44');
    expect(claudeScore.scoreHeading).toBe('Claude 环境评分');
    expect(claudeScore.badgeText).toBe('高危风控特征 · 高风控风险');
    expect(claudeScore.titleText).toContain('Claude');
    expect(JSON.stringify(claudeScore)).not.toMatch(/\b(?:ai-)?v\d+\.\d+/i);
  });

  it('masks PTR hostnames down to registrable domain suffix when maskIp is true and preserves full PTR when false', () => {
    expect(maskPtrHostname('  c-73-158-20-5.hsd1.ca.comcast.net  ', false)).toBe(
      'c-73-158-20-5.hsd1.ca.comcast.net',
    );
    expect(maskPtrHostname('c-73-158-20-5.hsd1.ca.comcast.net', true)).toBe('***.comcast.net');
    expect(maskPtrHostname('67-223-196-10.haxtuntel.net', true)).toBe('***.haxtuntel.net');
    expect(maskPtrHostname('c5850-a2-1-62-147-0-10.dial.proxad.net', true)).toBe('***.proxad.net');

    // Multi-part public suffixes (.ne.jp, .co.uk, .com.sg, .net.cn, .com.au, etc.)
    expect(maskPtrHostname('p1234.ocn.ne.jp', true)).toBe('***.ocn.ne.jp');
    expect(maskPtrHostname('abc.btcentralplus.co.uk', true)).toBe('***.btcentralplus.co.uk');
    expect(maskPtrHostname('host.example.or.jp', true)).toBe('***.example.or.jp');
    expect(maskPtrHostname('host.example.ad.jp', true)).toBe('***.example.ad.jp');
    expect(maskPtrHostname('host.example.co.jp', true)).toBe('***.example.co.jp');
    expect(maskPtrHostname('dyn.singnet.com.sg', true)).toBe('***.singnet.com.sg');
    expect(maskPtrHostname('dyn.isp.net.sg', true)).toBe('***.isp.net.sg');
    expect(maskPtrHostname('dyn.chinatelecom.com.cn', true)).toBe('***.chinatelecom.com.cn');
    expect(maskPtrHostname('dyn.isp.net.cn', true)).toBe('***.isp.net.cn');
    expect(maskPtrHostname('dyn.hinet.com.tw', true)).toBe('***.hinet.com.tw');
    expect(maskPtrHostname('dyn.isp.net.tw', true)).toBe('***.isp.net.tw');
    expect(maskPtrHostname('dyn.netvigator.com.hk', true)).toBe('***.netvigator.com.hk');
    expect(maskPtrHostname('dyn.charity.org.uk', true)).toBe('***.charity.org.uk');
    expect(maskPtrHostname('dyn.uni.ac.uk', true)).toBe('***.uni.ac.uk');
    expect(maskPtrHostname('dyn.telstra.com.au', true)).toBe('***.telstra.com.au');
    expect(maskPtrHostname('dyn.isp.net.au', true)).toBe('***.isp.net.au');

    // IPv6 PTR & reverse arpa zones
    expect(
      maskPtrHostname(
        '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.ip6.arpa',
        true,
      ),
    ).toBe('***.ip6.arpa');
    expect(maskPtrHostname('2001-db8-1--5.rev.isp.net', true)).toBe('***.isp.net');
    expect(maskPtrHostname('5.20.158.73.in-addr.arpa', true)).toBe('***.in-addr.arpa');

    // Edge cases: trailing dot, 1-2 label hostnames, 3-label multi-part ccTLD, raw IP literal
    expect(maskPtrHostname('host.example.com.', true)).toBe('***.example.com');
    expect(maskPtrHostname('73-158-20-5.net', true)).toBe('***.net');
    expect(maskPtrHostname('12-34.co.uk', true)).toBe('***.co.uk');
    expect(maskPtrHostname('localhost', true)).toBe('***');
    expect(maskPtrHostname('73.158.20.5', true)).toBe('***');
    expect(maskPtrHostname('', true)).toBe('');
  });

  it('formats all 4 PTR states cleanly and toggles hostname masking', () => {
    expect(formatDisplayPtr(undefined, true)).toBe('未查询 PTR');
    expect(
      formatDisplayPtr(
        { status: 'not_queried', hostname: null, forwardConfirmed: false, ownershipVerified: false },
        true,
      ),
    ).toBe('未查询 PTR');
    expect(
      formatDisplayPtr(
        { status: 'nxdomain', hostname: null, forwardConfirmed: false, ownershipVerified: false },
        true,
      ),
    ).toBe('无 PTR 记录');
    expect(
      formatDisplayPtr(
        { status: 'error', hostname: null, forwardConfirmed: false, ownershipVerified: false },
        true,
      ),
    ).toBe('PTR 查询超时/失败');

    const comcastPtr = {
      status: 'found' as const,
      hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
      forwardConfirmed: true,
      ownershipVerified: true,
    };
    const maskedStr = formatDisplayPtr(comcastPtr, true);
    expect(maskedStr).toContain('***.comcast.net');
    expect(maskedStr).not.toContain('73-158-20-5');
    expect(maskedStr).toContain('FCrDNS 正向回验通过');
    expect(maskedStr).toContain('已核验运营商归属');

    const unmaskedStr = formatDisplayPtr(comcastPtr, false);
    expect(unmaskedStr).toContain('c-73-158-20-5.hsd1.ca.comcast.net');

    expect(
      formatDisplayPtr(
        {
          status: 'found',
          hostname: '67-223-196-10.haxtuntel.net',
          forwardConfirmed: false,
          ownershipVerified: false,
        },
        true,
      ),
    ).toBe('***.haxtuntel.net（未通过正向回验）');
  });

  it('includes sanitized ipTypeEvidence and PTR (masked by default, full when unmasked) in Markdown, SVG, and structured summary', () => {
    const base = makeSampleState();
    const state = makeSampleState({
      mode: 'lookup',
      ipReport: {
        ...base.ipReport!,
        ip: '73.158.20.5',
        ipType: 'residential',
        ipTypeLabel: '住宅家宽',
        ipTypeEvidence: 'AS7922 Comcast Cable · 已知住宅宽带白名单 · 反向解析已验证归属（参考 73.158.20.5）',
        ptr: {
          status: 'found',
          hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
          forwardConfirmed: true,
          ownershipVerified: true,
        },
      },
      targetIp: '73.158.20.5',
    });

    const maskedMd = generateMarkdownCard(state);
    expect(maskedMd).toContain('***.comcast.net');
    expect(maskedMd).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');
    expect(maskedMd).toContain('AS7922 Comcast Cable');
    expect(maskedMd).not.toContain('73.158.20.5');
    expect(maskedMd).toContain('73.158.20.***');

    const unmaskedMd = generateMarkdownCard(state, { maskPrimaryIp: false });
    expect(unmaskedMd).toContain('c-73-158-20-5.hsd1.ca.comcast.net');
    expect(unmaskedMd).toContain('73.158.20.5');

    const maskedSummary = generateStructuredSummary(state) as ReturnType<
      typeof generateStructuredSummary
    > & { ipTypeEvidence?: string | null; ptr?: string };
    expect(maskedSummary.ptr).toContain('***.comcast.net');
    expect(maskedSummary.ptr).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');
    expect(maskedSummary.ipTypeEvidence).toContain('AS7922 Comcast Cable');
    expect(maskedSummary.ipTypeEvidence).not.toContain('73.158.20.5');

    const unmaskedSummary = generateStructuredSummary(state, {
      maskPrimaryIp: false,
    }) as ReturnType<typeof generateStructuredSummary> & {
      ipTypeEvidence?: string | null;
      ptr?: string;
    };
    expect(unmaskedSummary.ptr).toContain('c-73-158-20-5.hsd1.ca.comcast.net');

    const maskedSvg = decodeURIComponent(renderExportCardDataUrl(state));
    expect(maskedSvg).toContain('***.comcast.net');
    expect(maskedSvg).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');

    const unmaskedSvg = decodeURIComponent(
      renderExportCardDataUrl(state, { maskPrimaryIp: false }),
    );
    expect(unmaskedSvg).toContain('c-73-158-20-5.hsd1.ca.comcast.net');
  });

  it('uses neutral/warn tones for isp_unverified & backbone_transit, highlights them in VerdictHeadline with .hl-neutral, and includes new CorrectionForm options', () => {
    expect(getIpTypeTone('isp_unverified', 'isp_unverified')).toBe('neutral');
    expect(getIpTypeTone('business', 'backbone_transit')).toBe('warn');
    expect(getIpTypeTone('datacenter', 'known_datacenter')).toBe('warn');
    expect(getIpTypeTone('residential', 'known_residential_whitelist')).toBe('ok');

    const backboneHtml = renderToStaticMarkup(
      React.createElement(VerdictHeadline, {
        headline: '该地址属于骨干网（85 分），未发现明显露馅或 WebRTC 暴露了真实出口。',
      }),
    );
    expect(backboneHtml).toContain('<em class="hl-neutral">骨干网</em>');
    expect(backboneHtml).not.toContain('<em class="hl-good">未发现明显露馅</em>');
    expect(backboneHtml).not.toContain('<em class="hl-bad">WebRTC 暴露了真实出口</em>');

    const transitHtml = renderToStaticMarkup(
      React.createElement(VerdictHeadline, {
        headline: '该地址本身较干净，属于骨干转接网络。',
      }),
    );
    expect(transitHtml).toContain('<em class="hl-neutral">骨干转接网络</em>');

    const unverifiedHtml = renderToStaticMarkup(
      React.createElement(VerdictHeadline, {
        headline: '该地址属于运营商网络 · 未确认家宽（96 分）。',
      }),
    );
    expect(unverifiedHtml).toContain('<em class="hl-neutral">运营商网络 · 未确认家宽</em>');

    const formHtml = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(CorrectionForm, null)),
    );
    expect(formHtml).toContain('value="backbone_transit"');
    expect(formHtml).toContain('实际应为：骨干网（骨干转接网络）');
    expect(formHtml).not.toContain('骨干网 · 非家宽');
    expect(formHtml).toContain('value="isp_unverified"');
    expect(formHtml).toContain('实际应为：运营商网络 · 未确认家宽');
  });

  it('masks PTR templates strictly against decimal/separated IP leaks and omits AI sections in homepage export & widgets', () => {
    expect(maskPtrTemplateToken).toBe(maskPtrTemplate);
    expect(maskPtrTemplate('c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net', false)).toBe(
      'c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net',
    );
    expect(maskPtrTemplate('c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net', true)).toBe(
      '***.comcast.net',
    );
    expect(maskPtrTemplate('foo.73_158_20_5.co.uk', true)).toBe('***.co.uk');
    expect(maskPtrTemplate('foo.3325256746.com', true)).toBe('***.com');
    expect(maskPtrTemplate('host.198-51-100-42', true)).toBe('***');

    const homeState = makeSampleState({
      platforms: { claude: null, chatgpt: null, gemini: null },
      aiAssessments: {},
      platformStability: {},
    });
    expect(getPendingDimensions({ ...homeState, phase: 'probing' }, { includeAiPlatforms: false })).not.toContain(
      'Claude 接口探测',
    );

    const homeMd = generateMarkdownCard(homeState);
    expect(homeMd).not.toContain('AI 平台');
    expect(homeMd).not.toContain(PLATFORM_DISCLAIMER);
    expect(homeMd).toContain('多站出口');

    const homeSvg = decodeURIComponent(renderExportCardDataUrl(homeState));
    expect(homeSvg).not.toContain('AI 平台');
    expect(homeSvg).not.toContain(PLATFORM_DISCLAIMER);

    const cliHtml = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(CliLinkageWidget, { autoStart: false })),
    );
    expect(cliHtml).not.toContain('https://api.anthropic.com/v1/models');

    const base = makeSampleState();
    const richDetailsState = makeSampleState({
      mode: 'lookup',
      ipReport: {
        ...base.ipReport!,
        ip: '73.158.20.5',
        ptr: {
          status: 'found',
          hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
          forwardConfirmed: true,
          ownershipVerified: true,
          template: 'c-{oct1}-{oct2}-{oct3}-{oct4}.hsd1.ca.comcast.net',
          keywordHits: { hosting: [], access: ['hsd'], staticBusiness: [] },
        },
        asnScale: {
          ipv4Announced: 4128768,
          allocatedDate: '1997-02-14',
          isTier1: false,
        },
        dnsblStats: {
          applicable: 9,
          succeeded: 9,
          listed: 1,
          failed: 0,
        },
        dnsblResults: [
          {
            zoneId: 'dronebl',
            name: 'DroneBL',
            category: 'attack',
            status: 'listed',
            codes: ['17'],
            meaning: '检测到开放/自动扫描代理风险',
          },
        ],
        bgpAdjacency: {
          scope: 'origin_asn',
          collectors: ['route-views2', 'rrc00'],
          snapshotDate: '2026-12-10',
          neighbors: [{ asn: 174, name: 'Cogent', observedPaths: 42, tier1: true }],
          secondHop: [{ asn: 3356, via: 174 }],
        },
      },
    });
    const detailsHtml = renderToStaticMarkup(
      React.createElement(
        UiProvider,
        null,
        React.createElement(DetailsSection, {
          scanState: richDetailsState,
          maskIp: true,
          initialMounted: true,
        }),
      ),
    );
    expect(detailsHtml).toContain('适用 9 家 · 成功 9 家 · 列入 1 家 · 失败 0 家');
    expect(detailsHtml).toContain('DroneBL');
    expect(detailsHtml).toContain('4,128,768');
    expect(detailsHtml).toContain('RIR 登记的分配日期');
    expect(detailsHtml).toContain('统计对象：源 ASN 聚合观测路由数');
    expect(detailsHtml).toContain('***.comcast.net');
    expect(detailsHtml).not.toContain('hsd1.ca');
    expect(detailsHtml).toContain('id="registry"');
    expect(detailsHtml).not.toContain('AI 平台实测');
  });

  it('masks IP/PTR inside subleaseInfo, externalConsensus, exposedServices, and extended risk flags across exports', () => {
    const base = makeSampleState();
    const extState = {
      ...base,
      ipReport: {
        ...base.ipReport!,
        ip: '73.158.20.5',
        ptr: {
          status: 'found' as const,
          hostname: 'c-73-158-20-5.hsd1.ca.comcast.net',
          forwardConfirmed: true,
          ownershipVerified: true,
        },
        flags: {
          ...base.ipReport!.flags,
          isResidentialProxy: true,
          isSubleased: true,
        },
        subleaseInfo: {
          status: 'subleased_hosting' as const,
          label: '运营商子段外租托管（伪双 ISP）',
          asnOrg: 'British Telecom',
          registrantOrg: 'Hosting Co Ltd',
          evidence: '目标 73.158.20.5 PTR c-73-158-20-5.hsd1.ca.comcast.net 存在外租托管特征',
        },
        asnTraffic: {
          humanRatio: 0.22,
          botRatio: 0.78,
          windowDays: 30,
          source: 'Cloudflare Radar',
        },
        externalConsensus: {
          checkedSources: 3,
          succeededSources: 3,
          proxyVotes: 2,
          vpnVotes: 0,
          hostingVotes: 1,
          abuserVotes: 1,
          sources: [
            {
              id: 'ipapi_is',
              label: '多源代理库',
              status: 'hit' as const,
              flags: ['residential_proxy', 'node 73.158.20.5'],
              scope: 'ip' as const,
              observedAt: '2026-12-10T01:00:00Z',
            },
          ],
        },
        exposedServices: {
          ports: [80, 443],
          tags: ['http', 'host 73.158.20.5'],
          cpes: ['cpe:/a:nginx:nginx'],
          observedAt: '2026-12-10T01:00:00Z',
          source: 'Shodan InternetDB',
        },
      },
    } as FullScanState;

    const md = generateMarkdownCard(extState, { maskPrimaryIp: true });
    expect(md).toContain('商业住宅代理信号');
    expect(md).toContain('运营商子段外租托管（伪双 ISP）');
    expect(md).toContain('人类 22.0% · 机器 78.0%');
    expect(md).toContain('近期观测到对外服务端口：80, 443');
    expect(md).toContain('73.158.20.***');
    expect(md).toContain('***.comcast.net');
    expect(md).not.toContain('73.158.20.5');
    expect(md).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');

    const svg = decodeURIComponent(renderExportCardDataUrl(extState, { maskPrimaryIp: true }));
    expect(svg).toContain('商业住宅代理信号');
    expect(svg).not.toContain('73.158.20.5');
    expect(svg).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');

    const summary = generateStructuredSummary(extState, { maskPrimaryIp: true });
    expect(summary.subleaseSummary).toContain('73.158.20.***');
    expect(summary.subleaseSummary).not.toContain('73.158.20.5');
    expect(summary.subleaseSummary).not.toContain('c-73-158-20-5.hsd1.ca.comcast.net');
    expect(summary.exposedServicesSummary).toContain('80, 443');
    expect(summary.exposedServicesSummary).not.toContain('73.158.20.5');
  });
});
