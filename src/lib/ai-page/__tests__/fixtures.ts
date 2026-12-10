/**
 * AI 专页测试共用样本：美国搬瓦工公共 VPS 段出口（示例地址），Claude 4 个核心域名实测
 */
import {
  PLATFORM_DISCLAIMER,
  type AiEnvironmentAssessment,
  type EgressReport,
  type PlatformEndpointProbe,
  type PlatformVerdict,
} from '@/types/ipqc';

/** 四个核心域名都连通的实测结果 */
export function endpoints(overrides: Partial<PlatformEndpointProbe>[] = []): PlatformEndpointProbe[] {
  const base: PlatformEndpointProbe[] = [
    { id: 'claude-web', role: '网页端', host: 'claude.ai', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 147, status: 'ok', detail: '' },
    { id: 'claude-api', role: 'API 接口', host: 'api.anthropic.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 401, latencyMs: 442, status: 'ok', detail: '' },
    { id: 'claude-platform', role: '开发者控制台', host: 'platform.claude.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 169, status: 'ok', detail: '' },
    { id: 'claude-console', role: 'Console 控制台', host: 'console.anthropic.com', reachable: true, ip: '203.0.113.16', country: 'US', colo: 'LAX', httpStatus: 200, latencyMs: 161, status: 'ok', detail: '' },
  ];
  return base.map((b, i) => ({ ...b, ...(overrides[i] ?? {}) }));
}

/** Claude 平台实测结论 */
export function makeVerdict(overrides: Partial<PlatformVerdict> = {}): PlatformVerdict {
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

export const EGRESS: EgressReport = {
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
export function makeAssessment(overrides: Partial<AiEnvironmentAssessment> = {}): AiEnvironmentAssessment {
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
