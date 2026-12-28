/**
 * AI 专页视图模型测试：五档、双 ISP 三态、扣分表与算式、跨界行、打码、文案红线
 */
import { describe, expect, it } from 'vitest';
import { makeReport, V6 } from '@/lib/purity/__tests__/fixtures';
import { evaluateDnsResolvers } from '@/lib/probes/dns';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import {
  AI_GAUGE_TIERS,
  aiTierIndex,
  buildAiPageView,
  classifyDualIsp,
  DUAL_ISP_FAQ_ID,
  type AiPageInput,
} from '../view-model';
import type { EgressReport, WebRtcReport } from '@/types/ipqc';
import { EGRESS, endpoints, makeAssessment, makeVerdict } from './fixtures';

function input(overrides: Partial<AiPageInput> = {}): AiPageInput {
  return {
    platformName: 'Claude',
    assessment: makeAssessment(),
    verdict: makeVerdict(),
    report: makeReport(),
    egress: EGRESS,
    webrtc: null,
    maskIp: false,
    completedAt: '2026-12-11T13:50:00Z',
    ...overrides,
  };
}

/** 把视图里所有文字拼起来，方便做文案红线检查 */
function allText(v: ReturnType<typeof buildAiPageView>): string {
  return JSON.stringify(v);
}

describe('AI 页五档刻度', () => {
  it('与 AI_RISK_TIERS 一致，按分数从低到高', () => {
    expect(AI_GAUGE_TIERS.map((t) => t.label)).toEqual(['极高受限风险', '高危风控特征', '存在风控诱因', '基本稳妥', '环境自然']);
    expect(AI_GAUGE_TIERS.map((t) => [t.min, t.hi])).toEqual([[0, 25], [25, 50], [50, 70], [70, 86], [86, 100]]);
    expect(aiTierIndex('low')).toBe(3);
    expect(aiTierIndex('critical')).toBe(0);
    expect(aiTierIndex(null)).toBeNull();
  });
});

describe('双 ISP 三态', () => {
  const native = { status: 'native_isp' as const, label: '原生宽带运营商自营网段', asnOrg: 'AT&T', registrantOrg: 'AT&T', evidence: '' };
  it('运营商自营网段 + 家宽才算已核实', () => {
    expect(classifyDualIsp(makeReport({ ipType: 'residential', subleaseInfo: native }))).toBe('verified');
    expect(classifyDualIsp(makeReport({ ipType: 'datacenter', subleaseInfo: native }))).toBe('none');
  });
  it('运营商子段外租托管是伪双 ISP', () => {
    expect(
      classifyDualIsp(makeReport({ subleaseInfo: { ...native, status: 'subleased_hosting', label: '运营商子段外租托管（伪双 ISP）' } })),
    ).toBe('pseudo');
    expect(classifyDualIsp(makeReport({ flags: { ...makeReport().flags, isSubleased: true } }))).toBe('pseudo');
  });
  it('登记信息缺失或单一机构不下结论', () => {
    expect(classifyDualIsp(makeReport({ ipType: 'residential' }))).toBe('none');
    expect(classifyDualIsp(makeReport({ ipType: 'residential', subleaseInfo: { ...native, status: 'single_org' } }))).toBe('none');
    expect(classifyDualIsp(null)).toBe('none');
  });
  it('骨干转接即使取得高分也保留骨干网标识', () => {
    const view = buildAiPageView(input({
      report: makeReport({ ipType: 'business', ipTypeLabel: '骨干网', ipTypeReasonCode: 'backbone_transit' }),
      assessment: makeAssessment({ factors: [], hardCapApplied: null, score: 94, tier: 'minimal' }),
    }));
    expect(view.facts.find((f) => f.key === 'network')).toMatchObject({ value: '骨干网', tone: 'neutral' });
    expect(view.verdict).toContain('骨干网出口');
    expect(view.dualIsp).toBe('none');
  });
  it('事实格和结论按三态写（L1 结论保持克制不重复括号细节）', () => {
    const verified = buildAiPageView(input({ report: makeReport({ ipType: 'residential', ipTypeLabel: '住宅家宽', subleaseInfo: native }), assessment: makeAssessment({ factors: [], hardCapApplied: null, score: 100, tier: 'minimal' }) }));
    expect(verified.facts.find((f) => f.key === 'network')).toMatchObject({ value: '家宽 · 双 ISP 已核实', tone: 'ok' });
    expect(verified.verdict).toBe('美国家宽出口，地区与接口正常，未见明显风险。');
    const pseudo = buildAiPageView(input({ report: makeReport({ subleaseInfo: { ...native, status: 'subleased_hosting' } }) }));
    expect(pseudo.facts.find((f) => f.key === 'network')).toMatchObject({ value: '外租托管 · 伪双 ISP', tone: 'warn' });
  });
  it('给出双 ISP 结论时事实格链到常见问题，不下结论时不链', () => {
    const verified = buildAiPageView(input({ report: makeReport({ ipType: 'residential', ipTypeLabel: '住宅家宽', subleaseInfo: native }) }));
    expect(verified.facts.find((f) => f.key === 'network')?.href).toBe(`#${DUAL_ISP_FAQ_ID}`);
    const pseudo = buildAiPageView(input({ report: makeReport({ subleaseInfo: { ...native, status: 'subleased_hosting' } }) }));
    expect(pseudo.facts.find((f) => f.key === 'network')?.href).toBe('#faq-dual-isp');
    const plain = buildAiPageView(input());
    expect(plain.facts.find((f) => f.key === 'network')?.href).toBeUndefined();
  });
});

describe('扣分在哪', () => {
  it('按影响从大到小排，扣分项配上对应的处理建议', () => {
    const v = buildAiPageView(input());
    expect(v.deductions.map((d) => d.delta)).toEqual([-14, -3, -2, -2]);
    expect(v.deductions[0]).toMatchObject({
      id: 'dirty_vps',
      title: '出口属于公共 VPS 机房段（IT7 Networks (BandwagonHost)）',
      tag: '留意',
      whenToCare: '长期稳定使用或反复遇到人机验证时。',
    });
    // 没有对应建议的扣分项：测到了什么 = 扣分项说明
    expect(v.deductions[1]).toMatchObject({ tag: '参考', action: null });
    expect(v.deductions[1].observed).toContain('仅作极轻度参考');
  });

  it('算式能对上最终分数时写完整算式', () => {
    expect(buildAiPageView(input()).sum).toBe('100 − 21 = 79，高频公共 VPS 机房段，上限 ≤ 78 → 78');
  });

  it('封顶没起作用时不写封顶', () => {
    const v = buildAiPageView(
      input({ assessment: makeAssessment({ score: 79, hardCapApplied: { cap: 82, reason: '数据中心机房属性，上限 ≤ 82' } }) }),
    );
    expect(v.sum).toBe('100 − 21 = 79');
  });

  it('对不上时只写封顶原因，不硬凑算式', () => {
    const v = buildAiPageView(input({ assessment: makeAssessment({ score: 60 }) }));
    expect(v.sum).toBe('受「高频公共 VPS 机房段，上限 ≤ 78」限制');
  });

  it('没对上扣分项的建议单独成行，不带分值', () => {
    const a = makeAssessment();
    a.priorityActions.push({ id: 'ai_extra', priority: 2, severity: 'high', category: 'routing', title: '额外建议', action: '核对', detail: '' });
    const v = buildAiPageView(input({ assessment: a }));
    expect(v.deductions.at(-1)).toMatchObject({ id: 'ai_extra', delta: null, tag: '需处理' });
  });
});

describe('身份页与出口线路', () => {
  it('四条不重复事实顺序固定，结论克制不复读且不出现"能用"', () => {
    const v = buildAiPageView(input());
    expect(v.facts.map((f) => f.label)).toEqual(['地区支持', '网络类型', 'IP 纯净度', '本机环境']);
    expect(v.facts.find((f) => f.key === 'network')?.value).toBe('机房 · 公共 VPS 段');
    expect(v.facts.find((f) => f.key === 'purity')).toMatchObject({ value: '72 分 · 中性', href: '/' });
    expect(v.verdict).toBe('美国机房出口，地区与接口正常；主要扣分来自网络类型。');
    expect(v.mrz).toBe('IPQC<<CLAUDE<<203.0.113.16<<US<<AS25820<<DC<VPS<<EP4/4<<078<<<<<<20261211');
    expect(allText(v)).not.toMatch(/能用/);
  });

  it('本机浏览器自动化等技术调试参数不写进主卡 L1 结论，只落在本机环境格与下方扣分明细', () => {
    const a = makeAssessment({
      score: 42,
      tier: 'high',
      factors: [
        {
          id: 'webdriver_or_headless',
          category: 'environment',
          label: '检测到浏览器自动化 / 无头环境特征（navigator.webdriver=true / HeadlessChrome）',
          impact: -22,
          severity: 'high',
          detail: 'navigator.webdriver=true',
        },
        {
          id: 'backbone_transit',
          category: 'ip',
          label: '骨干转接网络（NTT America Inc.）',
          impact: -6,
          severity: 'low',
          detail: '',
        },
      ],
    });
    const report = makeReport({
      ipType: 'business',
      ipTypeLabel: '骨干网',
      ipTypeReasonCode: 'backbone_transit',
    });
    const v = buildAiPageView(input({ assessment: a, report }));
    expect(v.verdict).toBe('美国骨干网出口，地区与接口正常。');
    expect(v.verdict).not.toContain('navigator.webdriver');
    expect(v.verdict).not.toContain('HeadlessChrome');
    expect(v.verdict).not.toContain('本机环境异常');
    expect(v.facts.find((f) => f.key === 'leak')).toMatchObject({
      label: '本机环境',
      value: '1 项环境异常',
      tone: 'bad',
    });
    expect(v.deductions[0]?.title).toContain('navigator.webdriver=true');
  });

  it('出口线路：国内 / 本站 / Claude，线路一致', () => {
    const v = buildAiPageView(input());
    expect(v.exits.map((e) => [e.label, e.display, e.note])).toEqual([
      ['国内出口', '198.51.100.240', '中国大陆 · 直连'],
      ['本站出口', '203.0.113.16', '美国'],
      ['Claude 出口', '203.0.113.16', '美国'],
    ]);
    expect(v.route).toEqual({ text: '线路一致', tone: 'ok' });
  });

  it('第三方 IPv4 回显与本站报告不同时，本站地址和归属使用同一来源', () => {
    const siteReport = makeReport({ ip: '203.0.113.42' });
    const egress = { ...EGRESS, ipv4: '198.51.100.44', endpoints: [] };
    const verdict = makeVerdict({ usesDifferentEgress: true });
    const view = buildAiPageView(input({ siteReport, egress, verdict }));
    expect(view.exits.find((r) => r.key === 'site')).toMatchObject({ ip: siteReport.ip, note: '美国' });
    expect(view.exits.find((r) => r.key === 'platform')?.ip).toBe(verdict.seenIp);
    const pending = buildAiPageView(input({ egress, verdict }));
    expect(pending.exits.find((r) => r.key === 'site')).toMatchObject({ ip: null, tone: 'pending' });
    const changed = buildAiPageView(input({ siteReport, egress: EGRESS, verdict }));
    expect(changed.exits.find((r) => r.key === 'site')?.meta).toBeNull();
  });

  it('全部测试域名均落入受限地区 DNS 时保留独立的 42 分上限并附保姆级指引；混合海外+国内 DNS 降为温和扣分不封顶', () => {
    const report = makeReport({
      ipType: 'business', ipTypeReasonCode: 'backbone_transit', ipTypeLabel: '骨干网',
      asn: { asn: 2914, org: 'NTT America Inc.', source: 'test' },
      flags: { ...makeReport().flags, isDatacenter: false, cloudProvider: null },
      nativeCheck: { ...makeReport().nativeCheck, status: 'native', registeredCountry: 'US' },
      score: { ...makeReport().score, value: 94, breakdown: [] },
    });

    // 1. 全部测得域名均走受限地区 DNS -> critical + 42 分硬封顶 + 清晰开/关双情况保姆指引
    const allCnAssessment = evaluateAiEnvironmentRisk({
      platform: 'claude', mode: 'self', ipReport: report, verdict: makeVerdict(),
      dns: evaluateDnsResolvers([
        { ip: '192.0.2.2', country: 'CN', isp: 'China Unicom', source: 'browserleaks.net (v4)' },
        { ip: '192.0.2.3', country: 'CN', isp: 'China Telecom', source: 'IPQC DNS' },
      ], { exitCountry: 'US' }),
    });
    const allCnView = buildAiPageView(input({ report, assessment: allCnAssessment }));
    expect(allCnView.score).toBe(42);
    expect(allCnView.sum).toContain('100 − 30 = 70');
    expect(allCnView.facts.find((f) => f.key === 'leak')?.label).toBe('DNS 解析');
    expect(allCnView.facts.find((f) => f.key === 'leak')?.tone).toBe('bad');
    expect(allCnView.verdict).toBe('美国骨干网出口，地区与接口正常。');
    const dnsDed = allCnView.deductions.find((d) => d.id === 'dns_leak_unsupported');
    expect(dnsDed?.observed).toContain('中国联通');
    expect(dnsDed?.guide?.branches).toHaveLength(2);
    expect(dnsDed?.guide?.branches[0]?.verdictBadge?.tone).toBe('on');
    expect(dnsDed?.guide?.branches[1]?.verdictBadge?.tone).toBe('off');

    // 2. 同时测到海外 + 国内解析器（典型规则分流）-> 温和扣 8 分且不封顶 42
    const mixedAssessment = evaluateAiEnvironmentRisk({
      platform: 'claude', mode: 'self', ipReport: report, verdict: makeVerdict(),
      dns: evaluateDnsResolvers([
        { ip: '192.0.2.1', country: 'US', isp: 'Google', source: 'IPQC DNS' },
        { ip: '192.0.2.2', country: 'CN', isp: 'China Unicom', source: 'browserleaks.net (v4)' },
      ], { exitCountry: 'US' }),
    });
    const mixedView = buildAiPageView(input({ report, assessment: mixedAssessment }));
    expect(mixedView.score).toBe(86); // 100 - 6 (backbone) - 8 (dns_leak_mixed) = 86
    expect(mixedView.facts.find((f) => f.key === 'leak')).toMatchObject({
      label: 'DNS 解析',
      value: '测试域名存在混合 DNS 解析',
      tone: 'warn',
    });
    const mixedDed = mixedView.deductions.find((d) => d.id === 'dns_leak_mixed');
    expect(mixedDed?.delta).toBe(-8);
    expect(mixedDed?.tag).toBe('留意');
    expect(mixedDed?.guide?.branches).toHaveLength(2);
  });

  it('跨界行只跟评估里的扣分项走', () => {
    const webrtc: WebRtcReport = {
      status: 'critical', leakedIps: ['198.51.100.240'], globalStunIps: ['198.51.100.240'], chinaStunIps: [],
      hasDomesticLeak: false, hasMdnsOnly: false, candidates: [], conclusion: '', evidence: '', latencyMs: 1,
    };
    const egress: EgressReport = {
      ...EGRESS,
      endpoints: [...EGRESS.endpoints, { id: 'ipify_v6', label: 'ipify', category: 'global', ip: V6, reachable: true, echoesIp: true, status: 'ok', latencyMs: 1, source: 'ipify' }],
    };
    // 评估里没有跨界扣分：即使探测数据里有地址，也不出跨界行
    expect(buildAiPageView(input({ webrtc, egress })).exits.some((e) => e.tone === 'bad')).toBe(false);

    const a = makeAssessment({ score: 43, hardCapApplied: { cap: 44, reason: 'WebRTC 跨界' } });
    a.factors.push(
      { id: 'webrtc_global_leak', category: 'leak', label: '国外 WebRTC STUN 观察到非主出口公网地址', impact: -22, hardCap: 44, severity: 'high', detail: '' },
      { id: 'ipv6_cross_country', category: 'leak', label: '国际 IPv6 与 IPv4 出口地区不一致（IPv6 归属 中国）', impact: -14, hardCap: 52, severity: 'high', detail: '' },
    );
    const v = buildAiPageView(input({ assessment: a, webrtc, egress }));
    expect(v.exits.filter((e) => e.tone === 'bad').map((e) => [e.label, e.ip])).toEqual([
      ['国外 WebRTC', '198.51.100.240'],
      ['国外 IPv6', V6],
    ]);
    expect(v.route).toEqual({ text: '2 处跨界', tone: 'bad' });
    expect(v.facts.find((f) => f.key === 'leak')).toMatchObject({ value: '2 处跨界 · WebRTC、IPv6', tone: 'bad' });
    expect(v.sum).toBe('100 − 57 = 43');
  });

  it('地区不支持：事实、结论都点名', () => {
    const v = buildAiPageView(
      input({
        verdict: makeVerdict({
          status: 'unsupported', label: '地区不支持', seenCountry: 'HK',
          endpoints: endpoints([{ status: 'restricted', httpStatus: 403 }]),
        }),
        assessment: makeAssessment({
          score: 12, tier: 'critical', hardCapApplied: { cap: 12, reason: '出口位于 Claude 受限地区，上限 ≤ 12' },
          factors: [{ id: 'region_unsupported', category: 'region', label: '出口位于 Claude 受限地区', impact: -88, hardCap: 12, severity: 'critical', detail: '' }],
          priorityActions: [],
        }),
        report: makeReport({ geo: { ...makeReport().geo, primary: { source: 'x', countryCode: 'HK', countryName: '中国香港' } } }),
      }),
    );
    expect(v.tierIndex).toBe(0);
    expect(v.facts.find((f) => f.key === 'region')).toMatchObject({ value: '中国香港 · 不支持', tone: 'bad' });
    expect(v.endpoints[0]).toMatchObject({ host: 'claude.ai', tone: 'bad' });
    expect(v.verdict).toBe('出口在中国香港，不在 Claude 支持地区名单内。');
    expect(v.sum).toBe('100 − 88 = 12');
  });

  it('打码时所有地址都脱敏，机读行用 X', () => {
    const a = makeAssessment();
    a.factors[1] = { ...a.factors[1], label: '出口 203.0.113.16 属于公共 VPS 机房段' };
    const v = buildAiPageView(input({ maskIp: true, assessment: a }));
    const text = allText(v).replace(/"ip":"[^"]*"/g, '');
    expect(text).not.toContain('203.0.113.16');
    expect(text).not.toContain('198.51.100.240');
    expect(v.mrz).toContain('IPQC<<CLAUDE<<203.0.XXX.16<<');
  });

  it('还没有评估时只给出口，不出分数和结论', () => {
    const v = buildAiPageView(input({ assessment: null }));
    expect(v.score).toBeNull();
    expect(v.tierIndex).toBeNull();
    expect(v.verdict).toBeNull();
    expect(v.facts).toEqual([]);
    expect(v.mrz).toBeNull();
    expect(v.exits.length).toBeGreaterThan(0);
  });
});

describe('和真实评分引擎对账', () => {
  it('机房出口的算式与引擎分数一致', () => {
    const report = makeReport();
    const verdict = makeVerdict();
    const assessment = evaluateAiEnvironmentRisk({ platform: 'claude', mode: 'self', ipReport: report, verdict, egress: EGRESS });
    const v = buildAiPageView(input({ assessment, report, verdict }));
    expect(v.score).toBe(assessment.score);
    expect(v.sum).not.toBeNull();
    expect(v.sum).not.toMatch(/^受/);
    expect(v.sum!.endsWith(String(assessment.score)) || v.sum!.endsWith(`→ ${assessment.score}`)).toBe(true);
    expect(allText(v)).not.toMatch(/能用/);
  });
});
