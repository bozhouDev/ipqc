import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/chatgpt',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { EnClaudeIdentityCard } from '@/components/en/EnClaudeIdentityCard';
import { formatEnClaudeLocLine } from '@/components/en/EnClaudeWorkbench';
import { ClaudeToolWorkbench } from '@/components/ai-page/ClaudeToolWorkbench';
import {
  buildFourChapters,
  FingerprintControllabilityPanel,
  FingerprintWorkbench,
  resolveFingerprintItemGuide,
} from '@/components/fingerprint/FingerprintWorkbench';
import {
  AiEnvironmentMatrix,
  formatCompactEnvValue,
  isBackboneTransitEnvCheck,
  resolveEnvCheckActionGuide,
} from '@/components/inspector/AiEnvironmentMatrix';
import {
  advancedPanelReducer,
  ChatGptWorkbench,
  ClaudeWorkbench,
  GeminiWorkbench,
  PlatformDomainPillStrip,
  PlatformEndpointDiagnosticSection,
  resolveGeminiDualTrackStatus,
} from '@/components/inspector/AiPlatformWorkbenches';
import {
  AiRiskHeroCard,
  buildScoreExplanationContent,
} from '@/components/inspector/AiRiskHeroCard';
import { UiProvider } from '@/components/layout/ToastProvider';
import { HomeTasks } from '@/components/purity/HomeTasks';
import { PurityHome, type PurityHomeProps } from '@/components/purity/PurityHome';
import {
  ActionGuideCard,
  adaptGuideForLookupMode,
  resolveGuideDeviceState,
} from '@/components/ui/ActionGuideCard';
import { ChecklistSection } from '@/components/ui/ChecklistSection';
import { FaqAccordion } from '@/components/ui/FaqAccordion';
import {
  buildClaudeCheckupModel,
  buildTerminalDeepCommands,
  EMPTY_MANUAL_CHECKS,
} from '@/lib/ai-page/checkup-model';
import { buildAiPageView } from '@/lib/ai-page/view-model';
import { EGRESS, makeAssessment, makeVerdict } from '@/lib/ai-page/__tests__/fixtures';
import {
  buildApiBlockedActionGuide,
  buildCliMismatchActionGuide,
  buildDnsActionGuide,
  buildEnCliMismatchActionGuide,
  buildEnGeolocationActionGuide,
  buildEnWebRtcActionGuide,
  buildExitReputationActionGuide,
  buildGeolocationActionGuide,
  buildIpv6ActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';
import {
  classifyNetworkAndEnvRiskReasons,
  evaluateChatGptVerdict,
  evaluateClaudeVerdict,
  evaluateGeminiVerdict,
} from '@/lib/probes/ai-platforms';
import { buildPrioritySuggestions } from '@/lib/probes/environment';
import {
  buildFingerprintDossier,
  estimateLocalEntropy,
  type DossierControllabilityItem,
  type LocalFingerprintSnapshot,
} from '@/lib/probes/fingerprint-profile';
import { parseIp } from '@/lib/datasets/ip-utils';
import type { OfflineLookupResult } from '@/lib/datasets/store';
import {
  buildClaudeEnMarkdownCard,
  buildEnClaudeViewModel,
  EN_HAN_CHAR_RE,
  safeEnString,
} from '@/lib/en/claude-en-view';
import { resolveIpsteadyPromoDecision } from '@/lib/promo/ipsteady-scenarios';
import {
  getDirectBlacklistHitCount,
  hasDirectBlacklistHit,
  isExternalAbuseOnly,
} from '@/lib/purity/blacklist-fact';
import { buildPurityView, buildVerdict } from '@/lib/purity/view-model';
import { makeReport, makeSplitState, probe } from '@/lib/purity/__tests__/fixtures';
import { evaluateIpReport } from '@/lib/scoring';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import type {
  AiEnvCheckItem,
  DnsLeakReport,
  FixSuggestion,
  FullScanState,
  ProbeResult,
  WebRtcReport,
} from '@/types/ipqc';

const FORBIDDEN_ZH_RE =
  /能用|保证不封|保活|必过|露馅|真实出口|规则配置|绕过|Clash|Surge|Shadowrocket|Mihomo|V2Ray|Sing-box|小火箭|ANTHROPIC_BASE_URL|转为通过|变为通过|显示通过|v1\.\d/i;

function renderPurity(
  state: FullScanState,
  report: ReturnType<typeof makeReport>,
  overrides: Partial<PurityHomeProps> = {},
): string {
  const noop = () => {};
  const props: PurityHomeProps = {
    state,
    report,
    mounted: true,
    isLookup: state.mode === 'lookup',
    isScanning: false,
    isStageError: false,
    displayIpRaw: report.ip,
    displayIpText: '203.0.***.16',
    geoSummary: '美国 · 洛杉矶',
    maskIp: true,
    copiedIp: false,
    status: { text: '检测完成', tone: 'warn' },
    onCopyIp: noop,
    onToggleMask: noop,
    onRetest: noop,
    onBackToSelf: noop,
    onLookupIp: noop,
    onOpenSearch: noop,
    searchSlot: null,
    aiLinksSlot: null,
    exportSlot: null,
    detailsSlot: null,
    detailsOpen: false,
    onToggleDetails: noop,
    onWhy: noop,
    ...overrides,
  };
  return renderToStaticMarkup(
    React.createElement(UiProvider, null, React.createElement(PurityHome, props)),
  );
}

describe('Core pages visual hierarchy & 1-click ActionGuide closure', () => {
  it.each(['1.1.1.1', '8.8.8.8'])('首页出口为 1.1.1.1 和 %s 时均保留「查分流」入口', (secondIp) => {
    const state = makeSplitState(makeReport());
    const [first, second] = state.egress!.data!.endpoints;
    first.ip = '1.1.1.1';
    second.ip = secondIp;
    const html = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(HomeTasks, { state })),
    );
    expect(html).toContain('href="/ip-outbound-test"');
    expect(html).toContain('查分流</a>');
  });

  it('1. ChecklistSection renders ActionGuideTrigger on the main row (outside accordion), uses 详情 toggle only with extra detail, and renders single compact strip when 0 findings', () => {
    const withDetail: FixSuggestion = {
      id: 'ai_dns_leak',
      priority: 1,
      severity: 'critical',
      title: '测试域名全部经过国内 DNS（203.0.113.16）',
      action: '先在浏览器把安全 DNS 改为「开启 + 自定义」，若打不开网页再改关闭。',
      detail: '底层原理补充',
      observed: '解析器均为国内运营商（203.0.113.16）',
      whenToCare: '海外出口但全部走国内解析时。',
      guide: buildDnsActionGuide('all_cn'),
      category: 'environment',
    };
    const withoutExtraDetail: FixSuggestion = {
      id: 'ai_ipv6_mismatch',
      priority: 2,
      severity: 'high',
      title: 'IPv6 与 IPv4 出口不在同一国家',
      action: '在系统网络里将 IPv6 改为仅本地链接或取消勾选 TCP/IPv6。',
      detail: '',
      guide: buildIpv6ActionGuide(),
      category: 'routing',
    };

    const html = renderToStaticMarkup(
      React.createElement(ChecklistSection, {
        suggestions: [withDetail, withoutExtraDetail],
        isScanning: false,
        phase: 'complete',
        isLookupMode: false,
        maskIp: true,
        onRetest: vi.fn(),
      }),
    );

    expect(html).toContain('怎么改？看步骤');
    expect(html).not.toContain('>怎么改<');
    expect(html).toContain('>详情<');
    const firstTriggerIdx = html.indexOf('qc-guide-trigger-row');
    const firstAccordionIdx = html.indexOf('accordion-grid');
    expect(firstTriggerIdx).toBeGreaterThan(-1);
    expect(firstAccordionIdx).toBeGreaterThan(-1);
    expect(firstTriggerIdx).toBeLessThan(firstAccordionIdx);

    const accordionCount = (html.match(/class="accordion-grid"/g) ?? []).length;
    expect(accordionCount).toBe(1);
    expect(html).not.toContain('203.0.113.16');
    expect(html).toContain('data-replay-block=""');
    expect(html).not.toMatch(FORBIDDEN_ZH_RE);

    // 无异常时保持极轻单行，不再渲染重复大块绿色空卡片
    const emptyHtml = renderToStaticMarkup(
      React.createElement(ChecklistSection, {
        suggestions: [],
        isScanning: false,
        phase: 'complete',
        isLookupMode: false,
      }),
    );
    expect(emptyHtml).toContain('优先核对：未发现需重点处理的异常');
    expect(emptyHtml).not.toContain('未见异常');
    expect(emptyHtml).toContain('data-replay-block=""');
  });

  it('2. AiEnvironmentMatrix renders dedicated full-width drawer, accurate 5-status counts, never misclassifies backbone transit or unknown IP reputation as datacenter', () => {
    const dnsFail: AiEnvCheckItem = {
      key: 'dns_leak',
      title: 'DNS 解析归属',
      status: 'fail',
      currentValue: '全部经过中国大陆 DNS（203.0.113.16）',
      recommendedValue: '与出口同区或公共加密 DNS',
      detail: '观测到中国电信 DNS（203.0.113.16）',
    };
    const webrtcWarn: AiEnvCheckItem = {
      key: 'webrtc_leak',
      title: 'WebRTC 公网地址',
      status: 'warn',
      currentValue: '国外 STUN 暴露额外公网地址',
      recommendedValue: '仅保留 mDNS 或与出口一致',
      detail: 'STUN 观察到额外地址',
    };
    const backboneNotice: AiEnvCheckItem = {
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'notice',
      currentValue: '运营商网络 · 骨干转接网络（Level 3）',
      recommendedValue: '干净住宅/移动宽带，无黑名单与重度邻居污染',
      detail: '当前出口纯净度 85 分，主要观察项：骨干转接网络（Level 3）。',
    };
    const stabilityUnknown: AiEnvCheckItem = {
      key: 'ip_stability',
      title: '7 日出口 IP 稳定性',
      status: 'unknown',
      currentValue: '暂无 7 日历史对照记录',
      recommendedValue: '保持稳定出口',
      detail: '首次访问暂无历史。',
    };
    const regionPass: AiEnvCheckItem = {
      key: 'region',
      title: '地区合规性',
      status: 'pass',
      currentValue: '美国 · 支持地区',
      recommendedValue: '支持地区',
      detail: '不在受限名单内',
    };

    // 5 状态计数分别展示 + 展开抽屉独立位于网格下方（不撑空相邻卡片）
    const failHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: [dnsFail, webrtcWarn, backboneNotice, stabilityUnknown, regionPass],
        isLoading: false,
        isLookup: false,
        maskIp: true,
        defaultOpenKey: 'dns_leak',
        onRetest: vi.fn(),
        platformName: 'ChatGPT',
      }),
    );
    expect(failHtml).toContain('1 项异常');
    expect(failHtml).toContain('1 项留意');
    expect(failHtml).toContain('1 项提示');
    expect(failHtml).toContain('1 项未测');
    expect(failHtml).toContain('1 项正常');
    expect(failHtml).toContain('id="qc-env-detail-drawer"');
    expect(failHtml).toContain('id="qc-env-mobile-detail-dns_leak"');
    expect(failHtml).toContain('data-env-detail="mobile-inline"');
    expect(failHtml).toContain('data-env-detail="desktop-drawer"');
    expect(failHtml).toContain('怎么改？看步骤');
    expect(failHtml).not.toContain('203.0.113.16');
    expect(failHtml.indexOf('id="qc-chk-region"')).toBeLessThan(
      failHtml.indexOf('id="qc-env-detail-drawer"'),
    );
    expect(failHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // P0-2 守卫：即使上游 actionGuides 预映射了错误指引，factorIds 不含 ipv6_cross_country / cli_egress_mismatch 时绝不跳过因子校验
    const staleIpv6Guide = buildIpv6ActionGuide();
    expect(
      resolveEnvCheckActionGuide(
        {
          key: 'ipv6_stack',
          title: 'IPv6 双栈',
          status: 'warn',
          currentValue: '活跃双栈',
          recommendedValue: '确认一致',
          detail: '同国双栈',
        },
        { ipv6_stack: staleIpv6Guide },
        'ChatGPT',
        undefined,
        ['ipv6_active_dual_stack'],
      ),
    ).toBeNull();

    // P0-2 端到端组合用例：evaluateAiEnvironmentRisk -> AiEnvironmentMatrix
    // (a) 同区受限（主出口 CN + 国际 IPv6 CN）-> 绝不触发 ipv6_cross_country 或关闭 IPv6 弹窗
    const cnReport = makeReport({
      ip: '202.96.128.86',
      geo: {
        primary: { source: 'dbip', countryCode: 'CN', countryName: '中国' },
        sources: [],
        hasDiscrepancy: false,
      },
    });
    const cnCnAssessment = evaluateAiEnvironmentRisk({
      platform: 'chatgpt',
      mode: 'self',
      ipReport: cnReport,
      verdict: makeVerdict({
        platform: 'chatgpt',
        name: 'ChatGPT',
        status: 'unsupported',
        seenIp: '202.96.128.86',
        seenCountry: 'CN',
      }),
      egress: {
        ...EGRESS,
        hasIpv6: true,
        ipv6: '2408:8207::1',
        endpoints: [
          ...EGRESS.endpoints,
          {
            id: 'ipv6',
            label: '国际 IPv6',
            category: 'ipv6',
            ip: '2408:8207::1',
            country: 'CN',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 50,
            source: 'ipv6.icanhazip.com',
          },
        ],
      },
    });
    expect(cnCnAssessment.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(false);
    const cnCnIpv6Check = cnCnAssessment.checks.find((c) => c.key === 'ipv6_stack')!;
    expect(
      resolveEnvCheckActionGuide(
        cnCnIpv6Check,
        undefined,
        'ChatGPT',
        undefined,
        cnCnAssessment.factors.map((f) => f.id),
      ),
    ).toBeNull();

    // (b) 主出口国家未知 + 国际 IPv6 CN -> 绝不触发 ipv6_cross_country
    const unknownCountryReport = makeReport({
      geo: {
        primary: { source: 'dbip', countryCode: null, countryName: null },
        sources: [],
        hasDiscrepancy: false,
      },
    });
    const unknownExitAssessment = evaluateAiEnvironmentRisk({
      platform: 'chatgpt',
      mode: 'self',
      ipReport: unknownCountryReport,
      verdict: makeVerdict({
        platform: 'chatgpt',
        name: 'ChatGPT',
        seenIp: '203.0.113.16',
        seenCountry: null,
      }),
      egress: {
        ...EGRESS,
        hasIpv6: true,
        ipv6: '2408:8207::1',
        endpoints: [
          ...EGRESS.endpoints,
          {
            id: 'ipv6',
            label: '国际 IPv6',
            category: 'ipv6',
            ip: '2408:8207::1',
            country: 'CN',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 50,
            source: 'ipv6.icanhazip.com',
          },
        ],
      },
    });
    expect(unknownExitAssessment.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(false);

    // (c) 真跨国（主出口 US + 国际 IPv6 CN）-> 正常触发 ipv6_cross_country 与关闭 IPv6 指引
    const usCnAssessment = evaluateAiEnvironmentRisk({
      platform: 'chatgpt',
      mode: 'self',
      ipReport: makeReport(),
      verdict: makeVerdict({
        platform: 'chatgpt',
        name: 'ChatGPT',
        seenIp: '203.0.113.16',
        seenCountry: 'US',
      }),
      egress: {
        ...EGRESS,
        hasIpv6: true,
        ipv6: '2408:8207::1',
        endpoints: [
          ...EGRESS.endpoints,
          {
            id: 'ipv6',
            label: '国际 IPv6',
            category: 'ipv6',
            ip: '2408:8207::1',
            country: 'CN',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 50,
            source: 'ipv6.icanhazip.com',
          },
        ],
      },
    });
    expect(usCnAssessment.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(true);
    const usCnIpv6Check = usCnAssessment.checks.find((c) => c.key === 'ipv6_stack')!;
    expect(
      resolveEnvCheckActionGuide(
        usCnIpv6Check,
        undefined,
        'ChatGPT',
        undefined,
        usCnAssessment.factors.map((f) => f.id),
      )?.plainSummary,
    ).toContain('不同国家');

    // P0-B 反例 1：同国活跃双栈（warn, 仅含 ipv6_active_dual_stack，不含 ipv6_cross_country）绝不弹跨国故障弹窗
    const sameCountryDualStack: AiEnvCheckItem = {
      key: 'ipv6_stack',
      title: 'IPv6 双栈',
      status: 'warn',
      currentValue: '检测到同国活跃 IPv6 双栈出口',
      recommendedValue: '确认双栈归属一致',
      detail: 'IPv4 与 IPv6 位于同一国家。',
    };
    expect(
      resolveEnvCheckActionGuide(
        sameCountryDualStack,
        undefined,
        'ChatGPT',
        undefined,
        ['ipv6_active_dual_stack'],
      ),
    ).toBeNull();

    // P0-B 反例 2：仅国内 IPv6（notice, 无 ipv6_cross_country）绝不弹跨国故障弹窗
    const domesticOnlyIpv6: AiEnvCheckItem = {
      key: 'ipv6_stack',
      title: 'IPv6 双栈',
      status: 'notice',
      currentValue: '仅国内站点观测到 IPv6，国外站走 IPv4',
      recommendedValue: '国外站未见跨区 IPv6',
      detail: '国内直连双栈分流不计入跨区冲突。',
    };
    expect(
      resolveEnvCheckActionGuide(domesticOnlyIpv6, undefined, 'ChatGPT', undefined, []),
    ).toBeNull();

    // P0-B 反例 3：终端尚未联动比对（routing_parity, 无 cli_egress_mismatch）绝不弹双端冲突弹窗
    const cliNotLinked: AiEnvCheckItem = {
      key: 'routing_parity',
      title: '线路一致性',
      status: 'notice',
      currentValue: '网页各域一致 · 终端尚未联动比对',
      recommendedValue: '网页与终端出口一致',
      detail: '终端尚未执行联动核对。',
    };
    expect(
      resolveEnvCheckActionGuide(cliNotLinked, undefined, 'ChatGPT', undefined, []),
    ).toBeNull();
    // 即使不传 factorIds，遇到「终端尚未联动比对」也不得误弹终端冲突指引
    expect(resolveEnvCheckActionGuide(cliNotLinked, undefined, 'ChatGPT')).toBeNull();

    // P0-B 正例 1：明确含 ipv6_cross_country 正常弹出跨区 IPv6 指引
    expect(
      resolveEnvCheckActionGuide(
        {
          key: 'ipv6_stack',
          title: 'IPv6 双栈',
          status: 'fail',
          currentValue: 'IPv4 (US) 与 IPv6 (CN) 跨国不一致',
          recommendedValue: '双栈同国或关闭公网 IPv6',
          detail: '跨国双栈冲突。',
        },
        undefined,
        'ChatGPT',
        undefined,
        ['ipv6_cross_country'],
      )?.plainSummary,
    ).toContain('不同国家');

    // P0-B 正例 2：明确含 cli_egress_mismatch 正常弹出终端对齐指引
    expect(
      resolveEnvCheckActionGuide(
        {
          key: 'routing_parity',
          title: '线路一致性',
          status: 'fail',
          currentValue: '网页与终端出口不一致',
          recommendedValue: '网页与终端走同一出口',
          detail: '终端实测与浏览器不同。',
        },
        undefined,
        'ChatGPT',
        undefined,
        ['cli_egress_mismatch'],
      )?.plainSummary,
    ).toContain('命令行终端');

    // P0 #2 回归：骨干转接网络展开时绝不弹机房整改按钮，给出准确说明 + 「核验家宽 →」轻链接
    const backboneHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: [backboneNotice, regionPass],
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'ip_reputation',
        onRetest: vi.fn(),
        ipReputationContext: {
          ipType: 'isp_unverified',
          ipTypeReasonCode: 'backbone_transit',
          isDatacenter: false,
        },
      }),
    );
    expect(isBackboneTransitEnvCheck(backboneNotice)).toBe(true);
    expect(
      resolveEnvCheckActionGuide(backboneNotice, undefined, 'ChatGPT', {
        ipType: 'isp_unverified',
        ipTypeReasonCode: 'backbone_transit',
        isDatacenter: false,
      }),
    ).toBeNull();
    expect(backboneHtml).toContain('当前是运营商骨干网，仅凭这项无法判断是否家庭宽带');
    expect(backboneHtml).toContain('href="/residential-ip-check"');
    expect(backboneHtml).toContain('核验家宽 →');
    expect(backboneHtml).not.toContain('怎么改？看步骤');
    expect(backboneHtml).not.toContain('机房网段');

    // 未知原因的 ip_reputation 绝不盲猜成机房
    const unknownIpRep: AiEnvCheckItem = {
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'warn',
      currentValue: '运营商网络 · ASN 污染 5.2%',
      recommendedValue: '干净出口',
      detail: '所属 ASN 存在一定污染密度。',
    };
    expect(
      resolveEnvCheckActionGuide(unknownIpRep, undefined, 'ChatGPT', {
        ipType: 'isp_unverified',
        isDatacenter: false,
      }),
    ).toBeNull();

    // 明确确认的干净机房才匹配 datacenter 指引
    const dcCheck: AiEnvCheckItem = {
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'warn',
      currentValue: '数据中心/机房 · 机房段（AWS）',
      recommendedValue: '干净住宅/移动宽带',
      detail: '当前出口为机房网段。',
    };
    expect(
      resolveEnvCheckActionGuide(dcCheck, undefined, 'ChatGPT', {
        ipType: 'datacenter',
        isDatacenter: true,
        hasBlacklist: false,
      })?.plainSummary,
    ).toContain('机房网段');

    // actionGuides 优先命中
    const customGuide = buildDnsActionGuide('mixed_split');
    expect(resolveEnvCheckActionGuide(dnsFail, { dns_leak: customGuide })).toBe(customGuide);
  });

  it('3. P0 #1 real buildPrioritySuggestions preserves guide end-to-end into PurityHome (Tor lookup + DNS all_cn/mixed_split + WebRTC critical)', () => {
    // 3a. 自检：真实 buildPrioritySuggestions 生成 WebRTC critical + DNS all_cn
    const report = makeReport();
    const base = makeSplitState(report);
    const leakRtc: WebRtcReport = {
      ...(base.webrtc as ProbeResult<WebRtcReport>).data!,
      status: 'critical',
      globalStunIps: ['198.51.100.240'],
      candidates: [
        {
          stunServer: 'stun:stun.l.google.com:19302',
          region: 'global',
          ips: ['198.51.100.240'],
          status: 'ok',
          latencyMs: 80,
        },
      ],
    };
    const allCnDns: DnsLeakReport = {
      status: 'critical',
      beta: false,
      resolvers: [{ ip: '114.114.114.114', country: 'CN', isp: 'China Telecom', source: 'ipqc' }],
      hasLeak: true,
      cnLeakScope: 'all_cn',
      conclusion: '域名解析全部经过国内运营商 DNS',
      evidence: 'all_cn',
      source: 'ipqc',
      latencyMs: 30,
    };

    const realSuggestions = buildPrioritySuggestions({
      ipReport: report,
      webrtc: leakRtc,
      dns: allCnDns,
      egress: base.egress?.data ?? null,
      browserFamily: 'chrome',
      osFamily: 'macos',
    });

    expect(realSuggestions.length).toBeGreaterThanOrEqual(2);
    expect(realSuggestions.find((s) => s.id === 'fix-webrtc-global')?.guide).toBeTruthy();
    expect(realSuggestions.find((s) => s.id === 'fix-dns')?.guide).toBeTruthy();

    const selfHtml = renderPurity(
      {
        ...base,
        webrtc: probe(leakRtc, 'critical'),
        dns: probe(allCnDns, 'critical'),
        suggestions: realSuggestions,
      },
      report,
    );

    expect(selfHtml).toContain('class="qc-todo-act"');
    expect(selfHtml).toContain('class="qc-todo-obs"');
    expect(selfHtml).toContain('<span>测到：</span>');
    expect(selfHtml).not.toContain('class="qc-todo-dd"');
    expect(selfHtml.indexOf('class="qc-todo-act"')).toBeLessThan(
      selfHtml.indexOf('class="qc-todo-obs"'),
    );
    expect(selfHtml).toContain('怎么改？看步骤');
    expect(selfHtml).toContain('qc-cell is-bad');
    // 本机环境 4 格保持纯粹状态展示，不再与下方「需要处理」重复放两排「看怎么改」按钮
    expect(selfHtml).not.toContain('qc-cell-fix');
    expect(selfHtml).not.toContain('看怎么改');
    expect(selfHtml).not.toContain('198.51.100.240');
    expect(selfHtml).not.toContain('203.0.113.16');
    expect(selfHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // 3b. 自检：DNS mixed_split 真实调用 buildPrioritySuggestions 同样保留 guide；EnvCell 干净标黄，步骤按钮统一在「需要处理」
    const mixedDns: DnsLeakReport = {
      status: 'notice',
      beta: false,
      resolvers: [
        { ip: '1.1.1.1', country: 'US', isp: 'Cloudflare', source: 'ipqc' },
        { ip: '114.114.114.114', country: 'CN', isp: 'China Telecom', source: 'ipqc' },
      ],
      hasLeak: true,
      cnLeakScope: 'mixed_split',
      conclusion: '同时观测到海外与国内 DNS',
      evidence: 'mixed_split',
      source: 'ipqc',
      latencyMs: 35,
    };
    const mixedSuggestions = buildPrioritySuggestions({
      ipReport: report,
      dns: mixedDns,
      egress: base.egress?.data ?? null,
    });
    expect(mixedSuggestions.find((s) => s.id === 'fix-dns-mixed')?.guide?.plainSummary).toContain(
      '按域名分流',
    );
    const mixedHtml = renderPurity(
      { ...base, dns: probe(mixedDns, 'notice'), suggestions: mixedSuggestions },
      report,
    );
    expect(mixedHtml).toContain('qc-cell is-warn');
    expect(mixedHtml).toContain('怎么改？看步骤');
    expect(mixedHtml).not.toContain('qc-cell-fix');
    expect(mixedHtml).not.toContain('看怎么改');

    // 3c. 指定查询模式（Tor 样本）：真实调用 buildPrioritySuggestions 保留 guide 且展示「查新 IP」入口
    const torReport = makeReport({
      flags: { ...report.flags, isTor: true, blacklistHitCount: 1 },
      score: { ...report.score, value: 20, grade: 'high_risk', label: '极高风险' },
    });
    const torSuggestions = buildPrioritySuggestions({ ipReport: torReport });
    expect(torSuggestions.find((s) => s.id === 'fix-ip-risk')?.guide?.plainSummary).toContain('Tor');

    const lookupHtml = renderPurity(
      { ...base, mode: 'lookup', suggestions: torSuggestions },
      torReport,
    );
    expect(lookupHtml).toContain('怎么改？看步骤');
    expect(lookupHtml).toContain('查新 IP');
    expect(lookupHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // P1-A：指定查询换出口弹窗步骤文案改写为「点下方『查新 IP』输入更换后的地址」
    const adaptedTorGuide = adaptGuideForLookupMode(buildExitReputationActionGuide('tor'));
    const adaptedText = JSON.stringify(adaptedTorGuide);
    expect(adaptedText).toContain('点下方「查新 IP」输入更换后的地址');
    expect(adaptedText).not.toContain('回来点「重新检测」');

    // P0-A：0 黑名单命中 + 同 /24 64 个邻居污染封顶 42 分 -> 绝不误报成「命中公开黑名单」
    const neighborOnlyReport = makeReport({
      score: { ...report.score, value: 42, grade: 'risky', label: '风险偏高' },
      flags: {
        ...report.flags,
        isTor: false,
        isVpn: false,
        isProxy: false,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
        isBotProxy: false,
        isAbuser: false,
        effectiveDnsblHits: [],
        blacklistHitCount: 0,
        blacklistSummary: '本次查询名单未见命中',
      },
      neighbor: {
        cidr24: '203.0.113.0/24',
        flaggedCount: 64,
        highConfidenceCount: 28,
        ratio: 0.25,
        level: 'heavy',
        summary: '同 /24 检出 64 个异常邻居',
        source: 'ipsum',
      },
    });
    const neighborSuggestions = buildPrioritySuggestions({ ipReport: neighborOnlyReport });
    expect(neighborSuggestions).toHaveLength(1);
    const neighborItem = neighborSuggestions[0];
    expect(neighborItem.title).toContain('同网段异常邻居偏多（本 IP 未直接上榜）');
    expect(neighborItem.guide?.plainSummary).toContain('黑名单邻居');
    const neighborSerialized = JSON.stringify(neighborItem);
    expect(neighborSerialized).not.toContain('命中公开黑名单');
    expect(neighborSerialized).not.toContain('命中公开风险记录（本次查询名单未见命中）');
    expect(neighborSerialized).not.toMatch(FORBIDDEN_ZH_RE);

    // P0-1 端到端组合断言：isAbuser=true 且 blacklistHitCount=0 时，PurityHome 身份卡与需要处理绝不自相矛盾
    const externalAbuseReport = makeReport({
      score: { ...report.score, value: 46, grade: 'risky', label: '风险偏高' },
      flags: {
        ...report.flags,
        isTor: false,
        isAbuser: true,
        ipsumHits: 0,
        inBitwire: false,
        inSpamhausDrop: false,
        inAsnDrop: false,
        isBotProxy: false,
        effectiveDnsblHits: [],
        blacklistHitCount: 0,
        blacklistSummary: '本次查询名单未见命中',
      },
      neighbor: { ...report.neighbor, level: 'clean', flaggedCount: 0, highConfidenceCount: 0 },
    });
    const externalAbuseSuggestions = buildPrioritySuggestions({ ipReport: externalAbuseReport });
    expect(externalAbuseSuggestions).toHaveLength(1);
    expect(externalAbuseSuggestions[0].title).toContain(
      '外部风控源标记了滥用风险（当前实时黑名单未见上榜）',
    );
    expect(JSON.stringify(externalAbuseSuggestions[0])).not.toContain('命中公开黑名单');
    const externalAbuseHtml = renderPurity(
      { ...base, suggestions: externalAbuseSuggestions },
      externalAbuseReport,
    );
    expect(externalAbuseHtml).toContain('外部风控源标记了滥用风险（当前实时黑名单未见上榜）');
    expect(externalAbuseHtml).not.toContain('当前 IP 命中公开黑名单');
    expect(externalAbuseHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // P0-A 补充：0 黑名单命中 + 非邻居非 VPN 的其他低分 -> 诚实说明未见本地址命中
    const otherLowReport = makeReport({
      score: { ...report.score, value: 44, grade: 'risky', label: '风险偏高' },
      flags: {
        ...report.flags,
        blacklistHitCount: 0,
        blacklistSummary: '本次查询名单未见命中',
      },
      neighbor: { ...report.neighbor, level: 'clean', flaggedCount: 0, highConfidenceCount: 0 },
    });
    const otherLowSuggestions = buildPrioritySuggestions({ ipReport: otherLowReport });
    expect(otherLowSuggestions[0].title).toContain('本次公开黑名单未见本地址命中');
    expect(JSON.stringify(otherLowSuggestions[0])).not.toContain('命中公开黑名单');
  });

  it('4. ClaudeToolWorkbench Tab 2 places 1-line privacy disclosure before code/copy button and folds 5-fields notice into default-collapsed details', () => {
    const report = makeReport();
    const verdict = makeVerdict();
    const assessment = makeAssessment();
    const view = buildAiPageView({
      platformName: 'Claude',
      assessment,
      verdict,
      report,
      egress: EGRESS,
      webrtc: null,
      maskIp: true,
      includeTerminal: true,
    });
    const checkup = buildClaudeCheckupModel({
      report,
      assessment,
      verdict,
      egress: EGRESS,
      environment: null,
      browserSignals: null,
      drift: null,
      statusView: null,
      statusLoading: false,
      cliLinkage: null,
      cliDeep: null,
      mobileSync: null,
      manualChecks: EMPTY_MANUAL_CHECKS,
      maskIp: true,
      isScanning: false,
    });

    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(ClaudeToolWorkbench, {
        phase: 'ready',
        isScanning: false,
        maskIp: true,
        activeTab: 'paths',
        onTabChange: noop,
        checkup,
        manualChecks: EMPTY_MANUAL_CHECKS,
        onToggleManual: noop,
        view,
        assessment,
        verdict,
        report,
        statusView: null,
        statusLoading: false,
        stability: null,
        cliSession: {
          token: 'tok12345',
          status: 'waiting',
          createdAt: '2026-12-25T06:00:00Z',
          expiresAt: '2026-12-25T06:02:00Z',
          browserIp: report.ip,
          cliIp: null,
          isSameEgress: null,
          command: 'curl -s "https://ipqc.cc/cli?t=tok12345"',
          anthropicCommand: 'curl -s "https://api.anthropic.com/cdn-cgi/trace"',
        },
        cliLoading: false,
        cliError: null,
        secondsLeft: 110,
        siteOrigin: 'https://ipqc.cc',
        onRefreshSession: noop,
        errorText: '',
        onErrorTextChange: noop,
        onPresetClick: noop,
        onGotoPath: noop,
        deductionsContent: null,
        envSlot: null,
        advancedFooter: null,
      }),
    );

    const disclosureText =
      '深度核对会访问 Anthropic 和本站，回传出口 IP、直连 IP、IPv6、变量名和检查结果，不上传变量原值。';
    expect(html).toContain('qc-tm-steps');
    expect(html).toContain(disclosureText);
    expect(html).toContain('<details class="qc-tm-safe">');
    expect(html).not.toContain('<details class="qc-tm-safe" open');
    expect(html).toContain('只回传 5 类检查结果：');

    // 顺序校验：3 步条 -> 外发说明 -> 代码块 -> 复制按钮 -> 安全折叠
    const stepsIdx = html.indexOf('qc-tm-steps');
    const disclosureIdx = html.indexOf(disclosureText);
    const preIdx = html.indexOf('class="qc-cmd"');
    const copyBtnIdx = html.indexOf('class="qc-btn is-primary"');
    const safeIdx = html.indexOf('class="qc-tm-safe"');
    expect(stepsIdx).toBeLessThan(disclosureIdx);
    expect(disclosureIdx).toBeLessThan(preIdx);
    expect(preIdx).toBeLessThan(copyBtnIdx);
    expect(copyBtnIdx).toBeLessThan(safeIdx);

    expect(html).toContain('data-nosnippet="true"');
    expect(html).toContain('data-replay-block=""');
    const uiCopyOnly = html.replace(/<pre class="qc-cmd">[\s\S]*?<\/pre>/g, '');
    expect(uiCopyOnly).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('5. AiRiskHeroCard never fakes green parity when platform seenIp is unobserved, puts topAction above the fold on mobile, and FaqAccordion wraps long URLs cleanly', () => {
    const noop = () => {};
    const topAction: FixSuggestion = {
      id: 'ai_dns_leak',
      priority: 1,
      severity: 'critical',
      title: '测试域名全部经过国内 DNS',
      action: '在浏览器把安全 DNS 改为自定义公共解析。',
      detail: '',
      guide: buildDnsActionGuide('all_cn'),
      category: 'environment',
    };

    // P1-B 正例：本站与平台均实测且相同 -> 显示「本站与平台出口相同」+ 移动端首要处理条 + break-all
    const verifiedHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-1',
        assessment: makeAssessment({ platform: 'chatgpt', priorityActions: [topAction] }),
        verdict: makeVerdict({ seenIp: '203.0.113.16', usesDifferentEgress: false }),
        report: makeReport({ ipTypeEvidence: 'BGP ASN 与主机商记录匹配' }),
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        topAction,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );

    expect(verifiedHtml).toContain('本站与平台出口相同');
    expect(verifiedHtml).toContain('本站与平台出口相同 · 展开 3 条线路');
    expect(verifiedHtml).toContain('hidden sm:grid');
    expect(verifiedHtml).toContain('font-mono-qc mt-1 break-all');
    expect(verifiedHtml).toContain('data-mobile-top-action="true"');
    expect(verifiedHtml).toContain('首要处理');
    expect(verifiedHtml).toContain('怎么改？看步骤');
    expect(verifiedHtml).toContain('text-[12.5px]');
    expect(verifiedHtml).not.toContain('203.0.113.16');
    expect(verifiedHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // P1-B 反例：平台 seenIp 缺失（仅有 targetIp）-> 严禁冒充绿色「线路一致」/「本站与平台出口相同」
    const unobservedHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'scan-2',
        assessment: makeAssessment({ platform: 'gemini' }),
        verdict: makeVerdict({
          seenIp: null,
          targetIp: '203.0.113.16',
          usesDifferentEgress: false,
        }),
        report: makeReport(),
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(unobservedHtml).toContain('平台出口未测得');
    expect(unobservedHtml).not.toContain('本站与平台出口相同');
    expect(unobservedHtml).not.toContain('>线路一致<');

    // P1-1 端到端回归：真实 evaluateGeminiVerdict 即使传入参考 seenIp，结果仍不冒充平台实测同出口
    const liveGeminiVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: true,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
        apiError: null,
        latencyMs: 280,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    expect(liveGeminiVerdict.seenIp).toBeNull();
    expect(liveGeminiVerdict.endpoints?.[0]?.ip).toBeNull();
    const liveGeminiHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'scan-gemini-live',
        assessment: makeAssessment({ platform: 'gemini' }),
        verdict: liveGeminiVerdict,
        report: makeReport(),
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(liveGeminiHtml).toContain('平台出口未测得');
    expect(liveGeminiHtml).not.toContain('本站与平台出口相同');
    expect(liveGeminiHtml).not.toContain('>线路一致<');

    // FAQ 长 URL 断词保护，防止 390px 压住右侧箭头
    const faqHtml = renderToStaticMarkup(
      React.createElement(FaqAccordion, {
        items: [
          {
            id: 'faq-long-url',
            q: '为什么 api.openai.com/compliance/cookie_requirements 会受影响？',
            a: '说明文字。',
          },
        ],
      }),
    );
    expect(faqHtml).toContain('break-words');
    expect(faqHtml).toContain('[overflow-wrap:anywhere]');
  });

  it('6. FingerprintWorkbench & FingerprintControllabilityPanel fix reverse fold copy, default-collapse 26-item evidence ledger, and attach guides for leaks', () => {
    const verifyAndFixed: DossierControllabilityItem[] = [
      {
        id: 'ctrl-webrtc',
        tier: 'verify',
        tierLabel: '建议优先核对',
        title: 'WebRTC 返回了额外同族公网地址',
        summary: '很长的旧版纯文本说明书段落……',
        proofId: 'webrtc',
        cta: { label: '前往 WebRTC 专项排查 →', href: '/webrtc-leak-test' },
      },
      {
        id: 'ctrl-dns',
        tier: 'verify',
        tierLabel: '建议优先核对',
        title: 'DNS 解析服务商所在地区与出口不一致',
        summary: '很长的旧版 DNS 纯文本段落……',
        proofId: 'dns',
        cta: { label: '前往权威 DNS 专项排查 →', href: '/dns-leak-test' },
      },
      {
        id: 'ctrl-integrity',
        tier: 'verify',
        tierLabel: '建议优先核对',
        title: '浏览器内部接口存在自相矛盾',
        summary: '检测到原型链改写、时区内部冲突或 UA/平台不匹配。',
        proofId: 'integrity',
      },
      {
        id: 'ctrl-eui64',
        tier: 'verify',
        tierLabel: '建议优先核对',
        title: '公网 IPv6 包含 EUI-64 网卡位',
        summary: '建议在系统网络设置中确认开启 IPv6 临时隐私地址（RFC 4941），避免暴露网卡前缀。',
        proofId: 'egress_v6',
      },
      {
        id: 'ctrl-hardware',
        tier: 'fixed',
        tierLabel: '硬件固有 / 正常习惯',
        title: '屏幕、显卡、预装字体与日常中文习惯不必折腾',
        summary: '属于正常硬件与使用习惯，不必强行篡改。',
        proofId: 'gpu',
      },
    ];

    expect(
      resolveFingerprintItemGuide('ctrl-dns', { dnsLeakScope: 'mixed_split' })?.guide.plainSummary,
    ).toContain('按域名分流');
    expect(resolveFingerprintItemGuide('ctrl-dns', { dnsLeakScope: 'all_cn' })?.tone).toBe('bad');
    expect(
      resolveFingerprintItemGuide('ctrl-dns', { dnsLeakScope: null, dnsStatus: 'risk' })?.guide
        .plainSummary,
    ).toContain('出口不一致');
    expect(resolveFingerprintItemGuide('ctrl-webrtc')?.tone).toBe('bad');
    expect(resolveFingerprintItemGuide('ctrl-integrity')?.guide.plainSummary).toContain('伪装');
    expect(resolveFingerprintItemGuide('ctrl-eui64')).toBeNull();

    // 有异常项时：优先核对置顶 + 步骤弹窗 + 次级链接 + 其余项折叠
    const withVerifyHtml = renderToStaticMarkup(
      React.createElement(FingerprintControllabilityPanel, {
        items: verifyAndFixed,
        guideContext: { dnsLeakScope: 'all_cn', dnsStatus: 'critical' },
        onRetest: vi.fn(),
        onJumpProof: vi.fn(),
      }),
    );
    expect((withVerifyHtml.match(/怎么改？看步骤/g) ?? []).length).toBe(3);
    expect(withVerifyHtml).not.toContain('很长的旧版纯文本说明书段落');
    expect(withVerifyHtml).toContain('href="/webrtc-leak-test"');
    expect(withVerifyHtml).toContain('href="/dns-leak-test"');
    expect(withVerifyHtml).toContain('<details class="qc-fp-ctrl-fold">');
    expect(withVerifyHtml).not.toContain('展开全部');

    // 无异常项时：可控边界默认收起且用中性标题，绝不写「展开全部…」
    const cleanOnlyHtml = renderToStaticMarkup(
      React.createElement(FingerprintControllabilityPanel, {
        items: [
          {
            id: 'ctrl-shield',
            tier: 'adjustable',
            tierLabel: '浏览器层可控',
            title: '按需使用浏览器原生防指纹机制',
            summary: '原生防追踪更稳妥。',
            proofId: 'entropy',
          },
          verifyAndFixed[4],
        ],
      }),
    );
    expect(cleanOnlyHtml).toContain('<details class="qc-fp-ctrl-fold">');
    expect(cleanOnlyHtml).not.toContain('<details class="qc-fp-ctrl-fold" open');
    expect(cleanOnlyHtml).toContain('浏览器可调整的项目与硬件特征（2 项）');
    expect(cleanOnlyHtml).not.toContain('展开全部');

    // 完整 26 项探针明细表默认折叠
    const wbHtml = renderToStaticMarkup(
      React.createElement(UiProvider, null, React.createElement(FingerprintWorkbench)),
    );
    expect(wbHtml).toContain('<details class="qc-fp-evidence-fold">');
    expect(wbHtml).not.toContain('<details class="qc-fp-evidence-fold" open');
    expect(wbHtml).toContain('完整探针证据明细');
    expect(wbHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('7. R4 P0-1/P0-2/P1-1 end-to-end: real evaluateIpReport external-abuser isolation, XX/ZZ IPv6 guard, Gemini inferred split Hero, and compact ip_reputation tile', () => {
    const noop = () => {};

    // =========================================================================
    // (1) P0-1: 从真实 evaluateIpReport 出发（非代理普通 IP 仅外部 isAbuser=true，实时与离线黑名单均 0 命中）
    //     端到端贯穿 buildPurityView + buildPrioritySuggestions + evaluateAiEnvironmentRisk + PurityHome
    // =========================================================================
    const cleanOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-25T00:00:00Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
      },
      geo: {
        countryCode: 'US',
        region: 'California',
        city: 'San Jose',
        source: 'DB-IP Lite',
      },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
      },
      neighbor24: {
        cidr24: '73.158.20.0/24',
        flaggedCount: 0,
        highConfidenceCount: 0,
      },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
      },
    };

    const realExternalAbuserReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        dnsblHits: [],
        dnsblChecked: 9,
        dnsblResults: [],
        dnsblStats: { applicable: 9, succeeded: 9, listed: 0, failed: 0 },
      },
    });
    // engine.ts 在普通 IP 仅外部滥用时会把「外部滥用情报」计入 blacklistHitCount=1
    expect(realExternalAbuserReport.flags.isAbuser).toBe(true);
    expect(realExternalAbuserReport.flags.blacklistHitCount).toBe(1);
    expect(realExternalAbuserReport.flags.blacklistSummary).toBe('命中 外部滥用情报');

    // (a) Purity view model：事实行与一句结论诚实标示「外部源标滥用（黑名单未上榜）」，不报命中黑名单也不报黑名单干净
    const abuserState = makeSplitState(realExternalAbuserReport);
    const abuserView = buildPurityView(abuserState, realExternalAbuserReport);
    const blFact = abuserView.facts.find((f) => f.key === 'blacklist');
    expect(blFact).toEqual({
      key: 'blacklist',
      label: '黑名单',
      value: '外部源标滥用（黑名单未上榜）',
      tone: 'warn',
    });
    expect(abuserView.verdict).toContain('外部源标滥用（黑名单未上榜）');
    expect(abuserView.verdict).not.toContain('命中 1 类黑名单');
    expect(abuserView.verdict).not.toContain('黑名单干净');

    // (b) buildPrioritySuggestions：走独立外部滥用分支，绝不声称命中公开黑名单
    const abuserSuggestions = buildPrioritySuggestions({
      ipReport: realExternalAbuserReport,
    });
    expect(abuserSuggestions).toHaveLength(1);
    expect(abuserSuggestions[0].title).toBe(
      '外部风控源标记了滥用风险（当前实时黑名单未见上榜）',
    );
    expect(JSON.stringify(abuserSuggestions[0])).not.toContain('命中公开黑名单');

    // (c) PurityHome 完整渲染：身份卡、6 条事实与需要处理三处口径完全一致
    const abuserPurityHtml = renderPurity(
      { ...abuserState, suggestions: abuserSuggestions },
      realExternalAbuserReport,
    );
    expect(abuserPurityHtml).toContain('外部源标滥用（黑名单未上榜）');
    expect(abuserPurityHtml).toContain('外部风控源标记了滥用风险（当前实时黑名单未见上榜）');
    expect(abuserPurityHtml).not.toContain('当前 IP 命中公开黑名单');
    expect(abuserPurityHtml).not.toContain('命中 1 类黑名单');
    expect(abuserPurityHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // (d) AI 环境风控 + 平台风险归因：同样不拼「出口命中活跃黑名单（...）」
    const abuserAi = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: realExternalAbuserReport,
    });
    const blFactor = abuserAi.factors.find((f) => f.id === 'blacklist_active');
    expect(blFactor?.label).toBe('出口被外部风控源标记为滥用风险');
    expect(JSON.stringify(abuserAi.factors)).not.toContain('出口命中活跃黑名单');
    expect(JSON.stringify(abuserAi.priorityActions)).not.toContain('命中公开黑名单');
    expect(JSON.stringify(abuserAi.priorityActions)).not.toContain('命中公开恶意黑名单');
    const platformRiskReasons = classifyNetworkAndEnvRiskReasons({
      ipReport: realExternalAbuserReport,
    });
    expect(platformRiskReasons.elevated).toContain('出口被外部风控源标记为滥用风险');
    expect(platformRiskReasons.elevated.join(' ')).not.toContain('公开黑名单');

    // (e) 代理 + 外部滥用且 blacklistHitCount=0 / blacklistSummary='本次查询名单未见命中' -> 绝不出现自相矛盾文案
    const proxyAbuserReport = evaluateIpReport({
      parsed: parseIp('73.158.20.6')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        isProxy: true,
        dnsblHits: [],
        dnsblChecked: 9,
        dnsblResults: [],
        dnsblStats: { applicable: 9, succeeded: 9, listed: 0, failed: 0 },
      },
    });
    expect(proxyAbuserReport.flags.blacklistHitCount).toBe(0);
    expect(proxyAbuserReport.flags.blacklistSummary).toBe('本次查询名单未见命中');
    const proxyAbuserAi = evaluateAiEnvironmentRisk({
      platform: 'chatgpt',
      mode: 'lookup',
      ipReport: proxyAbuserReport,
    });
    expect(JSON.stringify(proxyAbuserAi)).not.toContain(
      '出口命中活跃黑名单（本次查询名单未见命中）',
    );
    expect(
      proxyAbuserAi.factors.find((f) => f.id === 'blacklist_active')?.label,
    ).toBe('出口被外部风控源标记为滥用风险');

    // =========================================================================
    // (2) P0-2: XX / ZZ 未知地区占位码双向反例 + 全量渲染 AiEnvironmentMatrix
    // =========================================================================
    const zzMainCnV6 = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: makeReport({
        geo: {
          ...makeReport().geo,
          primary: { source: 'dbip', countryCode: 'ZZ', countryName: '未知' },
        },
      }),
      egress: {
        ...EGRESS,
        ipv6: '2408:8207:1234::1',
        hasIpv6: true,
        endpoints: [
          {
            id: 'global_v4',
            label: 'IPv4',
            category: 'global',
            ip: '203.0.113.16',
            country: 'ZZ',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 60,
            source: 'cf',
          },
          {
            id: 'global_v6',
            label: 'IPv6',
            category: 'ipv6',
            ip: '2408:8207:1234::1',
            country: 'CN',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 65,
            source: 'cf-v6',
          },
        ],
      },
    });
    expect(zzMainCnV6.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(false);
    const zzMatrixHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: zzMainCnV6.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'ipv6_stack',
        platformName: 'Gemini',
        factorIds: zzMainCnV6.factors.map((f) => f.id),
        onRetest: noop,
      }),
    );
    expect(zzMatrixHtml).not.toContain('怎么改？看步骤');
    expect(zzMatrixHtml).not.toContain('双栈跨区');

    const usMainXxV6 = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: makeReport({
        geo: {
          ...makeReport().geo,
          primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
        },
      }),
      egress: {
        ...EGRESS,
        ipv6: '2001:db8:abcd::1',
        hasIpv6: true,
        endpoints: [
          {
            id: 'global_v4',
            label: 'IPv4',
            category: 'global',
            ip: '203.0.113.16',
            country: 'US',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 60,
            source: 'cf',
          },
          {
            id: 'global_v6',
            label: 'IPv6',
            category: 'ipv6',
            ip: '2001:db8:abcd::1',
            country: 'XX',
            reachable: true,
            echoesIp: true,
            status: 'ok',
            latencyMs: 65,
            source: 'cf-v6',
          },
        ],
      },
    });
    expect(usMainXxV6.factors.some((f) => f.id === 'ipv6_cross_country')).toBe(false);
    const xxMatrixHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: usMainXxV6.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'ipv6_stack',
        platformName: 'Claude',
        factorIds: usMainXxV6.factors.map((f) => f.id),
        onRetest: noop,
      }),
    );
    expect(xxMatrixHtml).not.toContain('怎么改？看步骤');
    expect(xxMatrixHtml).not.toContain('双栈跨区');

    // =========================================================================
    // (3) P1-1: Gemini HK + API_KEY_INVALID 推断分流 -> AiRiskHeroCard 显示「地区响应不同」
    //     而非与「未测得」矛盾的「线路不一致 / 走了不同出口 IP」
    // =========================================================================
    const geminiSplitVerdict = evaluateGeminiVerdict({
      seenIp: '218.102.10.5',
      seenCountry: 'HK',
      apiHttpStatus: 400,
      apiKeyInvalidSeen: true,
      locationUnsupportedSeen: false,
      apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
      apiError: null,
      latencyMs: 320,
    });
    expect(geminiSplitVerdict.usesDifferentEgress).toBe(true);
    expect(geminiSplitVerdict.seenIp).toBeNull();

    const geminiSplitHeroHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'scan-gemini-hk-split',
        assessment: makeAssessment({ platform: 'gemini' }),
        verdict: geminiSplitVerdict,
        report: makeReport({
          ip: '218.102.10.5',
          geo: {
            ...makeReport().geo,
            primary: { source: 'dbip', countryCode: 'HK', countryName: '中国香港' },
          },
        }),
        egress: {
          ...EGRESS,
          ipv4: '218.102.10.5',
          endpoints: [
            {
              id: 'self_cf',
              label: '本站',
              category: 'self',
              ip: '218.102.10.5',
              country: 'HK',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 40,
              source: 'self',
            },
          ],
        },
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(geminiSplitHeroHtml).toContain('地区响应不同');
    expect(geminiSplitHeroHtml).toContain(
      '平台地区响应与本站不同（出口 IP 未回显，无法直接比对两端地址）',
    );
    expect(geminiSplitHeroHtml).toContain('未测得');
    expect(geminiSplitHeroHtml).toContain('出口 IP 未回显 · 地区响应与本站不同');
    expect(geminiSplitHeroHtml).not.toContain('>线路不一致<');
    expect(geminiSplitHeroHtml).not.toContain('走了不同出口 IP');
    expect(geminiSplitHeroHtml).not.toContain('本站与平台出口相同');
    expect(geminiSplitHeroHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // 对照正例：ChatGPT 双方均测得真实 IP 且不同 -> 正常显示「线路不一致」
    const confirmedSplitHeroHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-chatgpt-split',
        assessment: makeAssessment({ platform: 'chatgpt' }),
        verdict: makeVerdict({
          seenIp: '198.51.100.9',
          usesDifferentEgress: true,
        }),
        report: makeReport(),
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(confirmedSplitHeroHtml).toContain('线路不一致');
    expect(confirmedSplitHeroHtml).toContain('线路不一致说明');
    expect(confirmedSplitHeroHtml).toContain('198.51.***.9');
    expect(confirmedSplitHeroHtml).not.toContain('地区响应不同');

    // =========================================================================
    // (4) 非阻塞优化：IP 类型与信誉紧凑副标题优先保留核心结论，不让超长机构名截断主判断
    // =========================================================================
    const longOrgBackboneCheck: AiEnvCheckItem = {
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'notice',
      currentValue: '商业宽带 · 骨干转接网络（NTT America, Inc.） / 广播段(US→JP)',
      recommendedValue: '干净住宅/移动宽带',
      detail: '出口属于骨干转接网络，且存在跨区广播。',
    };
    expect(formatCompactEnvValue(longOrgBackboneCheck, longOrgBackboneCheck.currentValue)).toBe(
      '骨干转接网络 · 广播段(US→JP)',
    );
    const neighborCheck: AiEnvCheckItem = {
      key: 'ip_reputation',
      title: '出口 IP 信誉与类型',
      status: 'fail',
      currentValue: '数据中心/机房 · /24 重度污染(64) / 机房段（Amazon Technologies Inc.）',
      recommendedValue: '干净住宅/移动宽带',
      detail: '同网段异常邻居偏多。',
    };
    expect(formatCompactEnvValue(neighborCheck, neighborCheck.currentValue)).toBe(
      '/24 重度污染(64) · 机房段',
    );
    const compactMatrixHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: [longOrgBackboneCheck],
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'ip_reputation',
        ipReputationContext: { ipTypeReasonCode: 'backbone_transit' },
      }),
    );
    // 折叠格副标题简洁展示核心结论，展开抽屉与 title 完整保留机构名
    expect(compactMatrixHtml).toContain('>骨干转接网络 · 广播段(US→JP)<');
    expect(compactMatrixHtml).toContain('NTT America, Inc.');
  });

  it('8. R5 P0-1/P0-2/P1-1/P1-2 end-to-end: unified blacklist-fact across HomeTasks/Fingerprint/EN-Claude/Promo, Hero hardCap IP masking, Gemini region honesty, and strict Hero split boundaries', () => {
    const noop = () => {};
    const EN_HAN_RE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;

    // =========================================================================
    // (1) P0 #1: 从真实 evaluateIpReport 出发的纯外部 isAbuser=true（0 真实黑名单命中）
    //     一次贯通 shared blacklist-fact -> PurityHome + 真实 <HomeTasks /> ->
    //     FingerprintWorkbench(buildFourChapters) -> buildEnClaudeViewModel -> resolveIpsteadyPromoDecision
    // =========================================================================
    const cleanOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-25T00:00:00Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
      },
      geo: {
        countryCode: 'US',
        region: 'California',
        city: 'San Jose',
        source: 'DB-IP Lite',
      },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
      },
      neighbor24: {
        cidr24: '73.158.20.0/24',
        flaggedCount: 0,
        highConfidenceCount: 0,
      },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
      },
    };

    const externalAbuserReport = evaluateIpReport({
      parsed: parseIp('73.158.20.5')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        dnsblHits: [],
        dnsblChecked: 9,
        dnsblResults: [],
        dnsblStats: { applicable: 9, succeeded: 9, listed: 0, failed: 0 },
      },
    });
    expect(isExternalAbuseOnly(externalAbuserReport)).toBe(true);
    expect(getDirectBlacklistHitCount(externalAbuserReport)).toBe(0);
    expect(hasDirectBlacklistHit(externalAbuserReport)).toBe(false);

    // (a) PurityHome + 真实 <HomeTasks />（不诱导「查命中」，全页统一「外部源标滥用（黑名单未上榜）」）
    const abuserSuggestions = buildPrioritySuggestions({ ipReport: externalAbuserReport });
    const abuserState: FullScanState = {
      ...makeSplitState(externalAbuserReport),
      suggestions: abuserSuggestions,
    };
    const purityWithTasksHtml = renderPurity(abuserState, externalAbuserReport, {
      displayIpText: '73.158.***.5',
      geoSummary: '美国 · San Jose',
      taskSlot: React.createElement(HomeTasks, {
        state: abuserState,
      }),
    });
    expect(purityWithTasksHtml).toContain('外部源标滥用（黑名单未上榜）');
    expect(purityWithTasksHtml).toContain('外部风控源标记了滥用风险（当前实时黑名单未见上榜）');
    expect(purityWithTasksHtml).toContain('验家宽');
    expect(purityWithTasksHtml).not.toContain('查命中');
    expect(purityWithTasksHtml).not.toContain('当前 IP 命中公开黑名单');
    expect(purityWithTasksHtml).not.toMatch(FORBIDDEN_ZH_RE);

    // (b) FingerprintWorkbench（Chapter 04 档案文稿）
    const mockLocalSnapshot: LocalFingerprintSnapshot = {
      collectedAt: '2026-12-25T02:00:00.000Z',
      isBrowser: true,
      osFamily: 'macos',
      browserFamily: 'chrome',
      browserSignals: {
        geolocationPermission: 'prompt',
        webdriver: false,
        headlessHints: [],
        platformConsistency: 'consistent',
        platformMismatchDetail: null,
        osLabel: 'macOS',
        browserLabel: 'Chrome 143',
        cookieEnabled: true,
        hardwareConcurrency: 12,
        deviceMemory: 8,
        webglRenderer: 'Apple M4 Pro',
        canvasHash: 'deadbeef',
        webglHash: 'cafebabe',
        canvasConsistent: true,
        audioConsistent: true,
        webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
      },
      screen: {
        cssWidth: 1512,
        cssHeight: 982,
        availWidth: 1512,
        availHeight: 944,
        innerWidth: 1440,
        innerHeight: 860,
        dpr: 2,
        colorDepth: 30,
        physicalWidth: 3024,
        physicalHeight: 1964,
        panelLabel: 'Liquid Retina XDR 14"',
        isExtended: false,
        screenX: 0,
        screenY: 0,
        taskbarHeight: 38,
      },
      deviceModel: {
        category: 'laptop',
        label: 'MacBook Pro 14',
        basis: '屏幕与 GPU 匹配',
      },
      gpu: {
        rawRenderer: 'Apple M4 Pro',
        cleanName: 'Apple M4 Pro',
        secondaryRenderer: null,
        secondaryCleanName: null,
        isVirtualOrSoftware: false,
        virtualReason: null,
        usageTier: 'workstation',
        usageLabel: '高性能图形核心',
      },
      refreshRateHz: 120,
      refreshRateSource: 'raf',
      fonts: {
        supported: true,
        probedCount: 20,
        detected: ['PingFang SC', 'Helvetica Neue'],
        cjkFonts: ['PingFang SC'],
        developerFonts: [],
        designFonts: ['Helvetica Neue'],
        officeFonts: [],
        fontHash: '12345678',
        clues: [],
      },
      display: {
        colorScheme: 'light',
        colorGamut: 'p3',
        hdr: true,
        reducedMotion: false,
        contrastPreference: 'no-preference',
        forcedColors: false,
        defaultFontSizePx: 16,
      },
      battery: {
        status: 'supported',
        charging: true,
        level: 90,
        summary: '接通电源（90%）',
      },
      locale: {
        timezone: 'America/Los_Angeles',
        intlLocale: 'en-US',
        languages: ['en-US', 'en'],
        dateOffsetMinutes: 480,
        intlOffsetMinutes: 480,
        clockInternalConsistent: true,
        hourCycle: '24h',
        weekStartDay: '周日',
        localPeriodLabel: '上午 10 时',
        localTimeShort: '10:00',
      },
      integrity: {
        jsEngine: 'V8',
        jsFeatureScore: 10,
        jsFeatureTotal: 10,
        cssFeatureScore: 8,
        cssFeatureTotal: 8,
        iframeTamperDetected: false,
        tamperNotes: [],
        timerPrecisionMs: 0.1,
      },
      adblockDetected: false,
      extensions: { detectedNames: [], categories: [] },
      input: {
        maxTouchPoints: 0,
        primaryPointer: 'fine',
        anyHover: true,
        scrollbarWidthPx: 0,
      },
      capabilities: {
        av1HwDecode: true,
        hevcHwDecode: true,
        cameras: 1,
        microphones: 1,
        speakers: 1,
        passkeyAvailable: true,
        storageQuotaGb: 100,
      },
      storageTraces: {
        activeToken: null,
        channels: [],
        presentCount: 0,
        supportedCount: 0,
        recoveredFromPartialClear: false,
        summary: '无留痕',
      },
      fpid: 'FP-TEST-0001',
      hwid: 'HW-TEST-0001',
      entropy: estimateLocalEntropy({
        osFamily: 'macos',
        browserFamily: 'chrome',
        isBrave: false,
        screen: { physicalWidth: 3024, physicalHeight: 1964, dpr: 2, isExtended: false },
        refreshRateHz: 120,
        gpu: { cleanName: 'Apple M4 Pro', isVirtualOrSoftware: false, usageTier: 'workstation' },
        hardwareConcurrency: 12,
        deviceMemory: 8,
        fonts: {
          supported: true,
          detected: ['PingFang SC', 'Helvetica Neue'],
          developerFonts: [],
          designFonts: ['Helvetica Neue'],
        },
        timezone: 'America/Los_Angeles',
        languages: ['en-US', 'en'],
        canvasHash: 'deadbeef',
        canvasConsistent: true,
        audioConsistent: true,
        timerPrecisionMs: 0.1,
        colorGamut: 'p3',
        hdr: true,
        adblockDetected: false,
        extensionsCount: 0,
      }),
    };
    const fpDossier = buildFingerprintDossier(mockLocalSnapshot, {
      ipReport: externalAbuserReport,
      egress: abuserState.egress,
      webrtc: abuserState.webrtc,
      dns: abuserState.dns,
      networkLoading: false,
    });
    const fpChapters = buildFourChapters(fpDossier, mockLocalSnapshot, abuserState);
    const ch4Text = fpChapters[3].segments.map((seg) => seg.text).join('');
    expect(ch4Text).toContain('外部风控源标为滥用（9 家实时黑名单未见命中）');
    expect(ch4Text).not.toContain('黑名单命中 1 类');
    expect(ch4Text).not.toMatch(FORBIDDEN_ZH_RE);

    // (c) EN Claude ViewModel（全英文零汉字，不宣称 Active public blacklist hit 或 multiple public sources）
    const claudeAbuserAssess = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: externalAbuserReport,
    });
    const enClaudeVm = buildEnClaudeViewModel(
      {
        assessment: claudeAbuserAssess,
        verdict: null,
        report: externalAbuserReport,
        egress: null,
        webrtc: null,
        dns: null,
        environment: null,
        timezoneAlignment: null,
        languageAlignment: null,
        browserSignals: null,
        cliLinkage: null,
        platformStability: null,
        maskIp: true,
      },
      null,
      externalAbuserReport,
      null,
      null,
      null,
      true,
    );
    const enSerialized = JSON.stringify({
      checks: enClaudeVm.checks,
      deductions: enClaudeVm.deductions,
      hardCapText: enClaudeVm.hardCapText,
    });
    expect(enSerialized).toContain('External abuse intelligence flag (no public blocklist hit)');
    expect(enSerialized).not.toContain('Active public blacklist hit');
    expect(enSerialized).not.toContain('External Abuser Signal');
    expect(enSerialized).not.toContain('Multiple high-confidence');
    expect(enSerialized).not.toMatch(EN_HAN_RE);

    // (d) ipsteady 推广决策（不把纯外部滥用误选为 blacklist_hit / 命中公开风险名单）
    for (const page of ['home', 'ip_blacklist_check', 'native_ip_check'] as const) {
      const decision = resolveIpsteadyPromoDecision({
        page,
        mode: 'self',
        report: externalAbuserReport,
      });
      expect(decision.scenarioId).not.toBe('blacklist_hit');
      expect(decision.headline).not.toContain('命中公开风险名单');
      expect(decision.compactBody).not.toContain('命中公开风险名单');
    }

    // =========================================================================
    // (2) P0 #2 (隐私安全): AiRiskHeroCard 评分浮层对 hardCapApplied.reason 强打码（IPv4 + IPv6）
    // =========================================================================
    const leakyCapAssessment = makeAssessment({
      platform: 'chatgpt',
      score: 34,
      tier: 'high',
      hardCapApplied: {
        cap: 34,
        reason: '次级出口 198.51.100.42 与 2408:8207:1234:5678::9abc 触发风险封顶',
      },
    });
    const maskedTip = buildScoreExplanationContent(leakyCapAssessment, true);
    expect(maskedTip).not.toContain('198.51.100.42');
    expect(maskedTip).not.toContain('5678');
    expect(maskedTip).not.toContain('9abc');
    expect(maskedTip).toContain('198.51.***.42');

    const unmaskedTip = buildScoreExplanationContent(leakyCapAssessment, false);
    expect(unmaskedTip).toContain('198.51.100.42');
    expect(unmaskedTip).toContain('2408:8207:1234:5678::9abc');

    const maskedHeroHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-mask-cap',
        assessment: leakyCapAssessment,
        verdict: makeVerdict({ seenIp: '203.0.113.16', usesDifferentEgress: false }),
        report: makeReport(),
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(maskedHeroHtml).not.toContain('198.51.100.42');
    expect(maskedHeroHtml).not.toContain('2408:8207:1234:5678::9abc');

    // =========================================================================
    // (3) P1 #1: Gemini 地区支持实事求是（API 超时回退查表 vs API 实测已响应）
    // =========================================================================
    const geminiTimeoutVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: null,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: false,
        apiBodySnippet: null,
        apiError: 'timeout',
        latencyMs: 5000,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    expect(geminiTimeoutVerdict.evidenceBasis).toBe('ip-inferred');
    const geminiTimeoutAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: makeReport(),
      verdict: geminiTimeoutVerdict,
    });
    const geminiTimeoutRegion = geminiTimeoutAssess.checks.find((c) => c.key === 'region');
    expect(geminiTimeoutRegion?.status).toBe('pass');
    expect(geminiTimeoutRegion?.currentValue).toBe('美国（US） · 双端未列为受限 · API 未测得');
    expect(geminiTimeoutRegion?.currentValue).not.toContain('均放行');

    const geminiLivePassVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: true,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
        apiError: null,
        latencyMs: 260,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    expect(geminiLivePassVerdict.evidenceBasis).toBe('live-api');
    const geminiLiveAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: makeReport(),
      verdict: geminiLivePassVerdict,
    });
    const geminiLiveRegion = geminiLiveAssess.checks.find((c) => c.key === 'region');
    expect(geminiLiveRegion?.status).toBe('pass');
    expect(geminiLiveRegion?.currentValue).toBe('美国（US） · App 未列为受限 · API 已响应');
    expect(geminiLiveRegion?.currentValue).not.toContain('均放行');

    // =========================================================================
    // (4) P1 #2: AiRiskHeroCard 跨平台地址比较边界
    //     ① 缺本站地址 + 平台已回显 IP -> 诚实提示「本站出口未测得，暂无法比对两端地址」
    //     ② 两端归一相等但 usesDifferentEgress 异常标 true -> 仍判「本站与平台出口相同」
    // =========================================================================
    const missingSiteWithEchoHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-missing-site',
        assessment: makeAssessment({ platform: 'chatgpt' }),
        verdict: makeVerdict({
          seenIp: '198.51.100.9',
          usesDifferentEgress: true,
          evidenceBasis: 'live-api',
          endpoints: [
            {
              id: 'chatgpt-trace',
              role: '主站 Trace',
              host: 'chatgpt.com',
              reachable: true,
              ip: '198.51.100.9',
              country: 'US',
              colo: 'SJC',
              httpStatus: 200,
              latencyMs: 80,
              status: 'ok',
              detail: 'OK',
            },
          ],
        }),
        report: makeReport(),
        egress: null,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(missingSiteWithEchoHtml).toContain('本站出口未测得');
    expect(missingSiteWithEchoHtml).toContain('本站出口未测得，暂无法比对两端地址');
    expect(missingSiteWithEchoHtml).toContain('198.51.***.9');
    expect(missingSiteWithEchoHtml).not.toContain('出口 IP 未回显');
    expect(missingSiteWithEchoHtml).not.toContain('地区响应不同');
    expect(missingSiteWithEchoHtml).not.toContain('>线路不一致<');

    const equalIpsStaleFlagHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-equal-stale-flag',
        assessment: makeAssessment({ platform: 'chatgpt' }),
        verdict: makeVerdict({
          seenIp: '2001:db8::1',
          usesDifferentEgress: true,
          evidenceBasis: 'live-api',
          endpoints: [
            {
              id: 'chatgpt-trace',
              role: '主站 Trace',
              host: 'chatgpt.com',
              reachable: true,
              ip: '2001:db8::1',
              country: 'US',
              colo: 'SJC',
              httpStatus: 200,
              latencyMs: 75,
              status: 'ok',
              detail: 'OK',
            },
          ],
        }),
        report: makeReport(),
        egress: {
          ...EGRESS,
          ipv4: null,
          endpoints: [
            {
              id: 'self_cf',
              label: '本站',
              category: 'self',
              ip: ' 2001:DB8::1 ',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 30,
              source: 'self',
            },
          ],
        },
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(equalIpsStaleFlagHtml).toContain('本站与平台出口相同');
    expect(equalIpsStaleFlagHtml).not.toContain('>线路不一致<');
    expect(equalIpsStaleFlagHtml).not.toContain('地区响应不同');
    expect(equalIpsStaleFlagHtml).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('9. R6 final closure: HomeTasks PBL+external-abuse guard, EN Claude full Unicode Han sanitization, Gemini evidence layering & strict region conflict + IPv6 canonical compare, and Fingerprint DNSBL unanswered handling', () => {
    const noop = () => {};

    // =========================================================================
    // (1) P0 剩余项: 外部滥用标记 + 仅 Spamhaus PBL (mail_policy, dnsblStats.listed=1)
    //     HomeTasks 严禁在「黑名单未上榜」旁弹出「查命中」
    // =========================================================================
    const cleanOffline: OfflineLookupResult = {
      datasetsLoaded: true,
      builtAt: '2026-12-25T00:00:00Z',
      asn: {
        asn: 7922,
        org: 'Comcast Cable Communications, LLC',
        country: 'US',
        category: 'isp',
        networkRole: 'access_provider',
        handle: 'COMCAST-7922',
        domain: null,
        pollutionRate: 0,
        flaggedIps: 0,
        totalIpv4: 50_000_000,
        inAsnDrop: false,
      },
      geo: {
        countryCode: 'US',
        region: 'California',
        city: 'San Jose',
        source: 'DB-IP Lite',
      },
      geoLite2: null,
      secondaryGeoCountry: 'US',
      registeredCountry: 'US',
      risk: {
        ipsumHits: 0,
        inBitwire: false,
        inBitwireInbound: false,
        isTorExit: false,
        isBotProxy: false,
        inSpamhausDrop: false,
      },
      neighbor24: {
        cidr24: '73.158.20.0/24',
        flaggedCount: 0,
        highConfidenceCount: 0,
      },
      cloud: {
        matched: false,
        provider: null,
        isDatacenter: false,
        isCdnEdge: false,
        isRelay: false,
        isVpn: false,
      },
    };
    const abuserPlusPblReport = evaluateIpReport({
      parsed: parseIp('73.158.20.8')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI + DNSBL',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        dnsblHits: ['Spamhaus ZEN'],
        dnsblChecked: 9,
        dnsblResults: [
          {
            zoneId: 'spamhaus_zen',
            name: 'Spamhaus ZEN',
            category: 'policy_info',
            status: 'listed',
            code: '127.0.0.10',
            codes: ['127.0.0.10'],
            meaning: 'PBL 动态拨号策略段',
          },
        ],
        dnsblStats: { applicable: 9, succeeded: 9, listed: 1, failed: 0 },
      },
    });
    expect(abuserPlusPblReport.dnsblStats?.listed).toBe(1);
    expect(isExternalAbuseOnly(abuserPlusPblReport)).toBe(true);
    expect(getDirectBlacklistHitCount(abuserPlusPblReport)).toBe(0);

    const pblState: FullScanState = {
      ...makeSplitState(abuserPlusPblReport),
      suggestions: buildPrioritySuggestions({ ipReport: abuserPlusPblReport }),
    };
    const pblHomeHtml = renderPurity(pblState, abuserPlusPblReport, {
      displayIpText: '73.158.***.8',
      geoSummary: '美国 · San Jose',
      taskSlot: React.createElement(HomeTasks, { state: pblState }),
    });
    expect(pblHomeHtml).toContain('外部源标滥用（黑名单未上榜）');
    expect(pblHomeHtml).toContain('验家宽');
    expect(pblHomeHtml).not.toContain('查命中');

    // =========================================================================
    // (2) P1 英文硬约束: 含扩展 A/B 汉字（㐀 Telecom / 𠀀 VPN / 中文城市）的
    //     EnClaudeWorkbench(formatEnClaudeLocLine -> EnClaudeIdentityCard) + buildClaudeEnMarkdownCard
    //     全 Unicode Han 0 汉字泄露
    // =========================================================================
    expect(safeEnString('㐀 Telecom')).toBe('');
    expect(safeEnString('𠀀 Cloud')).toBe('');
    expect(safeEnString('上海')).toBe('');
    expect(safeEnString('NTT America, Inc.')).toBe('NTT America, Inc.');

    const extHanReport = makeReport({
      ip: '203.0.113.88',
      asn: { asn: 25820, org: '㐀 Telecom Holdings', source: 'iptoasn' },
      geo: {
        ...makeReport().geo,
        primary: {
          source: 'dbip',
          countryCode: 'US',
          countryName: '美国',
          region: '加利福尼亚',
          city: '旧金山 㐀',
        },
      },
      flags: {
        ...makeReport().flags,
        isVpn: true,
        vpnProvider: '𠀀 Private VPN',
        cloudProvider: '㐀 Cloud',
      },
    });
    const sanitizedLocLine = formatEnClaudeLocLine('US', extHanReport);
    expect(sanitizedLocLine).toContain('United States');
    expect(sanitizedLocLine).toContain('AS25820');
    expect(sanitizedLocLine).not.toMatch(EN_HAN_CHAR_RE);

    const extHanAssess = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'lookup',
      ipReport: extHanReport,
    });
    const extHanEnView = buildEnClaudeViewModel(
      {
        assessment: extHanAssess,
        verdict: null,
        report: extHanReport,
        egress: null,
        webrtc: null,
        dns: null,
        environment: null,
        timezoneAlignment: null,
        languageAlignment: null,
        browserSignals: null,
        cliLinkage: null,
        platformStability: null,
        maskIp: true,
      },
      null,
      extHanReport,
      null,
      null,
      null,
      true,
    );
    const enCardHtml = renderToStaticMarkup(
      React.createElement(EnClaudeIdentityCard, {
        mounted: true,
        scanComplete: true,
        phase: 'ready',
        platformName: 'Claude',
        view: extHanEnView,
        runKey: 'en-han-check',
        displayIp: '203.0.***.88',
        locLine: sanitizedLocLine,
        maskIp: true,
        copied: false,
        checked: { done: 9, total: 14 },
        onCopy: noop,
        onToggleMask: noop,
        onWhy: noop,
        onRetry: noop,
      }),
    );
    expect(enCardHtml).not.toMatch(EN_HAN_CHAR_RE);
    expect(enCardHtml).not.toContain('㐀');
    expect(enCardHtml).not.toContain('𠀀');

    const enMarkdown = buildClaudeEnMarkdownCard({
      report: extHanReport,
      view: extHanEnView,
      checkedAtIso: '2026-12-25T08:00:00.000Z',
    });
    expect(enMarkdown).not.toMatch(EN_HAN_CHAR_RE);
    expect(enMarkdown).not.toContain('㐀');
    expect(enMarkdown).not.toContain('𠀀');
    expect(enMarkdown).not.toContain('旧金山');

    // =========================================================================
    // (3) P1 Gemini 证据分层 + 严格地区冲突（同国家 + 参考地址不同 + API 超时反例）
    //     + IPv6 等价长短写法规范化比对
    // =========================================================================
    const geminiSameCountryTimeout = evaluateGeminiVerdict(
      {
        seenIp: '198.51.100.55',
        seenCountry: 'US',
        apiHttpStatus: null,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: false,
        apiBodySnippet: null,
        apiError: 'timeout',
        latencyMs: 5000,
      },
      { ipReport: makeReport({ ip: '203.0.113.16' }), primarySiteIp: '203.0.113.16' },
    );
    expect(geminiSameCountryTimeout.usesDifferentEgress).toBe(true);
    expect(geminiSameCountryTimeout.evidenceBasis).toBe('ip-inferred');

    // (a) AiRiskHeroCard：同国家 US + 参考地址不同 + API 超时 -> 绝不误报「地区响应不同」
    const geminiTimeoutHeroHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'scan-gemini-same-cc-timeout',
        assessment: makeAssessment({ platform: 'gemini' }),
        verdict: geminiSameCountryTimeout,
        report: makeReport({ ip: '203.0.113.16' }),
        egress: {
          ...EGRESS,
          ipv4: '203.0.113.16',
          endpoints: [
            {
              id: 'self_cf',
              label: '本站',
              category: 'self',
              ip: '203.0.113.16',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 40,
              source: 'self',
            },
          ],
        },
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(geminiTimeoutHeroHtml).toContain('平台出口未测得');
    expect(geminiTimeoutHeroHtml).not.toContain('地区响应不同');
    expect(geminiTimeoutHeroHtml).not.toContain('平台地区响应与本站不同');
    expect(geminiTimeoutHeroHtml).not.toContain('>线路不一致<');

    // (b) PlatformDomainPillStrip + PlatformEndpointDiagnosticSection：超时回退绝不亮绿点「双轨未受限」
    const geminiTimeoutPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiSameCountryTimeout,
        mounted: true,
        onExpand: noop,
      }),
    );
    expect(geminiTimeoutPillHtml).toContain('名单未列为受限 · API 未测得');
    expect(geminiTimeoutPillHtml).not.toContain('双轨未受限');
    expect(geminiTimeoutPillHtml).not.toContain('var(--vivid-tier5)');

    const geminiTimeoutDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiSameCountryTimeout,
        report: makeReport(),
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiTimeoutDetailHtml).toContain('名单未列为受限');
    expect(geminiTimeoutDetailHtml).toContain('名单未列为受限 · API 未测得');
    expect(geminiTimeoutDetailHtml).not.toContain('>不在受限名单<');
    expect(geminiTimeoutDetailHtml).not.toContain('API 实测已响应');

    // (c) 对照正例：Gemini API 实测已响应 -> 明确区分 App 名单 vs API 实测
    const geminiLiveVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: true,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
        apiError: null,
        latencyMs: 240,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    const geminiLivePillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiLiveVerdict,
        mounted: true,
        onExpand: noop,
      }),
    );
    expect(geminiLivePillHtml).toContain('App 未列为受限 · API 已响应');
    expect(geminiLivePillHtml).not.toContain('双轨未受限');

    const geminiLiveDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiLiveVerdict,
        report: makeReport(),
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiLiveDetailHtml).toContain('名单未列为受限');
    expect(geminiLiveDetailHtml).toContain('API 实测已响应');

    // (c2) R7 P1: Gemini 403 blocked -> 折叠胶囊与展开明细口径完全一致（「API 实测被拦截」），绝不落到「API 未测得」
    const geminiBlockedVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 403,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: false,
        apiBodySnippet: 'Forbidden',
        apiError: null,
        latencyMs: 180,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    expect(geminiBlockedVerdict.apiProbeStatus).toBe('blocked');
    expect(geminiBlockedVerdict.endpoints?.[0]?.status).toBe('blocked');
    const geminiBlockedPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiBlockedVerdict,
        mounted: true,
        onExpand: noop,
      }),
    );
    expect(geminiBlockedPillHtml).toContain('API 实测被拦截');
    expect(geminiBlockedPillHtml).toContain('text-[12px]');
    expect(geminiBlockedPillHtml).toContain('var(--ink-secondary)');
    expect(geminiBlockedPillHtml).not.toContain('API 未测得');
    expect(geminiBlockedPillHtml).not.toContain('双轨未受限');

    const geminiBlockedDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiBlockedVerdict,
        report: makeReport(),
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiBlockedDetailHtml).toContain('API 实测被拦截');
    expect(geminiBlockedDetailHtml).not.toContain('API 未测得');

    // (c3) R8 P1: CN（双轨名单受限）+ 普通 403 blocked -> 名单与实测并列，折叠胶囊与展开明细 100% 一致
    const geminiCnBlockedVerdict = evaluateGeminiVerdict({
      seenIp: '114.114.114.114',
      seenCountry: 'CN',
      apiHttpStatus: 403,
      apiKeyInvalidSeen: false,
      locationUnsupportedSeen: false,
      apiBodySnippet: 'Forbidden',
      apiError: null,
      latencyMs: 210,
    });
    expect(resolveGeminiDualTrackStatus(geminiCnBlockedVerdict).pillLabel).toBe(
      '双轨名单受限 · API 实测被拦截',
    );
    const geminiCnBlockedPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiCnBlockedVerdict,
        mounted: true,
        onExpand: noop,
      }),
    );
    const geminiCnBlockedDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiCnBlockedVerdict,
        report: makeReport({
          geo: {
            ...makeReport().geo,
            primary: { source: 'dbip', countryCode: 'CN', countryName: '中国' },
          },
        }),
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiCnBlockedPillHtml).toContain('双轨名单受限 · API 实测被拦截');
    expect(geminiCnBlockedDetailHtml).toContain('双轨名单受限 · API 实测被拦截');

    // (c4) R8 P1: 地区未知 (null) + 普通 403 blocked -> 不因地区未知丢掉实测标签，折叠与展开 100% 一致
    const geminiUnknownBlockedVerdict = evaluateGeminiVerdict({
      seenIp: null,
      seenCountry: null,
      apiHttpStatus: 403,
      apiKeyInvalidSeen: false,
      locationUnsupportedSeen: false,
      apiBodySnippet: 'Forbidden',
      apiError: null,
      latencyMs: 195,
    });
    expect(geminiUnknownBlockedVerdict.appSupported).toBeNull();
    expect(geminiUnknownBlockedVerdict.apiSupported).toBeNull();
    expect(resolveGeminiDualTrackStatus(geminiUnknownBlockedVerdict).pillLabel).toBe(
      '地区未知 · API 实测被拦截',
    );
    const geminiUnknownBlockedPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiUnknownBlockedVerdict,
        mounted: true,
        onExpand: noop,
      }),
    );
    const geminiUnknownBlockedDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiUnknownBlockedVerdict,
        report: null,
        hasRealIpReport: false,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiUnknownBlockedPillHtml).toContain('地区未知 · API 实测被拦截');
    expect(geminiUnknownBlockedDetailHtml).toContain('地区未知 · API 实测被拦截');

    // (c5) R9 P1-B: HK + HTTP 400 API_KEY_INVALID -> 不受 verdict.apiSupported 改写干扰，
    //      折叠胶囊与展开明细一致展示「双轨名单受限 · API 已响应」（绝不误报「单轨名单受限」）
    const geminiHkLivePassVerdict = evaluateGeminiVerdict({
      seenIp: '218.102.10.5',
      seenCountry: 'HK',
      apiHttpStatus: 400,
      apiKeyInvalidSeen: true,
      locationUnsupportedSeen: false,
      apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
      apiError: null,
      latencyMs: 220,
    });
    expect(geminiHkLivePassVerdict.apiSupported).toBe(true);
    expect(
      resolveGeminiDualTrackStatus(geminiHkLivePassVerdict, {
        referenceCountryCode: 'HK',
      }).pillLabel,
    ).toBe('双轨名单受限 · API 已响应');
    // 即使调用方未传 referenceCountryCode 也不被改写误判为单轨受限
    expect(resolveGeminiDualTrackStatus(geminiHkLivePassVerdict).pillLabel).toBe(
      '双轨名单受限 · API 已响应',
    );
    const geminiHkPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiHkLivePassVerdict,
        referenceCountryCode: 'HK',
        mounted: true,
        onExpand: noop,
      }),
    );
    const geminiHkDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiHkLivePassVerdict,
        report: null,
        referenceCountryCode: 'HK',
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiHkPillHtml).toContain('双轨名单受限 · API 已响应');
    expect(geminiHkPillHtml).not.toContain('单轨名单受限');
    expect(geminiHkDetailHtml).toContain('位于受限名单');
    expect(geminiHkDetailHtml).toContain('双轨名单受限 · API 已响应');
    expect(geminiHkDetailHtml).not.toContain('单轨名单受限');

    // (c6) R9 P1-B: US + 接口明确返回 restricted -> 折叠与展开均展示「双轨名单未受限 · API 地区受限」
    const geminiUsRestrictedVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: true,
        apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
        apiError: null,
        latencyMs: 190,
      },
      { ipReport: makeReport(), primarySiteIp: '203.0.113.16' },
    );
    expect(geminiUsRestrictedVerdict.apiProbeStatus).toBe('restricted');
    expect(
      resolveGeminiDualTrackStatus(geminiUsRestrictedVerdict, {
        referenceCountryCode: 'US',
      }).pillLabel,
    ).toBe('双轨名单未受限 · API 地区受限');
    const geminiUsRestrictedPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiUsRestrictedVerdict,
        referenceCountryCode: 'US',
        mounted: true,
        onExpand: noop,
      }),
    );
    const geminiUsRestrictedDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiUsRestrictedVerdict,
        report: makeReport(),
        referenceCountryCode: 'US',
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiUsRestrictedPillHtml).toContain('双轨名单未受限 · API 地区受限');
    expect(geminiUsRestrictedDetailHtml).toContain('双轨名单未受限 · API 地区受限');

    // (c7) R9 P1-B: 有公网报告但国家未知 (countryCode: null) + 403 blocked -> 折叠与展开均展示「地区未知 · API 实测被拦截」
    const unknownCountryPublicReport = makeReport({
      ip: '198.51.100.77',
      geo: {
        ...makeReport().geo,
        primary: { source: 'dbip', countryCode: null, countryName: '未知地区' },
      },
    });
    const geminiPublicUnknownBlockedPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: geminiUnknownBlockedVerdict,
        referenceCountryCode: unknownCountryPublicReport.geo.primary.countryCode,
        mounted: true,
        onExpand: noop,
      }),
    );
    const geminiPublicUnknownBlockedDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: geminiUnknownBlockedVerdict,
        report: unknownCountryPublicReport,
        referenceCountryCode: unknownCountryPublicReport.geo.primary.countryCode,
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(geminiPublicUnknownBlockedPillHtml).toContain('地区未知 · API 实测被拦截');
    expect(geminiPublicUnknownBlockedDetailHtml).toContain('地区未知 · API 实测被拦截');

    // (d) IPv6 等价长短写法规范化比对（全展开 vs 压缩简写 -> 判为同出口）
    const ipv6CanonicalHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'chatgpt',
        platformName: 'ChatGPT',
        runKey: 'scan-ipv6-canonical',
        assessment: makeAssessment({ platform: 'chatgpt' }),
        verdict: makeVerdict({
          seenIp: '2001:db8::1',
          usesDifferentEgress: false,
          evidenceBasis: 'live-api',
          endpoints: [
            {
              id: 'chatgpt-trace',
              role: '主站 Trace',
              host: 'chatgpt.com',
              reachable: true,
              ip: '2001:db8::1',
              country: 'US',
              colo: 'SJC',
              httpStatus: 200,
              latencyMs: 70,
              status: 'ok',
              detail: 'OK',
            },
          ],
        }),
        report: makeReport(),
        egress: {
          ...EGRESS,
          ipv4: null,
          endpoints: [
            {
              id: 'self_cf',
              label: '本站',
              category: 'self',
              ip: '2001:0db8:0000:0000:0000:0000:0000:0001',
              country: 'US',
              reachable: true,
              echoesIp: true,
              status: 'ok',
              latencyMs: 35,
              source: 'self',
            },
          ],
        },
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    expect(ipv6CanonicalHtml).toContain('本站与平台出口相同');
    expect(ipv6CanonicalHtml).not.toContain('>线路不一致<');

    // =========================================================================
    // (4) P1 指纹页 DNSBL 全超时（0 答复）与部分超时：未响应绝不计作「均未命中」
    // =========================================================================
    const fpLocalSnap: LocalFingerprintSnapshot = {
      collectedAt: '2026-12-25T02:00:00.000Z',
      isBrowser: true,
      osFamily: 'macos',
      browserFamily: 'chrome',
      browserSignals: {
        geolocationPermission: 'prompt',
        webdriver: false,
        headlessHints: [],
        platformConsistency: 'consistent',
        platformMismatchDetail: null,
        osLabel: 'macOS',
        browserLabel: 'Chrome 143',
        cookieEnabled: true,
        hardwareConcurrency: 8,
        deviceMemory: 8,
        webglRenderer: 'Apple M3',
        canvasHash: 'aaa',
        webglHash: 'bbb',
        canvasConsistent: true,
        audioConsistent: true,
        webgpuInfo: { supported: true, vendor: 'apple', architecture: 'metal-3', isFallbackAdapter: false },
      },
      screen: {
        cssWidth: 1440,
        cssHeight: 900,
        availWidth: 1440,
        availHeight: 870,
        innerWidth: 1440,
        innerHeight: 800,
        dpr: 2,
        colorDepth: 30,
        physicalWidth: 2880,
        physicalHeight: 1800,
        panelLabel: 'Retina 14"',
        isExtended: false,
        screenX: 0,
        screenY: 0,
        taskbarHeight: 30,
      },
      deviceModel: { category: 'laptop', label: 'MacBook', basis: 'Retina' },
      gpu: {
        rawRenderer: 'Apple M3',
        cleanName: 'Apple M3',
        secondaryRenderer: null,
        secondaryCleanName: null,
        isVirtualOrSoftware: false,
        virtualReason: null,
        usageTier: 'workstation',
        usageLabel: '图形核心',
      },
      refreshRateHz: 60,
      refreshRateSource: 'raf',
      fonts: {
        supported: true,
        probedCount: 10,
        detected: ['PingFang SC'],
        cjkFonts: ['PingFang SC'],
        developerFonts: [],
        designFonts: [],
        officeFonts: [],
        fontHash: '1234',
        clues: [],
      },
      display: {
        colorScheme: 'light',
        colorGamut: 'p3',
        hdr: true,
        reducedMotion: false,
        contrastPreference: 'no-preference',
        forcedColors: false,
        defaultFontSizePx: 16,
      },
      battery: { status: 'supported', charging: true, level: 100, summary: '100%' },
      locale: {
        timezone: 'America/Los_Angeles',
        intlLocale: 'en-US',
        languages: ['en-US'],
        dateOffsetMinutes: 480,
        intlOffsetMinutes: 480,
        clockInternalConsistent: true,
        hourCycle: '24h',
        weekStartDay: '周日',
        localPeriodLabel: '上午 10 时',
        localTimeShort: '10:00',
      },
      integrity: {
        jsEngine: 'V8',
        jsFeatureScore: 10,
        jsFeatureTotal: 10,
        cssFeatureScore: 8,
        cssFeatureTotal: 8,
        iframeTamperDetected: false,
        tamperNotes: [],
        timerPrecisionMs: 0.1,
      },
      adblockDetected: false,
      extensions: { detectedNames: [], categories: [] },
      input: { maxTouchPoints: 0, primaryPointer: 'fine', anyHover: true, scrollbarWidthPx: 0 },
      capabilities: {
        av1HwDecode: true,
        hevcHwDecode: true,
        cameras: 1,
        microphones: 1,
        speakers: 1,
        passkeyAvailable: true,
        storageQuotaGb: 80,
      },
      storageTraces: {
        activeToken: null,
        channels: [],
        presentCount: 0,
        supportedCount: 0,
        recoveredFromPartialClear: false,
        summary: '无留痕',
      },
      fpid: 'FP-DNSBL-01',
      hwid: 'HW-DNSBL-01',
      entropy: estimateLocalEntropy({
        osFamily: 'macos',
        browserFamily: 'chrome',
        isBrave: false,
        screen: { physicalWidth: 2880, physicalHeight: 1800, dpr: 2, isExtended: false },
        refreshRateHz: 60,
        gpu: { cleanName: 'Apple M3', isVirtualOrSoftware: false, usageTier: 'workstation' },
        hardwareConcurrency: 8,
        deviceMemory: 8,
        fonts: { supported: true, detected: ['PingFang SC'], developerFonts: [], designFonts: [] },
        timezone: 'America/Los_Angeles',
        languages: ['en-US'],
        canvasHash: 'aaa',
        canvasConsistent: true,
        audioConsistent: true,
        timerPrecisionMs: 0.1,
        colorGamut: 'p3',
        hdr: true,
        adblockDetected: false,
        extensionsCount: 0,
      }),
    };

    // (a) 全部超时（0 有效答复，3 家 error/refused）-> 中性「实时黑名单暂未取得有效回复」，绝不绿标「均未命中」
    const allTimeoutReport = makeReport({
      dnsblResults: [
        { zoneId: 'zen', name: 'Spamhaus ZEN', category: 'attack', status: 'refused' },
        { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'error' },
        { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'error' },
      ],
      dnsblStats: { applicable: 3, succeeded: 0, listed: 0, failed: 3 },
    });
    const allTimeoutState = makeSplitState(allTimeoutReport);
    const allTimeoutCh4 = buildFourChapters(
      buildFingerprintDossier(fpLocalSnap, {
        ipReport: allTimeoutReport,
        egress: allTimeoutState.egress,
        webrtc: allTimeoutState.webrtc,
        dns: allTimeoutState.dns,
        networkLoading: false,
      }),
      fpLocalSnap,
      allTimeoutState,
    )[3];
    const allTimeoutText = allTimeoutCh4.segments.map((seg) => seg.text).join('');
    expect(allTimeoutText).toContain('实时黑名单暂未取得有效回复');
    expect(allTimeoutText).not.toContain('均未命中');
    expect(
      allTimeoutCh4.segments.some(
        (seg) => seg.text.includes('实时黑名单暂未取得有效回复') && seg.kind === 'fact',
      ),
    ).toBe(true);

    // (b) 部分超时（dnsblStats 6/3，仅含 2 条部分明细）-> 优先按 6/3 统计，诚实单列未响应家数
    const partialTimeoutReport = makeReport({
      dnsblResults: [
        { zoneId: 'zen', name: 'Spamhaus ZEN', category: 'attack', status: 'clean' },
        { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'error' },
      ],
      dnsblStats: { applicable: 9, succeeded: 6, listed: 0, failed: 3 },
    });
    const partialTimeoutState = makeSplitState(partialTimeoutReport);
    const partialTimeoutCh4 = buildFourChapters(
      buildFingerprintDossier(fpLocalSnap, {
        ipReport: partialTimeoutReport,
        egress: partialTimeoutState.egress,
        webrtc: partialTimeoutState.webrtc,
        dns: partialTimeoutState.dns,
        networkLoading: false,
      }),
      fpLocalSnap,
      partialTimeoutState,
    )[3];
    const partialTimeoutText = partialTimeoutCh4.segments.map((seg) => seg.text).join('');
    expect(partialTimeoutText).toContain('已回复的 6 家黑名单未见命中（另有 3 家未响应）');
    expect(partialTimeoutText).not.toContain('9 家黑名单');
    expect(partialTimeoutText).not.toMatch(FORBIDDEN_ZH_RE);

    // (c) R7 P1: 外部滥用标记 + 实时 DNSBL 全超时（0 成功、3 失败）-> 严禁写「实时黑名单未见命中」
    const externalAbuseAllTimeoutReport = evaluateIpReport({
      parsed: parseIp('73.158.20.9')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        dnsblHits: [],
        dnsblChecked: 0,
        dnsblResults: [
          { zoneId: 'zen', name: 'Spamhaus ZEN', category: 'attack', status: 'refused' },
          { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'error' },
          { zoneId: 'blocklist_de', name: 'Blocklist.de', category: 'attack', status: 'error' },
        ],
        dnsblStats: { applicable: 3, succeeded: 0, listed: 0, failed: 3 },
      },
    });
    expect(isExternalAbuseOnly(externalAbuseAllTimeoutReport)).toBe(true);
    const externalAllTimeoutState = makeSplitState(externalAbuseAllTimeoutReport);
    const externalAllTimeoutCh4 = buildFourChapters(
      buildFingerprintDossier(fpLocalSnap, {
        ipReport: externalAbuseAllTimeoutReport,
        egress: externalAllTimeoutState.egress,
        webrtc: externalAllTimeoutState.webrtc,
        dns: externalAllTimeoutState.dns,
        networkLoading: false,
      }),
      fpLocalSnap,
      externalAllTimeoutState,
    )[3];
    const externalAllTimeoutText = externalAllTimeoutCh4.segments.map((seg) => seg.text).join('');
    expect(externalAllTimeoutText).toContain('外部风控源标为滥用（实时黑名单暂未取得有效回复）');
    expect(externalAllTimeoutText).not.toContain('实时黑名单未见命中');
    expect(externalAllTimeoutText).not.toContain('均未命中');

    // (d) R7 P1: 外部滥用标记 + dnsblStats 6/3 部分明细 -> 同时保留外部标记与 6/3 覆盖数
    const externalPartialReport = evaluateIpReport({
      parsed: parseIp('73.158.20.10')!,
      offline: cleanOffline,
      online: {
        source: 'IPAPI',
        fetchedAt: '2026-12-25T00:00:00Z',
        isAbuser: true,
        dnsblHits: [],
        dnsblChecked: 6,
        dnsblResults: [
          { zoneId: 'zen', name: 'Spamhaus ZEN', category: 'attack', status: 'clean' },
          { zoneId: 'dronebl', name: 'DroneBL', category: 'proxy_abuse', status: 'error' },
        ],
        dnsblStats: { applicable: 9, succeeded: 6, listed: 0, failed: 3 },
      },
    });
    const externalPartialState = makeSplitState(externalPartialReport);
    const externalPartialCh4 = buildFourChapters(
      buildFingerprintDossier(fpLocalSnap, {
        ipReport: externalPartialReport,
        egress: externalPartialState.egress,
        webrtc: externalPartialState.webrtc,
        dns: externalPartialState.dns,
        networkLoading: false,
      }),
      fpLocalSnap,
      externalPartialState,
    )[3];
    const externalPartialText = externalPartialCh4.segments.map((seg) => seg.text).join('');
    expect(externalPartialText).toContain(
      '外部风控源标为滥用（已回复的 6 家黑名单未见命中，另有 3 家未响应）',
    );
    expect(externalPartialText).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('10. R10 P1-B four-surface Gemini alignment: AiRiskHeroCard + evaluateAiEnvironmentRisk + AiEnvironmentMatrix + PlatformDomainPillStrip + PlatformEndpointDiagnosticSection stay 100% consistent across US+restricted, HK+API_KEY_INVALID, and unknown-country+403', () => {
    const noop = () => {};

    // =========================================================================
    // ① 反例 1: US + API 明确返回 restricted
    //    原始双轨名单未受限 + API 实测地区受限 -> 四处口径 100% 统一，绝不写「不在 Gemini 支持列表内」
    // =========================================================================
    const usReport = makeReport({
      ip: '203.0.113.16',
      geo: {
        ...makeReport().geo,
        primary: { source: 'dbip', countryCode: 'US', countryName: '美国' },
      },
    });
    const usRestrictedVerdict = evaluateGeminiVerdict(
      {
        seenIp: '203.0.113.16',
        seenCountry: 'US',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: true,
        apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
        apiError: null,
        latencyMs: 185,
      },
      { ipReport: usReport, primarySiteIp: '203.0.113.16' },
    );
    const usRestrictedAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: usReport,
      verdict: usRestrictedVerdict,
      egress: EGRESS,
    });
    const usRestrictedHero = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'r10-us-restricted',
        assessment: usRestrictedAssess,
        verdict: usRestrictedVerdict,
        report: usReport,
        egress: EGRESS,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    const usRestrictedMatrix = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: usRestrictedAssess.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'region',
        platformName: 'Gemini',
        factorIds: usRestrictedAssess.factors.map((f) => f.id),
      }),
    );
    const usRestrictedPill = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: usRestrictedVerdict,
        referenceCountryCode: 'US',
        mounted: true,
        onExpand: noop,
      }),
    );
    const usRestrictedDetail = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: usRestrictedVerdict,
        report: usReport,
        referenceCountryCode: 'US',
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(usRestrictedHero).toContain('出口地区未列为受限，但 Gemini API 实测返回地区受限');
    expect(usRestrictedHero).not.toContain('当前出口地区不在 Gemini 支持列表内');
    expect(usRestrictedAssess.factors.map((f) => f.detail).join(' ')).toContain(
      '未列为受限，但 API 实测返回地区受限',
    );
    expect(usRestrictedMatrix).toContain('双轨名单未受限 · API 地区受限');
    expect(usRestrictedMatrix).not.toContain('在 Gemini 双轨名单中仅支持一侧');
    expect(usRestrictedPill).toContain('双轨名单未受限 · API 地区受限');
    expect(usRestrictedDetail).toContain('双轨名单未受限 · API 地区受限');

    // =========================================================================
    // ② 反例 2: HK + API 实测返回 HTTP 400 API_KEY_INVALID
    //    原始双轨名单受限 + API 实测已响应 -> 四处口径 100% 统一，绝不写「仅单轨放行」
    // =========================================================================
    const hkReport = makeReport({
      ip: '218.102.10.5',
      geo: {
        ...makeReport().geo,
        primary: { source: 'dbip', countryCode: 'HK', countryName: '中国香港' },
      },
    });
    const hkEgress = {
      ...EGRESS,
      ipv4: '218.102.10.5',
      endpoints: [
        {
          id: 'self_cf',
          label: '本站',
          category: 'self' as const,
          ip: '218.102.10.5',
          country: 'HK',
          reachable: true,
          echoesIp: true,
          status: 'ok' as const,
          latencyMs: 35,
          source: 'self',
        },
      ],
    };
    const hkPassVerdict = evaluateGeminiVerdict(
      {
        seenIp: '218.102.10.5',
        seenCountry: 'HK',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: true,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
        apiError: null,
        latencyMs: 215,
      },
      { ipReport: hkReport, primarySiteIp: '218.102.10.5' },
    );
    const hkPassAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: hkReport,
      verdict: hkPassVerdict,
      egress: hkEgress,
    });
    const hkPassHero = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'r10-hk-pass',
        assessment: hkPassAssess,
        verdict: hkPassVerdict,
        report: hkReport,
        egress: hkEgress,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    const hkPassMatrix = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: hkPassAssess.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'region',
        platformName: 'Gemini',
        factorIds: hkPassAssess.factors.map((f) => f.id),
      }),
    );
    const hkPassPill = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: hkPassVerdict,
        referenceCountryCode: 'HK',
        mounted: true,
        onExpand: noop,
      }),
    );
    const hkPassDetail = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: hkPassVerdict,
        report: null,
        referenceCountryCode: 'HK',
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(hkPassHero).toContain('出口地区位于 Gemini 双轨受限名单内，仅 API 实测有响应');
    expect(hkPassHero).not.toContain('当前地区仅单轨放行');
    expect(hkPassAssess.factors.map((f) => f.detail).join(' ')).toContain(
      '位于 Gemini 双轨受限名单内，但 API 实测已响应',
    );
    expect(hkPassAssess.factors.map((f) => f.detail).join(' ')).not.toContain(
      '在 Gemini 双轨名单中仅支持一侧',
    );
    expect(hkPassMatrix).toContain('双轨名单受限 · API 已响应');
    expect(hkPassMatrix).not.toContain('仅单轨支持');
    expect(hkPassPill).toContain('双轨名单受限 · API 已响应');
    expect(hkPassDetail).toContain('双轨名单受限 · API 已响应');

    // =========================================================================
    // ③ 反例 3: 地区未知 (countryCode: null) + 普通 403 blocked
    //    四处口径 100% 统一，绝不写「地区不在受限表」
    // =========================================================================
    const unknownCcReport = makeReport({
      ip: '198.51.100.77',
      geo: {
        ...makeReport().geo,
        primary: { source: 'dbip', countryCode: null, countryName: '未知地区' },
      },
    });
    const unknownBlockedVerdict = evaluateGeminiVerdict(
      {
        seenIp: null,
        seenCountry: null,
        apiHttpStatus: 403,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: false,
        apiBodySnippet: 'Forbidden',
        apiError: null,
        latencyMs: 195,
      },
      { ipReport: unknownCcReport, primarySiteIp: '198.51.100.77' },
    );
    const unknownBlockedAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: unknownCcReport,
      verdict: unknownBlockedVerdict,
    });
    const unknownBlockedHero = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'r10-unknown-blocked',
        assessment: unknownBlockedAssess,
        verdict: unknownBlockedVerdict,
        report: unknownCcReport,
        egress: null,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    const unknownBlockedMatrix = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: unknownBlockedAssess.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'region',
        platformName: 'Gemini',
        factorIds: unknownBlockedAssess.factors.map((f) => f.id),
      }),
    );
    const unknownBlockedPill = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: unknownBlockedVerdict,
        referenceCountryCode: null,
        mounted: true,
        onExpand: noop,
      }),
    );
    const unknownBlockedDetail = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: unknownBlockedVerdict,
        report: unknownCcReport,
        referenceCountryCode: null,
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    const unknownAssessSerialized = JSON.stringify(unknownBlockedAssess);
    expect(unknownAssessSerialized).toContain('出口地区未确认，API 实测返回拦截（403）');
    expect(unknownAssessSerialized).not.toContain('地区不在受限表');
    expect(unknownBlockedMatrix).toContain('地区未知 · API 实测被拦截');
    expect(unknownBlockedMatrix).not.toContain('地区不在受限表');
    expect(unknownBlockedPill).toContain('地区未知 · API 实测被拦截');
    expect(unknownBlockedDetail).toContain('地区未知 · API 实测被拦截');
    expect(unknownBlockedHero).not.toContain('当前出口地区不在 Gemini 支持列表内');
    expect(
      [
        usRestrictedHero,
        usRestrictedMatrix,
        hkPassHero,
        hkPassMatrix,
        unknownBlockedHero,
        unknownBlockedMatrix,
      ].join(' '),
    ).not.toMatch(FORBIDDEN_ZH_RE);

    // =========================================================================
    // R11 P1-1 & P1-2: 直接渲染 ActionGuideCard 弹窗正文（4 组）+ 地区未知 + restricted 五处串联断言
    // =========================================================================
    // (a) HK + API_KEY_INVALID 弹窗正文：无「只支持其中一侧」
    const hkGuide = hkPassAssess.priorityActions.find((a) => a.id === 'ai_gemini_single_track')?.guide;
    expect(hkGuide).toBeDefined();
    const hkModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: hkGuide! }),
    );
    expect(hkModalHtml).toContain('双轨受限名单内');
    expect(hkModalHtml).toContain('API 实测已响应');
    expect(hkModalHtml).not.toContain('只支持');
    expect(hkModalHtml).not.toContain('其中一侧');

    // (b) US + restricted 弹窗正文 & verdict 证据：无「只支持其中一侧」、无「位于 Gemini 已知受限地区列表内」
    expect(usRestrictedVerdict.reasons.join(' ')).not.toContain('位于 Gemini 已知受限地区列表内');
    expect(usRestrictedVerdict.reasons.join(' ')).toContain('未列在已知受限列表内');
    const usRestrictedGuide = usRestrictedAssess.priorityActions.find(
      (a) => a.id === 'ai_gemini_single_track' || a.id === 'ai_region_unsupported',
    )?.guide;
    expect(usRestrictedGuide).toBeDefined();
    const usRestrictedModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: usRestrictedGuide! }),
    );
    expect(usRestrictedModalHtml).toContain('出口地区未列为受限');
    expect(usRestrictedModalHtml).toContain('API 实测返回地区受限');
    expect(usRestrictedModalHtml).not.toContain('只支持');
    expect(usRestrictedModalHtml).not.toContain('其中一侧');

    // (c) 地区未知 + Gemini 403 blocked 弹窗正文：无「出口地区明明支持」、无 Claude / api.anthropic.com / 401
    const unknownBlockedGuide = unknownBlockedAssess.priorityActions.find(
      (a) => a.id === 'ai_api_blocked_unknown',
    )?.guide;
    expect(unknownBlockedGuide).toBeDefined();
    const unknownBlockedModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: unknownBlockedGuide! }),
    );
    expect(unknownBlockedModalHtml).toContain('出口地区暂未确认');
    expect(unknownBlockedModalHtml).toContain('generativelanguage.googleapis.com');
    expect(unknownBlockedModalHtml).toContain('400 API_KEY_INVALID');
    expect(unknownBlockedModalHtml).not.toContain('出口地区明明支持');
    expect(unknownBlockedModalHtml).not.toContain('Claude');
    expect(unknownBlockedModalHtml).not.toContain('api.anthropic.com');
    expect(unknownBlockedModalHtml).not.toContain('401');

    // (d) 地区未知 (null) + Gemini restricted 五处串联（Hero + evaluateAiEnvironmentRisk + 9 宫格 + 折叠/展开 + 弹窗正文）
    const unknownRestrictedVerdict = evaluateGeminiVerdict(
      {
        seenIp: null,
        seenCountry: null,
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: true,
        apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
        apiError: null,
        latencyMs: 190,
      },
      { ipReport: unknownCcReport, primarySiteIp: '198.51.100.77' },
    );
    const unknownRestrictedAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: unknownCcReport,
      verdict: unknownRestrictedVerdict,
    });
    const unknownRestrictedHero = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'r11-unknown-restricted',
        assessment: unknownRestrictedAssess,
        verdict: unknownRestrictedVerdict,
        report: unknownCcReport,
        egress: null,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    const unknownRestrictedMatrix = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: unknownRestrictedAssess.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'region',
        platformName: 'Gemini',
        factorIds: unknownRestrictedAssess.factors.map((f) => f.id),
      }),
    );
    const unknownRestrictedPill = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: unknownRestrictedVerdict,
        referenceCountryCode: null,
        mounted: true,
        onExpand: noop,
      }),
    );
    const unknownRestrictedDetail = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: unknownRestrictedVerdict,
        report: unknownCcReport,
        referenceCountryCode: null,
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    const unknownRestrictedGuide = unknownRestrictedAssess.priorityActions.find(
      (a) => a.id === 'ai_region_unsupported',
    )?.guide;
    expect(unknownRestrictedGuide).toBeDefined();
    const unknownRestrictedModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: unknownRestrictedGuide! }),
    );

    expect(unknownRestrictedHero).toContain('当前出口地区未确认，但 Gemini API 实测返回地区受限');
    expect(unknownRestrictedHero).not.toContain('当前出口地区不在 Gemini 支持列表内');
    expect(unknownRestrictedMatrix).toContain('地区未知 · API 实测返回地区受限');
    expect(unknownRestrictedMatrix).not.toContain('App 与 API 均受限');
    expect(unknownRestrictedPill).toContain('地区未知 · API 地区受限');
    expect(unknownRestrictedDetail).toContain('地区未知 · API 地区受限');
    expect(unknownRestrictedModalHtml).toContain('当前出口地区暂未确认');
    expect(unknownRestrictedModalHtml).toContain('API 实测返回地区受限');
    expect(unknownRestrictedModalHtml).not.toContain('不在 Gemini 支持名单内');
    expect(
      [
        hkModalHtml,
        usRestrictedModalHtml,
        unknownBlockedModalHtml,
        unknownRestrictedHero,
        unknownRestrictedMatrix,
        unknownRestrictedModalHtml,
      ].join(' '),
    ).not.toMatch(FORBIDDEN_ZH_RE);

    // =========================================================================
    // R12 最终 3 处文案对齐断言：
    // ① 地区未知 + 普通 HTTP 400 -> 弹窗与 9 宫格写 HTTP 400、不硬编码 403
    // ② Claude 与 ChatGPT 地区未知 + 403 -> 9 宫格与弹窗绝不写「地区不在受限名单」
    // ③ CF 真单轨 (appSupported=true, apiSupported=false) + restricted -> 5 处统一为仅 API 受限
    // =========================================================================
    // ① 地区未知 + Gemini 普通 HTTP 400（无 API_KEY_INVALID、无 location unsupported）
    const unknown400Verdict = evaluateGeminiVerdict(
      {
        seenIp: null,
        seenCountry: null,
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: false,
        apiBodySnippet: '{"error":{"message":"Bad Request"}}',
        apiError: null,
        latencyMs: 170,
      },
      { ipReport: unknownCcReport, primarySiteIp: '198.51.100.77' },
    );
    expect(unknown400Verdict.apiProbeStatus).toBe('blocked');
    const unknown400Assess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: unknownCcReport,
      verdict: unknown400Verdict,
    });
    const unknown400RegionCheck = unknown400Assess.checks.find((c) => c.key === 'region');
    expect(unknown400RegionCheck?.currentValue).toContain('HTTP 400');
    expect(unknown400RegionCheck?.detail).toContain('HTTP 400');
    expect(unknown400RegionCheck?.currentValue).not.toContain('403');
    expect(unknown400RegionCheck?.detail).not.toContain('403');
    const unknown400Guide = unknown400Assess.priorityActions.find(
      (a) => a.id === 'ai_api_blocked_unknown',
    )?.guide;
    expect(unknown400Guide).toBeDefined();
    const unknown400ModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: unknown400Guide! }),
    );
    expect(unknown400ModalHtml).toContain('HTTP 400');
    expect(unknown400ModalHtml).not.toContain('403');

    // ② Claude 与 ChatGPT 地区未知 + 403 blocked -> 卡片与弹窗均不出现「地区不在受限名单」
    for (const [plat, platName, expectedVerify] of [
      ['claude', 'Claude', 'api.anthropic.com'],
      ['chatgpt', 'ChatGPT', 'api.openai.com'],
    ] as const) {
      const blockedVerdict = makeVerdict({
        platform: plat,
        name: platName,
        status: 'risky',
        seenIp: null,
        seenCountry: null,
        inSupportedList: null,
        apiProbeStatus: 'blocked',
        apiHttpStatus: 403,
      });
      const blockedAssess = evaluateAiEnvironmentRisk({
        platform: plat,
        mode: 'self',
        ipReport: unknownCcReport,
        verdict: blockedVerdict,
      });
      const regChk = blockedAssess.checks.find((c) => c.key === 'region');
      expect(regChk?.currentValue).toContain('出口地区暂未确认，接口实测返回拦截（403）');
      expect(regChk?.detail).toContain('出口地区暂未确认，接口实测返回拦截（403）');
      expect(regChk?.detail).not.toContain('地区不在受限名单');
      expect(JSON.stringify(blockedAssess)).not.toContain('虽未命中地区受限列表');
      const blockedGuide = blockedAssess.priorityActions.find(
        (a) => a.id === 'ai_api_blocked_unknown',
      )?.guide;
      expect(blockedGuide).toBeDefined();
      const blockedModalHtml = renderToStaticMarkup(
        React.createElement(ActionGuideCard, { guide: blockedGuide! }),
      );
      expect(blockedModalHtml).toContain('出口地区暂未确认');
      expect(blockedModalHtml).toContain(expectedVerify);
      expect(blockedModalHtml).not.toContain('出口地区明明支持');
      expect(blockedModalHtml).not.toContain('地区不在受限名单');
    }

    // ③ CF 真单轨 (appSupported=true, apiSupported=false) + restricted -> 5 处统一为仅 API 受限
    const cfReport = makeReport({
      ip: '198.51.100.99',
      geo: {
        ...makeReport().geo,
        primary: { source: 'dbip', countryCode: 'CF', countryName: '中非' },
      },
    });
    const cfRestrictedVerdict = evaluateGeminiVerdict(
      {
        seenIp: '198.51.100.99',
        seenCountry: 'CF',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: true,
        apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
        apiError: null,
        latencyMs: 210,
      },
      { ipReport: cfReport, primarySiteIp: '198.51.100.99' },
    );
    const cfRestrictedAssess = evaluateAiEnvironmentRisk({
      platform: 'gemini',
      mode: 'self',
      ipReport: cfReport,
      verdict: cfRestrictedVerdict,
    });
    const cfHeroHtml = renderToStaticMarkup(
      React.createElement(AiRiskHeroCard, {
        platform: 'gemini',
        platformName: 'Gemini',
        runKey: 'r12-cf-single-track',
        assessment: cfRestrictedAssess,
        verdict: cfRestrictedVerdict,
        report: cfReport,
        egress: null,
        hasRealIpReport: true,
        isLookup: false,
        isScanning: false,
        scanComplete: true,
        isErrorNoReport: false,
        maskIp: true,
        onToggleMaskIp: noop,
        onInspectScore: noop,
        onRetest: noop,
      }),
    );
    const cfMatrixHtml = renderToStaticMarkup(
      React.createElement(AiEnvironmentMatrix, {
        checks: cfRestrictedAssess.checks,
        isLoading: false,
        isLookup: false,
        defaultOpenKey: 'region',
        platformName: 'Gemini',
        factorIds: cfRestrictedAssess.factors.map((f) => f.id),
      }),
    );
    const cfPillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: cfRestrictedVerdict,
        referenceCountryCode: 'CF',
        mounted: true,
        onExpand: noop,
      }),
    );
    const cfDetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: cfRestrictedVerdict,
        report: cfReport,
        referenceCountryCode: 'CF',
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    const cfGuide = cfRestrictedAssess.priorityActions.find(
      (a) => a.id === 'ai_gemini_single_track',
    )?.guide;
    expect(cfGuide).toBeDefined();
    const cfModalHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: cfGuide! }),
    );

    expect(cfHeroHtml).toContain(
      '当前出口仅 Gemini API 受限（网页/App 未列为受限名单，仅有名单参考）',
    );
    expect(cfHeroHtml).toContain('>API 地区受限<');
    expect(cfHeroHtml).not.toContain('当前出口地区不在 Gemini 支持列表内');
    expect(cfHeroHtml).not.toContain('>地区不支持<');
    expect(cfMatrixHtml).toContain('仅 API 受限（网页/App 未列为受限）');
    expect(cfPillHtml).toContain('单轨名单受限 · API 地区受限');
    expect(cfDetailHtml).toContain('名单未列为受限');
    expect(cfDetailHtml).toContain('单轨名单受限 · API 地区受限');
    // P1-2: CF + 210ms restricted 展开区摘要精确写「接口可达，返回地区受限（耗时 210ms）」，绝不写「响应正常」
    expect(cfDetailHtml).toContain('接口可达，返回地区受限（耗时 210ms）');
    expect(cfDetailHtml).not.toContain('响应正常');
    expect(cfModalHtml).toContain(
      '当前出口仅 Gemini API 受限（网页/App 未列为受限名单，仅有名单参考）',
    );

    // P1-3: 异常态首次自动展开一次，随后允许用户手动「收起」与重新「展开」（绝不永久锁死）
    let panelState = { open: false, autoExpandedForAnomaly: false };
    panelState = advancedPanelReducer(panelState, { type: 'sync_anomaly', hasAnomaly: true });
    expect(panelState).toEqual({ open: true, autoExpandedForAnomaly: true });
    // 手动收起
    panelState = advancedPanelReducer(panelState, { type: 'toggle' });
    expect(panelState).toEqual({ open: false, autoExpandedForAnomaly: true });
    // 异常仍在时的重渲染绝不把面板强行弹回展开
    panelState = advancedPanelReducer(panelState, { type: 'sync_anomaly', hasAnomaly: true });
    expect(panelState.open).toBe(false);
    // 手动重新展开
    panelState = advancedPanelReducer(panelState, { type: 'toggle' });
    expect(panelState.open).toBe(true);
    // 异常消除后重置自动展开标记
    panelState = advancedPanelReducer(panelState, { type: 'sync_anomaly', hasAnomaly: false });
    expect(panelState.autoExpandedForAnomaly).toBe(false);

    // 非阻塞 3 行：普通 HTTP 400 未识别响应 -> 胶囊与展开明细显示「API 响应未识别（HTTP 400）」
    const unknown400PillHtml = renderToStaticMarkup(
      React.createElement(PlatformDomainPillStrip, {
        platform: 'gemini',
        verdict: unknown400Verdict,
        referenceCountryCode: null,
        mounted: true,
        onExpand: noop,
      }),
    );
    const unknown400DetailHtml = renderToStaticMarkup(
      React.createElement(PlatformEndpointDiagnosticSection, {
        platform: 'gemini',
        verdict: unknown400Verdict,
        report: unknownCcReport,
        referenceCountryCode: null,
        hasRealIpReport: true,
        isLookup: false,
        isErrorNoReport: false,
        maskIp: true,
        mounted: true,
      }),
    );
    expect(unknown400PillHtml).toContain('地区未知 · API 响应未识别（HTTP 400）');
    expect(unknown400PillHtml).not.toContain('API 实测被拦截');
    expect(unknown400DetailHtml).toContain('地区未知 · API 响应未识别（HTTP 400）');
    expect(unknown400DetailHtml).not.toContain('API 实测被拦截');

    expect(
      [cfHeroHtml, cfMatrixHtml, cfDetailHtml, cfModalHtml, unknown400ModalHtml].join(' '),
    ).not.toMatch(FORBIDDEN_ZH_RE);

    // =========================================================================
    // R14 P0 隐私打码（diag.summary / ep.detail / verdict.reasons）+ P1 混合端点与高延迟受限
    // =========================================================================
    // (1) P0 隐私：Claude 与 ChatGPT 同国多出口 IPv4 + IPv6 四组 maskIp=true / maskIp=false 双向断言
    const ipv4A = '203.0.113.11';
    const ipv4B = '198.51.100.22';
    const ipv6A = '2001:db8:aaaa:1111::1';
    const ipv6B = '2001:db8:bbbb:2222::2';

    const makeTrace = (ip: string, country: string, colo: string) => ({
      ip,
      country,
      colo,
      reachable: true,
      httpStatus: 200,
      latencyMs: 80,
      error: null,
    });

    const claudeV4Split = evaluateClaudeVerdict({
      traceIp: ipv4A,
      traceCountry: 'US',
      traceColo: 'SJC',
      traceLatencyMs: 65,
      traceReachable: true,
      apiTrace: makeTrace(ipv4B, 'US', 'LAX'),
      platformTrace: null,
      consoleTrace: null,
      apiHttpStatus: 401,
      apiBodySnippet: '{"type":"error"}',
      apiError: null,
      apiLatencyMs: 80,
      latencyMs: 80,
    });
    const claudeV6Split = evaluateClaudeVerdict({
      traceIp: ipv6A,
      traceCountry: 'US',
      traceColo: 'SJC',
      traceLatencyMs: 65,
      traceReachable: true,
      apiTrace: makeTrace(ipv6B, 'US', 'LAX'),
      platformTrace: null,
      consoleTrace: null,
      apiHttpStatus: 401,
      apiBodySnippet: '{"type":"error"}',
      apiError: null,
      apiLatencyMs: 80,
      latencyMs: 80,
    });
    const chatgptV4Split = evaluateChatGptVerdict({
      traceIp: ipv4A,
      traceCountry: 'US',
      traceColo: 'SJC',
      traceLatencyMs: 65,
      traceReachable: true,
      apiTrace: makeTrace(ipv4B, 'US', 'LAX'),
      platformTrace: null,
      apiHttpStatus: 200,
      cookieConsentRequired: false,
      unsupportedCountryFlag: false,
      apiBodySnippet: '{}',
      apiError: null,
      apiLatencyMs: 80,
      latencyMs: 80,
    });
    const chatgptV6Split = evaluateChatGptVerdict({
      traceIp: ipv6A,
      traceCountry: 'US',
      traceColo: 'SJC',
      traceLatencyMs: 65,
      traceReachable: true,
      apiTrace: makeTrace(ipv6B, 'US', 'LAX'),
      platformTrace: null,
      apiHttpStatus: 200,
      cookieConsentRequired: false,
      unsupportedCountryFlag: false,
      apiBodySnippet: '{}',
      apiError: null,
      apiLatencyMs: 80,
      latencyMs: 80,
    });

    for (const [plat, splitVerdict, rawA, rawB] of [
      ['claude', claudeV4Split, ipv4A, ipv4B],
      ['claude', claudeV6Split, ipv6A, ipv6B],
      ['chatgpt', chatgptV4Split, ipv4A, ipv4B],
      ['chatgpt', chatgptV6Split, ipv6A, ipv6B],
    ] as const) {
      expect(splitVerdict.diagnostics?.summary).toContain(rawA);
      expect(splitVerdict.diagnostics?.summary).toContain(rawB);
      const maskedDetailHtml = renderToStaticMarkup(
        React.createElement(PlatformEndpointDiagnosticSection, {
          platform: plat,
          verdict: splitVerdict,
          report: makeReport({ ip: rawA }),
          hasRealIpReport: true,
          isLookup: false,
          isErrorNoReport: false,
          maskIp: true,
          mounted: true,
        }),
      );
      expect(maskedDetailHtml).not.toContain(rawA);
      expect(maskedDetailHtml).not.toContain(rawB);
      const unmaskedDetailHtml = renderToStaticMarkup(
        React.createElement(PlatformEndpointDiagnosticSection, {
          platform: plat,
          verdict: splitVerdict,
          report: makeReport({ ip: rawA }),
          hasRealIpReport: true,
          isLookup: false,
          isErrorNoReport: false,
          maskIp: false,
          mounted: true,
        }),
      );
      expect(unmaskedDetailHtml).toContain(rawA);
      expect(unmaskedDetailHtml).toContain(rawB);
    }

    // (2) P1: evaluateChatGptVerdict HK restricted / error / error 混合态 -> 不误说「实测域名均触发地区受限」
    const chatgptHkMixed = evaluateChatGptVerdict({
      traceIp: null,
      traceCountry: null,
      traceReachable: false,
      apiTrace: null,
      platformTrace: null,
      apiHttpStatus: 403,
      cookieConsentRequired: null,
      unsupportedCountryFlag: true,
      apiBodySnippet: '{"unsupported_country":true}',
      apiError: null,
      apiLatencyMs: 240,
      latencyMs: 240,
    });
    const mixedSummary = chatgptHkMixed.diagnostics?.summary ?? '';
    expect(mixedSummary).toContain('返回地区受限');
    expect(mixedSummary).toContain('未响应或受阻');
    expect(mixedSummary).not.toContain('实测域名均触发地区受限');

    // (3) 高延迟受限不吞掉地区结论：CF + 3000ms restricted -> 先给地区受限结论再附耗时与延迟偏高
    const cfSlowRestricted = evaluateGeminiVerdict(
      {
        seenIp: '198.51.100.99',
        seenCountry: 'CF',
        apiHttpStatus: 400,
        apiKeyInvalidSeen: false,
        locationUnsupportedSeen: true,
        apiBodySnippet: '{"error":{"message":"User location is not supported for the API use."}}',
        apiError: null,
        latencyMs: 3000,
      },
      { ipReport: cfReport, primarySiteIp: '198.51.100.99' },
    );
    const cfSlowSummary = cfSlowRestricted.diagnostics?.summary ?? '';
    expect(cfSlowSummary).toContain('返回地区受限');
    expect(cfSlowSummary).toContain('3.00s');
    expect(cfSlowSummary).toContain('链路延迟偏高');
    expect(cfSlowSummary).not.toContain('响应正常');
    expect([mixedSummary, cfSlowSummary].join(' ')).not.toMatch(FORBIDDEN_ZH_RE);
  });

  it('12. #164 Codex final content audit regressions: zero raw IP in rejected banner, mode-synced Claude Code prompt, mobile/Safari/geo guide accuracy, verify criteria, and non-exaggerated reputation/region verdicts', () => {
    const noop = () => {};

    // (1) 拒绝查指定 IP 横幅：零明文 IP、零 ?ip= 参数、纯路径 /
    for (const Component of [ClaudeWorkbench, ChatGptWorkbench, GeminiWorkbench]) {
      const bannerHtml = renderToStaticMarkup(
        React.createElement(
          UiProvider,
          null,
          React.createElement(Component, { rejectedLookupIp: '198.51.100.77' }),
        ),
      );
      expect(bannerHtml).toContain('本页仅检测当前设备出口');
      expect(bannerHtml).toContain('href="/"');
      expect(bannerHtml).toContain('前往 IP 纯净度查询');
      expect(bannerHtml).not.toContain('198.51.100.77');
      expect(bannerHtml).not.toContain('?ip=');
    }

    // (2) 中文 Claude Tab 2「复制给 Claude Code」严格随模式与 OS 同步，极简模式静默 -o /dev/null，且统一为「5 类检查结果」
    const cmds = buildTerminalDeepCommands('https://ipqc.cc', 'tok9988');
    expect(cmds.unix).toContain('5 类检查结果');
    expect(cmds.unix).not.toContain('5 个脱敏字段');
    expect(cmds.claudeCodePrompts.simple).toContain('-o /dev/null');
    expect(cmds.claudeCodePrompts.simple).toContain('https://ipqc.cc/cli?t=tok9988');
    expect(cmds.claudeCodePrompts.simple).toContain('只需告诉我是否执行成功');
    expect(cmds.claudeCodePrompts.simple).not.toContain(cmds.simpleCurl);
    expect(cmds.claudeCodePrompts.simple).not.toContain('api.anthropic.com');
    expect(cmds.claudeCodePrompts.simple).not.toContain('--noproxy');
    expect(cmds.claudeCodePrompts.simple).not.toContain('printenv');
    expect(cmds.claudeCodePrompts.powershell).toContain(cmds.powershell);
    expect(cmds.claudeCodePrompts.powershell).toContain('-NoProxy');
    expect(cmds.claudeCodePrompts.powershell).not.toContain('printenv');
    expect(cmds.claudeCodePrompts.unix).toContain(cmds.unix);

    // (3) 去除字面红线误中 + 手机端/Safari/定位指引纠偏
    const dnsInfraReport = makeReport({
      flags: { ...makeReport().flags, infrastructureKind: 'public_dns' },
    });
    const infraVerdict = buildVerdict(dnsInfraReport) ?? '';
    expect(infraVerdict).toContain('无法据此判断');
    expect(infraVerdict).not.toMatch(FORBIDDEN_ZH_RE);

    const iosUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const androidChromeUa =
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const desktopChromeUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    const webrtcGuide = buildWebRtcActionGuide('global_leak');
    const ipv6Guide = buildIpv6ActionGuide();
    for (const mobileUa of [iosUa, androidChromeUa]) {
      const rtcState = resolveGuideDeviceState(webrtcGuide, mobileUa);
      expect(rtcState.device.isMobile).toBe(true);
      expect(rtcState.matchedBranchId).toBeNull();
      expect(rtcState.showMobileDesktopNotice).toBe(true);

      const v6State = resolveGuideDeviceState(ipv6Guide, mobileUa);
      expect(v6State.matchedBranchId).toBeNull();
      expect(v6State.showMobileDesktopNotice).toBe(true);
    }

    const mobileZhHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: webrtcGuide, userAgent: androidChromeUa }),
    );
    expect(mobileZhHtml).toContain('以下操作适用于桌面浏览器/电脑端；手机端请先切换网络后在本机重新检测');
    expect(mobileZhHtml).not.toContain('qc-guide-dev');
    expect(mobileZhHtml).not.toContain('>当前<');

    const mobileEnHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, {
        guide: buildEnWebRtcActionGuide(),
        locale: 'en',
        userAgent: iosUa,
      }),
    );
    expect(mobileEnHtml).toContain('These steps apply to desktop browsers/computers');
    expect(mobileEnHtml).not.toContain('qc-guide-dev');
    expect(mobileEnHtml).not.toMatch(EN_HAN_CHAR_RE);

    const desktopHtml = renderToStaticMarkup(
      React.createElement(ActionGuideCard, { guide: webrtcGuide, userAgent: desktopChromeUa }),
    );
    expect(desktopHtml).toContain('qc-guide-dev');
    expect(desktopHtml).toContain('>当前<');
    expect(desktopHtml).not.toContain('data-mobile-desktop-notice');

    // environment.ts: Safari 不推 Chrome 扩展，Chrome 保留扩展，Firefox 走 about:config
    const globalWebRtcLeak: WebRtcReport = {
      status: 'critical',
      leakedIps: ['198.51.100.240'],
      globalStunIps: ['198.51.100.240'],
      chinaStunIps: [],
      hasDomesticLeak: false,
      hasMdnsOnly: false,
      candidates: [
        {
          stunServer: 'stun:stun.l.google.com:19302',
          region: 'global',
          ips: ['198.51.100.240'],
          status: 'ok',
          latencyMs: 50,
        },
      ],
      conclusion: 'global leak',
      evidence: 'global leak',
      latencyMs: 80,
    };
    const safariFix = buildPrioritySuggestions({
      ipReport: makeReport(),
      browserFamily: 'safari',
      webrtc: globalWebRtcLeak,
    }).find((s) => s.id === 'fix-webrtc-global');
    expect(safariFix?.action).not.toContain('WebRTC Network Limiter');
    expect(safariFix?.action).toContain('STUN 实测为准');
    expect(safariFix?.howToVerify).not.toContain('默认已限制');

    const chromeFix = buildPrioritySuggestions({
      ipReport: makeReport(),
      browserFamily: 'chrome',
      osFamily: 'macos',
      webrtc: globalWebRtcLeak,
    }).find((s) => s.id === 'fix-webrtc-global');
    expect(chromeFix?.action).toContain('WebRTC Network Limiter');

    // #176-3: Android Chrome / iOS Safari 移动端 WebRTC critical 绝不推荐安装桌面 Chrome 扩展
    for (const [mobileBrowser, mobileOs] of [
      ['chrome', 'android'],
      ['safari', 'ios'],
    ] as const) {
      const mobileWebRtcSuggestions = buildPrioritySuggestions({
        ipReport: makeReport(),
        browserFamily: mobileBrowser,
        osFamily: mobileOs,
        webrtc: globalWebRtcLeak,
      });
      const mobileFix = mobileWebRtcSuggestions.find((s) => s.id === 'fix-webrtc-global');
      expect(mobileFix?.action).toContain('手机浏览器无法安装桌面扩展');
      expect(mobileFix?.action).not.toContain('安装 Google 官方扩展');
      expect(mobileFix?.action).not.toContain('WebRTC Network Limiter');
      expect(mobileFix?.howToVerify).not.toContain('WebRTC Network Limiter');
      const mobileReport = makeReport();
      const mobileHomeHtml = renderPurity(
        { ...makeSplitState(mobileReport), suggestions: mobileWebRtcSuggestions },
        mobileReport,
      );
      expect(mobileHomeHtml).toContain('手机浏览器无法安装桌面扩展');
      expect(mobileHomeHtml).not.toContain('安装 Google 官方扩展');
    }

    // #176-2: US 主出口 + 仅国内 CN IPv6（domestic_only，无国际 IPv6、split unproven）首页绝不推关闭公网 IPv6
    const domesticOnlyV6Egress = {
      ...EGRESS,
      ipv4: '203.0.113.16',
      ipv6: null,
      chinaIp: '2408:8000:1234::4444',
      endpoints: [
        {
          id: 'self',
          label: '本站',
          category: 'self' as const,
          source: 'ipqc.cc',
          ip: '203.0.113.16',
          country: 'US',
          reachable: true,
          status: 'ok' as const,
          latencyMs: 50,
        },
        {
          id: 'china_cf',
          label: '国内双栈',
          category: 'china' as const,
          source: 'www.cloudflare-cn.com',
          ip: '2408:8000:1234::4444',
          country: 'CN',
          reachable: true,
          status: 'ok' as const,
          latencyMs: 30,
        },
      ],
    };
    const domesticOnlySuggestions = buildPrioritySuggestions({
      ipReport: makeReport({
        geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'US', countryName: '美国' } },
      }),
      ipCountry: 'US',
      egress: domesticOnlyV6Egress,
    });
    expect(domesticOnlySuggestions.find((s) => s.id === 'fix-ipv6')).toBeUndefined();
    const domesticOnlyReport = makeReport();
    const domesticOnlyHomeHtml = renderPurity(
      {
        ...makeSplitState(domesticOnlyReport),
        egress: probe(domesticOnlyV6Egress),
        suggestions: domesticOnlySuggestions,
      },
      domesticOnlyReport,
    );
    expect(domesticOnlyHomeHtml).not.toContain('关闭公网 IPv6');

    // 对照正例：实测跨国国际双栈冲突（scope === 'international'）仍正常生成 fix-ipv6
    const intlConflictV6Egress = {
      ...domesticOnlyV6Egress,
      ipv6: '2408:8000:1234::4444',
      endpoints: [
        ...domesticOnlyV6Egress.endpoints,
        {
          id: 'ipv6',
          label: '国际 IPv6',
          category: 'ipv6' as const,
          source: 'ipv6.icanhazip.com',
          ip: '2408:8000:1234::4444',
          country: 'CN',
          reachable: true,
          status: 'ok' as const,
          latencyMs: 60,
        },
      ],
    };
    const intlConflictSuggestions = buildPrioritySuggestions({
      ipReport: makeReport({
        geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'US', countryName: '美国' } },
      }),
      ipCountry: 'US',
      egress: intlConflictV6Egress,
    });
    expect(intlConflictSuggestions.find((s) => s.id === 'fix-ipv6')).toBeDefined();

    // Safari WebRTC & Geolocation guides (ZH + EN)
    const safariBranchZh = JSON.stringify(webrtcGuide.branches.find((b) => b.id === 'webrtc-safari'));
    expect(safariBranchZh).not.toContain('自动隐藏公网地址');
    expect(safariBranchZh).toContain('STUN 实测为准');

    const safariBranchEn = JSON.stringify(
      buildEnWebRtcActionGuide().branches.find((b) => b.id === 'en-webrtc-safari'),
    );
    expect(safariBranchEn).not.toContain('masks WebRTC by default');
    expect(safariBranchEn).toContain('rely on the live STUN result');
    expect(safariBranchEn).not.toMatch(EN_HAN_CHAR_RE);

    const geoZh = JSON.stringify(buildGeolocationActionGuide());
    expect(geoZh).not.toContain('chrome://settings/content/location');
    expect(geoZh).not.toContain('全部桌面浏览器通用');
    expect(geoZh).not.toContain('一次性清理所有站点');
    expect(geoZh).toContain('在当前网站权限中把位置改为「询问」或「禁止」，再刷新本页');

    const geoEn = JSON.stringify(buildEnGeolocationActionGuide());
    expect(geoEn).not.toContain('chrome://settings/content/location');
    expect(geoEn).not.toContain('Works on all desktop browsers');
    expect(geoEn).not.toContain('clear all granted sites');
    expect(geoEn).toContain("Set Location to Ask or Block in this site's permissions, then reload.");
    expect(geoEn).not.toMatch(EN_HAN_CHAR_RE);

    // (4) 复测依据精准化：DNS、CLI 变量、API 200 验收
    const dnsGuide = buildDnsActionGuide('all_cn');
    expect(dnsGuide.doneWhen).not.toContain('变成海外');
    expect(dnsGuide.doneWhen).toContain('跨区非公共解析提示消失');
    expect(dnsGuide.doneWhen).toContain('预期公共解析器');

    const cliZh = JSON.stringify(buildCliMismatchActionGuide());
    expect(cliZh).not.toContain('默认直连');
    expect(cliZh).not.toContain('确认终端是否指向了与浏览器相同的出口');
    expect(cliZh).toContain('这里只显示相关变量名，实际出口请回多端核对重测');

    const cliEn = JSON.stringify(buildEnCliMismatchActionGuide());
    expect(cliEn).not.toContain('direct routing');
    expect(cliEn).toContain('This only lists matching variable names');
    expect(cliEn).not.toMatch(EN_HAN_CHAR_RE);

    expect(buildApiBlockedActionGuide('Claude').doneWhen).toContain('HTTP 401 或 200');
    expect(buildApiBlockedActionGuide('Gemini').doneWhen).toContain('400 API_KEY_INVALID 或 HTTP 200');

    // (5) 信誉与地区结论去过度：IPsum 轻度、机房+黑名单并存、Claude/ChatGPT 仅接口受限
    const lowIpsumReport = makeReport({
      ipType: 'datacenter',
      flags: {
        ...makeReport().flags,
        isDatacenter: true,
        ipsumHits: 2,
        blacklistHitCount: 1,
      },
    });
    const lowBlAssessment = evaluateAiEnvironmentRisk({
      platform: 'claude',
      mode: 'self',
      ipReport: lowIpsumReport,
      verdict: makeVerdict({ platform: 'claude', name: 'Claude', seenCountry: 'US', inSupportedList: true }),
      egress: EGRESS,
    });
    const lowBlAction = lowBlAssessment.priorityActions.find((a) => a.id === 'ai_blacklist_low');
    expect(lowBlAction?.guide?.plainSummary).toContain('少量来源有记录');
    expect(lowBlAction?.guide?.plainSummary).not.toContain('极易 403 或无限验证');

    const dcAction = lowBlAssessment.priorityActions.find(
      (a) => a.id === 'ai_datacenter_clean' || a.id === 'ai_dirty_vps',
    );
    const dcFactor = lowBlAssessment.factors.find(
      (f) => f.id === 'datacenter_clean' || f.id === 'dirty_vps',
    );
    const dcText = [
      dcAction?.action ?? '',
      dcAction?.guide?.plainSummary ?? '',
      dcFactor?.detail ?? '',
      buildExitReputationActionGuide('datacenter').plainSummary,
    ].join(' ');
    expect(dcText).toContain('机房属性本身不说明是否上榜');
    expect(dcText).not.toContain('没中黑名单');
    expect(dcText).not.toContain('未命中黑名单');
    expect(dcText).not.toContain('未命中恶意黑名单');

    // Claude / ChatGPT 仅接口返回地区受限（参考地区 US 未列为受限 & 参考地区未知）
    for (const [plat, platName] of [
      ['claude', 'Claude'],
      ['chatgpt', 'ChatGPT'],
    ] as const) {
      const usReport = makeReport({
        geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'US', countryName: '美国' } },
      });
      const usApiRestrictedVerdict = makeVerdict({
        platform: plat,
        name: platName,
        status: 'unsupported',
        riskTone: 'region-restricted',
        seenCountry: 'US',
        inSupportedList: true,
        apiProbeStatus: 'restricted',
        evidenceBasis: 'live-api',
      });
      const usAssess = evaluateAiEnvironmentRisk({
        platform: plat,
        mode: 'self',
        ipReport: usReport,
        verdict: usApiRestrictedVerdict,
        egress: EGRESS,
      });
      const usAct = usAssess.priorityActions.find((a) => a.id === 'ai_region_unsupported');
      expect(usAct?.observed).toContain('未列为受限');
      expect(usAct?.observed).not.toContain(`命中 ${platName} 受限名单`);
      expect(usAct?.whenToCare).not.toContain('每次访问均会被拦截');

      const usHeroHtml = renderToStaticMarkup(
        React.createElement(AiRiskHeroCard, {
          platform: plat,
          platformName: platName,
          runKey: 'audit-us-restricted',
          assessment: usAssess,
          verdict: usApiRestrictedVerdict,
          report: usReport,
          egress: EGRESS,
          hasRealIpReport: true,
          isLookup: false,
          isScanning: false,
          isErrorNoReport: false,
          maskIp: true,
          onToggleMaskIp: noop,
          onInspectScore: noop,
          onRetest: noop,
        }),
      );
      expect(usHeroHtml).toContain('参考地区未列为受限');
      expect(usHeroHtml).not.toContain(`不在 ${platName} 支持列表内`);
      expect(usHeroHtml).not.toContain('网络层即会拒绝访问');

      // 已知受限名单（CN）同样不得出现绝对化「每次访问均会被拦截 / 网络层即会拒绝访问」
      const cnReport = makeReport({
        geo: { ...makeReport().geo, primary: { source: 'dbip', countryCode: 'CN', countryName: '中国' } },
      });
      const cnVerdict = makeVerdict({
        platform: plat,
        name: platName,
        status: 'unsupported',
        riskTone: 'region-restricted',
        seenCountry: 'CN',
        inSupportedList: false,
        apiProbeStatus: 'restricted',
        evidenceBasis: 'live-api',
      });
      const cnAssess = evaluateAiEnvironmentRisk({
        platform: plat,
        mode: 'self',
        ipReport: cnReport,
        verdict: cnVerdict,
        egress: EGRESS,
      });
      const cnAct = cnAssess.priorityActions.find((a) => a.id === 'ai_region_unsupported');
      expect(cnAct?.observed).toContain('已知受限名单');
      expect(cnAct?.whenToCare).not.toContain('每次访问均会被拦截');

      const cnHeroHtml = renderToStaticMarkup(
        React.createElement(AiRiskHeroCard, {
          platform: plat,
          platformName: platName,
          runKey: 'audit-cn-restricted',
          assessment: cnAssess,
          verdict: cnVerdict,
          report: cnReport,
          egress: EGRESS,
          hasRealIpReport: true,
          isLookup: false,
          isScanning: false,
          isErrorNoReport: false,
          maskIp: true,
          onToggleMaskIp: noop,
          onInspectScore: noop,
          onRetest: noop,
        }),
      );
      expect(cnHeroHtml).toContain('已知受限名单');
      expect(cnHeroHtml).not.toContain('网络层即会拒绝访问');
    }
  });
});
