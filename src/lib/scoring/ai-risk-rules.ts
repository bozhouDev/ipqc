/**
 * AI 平台（Claude / ChatGPT / Gemini）综合环境与风控评估规则单一真源（Single Source of Truth）
 *
 * `src/lib/scoring/ai-risk.ts` 直接读取本文件常量执行扣分与硬上限，
 * `/methodology` 页面直接导入 `AI_RISK_TIERS` 与 `AI_RISK_RULE_GROUPS` 渲染展示，
 * 确保公开规则说明与运行时计算结果完全一致。
 *
 * 严格遵循产品合规与文案红线：
 * - 绝不出现禁用措辞，绝不承诺不封号，始终附带标准边界声明；
 * - 绝不出现任何第三方客户端名称或绕过配置教程，仅提供网络与浏览器层面的客观诊断。
 */

import type { AiPlatformKey, AiRiskTier } from '@/types/ipqc';

export const AI_RISK_MODEL_VERSION = 'ai-v1.2';

export const AI_RISK_DISCLAIMER =
  '仅评估当前网络与浏览器环境层面的风控风险；账号历史、注册方式、支付资料与使用行为另算，不构成不封号保证。';

export type AiRiskColorToken = 'ok' | 'info' | 'warn' | 'danger' | 'critical';

export interface AiRiskTierMeta {
  tier: AiRiskTier;
  label: string;
  banLikelihoodLabel: string;
  min: number;
  max: number;
  range: string;
  riskRange: string;
  colorToken: AiRiskColorToken;
  description: string;
}

/**
 * 综合环境风控 5 档分档定义（0–100 环境分，风控指数 riskIndex = 100 - score）
 */
export const AI_RISK_TIERS: readonly AiRiskTierMeta[] = [
  {
    tier: 'minimal',
    label: '环境自然',
    banLikelihoodLabel: '极低风控风险',
    min: 86,
    max: 100,
    range: '86–100',
    riskRange: '0–14',
    colorToken: 'ok',
    description: '出口地区合规、信誉良好，未观察到明显网络泄露、路由分流或浏览器环境矛盾。',
  },
  {
    tier: 'low',
    label: '基本稳妥',
    banLikelihoodLabel: '较低风控风险',
    min: 70,
    max: 85,
    range: '70–85',
    riskRange: '15–30',
    colorToken: 'info',
    description: '整体网络环境较稳妥，仅存在轻微机房属性或非核心环境差异，日常使用留意出口稳定即可。',
  },
  {
    tier: 'elevated',
    label: '存在风控诱因',
    banLikelihoodLabel: '中等风控风险',
    min: 50,
    max: 69,
    range: '50–69',
    riskRange: '31–50',
    colorToken: 'warn',
    description: '存在明显的机房属性、双栈差异、多域名分流或单点风险信号，较易触发人机验证或额外校验。',
  },
  {
    tier: 'high',
    label: '高危风控特征',
    banLikelihoodLabel: '高风控风险',
    min: 25,
    max: 49,
    range: '25–49',
    riskRange: '51–75',
    colorToken: 'danger',
    description: '命中公开黑名单、商业 VPN、严重网络泄露、重度网段污染或设备环境矛盾，触发严格拦截的概率显著升高。',
  },
  {
    tier: 'critical',
    label: '极高受限风险',
    banLikelihoodLabel: '极高受限/封控风险',
    min: 0,
    max: 24,
    range: '0–24',
    riskRange: '76–100',
    colorToken: 'critical',
    description: '出口位于平台受限地区、Tor 匿名出口或最高危恶意网段，在网络层即面临直接拒绝或强拦截。',
  },
] as const;

export function resolveAiRiskTier(score: number): AiRiskTierMeta {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  for (const meta of AI_RISK_TIERS) {
    if (clamped >= meta.min) return meta;
  }
  return AI_RISK_TIERS[AI_RISK_TIERS.length - 1];
}

export interface PenaltyRule {
  delta: number;
  cap?: number;
}

export interface PlatformRiskWeights {
  platform: AiPlatformKey;
  displayName: 'Claude' | 'ChatGPT' | 'Gemini';
  focusSummary: string;
  regionUnsupported: PenaltyRule;
  /** Gemini 专用：App 或 API 仅单轨受限时的降权规则 */
  regionSingleTrackUnsupported?: PenaltyRule;
  apiBlockedUnknown: PenaltyRule;
  torExit: PenaltyRule;
  spamhausDrop: PenaltyRule;
  blacklistActive: PenaltyRule;
  blacklistLow: PenaltyRule;
  vpnOrBotProxy: PenaltyRule;
  dirtyVps: PenaltyRule;
  datacenterClean: PenaltyRule;
  backboneTransit: PenaltyRule;
  applePrivateRelay: PenaltyRule;
  mobileCgnat: PenaltyRule;
  neighborHigh: PenaltyRule;
  neighborMedium: PenaltyRule;
  asnPollutionHigh: PenaltyRule;
  asnPollutionElevated: PenaltyRule;
  broadcastIp: PenaltyRule;
  geoCountryDiscrepancy: PenaltyRule;
  splitRoutingCrossCountry: PenaltyRule;
  splitRoutingSameCountry: PenaltyRule;
  cliMismatch: PenaltyRule;
  dnsLeakUnsupported: PenaltyRule;
  dnsLeakMixed: PenaltyRule;
  dnsLeakCrossRegion: PenaltyRule;
  webrtcGlobalLeak: PenaltyRule;
  ipv6CrossCountry: PenaltyRule;
  ipv6ActiveDualStack: PenaltyRule;
  clockContradiction: PenaltyRule;
  webdriverOrHeadless: PenaltyRule;
  platformConsistencyMismatch: PenaltyRule;
  geolocationGranted: PenaltyRule;
  timezoneMismatch: PenaltyRule;
  languageMismatch: PenaltyRule;
  /** 时区与语言合并扣分上限，确保正常中文系统配合干净家宽绝不标红 */
  maxLocaleAlignmentPenalty: number;
  hoppingHigh: PenaltyRule;
  hoppingModerate: PenaltyRule;
}

export const AI_RISK_PLATFORM_WEIGHTS: Record<AiPlatformKey, PlatformRiskWeights> = {
  claude: {
    platform: 'claude',
    displayName: 'Claude',
    focusSummary:
      '对地区合规、匿名网络、DNS/WebRTC 泄露、多域名分流与网页/终端出口一致性要求最严格；同时对正常中文系统与国内 STUN 保持宽容。',
    regionUnsupported: { delta: -88, cap: 12 },
    apiBlockedUnknown: { delta: -24, cap: 48 },
    torExit: { delta: -60, cap: 20 },
    spamhausDrop: { delta: -55, cap: 20 },
    blacklistActive: { delta: -32, cap: 34 },
    blacklistLow: { delta: -18, cap: 52 },
    vpnOrBotProxy: { delta: -32, cap: 44 },
    dirtyVps: { delta: -14, cap: 78 },
    datacenterClean: { delta: -10, cap: 82 },
    backboneTransit: { delta: -6 },
    applePrivateRelay: { delta: -6 },
    mobileCgnat: { delta: -4 },
    neighborHigh: { delta: -20, cap: 48 },
    neighborMedium: { delta: -10 },
    asnPollutionHigh: { delta: -12 },
    asnPollutionElevated: { delta: -6 },
    broadcastIp: { delta: -2 },
    geoCountryDiscrepancy: { delta: -6 },
    splitRoutingCrossCountry: { delta: -16, cap: 48 },
    splitRoutingSameCountry: { delta: -10 },
    cliMismatch: { delta: -14, cap: 54 },
    dnsLeakUnsupported: { delta: -24, cap: 42 },
    dnsLeakMixed: { delta: -8 },
    dnsLeakCrossRegion: { delta: -14, cap: 58 },
    webrtcGlobalLeak: { delta: -22, cap: 44 },
    ipv6CrossCountry: { delta: -14, cap: 52 },
    ipv6ActiveDualStack: { delta: -6 },
    clockContradiction: { delta: -18, cap: 48 },
    webdriverOrHeadless: { delta: -20, cap: 46 },
    platformConsistencyMismatch: { delta: -12 },
    geolocationGranted: { delta: -8 },
    timezoneMismatch: { delta: -3 },
    languageMismatch: { delta: -2 },
    maxLocaleAlignmentPenalty: 5,
    hoppingHigh: { delta: -14, cap: 52 },
    hoppingModerate: { delta: -6 },
  },
  chatgpt: {
    platform: 'chatgpt',
    displayName: 'ChatGPT',
    focusSummary:
      '对机房段、商业 VPN、同 /24 邻居与 ASN 污染及自动化特征权重更高（对应 Cloudflare Turnstile 与 403 敏感度），并重点核对网页与 API/Codex 分流。',
    regionUnsupported: { delta: -85, cap: 15 },
    apiBlockedUnknown: { delta: -24, cap: 48 },
    torExit: { delta: -60, cap: 20 },
    spamhausDrop: { delta: -55, cap: 20 },
    blacklistActive: { delta: -34, cap: 34 },
    blacklistLow: { delta: -20, cap: 50 },
    vpnOrBotProxy: { delta: -34, cap: 40 },
    dirtyVps: { delta: -16, cap: 75 },
    datacenterClean: { delta: -12, cap: 78 },
    backboneTransit: { delta: -6 },
    applePrivateRelay: { delta: -5 },
    mobileCgnat: { delta: -4 },
    neighborHigh: { delta: -22, cap: 44 },
    neighborMedium: { delta: -12 },
    asnPollutionHigh: { delta: -16, cap: 56 },
    asnPollutionElevated: { delta: -8 },
    broadcastIp: { delta: -2 },
    geoCountryDiscrepancy: { delta: -5 },
    splitRoutingCrossCountry: { delta: -12, cap: 54 },
    splitRoutingSameCountry: { delta: -8 },
    cliMismatch: { delta: -12, cap: 58 },
    dnsLeakUnsupported: { delta: -20, cap: 46 },
    dnsLeakMixed: { delta: -6 },
    dnsLeakCrossRegion: { delta: -12, cap: 62 },
    webrtcGlobalLeak: { delta: -20, cap: 46 },
    ipv6CrossCountry: { delta: -10, cap: 58 },
    ipv6ActiveDualStack: { delta: -4 },
    clockContradiction: { delta: -16, cap: 50 },
    webdriverOrHeadless: { delta: -22, cap: 42 },
    platformConsistencyMismatch: { delta: -12 },
    geolocationGranted: { delta: -6 },
    timezoneMismatch: { delta: -2 },
    languageMismatch: { delta: -2 },
    maxLocaleAlignmentPenalty: 4,
    hoppingHigh: { delta: -12, cap: 54 },
    hoppingModerate: { delta: -5 },
  },
  gemini: {
    platform: 'gemini',
    displayName: 'Gemini',
    focusSummary:
      '区分网页 App 与 API 双轨地区名单；对 IPv6 双栈分流、跨区广播 IP 与多地理库国家分歧权重最高（因 Google GeoIP 收敛偏慢且优先走 IPv6）。',
    regionUnsupported: { delta: -88, cap: 12 },
    regionSingleTrackUnsupported: { delta: -24, cap: 55 },
    apiBlockedUnknown: { delta: -22, cap: 50 },
    torExit: { delta: -60, cap: 20 },
    spamhausDrop: { delta: -55, cap: 20 },
    blacklistActive: { delta: -30, cap: 36 },
    blacklistLow: { delta: -16, cap: 52 },
    vpnOrBotProxy: { delta: -28, cap: 46 },
    dirtyVps: { delta: -12, cap: 80 },
    datacenterClean: { delta: -8, cap: 84 },
    backboneTransit: { delta: -6 },
    applePrivateRelay: { delta: -5 },
    mobileCgnat: { delta: -4 },
    neighborHigh: { delta: -16, cap: 50 },
    neighborMedium: { delta: -8 },
    asnPollutionHigh: { delta: -10 },
    asnPollutionElevated: { delta: -5 },
    broadcastIp: { delta: -12, cap: 66 },
    geoCountryDiscrepancy: { delta: -12, cap: 64 },
    splitRoutingCrossCountry: { delta: -14, cap: 52 },
    splitRoutingSameCountry: { delta: -8 },
    cliMismatch: { delta: -10, cap: 60 },
    dnsLeakUnsupported: { delta: -20, cap: 46 },
    dnsLeakMixed: { delta: -6 },
    dnsLeakCrossRegion: { delta: -12, cap: 62 },
    webrtcGlobalLeak: { delta: -18, cap: 48 },
    ipv6CrossCountry: { delta: -18, cap: 48 },
    ipv6ActiveDualStack: { delta: -10, cap: 68 },
    clockContradiction: { delta: -16, cap: 50 },
    webdriverOrHeadless: { delta: -18, cap: 48 },
    platformConsistencyMismatch: { delta: -10 },
    geolocationGranted: { delta: -8 },
    timezoneMismatch: { delta: -2 },
    languageMismatch: { delta: -2 },
    maxLocaleAlignmentPenalty: 4,
    hoppingHigh: { delta: -12, cap: 56 },
    hoppingModerate: { delta: -5 },
  },
};

export interface AiRiskRuleMeta {
  id: string;
  category: 'region' | 'ip' | 'routing' | 'leak' | 'environment' | 'stability';
  signal: string;
  delta: string;
  cap: string;
  numericDelta: number;
  numericCap: number | null;
  reason: string;
}

export interface AiRiskRuleGroup {
  platform: AiPlatformKey;
  displayName: 'Claude' | 'ChatGPT' | 'Gemini';
  focusSummary: string;
  rules: readonly AiRiskRuleMeta[];
}

function fmtCap(rule: PenaltyRule): string {
  return typeof rule.cap === 'number' ? `≤ ${rule.cap}` : '无硬上限';
}

/**
 * 运营商子段外租托管（伪双 ISP）的扣分规则：
 * 在该平台"干净机房段"规则基础上收紧——至少扣 14 分、上限不高于 75。
 * 评分引擎（ai-risk.ts）和方法论页规则表都从这里取值，保证两边同源。
 */
export function subleasedHostingRule(w: PlatformRiskWeights): PenaltyRule {
  return {
    delta: Math.min(w.datacenterClean.delta, -14),
    cap: Math.min(w.datacenterClean.cap ?? 75, 75),
  };
}

function buildRulesForPlatform(w: PlatformRiskWeights): AiRiskRuleMeta[] {
  const rules: AiRiskRuleMeta[] = [
    {
      id: 'region_unsupported',
      category: 'region',
      signal:
        w.platform === 'gemini'
          ? '网页 App 与 API 双轨均处于受限地区'
          : '出口处于平台不支持/受限地区',
      delta: `${w.regionUnsupported.delta}`,
      cap: fmtCap(w.regionUnsupported),
      numericDelta: w.regionUnsupported.delta,
      numericCap: w.regionUnsupported.cap ?? null,
      reason: '出口所在地区命中平台地区限制，网络层即面临直接拒绝。',
    },
  ];

  if (w.regionSingleTrackUnsupported) {
    rules.push({
      id: 'region_single_track_unsupported',
      category: 'region',
      signal: 'App 或 API 仅单轨地区受限',
      delta: `${w.regionSingleTrackUnsupported.delta}`,
      cap: fmtCap(w.regionSingleTrackUnsupported),
      numericDelta: w.regionSingleTrackUnsupported.delta,
      numericCap: w.regionSingleTrackUnsupported.cap ?? null,
      reason: 'Gemini 网页端与 API 地区策略分开维护，单轨受限会导致部分入口不可访问。',
    });
  }

  rules.push(
    {
      id: 'tor_spamhaus',
      category: 'ip',
      signal: 'Tor 出口或 Spamhaus DROP / ASN-DROP',
      delta: `${w.torExit.delta} / ${w.spamhausDrop.delta}`,
      cap: fmtCap(w.torExit),
      numericDelta: w.torExit.delta,
      numericCap: w.torExit.cap ?? null,
      reason: '最高危匿名出口或恶意网段，主流 AI 平台基本直接拦截。',
    },
    {
      id: 'blacklist_active',
      category: 'ip',
      signal: '活跃黑名单命中（IPsum ≥3 / Bitwire / 实时 DNSBL）',
      delta: `${w.blacklistActive.delta}`,
      cap: fmtCap(w.blacklistActive),
      numericDelta: w.blacklistActive.delta,
      numericCap: w.blacklistActive.cap ?? null,
      reason: '出口 IP 近期存在多源恶意扫描或滥用记录，信誉显著受损。',
    },
    {
      id: 'vpn_bot_dirty_vps',
      category: 'ip',
      signal: '商业 VPN / 代理 Bot / 高频公共 VPS 机房',
      delta: `${w.vpnOrBotProxy.delta} / ${w.dirtyVps.delta}`,
      cap: `${fmtCap(w.vpnOrBotProxy)} / ${fmtCap(w.dirtyVps)}`,
      numericDelta: w.vpnOrBotProxy.delta,
      numericCap: w.vpnOrBotProxy.cap ?? null,
      reason: '高复用匿名出口与公共 VPS 段更容易触发人机验证与风控审核。',
    },
    {
      id: 'backbone_transit',
      category: 'ip',
      signal: '骨干转接网络',
      delta: `${w.backboneTransit.delta}`,
      cap: fmtCap(w.backboneTransit),
      numericDelta: w.backboneTransit.delta,
      numericCap: w.backboneTransit.cap ?? null,
      reason: '骨干转接是网络角色，无法单凭这一点判断家庭接入、云托管或滥用。黑名单、分流和泄露按各自规则评估。',
    },
    {
      id: 'datacenter_clean',
      category: 'ip',
      signal: '干净云厂商 / 数据中心机房段',
      delta: `${w.datacenterClean.delta}`,
      cap: fmtCap(w.datacenterClean),
      numericDelta: w.datacenterClean.delta,
      numericCap: w.datacenterClean.cap ?? null,
      reason: '无黑名单的机房 IP 不属于住宅宽带接入段，较住宅宽带更易触发额外校验。',
    },
    {
      id: 'subleased_hosting',
      category: 'ip',
      signal: '运营商子段外租托管（伪双 ISP，替代上一条）',
      delta: `${subleasedHostingRule(w).delta}`,
      cap: fmtCap(subleasedHostingRule(w)),
      numericDelta: subleasedHostingRule(w).delta,
      numericCap: subleasedHostingRule(w).cap ?? null,
      reason:
        'ASN 属于宽带运营商，但这段地址经 RDAP 直接登记、FCrDNS 回验的 PTR 或外部多源情报证实外租给了托管机房；查询库里像运营商，实际是机房出口，按机房计且比普通机房段收得更紧。',
    },
    {
      id: 'neighbor_asn_pollution',
      category: 'ip',
      signal: '同 /24 邻居污染（高/中）与 ASN 污染密度（≥5%）',
      delta: `${w.neighborHigh.delta} / ${w.neighborMedium.delta} · ASN ${w.asnPollutionHigh.delta}`,
      cap: fmtCap(w.neighborHigh),
      numericDelta: w.neighborHigh.delta,
      numericCap: w.neighborHigh.cap ?? null,
      reason: '同网段或所属自治系统存在高密度恶意邻居时，容易受到连坐降权。',
    },
    {
      id: 'broadcast_and_geo_split',
      category: 'ip',
      signal: '跨区广播 IP / 多地理库国家定位分歧',
      delta: `${w.broadcastIp.delta} / ${w.geoCountryDiscrepancy.delta}`,
      cap:
        typeof w.broadcastIp.cap === 'number'
          ? `广播 ${fmtCap(w.broadcastIp)} · 分歧 ${fmtCap(w.geoCountryDiscrepancy)}`
          : '无硬上限',
      numericDelta: w.broadcastIp.delta,
      numericCap: w.broadcastIp.cap ?? null,
      reason:
        w.platform === 'gemini'
          ? 'Google GeoIP 对跨区广播段与多库分歧段收敛较慢，容易误判为非预期地区。'
          : '登记国与定位国不一致或多库国家冲突可能引起地区策略抖动。',
    },
    {
      id: 'split_routing_and_cli',
      category: 'routing',
      signal: '多域名跨区/同区不同出口分流 · 网页与终端出口不一致',
      delta: `跨区 ${w.splitRoutingCrossCountry.delta} / 同区 ${w.splitRoutingSameCountry.delta} · 终端 ${w.cliMismatch.delta}`,
      cap: fmtCap(w.splitRoutingCrossCountry),
      numericDelta: w.splitRoutingCrossCountry.delta,
      numericCap: w.splitRoutingCrossCountry.cap ?? null,
      reason: '同一账号在网页端、API 与 CLI 使用不同出口 IP/地区时，容易触发会话异常核查。',
    },
    {
      id: 'dns_leak',
      category: 'leak',
      signal: 'DNS 解析落入受限地区（全部 / 混合分流）或跨区非公共 DNS',
      delta: `全受限 ${w.dnsLeakUnsupported.delta} / 混合 ${w.dnsLeakMixed.delta} / 跨区 ${w.dnsLeakCrossRegion.delta}`,
      cap: `全受限 ${fmtCap(w.dnsLeakUnsupported)} · 混合无硬上限`,
      numericDelta: w.dnsLeakUnsupported.delta,
      numericCap: w.dnsLeakUnsupported.cap ?? null,
      reason:
        '全部测试域名走受限地区运营商 DNS 时按高风险计分；若同时观测到海外与受限地区解析器（常见于按域名分流或本地预解析），仅作温和扣分且不设硬上限。',
    },
    {
      id: 'webrtc_leak',
      category: 'leak',
      signal: '国外 STUN WebRTC 公网地址泄露（仅国内 STUN 不扣分）',
      delta: `${w.webrtcGlobalLeak.delta}`,
      cap: fmtCap(w.webrtcGlobalLeak),
      numericDelta: w.webrtcGlobalLeak.delta,
      numericCap: w.webrtcGlobalLeak.cap ?? null,
      reason: '仅对国外 STUN 观察到的非主出口公网地址扣分；国内 STUN 分流仅作温和提示（0 扣分）。',
    },
    {
      id: 'ipv6_dual_stack',
      category: 'leak',
      signal: 'IPv6 跨区出口 / IPv6 双栈活跃暴露',
      delta: `跨区 ${w.ipv6CrossCountry.delta} / 双栈 ${w.ipv6ActiveDualStack.delta}`,
      cap: fmtCap(w.ipv6CrossCountry),
      numericDelta: w.ipv6CrossCountry.delta,
      numericCap: w.ipv6CrossCountry.cap ?? null,
      reason:
        w.platform === 'gemini'
          ? 'Google 服务优先走 IPv6，若 IPv6 与 IPv4 出口不一致或暴露非支持地区，极易直接受限。'
          : '双栈环境下部分请求可能优先经由 IPv6 出口，造成前后地址不一致。',
    },
    {
      id: 'browser_integrity',
      category: 'environment',
      signal: '设备内部时钟矛盾 / 自动化特征（webdriver/headless）/ UA 与平台冲突 / 地理定位已授权',
      delta: `时钟 ${w.clockContradiction.delta} · 自动化 ${w.webdriverOrHeadless.delta} · 平台 ${w.platformConsistencyMismatch.delta} · 定位 ${w.geolocationGranted.delta}`,
      cap: fmtCap(w.webdriverOrHeadless),
      numericDelta: w.webdriverOrHeadless.delta,
      numericCap: w.webdriverOrHeadless.cap ?? null,
      reason: '设备内部自相矛盾或自动化指纹特征是浏览器反欺诈系统最敏感的异常信号。',
    },
    {
      id: 'locale_timezone_alignment',
      category: 'environment',
      signal: '支持地区非中国大陆出口下的时区 / 语言轻度对齐提示',
      delta: `时区 ${w.timezoneMismatch.delta} / 语言 ${w.languageMismatch.delta}（合并上限 -${w.maxLocaleAlignmentPenalty}）`,
      cap: '无硬上限',
      numericDelta: w.timezoneMismatch.delta,
      numericCap: null,
      reason: '仅作轻度参考项并严格封顶，正常中文浏览器配合干净住宅宽带仍处于低风险/自然区间，绝不误判标红。',
    },
    {
      id: 'ip_stability',
      category: 'stability',
      signal: '7 日出口 IP 频繁切换（机房频繁跳 IP / 跨多国切换）',
      delta: `高危 ${w.hoppingHigh.delta} / 中度 ${w.hoppingModerate.delta}`,
      cap: fmtCap(w.hoppingHigh),
      numericDelta: w.hoppingHigh.delta,
      numericCap: w.hoppingHigh.cap ?? null,
      reason: '短时间内跨国或频繁切换机房出口地址容易触发账号异地异常核验；住宅宽带同地区动态轮换不扣分。',
    },
  );

  return rules;
}

export const AI_RISK_RULE_GROUPS: readonly AiRiskRuleGroup[] = [
  {
    platform: 'claude',
    displayName: AI_RISK_PLATFORM_WEIGHTS.claude.displayName,
    focusSummary: AI_RISK_PLATFORM_WEIGHTS.claude.focusSummary,
    rules: buildRulesForPlatform(AI_RISK_PLATFORM_WEIGHTS.claude),
  },
  {
    platform: 'chatgpt',
    displayName: AI_RISK_PLATFORM_WEIGHTS.chatgpt.displayName,
    focusSummary: AI_RISK_PLATFORM_WEIGHTS.chatgpt.focusSummary,
    rules: buildRulesForPlatform(AI_RISK_PLATFORM_WEIGHTS.chatgpt),
  },
  {
    platform: 'gemini',
    displayName: AI_RISK_PLATFORM_WEIGHTS.gemini.displayName,
    focusSummary: AI_RISK_PLATFORM_WEIGHTS.gemini.focusSummary,
    rules: buildRulesForPlatform(AI_RISK_PLATFORM_WEIGHTS.gemini),
  },
] as const;
