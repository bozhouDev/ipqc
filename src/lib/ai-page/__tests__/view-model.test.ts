/**
 * AI 专页视图模型测试：五档、双 ISP 三态、扣分表与算式、跨界行、打码、文案红线
 */
import { describe, expect, it } from 'vitest';
import { makeReport, V6 } from '@/lib/purity/__tests__/fixtures';
import { evaluateAiEnvironmentRisk } from '@/lib/scoring/ai-risk';
import {
  AI_GAUGE_TIERS,
  aiTierIndex,
  buildAiPageView,
  classifyDualIsp,
  type AiPageInput,
} from '../view-model';
import {
  PLATFORM_DISCLAIMER,
  type AiEnvironmentAssessment,
  type EgressReport,
  type PlatformEndpointProbe,
  type PlatformVerdict,
  type WebRtcReport,
} from '@/types/ipqc';

/** 四个核心域名都连通的实测结果 */
function endpoints(overrides: Partial<PlatformEndpointProbe>[] = []): PlatformEndpointProbe[] {
  const base: PlatformEndpointProbe[] = [
    { id: 'claude-web', role: '网页端', host: 'claude.ai', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 147, status: 'ok', detail: '' },
    { id: 'claude-api', role: 'API 接口', host: 'api.anthropic.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 401, latencyMs: 442, status: 'ok', detail: '' },
    { id: 'claude-platform', role: '开发者控制台', host: 'platform.claude.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 169, status: 'ok', detail: '' },
    { id: 'claude-console', role: 'Console 控制台', host: 'console.anthropic.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 161, status: 'ok', detail: '' },
  ];
  return base.map((b, i) => ({ ...b, ...(overrides[i] ?? {}) }));
}

/** Claude 平台实测结论 */
function makeVerdict(overrides: Partial<PlatformVerdict> = {}): PlatformVerdict {
  return {
    platform: 'claude',
    name: 'Claude',
    status: 'accessible',
    label: '地区可访问',
    disclaimer: PLATFORM_DISCLAIMER,
    targetIp: '203.0.113.16',
    seenIp: '203.0.113.16',
    seenCountry: 'US',
    inSupportedList: true,
    snapshotDate: '2026-12-09',
    apiProbeStatus: 'pass',
    apiHttpStatus: 401,
    endpoints: endpoints(),
    diagnostics: {
      routingConsistent: true,
      uniqueCountries: ['US'],
      uniqueIps: ['203.0.113.16'],
      splitRoutingNote: null,
      latencyGapNote: null,
      summary: '核心域名出口一致（美国）',
    },
    reasons: [],
    evidence: '',
    source: 'live',
    latencyMs: 180,
    ...overrides,
  };
}

const EGRESS: EgressReport = {
  ipv4: '203.0.113.16',
  ipv6: null,
  hasIpv6: false,
  chinaIp: '198.51.100.240',
  splitRoutingDetected: true,
  uniqueIps: [],
  summary: '',
  endpoints: [
    { id: 'self', label: '本站', category: 'self', ip: '203.0.113.16', country: 'US', reachable: true, echoesIp: true, status: 'ok', latencyMs: 1, source: 'self' },
    { id: 'china_cf', label: 'cf-cn', category: 'china', ip: '198.51.100.240', country: 'CN', reachable: true, echoesIp: true, status: 'ok', latencyMs: 1, source: 'cf-cn' },
  ],
};

/** 手工构造的评估：机房段封顶 78 + 两项轻度扣分 */
function makeAssessment(overrides: Partial<AiEnvironmentAssessment> = {}): AiEnvironmentAssessment {
  return {
    platform: 'claude',
    score: 78,
    riskIndex: 22,
    tier: 'low',
    tierLabel: '基本稳妥',
    banLikelihoodLabel: '较低风控风险',
    summary: '',
    disclaimer: '',
    hardCapApplied: { cap: 78, reason: '高频公共 VPS 机房段，上限 ≤ 78' },
    factors: [
      { id: 'timezone_mismatch', category: 'environment', label: '浏览器时区与出口所在时区存在跨区差异', impact: -3, severity: 'low', detail: '浏览器时区与当前出口所在地存在跨时区差异（属常见跨区使用场景，仅作极轻度参考）。' },
      { id: 'dirty_vps', category: 'ip', label: '公共 VPS 机房段（IT7 Networks (BandwagonHost)）', impact: -14, hardCap: 78, severity: 'medium', detail: '' },
      { id: 'broadcast_ip', category: 'ip', label: '跨区广播 IP（登记 CA → 定位 US）', impact: -2, severity: 'low', detail: '登记国与定位国不同。' },
      { id: 'language_mismatch', category: 'environment', label: '浏览器主语言与出口地区常用语言不同', impact: -2, severity: 'low', detail: '' },
    ],
    checks: [
      { key: 'region', title: '地区合规性', status: 'pass', currentValue: '美国（US） · 支持地区', recommendedValue: '', detail: '' },
      { key: 'routing_parity', title: '线路一致性', status: 'pass', currentValue: '已测核心域名出口一致', recommendedValue: '', detail: '' },
    ],
    priorityActions: [
      {
        id: 'ai_dirty_vps', priority: 1, severity: 'medium', category: 'ip',
        title: '出口属于公共 VPS 机房段（IT7 Networks (BandwagonHost)）',
        action: '当前单 IP 未命中黑名单时通常仍较稳妥，建议长期保持该出口固定不频繁切换。',
        detail: '', observed: '出口归属于公共 VPS 机房段，综合分上限 ≤ 78。',
        whenToCare: '长期稳定使用或反复遇到人机验证时。', howToVerify: '保持出口固定后复测。',
      },
    ],
    evaluatedIp: '203.0.113.16',
    mode: 'self',
    isPartial: false,
    ...overrides,
  };
}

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
  it('事实格和结论按三态写', () => {
    const verified = buildAiPageView(input({ report: makeReport({ ipType: 'residential', ipTypeLabel: '住宅家宽', subleaseInfo: native }), assessment: makeAssessment({ factors: [], hardCapApplied: null, score: 100, tier: 'minimal' }) }));
    expect(verified.facts.find((f) => f.key === 'network')).toMatchObject({ value: '家宽 · 双 ISP 已核实', tone: 'ok' });
    expect(verified.verdict).toContain('双 ISP 已核实');
    const pseudo = buildAiPageView(input({ report: makeReport({ subleaseInfo: { ...native, status: 'subleased_hosting' } }) }));
    expect(pseudo.facts.find((f) => f.key === 'network')).toMatchObject({ value: '外租托管 · 伪双 ISP', tone: 'warn' });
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
  it('六条事实顺序固定，结论不出现"能用"', () => {
    const v = buildAiPageView(input());
    expect(v.facts.map((f) => f.label)).toEqual(['地区支持', '接口连通', '网络类型', 'IP 纯净度', '线路一致', '本机泄露']);
    expect(v.facts.find((f) => f.key === 'reach')?.value).toBe('4 / 4 个域名可达');
    expect(v.facts.find((f) => f.key === 'network')?.value).toBe('机房 · 公共 VPS 段');
    expect(v.facts.find((f) => f.key === 'purity')).toMatchObject({ value: '72 分 · 中性', href: '/' });
    expect(v.verdict).toBe('美国机房出口（公共 VPS 段），地区支持，4 个域名都已连通；主要扣分来自「公共 VPS 机房段（IT7 Networks (BandwagonHost)）」。');
    expect(v.mrz).toBe('IPQC<<CLAUDE<<203.0.113.16<<US<<AS25820<<DC<VPS<<EP4/4<<078<<<<<<20261211');
    expect(allText(v)).not.toMatch(/能用/);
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
    expect(v.facts.find((f) => f.key === 'reach')).toMatchObject({ value: 'claude.ai 返回地区不可用', tone: 'bad' });
    expect(v.verdict).toBe('出口在中国香港，不在 Claude 支持地区名单内；claude.ai 实测返回地区不可用。');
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
