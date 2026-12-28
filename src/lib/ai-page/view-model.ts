/**
 * AI 专页（先用于 /claude）「环境身份页」视图模型
 *
 * 把一次检测里 AI 环境评估、平台实测、出口与 IP 报告整理成首屏要展示的几块：
 * 1. 身份页：Claude 环境分（五档）+ 一句话结论 + 六条固定事实 + 机读行
 * 2. 出口线路：国内 / 本站 / 平台出口，外加只在评估里确有跨界扣分时才出现的泄露行
 * 3. 扣分在哪：把评估里的扣分项和处理建议合成一张表，底部给出算式
 * 4. 域名实测：每个核心域名一行，延迟或拦截状态
 *
 * 文案规则沿用站内红线：只说测到了什么，不出现"能用"，不写规避建议；
 * 所有可能含地址的文字都过一遍打码。
 */
import {
  countryCodeToFlag,
  countryCodeToZhName,
  formatDisplayIp,
  maskIpsInText,
} from '@/components/ui/theme-tokens';
import { createGaugeScale, type GaugeScale } from '@/lib/purity/gauge';
import { compactIpv6, shortOrg } from '@/lib/purity/view-model';
import { AI_RISK_TIERS } from '@/lib/scoring/ai-risk-rules';
import type {
  ActionGuide,
  AiEnvCheckItem,
  AiEnvironmentAssessment,
  AiRiskFactor,
  AiRiskTier,
  CliLinkageFeedback,
  EgressReport,
  IpReport,
  PlatformEndpointProbe,
  PlatformPrevExit,
  PlatformVerdict,
  PrioritySuggestion,
  WebRtcReport,
} from '@/types/ipqc';
import {
  buildApiBlockedActionGuide,
  buildCliMismatchActionGuide,
  buildClockContradictionActionGuide,
  buildDnsActionGuide,
  buildExitReputationActionGuide,
  buildGeolocationActionGuide,
  buildIpv6ActionGuide,
  buildPlatformMismatchActionGuide,
  buildRegionUnsupportedActionGuide,
  buildSplitRoutingActionGuide,
  buildWebdriverActionGuide,
  buildWebRtcActionGuide,
} from '@/lib/probes/action-guides';

export type AiTone = 'ok' | 'warn' | 'bad' | 'neutral';

/* ============================================================================
 * 五档刻度（与 AI_RISK_TIERS 一致，按分数从低到高）
 * ========================================================================== */

export interface AiGaugeTier {
  tier: AiRiskTier;
  /** 档名：环境自然 / 基本稳妥 / 存在风控诱因 / 高危风控特征 / 极高受限风险 */
  label: string;
  /** 风控程度：极低风控风险 … 极高受限/封控风险 */
  riskLabel: string;
  min: number;
  hi: number;
  range: string;
}

/** 五档，下标 0 = 最差（极高受限风险）… 4 = 最好（环境自然） */
export const AI_GAUGE_TIERS: readonly AiGaugeTier[] = [...AI_RISK_TIERS]
  .sort((a, b) => a.min - b.min)
  .map((t) => ({
    tier: t.tier,
    label: t.label,
    riskLabel: t.banLikelihoodLabel,
    min: t.min,
    hi: t.max >= 100 ? 100 : t.max + 1,
    range: t.range,
  }));

/** 仪表刻度：240° 弧五等分 */
export const AI_GAUGE_SCALE: GaugeScale = createGaugeScale(AI_GAUGE_TIERS);

/**
 * 五档对应的站内档位色：红、橙、琥珀、天蓝、翠绿
 * （跳过第 5 档青色，让"基本稳妥"和"环境自然"一眼分得开）
 */
const AI_TIER_COLOR_SLOTS = [1, 2, 3, 4, 6] as const;
export const AI_SEGMENT_COLORS: readonly string[] = AI_TIER_COLOR_SLOTS.map((n) => `var(--vivid-tier${n})`);
export const AI_INK_COLORS: readonly string[] = AI_TIER_COLOR_SLOTS.map((n) => `var(--tone-tier${n})`);

/** 引擎档位 → 下标 */
export function aiTierIndex(tier: AiRiskTier | null | undefined): number | null {
  if (!tier) return null;
  const i = AI_GAUGE_TIERS.findIndex((t) => t.tier === tier);
  return i >= 0 ? i : null;
}

/* ============================================================================
 * 双 ISP 判定（三态：已核实 / 伪双 ISP / 不下结论）
 * ========================================================================== */

export type DualIspStatus = 'verified' | 'pseudo' | 'none';

/** /claude 常见问题里"什么是双 ISP"那一条的锚点 id；页面和卡片共用，避免两边写岔 */
export const DUAL_ISP_FAQ_ID = 'faq-dual-isp';

/**
 * 按本站口径判断"双 ISP"：
 * - 已核实：IP 所属 ASN 是宽带运营商，且这段地址的直接登记机构（RDAP）就是该运营商自己，
 *   同时没有机房反证（引擎给出 native_isp），并且类型是家宽 / 移动 / 运营商网段；
 * - 伪双 ISP：ASN 是运营商，但地址段经 RDAP / PTR / 多源实证外租给了托管机房（subleased_hosting）；
 * - 其余（登记信息缺失、单一机构、未知）一律不下结论。
 */
export function classifyDualIsp(report: IpReport | null | undefined): DualIspStatus {
  if (!report) return 'none';
  const status = report.subleaseInfo?.status ?? null;
  if (status === 'subleased_hosting' || (report.flags.isSubleased && status !== 'subleased_org')) {
    return 'pseudo';
  }
  if (
    status === 'native_isp' &&
    (report.ipType === 'residential' || report.ipType === 'mobile' || report.ipType === 'isp_unverified')
  ) {
    return 'verified';
  }
  return 'none';
}

/* ============================================================================
 * 输出结构
 * ========================================================================== */

export type AiFactKey = 'region' | 'network' | 'purity' | 'leak';

export interface AiFact {
  key: AiFactKey;
  label: string;
  value: string;
  tone: AiTone;
  /** 可点：IP 纯净度跳首页；双 ISP 结论跳本页常见问题锚点（以 # 开头） */
  href?: string;
}

/** 四条固定事实（去重：接口连通与线路一致由下方服务可用性 & 出口线路面板直接呈现，主卡不再上下复读） */
export const AI_FACT_LABELS: ReadonlyArray<{ key: AiFactKey; label: string }> = [
  { key: 'region', label: '地区支持' },
  { key: 'network', label: '网络类型' },
  { key: 'purity', label: 'IP 纯净度' },
  { key: 'leak', label: '本机环境' },
];

export type TerminalState = 'unchecked' | 'exact' | 'dual_stack' | 'different' | 'unknown';

export interface AiExitRow {
  key: 'domestic' | 'site' | 'platform' | 'webrtc' | 'ipv6' | 'terminal';
  label: string;
  ip: string | null;
  display: string | null;
  note: string;
  tone: 'normal' | 'bad' | 'pending' | 'ok' | 'warn' | 'muted';
  /** 国旗（如 🇨🇳 / 🇺🇸） */
  flag?: string | null;
  /** 城市、运营商或边缘节点简述（绝不含未脱敏 IP） */
  meta?: string | null;
  terminal?: { state: TerminalState };
}

export type AiExitDriftKind = 'same' | 'country' | 'type' | 'ip_only';
export type AiExitAgoBucket = '<1h' | '1-24h' | '1-7d' | '7d+';

export interface AiExitDrift {
  kind: AiExitDriftKind;
  /** ip_stability 判为 warn 或 fail 时启用柔和提示态 */
  soft: boolean;
  text: string;
  ariaLabel: string;
  title: string;
  agoBucket: AiExitAgoBucket;
  /** same 且非 soft 时不可点 */
  interactive: boolean;
}

export interface AiDeduction {
  id: string;
  /** 扣分值（负数）；只有建议、没有对应扣分时为 null */
  delta: number | null;
  title: string;
  tone: 'bad' | 'warn' | 'neutral';
  tag: '需处理' | '留意' | '参考';
  /** 怎么做（一句话，只讲诊断与核对方向） */
  action: string | null;
  observed: string | null;
  whenToCare: string | null;
  howToVerify: string | null;
  /** 保姆级分步骤操作指引 */
  guide?: ActionGuide | null;
}

export interface AiEndpointRow {
  id: string;
  host: string;
  role: string;
  text: string;
  tone: AiTone;
  /** 延迟条宽度（0–100） */
  width: number;
  /** 简短状态标签（可达 / 偏慢 / 地区不可用 / 拦截响应 / 未连通） */
  statusLabel?: string;
  /** 详细状态证据（如 "HTTP 401 · 认证层放行"） */
  detail?: string | null;
  countryCode?: string | null;
  colo?: string | null;
  latencyMs?: number | null;
}

export interface AiPageView {
  score: number | null;
  tierIndex: number | null;
  tierLabel: string | null;
  riskLabel: string | null;
  range: string | null;
  verdict: string | null;
  facts: AiFact[];
  mrz: string | null;
  exits: AiExitRow[];
  route: { text: string; tone: AiTone } | null;
  deductions: AiDeduction[];
  /** 算式：100 − 21 = 79，公共 VPS 机房段封顶 78 → 78 */
  sum: string | null;
  endpoints: AiEndpointRow[];
  dualIsp: DualIspStatus;
  isPartial: boolean;
}

export interface AiPageInput {
  platformName: 'Claude' | 'ChatGPT' | 'Gemini' | 'Codex';
  assessment: AiEnvironmentAssessment | null;
  verdict: PlatformVerdict | null;
  /** 平台出口对应的 IP 报告（分流时是平台出口那条） */
  report: IpReport | null;
  /** 本站主出口对应的 IP 报告（可选，分流时用于补齐本站出口城市与运营商） */
  siteReport?: IpReport | null;
  egress: EgressReport | null;
  webrtc: WebRtcReport | null;
  maskIp: boolean;
  /** 检测完成时间，用于机读行日期 */
  completedAt?: string | null;
  /** 是否在出口线路对比带末列展示「终端出口」（/claude 身份页开启） */
  includeTerminal?: boolean;
  /** 最近一次终端联动回传结果 */
  cliLinkage?: CliLinkageFeedback | null;
}

/* ============================================================================
 * 小工具
 * ========================================================================== */

/** 地址展示：打码或压缩 IPv6 */
function showIp(ip: string | null | undefined, maskIp: boolean): string | null {
  if (!ip) return null;
  if (maskIp) return formatDisplayIp(ip, true);
  return ip.includes(':') ? compactIpv6(ip) : ip;
}

/** 国家代码 → 中文名；未知时返回空串 */
function countryName(code: string | null | undefined, fallback?: string | null): string {
  if (fallback) return fallback;
  if (!code) return '';
  return countryCodeToZhName(code) || code;
}

/** 评估里扣分项 id → 处理建议 id（名字不完全对应的几项单列） */
const ACTION_ALIASES: Record<string, string> = {
  api_blocked_unknown: 'ai_api_blocked_unknown',
  cli_egress_mismatch: 'ai_cli_mismatch',
  dns_leak_cross_region: 'ai_dns_leak_cross_region',
  dns_leak_mixed: 'ai_dns_leak_mixed',
  dns_leak_unsupported: 'ai_dns_leak',
  broadcast_ip: 'ai_gemini_broadcast',
  region_single_track_unsupported: 'ai_gemini_single_track',
  blacklist_active: 'ai_ip_blacklist',
  spamhaus_drop: 'ai_spamhaus_drop',
  tor_exit: 'ai_tor_exit',
  ip_hopping_high: 'ai_ip_hopping',
  ip_hopping_moderate: 'ai_ip_hopping',
  ipv6_cross_country: 'ai_ipv6_mismatch',
  split_routing_cross_country: 'ai_split_routing',
  split_routing_same_country: 'ai_split_routing_same_country',
  vpn_or_bot_proxy: 'ai_vpn_or_bot',
  webdriver_or_headless: 'ai_webdriver_detected',
  platform_consistency_mismatch: 'ai_platform_mismatch',
  geolocation_granted: 'ai_geolocation_granted',
};

/** 网络类型本身带来的扣分项（结论前半句已点明类型，不再重复全名） */
const NETWORK_TYPE_FACTORS = new Set(['dirty_vps', 'datacenter_clean', 'backbone_transit', 'mobile_cgnat', 'apple_private_relay']);

/** 本机与浏览器侧扣分项（按设计规范 v2 第 6 节：本机技术细节不写进身份页大字结论，留在下方扣分与体检区） */
const LOCAL_ENV_FACTORS = new Set([
  'webdriver_or_headless',
  'platform_consistency_mismatch',
  'clock_contradiction',
  'geolocation_granted',
  'timezone_mismatch',
  'language_mismatch',
  'cli_egress_mismatch',
  'cli_egress_dual_stack',
]);

/** 跨界泄露类扣分项 → 短名 */
const LEAK_FACTOR_NAMES: Record<string, string> = {
  webrtc_global_leak: 'WebRTC',
  ipv6_cross_country: 'IPv6',
  dns_leak_unsupported: 'DNS',
  dns_leak_mixed: 'DNS',
  dns_leak_cross_region: 'DNS',
};

/** 将出口侧扣分项压缩为 L1 结论短语（绝不附带括号内的原始技术调试参数） */
function conciseExitFactorTail(factor: AiRiskFactor, maskIp: boolean): string {
  switch (factor.id) {
    case 'tor_exit':
      return '；命中 Tor 出口名单';
    case 'spamhaus_drop':
      return '；命中高危黑名单';
    case 'blacklist_active':
      return '；命中活跃黑名单';
    case 'blacklist_low':
      return '；存在轻度黑名单记录';
    case 'vpn_or_bot_proxy':
      return '；存在代理共享风险';
    case 'neighbor_high':
    case 'neighbor_moderate':
    case 'asn_pollution_high':
    case 'asn_pollution_moderate':
      return '；同网段污染偏高';
    case 'broadcast_ip':
    case 'geo_disagreement':
      return '；存在跨区定位分歧';
    case 'split_routing_cross_country':
    case 'split_routing_same_country':
      return '；多域名存在出口分流';
    case 'ip_hopping_high':
    case 'ip_hopping_moderate':
      return '；近期出口切换偏频繁';
    case 'api_blocked_unknown':
      return '；接口存在拦截响应';
    default: {
      const stripped = maskIpsInText(factor.label, maskIp)
        .replace(/[（(][^）)]*[）)]/g, '')
        .trim();
      return stripped ? `；主要扣分来自${stripped}` : '；存在网络风控扣分';
    }
  }
}

/** 当 priorityActions 超过 4 条被截断时，按扣分项 id 兜底返回对应的保姆级指引 */
function fallbackGuideForFactor(
  factorId: string,
  platformName: string,
): ActionGuide | null {
  switch (factorId) {
    case 'dns_leak_unsupported':
      return buildDnsActionGuide('all_cn');
    case 'dns_leak_mixed':
      return buildDnsActionGuide('mixed_split');
    case 'dns_leak_cross_region':
      return buildDnsActionGuide('cross_region');
    case 'webrtc_global_leak':
      return buildWebRtcActionGuide('global_leak');
    case 'ipv6_cross_country':
      return buildIpv6ActionGuide();
    case 'cli_egress_mismatch':
      return buildCliMismatchActionGuide();
    case 'split_routing_cross_country':
      return buildSplitRoutingActionGuide(platformName, 'cross_country');
    case 'split_routing_same_country':
      return buildSplitRoutingActionGuide(platformName, 'same_country');
    case 'clock_contradiction':
      return buildClockContradictionActionGuide();
    case 'geolocation_granted':
      return buildGeolocationActionGuide();
    case 'platform_consistency_mismatch':
      return buildPlatformMismatchActionGuide();
    case 'webdriver_or_headless':
      return buildWebdriverActionGuide();
    case 'region_unsupported':
      return buildRegionUnsupportedActionGuide(platformName, false);
    case 'region_single_track_unsupported':
      return buildRegionUnsupportedActionGuide(platformName, true);
    case 'api_blocked_unknown':
      return buildApiBlockedActionGuide(platformName);
    case 'tor_exit':
      return buildExitReputationActionGuide('tor');
    case 'spamhaus_drop':
    case 'blacklist_active':
    case 'blacklist_low':
      return buildExitReputationActionGuide('blacklist');
    case 'vpn_or_bot_proxy':
      return buildExitReputationActionGuide('vpn');
    case 'neighbor_high':
      return buildExitReputationActionGuide('neighbor');
    case 'dirty_vps':
    case 'datacenter_clean':
      return buildExitReputationActionGuide('datacenter');
    case 'ip_hopping_high':
      return buildExitReputationActionGuide('hopping');
    case 'broadcast_ip':
      return buildExitReputationActionGuide('broadcast');
    default:
      return null;
  }
}

/** 扣分项严重度 → 语义色与标签 */
function severityTone(severity: AiRiskFactor['severity'] | PrioritySuggestion['severity']): {
  tone: AiDeduction['tone'];
  tag: AiDeduction['tag'];
} {
  if (severity === 'critical' || severity === 'high') return { tone: 'bad', tag: '需处理' };
  if (severity === 'medium') return { tone: 'warn', tag: '留意' };
  return { tone: 'neutral', tag: '参考' };
}

/** 环境体检条目状态 → 语义色 */
function checkTone(status: string | undefined): AiTone {
  if (status === 'pass') return 'ok';
  if (status === 'warn') return 'warn';
  if (status === 'fail') return 'bad';
  return 'neutral';
}

/** 网络类型短名（用于与上次对比徽章与悬停提示，不出现 IP） */
function shortIpType(ipType: string | null | undefined): string {
  switch (ipType) {
    case 'residential':
      return '家宽';
    case 'mobile':
      return '移动';
    case 'isp_unverified':
      return '运营商';
    case 'datacenter':
      return '机房';
    case 'business':
      return '企业';
    case 'education':
      return '教育';
    default:
      return '其他';
  }
}

/** 相对时间文案 + 埋点分桶 */
function formatRelativeAgo(seenAt: number, now: number): { label: string; bucket: AiExitAgoBucket } {
  const diffMs = Math.max(0, now - seenAt);
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  let label: string;
  if (mins < 1) label = '刚刚';
  else if (mins < 60) label = `${mins} 分钟前`;
  else if (hours < 24) label = `${hours} 小时前`;
  else label = `${days} 天前`;

  const bucket: AiExitAgoBucket =
    hours < 1 ? '<1h' : hours < 24 ? '1-24h' : days <= 7 ? '1-7d' : '7d+';
  return { label, bucket };
}

/** 悬停用短时间：MM-DD HH:mm */
function formatShortTimestamp(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 纯函数：结合上次出口、本次出口与 7 日稳定性检查，生成归属地行尾「与上次对比」徽章模型。
 * 没有上次记录时返回 null（首次检测或已清空不渲染、不占位）。
 */
export function buildExitDrift(
  prev: PlatformPrevExit | null | undefined,
  current: {
    ip: string | null | undefined;
    countryCode: string | null | undefined;
    ipType: string | null | undefined;
  },
  stability: AiEnvCheckItem | undefined,
  uniqueIps7d: number,
  now: number = Date.now(),
): AiExitDrift | null {
  if (!prev || !prev.ip || !current.ip) return null;

  const { label: ago, bucket: agoBucket } = formatRelativeAgo(prev.seenAt, now);
  const agoPrefix = ago === '刚刚' ? '刚刚' : `${ago}`;
  const prevIpNorm = prev.ip.trim().toLowerCase();
  const currIpNorm = current.ip.trim().toLowerCase();
  const prevCc = prev.countryCode?.trim().toUpperCase() || null;
  const currCc = current.countryCode?.trim().toUpperCase() || null;
  const prevType = shortIpType(prev.ipType);
  const currType = shortIpType(current.ipType);

  let kind: AiExitDriftKind;
  if (prevIpNorm === currIpNorm) {
    kind = 'same';
  } else if (prevCc && currCc && prevCc !== currCc) {
    kind = 'country';
  } else if (prev.ipType && current.ipType && prevType !== currType) {
    kind = 'type';
  } else {
    kind = 'ip_only';
  }

  const soft = stability?.status === 'warn' || stability?.status === 'fail';
  const countPrefix = uniqueIps7d > 1 ? `7 日 ${uniqueIps7d} 个出口` : '近 7 日出口有变动';

  const prevCountryZh = countryName(prevCc, prev.countryName) || '未知地区';
  const currCountryZh = countryName(currCc) || '未知地区';
  const prevTimeStr = formatShortTimestamp(prev.seenAt);
  const title = `上次${prevTimeStr ? `（${prevTimeStr}）` : ''}：${prevCountryZh} · ${prevType}　本次：${currCountryZh} · ${currType}`;

  let text: string;
  let ariaLabel: string;

  if (soft) {
    if (kind === 'same') {
      text = `${countPrefix} · 本次与${agoPrefix}相同 ↓`;
      ariaLabel = `近 7 天出现 ${uniqueIps7d || '多个'} 个出口，本次与${agoPrefix}那次检测相同。查看 7 日出口记录`;
    } else if (kind === 'country') {
      text = `${countPrefix} · 较${agoPrefix} ${prevCc} → ${currCc} ↓`;
      ariaLabel = `近 7 天出现 ${uniqueIps7d || '多个'} 个出口，出口与上次不同：${agoPrefix}在${prevCountryZh}，本次在${currCountryZh}。查看 7 日出口记录`;
    } else if (kind === 'type') {
      text = `${countPrefix} · 较${agoPrefix} ${prevType} → ${currType} ↓`;
      ariaLabel = `近 7 天出现 ${uniqueIps7d || '多个'} 个出口，出口类型与上次不同：${agoPrefix}为${prevType}，本次为${currType}。查看 7 日出口记录`;
    } else {
      text = `${countPrefix} · 较${agoPrefix}换了 IP ↓`;
      ariaLabel = `近 7 天出现 ${uniqueIps7d || '多个'} 个出口，本次换了出口 IP（同地区）。查看 7 日出口记录`;
    }
  } else if (kind === 'same') {
    text = ago === '刚刚' ? '与刚才相同' : `与 ${ago}相同`;
    ariaLabel = ago === '刚刚' ? '出口与刚才那次检测相同' : `出口与 ${ago}那次检测相同`;
  } else if (kind === 'country') {
    text = ago === '刚刚' ? `较刚才 ${prevCc} → ${currCc} ↓` : `较 ${ago} ${prevCc} → ${currCc} ↓`;
    ariaLabel = `出口与上次不同：${agoPrefix}在${prevCountryZh}，本次在${currCountryZh}。查看 7 日出口记录`;
  } else if (kind === 'type') {
    text = ago === '刚刚' ? `较刚才 ${prevType} → ${currType} ↓` : `较 ${ago} ${prevType} → ${currType} ↓`;
    ariaLabel = `出口与上次不同：${agoPrefix}为${prevType}，本次为${currType}。查看 7 日出口记录`;
  } else {
    text = ago === '刚刚' ? '较刚才 换了 IP · 同地区 ↓' : `较 ${ago} 换了 IP · 同地区 ↓`;
    ariaLabel = `出口与上次不同：${agoPrefix}换了出口 IP，仍在${currCountryZh}。查看 7 日出口记录`;
  }

  return {
    kind,
    soft,
    text,
    ariaLabel,
    title,
    agoBucket,
    interactive: soft || kind !== 'same',
  };
}

/** 终端联动回传 → 出口对比带末列 5 态行模型 */
export function buildTerminalExitRow(
  cliLinkage: CliLinkageFeedback | null | undefined,
  maskIp: boolean,
  label = '终端出口',
): AiExitRow {
  if (!cliLinkage) {
    return {
      key: 'terminal',
      label,
      ip: null,
      display: null,
      note: '',
      tone: 'pending',
      terminal: { state: 'unchecked' },
    };
  }

  const cliIp = cliLinkage.cliIp ?? null;
  const rel =
    cliLinkage.egressRelation ??
    (cliLinkage.status === 'matched'
      ? 'exact'
      : cliLinkage.status === 'mismatch'
        ? 'different'
        : 'unknown');

  if (rel === 'exact' && cliIp) {
    return {
      key: 'terminal',
      label,
      ip: cliIp,
      display: showIp(cliIp, maskIp),
      note: '与本站出口一致',
      tone: 'ok',
      terminal: { state: 'exact' },
    };
  }
  if (rel === 'dual_stack_same_asn' && cliIp) {
    return {
      key: 'terminal',
      label,
      ip: cliIp,
      display: showIp(cliIp, maskIp),
      note: '同网络 · v4/v6 不同',
      tone: 'normal',
      terminal: { state: 'dual_stack' },
    };
  }
  if (rel === 'different' && cliIp) {
    return {
      key: 'terminal',
      label,
      ip: cliIp,
      display: showIp(cliIp, maskIp),
      note: '与本站出口不同',
      tone: 'warn',
      terminal: { state: 'different' },
    };
  }
  return {
    key: 'terminal',
    label,
    ip: cliIp,
    display: cliIp ? showIp(cliIp, maskIp) : '已回传',
    note: '信息不全，未判定',
    tone: 'muted',
    terminal: { state: 'unknown' },
  };
}

/* ============================================================================
 * 各块构造
 * ========================================================================== */

/** 网络类型事实 + 结论里的类型短语 */
function describeNetwork(
  report: IpReport | null,
  assessment: AiEnvironmentAssessment | null,
  dualIsp: DualIspStatus,
): { value: string; tone: AiTone; phrase: string; code: string } | null {
  if (!report) return null;
  const isDirtyVps = Boolean(assessment?.factors.some((f) => f.id === 'dirty_vps'));
  if (dualIsp === 'pseudo') return { value: '外租托管 · 伪双 ISP', tone: 'warn', phrase: '外租托管出口（伪双 ISP）', code: 'SUBLEASE' };
  if (report.ipTypeReasonCode === 'backbone_transit') {
    return { value: '骨干网', tone: 'neutral', phrase: '骨干网出口', code: 'BB' };
  }
  const typeShort =
    report.ipType === 'mobile' ? '移动网络' : report.ipType === 'isp_unverified' ? '运营商网段' : '家宽';
  if (dualIsp === 'verified') {
    return { value: `${typeShort} · 双 ISP 已核实`, tone: 'ok', phrase: `${typeShort}出口（双 ISP 已核实）`, code: 'ISP<DUAL' };
  }
  switch (report.ipType) {
    case 'datacenter':
      return isDirtyVps
        ? { value: '机房 · 公共 VPS 段', tone: 'warn', phrase: '机房出口（公共 VPS 段）', code: 'DC<VPS' }
        : { value: '机房 · 数据中心', tone: 'warn', phrase: '机房出口', code: 'DC' };
    case 'residential':
      return { value: '家宽', tone: 'ok', phrase: '家宽出口', code: 'ISP' };
    case 'mobile':
      return { value: '移动网络', tone: 'ok', phrase: '移动网络出口', code: 'MOB' };
    case 'isp_unverified':
      return { value: '运营商网段 · 未核实', tone: 'neutral', phrase: '运营商网段出口', code: 'ISP<UNV' };
    case 'business':
      return { value: '企业专线', tone: 'neutral', phrase: '企业专线出口', code: 'BIZ' };
    case 'education':
      return { value: '教育网', tone: 'neutral', phrase: '教育网出口', code: 'EDU' };
    case 'government':
      return { value: '政府机构网', tone: 'neutral', phrase: '政府机构网出口', code: 'GOV' };
    default:
      return { value: report.ipTypeLabel || '未识别', tone: 'neutral', phrase: '出口', code: 'UNK' };
  }
}

/** 域名实测行（导出以便局部刷新域名连通性时复用同一映射规则） */
export function buildEndpointRows(eps: readonly PlatformEndpointProbe[]): AiEndpointRow[] {
  return eps.map((ep) => {
    const ms = typeof ep.latencyMs === 'number' ? Math.round(ep.latencyMs) : null;
    // 延迟条：800ms 以上画满
    const width = ms !== null ? Math.max(4, Math.min(100, (ms / 800) * 100)) : 100;
    const base = {
      id: ep.id,
      host: ep.host,
      role: ep.role,
      detail: ep.detail || null,
      countryCode: ep.country ?? null,
      colo: ep.colo ?? null,
      latencyMs: ms,
    };
    switch (ep.status) {
      case 'ok':
        return {
          ...base,
          text: ms !== null ? `${ms}ms` : '已连通',
          statusLabel:
            ep.host === 'api.anthropic.com' && ep.httpStatus === 401
              ? '认证放行'
              : ep.host === 'api.openai.com' && ep.httpStatus === 200
                ? '合规放行'
                : '可达',
          tone: 'ok',
          width,
        };
      case 'slow':
        return {
          ...base,
          text: ms !== null ? `${ms}ms · 较慢` : '较慢',
          statusLabel: '偏慢',
          tone: 'warn',
          width,
        };
      case 'restricted':
        return {
          ...base,
          text: `${ep.httpStatus ? `${ep.httpStatus} · ` : ''}地区不可用`,
          statusLabel: '地区受限',
          tone: 'bad',
          width: 100,
        };
      case 'blocked':
        return {
          ...base,
          text: `${ep.httpStatus ? `${ep.httpStatus} · ` : ''}拦截响应`,
          statusLabel: '拦截响应',
          tone: 'bad',
          width: 100,
        };
      default:
        return {
          ...base,
          text: '未连通',
          statusLabel: '未连通',
          tone: 'neutral',
          width: 0,
        };
    }
  });
}

function buildEndpoints(verdict: PlatformVerdict | null): AiEndpointRow[] {
  return buildEndpointRows(verdict?.endpoints ?? []);
}

/** 接口连通事实 */
function describeReach(verdict: PlatformVerdict | null, endpoints: AiEndpointRow[]): { value: string; tone: AiTone; okCount: number; total: number } | null {
  if (!verdict) return null;
  if (endpoints.length > 0) {
    const total = endpoints.length;
    const okCount = endpoints.filter((e) => e.tone === 'ok' || e.tone === 'warn').length;
    const restricted = endpoints.find((e) => e.tone === 'bad');
    if (restricted) {
      return { value: `${restricted.host} 返回${restricted.text.replace(/^\d+ · /, '')}`, tone: 'bad', okCount, total };
    }
    if (okCount === total) return { value: `${total} / ${total} 个域名可达`, tone: 'ok', okCount, total };
    return { value: `${okCount} / ${total} 个域名可达`, tone: 'warn', okCount, total };
  }
  switch (verdict.apiProbeStatus) {
    case 'pass':
      return { value: '接口已连通', tone: 'ok', okCount: 1, total: 1 };
    case 'restricted':
      return { value: '接口返回地区受限', tone: 'bad', okCount: 0, total: 1 };
    case 'blocked':
      return { value: '接口返回拦截响应', tone: 'bad', okCount: 0, total: 1 };
    default:
      return { value: '未能实测', tone: 'neutral', okCount: 0, total: 0 };
  }
}

/** 扣分在哪：扣分项按影响从大到小，配上对应的处理建议；没对上扣分项的建议单独成行 */
function buildDeductions(
  assessment: AiEnvironmentAssessment,
  maskIp: boolean,
  platformName: string,
): AiDeduction[] {
  const m = (t: string | null | undefined) => (t ? maskIpsInText(t, maskIp) : null);
  const actions = new Map(assessment.priorityActions.map((a) => [a.id, a]));
  const used = new Set<string>();
  const rows: AiDeduction[] = [];

  const negatives = assessment.factors.filter((f) => f.impact < 0).sort((a, b) => a.impact - b.impact);
  for (const f of negatives) {
    const actionId = ACTION_ALIASES[f.id] ?? `ai_${f.id}`;
    const action = actions.get(actionId) && !used.has(actionId) ? actions.get(actionId)! : null;
    if (action) used.add(actionId);
    const { tone, tag } = severityTone(f.severity);
    rows.push({
      id: f.id,
      delta: f.impact,
      title: m(action?.title ?? f.label) ?? f.label,
      tone,
      tag,
      action: m(action?.action),
      observed: m(action?.observed ?? f.detail),
      whenToCare: m(action?.whenToCare),
      howToVerify: m(action?.howToVerify),
      guide: action?.guide ?? fallbackGuideForFactor(f.id, platformName),
    });
  }
  for (const a of assessment.priorityActions) {
    if (used.has(a.id)) continue;
    const { tone, tag } = severityTone(a.severity);
    rows.push({
      id: a.id,
      delta: null,
      title: m(a.title) ?? a.title,
      tone,
      tag,
      action: m(a.action),
      observed: m(a.observed ?? a.detail),
      whenToCare: m(a.whenToCare),
      howToVerify: m(a.howToVerify),
      guide: a.guide ?? null,
    });
  }
  return rows;
}

/**
 * 算式：只有扣分合计和封顶能对上最终分数时才写完整算式，对不上就只写封顶原因，避免写错
 */
function buildSum(assessment: AiEnvironmentAssessment): string | null {
  const impacts = assessment.factors.reduce((acc, f) => acc + f.impact, 0);
  const raw = Math.max(0, Math.min(100, Math.round(100 + impacts)));
  const cap = assessment.hardCapApplied;
  const capBinds = Boolean(cap && raw > cap.cap);
  const expected = capBinds && cap ? cap.cap : raw;
  if (expected !== assessment.score) {
    return cap ? `受「${cap.reason}」限制` : null;
  }
  const deducted = Math.round(-impacts);
  const base = deducted > 0 ? `100 − ${deducted} = ${raw}` : `100 分，未发现扣分项`;
  return capBinds && cap ? `${base}，${cap.reason} → ${assessment.score}` : base;
}

/** 机读行日期：YYYYMMDD */
function mrzDate(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/* ============================================================================
 * 主函数
 * ========================================================================== */

export function buildAiPageView(input: AiPageInput): AiPageView {
  const { platformName, assessment, verdict, report, egress, webrtc, maskIp } = input;
  const dualIsp = classifyDualIsp(report);
  const tierIndex = assessment ? aiTierIndex(assessment.tier) : null;
  const tierMeta = tierIndex !== null ? AI_GAUGE_TIERS[tierIndex] : null;

  const endpoints = buildEndpoints(verdict);
  const reach = describeReach(verdict, endpoints);
  const network = describeNetwork(report, assessment, dualIsp);

  // 平台出口的国家
  const exitCc = verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const exitCountry = countryName(exitCc, report?.geo.primary.countryName ?? null);

  // 地区是否受限：以评估扣分项和平台结论为准
  const regionBlocked = Boolean(
    verdict?.status === 'unsupported' || assessment?.factors.some((f) => f.id === 'region_unsupported'),
  );

  // 跨界泄露：只认评估里确实扣了分的那几项，保证和环境体检一致
  const leakFactors = (assessment?.factors ?? []).filter((f) => f.impact < 0 && LEAK_FACTOR_NAMES[f.id]);
  const leakNames = [...new Set(leakFactors.map((f) => LEAK_FACTOR_NAMES[f.id]))];

  const dnsOnly = leakNames.length === 1 && leakNames[0] === 'DNS';
  const dnsMixedOnly =
    dnsOnly &&
    leakFactors.every((f) => f.id === 'dns_leak_mixed');
  const dnsLabel = leakFactors.some((f) => f.id === 'dns_leak_unsupported')
    ? '测试域名出现受限地区解析器'
    : dnsMixedOnly
      ? '测试域名存在混合 DNS 解析'
      : '测试域名出现跨区解析器';

  const checks = new Map((assessment?.checks ?? []).map((c) => [c.key, c]));

  /* ---- 四条核心事实（去重：接口连通与线路一致由下方服务可用性 / 出口线路直接承载） ---- */
  const facts: AiFact[] = [];
  const browserEnvFactors = (assessment?.factors ?? []).filter(
    (f) => f.impact < 0 && LOCAL_ENV_FACTORS.has(f.id),
  );
  if (assessment && report) {
    const regionCheck = checks.get('region');
    facts.push({
      key: 'region',
      label: '地区支持',
      value: regionBlocked
        ? `${exitCountry || '当前地区'} · 不支持`
        : regionCheck
          ? maskIpsInText(regionCheck.currentValue, maskIp)
          : exitCountry || '未知',
      tone: regionBlocked ? 'bad' : regionCheck ? checkTone(regionCheck.status) : 'neutral',
    });
    facts.push({
      key: 'network',
      label: '网络类型',
      value: network?.value ?? '未识别',
      tone: network?.tone ?? 'neutral',
      // 只有给出了"双 ISP 已核实 / 伪双 ISP"结论且页面存在对应 FAQ 锚点（/claude）时，才链到常见问题
      ...(dualIsp !== 'none' && platformName === 'Claude' ? { href: `#${DUAL_ISP_FAQ_ID}` } : {}),
    });
    const pv = report.score.value;
    facts.push({
      key: 'purity',
      label: 'IP 纯净度',
      value: pv !== null ? `${pv} 分 · ${report.score.label}` : report.score.label || '证据不足',
      tone: pv === null ? 'neutral' : pv >= 80 ? 'ok' : pv < 50 ? 'bad' : 'neutral',
      href: '/',
    });
    const hasHighBrowserIssue = browserEnvFactors.some(
      (f) => f.severity === 'critical' || f.severity === 'high',
    );
    facts.push({
      key: 'leak',
      label: dnsOnly ? 'DNS 解析' : leakNames.length > 0 ? '本机泄露' : '本机环境',
      value: dnsOnly
        ? dnsLabel
        : leakNames.length > 0
          ? `${leakFactors.length} 处跨界 · ${leakNames.join('、')}`
          : assessment.mode === 'lookup'
            ? '指定 IP 不测本机'
            : browserEnvFactors.length > 0
              ? `${browserEnvFactors.length} 项环境异常`
              : '未见明显异常',
      tone: dnsMixedOnly
        ? 'warn'
        : leakNames.length > 0
          ? 'bad'
          : assessment.mode === 'lookup'
            ? 'neutral'
            : browserEnvFactors.length > 0
              ? hasHighBrowserIssue
                ? 'bad'
                : 'warn'
              : 'ok',
    });
  }

  /* ---- 一句话结论（L1 克制只给高层定性，不复读下方明细，不把括号技术参数塞进大字结论） ---- */
  let verdictText: string | null = null;
  if (assessment && report) {
    if (regionBlocked) {
      verdictText = `出口在${exitCountry || '当前地区'}，不在 ${platformName} 支持地区名单内。`;
    } else {
      const cleanNetworkPhrase = (network?.phrase ?? '出口').replace(/[（(][^）)]*[）)]/g, '').trim();
      const reachPart =
        reach?.tone === 'bad'
          ? '地区支持，但接口存在异常'
          : reach && reach.total > 0 && reach.okCount > 0
            ? '地区与接口正常'
            : '出口地区支持';
      const negativeFactors = (assessment.factors ?? [])
        .filter((f) => f.impact < 0)
        .sort((a, b) => a.impact - b.impact);
      const top = negativeFactors[0];
      const topExitFactor = negativeFactors.find(
        (f) => !LOCAL_ENV_FACTORS.has(f.id) && !LEAK_FACTOR_NAMES[f.id],
      );
      const tail = dnsOnly
        ? `；${dnsLabel}，无法据此确认本机公网 IP 已暴露`
        : leakNames.length > 0
          ? '；存在本机跨区泄露，见下方明细'
          : top && LOCAL_ENV_FACTORS.has(top.id)
            ? '；另有本机环境异常，见下方明细'
            : top && NETWORK_TYPE_FACTORS.has(top.id)
              ? '；主要扣分来自网络类型'
              : topExitFactor
                ? conciseExitFactorTail(topExitFactor, maskIp)
                : '；未见明显风控项';
      verdictText = `${exitCountry}${cleanNetworkPhrase}，${reachPart}${tail}。`;
    }
  }

  /* ---- 机读行 ---- */
  let mrz: string | null = null;
  if (assessment && report) {
    const ipPart = maskIp ? formatDisplayIp(report.ip, true).replace(/\*/g, 'X') : report.ip;
    const asn = report.asn.asn ? `AS${report.asn.asn}` : 'AS?';
    const ep = reach && reach.total > 0 ? `EP${reach.okCount}/${reach.total}` : 'EP?';
    mrz = [
      'IPQC',
      platformName.toUpperCase(),
      ipPart,
      exitCc ?? 'XX',
      asn,
      network?.code ?? 'UNK',
      leakNames.length > 0 ? `${ep}<LEAK${leakFactors.length}` : ep,
      String(assessment.score).padStart(3, '0'),
      `<<<<${mrzDate(input.completedAt)}`,
    ].join('<<');
  }

  /* ---- 出口线路 ---- */
  const exits: AiExitRow[] = [];
  const chinaEp = egress?.endpoints.find((e) => e.category === 'china') ?? null;
  const chinaIp = egress?.chinaIp ?? chinaEp?.ip ?? null;
  const selfEp = egress?.endpoints.find((e) => e.category === 'self') ?? null;
  const cfEp = egress?.endpoints.find((e) => e.id === 'cloudflare' && e.reachable && e.ip) ?? null;
  // egress.ipv4 可能来自第三方回显，不能把它和本站报告的城市、运营商拼在一起。
  const siteReport = input.siteReport ?? (!verdict?.usesDifferentEgress ? report : null);
  const siteIp = selfEp?.ip ?? siteReport?.ip ?? null;
  const effectiveSiteReport = siteReport?.ip === siteIp ? siteReport : null;
  const siteCc = selfEp?.country ?? effectiveSiteReport?.geo.primary.countryCode ?? null;
  const platformIp = verdict?.seenIp ?? verdict?.targetIp ?? null;

  const reportMeta = (rep: IpReport | null | undefined, colo?: string | null): string | null => {
    const rawCity = rep?.geo.primary.city || rep?.geo.primary.region || '';
    const city = rawCity.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const org = shortOrg(rep?.flags.cloudProvider || rep?.asn.org);
    const parts = [city, org, colo ? `CF ${colo}` : ''].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  };

  if (chinaIp) {
    const cnNoteSafe = chinaEp?.note ? maskIpsInText(chinaEp.note, maskIp).trim() : '';
    let cnMeta: string | null = null;
    if (cnNoteSafe) {
      if (cnNoteSafe.startsWith('中国')) {
        const cnTokens = cnNoteSafe.split(/\s+/).filter(Boolean);
        const cnMetaParts: string[] = [];
        for (const tok of cnTokens) {
          if (tok === '中国') continue;
          if (cnMetaParts[cnMetaParts.length - 1] !== tok) cnMetaParts.push(tok);
        }
        cnMeta = cnMetaParts.length > 0 ? cnMetaParts.join(' · ') : null;
      } else {
        cnMeta = cnNoteSafe;
      }
    }
    exits.push({
      key: 'domestic',
      label: '国内出口',
      ip: chinaIp,
      display: showIp(chinaIp, maskIp),
      note: `${countryName(chinaEp?.country ?? 'CN')} · 直连`,
      tone: 'normal',
      flag: countryCodeToFlag(chinaEp?.country ?? 'CN'),
      meta: cnMeta,
    });
  }

  const cfDiffHint =
    cfEp?.ip && siteIp && cfEp.ip !== siteIp ? 'CF 出口不同' : null;
  const siteMetaText = [reportMeta(effectiveSiteReport), cfDiffHint].filter(Boolean).join(' · ') || null;
  exits.push({
    key: 'site',
    label: '本站出口',
    ip: siteIp,
    display: showIp(siteIp, maskIp),
    note: countryName(siteCc),
    tone: siteIp ? 'normal' : 'pending',
    flag: siteCc ? countryCodeToFlag(siteCc) : null,
    meta: siteMetaText,
  });

  const primaryColo =
    verdict?.endpoints?.find((e) => e.colo)?.colo ?? null;
  const platformCc = verdict?.seenCountry ?? report?.geo.primary.countryCode ?? null;
  const isCodexPlatform = platformName === 'Codex';
  const codexWebMeta = (() => {
    const baseMeta = reportMeta(report, primaryColo);
    const sourceTag = primaryColo ? 'chatgpt.com 边缘' : 'chatgpt.com · Cloudflare 边缘';
    return baseMeta ? `${sourceTag} · ${baseMeta}` : sourceTag;
  })();
  exits.push({
    key: 'platform',
    label: isCodexPlatform ? 'OpenAI 网页出口' : `${platformName} 出口`,
    ip: platformIp,
    display: showIp(platformIp, maskIp),
    note: countryName(verdict?.seenCountry ?? null),
    tone: platformIp ? 'normal' : 'pending',
    flag: platformCc ? countryCodeToFlag(platformCc) : null,
    meta: isCodexPlatform ? codexWebMeta : reportMeta(report, primaryColo),
  });
  // 跨界行：只在评估里有对应扣分时出现，地址取探测原始数据
  if (leakFactors.some((f) => f.id === 'webrtc_global_leak')) {
    const known = new Set([siteIp, platformIp].filter(Boolean));
    const leaked = (webrtc?.globalStunIps ?? []).find((ip) => !known.has(ip)) ?? webrtc?.leakedIps?.[0] ?? null;
    exits.push({ key: 'webrtc', label: '国外 WebRTC', ip: leaked, display: showIp(leaked, maskIp), note: '跨界', tone: 'bad' });
  }
  if (leakFactors.some((f) => f.id === 'ipv6_cross_country')) {
    const v6 =
      egress?.endpoints.find((e) => e.category !== 'china' && Boolean(e.ip?.includes(':')))?.ip ?? egress?.ipv6 ?? null;
    exits.push({ key: 'ipv6', label: '国外 IPv6', ip: v6, display: showIp(v6, maskIp), note: '跨界', tone: 'bad' });
  }
  if (input.includeTerminal || input.cliLinkage) {
    exits.push(buildTerminalExitRow(input.cliLinkage, maskIp, isCodexPlatform ? 'Codex 终端' : '终端出口'));
  }

  const route: AiPageView['route'] = !verdict
    ? null
    : leakNames.length > 0
      ? { text: dnsOnly ? 'DNS 跨区' : `${leakFactors.length} 处跨界`, tone: 'bad' }
      : verdict.diagnostics?.routingConsistent === false
        ? { text: '线路不一致', tone: 'warn' }
        : verdict.diagnostics?.routingConsistent === true
          ? { text: '线路一致', tone: 'ok' }
          : null;

  return {
    score: assessment?.score ?? null,
    tierIndex,
    tierLabel: tierMeta?.label ?? null,
    riskLabel: tierMeta?.riskLabel ?? null,
    range: tierMeta?.range ?? null,
    verdict: verdictText,
    facts,
    mrz,
    exits,
    route,
    deductions: assessment ? buildDeductions(assessment, maskIp, platformName) : [],
    sum: assessment ? buildSum(assessment) : null,
    endpoints,
    dualIsp,
    isPartial: assessment?.isPartial ?? true,
  };
}
